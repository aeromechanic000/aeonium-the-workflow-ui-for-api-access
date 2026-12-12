# Aeonium

Build workflows by connecting cards, like ComfyUI, but every card is an API call.

![logo](aeonium/static/img/aeonium.svg)

## Run

```bash
uv run main.py                         # http://127.0.0.1:10987
uv run main.py --host 0.0.0.0 --port 8080
```

`--host` sets the bind address, `--port` the port (default **10987**). The first run creates a virtual
environment and installs Flask and requests by itself.

Aeonium has no login. The default `127.0.0.1` only accepts connections from your own machine. If you bind
to another address, anyone who can reach the port can run workflows, including ones that use the API keys
in your environment, so put it behind a VPN or reverse proxy with authentication.

## Using it

* **Add nodes** from the library on the left (click, or drag onto the canvas). Search by name or category.
* **Connect** by dragging from a round port on the right of one card to a port on the left of another.
  Double-click a line to remove it. Drag from a connected input to move or drop a line.
* **Run** with the button or `Ctrl+Enter`. Cards show running, done or error. Press the same button
  (now "Stop") to cancel. If one node fails, its downstream nodes are skipped; other branches still run.
* **Library** opens 23 ready-made workflows in categories (Getting started, Text & LLM, Images & Audio,
  Research & Data, Notifications, Developer). Each card shows which environment variables it needs, or
  "No account needed". Search by name, description or key name. Opening one replaces the canvas; you are
  asked first if the current one has changes that are not saved.
* **Save** (`Ctrl+S`) stores the canvas in the **Customized** category, so it appears in the Library next
  time, in any browser that talks to this server. Saving again offers *Update saved workflow* or *Save as new
  copy*. In the Library, hover a saved workflow to **rename** (pencil; Enter saves, Esc cancels) or **delete** it.
  The name box in the top bar and the small chip beside it show whether the canvas is a saved workflow and
  whether it has unsaved changes. Saved files live in `workflows/customized/` and never contain tokens or
  secrets (use `{{env:NAME}}`); uploaded files over 2 KB are left out.
* **Tooltips**: hover or keyboard-focus any top bar button to see what it does.
* **Theme** (drop icon): Daylight, Night or Auto, and a main color (presets or any color). Saved in your browser.
* **Export / Import** a workflow as one `.json` file. Your current canvas is also kept as a draft in the browser.

### Node kinds

| Kind | Nodes |
| --- | --- |
| Input | Text, Number, Toggle, JSON, Secret, Image (upload or URL), File |
| Convert | Convert Type (string, number, integer, boolean, json, image, base64), JSON Extract (`a.b.0.c`, `items.*.id`), Text Template (`{{a}}`…`{{d}}`), Build JSON |
| Output | Preview (text, Markdown, JSON, table, image, audio; shows on the card), Output (a named result, listed in the results panel and returned by the API) |
| API | **API Request** is the blank primary node; every other API card is the same node prefilled |

### The API node

Press **Edit** on any API card to change its method, URL, authentication, body format and timeout, to
**add, rename or remove fields**, and to define **outputs** by response path (`choices.0.message.content`,
`items.*.id`, `$status`, `$` for everything). Each field has a location: `body` (use `a.b.0` for nested keys),
`query`, `header`, `path` (fills `{name}` in the URL) or `var` (usable in `{{name}}` inside other text).
The URL, token and every field also have an input port, so values can arrive from other nodes.

Binary responses (images, audio) become data URLs that Preview shows directly.
**Save as installable node…** turns the configured card into a reusable library node.

### Tokens

Never type a key into a workflow you plan to share. Put it in an environment variable and write
`{{env:OPENAI_API_KEY}}` in the Token box:

```bash
OPENAI_API_KEY=sk-... uv run main.py
```

For safety the server only substitutes an environment variable when either the variable name starts with
`AEONIUM_` (works for any host), or the node file in `nodes/` (not `nodes/user/`) that declares it targets
that variable's own host. So an imported workflow cannot send `OPENAI_API_KEY` to some other server.
Secrets are also refused over plain `http://` (except localhost), masked in error messages, and not sent
across redirects. Exported workflows drop tokens, Secret nodes and secret-looking fields.

## Installing nodes

A node is one JSON file. Drop it anywhere under `nodes/` and press the reload button, or use
**Install node…** in the UI (those are stored in `nodes/user/`). Minimal example:

```json
{
  "type": "user.github-repo",
  "title": "GitHub Repo",
  "category": "Developer",
  "kind": "api",
  "description": "Repository information",
  "api": {
    "method": "GET",
    "url": "https://api.github.com/repos/{owner}/{repo}",
    "auth": { "type": "bearer" },
    "token": "{{env:GITHUB_TOKEN}}",
    "params": [
      { "name": "owner", "in": "path", "type": "string", "value": "pallets" },
      { "name": "repo",  "in": "path", "type": "string", "value": "flask" }
    ]
  },
  "outputs": [
    { "name": "stars", "path": "stargazers_count", "type": "integer" }
  ]
}
```

Param keys: `name`, `in`, `type` (`string number integer boolean json secret file`), `value`, `required`,
`multiline`, `target` (the real key, header or placeholder name), `set` (extra constants to write into the body,
e.g. `{"messages.0.role": "user"}`), `wrap: "list"`. API keys: `method`, `url`, `auth`
(`none`, `bearer`, `header` with `name` and `prefix`, `query` with `name`, `basic`), `token`, `body_type`
(`json`, `form`, `multipart`), `body` (constant base body), `timeout`.
Output keys: `name`, `path`, `type`, `prefix`.

Built-in nodes (`"kind": "builtin"`, with an `op`) are implemented in `aeonium/engine.py`.

Bundled API cards (41 nodes in total): OpenAI, Claude, Gemini, DeepSeek, Qwen, OpenRouter, Ollama and any
OpenAI-compatible server; embeddings, image, transcription and speech; Tavily, Brave, Wikipedia, arXiv;
DeepL; Open-Meteo, exchange rates, Hacker News; GitHub; Feishu and Telegram bots; HTTP echo.
**Model names change often.** They are only default values in each card, so edit the card (or the JSON file)
when a provider retires one.

## Workflow file

```json
{
  "aeonium": "1.0",
  "name": "My workflow",
  "nodes": [
    { "id": "a1", "type": "input.text", "kind": "builtin", "title": "Text", "pos": [40, 80], "values": { "value": "hi" } },
    { "id": "b2", "type": "api.request", "kind": "api", "title": "API Request", "pos": [360, 60],
      "api": { "...": "full API configuration, so the file works even if the node is not installed" },
      "outputs": [ { "name": "response", "path": "$" } ] }
  ],
  "links": [ { "from": ["a1", "value"], "to": ["b2", "some_field"] } ]
}
```

API cards carry their own configuration, so a workflow file is self-contained. Run one from a script:

```bash
curl -s -X POST 'http://127.0.0.1:10987/api/run?stream=0' -H 'Content-Type: application/json' -d @flow.json
# -> {"ok": true, "outputs": {"report": "..."}, "errors": {}}
```

(Without `?stream=0` the response is streamed as one JSON event per line.)

### Adding a workflow to the library

Drop a workflow `.json` into `workflows/` with a `name`, a `category` (use an existing one or invent a new one),
and optionally `description`, `note` (shown in amber) and `order`. Restart Aeonium to pick it up.
The library API: `GET /api/library`, `GET /api/library/<id>`, and for saved workflows `POST /api/library`
(`{name, workflow}`), `PUT /api/library/<id>` (`{name?, workflow?}`), `DELETE /api/library/<id>`.

## Project layout

```
main.py              launcher (--host, --port)
aeonium/             Flask app: registry, engine, api_call, convert, routes
aeonium/templates/   Jinja2 pages        aeonium/static/   css, js, logo and favicon
nodes/               node definitions (input/ convert/ output/ api/ user/)
workflows/           bundled library workflows (one .json each, with a "category")
workflows/customized/ workflows you saved from the UI
tests/               uv run python -m unittest discover -s tests
```

The logo is a drawing of the rosette of *Aeonium arboreum* 'Atropurpureum': dark plum leaves with a
green-bronze heart.
