# CLAUDE.md

## What Aeonium is

Aeonium is a local-first, card-based visual workflow builder where **every card is an HTTP API call** —
"ComfyUI for APIs". Users wire cards (input → API → convert → output) on a canvas, press Run, and watch
each node light up as it executes. Workflows are plain JSON that can be exported, shared, and run from a
script with one `curl`. An optional AI assistant builds or edits workflows from plain language, and a
deterministic (non-AI) describer turns any workflow into Markdown documentation.

Design principles that shape the code:

- **Nodes are data, not code.** A node is one JSON file dropped anywhere under `nodes/`; only the small
  set of builtin ops (input/convert/output) is implemented in Python (`aeonium/engine.py`). Every API
  card — including all 28 bundled ones — is just prefilled configuration of the generic API node.
- **Workflow files are self-contained.** API nodes carry their full `api` config inside the workflow, so
  a file runs even when its node type is not installed on this machine.
- **Safe by default.** No login (bind loopback); keys live in environment variables referenced as
  `{{env:VAR}}`, never in workflow files. Env substitution is host-allowlisted, refused over plain
  HTTP, masked in errors, and never sent across redirects.
- **Minimal stack.** Python 3.10+, Flask + requests only, managed with `uv`. Frontend is vanilla
  JS/CSS with no build step.

## Commands

```bash
uv run main.py                    # start the app at http://127.0.0.1:10987
uv run main.py --host 0.0.0.0 --port 8080
uv run --with pytest pytest       # run the test suite (tests/)
```

`--debug` (Flask debug mode) is refused on non-loopback binds.

## Architecture

```
main.py                argparse launcher -> create_app()
aeonium/__init__.py    create_app(): Flask app factory, wires Registry + Library
aeonium/registry.py    loads nodes/**/*.json, validates them, builds the (env var, host)
                       allowlist from bundled API nodes; install/uninstall user nodes
aeonium/engine.py      parse() + order() (topological, cycle-detecting) + execute():
                       runs nodes in dependency order, yields one event per state change
                       (NDJSON stream); builtin ops (text/number/.../template/make_json/...)
aeonium/api_call.py    the heart of every API card: build_request() expands placeholders
                       and assembles method/url/headers/query/body; call() sends it, caps
                       responses at 20 MB, converts binary to data: URLs, extracts outputs
                       by dotted path, masks secrets in errors
aeonium/convert.py     type coercion (string/number/boolean/json/image/base64) and
                       get_path(): dotted lookup with '*' mapping over lists
aeonium/routes.py      the Flask blueprint: every HTTP endpoint, DNS-rebinding guard,
                       JSON-only POSTs, CSP and security headers
aeonium/library.py     bundled workflows (workflows/*.json, ids "std-...") plus the user's
                       saved ones (workflows/customized/my-<hex>.json); sanitize() strips
                       tokens/secret-looking values before anything is stored
aeonium/recipe.py      the compact "recipe" format the AI reads and writes:
                       catalog() (prompt listing of installed nodes), compact() (workflow ->
                       recipe, secrets omitted), expand() (recipe -> validated workflow,
                       collects ALL problems at once, scrubs secrets the model wrote)
aeonium/ai.py          OpenAI/Ollama-compatible chat client, prompts, validate-and-retry
                       loop (MAX_REPAIRS = 2)
aeonium/describe.py    deterministic Markdown description of a workflow (no AI, offline)
aeonium/templates/     Jinja2 (base.html, index.html)
aeonium/static/js/     vanilla JS: app.js (canvas editor), ai.js, describe.js, api.js (REST panel:
                       docs, curl/Python/JS snippet tester, call log), preview.js, theme.js
nodes/                 node definitions: input/ convert/ output/ api/ user/ (59 files)
workflows/             bundled library workflows (60 files, each with "category")
workflows/customized/  workflows saved from the UI
tests/                 test_engine.py, test_library.py (unittest-style), test_ai.py (pytest)
```

## HTTP API (all JSON)

- `GET /api/nodes`, `POST /api/nodes/reload`, `POST /api/nodes/install`, `DELETE /api/nodes/<type>`
- `GET/POST /api/library`, `GET/PUT/DELETE /api/library/<id>`
- `POST /api/run` — body is a workflow; streams NDJSON events, or one JSON object with `?stream=0`
- `POST /api/wf/<id>/run` — run a saved workflow by library id; body `{"inputs": {node id or card
  title: value}}` fills input cards (`engine.apply_inputs`)
- `POST /api/describe` `{workflow}` → `{markdown}`
- `POST /api/ai/generate` `{settings, mode: "create"|"edit", request, workflow?}` →
  `{workflow, summary, warnings, attempts, markdown}`
- `POST /api/ai/test`

## Node definition structure (`nodes/**/*.json`)

Common fields: `type` (unique id, `a-z0-9._-`, convention `category.name`), `title`, `category`,
`kind` (`"api"` or `"builtin"`), `description`, `outputs` (list of `{name, ...})`, and for builtins
`inputs` and `fields`.

**Builtin node** (`kind: "builtin"`) — logic implemented in `engine.py:run_builtin`:

```json
{
  "type": "convert.template", "title": "Text Template", "category": "Convert",
  "kind": "builtin", "op": "template", "description": "…",
  "fields": [ {"name": "template", "label": "Template", "widget": "textarea", "default": "{{a}}"} ],
  "inputs":  [ {"name": "a", "type": "any"} ],
  "outputs": [ {"name": "text", "type": "string"} ]
}
```

- `op` is one of: `text number boolean json secret image file convert extract template make_json output preview`
- `fields[].widget` is one of `text textarea password select number` (select also has `options`).

**API node** (`kind: "api"`) — pure configuration consumed by `api_call.py`:

```json
{
  "type": "llm.openai_chat", "title": "OpenAI Chat", "category": "LLM", "kind": "api",
  "description": "…", "docs": "https://…",
  "api": {
    "method": "POST", "url": "https://api.openai.com/v1/chat/completions",
    "auth": {"type": "bearer"}, "token": "{{env:OPENAI_API_KEY}}",
    "body_type": "json", "timeout": 180,
    "params": [
      {"name": "model", "in": "body", "type": "string", "value": "gpt-…", "required": true},
      {"name": "system", "in": "body", "type": "string", "target": "messages.0.content",
       "set": {"messages.0.role": "system"}}
    ]
  },
  "outputs": [ {"name": "text", "type": "string", "path": "choices.0.message.content"} ]
}
```

- `api` keys: `method`, `url`, `auth` (`none` | `bearer` | `header` with `name`/`prefix` | `query`
  with `name` | `basic`), `token`, `body_type` (`json`/`form`/`multipart`), `body` (constant base
  body), `timeout` (seconds, clamped 1–600).
- `params[]` keys: `name`, `in` (`body`/`query`/`header`/`path`/`var`), `type` (`string`/`number`/
  `integer`/`boolean`/`json`/`secret`/`file`), `value`, `required`, `multiline`, `target` (real key,
  header or `{placeholder}` name in the URL — dotted paths build nested JSON via `set_path`),
  `set` (extra constants written alongside), `wrap: "list"`.
- `outputs[]` keys: `name`, `path`, `type`, `prefix`. `path` is a dotted path into the parsed
  response (`choices.0.message.content`), `*` maps over a list, `$` is everything, plus the special
  `$status` and `$headers`. Missing paths become a warning, not an error.
- Files in `nodes/user/` (UI installs) sort last so they can never shadow a bundled node, and only
  files *outside* `nodes/user/` may declare `{{env:VAR}}`-permitted hosts.

## Workflow definition structure

```json
{
  "aeonium": "1.0",
  "name": "City weather report",
  "description": "optional, max 300 chars",
  "category": "Getting started", "order": 2, "note": "library metadata (bundled files only)",
  "nodes": [
    { "id": "city", "type": "input.text", "kind": "builtin", "title": "City", "pos": [40, 164],
      "values": {"value": "Shanghai"} },
    { "id": "geo", "type": "weather.geocode", "kind": "api", "title": "Geocode City", "pos": [440, 68],
      "api": { "…": "full config, copied from the node and then editable" },
      "outputs": [ {"name": "latitude", "type": "number", "path": "results.0.latitude"} ] }
  ],
  "links": [ { "from": ["city", "value"], "to": ["geo", "name"] } ]
}
```

- **node**: `id` (unique), `type`, `kind`, `title`, `pos` `[x, y]`, then either `values` (field name →
  value, builtins) or `api` + optional `outputs` (API cards). Every API param is also an input port of
  the same name, plus `url` and `token`.
- **link**: `{"from": [node_id, output_name], "to": [node_id, input_name]}`. Each input takes at most
  ONE link; the graph must be acyclic (enforced by `engine.order`).
- Saved/exported workflows pass through `library.sanitize()`: tokens not of the form
  `{{env:VAR}}`, secret-typed params, and Secret-node values are blanked; size cap 8 MB, 400 nodes.

## Execution model

`engine.execute()` orders nodes topologically and runs them one at a time (single-threaded). A failed
node marks its dependents `skipped` while independent branches still run. Events
(`running`/`done`/`error`/`skipped`, then a final `done` with `ok` and named outputs) stream as
NDJSON; `output.result` nodes produce the named entries in the final `outputs` object.

Placeholder expansion (in `api_call.build_request`) happens **only in text typed into the node**,
never in values arriving over links — so one API's response cannot pull secrets into the next request:
- `{{env:VAR}}` — allowed only when `VAR` starts with `AEONIUM_` or a bundled node declares it for
  that URL's host; HTTPS-only except loopback.
- `{{name}}` — inserts another param's value (`var` location params exist for this).
- `{name}` in the URL — filled from `in: "path"` params; `{token}` inserts the token.

## AI assistant flow

`ai.generate()` sends the system prompt (intro + reply format + rules + `recipe.catalog(registry)`,
plus the compacted current workflow in edit mode) to any OpenAI- or Ollama-compatible endpoint
configured in the browser. The reply's JSON is extracted (`extract_json` tolerates `<think>` blocks
and code fences), expanded and validated by `recipe.expand()`; all problems are sent back for up to 2
repair rounds. Keys the model writes are discarded — `{{env:VAR}}` survives only for (var, host)
pairs already allowed. The result is additionally scrubbed by `sanitize()`.

## Conventions

- **Always commit to `main` and push when a job is done.** The remote is
  `origin` = `github.com/aeromechanic000/aeonium-the-workflow-ui-for-api-access`.
- Match the existing style: stdlib + Flask/requests only, no new dependencies without a strong
  reason; vanilla JS with no framework/build step; JSON files indented with 2 spaces,
  `ensure_ascii=False`, trailing newline (see `registry.install` / `library._write`).
- Validation style: collect every problem at once and report them together (see `recipe.expand`);
  user-facing error strings are full sentences, often shown verbatim in the UI.
- Never print, log, or store tokens; mask with `api_call.mask()`. Anything saved to disk goes
  through `library.sanitize()` first.
- Model names in bundled LLM cards are only default values — they are expected to go stale and are
  edited per-card, not pinned in code.
