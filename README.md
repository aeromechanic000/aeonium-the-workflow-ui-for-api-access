<p align="center">
  <img src="aeonium/static/img/aeonium.svg" alt="Aeonium logo: a rosette of Aeonium arboreum 'Atropurpureum'" width="150">
</p>

<h1 align="center">Aeonium</h1>

<p align="center">
  Build workflows by connecting cards, like ComfyUI, but every card is an API call.
</p>

<p align="center">
  <a href="https://docs.astral.sh/uv/"><img src="https://img.shields.io/badge/uv-run%20main.py-DE5FE9?logo=uv&logoColor=white" alt="uv"></a>
  <a href="https://www.python.org/downloads/"><img src="https://img.shields.io/badge/python-3.10%2B-3776AB?logo=python&logoColor=white" alt="Python 3.10 or newer"></a>
  <a href="https://discord.gg/t2NXtx8SVP"><img src="https://img.shields.io/badge/Discord-join%20the%20chat-5865F2?logo=discord&logoColor=white" alt="Join the Discord server"></a>
</p>

---

## Highlights

- **Cards are API calls.** One blank *API Request* card plus ready-made ones, 59 nodes in total (OpenAI, Claude, Gemini, DeepSeek, Qwen, search, translation, weather, GitHub, dictionary, recipes, holidays, world clock, crypto prices, QR codes, math, chat bots and more).
- **Nodes are JSON files.** Drop a file in `nodes/` to install a new card.
- **Workflows are JSON files.** Export, import, or run them from a script with one `curl`.
- **60 ready-made workflows** in a library, plus your own in a *Customized* category.
- **AI assistant.** Describe a workflow (or a change) and any OpenAI- or Ollama-compatible model builds it. You review it before it is saved.
- **Markdown description.** One click explains how a workflow works. No AI involved, and it is exportable next to the JSON.
- **Safe by default.** Keys stay in environment variables, never in workflow files. Daylight and night themes with a color of your choice.

## Quick start

```bash
uv run main.py                         # http://127.0.0.1:10987
uv run main.py --host 0.0.0.0 --port 8080
```

`--host` sets the bind address and `--port` the port (default **10987**). The first run creates a virtual
environment and installs Flask and requests by itself. Python 3.10 or newer is required.

> **No login.** The default `127.0.0.1` only accepts connections from your own machine. If you bind to
> another address, anyone who can reach the port can run workflows, including ones that use the API keys in
> your environment. Put it behind a VPN or a reverse proxy with authentication.

Try it: open **Library**, choose *City weather report*, and press **Run** (no account needed).

## Using the editor

| Action | How |
| --- | --- |
| Add a node | Click it in the left panel, or drag it onto the canvas. Search by name or category. |
| Connect | Drag from a round port on the right of a card to a port on the left of another. Double-click a line to remove it. |
| Run | **Run** or `Ctrl+Enter`. Press again (now *Stop*) to cancel. A failed node makes its dependents *skipped*; other branches still run. |
| Library | 60 workflows in 7 categories, each showing the environment variables it needs. Opening one asks first if the canvas has unsaved changes. |
| Save | `Ctrl+S` stores the canvas in **Customized** (files in `workflows/customized/`, without tokens). In the Library you can rename or delete saved workflows. |
| Describe | A Markdown explanation of the workflow (see below). |
| API | A window with the REST endpoints to call workflows from scripts, a curl/Python/JS code tester you can edit and run, and a log of the API calls (see below). |
| AI | Create or edit a workflow from plain language (see below). |
| Arrange | Tidies the layout into left-to-right columns. |
| Export | A menu: *Workflow (.json)* or *Description (.md)*. **Import** opens a `.json` file. |
| Theme | Daylight, Night or Auto, plus a main color. Saved in your browser. |

Hover any top bar button for a tooltip. The canvas is also kept as a draft in your browser, and a chip next to
the name shows whether it is saved and whether it has unsaved changes.

### AI assistant

Open **AI**, expand **Connection** once, and pick a provider: OpenAI, DeepSeek, Qwen (DashScope), OpenRouter,
Ollama, or any other OpenAI-compatible server. *OpenAI compatible* posts to `<base>/chat/completions`,
*Ollama* to `<base>/api/chat`. Enter the model name and either the name of an environment variable that holds
the key (same rules as [tokens](#keys-and-security)) or paste a key (kept in this browser tab only, never
written to disk). **Test connection** checks the setup. Other settings are remembered in the browser.

- **Create a new workflow:** describe it, review the result (summary, cards, warnings and a "How this
  workflow works" section), then **Save as new workflow and open**. It goes to *Customized*.
- **Edit the current workflow:** describe the change. Cards are tagged added (+), changed (~) or removed (−).
  **Overwrite current workflow…** asks you to confirm first and says whether the saved copy is replaced too.
  **Save as new copy** keeps the original. **Refine result** adds another instruction before you apply it.

What the model receives: your request, the installed nodes (type, fields, parameters, outputs, which key they
need), the rules of the workflow format, and, when editing, the current workflow in compact form. It never
receives tokens, secrets or uploaded files. An invalid answer (unknown node, bad connection, loop, ...) is sent
back with the problems and retried up to twice. Keys the model writes are discarded, and it can only refer to
`{{env:NAME}}` keys that are allowed for that host. When an edited workflow keeps a card, its typed token or
uploaded file is put back only if the card still talks to the same host.

### Calling workflows from scripts

Every saved workflow is a REST endpoint. The **API** button in the top bar opens a window with three
tabs: an *Introduction* to the endpoints, a *Test* tab that builds editable curl, Python and JavaScript
snippets for any library workflow (or the current canvas), runs them against this server and shows the
response, and *Logs* listing every workflow API call this page has made.

```bash
# run a saved workflow by its library id, filling input cards by node id or card title
curl -s -X POST 'http://127.0.0.1:10987/api/wf/std-city-weather/run?stream=0' \
  -H 'Content-Type: application/json' -d '{"inputs": {"city": "Berlin"}}'
# -> {"ok": true, "outputs": {"report": "..."}, "errors": {}}
```

Find ids with `GET /api/library`. Without `?stream=0` the response is streamed as NDJSON events, like
`POST /api/run` (which takes a full workflow JSON inline).

### Workflow description

**Describe** shows a Markdown document written straight from the workflow definition, so it needs no AI and
works offline: what you provide and get, which services are called, what to set up first, the order of the
steps, what each step reads and sends on, every connection, and a `curl` command to run it. Switch between
*Read* and *Markdown*, then **Copy** or **Download .md**. **Export → Description (.md)** saves the same text
without opening the panel. Tokens are never printed.

## Nodes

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

## Keys and security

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

Bundled API cards (59 nodes in total): OpenAI, Claude, Gemini, DeepSeek, Qwen, OpenRouter, Ollama and any
OpenAI-compatible server; embeddings, image, transcription and speech; Tavily, Brave, Wikipedia, arXiv;
DeepL; Open-Meteo weather and air quality, exchange rates, crypto prices, earthquakes, IP location,
Hacker News; GitHub; dictionary, recipes, public holidays, world clock, iTunes songs/podcasts/books,
random facts and dad jokes; math, QR codes, DNS lookup, site status; Feishu, Telegram and Slack bots;
HTTP echo.
**Model names change often.** They are only default values in each card, so edit the card (or the JSON file)
when a provider retires one.

## Workflow file

```json
{
  "aeonium": "1.0",
  "name": "My workflow",
  "description": "Optional, up to 300 characters",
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

Other endpoints: `POST /api/wf/<id>/run` (`{"inputs": {node id or card title: value}}` -> runs a saved
workflow, same response as `/api/run`), `POST /api/describe` (`{workflow}` -> `{markdown}`),
`POST /api/ai/generate`
(`{settings, mode: "create"|"edit", request, workflow?}` -> `{workflow, summary, warnings, attempts, markdown}`)
and `POST /api/ai/test`.

## Project layout

```
main.py                launcher (--host, --port)
aeonium/               Flask app: registry, engine, api_call, convert, routes
aeonium/recipe.py      compact workflow format the AI reads and writes
aeonium/ai.py          OpenAI/Ollama client, prompts, validate-and-retry loop
aeonium/describe.py    Markdown description of a workflow (no AI)
aeonium/templates/     Jinja2 pages
aeonium/static/        css, js, logo and favicon
nodes/                 node definitions (input/ convert/ output/ api/ user/)
workflows/             bundled library workflows (one .json each, with a "category")
workflows/customized/  workflows you saved from the UI
tests/                 uv run --with pytest pytest
```

The logo is a drawing of the rosette of *Aeonium arboreum* 'Atropurpureum': dark plum leaves with a
green-bronze heart.

## Community

Questions, ideas and shared nodes or workflows are welcome on [Discord](https://discord.gg/t2NXtx8SVP).
