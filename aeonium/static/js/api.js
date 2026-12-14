/* Workflow REST API panel: introduction, a curl/Python/JS code tester, and a log of API calls. */
window.Aeonium = window.Aeonium || {};
(function (A) {
  'use strict';
  const el = A.el;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const app = A.app;
  const dlg = $('#api');
  const LOG_MAX = 60;

  /* ---------------------------------------------------------------- call log */
  const logs = [];
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    const promise = origFetch(input, init);
    try {
      const u = new URL(url, location.origin);
      if (method === 'POST' && (/^\/api\/run$/.test(u.pathname) || /^\/api\/wf\/[^/]+\/run$/.test(u.pathname))) {
        const t0 = performance.now();
        promise.then(async (res) => {
          let response = '';
          try { response = (await res.clone().text()).slice(0, 4000); } catch (e) { /* body used elsewhere */ }
          logs.unshift({ time: new Date(), method, url: u.pathname + u.search, status: res.status,
                         ms: Math.round(performance.now() - t0),
                         request: String((init && init.body) || '').slice(0, 4000), response });
          if (logs.length > LOG_MAX) logs.length = LOG_MAX;
          paintLogCount();
          if (curTab === 'logs') renderLogs();
        }, () => {});
      }
    } catch (e) { /* not a URL we can parse; pass through */ }
    return promise;
  };

  function paintLogCount() {
    const badge = $('#api-log-count');
    badge.hidden = !logs.length;
    badge.textContent = String(logs.length);
  }

  function renderLogs() {
    const host = $('#api-log-list');
    host.replaceChildren();
    if (!logs.length) { host.append(el('div', { class: 'lib-empty', text: 'No workflow API calls yet. Run the canvas, or try the Test tab.' })); return; }
    logs.forEach((entry, i) => {
      const head = el('div', { class: 'log-head' },
        el('span', { class: 'log-time', text: entry.time.toLocaleTimeString() }),
        el('span', { class: 'log-method', text: entry.method }),
        el('code', { text: entry.url }),
        el('span', { class: 'log-status ' + (entry.status < 400 ? 'ok' : 'err'), text: String(entry.status) }),
        el('span', { class: 'muted', text: entry.ms + ' ms' }));
      let detail = null;
      head.addEventListener('click', () => { detail.hidden = !detail.hidden; });
      detail = el('div', { class: 'log-detail', hidden: true },
        el('div', { class: 'log-part', onclick: (e) => e.stopPropagation() },
          el('h4', { text: 'Request body' }),
          el('pre', { class: 'code wrap', text: pretty(entry.request) })),
        el('div', {},
          el('h4', { text: 'Response' }),
          el('pre', { class: 'code wrap', text: pretty(entry.response) })));
      host.append(el('div', { class: 'log-entry' }, head, detail));
    });
  }
  const pretty = (t) => { try { return JSON.stringify(JSON.parse(t), null, 2); } catch (e) { return t || '(empty)'; } };
  $('#api-log-clear').addEventListener('click', () => { logs.length = 0; paintLogCount(); renderLogs(); });

  /* ---------------------------------------------------------------- tabs */
  let curTab = 'intro';
  function showTab(name) {
    curTab = name;
    $$('[data-api-tab]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.apiTab === name)));
    $('#api-panel-intro').hidden = name !== 'intro';
    $('#api-panel-test').hidden = name !== 'test';
    $('#api-panel-logs').hidden = name !== 'logs';
    if (name === 'logs') renderLogs();
  }
  $$('[data-api-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.apiTab)));
  $('#btn-api').addEventListener('click', () => { dlg.showModal(); refreshPicker(); });
  $('#api-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  /* ---------------------------------------------------------------- introduction */
  const BASE = location.origin;
  $('#api-base-url').textContent = BASE;
  $('#api-intro-example').textContent =
    `curl -s -X POST '${BASE}/api/wf/std-city-weather/run?stream=0' \\\n` +
    `  -H 'Content-Type: application/json' \\\n` +
    `  -d '{"inputs": {"city": "Berlin"}}'\n` +
    `# -> {"ok": true, "outputs": {"report": "..."}, "errors": {}}`;

  /* ---------------------------------------------------------------- test tab: state */
  const T = { wid: null, wf: null, inputs: {}, inputsRaw: '{}', lang: 'curl', edited: false };

  async function refreshPicker() {
    const sel = $('#api-wf');
    let listing;
    try { listing = await app.http('/api/library'); } catch (e) { return app.toast(e.message, true); }
    const prev = T.wid || sel.value;
    sel.replaceChildren();
    sel.append(el('option', { value: '__canvas__', text: 'Current canvas (send the workflow itself)' }));
    for (const c of listing.categories) {
      const group = el('optgroup', { label: `${c.name} (${c.items.length})` });
      for (const it of c.items) group.append(el('option', { value: it.id, text: it.name }));
      if (group.children.length) sel.append(group);
    }
    sel.value = (prev && (prev === '__canvas__' || $$('option', sel).some(o => o.value === prev)))
      ? prev : '__canvas__';
    pickWorkflow();
  }
  $('#api-wf').addEventListener('change', pickWorkflow);
  $('#api-stream').addEventListener('change', regenerate);

  async function pickWorkflow() {
    T.wf = null; T.inputs = {};
    const wid = $('#api-wf').value;
    T.wid = wid === '__canvas__' ? null : wid;
    const box = $('#api-inputs-box');
    box.hidden = !T.wid;
    if (!T.wid) { regenerate(); return; }
    try { T.wf = await app.http('/api/library/' + encodeURIComponent(wid)); }
    catch (e) { app.toast(e.message, true); return; }
    // prefill: one entry per input card, keyed by its node id
    T.inputs = {};
    const rows = [];
    for (const n of T.wf.nodes || []) {
      if (n.kind !== 'builtin' || !String(n.type || '').startsWith('input.')) continue;
      const v = (n.values && n.values.value) ?? '';
      if (typeof v === 'string' && v.length && !v.startsWith('data:')) T.inputs[n.id] = v;
      else if (typeof v === 'number' || typeof v === 'boolean') T.inputs[n.id] = v;
      rows.push(el('span', { class: 'api-in', title: 'Use this key in the Inputs object',
        text: `${n.id} — ${n.title || n.type} (${n.type.slice(6)})` }));
    }
    T.inputsRaw = JSON.stringify(T.inputs, null, 2);
    $('#api-inputs').value = T.inputsRaw;
    $('#api-input-list').replaceChildren(...rows);
    validateInputs();
    regenerate();
  }

  function validateInputs() {
    const err = $('#api-inputs-err');
    try { T.inputs = JSON.parse($('#api-inputs').value || '{}'); err.hidden = true; return true; }
    catch (e) { err.textContent = 'Inputs are not valid JSON: ' + e.message; err.hidden = false; return false; }
  }
  $('#api-inputs').addEventListener('input', () => { if (validateInputs()) regenerate(); });

  /* ---------------------------------------------------------------- snippets */
  function request() {
    const stream = $('#api-stream').checked ? '?stream=0' : '';
    if (T.wid) return { url: `${BASE}/api/wf/${T.wid}/run${stream}`, payload: { inputs: T.inputs } };
    const wf = app.serialize('export');
    return { url: `${BASE}/api/run${stream}`, payload: wf, note: 'secrets and typed tokens are left out' };
  }

  const SNIPPETS = {
    curl(r) {
      return `curl -s -X POST '${r.url}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(r.payload)}'`;
    },
    python(r) {
      return `import json, urllib.request\n\n` +
        `url = "${r.url}"\n` +
        `payload = ${JSON.stringify(r.payload, null, 2)}\n` +
        `req = urllib.request.Request(url, data=json.dumps(payload).encode(),\n` +
        `                             headers={"Content-Type": "application/json"})\n` +
        `with urllib.request.urlopen(req) as res:\n` +
        `    print(res.read().decode())`;
    },
    js(r) {
      return `const url = "${r.url}";\n` +
        `const payload = ${JSON.stringify(r.payload, null, 2)};\n` +
        `const res = await fetch(url, {\n` +
        `  method: "POST",\n` +
        `  headers: {"Content-Type": "application/json"},\n` +
        `  body: JSON.stringify(payload),\n` +
        `});\n` +
        `console.log(res.status, await res.text());`;
    },
  };

  function regenerate() {
    $('#api-reset').hidden = true;
    T.edited = false;
    $('#api-snippet').value = SNIPPETS[T.lang](request());
  }
  $('#api-snippet').addEventListener('input', () => { T.edited = true; $('#api-reset').hidden = false; });
  $('#api-reset').addEventListener('click', regenerate);
  $('#api-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#api-snippet').value); app.toast('Code copied.'); }
    catch (e) { app.toast('Could not copy: ' + e.message, true); }
  });
  $$('[data-api-lang]').forEach(b => b.addEventListener('click', () => {
    T.lang = b.dataset.apiLang;
    $$('[data-api-lang]').forEach(x => x.setAttribute('aria-checked', String(x === b)));
    regenerate();
  }));

  /* ---------------------------------------------------------------- run the edited code */
  function tokenizeCurl(text) {
    const toks = [];
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n') { i++; continue; }
      if (c === '#') { while (i < text.length && text[i] !== '\n') i++; continue; }
      let tok = '', quote = null;
      while (i < text.length) {
        const ch = text[i];
        if (quote) {
          if (ch === '\\' && quote !== "'") { tok += text[i + 1] || ''; i += 2; continue; }
          if (ch === quote) { i++; break; }
          tok += ch; i++; continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
        if (ch === ' ' || ch === '\t' || ch === '\n') break;
        tok += ch; i++;
      }
      toks.push(tok);
    }
    return toks.filter(Boolean);
  }

  function parseCurl(text) {
    const toks = tokenizeCurl(text.replace(/\\\n/g, ' '));
    const req = { method: 'POST', url: '', headers: {}, body: '' };
    const valueFlags = { '-X': 'method', '--request': 'method', '--url': 'url' };
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t === 'curl') continue;
      if (valueFlags[t]) { const v = toks[++i]; if (!v) throw new Error(t + ' is missing its value'); req[valueFlags[t]] = v; }
      else if (t === '-H' || t === '--header') {
        const h = toks[++i];
        const at = h.indexOf(':');
        if (at < 0) throw new Error('-H wants "Name: value"');
        req.headers[h.slice(0, at).trim()] = h.slice(at + 1).trim();
      }
      else if (t === '-d' || t === '--data' || t === '--data-raw' || t === '--data-binary') req.body = toks[++i] || '';
      else if (t.startsWith('-')) continue;                       // -s, -L, --compressed …
      else if (!req.url) req.url = t;
    }
    if (!/^https?:\/\//.test(req.url)) throw new Error('no http(s) URL found in the snippet');
    return req;
  }

  function extractString(text, name) {
    const m = text.match(new RegExp(name + '\\s*=\\s*"([^"\\n]+)"'));
    return m && m[1];
  }
  function extractObject(text, name) {
    const at = text.indexOf(name);
    if (at < 0) return null;
    const start = text.indexOf('{', at);
    if (start < 0) return null;
    let depth = 0, quote = null, esc = false;
    for (let j = start; j < text.length; j++) {
      const c = text[j];
      if (quote) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'") quote = c;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (!depth) {
          const raw = text.slice(start, j + 1).replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false')
            .replace(/\bNone\b/g, 'null').replace(/'/g, '"');
          return JSON.parse(raw);
        }
      }
    }
    return null;
  }
  function parsePython(text) {
    const url = extractString(text, 'url');
    if (!url) throw new Error('no "url = …" line found');
    return { method: 'POST', url, headers: { 'Content-Type': 'application/json' },
             body: JSON.stringify(extractObject(text, 'payload') ?? {}) };
  }
  function parseJs(text) {
    const url = extractString(text, 'url') || extractString(text, 'const url');
    if (!url) throw new Error('no url found');
    return { method: 'POST', url, headers: { 'Content-Type': 'application/json' },
             body: JSON.stringify(extractObject(text, 'payload') ?? {}) };
  }

  $('#api-run').addEventListener('click', async () => {
    const status = $('#api-run-status');
    const parsers = { curl: parseCurl, python: parsePython, js: parseJs };
    let req;
    try { req = parsers[T.lang]($('#api-snippet').value); }
    catch (e) { status.textContent = ''; return app.toast('Could not read the snippet: ' + e.message, true); }
    const out = $('#api-response');
    const body = $('#api-resp-body');
    $('#api-resp-meta').textContent = '';
    body.textContent = 'Waiting for ' + req.method + ' ' + req.url + ' …';
    out.hidden = false;
    const t0 = performance.now();
    try {
      const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body });
      const text = await res.text();
      $('#api-resp-meta').textContent = `HTTP ${res.status} · ${Math.round(performance.now() - t0)} ms · ${text.length} chars`;
      body.textContent = text.length > 20000 ? text.slice(0, 20000) + '\n… (truncated for display)' : pretty(text);
    } catch (e) {
      $('#api-resp-meta').textContent = 'failed';
      body.textContent = String(e);
    }
  });
})(window.Aeonium);
