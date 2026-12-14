"""Runs a workflow: nodes execute in dependency order and report as they go."""
import re
import time

from . import api_call
from .convert import convert, get_path, to_string


class WorkflowError(ValueError):
    pass


def parse(workflow: dict):
    if not isinstance(workflow, dict) or not isinstance(workflow.get("nodes"), list):
        raise WorkflowError("workflow must be an object with a 'nodes' list")
    nodes = {}
    for node in workflow["nodes"]:
        if not isinstance(node, dict) or not node.get("id") or not node.get("type"):
            raise WorkflowError("every node needs an 'id' and a 'type'")
        if node["id"] in nodes:
            raise WorkflowError(f"duplicate node id {node['id']}")
        nodes[node["id"]] = node
    incoming = {nid: {} for nid in nodes}
    for link in workflow.get("links") or []:
        try:
            (src, out), (dst, inp) = link["from"], link["to"]
        except (KeyError, TypeError, ValueError):
            raise WorkflowError("links look like {\"from\": [node, output], \"to\": [node, input]}") from None
        if src not in nodes or dst not in nodes:
            raise WorkflowError("a link points to a missing node")
        incoming[dst][inp] = (src, out)
    return nodes, incoming


def order(nodes: dict, incoming: dict) -> list:
    done, result, visiting = set(), [], set()
    for start in nodes:
        stack = [start]
        while stack:
            nid = stack[-1]
            if nid in done:
                stack.pop()
                continue
            pending = [src for src, _ in incoming[nid].values() if src not in done]
            if not pending:
                done.add(nid)
                result.append(nid)
                stack.pop()
            elif nid in visiting:
                raise WorkflowError("the workflow contains a loop")
            else:
                visiting.add(nid)
                stack.extend(pending)
    return result


def apply_inputs(workflow: dict, inputs: dict) -> dict:
    """Fill input cards for a scripted run. A key matches the node id first, then the card title."""
    for node in workflow.get("nodes", []):
        if node.get("kind") != "builtin" or not str(node.get("type", "")).startswith("input."):
            continue
        for key in (node.get("id"), node.get("title")):
            if isinstance(key, str) and key in inputs:
                node.setdefault("values", {})["value"] = inputs[key]
                break
    return workflow


def run_builtin(op: str, values: dict, inputs: dict):
    value = values.get("value")
    if op in ("text", "secret"):
        return {"value": to_string(value)}
    if op == "number":
        return {"value": convert(value if value not in (None, "") else 0, "number")}
    if op == "boolean":
        return {"value": convert(value or False, "boolean")}
    if op == "json":
        return {"value": convert(value or "{}", "json")}
    if op in ("image", "file"):
        data = values.get("url") or value
        if not data:
            raise ValueError("choose a file or enter a URL")
        return {"value": data, "name": values.get("filename", "")}
    if op in ("convert", "extract", "output", "preview") and "value" not in inputs:
        raise ValueError("connect something to the 'value' input")
    if op == "convert":
        return {"value": convert(inputs["value"], values.get("to", "string"))}
    if op == "extract":
        found = get_path(convert(inputs["value"], "json"), values.get("path", "$"))
        if found is None:
            raise ValueError(f"nothing at path '{values.get('path')}'")
        return {"value": found}
    if op == "template":
        def repl(m):
            name = m.group(1)
            root = name.split(".")[0]
            if root not in inputs:
                return m.group(0)
            data = inputs[root]
            if "." in name:
                data = get_path(convert(data, "json"), name.split(".", 1)[1])
            return to_string(data)
        return {"text": re.sub(r"\{\{\s*([\w.*-]+)\s*\}\}", repl, values.get("template", ""))}
    if op == "make_json":
        result = {}
        for slot in ("a", "b", "c", "d"):
            key = (values.get(f"key_{slot}") or "").strip()
            if key and slot in inputs:
                result[key] = inputs[slot]
        return {"value": result}
    if op in ("output", "preview"):
        return {"value": inputs["value"]}
    raise ValueError(f"unknown builtin op '{op}'")


def execute(workflow: dict, registry):
    """Yields one event per state change; the last event has type 'done'."""
    nodes, incoming = parse(workflow)
    sequence = order(nodes, incoming)  # raises before anything is sent
    results, failed, named = {}, set(), {}

    def events():
        for nid in sequence:
            node = nodes[nid]
            links = incoming[nid]
            if any(src in failed for src, _ in links.values()):
                failed.add(nid)
                yield {"type": "node", "id": nid, "status": "skipped", "error": "an upstream node failed"}
                continue
            yield {"type": "node", "id": nid, "status": "running"}
            started = time.perf_counter()
            warning = None
            try:
                inputs = {}
                for name, (src, out) in links.items():
                    if results[src].get(out) is None:
                        raise ValueError(f"input '{name}' received no value from '{out}'")
                    inputs[name] = results[src][out]
                spec = registry.nodes.get(node["type"])
                if node.get("api") is not None or (spec and spec["kind"] == "api"):
                    # The workflow carries its own API config, so it runs even if
                    # the node type is not installed here.
                    api = node.get("api") or spec["api"]
                    outputs = node.get("outputs") or (spec or {}).get("outputs") or [{"name": "response", "path": "$"}]
                    result, warning = api_call.call(api, outputs, inputs, registry.env_hosts)
                elif spec:
                    values = {f["name"]: f.get("default", "") for f in spec["fields"]}
                    values.update(node.get("values") or {})
                    result = run_builtin(spec["op"], values, inputs)
                    if spec["op"] == "output":
                        key = base = to_string(values.get("name")) or "result"
                        n = 2
                        while key in named:
                            key, n = f"{base}_{n}", n + 1
                        named[key] = result["value"]
                else:
                    raise ValueError(f"node type '{node['type']}' is not installed")
            except Exception as exc:  # one failing node must not stop other branches
                failed.add(nid)
                yield {"type": "node", "id": nid, "status": "error", "error": str(exc)}
                continue
            results[nid] = result
            yield {"type": "node", "id": nid, "status": "done", "outputs": result, "warning": warning,
                   "ms": round((time.perf_counter() - started) * 1000)}
        yield {"type": "done", "ok": not failed, "outputs": named}

    return events()
