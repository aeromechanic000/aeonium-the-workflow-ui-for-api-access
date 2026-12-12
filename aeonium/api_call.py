"""Executes one API node: builds the request, sends it, extracts the outputs."""
import base64
import copy
import json
import os
import re
from urllib.parse import quote, urlsplit

import requests

from .convert import convert, get_path, to_string
from .registry import ENV_RE

MAX_RESPONSE = 20 * 1024 * 1024
PLACEHOLDER_RE = re.compile(r"\{\{\s*(env:)?([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}")
LOOPBACK = ("localhost", "127.0.0.1", "::1")


def _check_env(var: str, url: str, env_hosts: set) -> str:
    parts = urlsplit(url)
    host = parts.hostname or ""
    if not (var.startswith("AEONIUM_") or (var, host) in env_hosts):
        raise ValueError(
            f"environment variable {var} is not allowed for host '{host}'. "
            "Rename it with an AEONIUM_ prefix to use it with any host.")
    if parts.scheme != "https" and host not in LOOPBACK:
        raise ValueError(f"refusing to send {var} over plain HTTP")
    value = os.environ.get(var)
    if not value:
        raise ValueError(f"environment variable {var} is not set (or type the token into the node)")
    return value


def build_request(api: dict, linked: dict, env_hosts: set):
    """api: the node's configuration. linked: values arriving over connections.

    {{env:X}} and {{name}} are expanded only in text typed into the node, never in
    linked values, so data from one API cannot pull secrets into the next request.
    """
    params = api.get("params") or []
    raw = {p["name"]: (linked[p["name"]] if p["name"] in linked else p.get("value", ""))
           for p in params}
    secrets: list[str] = []

    def expand(text, url=None):
        def repl(m):
            if m.group(1):
                if url is None:
                    raise ValueError("{{env:...}} cannot be used inside the URL")
                value = _check_env(m.group(2), url, env_hosts)
                secrets.append(value)
                return value
            return to_string(raw[m.group(2)]) if m.group(2) in raw else m.group(0)
        return PLACEHOLDER_RE.sub(repl, text) if isinstance(text, str) else text

    url = linked["url"] if "url" in linked else expand(api.get("url", ""))
    url = to_string(url).strip()
    token_is_linked = "token" in linked

    # Path params must be filled before the host is checked.
    for p in params:
        if p.get("in") != "path":
            continue
        name = p["name"]
        value = raw[name]
        if name not in linked and isinstance(value, str) and ENV_RE.search(value):
            value = expand(value, url)
        if value in ("", None):
            raise ValueError(f"'{name}' is required")
        if p.get("type") == "secret" or p.get("secret"):
            secrets.append(to_string(value))
        url = url.replace("{" + p.get("target", name).strip() + "}", quote(to_string(value), safe=""))

    token = to_string(linked["token"]) if token_is_linked else expand_token(api, url, expand)
    token = token.strip()
    if token:
        secrets.append(token)
    if "{token}" in url:
        url = url.replace("{token}", quote(token, safe=":"))
    if urlsplit(url).scheme not in ("http", "https"):
        raise ValueError("URL must start with http:// or https://")

    headers = {"User-Agent": "Aeonium/0.1"}
    query: dict = {}
    base = api.get("body")
    if isinstance(base, str):
        base = json.loads(base) if base.strip() else None
    body = copy.deepcopy(base) if base is not None else {}

    for p in params:
        where, name = p.get("in", "body"), p["name"]
        if where in ("var", "path"):
            continue
        value = raw[name]
        if name not in linked:
            value = expand(value, url)
        if value is None or value == "":
            if p.get("required"):
                raise ValueError(f"'{name}' is required")
            continue
        kind = p.get("type", "string")
        if kind in ("number", "integer", "boolean", "json"):
            value = convert(value, kind)
        elif kind != "file":
            value = to_string(value)
        if p.get("wrap") == "list" and not isinstance(value, list):
            value = [value]
        target = (p.get("target") or name).strip()
        if where == "header":
            headers[target] = to_string(value)
        elif where == "query":
            query[target] = value if isinstance(value, list) else to_string(value)
        else:
            for path, constant in (p.get("set") or {}).items():
                body = set_path(body, path, constant)
            body = set_path(body, target, value)

    auth = api.get("auth") or {"type": "none"}
    kind = auth.get("type", "none")
    if token and kind == "bearer":
        headers["Authorization"] = f"Bearer {token}"
    elif token and kind == "header":
        headers[auth.get("name") or "X-API-Key"] = (auth.get("prefix") or "") + token
    elif token and kind == "query":
        query[auth.get("name") or "key"] = token
    elif token and kind == "basic":
        headers["Authorization"] = "Basic " + base64.b64encode(token.encode()).decode()
    elif not token and kind != "none":
        raise ValueError("this API needs a token")

    method = (api.get("method") or "GET").upper()
    kwargs: dict = {"method": method, "url": url, "headers": headers, "params": query}
    body = compact(body)
    if method not in ("GET", "HEAD") and body not in ({}, None):
        body_type = api.get("body_type", "json")
        if body_type == "json":
            kwargs["json"] = body
        elif not isinstance(body, dict):
            raise ValueError(f"a {body_type} body must be a set of named fields")
        elif body_type == "form":
            kwargs["data"] = {k: to_string(v) for k, v in body.items()}
        elif body_type == "multipart":
            files, data = {}, {}
            file_names = {(p.get("target") or p["name"]) for p in params if p.get("type") == "file"}
            for key, value in body.items():
                if key in file_names:
                    files[key] = decode_file(to_string(value))
                else:
                    data[key] = to_string(value)
            kwargs["files"], kwargs["data"] = files, data
        else:
            raise ValueError(f"unknown body type {body_type!r}")
    # Redirects could carry custom auth headers to another host.
    kwargs["allow_redirects"] = not secrets
    return kwargs, secrets


def expand_token(api: dict, url: str, expand) -> str:
    text = to_string(api.get("token"))
    # An unset env var is fine when the API does not require auth.
    if (api.get("auth") or {}).get("type", "none") == "none" and "{token}" not in api.get("url", ""):
        return ""
    return expand(text, url)


def decode_file(data_url: str):
    match = re.match(r"^data:([^;,]*)((?:;[^;,=]+=[^;,]*)*);base64,(.*)$", data_url, re.S)
    if not match:
        raise ValueError("file fields need a File or Image input node")
    mime = match.group(1) or "application/octet-stream"
    name = re.search(r";name=([^;]*)", match.group(2))
    ext = mime.split("/")[-1].split("+")[0]
    ext = {"mpeg": "mp3", "plain": "txt", "octet-stream": "bin"}.get(ext, ext)
    return (name.group(1) if name else f"upload.{ext}", base64.b64decode(match.group(3)), mime)


def set_path(root, path: str, value):
    """set_path({}, 'messages.0.content', 'hi') -> {'messages': [{'content': 'hi'}]}"""
    parts = path.split(".")
    if parts == ["$"]:
        return value
    if root in ({}, None) and parts[0].isdigit():
        root = []
    node = root
    for i, part in enumerate(parts):
        last = i == len(parts) - 1
        if isinstance(node, list):
            if not part.isdigit() or int(part) > 999:
                raise ValueError(f"bad list index in '{path}'")
            index = int(part)
            node.extend([None] * (index + 1 - len(node)))
            key = index
        elif isinstance(node, dict):
            key = part
        else:
            raise ValueError(f"'{path}' collides with another field")
        if last:
            node[key] = value
        else:
            child = node[key] if isinstance(node, list) else node.get(key)
            if child is None:
                child = [] if parts[i + 1].isdigit() else {}
                node[key] = child
            node = child
    return root


def compact(value):
    """Drop the list holes left by omitted optional fields (e.g. no system prompt)."""
    if isinstance(value, list):
        return [compact(v) for v in value if v is not None]
    if isinstance(value, dict):
        return {k: compact(v) for k, v in value.items()}
    return value


def mask(text: str, secrets: list) -> str:
    for secret in secrets:
        if secret:
            text = text.replace(secret, "••••").replace(quote(secret, safe=""), "••••")
    return text


def call(api: dict, outputs: list, linked: dict, env_hosts: set):
    kwargs, secrets = build_request(api, linked, env_hosts)
    timeout = min(max(float(api.get("timeout") or 60), 1), 600)
    try:
        with requests.request(timeout=timeout, stream=True, **kwargs) as res:
            chunks, size = [], 0
            for chunk in res.iter_content(65536):
                size += len(chunk)
                if size > MAX_RESPONSE:
                    raise ValueError("response is larger than 20 MB")
                chunks.append(chunk)
            content = b"".join(chunks)
            status, res_headers = res.status_code, dict(res.headers)
            encoding = res.encoding
    except requests.RequestException as exc:
        raise ValueError(mask(f"request failed: {exc}", secrets)) from None

    mime = res_headers.get("Content-Type", "").split(";")[0].strip().lower()
    if mime.startswith(("image/", "audio/", "video/")) or mime in ("application/octet-stream", "application/pdf"):
        data = f"data:{mime};base64,{base64.b64encode(content).decode()}"
    else:
        text = content.decode(encoding if encoding and "charset" in res_headers.get("Content-Type", "") else "utf-8",
                              errors="replace")
        try:
            data = json.loads(text)
        except ValueError:
            data = text

    if status >= 300:
        detail = data if isinstance(data, str) else json.dumps(data, ensure_ascii=False)
        if 300 <= status < 400:
            detail = f"redirect to {res_headers.get('Location')} was not followed because a secret is attached"
        raise ValueError(mask(f"HTTP {status}: {detail[:800]}", secrets))

    result, missing = {}, []
    for out in outputs:
        path = out.get("path", "$")
        if path == "$status":
            value = status
        elif path == "$headers":
            value = res_headers
        else:
            value = get_path(data, path)
        if value is None:
            missing.append(f"{out['name']} ({path})")
        elif out.get("type") == "string" and isinstance(value, list) and all(isinstance(v, str) for v in value):
            value = "\n".join(value)
        elif out.get("prefix") and isinstance(value, str) and not value.startswith(("data:", "http")):
            value = out["prefix"] + value
        result[out["name"]] = value
    warning = f"not found in response: {', '.join(missing)}" if missing else None
    return result, warning
