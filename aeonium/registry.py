"""Loads node definitions from nodes/**/*.json."""
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

TYPE_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,63}$")
ENV_RE = re.compile(r"\{\{\s*env:([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")
PARAM_LOCATIONS = ("body", "query", "header", "path", "var")


class NodeError(ValueError):
    pass


def validate(node: dict) -> dict:
    if not isinstance(node, dict):
        raise NodeError("a node definition must be a JSON object")
    for key in ("type", "title", "kind"):
        if not isinstance(node.get(key), str) or not node[key]:
            raise NodeError(f"missing string field '{key}'")
    if not TYPE_RE.match(node["type"]):
        raise NodeError("'type' may only use a-z, 0-9, '.', '_' and '-' (max 64)")
    if node["kind"] not in ("api", "builtin"):
        raise NodeError("'kind' must be 'api' or 'builtin'")
    node.setdefault("category", "Other")
    node.setdefault("description", "")
    for key in ("outputs", "inputs", "fields"):
        items = node.setdefault(key, [])
        if not isinstance(items, list) or not all(isinstance(i, dict) and i.get("name") for i in items):
            raise NodeError(f"'{key}' must be a list of objects with a 'name'")
    if node["kind"] == "api":
        api = node.get("api")
        if not isinstance(api, dict) or not isinstance(api.get("url", ""), str):
            raise NodeError("an api node needs an 'api' object with a 'url'")
        for p in api.setdefault("params", []):
            if not isinstance(p, dict) or not p.get("name"):
                raise NodeError("every param needs a 'name'")
            if p.setdefault("in", "body") not in PARAM_LOCATIONS:
                raise NodeError(f"param '{p['name']}': 'in' must be one of {PARAM_LOCATIONS}")
    elif not node.get("op"):
        raise NodeError("a builtin node needs an 'op'")
    return node


class Registry:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.user_dir = self.root / "user"
        self.reload()

    def reload(self) -> None:
        self.nodes: dict[str, dict] = {}
        self.errors: list[str] = []
        # (env var, host) pairs that may be used together. Only files placed on disk
        # outside nodes/user/ are trusted to declare them.
        self.env_hosts: set[tuple[str, str]] = set()
        # nodes/user/ sorts last so UI installs can never shadow a shipped node.
        files = sorted(self.root.rglob("*.json"), key=lambda p: (self.user_dir in p.parents, str(p)))
        for path in files:
            rel = path.relative_to(self.root).as_posix()
            try:
                node = validate(json.loads(path.read_text(encoding="utf-8")))
                if node["type"] in self.nodes:
                    raise NodeError(f"duplicate type '{node['type']}'")
            except (OSError, ValueError) as exc:
                self.errors.append(f"{rel}: {exc}")
                continue
            node["installed"] = self.user_dir in path.parents
            self.nodes[node["type"]] = node
            if node["kind"] == "api" and not node["installed"]:
                host = urlsplit(node["api"].get("url", "")).hostname
                for var in ENV_RE.findall(json.dumps(node["api"])):
                    if host:
                        self.env_hosts.add((var, host))

    def install(self, node: dict) -> dict:
        node = validate(node)
        node.pop("installed", None)
        existing = self.nodes.get(node["type"])
        if existing and not existing["installed"]:
            raise NodeError(f"'{node['type']}' is a bundled node; choose another type id")
        self.user_dir.mkdir(parents=True, exist_ok=True)
        path = self.user_dir / f"{node['type']}.json"
        path.write_text(json.dumps(node, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        self.reload()
        return self.nodes[node["type"]]

    def uninstall(self, node_type: str) -> None:
        node = self.nodes.get(node_type)
        if not node or not node["installed"]:
            raise NodeError("only user-installed nodes can be removed here")
        for path in self.user_dir.glob("*.json"):
            try:
                if json.loads(path.read_text(encoding="utf-8")).get("type") == node_type:
                    path.unlink()
            except (OSError, ValueError, AttributeError):
                continue
        self.reload()
