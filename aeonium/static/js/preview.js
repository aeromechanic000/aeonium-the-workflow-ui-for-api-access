window.Aeonium = window.Aeonium || {};
(function (A) {
  'use strict';

  // el('div', {class:'x', text:'hi', onclick: fn}, child, child)
  A.el = function (tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(n.dataset, v);
      else if (['value', 'checked', 'disabled', 'title', 'type', 'placeholder', 'draggable', 'accept',
        'rows', 'min', 'max', 'step', 'maxLength', 'spellcheck', 'autocomplete', 'multiple', 'src', 'alt',
        'controls', 'href'].includes(k)) n[k] = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c);
    return n;
  };
  const el = A.el;

  const IMG_URL = /^(data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml|avif);base64,|https?:\/\/)/i;
  const AUDIO_URL = /^(data:audio\/[\w.+-]+(;[\w=.-]+)*;base64,|https?:\/\/)/i;
  const VIDEO_URL = /^(data:video\/[\w.+-]+(;[\w=.-]+)*;base64,|https?:\/\/)/i;
  const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)(\?|#|$)/i;
  const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac|opus)(\?|#|$)/i;
  const VIDEO_EXT = /\.(mp4|webm|mov)(\?|#|$)/i;
  const MAX_TEXT = 200000;

  function kindOf(v) {
    if (typeof v === 'string') {
      const s = v.trim();
      if (/^data:image\//i.test(s) || (/^https?:\/\//i.test(s) && IMG_EXT.test(s))) return 'image';
      if (/^data:audio\//i.test(s) || (/^https?:\/\//i.test(s) && AUDIO_EXT.test(s))) return 'audio';
      if (/^data:video\//i.test(s) || (/^https?:\/\//i.test(s) && VIDEO_EXT.test(s))) return 'video';
      return 'text';
    }
    if (Array.isArray(v) && v.length && v.length <= 500 && v.every(x => x && typeof x === 'object' && !Array.isArray(x))) return 'table';
    if (v && typeof v === 'object') return 'json';
    return 'text';
  }

  const clip = (s) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + '\n… (truncated)' : s);
  const asText = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

  // Minimal Markdown -> DOM. Built from text nodes only, so nothing can inject HTML or links.
  function inline(parent, text) {
    const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      const t = m[0];
      if (t.startsWith('**')) parent.append(el('strong', { text: t.slice(2, -2) }));
      else if (t.startsWith('`')) parent.append(el('code', { text: t.slice(1, -1) }));
      else parent.append(el('em', { text: t.slice(1, -1) }));
      last = m.index + t.length;
    }
    if (last < text.length) parent.append(text.slice(last));
  }

  function markdown(host, src) {
    const box = el('div', { class: 'md' });
    const lines = clip(src).split(/\r?\n/);
    let list = null, para = null, code = null;
    const flush = () => { para = null; list = null; };
    for (const line of lines) {
      if (/^```/.test(line)) {
        if (code) { box.append(code); code = null; } else { flush(); code = el('pre', { class: 'code' }); code.dataset.open = '1'; }
        continue;
      }
      if (code) { code.append(line + '\n'); continue; }
      let m;
      if (!line.trim()) { flush(); continue; }
      if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { flush(); const h = el('h' + (m[1].length + 1)); inline(h, m[2]); box.append(h); continue; }
      if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
        if (!list || list.tagName !== 'UL') { list = el('ul'); box.append(list); }
        const li = el('li'); inline(li, m[1]); list.append(li); para = null; continue;
      }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        if (!list || list.tagName !== 'OL') { list = el('ol'); box.append(list); }
        const li = el('li'); inline(li, m[1]); list.append(li); para = null; continue;
      }
      list = null;
      if (!para) { para = el('p'); box.append(para); } else para.append(el('br'));
      inline(para, line);
    }
    if (code) box.append(code);
    host.append(box);
  }

  function table(host, rows) {
    const cols = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k) && cols.length < 12) cols.push(k);
    const cell = (v) => {
      if (v == null) return '';
      const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      return s.length > 160 ? s.slice(0, 160) + '…' : s;
    };
    host.append(el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' },
      el('thead', {}, el('tr', {}, cols.map(c => el('th', { text: c })))),
      el('tbody', {}, rows.slice(0, 200).map(r => el('tr', {}, cols.map(c => el('td', { text: cell(r[c]) }))))))));
  }

  A.renderValue = function (host, value, view) {
    host.replaceChildren();
    if (value === undefined) { host.append(el('div', { class: 'muted', text: 'No value yet. Run the workflow.' })); return; }
    let kind = !view || view === 'auto' ? kindOf(value) : view;
    const str = typeof value === 'string' ? value.trim() : '';
    if (kind === 'image') {
      if (!IMG_URL.test(str)) kind = 'text';
      else { host.append(el('img', { class: 'pv-img', src: str, alt: 'Result image' })); return; }
    }
    if (kind === 'audio') {
      if (!AUDIO_URL.test(str)) kind = 'text';
      else { host.append(el('audio', { controls: true, src: str })); return; }
    }
    if (kind === 'video') {
      if (!VIDEO_URL.test(str)) kind = 'text';
      else { host.append(el('video', { controls: true, src: str, class: 'pv-img' })); return; }
    }
    if (kind === 'table') {
      if (Array.isArray(value) && value.length && value.every(x => x && typeof x === 'object' && !Array.isArray(x))) { table(host, value); return; }
      kind = 'json';
    }
    if (kind === 'markdown') { markdown(host, asText(value)); return; }
    if (kind === 'json') { host.append(el('pre', { class: 'code', text: clip(JSON.stringify(value, null, 2) ?? String(value)) })); return; }
    host.append(el('pre', { class: 'code wrap', text: clip(asText(value)) }));
  };
})(window.Aeonium);
