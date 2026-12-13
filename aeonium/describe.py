"""Markdown description of a workflow, written straight from its definition (no AI involved)."""
import json
from urllib.parse import urlsplit

from .engine import order, parse
from .registry import ENV_RE

INPUT_OPS = ("text", "number", "boolean", "json", "secret", "image", "file")
SENSITIVE_WORDS = ("token", "secret", "password", "api_key", "apikey", "api-key", "authorization")


def _q(value, limit=90) -> str:
    """Inline code for a constant, flattened to one line."""
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    text = " ".join(text.split())
    if len(text) > limit:
        text = text[: limit - 1] + "…"
    return "`" + text.replace("`", "ʼ") + "`" if text else "*(empty)*"


def _fence(text: str, lang: str = "") -> str:
    ticks = "```"
    while ticks in text:
        ticks += "`"
    return f"{ticks}{lang}\n{text.rstrip()}\n{ticks}"


def _plural(n: int, word: str) -> str:
    return f"{n} {word}" + ("" if n == 1 else "s")


def _is_secret_param(p: dict) -> bool:
    name = f"{p.get('name', '')} {p.get('target', '')}".lower()
    return p.get("type") == "secret" or any(w in name for w in SENSITIVE_WORDS)


def _safe_const(p: dict) -> str:
    value = p.get("value", "")
    if isinstance(value, str) and _is_secret_param(p) and value and not ENV_RE.search(value):
        return "*(a secret typed into the card, not shown)*"
    return _q(value)


def describe(workflow: dict, registry, host_url: str = "http://127.0.0.1:10987") -> str:
    nodes, incoming = parse(workflow)
    seq = order(nodes, incoming)
    num = {nid: i + 1 for i, nid in enumerate(seq)}
    depth: dict[str, int] = {}
    for nid in seq:
        depth[nid] = 1 + max((depth[src] for src, _ in incoming[nid].values()), default=0)
    outgoing: dict[str, dict] = {nid: {} for nid in nodes}
    for dst, ins in incoming.items():
        for inp, (src, out) in ins.items():
            outgoing[src].setdefault(out, []).append((dst, inp))

    def spec_of(nid):
        return registry.nodes.get(nodes[nid]["type"])

    def title(nid):
        n = nodes[nid]
        spec = spec_of(nid)
        return n.get("title") or (spec["title"] if spec else n["type"])

    def is_api(nid):
        return nodes[nid].get("api") is not None

    def op(nid):
        spec = spec_of(nid)
        return spec.get("op") if spec and spec["kind"] == "builtin" else None

    def values(nid):
        spec = spec_of(nid)
        base = {f["name"]: f.get("default", "") for f in spec["fields"]} if spec and spec["kind"] == "builtin" else {}
        base.update(nodes[nid].get("values") or {})
        return base

    def src_text(nid, inp):
        link = incoming[nid].get(inp)
        if not link:
            return None
        src, out = link
        return f"**{title(src)}** · `{out}` (step {num[src]})"

    def kind_label(nid):
        if is_api(nid):
            return "API call"
        spec = spec_of(nid)
        return spec["category"] if spec else "Unknown node"

    inputs = [nid for nid in seq if op(nid) in INPUT_OPS]
    results = [nid for nid in seq if op(nid) in ("preview", "output")]
    api_nodes = [nid for nid in seq if is_api(nid)]
    env_vars = sorted({v for nid in api_nodes for v in ENV_RE.findall(json.dumps(nodes[nid]["api"].get("token", "")) + json.dumps(nodes[nid]["api"].get("params", [])))})
    hosts = []
    for nid in api_nodes:
        a = nodes[nid]["api"]
        host = "(URL supplied by another step)" if "url" in incoming[nid] else (urlsplit(a.get("url", "")).hostname or a.get("url", ""))
        if host and host not in hosts:
            hosts.append(host)

    needs_fill = []
    for nid in inputs:
        v, o = values(nid), op(nid)
        if o in ("text", "secret") and not str(v.get("value", "")).strip():
            needs_fill.append(f"**{title(nid)}** (step {num[nid]}) is empty: {'enter it before running' if o == 'secret' else 'type a value'}.")
        elif o == "json" and str(v.get("value", "")).replace(" ", "").replace("\n", "") in ("", "{}"):
            needs_fill.append(f"**{title(nid)}** (step {num[nid]}) has no JSON yet.")
        elif o in ("image", "file") and not (v.get("value") or v.get("url")):
            needs_fill.append(f"**{title(nid)}** (step {num[nid]}) needs a {'file' if o == 'file' else 'picture'}: upload one" + (" or enter a URL." if o == "image" else "."))
    for nid in api_nodes:
        for p in nodes[nid]["api"].get("params", []):
            if p.get("required") and p.get("value") in ("", None) and p["name"] not in {i for i in incoming[nid]}:
                needs_fill.append(f"**{title(nid)}** (step {num[nid]}): required field `{p['name']}` is empty and not connected.")

    out: list[str] = []
    name = workflow.get("name") or "Untitled workflow"
    out += [f"# {name}", ""]
    if workflow.get("description"):
        out += [str(workflow["description"]), ""]
    n_links = sum(len(v) for v in incoming.values())
    out += [f"*{_plural(len(nodes), 'step')} and {_plural(n_links, 'connection')}. This description is generated directly from the workflow definition.*", ""]

    # ---- overview
    out += ["## Overview", ""]
    if inputs:
        out.append("- **You provide:** " + "; ".join(f"{title(n)} ({spec_of(n)['title'].lower() if spec_of(n) else 'input'})" for n in inputs))
    else:
        out.append("- **You provide:** nothing; every value is built into the cards.")
    if results:
        out.append("- **You get:** " + "; ".join(
            f"{title(n)} ({'shown on its card as ' + str(values(n).get('view', 'auto')) if op(n) == 'preview' else 'returned as result `' + str(values(n).get('name') or 'result') + '`'})" for n in results))
    else:
        out.append("- **You get:** no Preview or Output node, so nothing is shown. Add one to see a result.")
    if hosts:
        out.append("- **Services called:** " + ", ".join(f"`{h}`" if not h.startswith("(") else h for h in hosts))
    out.append("")

    # ---- before running
    out += ["## Before you run it", ""]
    lines = []
    if env_vars:
        lines.append("- Set these environment variables before starting Aeonium: " + ", ".join(f"`{v}`" for v in env_vars) + ". Keys are never stored in the workflow.")
    lines += [f"- {t}" for t in needs_fill]
    out += lines or ["Nothing to set up. No keys are needed and every value is filled in."]
    out.append("")

    # ---- flow
    out += ["## How the data flows", "",
            "Steps run one after another in dependency order: a step starts only when every step it reads from has finished. "
            "If a step fails, the steps that depend on it are skipped, while independent branches still run.", ""]
    stages: dict[int, list[str]] = {}
    for nid in seq:
        stages.setdefault(depth[nid], []).append(nid)
    for d in sorted(stages):
        parts = []
        for nid in stages[d]:
            srcs = sorted({src for src, _ in incoming[nid].values()}, key=lambda s: num[s])
            parts.append(f"**{title(nid)}**" + (" (reads " + ", ".join(f"**{title(s)}**" for s in srcs) + ")" if srcs else ""))
        out.append(f"{d}. " + "; ".join(parts))
    out.append("")

    # ---- steps
    out += ["## Steps", ""]
    for nid in seq:
        n, spec, v = nodes[nid], spec_of(nid), values(nid)
        out += [f"### Step {num[nid]} · {title(nid)}", "", f"*{kind_label(nid)} · `{n['type']}`*", ""]
        if spec is None and not is_api(nid):
            out += ["This node type is not installed here, so it cannot run until you install it.", ""]
            continue
        if is_api(nid):
            a = n["api"]
            desc = spec["description"] if spec and spec.get("description") else ""
            if desc:
                out += [desc, ""]
            url = src_text(nid, "url") or _q(a.get("url", ""), 140)
            out.append(f"Request: `{a.get('method', 'GET')}` {url}" if src_text(nid, "url") else f"Request: `{a.get('method', 'GET')} {a.get('url', '')}`")
            auth = (a.get("auth") or {}).get("type", "none")
            token = a.get("token") or ""
            if "token" in incoming[nid]:
                out.append(f"Authentication: {auth}, token supplied by {src_text(nid, 'token')}")
            elif auth == "none":
                out.append("Authentication: none")
            elif ENV_RE.search(token):
                out.append(f"Authentication: {auth}, key read from environment variable `{ENV_RE.search(token).group(1)}`")
            elif token:
                out.append(f"Authentication: {auth}, token typed into the card (not shown)")
            else:
                out.append(f"Authentication: {auth}, but no token is set")
            if a.get("method", "GET") not in ("GET", "HEAD") and a.get("params"):
                out.append(f"Body format: {a.get('body_type', 'json')}")
            out.append("")
            reads = []
            for p in a.get("params", []):
                where = p.get("in", "body")
                label = f"`{p['name']}` ({where})"
                linked = src_text(nid, p["name"])
                if linked:
                    reads.append(f"- {label} ← {linked}")
                elif p.get("value") not in ("", None) or p.get("required"):
                    reads.append(f"- {label} = {_safe_const(p)}" + (" *(required, still empty)*" if p.get("required") and p.get("value") in ("", None) else ""))
            if reads:
                out += ["Reads:", *reads, ""]
        else:
            if spec.get("description"):
                out += [spec["description"], ""]
            o = op(nid)
            if o == "text":
                out += ["Value:", _fence(str(v.get("value", ""))) if ("\n" in str(v.get("value", "")) or len(str(v.get("value", ""))) > 90) else _q(v.get("value", "")), ""]
            elif o in ("number", "boolean"):
                out += [f"Value: {_q(v.get('value'))}", ""]
            elif o == "json":
                out += ["Value:", _fence(str(v.get("value", "")), "json"), ""]
            elif o == "secret":
                out += ["You type this in when you run the workflow. It is never exported or saved in the library.", ""]
            elif o in ("image", "file"):
                have = "an uploaded file" if v.get("value") else (f"the URL {_q(v.get('url'))}" if v.get("url") else "nothing yet")
                out += [f"Uses {have}.", ""]
            elif o == "convert":
                out += [f"Converts the incoming value to **{v.get('to', 'string')}**.", ""]
            elif o == "extract":
                out += [f"Picks {_q(v.get('path', '$'))} out of the incoming JSON value.", ""]
            elif o == "template":
                out += ["Fills this template with the connected values:", _fence(str(v.get("template", ""))), ""]
            elif o == "make_json":
                keys = [f"`{s}` becomes key {_q(v.get('key_' + s))}" for s in "abcd" if v.get("key_" + s)]
                out += ["Builds a JSON object: " + (", ".join(keys) if keys else "no keys are set") + ".", ""]
            elif o == "preview":
                out += [f"Shows the incoming value on its card, as **{v.get('view', 'auto')}**.", ""]
            elif o == "output":
                out += [f"Returns the incoming value as the workflow result {_q(v.get('name') or 'result')} (listed in the results panel and in the `/api/run` response).", ""]
            reads = []
            for i in spec["inputs"]:
                linked = src_text(nid, i["name"])
                reads.append(f"- `{i['name']}` ← {linked}" if linked else f"- `{i['name']}` is not connected")
            if reads and o not in ("preview", "output") or (reads and incoming[nid]):
                out += ["Reads:", *reads, ""]
        # outputs actually used, then the rest
        outs = [o["name"] for o in (n.get("outputs") or []) ] if is_api(nid) else [o["name"] for o in (spec["outputs"] if spec else [])]
        types = {o["name"]: o.get("type", "any") for o in (n.get("outputs") or [])} if is_api(nid) else {o["name"]: o.get("type", "any") for o in (spec["outputs"] if spec else [])}
        paths = {o["name"]: o.get("path") for o in (n.get("outputs") or [])} if is_api(nid) else {}
        used = [o for o in outs if outgoing[nid].get(o)]
        if used:
            out.append("Sends on:")
            for o in used:
                kind = types[o] if types[o] != "@to" else values(nid).get("to", "string")
                src = f" from `{paths[o]}`" if paths.get(o) and paths[o] != "$" else (" (the whole response)" if paths.get(o) == "$" else "")
                targets = ", ".join(f"**{title(d)}** · `{i}` (step {num[d]})" for d, i in outgoing[nid][o])
                out.append(f"- `{o}` ({kind}){src} → {targets}")
            out.append("")
        unused = [o for o in outs if o not in used]
        if unused and not used and o_is_leaf(nid, outgoing):
            pass
        elif unused and used:
            out += ["Also available but unused: " + ", ".join(f"`{o}`" for o in unused) + ".", ""]

    # ---- connections
    out += ["## Connections", ""]
    conns = []
    for nid in seq:
        for inp, (src, o) in incoming[nid].items():
            conns.append(f"- {title(src)} · `{o}` → {title(nid)} · `{inp}` (step {num[src]} → step {num[nid]})")
    out += conns or ["No steps are connected."]
    out.append("")

    # ---- script
    host = host_url.rstrip("/")
    out += ["## Run it from a script", "",
            "Export the workflow as JSON, then post it to a running Aeonium. Keys come from the server's environment variables.", "",
            _fence(f"curl -s -X POST '{host}/api/run?stream=0' \\\n  -H 'Content-Type: application/json' \\\n  -d @workflow.aeonium.json", "bash"), "",
            "The response looks like `{\"ok\": true, \"outputs\": {…}, \"errors\": {}}`. Named results come from Output nodes.", ""]
    return "\n".join(out).rstrip() + "\n"


def o_is_leaf(nid, outgoing) -> bool:
    return not any(outgoing[nid].values())
