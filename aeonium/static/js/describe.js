// Workflow description panel and Markdown export. The text is written by the server from the workflow definition (no AI).
(function (A) {
  'use strict';
  const { el } = A;
  const $ = (s) => document.querySelector(s);
  const dlg = $('#describe'), body = $('#desc-body');
  const st = { md: '', view: 'read', name: '' };

  async function fetchMarkdown() {
    const app = A.app;
    if (!app.S.nodes.length) throw new Error('The canvas is empty. Add some nodes first.');
    const res = await app.http('/api/describe', 'POST', { workflow: app.serialize('export') });
    return res.markdown;
  }

  function paint() {
    $('#desc-view-r').setAttribute('aria-checked', String(st.view === 'read'));
    $('#desc-view-s').setAttribute('aria-checked', String(st.view === 'source'));
    body.replaceChildren();
    if (st.view === 'source') body.append(el('pre', { class: 'code wrap desc-src', text: st.md }));
    else { const host = el('div', { class: 'md desc-md' }); A.renderValue(host, st.md, 'markdown'); body.append(host); }
  }

  async function open() {
    const app = A.app;
    if (!app.S.nodes.length) return app.toast('The canvas is empty. Add some nodes first.');
    app.closePopovers();
    body.replaceChildren(el('p', { class: 'muted', text: 'Writing the description…' }));
    if (!dlg.open) dlg.showModal();
    try { st.md = await fetchMarkdown(); st.name = app.S.name; paint(); }
    catch (e) { body.replaceChildren(el('p', { class: 'err-text', text: e.message })); }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(st.md); A.app.toast('Markdown copied.'); }
    catch (e) {
      const ta = el('textarea', { value: st.md }); document.body.append(ta); ta.select();
      try { document.execCommand('copy'); A.app.toast('Markdown copied.'); } catch (err) { A.app.toast('Copy failed. Use Download instead.', true); }
      ta.remove();
    }
  }

  const save = (md) => A.app.download(md, A.app.slug(A.app.S.name) + '.aeonium.md', 'text/markdown');

  $('#btn-describe').addEventListener('click', open);
  $('#desc-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  $('#desc-view-r').addEventListener('click', () => { st.view = 'read'; paint(); });
  $('#desc-view-s').addEventListener('click', () => { st.view = 'source'; paint(); });
  $('#desc-copy').addEventListener('click', copy);
  $('#desc-download').addEventListener('click', () => { if (st.md) save(st.md); });
  $('#export-md').addEventListener('click', async () => {
    A.app.closePopovers();
    try { save(await fetchMarkdown()); A.app.toast('Exported the description as Markdown.'); } catch (e) { A.app.toast(e.message, true); }
  });

  A.describe = { open, fetchMarkdown };
})(window.Aeonium);
