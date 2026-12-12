window.Aeonium = window.Aeonium || {};
(function (A) {
  'use strict';
  const KEY = 'aeonium.theme';
  const DEFAULT = { mode: 'system', accent: '#8e4585' };
  const root = document.documentElement;
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let theme = Object.assign({}, DEFAULT);

  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (['light', 'dark', 'system'].includes(saved.mode)) theme.mode = saved.mode;
    if (/^#[0-9a-f]{6}$/i.test(saved.accent || '')) theme.accent = saved.accent;
  } catch (e) { /* ignore */ }

  function ink(hex) {
    const n = parseInt(hex.slice(1), 16);
    const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
    return lum > 150 ? '#1b1420' : '#ffffff';
  }

  function apply() {
    const dark = theme.mode === 'dark' || (theme.mode === 'system' && media.matches);
    root.dataset.theme = dark ? 'dark' : 'light';
    root.style.setProperty('--accent', theme.accent);
    root.style.setProperty('--accent-ink', ink(theme.accent));
    document.querySelectorAll('#theme-panel [data-mode]').forEach(b =>
      b.setAttribute('aria-checked', String(b.dataset.mode === theme.mode)));
    document.querySelectorAll('#theme-panel .swatch[data-color]').forEach(b =>
      b.classList.toggle('on', b.dataset.color.toLowerCase() === theme.accent.toLowerCase()));
    const input = document.getElementById('accent-input');
    if (input) input.value = theme.accent;
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(theme)); } catch (e) { /* ignore */ }
    apply();
  }

  media.addEventListener('change', () => { if (theme.mode === 'system') apply(); });

  document.querySelectorAll('#theme-panel .swatch[data-color]').forEach(b => {
    b.style.background = b.dataset.color;
    b.addEventListener('click', () => { theme.accent = b.dataset.color; save(); });
  });
  document.querySelectorAll('#theme-panel [data-mode]').forEach(b =>
    b.addEventListener('click', () => { theme.mode = b.dataset.mode; save(); }));
  const input = document.getElementById('accent-input');
  input.addEventListener('input', () => { theme.accent = input.value; save(); });
  document.getElementById('theme-reset').addEventListener('click', () => { theme = Object.assign({}, DEFAULT); save(); });

  A.theme = { apply };
  apply();
})(window.Aeonium);
