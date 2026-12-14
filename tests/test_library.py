"""Run with:  uv run python -m unittest discover -s tests -v"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from aeonium import ROOT, create_app  # noqa: E402
from aeonium.api_call import set_path  # noqa: E402
from aeonium.engine import execute  # noqa: E402
from aeonium.library import Library, LibraryError  # noqa: E402


def simple_workflow(token=""):
    return {"nodes": [
        {"id": "t", "type": "input.text", "values": {"value": "hi"}},
        {"id": "sec", "type": "input.secret", "values": {"value": "sk-live-1"}},
        {"id": "a", "type": "api.request", "kind": "api", "api": {
            "method": "POST", "url": "https://example.com/x", "auth": {"type": "bearer"}, "token": token,
            "params": [{"name": "api_key", "in": "header", "type": "string", "value": "sk-live-2"},
                       {"name": "keep", "in": "body", "type": "string", "value": "visible"},
                       {"name": "envkey", "in": "header", "type": "string", "value": "{{env:MY_KEY}}"}]},
         "outputs": [{"name": "response", "path": "$"}]}],
        "links": [{"from": ["t", "value"], "to": ["a", "keep"]}]}


class LibraryStore(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        shutil.copy(ROOT / "workflows" / "random-picture.json", self.tmp / "random-picture.json")
        self.lib = Library(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_customized_always_listed_last_and_bundled_categories_ordered(self):
        names = [c["name"] for c in self.lib.listing()["categories"]]
        self.assertEqual(names, ["Getting started", "Customized"])

    def test_save_list_get_rename_update_delete(self):
        item = self.lib.save("  My   flow \n", simple_workflow())
        self.assertEqual(item["name"], "My flow")
        self.assertTrue(item["custom"])
        wid = item["id"]
        custom = [c for c in self.lib.listing()["categories"] if c["name"] == "Customized"][0]["items"]
        self.assertEqual([i["id"] for i in custom], [wid])
        self.assertEqual(self.lib.get(wid)["category"], "Customized")

        saved_at = self.lib.get(wid)["saved"]
        renamed = self.lib.update(wid, name="Renamed")
        self.assertEqual(renamed["name"], "Renamed")
        self.assertEqual(self.lib.get(wid)["saved"], saved_at)           # rename does not reorder
        self.assertEqual(len(self.lib.get(wid)["nodes"]), 3)             # and keeps the content

        smaller = {"nodes": simple_workflow()["nodes"][:1], "links": []}
        self.lib.update(wid, workflow=smaller)
        self.assertEqual(len(self.lib.get(wid)["nodes"]), 1)
        self.assertEqual(self.lib.get(wid)["name"], "Renamed")           # name kept when only content changes

        self.lib.delete(wid)
        with self.assertRaises(LibraryError):
            self.lib.get(wid)
        with self.assertRaises(LibraryError):
            self.lib.delete(wid)

    def test_secrets_are_stripped_but_env_placeholders_kept(self):
        item = self.lib.save("s", simple_workflow(token="sk-literal"))
        raw = json.dumps(self.lib.get(item["id"]))
        for leaked in ("sk-literal", "sk-live-1", "sk-live-2"):
            self.assertNotIn(leaked, raw)
        self.assertIn("{{env:MY_KEY}}", raw)
        self.assertIn("visible", raw)
        keep = self.lib.save("env", simple_workflow(token="{{env:OPENAI_API_KEY}}"))
        self.assertIn("{{env:OPENAI_API_KEY}}", json.dumps(self.lib.get(keep["id"])))
        self.assertEqual(keep["requires"], ["MY_KEY", "OPENAI_API_KEY"])

    def test_rejects_bad_input(self):
        for name in ("", "   ", None, 5):
            with self.assertRaises(LibraryError):
                self.lib.save(name, simple_workflow())
        for wf in (None, {}, {"nodes": "x"}, {"nodes": [{"id": 1, "type": "x"}]},
                   {"nodes": [{"id": "a", "type": "t"}], "links": [{"from": ["a", "o"], "to": ["zz", "i"]}]}):
            with self.assertRaises(LibraryError):
                self.lib.save("ok", wf)
        loop = {"nodes": [{"id": "a", "type": "t"}, {"id": "b", "type": "t"}],
                "links": [{"from": ["a", "o"], "to": ["b", "i"]}, {"from": ["b", "o"], "to": ["a", "i"]}]}
        with self.assertRaises(LibraryError):
            self.lib.save("loop", loop)
        self.assertEqual(len(self.lib.save("x" * 500, simple_workflow())["name"]), 80)

    def test_paths_cannot_escape_and_bundled_is_read_only(self):
        for bad in ("../../etc/passwd", "my-../x", "my-ZZZZZZZZ", "std-random-picture", "", "my-1234567"):
            with self.assertRaises(LibraryError):
                self.lib.update(bad, name="x")
            with self.assertRaises(LibraryError):
                self.lib.delete(bad)
        self.assertEqual(self.lib.get("std-random-picture")["name"], "Random picture")
        self.assertTrue((self.tmp / "random-picture.json").exists())


class LibraryHttp(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        shutil.copy(ROOT / "workflows" / "random-picture.json", self.tmp / "random-picture.json")
        self.client = create_app(workflows_dir=self.tmp).test_client()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_full_cycle_over_http(self):
        res = self.client.post("/api/library", json={"name": "Mine", "workflow": simple_workflow()})
        self.assertEqual(res.status_code, 201)
        wid = res.get_json()["item"]["id"]
        self.assertEqual(self.client.put(f"/api/library/{wid}", json={"name": "Better"}).get_json()["item"]["name"], "Better")
        self.assertEqual(self.client.get(f"/api/library/{wid}").get_json()["name"], "Better")
        cats = self.client.get("/api/library").get_json()["categories"]
        self.assertEqual([i["name"] for i in cats[-1]["items"]], ["Better"])
        self.assertEqual(self.client.delete(f"/api/library/{wid}", json={}).status_code, 200)
        self.assertEqual(self.client.get(f"/api/library/{wid}").status_code, 404)
        self.assertEqual(self.client.put(f"/api/library/{wid}", json={"name": "x"}).status_code, 404)

    def test_errors_and_guards(self):
        self.assertEqual(self.client.post("/api/library", json={"name": "", "workflow": simple_workflow()}).status_code, 400)
        self.assertEqual(self.client.post("/api/library", data="{}").status_code, 415)        # needs JSON
        self.assertEqual(self.client.put("/api/library/my-00000000", data="{}").status_code, 415)
        self.assertEqual(self.client.delete("/api/library/std-random-picture", json={}).status_code, 404)


class BundledWorkflowsRun(unittest.TestCase):
    """Every bundled workflow must run end to end. HTTP is replaced by canned responses built from each
    node's own output paths, so this checks wiring (ports, params, conversions), not the real services."""

    @staticmethod
    def fake_response(kwargs, api_nodes, extracts=None):
        node = api_nodes[kwargs["url"].split("?")[0]]
        paths = [o for o in node["outputs"]]
        samples = {"string": "{\"vendor\": \"Sample Co\"}", "number": 1.5, "integer": 3, "boolean": True, "json": {"k": "v"}, "image": "aGk=", "audio": "x"}
        res = mock.MagicMock()
        res.status_code = 200
        res.__enter__.return_value = res
        res.encoding = "utf-8"
        body = {}
        raw_kind = None
        for out in sorted(paths, key=lambda o: o.get("path", "$").count(".")):   # shallow paths first so deeper ones are kept
            path, kind = out.get("path", "$"), out.get("type", "json")
            if path == "$":
                raw_kind = kind
            elif not path.startswith("$"):
                body = set_path(body, path.replace("*", "0"), samples.get(kind, "x"))
        for path in (extracts or {}).get(kwargs["url"], []):   # what Convert-JSON-Extract nodes will look for
            if path not in ("", "$"):
                try:
                    body = set_path(body, path.replace("*", "0"), 1.5)
                except ValueError:
                    pass
        if raw_kind == "audio":
            res.headers = {"Content-Type": "audio/mpeg"}
            res.iter_content.return_value = [b"ID3fake"]
        elif raw_kind == "string":
            res.headers = {"Content-Type": "text/xml"}
            res.iter_content.return_value = [b"<feed><entry>one</entry></feed>"]
        else:
            res.headers = {"Content-Type": "application/json"}
            res.iter_content.return_value = [json.dumps(body or {"ok": True}).encode()]
        return res

    def test_all_bundled_workflows_execute(self):
        registry = create_app().extensions["registry"]
        files = sorted((ROOT / "workflows").glob("*.json"))
        self.assertGreaterEqual(len(files), 20)
        env = {v: "dummy-key" for f in files for v in __import__("re").findall(r"\{\{env:(\w+)\}\}", f.read_text())}
        for path in files:
            with self.subTest(workflow=path.stem):
                wf = json.loads(path.read_text())
                api_nodes = {n["api"]["url"].split("?")[0]: n for n in wf["nodes"] if n.get("api")}
                api_ids = {n["id"]: url for url, n in
                           ((n["api"]["url"].split("?")[0], n) for n in wf["nodes"] if n.get("api"))}
                extracts = {}                                  # url -> paths that JSON Extract nodes read from it
                for n in wf["nodes"]:
                    if n["type"] != "convert.extract":
                        continue
                    for l in wf.get("links", []):
                        if l["to"] == [n["id"], "value"] and l["from"][0] in api_ids:
                            extracts.setdefault(api_ids[l["from"][0]], []).append((n.get("values") or {}).get("path", "$"))
                for n in wf["nodes"]:                         # fill the cards a person would fill in
                    vals = n.get("values")
                    if n["type"] in ("input.text", "input.secret") and vals and not vals["value"]:
                        vals["value"] = "42"
                    if n["type"] == "input.file":
                        vals["value"] = "data:audio/mpeg;base64,SUQz"
                sent = []

                def prefix_request(**kwargs):
                    sent.append(kwargs)
                    for key in api_nodes:
                        head = key.split("{")[0]
                        if kwargs["url"].startswith(head) and (("{" in key) or kwargs["url"] == key):
                            return self.fake_response({"url": key}, api_nodes, extracts)
                    raise AssertionError("unexpected URL " + kwargs["url"])

                with mock.patch.dict(os.environ, env), mock.patch("aeonium.api_call.requests.request", side_effect=prefix_request):
                    events = list(execute(wf, registry))
                failures = [(e["id"], e.get("error")) for e in events if e.get("status") == "error"]
                self.assertEqual(failures, [])
                self.assertTrue(events[-1]["ok"])
                self.assertEqual(len([e for e in events if e.get("status") == "done"]), len(wf["nodes"]))


class RunByIdApi(unittest.TestCase):
    """POST /api/wf/<id>/run must run a saved workflow, with optional input overrides."""

    @classmethod
    def setUpClass(cls):
        app = create_app()
        app.config["TESTING"] = True
        cls.client = app.test_client()
        cls.app = app

    def _mock_http(self, wf):
        api_nodes = {n["api"]["url"].split("?")[0]: n for n in wf["nodes"] if n.get("api")}

        def prefix_request(**kwargs):
            for key in api_nodes:
                head = key.split("{")[0]
                if kwargs["url"].startswith(head) and (("{" in key) or kwargs["url"] == key):
                    return BundledWorkflowsRun.fake_response({"url": key}, api_nodes)
            raise AssertionError("unexpected URL " + kwargs["url"])
        return mock.patch("aeonium.api_call.requests.request", side_effect=prefix_request)

    def test_run_bundled_workflow(self):
        wf = json.loads((ROOT / "workflows" / "morning-dashboard.json").read_text())
        with self._mock_http(wf):
            res = self.client.post("/api/wf/std-morning-dashboard/run?stream=0", json={})
        self.assertEqual(res.status_code, 200)
        body = res.get_json()
        self.assertTrue(body["ok"])
        self.assertIn("dashboard", body["outputs"])
        self.assertEqual(body["errors"], {})

    def test_inputs_by_id_and_by_title(self):
        from aeonium.engine import apply_inputs
        wf = {"nodes": [
            {"id": "city", "type": "input.text", "kind": "builtin", "title": "City", "values": {"value": "x"}},
            {"id": "n2", "type": "input.number", "kind": "builtin", "title": "Count", "values": {"value": 1}},
        ], "links": []}
        apply_inputs(wf, {"city": "Berlin", "Count": 7})
        self.assertEqual(wf["nodes"][0]["values"]["value"], "Berlin")
        self.assertEqual(wf["nodes"][1]["values"]["value"], 7)

    def test_bad_requests(self):
        res = self.client.post("/api/wf/std-no-such-one/run?stream=0", json={})
        self.assertEqual(res.status_code, 404)
        res = self.client.post("/api/wf/std-morning-dashboard/run?stream=0", data=json.dumps([]),
                              content_type="application/json")
        self.assertEqual(res.status_code, 400)
        res = self.client.post("/api/wf/std-morning-dashboard/run?stream=0", json={"inputs": 5})
        self.assertEqual(res.status_code, 400)
        self.assertIn("inputs", res.get_json()["error"])


if __name__ == "__main__":
    unittest.main()
