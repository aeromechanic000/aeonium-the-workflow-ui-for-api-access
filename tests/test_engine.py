"""Run with:  uv run python -m unittest discover -s tests -v"""
import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from aeonium import create_app  # noqa: E402
from aeonium.api_call import build_request, set_path  # noqa: E402
from aeonium.convert import convert, get_path  # noqa: E402
from aeonium.engine import WorkflowError, execute  # noqa: E402

SEEN = []


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", headers=None):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        SEEN.append(("GET", self.path, dict(self.headers), b""))
        if self.path.startswith("/redirect"):
            return self._send(302, b"", headers={"Location": "http://127.0.0.1:1/steal"})
        if self.path.startswith("/png"):
            return self._send(200, b"\x89PNG-fake", "image/png")
        if self.path.startswith("/fail"):
            return self._send(401, {"error": "bad key sk-secret-123"})
        self._send(200, {"results": [{"name": "Ann", "n": 1}, {"name": "Bo", "n": 2}], "path": self.path})

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        SEEN.append(("POST", self.path, dict(self.headers), body))
        data = json.loads(body or b"{}")
        text = data["messages"][-1]["content"] if data.get("messages") else json.dumps(data)
        self._send(200, {"choices": [{"message": {"content": "echo: " + text}}]})


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = HTTPServer(("127.0.0.1", 0), Handler)
        cls.base = f"http://127.0.0.1:{cls.srv.server_port}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.registry = create_app().extensions["registry"]

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def setUp(self):
        SEEN.clear()

    def run_wf(self, wf):
        return list(execute(wf, self.registry))


class Units(unittest.TestCase):
    def test_conversions(self):
        self.assertEqual(convert("1,234", "number"), 1234)
        self.assertEqual(convert("3.7", "integer"), 3)
        self.assertIs(convert("yes", "boolean"), True)
        self.assertEqual(convert('```json\n{"a": 1}\n```', "json"), {"a": 1})
        self.assertTrue(convert("aGk=", "image").startswith("data:image/png;base64,"))
        with self.assertRaises(ValueError):
            convert("abc", "number")
        with self.assertRaises(ValueError):
            convert("nan", "number")

    def test_paths(self):
        data = {"a": [{"b": 1}, {"b": 2}], "c": {"d": "x"}}
        self.assertEqual(get_path(data, "a.1.b"), 2)
        self.assertEqual(get_path(data, "a.*.b"), [1, 2])
        self.assertEqual(get_path(data, "c.d"), "x")
        self.assertIsNone(get_path(data, "a.9.b"))
        self.assertEqual(get_path(data, "$"), data)

    def test_set_path(self):
        self.assertEqual(set_path({}, "messages.1.content", "hi"), {"messages": [None, {"content": "hi"}]})
        self.assertEqual(set_path({}, "a.b", 1), {"a": {"b": 1}})


class Engine(Base):
    def api_node(self, nid, path, params=None, outputs=None, token="", auth="none", method="GET", **extra):
        api = {"method": method, "url": self.base + path, "auth": {"type": auth}, "token": token,
               "params": params or [], **extra}
        return {"id": nid, "type": "api.request", "kind": "api", "api": api,
                "outputs": outputs or [{"name": "response", "path": "$"}, {"name": "status", "path": "$status"}]}

    def test_chain_with_template_and_output(self):
        wf = {"nodes": [
            {"id": "t", "type": "input.text", "values": {"value": "hello"}},
            self.api_node("chat", "/v1/chat", method="POST", token="{{env:AEONIUM_TEST_KEY}}", auth="bearer",
                          params=[{"name": "prompt", "in": "body", "target": "messages.0.content",
                                   "set": {"messages.0.role": "user"}, "required": True}],
                          outputs=[{"name": "text", "path": "choices.0.message.content", "type": "string"}]),
            {"id": "o", "type": "output.result", "values": {"name": "answer"}}],
            "links": [{"from": ["t", "value"], "to": ["chat", "prompt"]},
                      {"from": ["chat", "text"], "to": ["o", "value"]}]}
        os.environ["AEONIUM_TEST_KEY"] = "sk-secret-123"
        events = self.run_wf(wf)
        self.assertTrue(events[-1]["ok"], events)
        self.assertEqual(events[-1]["outputs"], {"answer": "echo: hello"})
        method, path, headers, body = SEEN[0]
        self.assertEqual(headers["Authorization"], "Bearer sk-secret-123")
        self.assertEqual(json.loads(body), {"messages": [{"role": "user", "content": "hello"}]})

    def test_env_var_not_allowed_for_unrelated_host(self):
        os.environ["OPENAI_API_KEY"] = "sk-should-not-leak"
        wf = {"nodes": [self.api_node("a", "/x", token="{{env:OPENAI_API_KEY}}", auth="bearer")], "links": []}
        events = self.run_wf(wf)
        err = [e for e in events if e.get("status") == "error"][0]["error"]
        self.assertIn("not allowed for host", err)
        self.assertEqual(SEEN, [])

    def test_plain_http_secret_to_non_loopback_refused(self):
        os.environ["AEONIUM_PLAIN"] = "abc"
        with self.assertRaises(ValueError):
            build_request({"url": "http://example.com/x", "auth": {"type": "bearer"}, "token": "{{env:AEONIUM_PLAIN}}",
                           "params": []}, {}, set())

    def test_linked_values_never_expand_env(self):
        os.environ["AEONIUM_LEAK"] = "leaked"
        wf = {"nodes": [{"id": "t", "type": "input.text", "values": {"value": "{{env:AEONIUM_LEAK}}"}},
                        self.api_node("a", "/x", method="POST", params=[{"name": "msg", "in": "body"}])],
              "links": [{"from": ["t", "value"], "to": ["a", "msg"]}]}
        self.run_wf(wf)
        self.assertEqual(json.loads(SEEN[0][3]), {"msg": "{{env:AEONIUM_LEAK}}"})

    def test_error_masks_secret_and_skips_downstream(self):
        os.environ["AEONIUM_BAD"] = "sk-secret-123"
        wf = {"nodes": [self.api_node("a", "/fail", token="{{env:AEONIUM_BAD}}", auth="bearer"),
                        {"id": "p", "type": "output.preview", "values": {}}],
              "links": [{"from": ["a", "response"], "to": ["p", "value"]}]}
        events = self.run_wf(wf)
        err = next(e for e in events if e["id"] == "a" and e["status"] == "error")["error"]
        self.assertIn("HTTP 401", err)
        self.assertNotIn("sk-secret-123", err)
        self.assertEqual(next(e for e in events if e["id"] == "p" and e["status"] != "running")["status"], "skipped")
        self.assertFalse(events[-1]["ok"])

    def test_redirect_not_followed_with_secret(self):
        os.environ["AEONIUM_R"] = "tok"
        wf = {"nodes": [self.api_node("a", "/redirect", token="{{env:AEONIUM_R}}", auth="bearer")], "links": []}
        events = self.run_wf(wf)
        self.assertIn("not followed", next(e for e in events if e.get("status") == "error")["error"])

    def test_binary_response_becomes_data_url_and_path_params(self):
        wf = {"nodes": [self.api_node("a", "/png/{name}", params=[{"name": "name", "in": "path", "value": "a b/c"}],
                                      outputs=[{"name": "image", "path": "$", "type": "image"}])], "links": []}
        events = self.run_wf(wf)
        out = events[-2]["outputs"]["image"]
        self.assertTrue(out.startswith("data:image/png;base64,"))
        self.assertEqual(SEEN[0][1], "/png/a%20b%2Fc")

    def test_convert_extract_make_json(self):
        wf = {"nodes": [self.api_node("a", "/list", outputs=[{"name": "r", "path": "results"}]),
                        {"id": "e", "type": "convert.extract", "values": {"path": "*.name"}},
                        {"id": "j", "type": "convert.make_json", "values": {"key_a": "names"}},
                        {"id": "o", "type": "output.result", "values": {"name": "r"}}],
              "links": [{"from": ["a", "r"], "to": ["e", "value"]}, {"from": ["e", "value"], "to": ["j", "a"]},
                        {"from": ["j", "value"], "to": ["o", "value"]}]}
        events = self.run_wf(wf)
        self.assertEqual(events[-1]["outputs"], {"r": {"names": ["Ann", "Bo"]}})

    def test_loop_and_bad_workflows_rejected_before_running(self):
        loop = {"nodes": [{"id": "a", "type": "convert.type", "values": {}}, {"id": "b", "type": "convert.type", "values": {}}],
                "links": [{"from": ["a", "value"], "to": ["b", "value"]}, {"from": ["b", "value"], "to": ["a", "value"]}]}
        with self.assertRaises(WorkflowError):
            execute(loop, self.registry)
        for bad in ({}, {"nodes": [{"id": "x"}]}, {"nodes": [], "links": [{"from": "x", "to": "y"}]}):
            with self.assertRaises(WorkflowError):
                execute(bad, self.registry)


class Http(Base):
    def setUp(self):
        super().setUp()
        self.client = create_app().test_client()

    def test_requires_json_and_host_guard(self):
        self.assertEqual(self.client.post("/api/run", data="{}").status_code, 415)
        self.assertEqual(self.client.get("/", headers={"Host": "evil.example"}).status_code, 403)
        self.assertEqual(self.client.get("/").status_code, 200)

    def test_run_json_mode_and_headers(self):
        wf = {"nodes": [{"id": "t", "type": "input.number", "values": {"value": "7"}},
                        {"id": "o", "type": "output.result", "values": {"name": "n"}}],
              "links": [{"from": ["t", "value"], "to": ["o", "value"]}]}
        res = self.client.post("/api/run?stream=0", json=wf)
        self.assertEqual(res.get_json()["outputs"], {"n": 7})
        self.assertIn("default-src 'self'", res.headers["Content-Security-Policy"])

    def test_install_cannot_shadow_bundled_node(self):
        res = self.client.post("/api/nodes/install", json={"type": "api.request", "title": "x", "kind": "api",
                                                           "api": {"url": "https://x.test"}})
        self.assertEqual(res.status_code, 400)


if __name__ == "__main__":
    unittest.main()
