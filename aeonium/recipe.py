"""The compact "recipe" format used to talk to an AI about workflows.

* catalog(registry)  -> text listing every installed node, for the prompt
* compact(workflow)  -> the current workflow as a short recipe (only differences from node defaults)
* expand(recipe)     -> a full, validated workflow (or RecipeError listing every problem at once)
"""
import copy
import difflib
import json
import re
from urllib.parse import urlsplit

from .engine import WorkflowError, order, parse
from .library import ENV_ONLY, SENSITIVE, LibraryError, clean_name, sanitize
from .registry import ENV_RE, PARAM_LOCATIONS

ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
MAX_NODES = 60
MAX_LINKS = 240
OMITTED = "<uploaded file omitted>"
METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE")
BODY_TYPES = ("json", "form", "multipart")
AUTH_TYPES = ("none", "bearer", "header", "query", "basic")
PARAM_TYPES = ("string", "number", "integer", "boolean", "json", "secret", "file")
OUT_TYPES = ("any", "string", "number", "integer", "boolean", "json", "image", "audio")
API_KEYS = ("method", "url", "auth", "token", "body_type", "timeout", "body", "params")
PARAM_KEYS = ("name", "in", "type", "value", "required", "multiline", "target", "set", "wrap")
CAT_ORDER = ["Input", "Convert", "Output", "API", "LLM"]


class RecipeError(ValueError):
    def __init__(self, problems):
        self.problems = list(problems)
        super().__init__("; ".join(self.problems))


# ----------------------------------------------------------------------------- catalog
def _short(value, limit=48) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    text = text.replace("\n", "\\n")
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _spec_line(spec: dict) -> str:
    head = f'- {spec["type"]} "{spec["title"]}"'
    if spec.get("description"):
        head += f': {spec["description"]}'
    parts = []
    if spec["kind"] == "builtin":
        if spec["inputs"]:
            parts.append("inputs: " + ", ".join(i["name"] for i in spec["inputs"]))
        fields = []
        for f in spec["fields"]:
            if f.get("options"):
                fields.append(f'{f["name"]}∈{"|".join(f["options"])} (default {f.get("default")})')
            else:
                fields.append(f'{f["name"]}={json.dumps(_short(f.get("default", "")), ensure_ascii=False)}')
        if fields:
            parts.append("fields: " + "; ".join(fields))
    else:
        api = spec["api"]
        parts.append(f'{api.get("method", "GET")} {api.get("url", "")}')
        params = []
        for p in api["params"]:
            text = p["name"] + ("*" if p.get("required") else "")
            if p.get("in", "body") != "body":
                text += "@" + p["in"]
            if p.get("type", "string") != "string":
                text += ":" + p["type"]
            if p.get("value") not in ("", None):
                text += "=" + json.dumps(_short(p["value"]), ensure_ascii=False)
            params.append(text)
        parts.append("params: " + (", ".join(params) or "none"))
        env = sorted(set(ENV_RE.findall(json.dumps(api.get("token", "")))))
        if env:
            parts.append("key from env " + ", ".join(env))
    parts.append("outputs: " + ", ".join(f'{o["name"]}:{o.get("type", "any")}' for o in spec["outputs"]))
    return head + " | " + " | ".join(parts)


def catalog(registry) -> str:
    groups: dict[str, list] = {}
    for spec in registry.nodes.values():
        groups.setdefault(spec["category"], []).append(spec)
    names = sorted(groups, key=lambda c: (CAT_ORDER.index(c) if c in CAT_ORDER else 99, c))
    lines = []
    for cat in names:
        lines.append(f"## {cat}")
        lines += [_spec_line(s) for s in sorted(groups[cat], key=lambda s: s["type"])]
    return "\n".join(lines)


# ----------------------------------------------------------------------------- compact
def _host(url) -> str:
    try:
        return urlsplit(str(url)).hostname or ""
    except ValueError:
        return ""


def _sensitive_param(p: dict) -> bool:
    return p.get("type") == "secret" or bool(SENSITIVE.search(str(p.get("name", "")))) or bool(SENSITIVE.search(str(p.get("target", ""))))


def _safe_text(value):
    return value if isinstance(value, str) and ENV_ONLY.match(value) else ""


def compact(workflow: dict, registry) -> dict:
    """The workflow as a short recipe: node defaults are left out and secrets never appear."""
    nodes = []
    for n in workflow.get("nodes", []):
        spec = registry.nodes.get(n.get("type"))
        item = {"id": n["id"], "type": n["type"]}
        if n.get("title") and n["title"] != (spec or {}).get("title"):
            item["title"] = n["title"]
        api = n.get("api")
        if api is not None:
            base = spec["api"] if spec and spec["kind"] == "api" else None
            override = {}
            if base is None:
                override = {k: copy.deepcopy(v) for k, v in api.items() if k in API_KEYS}
                item["outputs"] = copy.deepcopy(n.get("outputs") or [])
            else:
                for k in ("method", "url", "auth", "token", "body_type", "timeout", "body"):
                    if api.get(k) != base.get(k) and (k in api or k in base):
                        override[k] = copy.deepcopy(api.get(k))
                shape = lambda ps: [{k: v for k, v in p.items() if k != "value"} for p in ps]  # noqa: E731
                if shape(api.get("params", [])) != shape(base["params"]):
                    override["params"] = copy.deepcopy(api.get("params", []))
                else:
                    changed = {p["name"]: p.get("value", "") for p, b in zip(api["params"], base["params"])
                               if p.get("value", "") != b.get("value", "") and not (_sensitive_param(p) and not ENV_ONLY.match(str(p.get("value", ""))))}
                    if changed:
                        item["params"] = changed
                if n.get("outputs") != spec["outputs"]:
                    item["outputs"] = copy.deepcopy(n.get("outputs") or [])
            if "token" in override:
                override["token"] = _safe_text(override["token"])
            if isinstance(override.get("params"), list):
                for p in override["params"]:
                    if _sensitive_param(p) and not ENV_ONLY.match(str(p.get("value", ""))):
                        p["value"] = ""
            if override:
                item["api"] = override
        else:
            defaults = {f["name"]: f.get("default", "") for f in (spec or {}).get("fields", [])}
            values = {}
            for k, v in (n.get("values") or {}).items():
                if n["type"] == "input.secret" and k == "value":
                    continue
                if isinstance(v, str) and v.startswith("data:") and len(v) > 200:
                    v = OMITTED
                if k not in defaults or v != defaults[k]:
                    values[k] = v
            if values:
                item["values"] = values
        nodes.append(item)
    links = [[l["from"][0], l["from"][1], l["to"][0], l["to"][1]] for l in workflow.get("links", [])]
    out = {"name": workflow.get("name", ""), "nodes": nodes, "links": links}
    if workflow.get("description"):
        out["description"] = workflow["description"]
    return out


# ----------------------------------------------------------------------------- expand
def pairs_from(workflow) -> set:
    """(env var, host) pairs already present in a workflow, so editing keeps its working keys."""
    found = set()
    for n in (workflow or {}).get("nodes", []):
        api = n.get("api") if isinstance(n, dict) else None
        if isinstance(api, dict):
            host = _host(api.get("url", ""))
            for var in ENV_RE.findall(json.dumps([api.get("token", ""), api.get("params", [])])):
                found.add((var, host))
    return found


def node_ports(node: dict, spec: dict | None):
    if node.get("api") is not None:
        return ["url", "token"] + [p["name"] for p in node["api"]["params"]], [o["name"] for o in node["outputs"]]
    return [i["name"] for i in spec["inputs"]], [o["name"] for o in spec["outputs"]]


def _scalar(value, params_type="string"):
    """Param/field values are stored as scalars; structures become JSON text."""
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, indent=2)
    if value is None:
        return ""
    if isinstance(value, bool) or (isinstance(value, (int, float)) and params_type in ("number", "integer", "boolean")):
        return value
    return value if isinstance(value, str) else str(value)


def _apply_api(nid, api, override, problems):
    if not isinstance(override, dict):
        problems.append(f"node '{nid}': 'api' must be an object")
        return
    for key, val in override.items():
        if key not in API_KEYS:
            problems.append(f"node '{nid}': unknown api key '{key}' (allowed: {', '.join(API_KEYS)})")
        elif key == "method":
            if isinstance(val, str) and val.upper() in METHODS:
                api["method"] = val.upper()
            else:
                problems.append(f"node '{nid}': api.method must be one of {', '.join(METHODS)}")
        elif key == "url":
            if isinstance(val, str) and re.match(r"^https?://", val.strip()):
                api["url"] = val.strip()
            else:
                problems.append(f"node '{nid}': api.url must start with http:// or https://")
        elif key == "auth":
            if isinstance(val, dict) and val.get("type", "none") in AUTH_TYPES:
                api["auth"] = {k: v for k, v in val.items() if k in ("type", "name", "prefix") and isinstance(v, str)}
                api["auth"].setdefault("type", "none")
            else:
                problems.append(f"node '{nid}': api.auth.type must be one of {', '.join(AUTH_TYPES)}")
        elif key == "token":
            api["token"] = val if isinstance(val, str) else ""
        elif key == "body_type":
            if val in BODY_TYPES:
                api["body_type"] = val
            else:
                problems.append(f"node '{nid}': api.body_type must be one of {', '.join(BODY_TYPES)}")
        elif key == "timeout":
            if isinstance(val, (int, float)) and not isinstance(val, bool) and 1 <= val <= 600:
                api["timeout"] = val
            else:
                problems.append(f"node '{nid}': api.timeout must be a number of seconds between 1 and 600")
        elif key == "body":
            if isinstance(val, dict):
                api["body"] = val
            else:
                problems.append(f"node '{nid}': api.body must be an object")
        elif key == "params":
            params, names = [], set()
            if not isinstance(val, list):
                problems.append(f"node '{nid}': api.params must be a list")
                continue
            for i, p in enumerate(val):
                if not isinstance(p, dict) or not isinstance(p.get("name"), str) or not p["name"].strip():
                    problems.append(f"node '{nid}': api.params[{i}] needs a text 'name'")
                    continue
                name = p["name"].strip()
                if name in names or name in ("url", "token"):
                    problems.append(f"node '{nid}': param name '{name}' is duplicated or reserved")
                    continue
                if p.get("in", "body") not in PARAM_LOCATIONS:
                    problems.append(f"node '{nid}': param '{name}': 'in' must be one of {', '.join(PARAM_LOCATIONS)}")
                    continue
                if p.get("type", "string") not in PARAM_TYPES:
                    problems.append(f"node '{nid}': param '{name}': 'type' must be one of {', '.join(PARAM_TYPES)}")
                    continue
                clean = {k: v for k, v in p.items() if k in PARAM_KEYS}
                clean.update(name=name, value=_scalar(p.get("value", ""), p.get("type", "string")))
                clean.setdefault("in", "body")
                clean.setdefault("type", "string")
                names.add(name)
                params.append(clean)
            api["params"] = params


def _scrub_api(nid, api, allowed, warnings):
    """Models may not introduce secrets: keys are only kept for hosts they were already allowed for."""
    host = _host(api.get("url", ""))

    def fix(text, where):
        if not isinstance(text, str) or not text:
            return text

        def repl(m):
            if (m.group(1), host) in allowed:
                return m.group(0)
            warnings.append(f"node '{nid}': removed {{{{env:{m.group(1)}}}}} from {where} (not allowed for host '{host or '?'}'; type it yourself if you want it)")
            return ""
        return ENV_RE.sub(repl, text)

    token = api.get("token", "")
    if token and not ENV_ONLY.match(token):
        warnings.append(f"node '{nid}': removed a literal token. Use an environment variable, or type the token into the card yourself.")
        token = ""
    api["token"] = fix(token, "token")
    for p in api.get("params", []):
        value = p.get("value")
        if isinstance(value, str) and value:
            if _sensitive_param(p) and not ENV_ONLY.match(value):
                warnings.append(f"node '{nid}': cleared secret-looking value of '{p['name']}'")
                p["value"] = ""
            else:
                p["value"] = fix(value, f"field '{p['name']}'")


def expand(recipe, registry, base=None):
    """Recipe -> full workflow. Returns (workflow, warnings). Raises RecipeError with every problem found."""
    if not isinstance(recipe, dict):
        raise RecipeError(["The reply must be a JSON object with 'nodes' and 'links'."])
    raw_nodes, raw_links = recipe.get("nodes"), recipe.get("links", [])
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise RecipeError(["'nodes' must be a non-empty list."])
    if len(raw_nodes) > MAX_NODES or not isinstance(raw_links, list) or len(raw_links) > MAX_LINKS:
        raise RecipeError([f"Too large: use at most {MAX_NODES} nodes and {MAX_LINKS} links."])
    base_nodes = {n["id"]: n for n in (base or {}).get("nodes", []) if isinstance(n, dict) and isinstance(n.get("id"), str)}
    allowed = set(registry.env_hosts) | pairs_from(base)
    problems, warnings, nodes, specs = [], [], [], {}

    for i, r in enumerate(raw_nodes):
        if not isinstance(r, dict):
            problems.append(f"nodes[{i}] must be an object")
            continue
        nid, typ = r.get("id"), r.get("type")
        if not isinstance(nid, str) or not ID_RE.match(nid):
            problems.append(f"nodes[{i}]: 'id' must be 1-40 letters, digits, '_' or '-'")
            continue
        if nid in specs:
            problems.append(f"node id '{nid}' is used twice")
            continue
        spec = registry.nodes.get(typ)
        if spec is None:
            close = difflib.get_close_matches(str(typ), list(registry.nodes), n=3)
            problems.append(f"node '{nid}': unknown type '{typ}'" + (f" (did you mean {', '.join(close)}?)" if close else ""))
            specs[nid] = None
            continue
        title = r.get("title") if isinstance(r.get("title"), str) and r["title"].strip() else spec["title"]
        node = {"id": nid, "type": typ, "kind": spec["kind"], "title": " ".join(title.split())[:60], "pos": [0, 0]}
        old = base_nodes.get(nid) or {}
        if spec["kind"] == "builtin":
            fields = {f["name"]: f for f in spec["fields"]}
            values = {k: f.get("default", "") for k, f in fields.items()}
            given = r.get("values") or {}
            if not isinstance(given, dict):
                problems.append(f"node '{nid}': 'values' must be an object")
                given = {}
            for k, v in given.items():
                f = fields.get(k)
                if f is None:
                    problems.append(f"node '{nid}' ({typ}): unknown field '{k}'. Fields: {', '.join(fields) or 'none'}")
                    continue
                if v == OMITTED:
                    v = (old.get("values") or {}).get(k, "")
                if f.get("options") and v not in f["options"]:
                    problems.append(f"node '{nid}': field '{k}' must be one of {', '.join(map(str, f['options']))}")
                    continue
                values[k] = _scalar(v) if f.get("widget") in ("textarea", "text", "password") else (v if isinstance(v, (str, int, float, bool)) else _scalar(v))
            if typ == "input.secret":
                values["value"] = ""
            node["values"] = values
        else:
            api = copy.deepcopy(spec["api"])
            outputs = copy.deepcopy(spec["outputs"])
            if r.get("api") is not None:
                _apply_api(nid, api, r["api"], problems)
            given = r.get("params") or {}
            if not isinstance(given, dict):
                problems.append(f"node '{nid}': 'params' must be an object {{name: value}}")
                given = {}
            by_name = {p["name"]: p for p in api["params"]}
            for k, v in given.items():
                if k not in by_name:
                    problems.append(f"node '{nid}' ({typ}): unknown param '{k}'. Params: {', '.join(by_name) or 'none'}")
                else:
                    by_name[k]["value"] = _scalar(v, by_name[k].get("type", "string"))
            if r.get("outputs") is not None:
                outs, seen = [], set()
                if not isinstance(r["outputs"], list):
                    problems.append(f"node '{nid}': 'outputs' must be a list")
                else:
                    for j, o in enumerate(r["outputs"]):
                        if not isinstance(o, dict) or not isinstance(o.get("name"), str) or not o["name"].strip() or o["name"] in seen:
                            problems.append(f"node '{nid}': outputs[{j}] needs a unique text 'name'")
                            continue
                        seen.add(o["name"])
                        kind = o.get("type", "any")
                        outs.append({"name": o["name"].strip(), "path": str(o.get("path", "$")), "type": kind if kind in OUT_TYPES else "any",
                                     **({"prefix": o["prefix"]} if isinstance(o.get("prefix"), str) else {})})
                    if outs:
                        outputs = outs
            if not isinstance(api.get("params"), list):
                api["params"] = []
            _scrub_api(nid, api, allowed, warnings)
            node["api"], node["outputs"] = api, outputs
        specs[nid] = spec
        nodes.append(node)

    by_id = {n["id"]: n for n in nodes}
    ports = {nid: node_ports(n, specs[nid]) for nid, n in by_id.items()}
    links, used = [], set()
    for i, l in enumerate(raw_links):
        try:
            if isinstance(l, (list, tuple)) and len(l) == 4:
                a, ao, b, bi = l
            elif isinstance(l, dict):
                (a, ao), (b, bi) = l["from"], l["to"]
            else:
                raise ValueError
        except (ValueError, KeyError, TypeError):
            problems.append(f"links[{i}] must look like [from_id, output_name, to_id, input_name]")
            continue
        if a not in specs or b not in specs:
            problems.append(f"links[{i}]: unknown node id '{a if a not in specs else b}'")
            continue
        if a not in ports or b not in ports:
            continue  # the node itself was already reported
        if ao not in ports[a][1]:
            problems.append(f"links[{i}]: node '{a}' has no output '{ao}'. Its outputs: {', '.join(ports[a][1])}")
        elif bi not in ports[b][0]:
            problems.append(f"links[{i}]: node '{b}' has no input '{bi}'. Its inputs: {', '.join(ports[b][0]) or 'none'}")
        elif (b, bi) in used:
            problems.append(f"links[{i}]: input '{bi}' of node '{b}' already has a link (an input takes one link)")
        elif a == b:
            problems.append(f"links[{i}]: node '{a}' cannot link to itself")
        else:
            used.add((b, bi))
            links.append({"from": [a, ao], "to": [b, bi]})

    if problems:
        raise RecipeError(problems)

    name = recipe.get("name") if isinstance(recipe.get("name"), str) and recipe["name"].strip() else "AI workflow"
    workflow = {"aeonium": "1.0", "name": clean_name(name), "nodes": nodes, "links": links}
    try:
        nodes_map, incoming = parse(workflow)
        order(nodes_map, incoming)
    except WorkflowError as exc:
        raise RecipeError([str(exc) + ". Remove a link to break the loop."]) from None

    linked = {(l["to"][0], l["to"][1]) for l in links}
    for n in nodes:
        if n.get("api") is not None:
            for p in n["api"]["params"]:
                if p.get("required") and p.get("value") in ("", None) and (n["id"], p["name"]) not in linked:
                    warnings.append(f"node '{n['id']}': required field '{p['name']}' is empty and not connected")
        elif n["type"] in ("convert.type", "convert.extract", "output.preview", "output.result") and (n["id"], "value") not in linked:
            warnings.append(f"node '{n['id']}' ({n['title']}): nothing is connected to its 'value' input")
    if not any(n["type"] in ("output.preview", "output.result") for n in nodes):
        warnings.append("The workflow has no Preview or Output node, so you will not see its result.")

    try:
        workflow = sanitize(workflow)
    except LibraryError as exc:
        raise RecipeError([str(exc)]) from None
    if isinstance(recipe.get("description"), str) and recipe["description"].strip():
        workflow["description"] = " ".join(recipe["description"].split())[:300]
    return workflow, warnings
