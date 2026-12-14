"""Workflow library: bundled workflows (workflows/*.json) plus the user's saved
"Customized" ones (workflows/customized/my-<hex>.json)."""
import copy
import json
import os
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path

from .engine import WorkflowError, order, parse
from .registry import ENV_RE

CUSTOM = "Customized"
ORDER = ["Getting started", "Daily life", "Text & LLM", "Images & Audio", "Research & Data", "Notifications", "Developer"]
CUSTOM_ID = re.compile(r"my-[0-9a-f]{8}")
BUNDLED_ID = re.compile(r"std-[a-z0-9][a-z0-9._-]{0,60}")
SENSITIVE = re.compile(r"(token|secret|password|passwd|api[-_]?key|authorization|bearer)", re.I)
ENV_ONLY = re.compile(r"^\s*\{\{\s*env:[A-Za-z_]\w*\s*\}\}\s*$")
MAX_BYTES = 8 * 1024 * 1024
MAX_NODES = 400
MAX_NAME = 80


class LibraryError(ValueError):
    pass


class NotFound(LibraryError):
    pass


def clean_name(name) -> str:
    if not isinstance(name, str):
        raise LibraryError("The name must be text.")
    name = "".join(ch for ch in " ".join(name.split()) if ch.isprintable())
    if not name:
        raise LibraryError("Give the workflow a name.")
    return name[:MAX_NAME]


def sanitize(workflow) -> dict:
    """Validate the structure and strip anything that looks like a stored secret."""
    if not isinstance(workflow, dict) or not isinstance(workflow.get("nodes"), list):
        raise LibraryError("That is not a workflow.")
    if len(workflow["nodes"]) > MAX_NODES:
        raise LibraryError("This workflow has too many nodes.")
    wf = {"aeonium": "1.0", "name": workflow.get("name", ""), "nodes": copy.deepcopy(workflow["nodes"]),
          "links": copy.deepcopy(workflow.get("links") or [])}
    if isinstance(workflow.get("description"), str) and workflow["description"].strip():
        wf["description"] = " ".join(workflow["description"].split())[:300]
    for node in wf["nodes"]:
        if not isinstance(node, dict) or not isinstance(node.get("id"), str) or not isinstance(node.get("type"), str):
            raise LibraryError("Every node needs a text id and type.")
        api = node.get("api")
        if isinstance(api, dict):
            if not ENV_ONLY.match(str(api.get("token") or "")):
                api["token"] = ""
            for p in api.get("params") or []:
                if not isinstance(p, dict):
                    continue
                risky = p.get("type") == "secret" or SENSITIVE.search(str(p.get("name", ""))) or SENSITIVE.search(str(p.get("target", "")))
                if risky and isinstance(p.get("value"), str) and not ENV_ONLY.match(p["value"]):
                    p["value"] = ""
        elif node.get("type") == "input.secret" and isinstance(node.get("values"), dict):
            node["values"]["value"] = ""
    try:
        nodes, incoming = parse(wf)
        order(nodes, incoming)
    except WorkflowError as exc:
        raise LibraryError(str(exc)) from None
    if len(json.dumps(wf)) > MAX_BYTES:
        raise LibraryError("This workflow is too large to save (limit 8 MB). Remove uploaded files first.")
    return wf


class Library:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.custom_dir = self.root / "customized"
        self.reload()

    def reload(self) -> None:
        self.bundled: dict[str, dict] = {}
        self.errors: list[str] = []
        for path in sorted(self.root.glob("*.json")):
            wid = "std-" + path.stem.lower()
            try:
                if not BUNDLED_ID.fullmatch(wid):
                    raise LibraryError("file name may only use a-z, 0-9, '.', '_' and '-'")
                wf = json.loads(path.read_text(encoding="utf-8"))
                nodes, incoming = parse(wf)
                order(nodes, incoming)
                if not isinstance(wf.get("name"), str) or not wf["name"]:
                    raise LibraryError("missing 'name'")
            except (OSError, ValueError) as exc:
                self.errors.append(f"{path.name}: {exc}")
                continue
            self.bundled[wid] = wf

    # -- reading
    def _custom(self) -> list[tuple[str, dict]]:
        found = []
        for path in self.custom_dir.glob("my-*.json"):
            if not CUSTOM_ID.fullmatch(path.stem):
                continue
            try:
                found.append((path.stem, json.loads(path.read_text(encoding="utf-8"))))
            except (OSError, ValueError):
                continue
        found.sort(key=lambda item: item[1].get("saved", ""), reverse=True)
        return found

    @staticmethod
    def _summary(wid: str, wf: dict, custom: bool) -> dict:
        requires = sorted(set(ENV_RE.findall(json.dumps(wf.get("nodes", [])))))
        return {"id": wid, "name": wf.get("name", wid), "description": wf.get("description", ""),
                "category": CUSTOM if custom else str(wf.get("category") or "Other"), "note": wf.get("note", ""),
                "nodes": len(wf.get("nodes", [])), "requires": requires, "custom": custom,
                "saved": wf.get("saved", ""), "order": wf.get("order", 999)}

    def listing(self) -> dict:
        items = [self._summary(i, wf, False) for i, wf in self.bundled.items()]
        items.sort(key=lambda s: (s["order"], s["name"].lower()))
        items += [self._summary(i, wf, True) for i, wf in self._custom()]
        cats: dict[str, list] = {CUSTOM: []}
        for item in items:
            cats.setdefault(item["category"], []).append(item)

        def rank(name):
            if name == CUSTOM:
                return (2, 0, "")
            return (0, ORDER.index(name), "") if name in ORDER else (1, 0, name)

        return {"categories": [{"name": n, "items": cats[n]} for n in sorted(cats, key=rank)], "errors": self.errors}

    def get(self, wid: str) -> dict:
        if wid in self.bundled:
            return copy.deepcopy(self.bundled[wid])
        return self._read_custom(wid)[1]

    def _path(self, wid: str) -> Path:
        if not isinstance(wid, str) or not CUSTOM_ID.fullmatch(wid):
            raise NotFound("No such workflow.")
        return self.custom_dir / f"{wid}.json"

    def _read_custom(self, wid: str):
        path = self._path(wid)
        try:
            return path, json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise NotFound("That saved workflow no longer exists.") from None

    def _write(self, path: Path, wf: dict) -> None:
        self.custom_dir.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(wf, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp, path)

    # -- changing the Customized category
    def save(self, name, workflow) -> dict:
        wf = sanitize(workflow)
        wf.update(name=clean_name(name), category=CUSTOM, saved=_now())
        wid = "my-" + secrets.token_hex(4)
        self._write(self._path(wid), wf)
        return self._summary(wid, wf, True)

    def update(self, wid: str, name=None, workflow=None) -> dict:
        path, current = self._read_custom(wid)
        wf = sanitize(workflow) if workflow is not None else current
        wf["name"] = clean_name(name) if name is not None else current.get("name", "Untitled workflow")
        wf.update(category=CUSTOM, saved=_now() if workflow is not None else current.get("saved", _now()))
        if "description" not in wf and "description" in current:
            wf["description"] = current["description"]
        self._write(path, wf)
        return self._summary(wid, wf, True)

    def delete(self, wid: str) -> None:
        path = self._path(wid)
        try:
            path.unlink()
        except FileNotFoundError:
            raise NotFound("That saved workflow no longer exists.") from None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")
