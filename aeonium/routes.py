import json
from urllib.parse import urlsplit

from flask import (Blueprint, Response, abort, current_app, jsonify, render_template, request,
                   send_from_directory, stream_with_context)

from . import ai
from .describe import describe
from .engine import WorkflowError, apply_inputs, execute
from .library import LibraryError, NotFound, sanitize
from .registry import NodeError

bp = Blueprint("aeonium", __name__)


def registry():
    return current_app.extensions["registry"]


@bp.before_app_request
def guard():
    # Block DNS-rebinding when bound to loopback.
    if current_app.config["BIND_HOST"] in ("127.0.0.1", "localhost", "::1"):
        if urlsplit("//" + request.host).hostname not in ("127.0.0.1", "localhost", "::1"):
            abort(403)
    # Requiring JSON forces a CORS preflight, so other websites cannot trigger actions.
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not request.is_json:
        abort(415)


ACCENT_PRESETS = [
    ("Atropurpureum", "#8e4585"), ("Leaf", "#5f8f4e"), ("Ocean", "#2f7fbf"),
    ("Amber", "#d98324"), ("Rose", "#d6456b"), ("Slate", "#5b6b82"),
]

CSP = ("default-src 'self'; img-src 'self' data: https: http:; media-src 'self' data: https: http:; "
       "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; "
       "object-src 'none'; base-uri 'none'; frame-ancestors 'none'")


@bp.after_app_request
def security_headers(response):
    response.headers.setdefault("Content-Security-Policy", CSP)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    return response


@bp.get("/")
def index():
    return render_template("index.html", presets=ACCENT_PRESETS)


@bp.get("/favicon.ico")
def favicon():
    return send_from_directory(current_app.static_folder + "/img", "favicon.ico")


def node_payload():
    return {"nodes": list(registry().nodes.values()), "errors": registry().errors}


@bp.get("/api/nodes")
def list_nodes():
    return jsonify(node_payload())


@bp.post("/api/nodes/reload")
def reload_nodes():
    registry().reload()
    return jsonify(node_payload())


@bp.post("/api/nodes/install")
def install_node():
    try:
        node = registry().install(request.get_json())
    except NodeError as exc:
        return jsonify(error=str(exc)), 400
    return jsonify(node=node, **node_payload())


@bp.delete("/api/nodes/<node_type>")
def uninstall_node(node_type):
    try:
        registry().uninstall(node_type)
    except NodeError as exc:
        return jsonify(error=str(exc)), 400
    return jsonify(node_payload())


def library():
    return current_app.extensions["library"]


def lib_error(exc):
    return jsonify(error=str(exc)), (404 if isinstance(exc, NotFound) else 400)


@bp.get("/api/library")
def library_list():
    return jsonify(library().listing())


@bp.get("/api/library/<wid>")
def library_get(wid):
    try:
        return jsonify(library().get(wid))
    except LibraryError as exc:
        return lib_error(exc)


@bp.post("/api/library")
def library_save():
    body = request.get_json(silent=True) or {}
    try:
        return jsonify(item=library().save(body.get("name"), body.get("workflow"))), 201
    except LibraryError as exc:
        return lib_error(exc)


@bp.put("/api/library/<wid>")
def library_update(wid):
    body = request.get_json(silent=True) or {}
    try:
        return jsonify(item=library().update(wid, body.get("name"), body.get("workflow")))
    except LibraryError as exc:
        return lib_error(exc)


@bp.delete("/api/library/<wid>")
def library_delete(wid):
    try:
        library().delete(wid)
    except LibraryError as exc:
        return lib_error(exc)
    return jsonify(ok=True)


def _run_response(workflow):
    """Streams NDJSON events. With ?stream=0 returns one JSON object (for scripts)."""
    try:
        events = execute(workflow, registry())
    except WorkflowError as exc:
        return jsonify(error=str(exc)), 400
    if request.args.get("stream") == "0":
        collected = list(events)
        final = collected[-1]
        errors = {e["id"]: e["error"] for e in collected if e.get("status") == "error"}
        return jsonify(ok=final["ok"], outputs=final["outputs"], errors=errors)
    lines = (json.dumps(event, ensure_ascii=False) + "\n" for event in events)
    return Response(stream_with_context(lines), mimetype="application/x-ndjson",
                    headers={"Cache-Control": "no-store"})


@bp.post("/api/run")
def run():
    return _run_response(request.get_json())


@bp.post("/api/wf/<wid>/run")
def run_saved(wid):
    """Run a saved workflow by its library id. The body may fill input cards:
    {"inputs": {"node id or card title": value}}. Same response as /api/run."""
    try:
        workflow = library().get(wid)
    except LibraryError as exc:
        return lib_error(exc)
    body = request.get_json(silent=True)
    if body is None:
        body = {}
    if not isinstance(body, dict):
        return jsonify(error='The body must be a JSON object like {"inputs": {...}}.'), 400
    inputs = body.get("inputs") or {}
    if not isinstance(inputs, dict):
        return jsonify(error="'inputs' must be an object of {node id or card title: value}."), 400
    return _run_response(apply_inputs(workflow, inputs))


# ----------------------------------------------------------------------------- AI + description
def _clean_base(raw):
    """A workflow sent for context or description: validated and stripped of secrets."""
    if raw is None:
        return None
    try:
        return sanitize(raw)
    except LibraryError as exc:
        raise ai.BadRequest(str(exc))


@bp.errorhandler(ai.AIError)
def ai_error(exc):
    return jsonify(error=str(exc)), exc.status


@bp.post("/api/ai/generate")
def ai_generate():
    body = request.get_json(silent=True) or {}
    settings = ai.clean_settings(body.get("settings"))
    mode = body.get("mode", "create")
    base = _clean_base(body.get("workflow")) if mode == "edit" or body.get("workflow") else None
    result = ai.generate(settings, registry(), body.get("request"), mode, base)
    result["markdown"] = describe(result["workflow"], registry(), request.host_url)
    return jsonify(result)


@bp.post("/api/ai/test")
def ai_test():
    body = request.get_json(silent=True) or {}
    settings = ai.clean_settings(body.get("settings"))
    return jsonify(ok=True, reply=ai.test(settings, registry().env_hosts))


@bp.post("/api/describe")
def describe_route():
    body = request.get_json(silent=True) or {}
    wf = _clean_base(body.get("workflow"))
    if not wf or not wf.get("nodes"):
        return jsonify(error="The workflow is empty."), 400
    try:
        return jsonify(markdown=describe(wf, registry(), request.host_url))
    except WorkflowError as exc:
        return jsonify(error=str(exc)), 400
