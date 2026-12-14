(function (A) {
  'use strict';
  const el = A.el;
  const $ = (s, r = document) => r.querySelector(s);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const uid = () => 'n' + Math.random().toString(36).slice(2, 8);

  const S = { specs: {}, order: [], nodes: [], links: [], view: { x: 40, y: 40, k: 1 }, sel: null, name: 'Untitled workflow', description: '', results: {}, savedId: null, savedName: '', dirty: false };
  const rt = {};          // per-node run state: {status, error, outputs, ms, warning}
  const doms = {};        // node id -> element
  const editing = new Set();
  const canvas = $('#canvas'), world = $('#world'), svg = $('#links');
  const SVGNS = 'http://www.w3.org/2000/svg';
  const PARAM_IN = ['body', 'query', 'header', 'path', 'var'];
  const PARAM_TYPES = ['string', 'number', 'integer', 'boolean', 'json', 'secret', 'file'];
  const OUT_TYPES = ['any', 'string', 'number', 'integer', 'boolean', 'json', 'image', 'audio'];
  const SENSITIVE = /(token|secret|password|passwd|api[-_]?key|authorization|bearer)/i;
  const ENV_ONLY = /^\s*\{\{\s*env:[A-Za-z_]\w*\s*\}\}\s*$/;

  /* ------------------------------------------------------------------ helpers */
  async function http(path, method = 'GET', body) {
    const init = { method, headers: { 'Content-Type': 'application/json' } };
    if (method !== 'GET') init.body = JSON.stringify(body === undefined ? {} : body);
    const res = await fetch(path, init);
    let data = null;
    try { data = await res.json(); } catch (e) { /* not json */ }
    if (!res.ok) { const err = new Error((data && data.error) || `${res.status} ${res.statusText}`); err.status = res.status; throw err; }
    return data;
  }

  function toast(msg, isErr) {
    const t = el('div', { class: 'toast' + (isErr ? ' err' : ''), text: msg });
    $('#toasts').append(t);
    setTimeout(() => t.remove(), isErr ? 7000 : 3200);
  }

  const isApi = (n) => n.api != null;
  const specOf = (n) => S.specs[n.type];
  const byId = (id) => S.nodes.find(n => n.id === id);
  const slug = (s) => (s || 'workflow').toLowerCase().replace(/[^a-z0-9一-鿿]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'workflow';

  function nodeInputs(n) {
    if (isApi(n)) return ['url', 'token', ...n.api.params.map(p => p.name)];
    const s = specOf(n);
    return s ? s.inputs.map(i => i.name) : [];
  }
  function nodeOutputs(n) {
    if (isApi(n)) return n.outputs.map(o => ({ name: o.name, type: o.type || 'any', path: o.path }));
    const s = specOf(n);
    if (!s) return [];
    return s.outputs.map(o => ({ name: o.name, type: o.type === '@to' ? (n.values && n.values.to) || 'string' : (o.type || 'any') }));
  }

  /* ------------------------------------------------------------------ nodes */
  function createNode(spec, pos) {
    const n = { id: uid(), type: spec.type, title: spec.title, pos };
    if (spec.kind === 'api') { n.api = clone(spec.api); n.outputs = clone(spec.outputs); }
    else { n.values = {}; for (const f of spec.fields) n.values[f.name] = f.default; }
    return n;
  }

  function addNode(spec, pos) {
    const n = createNode(spec, pos);
    S.nodes.push(n);
    renderNode(n);
    select(n.id);
    changed();
    return n;
  }

  function removeNode(id) {
    S.nodes = S.nodes.filter(n => n.id !== id);
    S.links = S.links.filter(l => l.from[0] !== id && l.to[0] !== id);
    if (doms[id]) { ro.unobserve(doms[id]); doms[id].remove(); delete doms[id]; }
    delete rt[id]; editing.delete(id);
    if (S.sel === id) S.sel = null;
    drawLinks(); refreshLinked(); changed();
  }

  function select(id) {
    S.sel = id;
    for (const [nid, d] of Object.entries(doms)) d.classList.toggle('sel', nid === id);
    drawLinks();
  }

  /* ------------------------------------------------------------------ widgets */
  function bindText(input, obj, key, evt = 'input') {
    input.addEventListener(evt, () => { obj[key] = input.value; changed(); });
    return input;
  }

  function fileWidget(obj, key, accept, named, onPick) {
    const status = el('div', { class: 'muted', text: obj[key] ? 'File loaded' : 'No file chosen' });
    const input = el('input', { type: 'file', accept: accept || '' });
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      if (!f) return;
      if (f.size > 15 * 1024 * 1024) { toast('Files are limited to 15 MB here.', true); input.value = ''; return; }
      const r = new FileReader();
      r.onload = () => {
        let url = String(r.result);
        const safe = f.name.replace(/[^\w.-]+/g, '_').slice(0, 60);
        if (named) url = url.replace(';base64,', `;name=${safe};base64,`);
        obj[key] = url;
        status.textContent = `${f.name} (${Math.round(f.size / 1024)} KB)`;
        if (onPick) onPick(f.name);
        changed();
      };
      r.readAsDataURL(f);
    });
    return el('div', {}, input, status);
  }

  // kind: textarea | text | password | number | checkbox | select | file
  function widget(kind, obj, key, o = {}) {
    if (kind === 'checkbox') {
      const c = el('input', { type: 'checkbox', checked: obj[key] === true || obj[key] === 'true' });
      c.addEventListener('change', () => { obj[key] = c.checked; changed(); });
      return c;
    }
    if (kind === 'select') {
      const s = el('select', {}, (o.options || []).map(v => el('option', { value: v, text: v })));
      s.value = obj[key] ?? (o.options || [])[0];
      s.addEventListener('change', () => { obj[key] = s.value; changed(); if (o.rerender) o.rerender(); });
      return s;
    }
    if (kind === 'file') return fileWidget(obj, key, o.accept, o.named, o.onPick);
    if (kind === 'textarea') {
      const t = el('textarea', { class: o.mono ? 'mono' : '', rows: o.rows || 3, spellcheck: false, placeholder: o.placeholder || '' });
      t.value = obj[key] ?? '';
      return bindText(t, obj, key);
    }
    const i = el('input', { type: kind === 'password' ? 'password' : kind === 'number' ? 'text' : 'text', spellcheck: false, placeholder: o.placeholder || '', autocomplete: kind === 'password' ? 'off' : 'on' });
    i.value = obj[key] ?? '';
    return bindText(i, obj, key);
  }

  const portEl = (dir, name) => el('span', { class: 'port ' + dir, dataset: { port: name }, title: name });

  function field(inName, label, w) {
    return el('div', { class: 'field', dataset: inName ? { in: inName } : {} }, inName ? portEl('in', inName) : null, el('label', { text: label }), w);
  }

  /* ------------------------------------------------------------------ node DOM */
  function renderNode(n) {
    if (doms[n.id]) { ro.unobserve(doms[n.id]); doms[n.id].remove(); }
    const spec = specOf(n);
    const api = isApi(n);
    const edit = editing.has(n.id);
    const dom = el('div', { class: 'node' + (api ? ' api' : '') + (!spec && !api ? ' missing' : '') + (S.sel === n.id ? ' sel' : ''), dataset: { id: n.id } });
    dom.style.left = n.pos[0] + 'px';
    dom.style.top = n.pos[1] + 'px';

    const head = el('div', { class: 'nhead' },
      el('span', { class: 'dot' }),
      el('span', { class: 'ttl', text: n.title, title: 'Double-click to rename' }),
      el('span', { class: 'cat', text: spec ? spec.category : 'missing' }),
      api ? el('button', { type: 'button', class: edit ? 'on' : '', text: 'Edit', title: 'Add, remove and configure fields', onclick: (e) => { e.stopPropagation(); edit ? editing.delete(n.id) : editing.add(n.id); renderNode(n); } }) : null,
      el('button', { type: 'button', text: '×', title: 'Remove node', 'aria-label': 'Remove node', onclick: (e) => { e.stopPropagation(); removeNode(n.id); } }));
    head.addEventListener('pointerdown', (e) => startDrag(e, n));
    head.addEventListener('dblclick', async (e) => {
      if (e.target.closest('button')) return;
      const v = await uiPrompt('Rename node', n.title, { ok: 'Rename' });
      if (v && v.trim()) { n.title = v.trim().slice(0, 60); renderNode(n); changed(); }
    });
    dom.append(head);

    const body = el('div', { class: 'nbody' });
    if (!spec && !api) body.append(el('div', { class: 'muted', text: `Node type "${n.type}" is not installed here.` }));
    else if (api) apiBody(n, body, edit);
    else builtinBody(n, spec, body);
    dom.append(body);

    const foot = el('div', { class: 'nfoot' }, el('span', { class: 'st' }), el('button', { type: 'button', text: 'view', hidden: true, onclick: () => showOutputs(n) }));
    dom.append(foot);
    dom.addEventListener('pointerdown', () => { if (S.sel !== n.id) select(n.id); });

    world.append(dom);
    doms[n.id] = dom;
    ro.observe(dom);
    dom.querySelectorAll('.port').forEach(p => p.addEventListener('pointerdown', (e) => startLink(e, n, p.dataset.port, p.classList.contains('out') ? 'out' : 'in')));
    paintStatus(n);
    refreshLinked();
    drawLinks();
  }

  function ioRows(n, body) {
    for (const o of nodeOutputs(n)) {
      body.append(el('div', { class: 'io out' }, el('span', { class: 'path', text: o.path && o.path !== '$' ? o.path : '' }), el('span', { class: 'ty', text: o.type }), el('span', { text: o.name }), portEl('out', o.name)));
    }
  }

  function builtinBody(n, spec, body) {
    for (const i of spec.inputs) {
      body.append(el('div', { class: 'io in', dataset: { in: i.name } }, portEl('in', i.name), el('span', { text: i.name })));
    }
    for (const f of spec.fields) {
      const label = f.label + (n.type === 'input.secret' ? ' (never exported)' : '');
      const opts = { options: f.options, accept: f.accept, mono: f.mono, rerender: f.name === 'to' ? () => { renderNode(n); } : null };
      const kind = f.widget === 'file' ? 'file' : f.widget;
      if (kind === 'file') {
        opts.named = n.type === 'input.file';
        opts.onPick = (name) => { n.values.filename = name; };
      }
      body.append(field(null, f.label === label ? f.label : label, widget(kind, n.values, f.name, opts)));
    }
    if (spec.op === 'preview') {
      const pv = el('div', { class: 'pv', dataset: { preview: '1' } });
      pv.append(el('div', { class: 'muted', text: 'Connect a value and run the workflow.' }));
      body.append(pv);
    }
    ioRows(n, body);
  }

  function apiBody(n, body, edit) {
    const a = n.api;
    const rerender = () => renderNode(n);
    // URL and token are connectable like any other field.
    body.append(el('div', { class: 'field urlrow', dataset: { in: 'url' } },
      portEl('in', 'url'),
      widget('select', a, 'method', { options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }),
      widget('text', a, 'url', { placeholder: 'https://…' })));
    body.append(field('token', 'Token', widget('password', a, 'token', { placeholder: '{{env:VAR}} or paste a token' })));
    if (edit) body.append(configBlock(n, rerender));
    a.params.forEach((p, idx) => {
      const kind = p.type === 'boolean' ? 'checkbox' : p.type === 'secret' ? 'password' : p.type === 'file' ? 'file' : p.multiline ? 'textarea' : 'text';
      const f = field(p.name, p.name + (p.required ? ' *' : ''), widget(kind, p, 'value', { named: true, rows: 3 }));
      if (edit) f.append(paramEditor(n, p, idx, rerender));
      body.append(f);
    });
    if (edit) {
      body.append(el('button', { type: 'button', class: 'mini', text: '+ field', onclick: () => {
        let i = a.params.length + 1; while (a.params.some(p => p.name === 'field' + i)) i++;
        a.params.push({ name: 'field' + i, in: 'body', type: 'string', value: '' }); rerender(); changed();
      } }));
    }
    if (edit) {
      body.append(el('div', { class: 'muted', text: 'Outputs: pick values from the response by path (a.b.0.c, items.*.id, $status, $).' }));
      n.outputs.forEach((o, idx) => body.append(outputEditor(n, o, idx, rerender)));
      body.append(el('button', { type: 'button', class: 'mini', text: '+ output', onclick: () => {
        let i = n.outputs.length + 1; while (n.outputs.some(o => o.name === 'out' + i)) i++;
        n.outputs.push({ name: 'out' + i, path: '$', type: 'json' }); rerender(); changed();
      } }));
      body.append(el('button', { type: 'button', class: 'mini', text: 'Save as installable node…', onclick: () => openInstall(nodeToSpec(n)) }));
    } else ioRows(n, body);
  }

  function configBlock(n, rerender) {
    const a = n.api; a.auth = a.auth || { type: 'none' };
    const sel = (label, obj, key, options, cls) => el('div', { class: cls || '' }, el('label', { text: label }), widget('select', obj, key, { options, rerender }));
    const txt = (label, obj, key, ph, cls) => el('div', { class: cls || '' }, el('label', { text: label }), widget('text', obj, key, { placeholder: ph }));
    const c = el('div', { class: 'cfg' },
      sel('Authentication', a.auth, 'type', ['none', 'bearer', 'header', 'query', 'basic']),
      sel('Body format', a, 'body_type', ['json', 'form', 'multipart']));
    if (a.auth.type === 'header' || a.auth.type === 'query') c.append(txt(a.auth.type === 'header' ? 'Header name' : 'Query name', a.auth, 'name', 'X-API-Key'));
    if (a.auth.type === 'header') c.append(txt('Value prefix', a.auth, 'prefix', 'e.g. Token '));
    c.append(txt('Timeout (s)', a, 'timeout', '60'));
    return c;
  }

  function renameParam(n, p, newName) {
    const old = p.name;
    newName = newName.trim();
    if (!newName || newName === old) return false;
    if (['url', 'token'].includes(newName) || n.api.params.some(q => q !== p && q.name === newName)) { toast(`"${newName}" is already used on this node.`, true); return false; }
    S.links.forEach(l => { if (l.to[0] === n.id && l.to[1] === old) l.to[1] = newName; });
    p.name = newName;
    return true;
  }

  function paramEditor(n, p, idx, rerender) {
    const name = el('input', { type: 'text', value: p.name, spellcheck: false, 'aria-label': 'Field name' });
    name.addEventListener('change', () => { if (renameParam(n, p, name.value)) { rerender(); changed(); } else name.value = p.name; });
    const where = widget('select', p, 'in', { options: PARAM_IN, rerender });
    const type = widget('select', p, 'type', { options: PARAM_TYPES, rerender });
    const rm = el('button', { type: 'button', class: 'rm', text: '×', title: 'Remove field', 'aria-label': 'Remove field', onclick: () => {
      S.links = S.links.filter(l => !(l.to[0] === n.id && l.to[1] === p.name));
      n.api.params.splice(idx, 1); rerender(); changed();
    } });
    const wrap = el('div', { class: 'pedit' }, name, where, type, rm);
    if (p.in !== 'var') {
      const tgt = el('input', { type: 'text', class: 'tgt mono', value: p.target || '', placeholder: p.in === 'path' ? `placeholder in URL (default ${p.name})` : p.in === 'body' ? `body key (default ${p.name}; a.b.0 for nesting)` : `${p.in} name (default ${p.name})`, spellcheck: false });
      tgt.addEventListener('input', () => { if (tgt.value) p.target = tgt.value; else delete p.target; changed(); });
      wrap.append(tgt);
    }
    return wrap;
  }

  function outputEditor(n, o, idx, rerender) {
    const name = el('input', { type: 'text', value: o.name, spellcheck: false, 'aria-label': 'Output name' });
    name.addEventListener('change', () => {
      const v = name.value.trim();
      if (!v || n.outputs.some(x => x !== o && x.name === v)) { toast('Output names must be unique.', true); name.value = o.name; return; }
      S.links.forEach(l => { if (l.from[0] === n.id && l.from[1] === o.name) l.from[1] = v; });
      o.name = v; rerender(); changed();
    });
    const path = el('input', { type: 'text', class: 'mono', value: o.path || '$', spellcheck: false, 'aria-label': 'Response path' });
    path.addEventListener('input', () => { o.path = path.value || '$'; changed(); });
    const type = widget('select', o, 'type', { options: OUT_TYPES, rerender });
    const rm = el('button', { type: 'button', class: 'rm', text: '×', title: 'Remove output', 'aria-label': 'Remove output', onclick: () => {
      S.links = S.links.filter(l => !(l.from[0] === n.id && l.from[1] === o.name));
      n.outputs.splice(idx, 1); rerender(); changed();
    } });
    return el('div', { class: 'pedit out' }, name, path, type, rm);
  }

  /* ------------------------------------------------------------------ status & results on nodes */
  function paintStatus(n) {
    const d = doms[n.id]; if (!d) return;
    const s = rt[n.id];
    d.classList.remove('running', 'done', 'error');
    const st = $('.st', d), view = $('.nfoot button', d);
    st.className = 'st';
    if (!s) { st.textContent = ''; view.hidden = true; }
    else if (s.status === 'running') { d.classList.add('running'); st.textContent = 'Running…'; view.hidden = true; }
    else if (s.status === 'error' || s.status === 'skipped') { d.classList.add('error'); st.classList.add('err'); st.textContent = s.error; view.hidden = true; }
    else {
      d.classList.add('done');
      st.classList.add(s.warning ? 'warn' : 'ok');
      st.textContent = (s.warning ? 'Done with a warning: ' + s.warning : 'Done') + ` · ${s.ms} ms`;
      view.hidden = !s.outputs || !Object.keys(s.outputs).length;
    }
    const pv = $('[data-preview]', d);
    if (pv && s && s.status === 'done') A.renderValue(pv, s.outputs.value, n.values.view);
    else if (pv && !s) { pv.replaceChildren(el('div', { class: 'muted', text: 'Connect a value and run the workflow.' })); }
  }

  function showOutputs(n) {
    const s = rt[n.id]; if (!s || !s.outputs) return;
    const body = el('div');
    for (const [k, v] of Object.entries(s.outputs)) {
      const host = el('div', { class: 'pv' });
      A.renderValue(host, v, 'auto');
      body.append(el('div', { class: 'rcard' }, el('h4', { text: k }), host));
    }
    openModal(n.title, body);
  }

  /* ------------------------------------------------------------------ links */
  const ro = new ResizeObserver(() => scheduleDraw());
  let drawQueued = false;
  function scheduleDraw() { if (!drawQueued) { drawQueued = true; requestAnimationFrame(() => { drawQueued = false; drawLinks(); }); } }

  function portPos(id, name, dir) {
    const d = doms[id]; if (!d) return null;
    const p = [...d.querySelectorAll('.port.' + dir)].find(x => x.dataset.port === name);
    if (!p) return null;
    const r = p.getBoundingClientRect(), w = world.getBoundingClientRect(), k = S.view.k;
    return [(r.left + r.width / 2 - w.left) / k, (r.top + r.height / 2 - w.top) / k];
  }
  const curve = (a, b) => { const dx = Math.max(50, Math.abs(b[0] - a[0]) * 0.5); return `M${a[0]} ${a[1]}C${a[0] + dx} ${a[1]} ${b[0] - dx} ${b[1]} ${b[0]} ${b[1]}`; };

  function drawLinks() {
    svg.querySelectorAll('path:not(.temp)').forEach(p => p.remove());
    for (const l of S.links) {
      const a = portPos(l.from[0], l.from[1], 'out'), b = portPos(l.to[0], l.to[1], 'in');
      if (!a || !b) continue;
      const d = curve(a, b);
      const hit = document.createElementNS(SVGNS, 'path'); hit.setAttribute('d', d); hit.setAttribute('class', 'hit');
      const vis = document.createElementNS(SVGNS, 'path'); vis.setAttribute('d', d);
      vis.setAttribute('class', 'link' + (S.sel && (l.from[0] === S.sel || l.to[0] === S.sel) ? ' hl' : ''));
      const tip = document.createElementNS(SVGNS, 'title'); tip.textContent = 'Double-click to disconnect'; hit.append(tip);
      hit.addEventListener('dblclick', () => { S.links = S.links.filter(x => x !== l); refreshLinked(); drawLinks(); changed(); });
      svg.append(hit, vis);
    }
  }

  function refreshLinked() {
    for (const n of S.nodes) {
      const d = doms[n.id]; if (!d) continue;
      d.querySelectorAll('[data-in]').forEach(f => f.classList.toggle('linked', S.links.some(l => l.to[0] === n.id && l.to[1] === f.dataset.in)));
    }
  }

  function reaches(from, to) {
    const seen = new Set(), stack = [from];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === to) return true;
      if (seen.has(cur)) continue; seen.add(cur);
      for (const l of S.links) if (l.from[0] === cur) stack.push(l.to[0]);
    }
    return false;
  }

  function addLink(from, to) {
    if (from[0] === to[0]) return toast('A node cannot connect to itself.', true);
    if (reaches(to[0], from[0])) return toast('That connection would create a loop.', true);
    S.links = S.links.filter(l => !(l.to[0] === to[0] && l.to[1] === to[1]));
    S.links.push({ from, to });
    refreshLinked(); drawLinks(); changed();
  }

  function toWorld(e) {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left - S.view.x) / S.view.k, (e.clientY - r.top - S.view.y) / S.view.k];
  }

  function startLink(e, n, name, dir) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    let src;
    if (dir === 'in') {
      const ex = S.links.find(l => l.to[0] === n.id && l.to[1] === name);
      if (ex) { S.links = S.links.filter(l => l !== ex); src = { id: ex.from[0], port: ex.from[1], dir: 'out' }; refreshLinked(); drawLinks(); }
      else src = { id: n.id, port: name, dir: 'in' };
    } else src = { id: n.id, port: name, dir: 'out' };
    const temp = document.createElementNS(SVGNS, 'path'); temp.setAttribute('class', 'temp'); svg.append(temp);
    const anchor = portPos(src.id, src.port, src.dir);
    const move = (ev) => { const p = toWorld(ev); temp.setAttribute('d', src.dir === 'out' ? curve(anchor, p) : curve(p, anchor)); };
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      temp.remove();
      const t = document.elementFromPoint(ev.clientX, ev.clientY);
      const port = t && t.closest && t.closest('.port');
      if (port) {
        const other = port.closest('.node').dataset.id, oname = port.dataset.port, odir = port.classList.contains('out') ? 'out' : 'in';
        if (src.dir === 'out' && odir === 'in') addLink([src.id, src.port], [other, oname]);
        else if (src.dir === 'in' && odir === 'out') addLink([other, oname], [src.id, src.port]);
      } else changed();
      drawLinks();
    };
    move(e);
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }

  /* ------------------------------------------------------------------ drag / pan / zoom */
  function startDrag(e, n) {
    if (e.button !== 0 || e.target.closest('button')) return;
    e.preventDefault();
    select(n.id);
    const sx = e.clientX, sy = e.clientY, ox = n.pos[0], oy = n.pos[1], d = doms[n.id];
    const move = (ev) => {
      n.pos = [ox + (ev.clientX - sx) / S.view.k, oy + (ev.clientY - sy) / S.view.k];
      d.style.left = n.pos[0] + 'px'; d.style.top = n.pos[1] + 'px'; drawLinks();
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); changed(); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }

  function applyView() {
    world.style.transform = `translate(${S.view.x}px, ${S.view.y}px) scale(${S.view.k})`;
    canvas.style.backgroundPosition = `${S.view.x}px ${S.view.y}px`;
    canvas.style.backgroundSize = `${24 * S.view.k}px ${24 * S.view.k}px`;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.target !== canvas && e.target !== world && e.target !== svg)) return;
    canvas.focus(); select(null);
    canvas.classList.add('panning');
    const sx = e.clientX, sy = e.clientY, ox = S.view.x, oy = S.view.y;
    const move = (ev) => { S.view.x = ox + ev.clientX - sx; S.view.y = oy + ev.clientY - sy; applyView(); };
    const up = () => { canvas.classList.remove('panning'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  });

  canvas.addEventListener('wheel', (e) => {
    if (e.target.closest('textarea, .pv, select')) return;
    e.preventDefault();
    const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    const k0 = S.view.k, k1 = Math.min(2, Math.max(0.25, k0 * Math.exp(-e.deltaY * 0.0015)));
    S.view.x = mx - (mx - S.view.x) * (k1 / k0); S.view.y = my - (my - S.view.y) * (k1 / k0); S.view.k = k1;
    applyView(); drawLinks();
  }, { passive: false });

  function fit() {
    if (!S.nodes.length) { S.view = { x: 40, y: 40, k: 1 }; applyView(); return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of S.nodes) {
      const d = doms[n.id]; const w = d ? d.offsetWidth : 290, h = d ? d.offsetHeight : 160;
      x0 = Math.min(x0, n.pos[0]); y0 = Math.min(y0, n.pos[1]); x1 = Math.max(x1, n.pos[0] + w); y1 = Math.max(y1, n.pos[1] + h);
    }
    const r = canvas.getBoundingClientRect(), pad = 50;
    const k = Math.min(1, Math.max(0.25, Math.min((r.width - pad * 2) / (x1 - x0), (r.height - pad * 2) / (y1 - y0))));
    S.view = { k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - (y1 - y0) * k) / 2 - y0 * k };
    applyView(); drawLinks();
  }

  canvas.addEventListener('dragover', (e) => { e.preventDefault(); });
  canvas.addEventListener('drop', (e) => {
    e.preventDefault();
    const spec = S.specs[e.dataTransfer.getData('text/plain')];
    if (spec) { const p = toWorld(e); addNode(spec, [p[0] - 100, p[1] - 20]); }
  });

  window.addEventListener('keydown', (e) => {
    const typing = e.target.closest && e.target.closest('input, textarea, select');
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && !typing && !$('dialog[open]')) { e.preventDefault(); removeNode(S.sel); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runWorkflow(); }
    if ((e.key === 's' || e.key === 'S') && (e.ctrlKey || e.metaKey) && !$('dialog[open]')) { e.preventDefault(); openSave(); }
  });

  /* ------------------------------------------------------------------ palette */
  const CAT_ORDER = ['Input', 'Convert', 'Output', 'API', 'LLM'];
  function renderPalette() {
    const q = $('#palette-search').value.trim().toLowerCase();
    const list = $('#palette-list'); list.replaceChildren();
    const cats = {};
    for (const t of S.order) {
      const s = S.specs[t];
      if (q && !(`${s.title} ${s.description} ${s.category} ${s.type}`.toLowerCase().includes(q))) continue;
      (cats[s.category] = cats[s.category] || []).push(s);
    }
    const names = Object.keys(cats).sort((a, b) => {
      const ia = CAT_ORDER.indexOf(a), ib = CAT_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
    for (const c of names) {
      const det = el('details', { open: true }, el('summary', { text: `${c} (${cats[c].length})` }));
      for (const s of cats[c]) {
        const item = el('div', { class: 'pitem', draggable: true, tabindex: 0, title: s.description || s.title, role: 'button' },
          el('span', { class: 'pt', text: s.title }),
          s.installed ? el('span', { class: 'tag', text: 'mine' }) : null,
          s.installed ? el('button', { class: 'del', type: 'button', text: '×', title: 'Uninstall this node', 'aria-label': 'Uninstall ' + s.title, onclick: (e) => { e.stopPropagation(); uninstall(s); } }) : null);
        item.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', s.type));
        const add = () => { const r = canvas.getBoundingClientRect(); const jitter = (S.nodes.length % 6) * 24; addNode(s, [(r.width / 2 - S.view.x) / S.view.k - 140 + jitter, (r.height / 3 - S.view.y) / S.view.k + jitter]); $('#hint').hidden = true; };
        item.addEventListener('click', add);
        item.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); add(); } });
        det.append(item);
      }
      list.append(det);
    }
    if (!names.length) list.append(el('div', { class: 'muted', text: 'No nodes match.', style: null }));
  }

  function setSpecs(payload) {
    S.specs = {}; S.order = [];
    for (const n of payload.nodes) { S.specs[n.type] = n; S.order.push(n.type); }
    const err = $('#palette-errors');
    err.hidden = !payload.errors.length;
    err.textContent = payload.errors.length ? 'Could not load: ' + payload.errors.join('; ') : '';
    renderPalette();
  }

  async function uninstall(s) {
    if (!await uiConfirm(`Uninstall "${s.title}"? Workflows that already use it keep working.`,
      { title: 'Uninstall node', ok: 'Uninstall', danger: true })) return;
    try { setSpecs(await http('/api/nodes/' + encodeURIComponent(s.type), 'DELETE')); toast('Node uninstalled'); }
    catch (e) { toast(e.message, true); }
  }

  /* ------------------------------------------------------------------ modal / install */
  const modal = $('#modal');
  function openModal(title, content) { $('#modal-title').textContent = title; $('#modal-body').replaceChildren(content); modal.showModal(); }
  $('#modal-close').addEventListener('click', () => modal.close());
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.close(); });

  /* In-app replacements for window.confirm / window.prompt, styled like the rest of the UI. */
  function uiConfirm(message, opts = {}) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      modal.addEventListener('close', () => finish(false), { once: true });   // Esc or backdrop
      const yes = el('button', { class: 'btn ' + (opts.danger ? 'danger' : 'primary'), type: 'button',
        text: opts.ok || 'OK', onclick: () => { modal.close(); finish(true); } });
      const no = el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { modal.close(); finish(false); } });
      openModal(opts.title || 'Please confirm', el('div', { class: 'msg-box' },
        el('p', { text: message }), el('div', { class: 'row' }, no, yes)));
      yes.focus();
    });
  }

  function uiPrompt(title, value = '', opts = {}) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      const input = el('input', { type: 'text', value, maxLength: opts.maxLength || 80, spellcheck: false, 'aria-label': title });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); modal.close(); finish(input.value); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); modal.close(); finish(null); }
      });
      modal.addEventListener('close', () => finish(null), { once: true });
      const ok = el('button', { class: 'btn primary', type: 'button', text: opts.ok || 'Save',
        onclick: () => { modal.close(); finish(input.value); } });
      const cancel = el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { modal.close(); finish(null); } });
      openModal(title, el('div', { class: 'msg-box' }, input, el('div', { class: 'row' }, cancel, ok)));
      input.focus(); input.select();
    });
  }

  function nodeToSpec(n) {
    const api = clone(n.api); scrub(api);
    for (const p of api.params) if (p.type === 'file') p.value = '';
    const id = slug(n.title).replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '') || 'node-' + Math.random().toString(36).slice(2, 6);
    return { type: 'user.' + id, title: n.title, category: 'My nodes', kind: 'api', description: '', api, outputs: clone(n.outputs) };
  }

  function openInstall(prefill) {
    const ta = el('textarea', { spellcheck: false, class: 'mono' });
    ta.value = prefill ? JSON.stringify(prefill, null, 2) : JSON.stringify({
      type: 'user.example', title: 'My API', category: 'My nodes', kind: 'api', description: 'What it does',
      api: { method: 'GET', url: 'https://example.com/api/{id}', auth: { type: 'bearer' }, token: '{{env:EXAMPLE_API_KEY}}', params: [{ name: 'id', in: 'path', type: 'string', value: '' }, { name: 'q', in: 'query', type: 'string', value: '' }] },
      outputs: [{ name: 'response', path: '$', type: 'json' }]
    }, null, 2);
    const file = el('input', { type: 'file', accept: 'application/json,.json' });
    file.addEventListener('change', async () => { if (file.files[0]) ta.value = await file.files[0].text(); });
    const go = el('button', { class: 'btn primary', type: 'button', text: 'Install', onclick: async () => {
      let spec; try { spec = JSON.parse(ta.value); } catch (e) { return toast('That is not valid JSON: ' + e.message, true); }
      try { const r = await http('/api/nodes/install', 'POST', spec); setSpecs(r); modal.close(); toast(`Installed "${r.node.title}". Find it under ${r.node.category}.`); }
      catch (e) { toast(e.message, true); }
    } });
    openModal('Install a node', el('div', { style: null },
      el('p', { class: 'muted', text: 'A node is one JSON file. Paste it here, load a file, or drop the file into the nodes/ folder and press Reload. Tokens are never stored: use {{env:NAME}} to read them from an environment variable.' }),
      ta, el('div', { class: 'row' }, file, go)));
  }
  $('#btn-install').addEventListener('click', () => openInstall());
  $('#btn-reload').addEventListener('click', async () => { try { setSpecs(await http('/api/nodes/reload', 'POST')); toast('Node library reloaded'); } catch (e) { toast(e.message, true); } });
  $('#palette-search').addEventListener('input', renderPalette);

  /* ------------------------------------------------------------------ serialize / load */
  function scrub(api) {
    if (!ENV_ONLY.test(api.token || '')) api.token = '';
    for (const p of api.params || []) {
      if (typeof p.value === 'string' && (p.type === 'secret' || SENSITIVE.test(p.name) || SENSITIVE.test(p.target || '')) && !ENV_ONLY.test(p.value)) p.value = '';
    }
  }

  // mode: 'run' keeps everything; 'export' drops secrets; 'save' also drops uploaded files
  function serialize(mode) {
    const out = {
      aeonium: '1.0', name: S.name,
      nodes: S.nodes.map(n => {
        const o = { id: n.id, type: n.type, kind: isApi(n) ? 'api' : 'builtin', title: n.title, pos: [Math.round(n.pos[0]), Math.round(n.pos[1])] };
        if (isApi(n)) { o.api = clone(n.api); o.outputs = clone(n.outputs); if (mode !== 'run') scrub(o.api); }
        else { o.values = clone(n.values || {}); if (mode !== 'run' && n.type === 'input.secret') o.values.value = ''; }
        if (mode === 'save') {
          const strip = (v) => (typeof v === 'string' && v.startsWith('data:') && v.length > 2000 ? '' : v);
          if (o.values) for (const k of Object.keys(o.values)) o.values[k] = strip(o.values[k]);
          if (o.api) for (const p of o.api.params) p.value = strip(p.value);
        }
        return o;
      }),
      links: S.links.map(l => ({ from: [...l.from], to: [...l.to] }))
    };
    if (S.description) out.description = S.description;
    return out;
  }

  const str = (v, max, dflt = '') => (typeof v === 'string' ? v.slice(0, max) : dflt);
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.nodes)) throw new Error('This is not an Aeonium workflow file.');
    if (raw.nodes.length > 400) throw new Error('This workflow has too many nodes.');
    const ids = new Map(), nodes = [];
    for (const r of raw.nodes) {
      if (!r || typeof r !== 'object' || typeof r.type !== 'string') throw new Error('A node is missing its type.');
      const id = /^[\w-]{1,40}$/.test(r.id || '') && !ids.has(r.id) ? r.id : uid();
      ids.set(r.id, id);
      const pos = Array.isArray(r.pos) && r.pos.length === 2 && r.pos.every(Number.isFinite) ? [r.pos[0], r.pos[1]] : [40 + nodes.length * 40, 40 + nodes.length * 30];
      const spec = S.specs[str(r.type, 64)];
      const n = { id, type: str(r.type, 64), title: str(r.title, 60, spec ? spec.title : 'Node'), pos };
      if (r.api && typeof r.api === 'object') {
        const a = r.api;
        n.api = { method: str(a.method, 8, 'GET').toUpperCase(), url: str(a.url, 2000), auth: { type: 'none', ...(a.auth && typeof a.auth === 'object' ? a.auth : {}) }, token: str(a.token, 500), body_type: str(a.body_type, 12, 'json'), timeout: a.timeout || 60,
          params: (Array.isArray(a.params) ? a.params : []).filter(p => p && typeof p.name === 'string' && p.name).slice(0, 60).map(p => ({ ...p, name: p.name.slice(0, 60), in: PARAM_IN.includes(p.in) ? p.in : 'body' })) };
        if (a.body !== undefined) n.api.body = a.body;
        n.outputs = (Array.isArray(r.outputs) ? r.outputs : []).filter(o => o && typeof o.name === 'string' && o.name).slice(0, 40).map(o => ({ ...o, name: o.name.slice(0, 60) }));
        if (!n.outputs.length) n.outputs = [{ name: 'response', path: '$', type: 'json' }];
      } else if (spec && spec.kind === 'builtin') {
        n.values = {}; for (const f of spec.fields) n.values[f.name] = f.default;
        if (r.values && typeof r.values === 'object') Object.assign(n.values, r.values);
      } else n.values = {};
      nodes.push(n);
    }
    const links = [];
    for (const l of Array.isArray(raw.links) ? raw.links : []) {
      try {
        const [a, ao] = l.from, [b, bo] = l.to;
        if (ids.has(a) && ids.has(b) && typeof ao === 'string' && typeof bo === 'string') links.push({ from: [ids.get(a), ao], to: [ids.get(b), bo] });
      } catch (e) { /* skip bad link */ }
    }
    return { name: str(raw.name, 80, 'Imported workflow'), description: str(raw.description, 300).trim(), nodes, links };
  }

  function load(raw, opts = {}) {
    const wf = normalize(raw);
    Object.values(doms).forEach(d => { ro.unobserve(d); d.remove(); });
    for (const k of Object.keys(doms)) delete doms[k];
    for (const k of Object.keys(rt)) delete rt[k];
    editing.clear(); S.sel = null; S.results = {};
    S.name = wf.name; S.description = wf.description; S.nodes = wf.nodes; S.links = wf.links;
    S.savedId = opts.libraryId || null; S.savedName = S.savedId ? wf.name : '';
    $('#wf-name').value = S.name;
    S.nodes.forEach(renderNode);
    refreshLinked(); drawLinks(); fit(); renderResults(); changed();
    S.dirty = false; paintChip();
    $('#hint').hidden = S.nodes.length > 0;
  }

  /* ------------------------------------------------------------------ layout */
  // Left-to-right columns by depth. keep: {id: [x, y]} leaves those nodes where they are.
  function arrange(keep) {
    if (!S.nodes.length) return;
    const GX = 90, GY = 36;
    const src = {}; S.nodes.forEach(n => { src[n.id] = []; });
    S.links.forEach(l => { if (src[l.to[0]]) src[l.to[0]].push(l.from[0]); });
    const depth = {};
    const calc = (id, seen) => {
      if (id in depth) return depth[id];
      if (seen.has(id)) return 0;
      seen.add(id);
      return (depth[id] = src[id].length ? 1 + Math.max(...src[id].map(i => calc(i, seen))) : 0);
    };
    S.nodes.forEach(n => calc(n.id, new Set()));
    const cols = [];
    S.nodes.forEach(n => { (cols[depth[n.id]] = cols[depth[n.id]] || []).push(n); });
    const dim = (n) => { const d = doms[n.id]; return [d ? d.offsetWidth : 290, d ? d.offsetHeight : 160]; };
    const pos = {}, heights = [];
    let x = 0;
    cols.forEach((col) => {
      const key = (n, i) => { const ys = src[n.id].map(id => pos[id] && pos[id][1]).filter(v => v != null); return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : i * 200; };
      const ordered = col.map((n, i) => [key(n, i), n]).sort((a, b) => a[0] - b[0]).map(e => e[1]);
      let y = 0, w = 0;
      ordered.forEach(n => { const [nw, nh] = dim(n); pos[n.id] = [x, y]; y += nh + GY; w = Math.max(w, nw); });
      heights.push(y - GY); x += w + GX;
    });
    const tallest = Math.max(...heights);
    cols.forEach((col, i) => { const off = (tallest - heights[i]) / 2; col.forEach(n => { pos[n.id][1] += off; }); });
    const kept = keep ? S.nodes.filter(n => keep[n.id]) : [];
    if (!kept.length) { S.nodes.forEach(n => { n.pos = [pos[n.id][0] + 40, pos[n.id][1] + 40]; }); }
    else {
      const a = kept[0], dx = keep[a.id][0] - pos[a.id][0], dy = keep[a.id][1] - pos[a.id][1];
      const placed = kept.map(n => { n.pos = [keep[n.id][0], keep[n.id][1]]; return n; });
      S.nodes.filter(n => !keep[n.id]).forEach(n => {
        n.pos = [pos[n.id][0] + dx, pos[n.id][1] + dy];
        const [w, h] = dim(n);
        for (let guard = 0; guard < 80; guard++) {
          const hit = placed.find(o => { const [ow, oh] = dim(o); return n.pos[0] < o.pos[0] + ow + 20 && o.pos[0] < n.pos[0] + w + 20 && n.pos[1] < o.pos[1] + oh + GY && o.pos[1] < n.pos[1] + h + GY; });
          if (!hit) break;
          n.pos[1] = hit.pos[1] + dim(hit)[1] + GY;
        }
        placed.push(n);
      });
    }
    S.nodes.forEach(n => { const d = doms[n.id]; if (d) { d.style.left = n.pos[0] + 'px'; d.style.top = n.pos[1] + 'px'; } });
    drawLinks();
  }

  // Show a workflow produced by the AI. opts.keep keeps retained nodes where they were.
  function loadGenerated(wf, opts = {}) {
    load(wf, { libraryId: opts.libraryId || null });
    const keep = opts.keep && S.nodes.some(n => opts.keep[n.id]) ? opts.keep : null;
    arrange(keep); fit(); changed();
  }

  let saveTimer = null;
  function saveDraft() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const d = serialize('save'); d._lib = S.savedId; d._dirty = S.dirty;
        localStorage.setItem('aeonium.draft', JSON.stringify(d));
      } catch (e) { /* storage full or blocked */ }
    }, 400);
  }
  function changed() {
    S.dirty = true; paintChip(); saveDraft();
    $('#hint').hidden = S.nodes.length > 0;
  }
  function paintChip() {
    const chip = $('#wf-chip');
    let text = '', warn = false;
    if (S.savedId) { text = S.dirty ? 'Customized · unsaved changes' : 'Customized'; warn = S.dirty; }
    else if (S.dirty && S.nodes.length) { text = 'Not saved to library'; warn = true; }
    chip.hidden = !text; chip.textContent = text; chip.classList.toggle('warn', warn);
  }
  async function confirmDiscard() {
    return !S.dirty || !S.nodes.length || await uiConfirm(
      'This workflow has changes that are not saved to the library. Continue and leave them behind?\n\nTip: Save keeps it in Customized, Export downloads a file.',
      { title: 'Unsaved changes', ok: 'Leave them behind' });
  }

  /* ------------------------------------------------------------------ run */
  let controller = null;
  const runBtn = $('#btn-run');
  function setRunning(on) {
    runBtn.classList.toggle('stop', on);
    runBtn.querySelector('span').textContent = on ? 'Stop' : 'Run';
    runBtn.dataset.tip = on ? 'Stop the running workflow' : 'Run the workflow (Ctrl+Enter)';
    runBtn.setAttribute('aria-label', on ? 'Stop workflow' : 'Run workflow');
  }

  async function runWorkflow() {
    if (controller) { controller.abort(); return; }
    if (!S.nodes.length) return toast('Add some nodes first.');
    for (const k of Object.keys(rt)) { delete rt[k]; }
    S.nodes.forEach(paintStatus);
    controller = new AbortController(); setRunning(true);
    let outputs = null, failed = false;
    try {
      const res = await fetch('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(serialize('run')), signal: controller.signal });
      if (!res.ok) { let m = res.statusText; try { m = (await res.json()).error || m; } catch (e) { /* */ } throw new Error(m); }
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.type === 'node') { rt[ev.id] = ev; const n = byId(ev.id); if (n) paintStatus(n); }
          else if (ev.type === 'done') { outputs = ev.outputs; failed = !ev.ok; }
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') toast('Stopped.'); else toast('Run failed: ' + e.message, true);
    } finally { controller = null; setRunning(false); }
    if (outputs) {
      S.results = outputs; renderResults();
      if (Object.keys(outputs).length) $('#results').hidden = false;
      if (failed) toast('Some nodes failed. See the red cards.', true); else toast('Workflow finished.');
    }
  }
  runBtn.addEventListener('click', runWorkflow);

  function renderResults() {
    const body = $('#results-body'); body.replaceChildren();
    const keys = Object.keys(S.results);
    $('#results-sub').textContent = keys.length ? `${keys.length} result${keys.length > 1 ? 's' : ''}` : '';
    if (!keys.length) body.append(el('div', { class: 'muted', text: 'Add an Output node and run the workflow to see its results here. Preview nodes show their value on the card.' }));
    for (const k of keys) { const host = el('div', { class: 'pv' }); A.renderValue(host, S.results[k], 'auto'); body.append(el('div', { class: 'rcard' }, el('h4', { text: k }), host)); }
  }
  $('#btn-results').addEventListener('click', () => { const r = $('#results'); r.hidden = !r.hidden; });
  $('#results-close').addEventListener('click', () => { $('#results').hidden = true; });

  /* ------------------------------------------------------------------ toolbar */
  const closePopovers = () => document.querySelectorAll('.popover').forEach(p => {
    p.hidden = true;
    const b = p.parentElement && p.parentElement.querySelector('[aria-haspopup]');
    if (b) b.setAttribute('aria-expanded', 'false');
  });
  function popover(btn, pop) {
    btn.addEventListener('click', (e) => { e.stopPropagation(); const open = pop.hidden; closePopovers(); pop.hidden = !open; btn.setAttribute('aria-expanded', String(open)); });
    pop.addEventListener('click', (e) => e.stopPropagation());
  }
  popover($('#btn-theme'), $('#theme-panel'));
  document.addEventListener('click', closePopovers);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePopovers(); });

  $('#wf-name').addEventListener('input', (e) => { S.name = e.target.value; changed(); });
  $('#btn-fit').addEventListener('click', fit);
  $('#btn-new').addEventListener('click', async () => { if (await confirmDiscard()) load({ aeonium: '1.0', name: 'Untitled workflow', nodes: [], links: [] }); });
  $('#btn-import').addEventListener('click', () => $('#file-import').click());
  $('#file-import').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    if (f.size > 40 * 1024 * 1024) return toast('That file is too large.', true);
    if (!await confirmDiscard()) return;
    try { load(JSON.parse(await f.text())); toast('Imported ' + S.name); } catch (err) { toast(err.message, true); }
  });
  function download(text, filename, type) {
    const blob = new Blob([text], { type });
    const a = el('a', { href: URL.createObjectURL(blob) }); a.download = filename;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  popover($('#btn-export'), $('#export-panel'));
  $('#export-json').addEventListener('click', () => {
    closePopovers();
    download(JSON.stringify(serialize('export'), null, 2) + '\n', slug(S.name) + '.aeonium.json', 'application/json');
    toast('Exported. Tokens and secrets were left out.');
  });
  $('#btn-arrange').addEventListener('click', () => { if (!S.nodes.length) return; arrange(null); fit(); changed(); });

  /* ------------------------------------------------------------------ workflow library */
  const libDlg = $('#library');
  const lib = { data: null, cat: 'All', q: '' };

  async function refreshLibrary() {
    try { lib.data = await http('/api/library'); } catch (e) { toast(e.message, true); return; }
    if (lib.cat !== 'All' && !lib.data.categories.some(c => c.name === lib.cat)) lib.cat = 'All';
    renderLibrary();
  }

  function openLibrary() {
    lib.q = ''; $('#lib-search').value = '';
    libDlg.showModal();
    refreshLibrary();
  }

  const libMatch = (it) => !lib.q || `${it.name} ${it.description} ${it.category} ${it.note} ${it.requires.join(' ')}`.toLowerCase().includes(lib.q);

  function renderLibrary() {
    const cats = lib.data.categories;
    const nav = $('#lib-cats'); nav.replaceChildren();
    const catBtn = (name, count) => el('button', { type: 'button', 'aria-current': String(lib.cat === name), onclick: () => { lib.cat = name; renderLibrary(); } },
      el('span', { text: name }), el('span', { class: 'n', text: String(count) }));
    nav.append(catBtn('All', cats.reduce((n, c) => n + c.items.length, 0)), el('div', { class: 'sep' }));
    for (const c of cats) nav.append(catBtn(c.name, c.items.length));

    const host = $('#lib-items'); host.replaceChildren();
    let shown = 0;
    for (const c of cats) {
      if (lib.cat !== 'All' && lib.cat !== c.name) continue;
      const items = c.items.filter(libMatch);
      const advertise = c.name === 'Customized' && !c.items.length && !lib.q;
      if (!items.length && !advertise) continue;
      shown++;
      host.append(el('h3', { text: c.name }));
      if (advertise) host.append(el('div', { class: 'lib-empty', text: 'Nothing saved yet. Press Save in the top bar to keep the workflow on your canvas here.' }));
      else host.append(el('div', { class: 'lgrid' }, items.map(libCard)));
    }
    if (!shown) host.append(el('div', { class: 'lib-empty', text: lib.q ? `No workflows match “${lib.q}”.` : 'Nothing here yet.' }));
  }

  function libCard(item) {
    const meta = el('div', { class: 'lmeta' },
      item.requires.map(k => el('span', { class: 'badge key', text: k, title: 'Environment variable this workflow reads' })),
      !item.custom && !item.requires.length && !item.note ? el('span', { class: 'badge free', text: 'No account needed' }) : null,
      el('span', { class: 'badge', text: `${item.nodes} node${item.nodes === 1 ? '' : 's'}` }));
    const desc = item.description || (item.saved ? 'Saved ' + new Date(item.saved).toLocaleString() : '');
    const main = el('button', { type: 'button', class: 'lmain', onclick: () => openFromLibrary(item) },
      el('span', { class: 'lname', text: item.name }),
      desc ? el('span', { class: 'ldesc', text: desc }) : null,
      item.note ? el('span', { class: 'lnote', text: item.note }) : null, meta);
    const card = el('article', { class: 'lcard' }, main);
    if (item.custom) {
      card.append(el('div', { class: 'lacts' },
        el('button', { type: 'button', title: 'Rename', 'aria-label': 'Rename ' + item.name, onclick: () => startRename(item, card, main) }, penIcon()),
        el('button', { type: 'button', class: 'del', title: 'Delete', 'aria-label': 'Delete ' + item.name, onclick: () => deleteSaved(item) }, trashIcon())));
    }
    return card;
  }

  function svgIcon(d) {
    const svgEl = document.createElementNS(SVGNS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svgEl.setAttribute(k, v);
    for (const part of d) { const path = document.createElementNS(SVGNS, 'path'); path.setAttribute('d', part); svgEl.append(path); }
    return svgEl;
  }
  const penIcon = () => svgIcon(['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4']);
  const trashIcon = () => svgIcon(['M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13']);

  function startRename(item, card, main) {
    const input = el('input', { type: 'text', class: 'rename', maxLength: 80, spellcheck: false, 'aria-label': 'Workflow name' });
    input.value = item.name;
    const box = el('div', { class: 'lmain' }, input, el('span', { class: 'ldesc', text: 'Enter to save, Esc to cancel' }));
    card.replaceChild(box, main);
    let done = false;
    const finish = async (commit) => { if (done) return; done = true; if (commit) await commitRename(item, input.value); else renderLibrary(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
    input.addEventListener('blur', () => finish(true));
    input.focus(); input.select();
  }

  async function commitRename(item, value) {
    const name = value.trim().replace(/\s+/g, ' ');
    if (!name || name === item.name) return renderLibrary();
    try {
      const r = await http('/api/library/' + encodeURIComponent(item.id), 'PUT', { name });
      item.name = r.item.name;
      if (S.savedId === item.id) { S.name = item.name; S.savedName = item.name; $('#wf-name').value = item.name; saveDraft(); }
      toast(`Renamed to “${item.name}”.`);
    } catch (e) { toast(e.message, true); }
    refreshLibrary();
  }

  async function deleteSaved(item) {
    if (!await uiConfirm(`Delete “${item.name}” from Customized? This cannot be undone.`,
      { title: 'Delete workflow', ok: 'Delete', danger: true })) return;
    try {
      await http('/api/library/' + encodeURIComponent(item.id), 'DELETE');
      if (S.savedId === item.id) { S.savedId = null; S.savedName = ''; saveDraft(); paintChip(); }
      toast(`Deleted “${item.name}”.`);
    } catch (e) { toast(e.message, true); }
    refreshLibrary();
  }

  async function openFromLibrary(item) {
    if (!await confirmDiscard()) return;
    try {
      const wf = await http('/api/library/' + encodeURIComponent(item.id));
      load(wf, { libraryId: item.custom ? item.id : null });
      libDlg.close();
      toast(`Opened “${S.name}”.`);
    } catch (e) { toast(e.message, true); if (item.custom) refreshLibrary(); }
  }

  $('#btn-library').addEventListener('click', openLibrary);
  $('#lib-close').addEventListener('click', () => libDlg.close());
  libDlg.addEventListener('click', (e) => { if (e.target === libDlg) libDlg.close(); });
  $('#lib-search').addEventListener('input', (e) => { lib.q = e.target.value.trim().toLowerCase(); if (lib.data) renderLibrary(); });

  /* ------------------------------------------------------------------ save to Customized */
  function openSave() {
    if (!S.nodes.length) return toast('The canvas is empty. Add some nodes first.');
    const input = el('input', { type: 'text', class: 'name-input', maxLength: 80, spellcheck: false, 'aria-label': 'Workflow name' });
    input.value = (S.name || '').trim() || 'Untitled workflow';
    const doSave = async (asNew) => {
      const name = input.value.trim().replace(/\s+/g, ' ');
      if (!name) { toast('Give the workflow a name.', true); input.focus(); return; }
      S.name = name; $('#wf-name').value = name;
      const payload = serialize('save');
      try {
        let item;
        if (S.savedId && !asNew) {
          try { item = (await http('/api/library/' + encodeURIComponent(S.savedId), 'PUT', { name, workflow: payload })).item; }
          catch (e) {
            if (e.status === 404) { S.savedId = null; S.savedName = ''; paintChip(); toast('The saved copy was deleted. Press Save again to create it anew.', true); return; }
            throw e;
          }
        } else item = (await http('/api/library', 'POST', { name, workflow: payload })).item;
        S.savedId = item.id; S.savedName = item.name; S.name = item.name; $('#wf-name').value = item.name;
        S.dirty = false; paintChip(); saveDraft();
        modal.close();
        toast(`Saved “${item.name}” to Customized.`);
      } catch (e) { toast(e.message, true); }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(false); } });
    const buttons = [el('button', { class: 'btn primary', type: 'button', text: S.savedId ? 'Update saved workflow' : 'Save to Customized', onclick: () => doSave(false) })];
    if (S.savedId) buttons.push(el('button', { class: 'btn', type: 'button', text: 'Save as new copy', onclick: () => doSave(true) }));
    openModal('Save workflow', el('div', { class: 'save-form' },
      el('label', { text: S.savedId ? `Saved in Customized as “${S.savedName}”. Change the name to rename it.` : 'Name' }),
      input,
      el('p', { class: 'save-note', text: 'The nodes, links and settings are kept. Tokens and secrets are not: use {{env:NAME}} for keys. Uploaded files over 2 KB are left out.' }),
      el('div', { class: 'row' }, buttons)));
    input.focus(); input.select();
  }
  $('#btn-save').addEventListener('click', openSave);

  // Shared with describe.js and ai.js
  A.app = { S, http, toast, load, serialize, confirmDiscard, uiConfirm, uiPrompt, paintChip, saveDraft, openModal, closePopovers, arrange, fit, loadGenerated, slug, download, changed };

  /* ------------------------------------------------------------------ start */
  (async function init() {
    applyView();
    try { setSpecs(await http('/api/nodes')); } catch (e) { toast('Could not load nodes: ' + e.message, true); }
    let draft = null, listing = null;
    try { draft = JSON.parse(localStorage.getItem('aeonium.draft') || 'null'); } catch (e) { /* ignore */ }
    try { listing = await http('/api/library'); } catch (e) { /* offline library */ }
    const items = listing ? listing.categories.flatMap(c => c.items) : [];
    const empty = { aeonium: '1.0', name: 'Untitled workflow', nodes: [], links: [] };
    try {
      if (draft && draft.nodes && draft.nodes.length) {
        const libraryId = items.some(i => i.custom && i.id === draft._lib) ? draft._lib : null;
        load(draft, { libraryId });
        S.dirty = !!draft._dirty; paintChip();
      } else if (items.some(i => i.id === 'std-city-weather')) load(await http('/api/library/std-city-weather'));
      else load(empty);
    } catch (e) { load(empty); }
    A.debug = { S, rt, serialize, load, runWorkflow, openSave, openLibrary, lib };
  })();
})(window.Aeonium);
