// AI assistant: create or edit a workflow by describing it. The server builds the prompt (node catalog,
// workflow format and, when editing, the current workflow) and validates the model's answer.
(function (A) {
  'use strict';
  const { el } = A;
  const $ = (s) => document.querySelector(s);
  const dlg = $('#ai');

  const PRESETS = [
    { id: 'openai', label: 'OpenAI', style: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-6.2-sol', key_env: 'OPENAI_API_KEY' },
    { id: 'deepseek', label: 'DeepSeek', style: 'openai', base_url: 'https://api.deepseek.com', model: 'deepseek-flash', key_env: 'DEEPSEEK_API_KEY' },
    { id: 'qwen', label: 'Qwen (DashScope)', style: 'openai', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', key_env: 'DASHSCOPE_API_KEY' },
    { id: 'openrouter', label: 'OpenRouter', style: 'openai', base_url: 'https://openrouter.ai/api/v1', model: 'openrouter/auto', key_env: 'OPENROUTER_API_KEY' },
    { id: 'ollama', label: 'Ollama (this computer)', style: 'ollama', base_url: 'http://localhost:11434', model: 'qwen3:8b', key_env: '' },
    { id: 'custom', label: 'Other OpenAI-compatible', style: 'openai', base_url: '', model: '', key_env: '' }
  ];
  const EXAMPLES = {
    create: [
      'Take a city name, look up its weather, and write a friendly two-line forecast.',
      'Summarize the article at a URL in three bullet points.',
      'Translate some text into French and read it aloud as audio.'
    ],
    edit: [
      'Add a step that translates the final text into Chinese before the preview.',
      'Give every card a clearer title and add an Output card named result.',
      'Make the language model answer more briefly.'
    ]
  };
  const st = { mode: 'create', result: null, resultKind: null, busy: false };

  /* ------------------------------------------------------------ settings */
  const F = { preset: $('#ai-preset'), style: $('#ai-style'), base: $('#ai-base'), model: $('#ai-model'), temp: $('#ai-temp'), keyenv: $('#ai-keyenv'), key: $('#ai-key') };
  PRESETS.forEach(p => F.preset.append(el('option', { value: p.id, text: p.label })));

  function loadSettings() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem('aeonium.ai') || 'null'); } catch (e) { /* ignore */ }
    s = s && typeof s === 'object' ? s : { preset: 'openai', ...PRESETS[0] };
    F.preset.value = PRESETS.some(p => p.id === s.preset) ? s.preset : 'custom';
    F.style.value = s.style === 'ollama' ? 'ollama' : 'openai';
    F.base.value = s.base_url || ''; F.model.value = s.model || ''; F.keyenv.value = s.key_env || ''; F.temp.value = s.temperature ?? '';
    try { F.key.value = sessionStorage.getItem('aeonium.ai.key') || ''; } catch (e) { /* ignore */ }
    summary();
  }
  function current() {
    const s = { style: F.style.value, base_url: F.base.value.trim(), model: F.model.value.trim(), key_env: F.keyenv.value.trim(), api_key: F.key.value.trim() };
    if (F.temp.value !== '') s.temperature = Number(F.temp.value);
    return s;
  }
  function persist() {
    const { api_key, ...rest } = current();   // the pasted key never reaches localStorage
    try { localStorage.setItem('aeonium.ai', JSON.stringify({ preset: F.preset.value, ...rest })); } catch (e) { /* ignore */ }
    try { api_key ? sessionStorage.setItem('aeonium.ai.key', api_key) : sessionStorage.removeItem('aeonium.ai.key'); } catch (e) { /* ignore */ }
    summary();
  }
  function summary() {
    const s = current(), ready = s.model && s.base_url;
    $('#ai-conn-sum').textContent = ready ? ` · ${s.model}${s.api_key ? ' · pasted key' : s.key_env ? ' · key from ' + s.key_env : ' · no key'}` : ' · not set up yet';
  }
  F.preset.addEventListener('change', () => {
    const p = PRESETS.find(x => x.id === F.preset.value);
    if (p && p.id !== 'custom') { F.style.value = p.style; F.base.value = p.base_url; F.model.value = p.model; F.keyenv.value = p.key_env; }
    persist();
  });
  [F.style, F.base, F.model, F.temp, F.keyenv, F.key].forEach(f => f.addEventListener('input', () => {
    if (f !== F.key && f !== F.temp && f !== F.model) F.preset.value = PRESETS.find(p => p.id !== 'custom' && p.base_url === F.base.value.trim() && p.style === F.style.value) ? F.preset.value : 'custom';
    persist();
  }));
  $('#ai-test').addEventListener('click', async () => {
    const out = $('#ai-test-out'); out.textContent = 'Testing…'; out.className = 'muted';
    try { const r = await A.app.http('/api/ai/test', 'POST', { settings: current() }); out.textContent = `Connected. The model replied: “${r.reply}”`; out.className = 'ok-text'; }
    catch (e) { out.textContent = e.message; out.className = 'err-text'; }
  });

  /* ------------------------------------------------------------ mode */
  function setMode(mode) {
    st.mode = mode; st.result = null; paintResult();
    $('#ai-mode-create').setAttribute('aria-checked', String(mode === 'create'));
    $('#ai-mode-edit').setAttribute('aria-checked', String(mode === 'edit'));
    $('#ai-prompt-label').textContent = mode === 'edit' ? 'What should change in the current workflow?' : 'What should the workflow do?';
    $('#ai-prompt').placeholder = EXAMPLES[mode][0];
    const ex = $('#ai-examples'); ex.replaceChildren(el('span', { class: 'muted', text: 'Try:' }));
    EXAMPLES[mode].forEach(t => ex.append(el('button', { class: 'chipbtn', type: 'button', text: t, onclick: () => { $('#ai-prompt').value = t; $('#ai-prompt').focus(); } })));
    paintGo();
  }
  function paintGo() {
    $('#ai-go span').textContent = st.result ? 'Refine result' : (st.mode === 'edit' ? 'Edit with AI' : 'Generate');
  }
  $('#ai-mode-create').addEventListener('click', () => setMode('create'));
  $('#ai-mode-edit').addEventListener('click', () => { if (!$('#ai-mode-edit').disabled) setMode('edit'); });

  function open() {
    const has = A.app.S.nodes.length > 0;
    $('#ai-mode-edit').disabled = !has;
    $('#ai-mode-edit').title = has ? '' : 'The canvas is empty, so there is nothing to edit.';
    A.app.closePopovers();
    setMode(has ? 'edit' : 'create');
    loadSettings();
    const s = current(); $('#ai-settings').open = !(s.model && s.base_url);
    $('#ai-status').textContent = '';
    if (!dlg.open) dlg.showModal();
    $('#ai-prompt').focus();
  }

  /* ------------------------------------------------------------ generate */
  const clone = (o) => JSON.parse(JSON.stringify(o));
  async function generate() {
    if (st.busy) return;
    const request = $('#ai-prompt').value.trim();
    if (!request) { $('#ai-status').textContent = 'Describe what you want first.'; $('#ai-prompt').focus(); return; }
    const s = current();
    if (!s.model || !s.base_url) { $('#ai-settings').open = true; $('#ai-status').textContent = 'Set up the connection first.'; return; }
    const refine = !!st.result;
    const base = refine ? st.result.workflow : (st.mode === 'edit' ? A.app.serialize('save') : null);
    const body = { settings: s, mode: base ? 'edit' : 'create', request };
    if (base) body.workflow = base;
    st.busy = true; $('#ai-go').disabled = true; $('#ai-status').textContent = 'Asking the model… this can take up to a minute.';
    try {
      const res = await A.app.http('/api/ai/generate', 'POST', body);
      st.result = res; st.resultKind = st.mode;
      $('#ai-status').textContent = res.attempts > 1 ? `Done (the model needed ${res.attempts} tries).` : 'Done.';
      $('#ai-prompt').value = '';
      paintResult(); paintGo();
    } catch (e) { $('#ai-status').textContent = ''; showError(e.message); }
    finally { st.busy = false; $('#ai-go').disabled = false; }
  }
  function showError(msg) {
    const box = $('#ai-result'); box.hidden = false;
    box.replaceChildren(el('p', { class: 'err-text', role: 'alert', text: msg }));
  }
  $('#ai-go').addEventListener('click', generate);
  $('#ai-prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); generate(); } });

  /* ------------------------------------------------------------ result view */
  const sig = (n) => JSON.stringify([n.type, n.title, n.values || null, n.api || null, n.outputs || null]);
  const linkKey = (l) => `${l.from[0]}.${l.from[1]}>${l.to[0]}.${l.to[1]}`;

  function diff(wf) {
    if (st.resultKind !== 'edit' || !A.app.S.nodes.length) return null;
    const cur = A.app.serialize('save'), old = new Map(cur.nodes.map(n => [n.id, n]));
    const out = { added: new Set(), changed: new Set(), removed: [] };
    for (const n of wf.nodes) { const o = old.get(n.id); if (!o || o.type !== n.type) out.added.add(n.id); else if (sig(o) !== sig(n)) out.changed.add(n.id); }
    const kept = new Set(wf.nodes.filter(n => !out.added.has(n.id)).map(n => n.id));
    out.removed = cur.nodes.filter(n => !kept.has(n.id));
    const a = new Set(cur.links.map(linkKey)), b = new Set(wf.links.map(linkKey));
    out.linksAdded = [...b].filter(k => !a.has(k)).length; out.linksRemoved = [...a].filter(k => !b.has(k)).length;
    return out;
  }

  function paintResult() {
    const box = $('#ai-result'), r = st.result;
    box.replaceChildren(); box.hidden = !r;
    if (!r) return;
    const wf = r.workflow, d = diff(wf), isEdit = st.resultKind === 'edit';
    box.append(el('h3', { text: isEdit ? `Changes to “${A.app.S.name}”` : (wf.name || 'Generated workflow') }));
    if (r.summary) box.append(el('p', { class: 'ai-summary', text: r.summary }));
    if (r.warnings && r.warnings.length) box.append(el('ul', { class: 'ai-warn' }, r.warnings.map(w => el('li', { text: w }))));

    const chips = el('div', { class: 'node-chips' });
    wf.nodes.forEach(n => {
      const tag = d ? (d.added.has(n.id) ? 'added' : d.changed.has(n.id) ? 'changed' : '') : '';
      chips.append(el('span', { class: 'nchip ' + tag, title: n.type }, el('b', { text: tag === 'added' ? '+' : tag === 'changed' ? '~' : '' }), n.title));
    });
    if (d) d.removed.forEach(n => chips.append(el('span', { class: 'nchip removed', title: n.type + ' (removed)' }, el('b', { text: '−' }), n.title)));
    box.append(chips);
    const bits = [`${wf.nodes.length} cards`, `${wf.links.length} connections`];
    if (d) bits.push(`${d.added.size} added`, `${d.changed.size} changed`, `${d.removed.length} removed`, `connections +${d.linksAdded} / −${d.linksRemoved}`);
    box.append(el('p', { class: 'muted', text: bits.join(' · ') }));

    const how = el('details', { class: 'ai-how' }, el('summary', { text: 'How this workflow works' }));
    const host = el('div', { class: 'md desc-md' }); A.renderValue(host, r.markdown, 'markdown'); how.append(host);
    box.append(how);

    const actions = el('div', { class: 'ai-apply' });
    if (isEdit) {
      const nameIn = el('input', { type: 'text', class: 'name-input', maxLength: 80, spellcheck: false, 'aria-label': 'Name for the new copy' });
      nameIn.value = ((A.app.S.name || 'Workflow') + ' (AI edit)').slice(0, 80);
      actions.append(
        el('button', { class: 'btn primary', type: 'button', text: 'Overwrite current workflow…', onclick: overwrite }),
        el('span', { class: 'muted', text: 'or' }), nameIn,
        el('button', { class: 'btn', type: 'button', text: 'Save as new copy', onclick: () => saveNew(nameIn.value, true) }));
    } else {
      const nameIn = el('input', { type: 'text', class: 'name-input', maxLength: 80, spellcheck: false, 'aria-label': 'Workflow name' });
      nameIn.value = (wf.name || 'AI workflow').slice(0, 80);
      actions.append(nameIn, el('button', { class: 'btn primary', type: 'button', text: 'Save as new workflow and open', onclick: () => saveNew(nameIn.value, false) }));
    }
    actions.append(
      el('button', { class: 'btn', type: 'button', text: 'Open without saving', onclick: () => openOnly() }),
      el('button', { class: 'btn', type: 'button', text: 'Discard', onclick: () => { st.result = null; paintResult(); paintGo(); } }));
    box.append(actions);
  }

  /* ------------------------------------------------------------ applying a result */
  const hostOf = (u) => { try { return new URL(u).hostname; } catch (e) { return null; } };
  const isData = (v) => typeof v === 'string' && v.startsWith('data:');
  const SECRETISH = /(token|secret|password|passwd|api[-_]?key|authorization|bearer)/i;

  // Put back what the app deliberately never sends to the model (typed tokens, secrets, uploaded files),
  // but only where it cannot reach a new destination: same host for API cards, same outgoing links otherwise.
  function restoreLocal(wf) {
    const cur = new Map(A.app.serialize('run').nodes.map(n => [n.id, n]));
    const curLinks = new Set(A.app.S.links.map(l => linkKey(l)));
    const blank = (v) => v === '' || v == null || v === '<uploaded file omitted>';
    for (const n of wf.nodes) {
      const c = cur.get(n.id);
      if (!c || c.type !== n.type) continue;
      if (n.api && c.api) {
        if (hostOf(n.api.url) !== hostOf(c.api.url) || !hostOf(c.api.url)) continue;
        if (!n.api.token && c.api.token) n.api.token = c.api.token;
        for (const p of n.api.params || []) {
          const q = (c.api.params || []).find(x => x.name === p.name);
          if (q && blank(p.value) && !blank(q.value) && (isData(q.value) || SECRETISH.test(p.name) || p.type === 'secret')) p.value = q.value;
        }
      } else if (n.values && c.values) {
        const mine = wf.links.filter(l => l.from[0] === n.id);
        if (!mine.every(l => curLinks.has(linkKey(l)))) continue;
        for (const k of Object.keys(n.values)) {
          if (blank(n.values[k]) && !blank(c.values[k]) && (isData(c.values[k]) || n.type === 'input.secret')) n.values[k] = c.values[k];
        }
      }
    }
    return wf;
  }

  function positions() { const m = {}; A.app.S.nodes.forEach(n => { m[n.id] = [n.pos[0], n.pos[1]]; }); return m; }
  const finish = (msg) => { st.result = null; paintResult(); paintGo(); $('#ai-prompt').value = ''; dlg.close(); A.app.toast(msg); };

  async function openOnly() {
    const edit = st.resultKind === 'edit';
    if (edit ? !await A.app.uiConfirm(`Replace “${A.app.S.name}” on the canvas with this version, without saving it to the library?`,
        { title: 'Open on canvas', ok: 'Replace it' })
      : !await A.app.confirmDiscard()) return;
    const keep = edit ? positions() : null, wf = edit ? restoreLocal(clone(st.result.workflow)) : clone(st.result.workflow);
    if (edit) wf.name = A.app.S.name;
    A.app.loadGenerated(wf, { keep, libraryId: edit ? A.app.S.savedId : null });
    finish('Opened on the canvas. It is not saved to the library yet.');
  }

  async function saveNew(rawName, isEdit) {
    const name = (rawName || '').trim().replace(/\s+/g, ' ');
    if (!name) return A.app.toast('Give the workflow a name.', true);
    if (!await A.app.confirmDiscard()) return;
    const keep = isEdit ? positions() : null;
    const wf = isEdit ? restoreLocal(clone(st.result.workflow)) : clone(st.result.workflow);
    wf.name = name;
    A.app.loadGenerated(wf, { keep });
    const S = A.app.S;
    try {
      const item = (await A.app.http('/api/library', 'POST', { name, workflow: A.app.serialize('save') })).item;
      S.savedId = item.id; S.savedName = item.name; S.name = item.name; $('#wf-name').value = item.name;
      S.dirty = false; A.app.paintChip(); A.app.saveDraft();
      finish(`Saved “${item.name}” to Customized and opened it.`);
    } catch (e) { A.app.toast('It is open on the canvas, but saving failed: ' + e.message, true); }
  }

  async function overwrite() {
    const S = A.app.S;
    const msg = `Overwrite “${S.name}” with the AI's version?\n\n` + (S.savedId
      ? 'The copy saved in your Customized library will be replaced as well, and the old version cannot be restored.'
      : 'This workflow is not saved in your library, so the old version cannot be restored. Use “Save as new copy” to keep both.');
    if (!await A.app.uiConfirm(msg, { title: 'Overwrite workflow', ok: 'Overwrite', danger: true })) return;
    const keep = positions(), wf = restoreLocal(clone(st.result.workflow));
    wf.name = S.name;
    A.app.loadGenerated(wf, { keep, libraryId: S.savedId });
    if (!S.savedId) return finish('Workflow replaced on the canvas.');
    try {
      await A.app.http('/api/library/' + encodeURIComponent(S.savedId), 'PUT', { name: S.name, workflow: A.app.serialize('save') });
      S.dirty = false; A.app.paintChip(); A.app.saveDraft();
      finish(`Overwrote “${S.name}” and updated its saved copy.`);
    } catch (e) {
      if (e.status === 404) { S.savedId = null; S.savedName = ''; A.app.paintChip(); }
      A.app.toast('Replaced on the canvas, but the saved copy was not updated: ' + e.message, true);
    }
  }

  $('#btn-ai').addEventListener('click', open);
  $('#ai-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  A.ai = { open, restoreLocal, diff };
})(window.Aeonium);
