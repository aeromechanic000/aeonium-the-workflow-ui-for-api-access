// Runs before first paint so the page never flashes the wrong theme.
(function () {
  var mode = 'system', accent = '#8e4585';
  try {
    var t = JSON.parse(localStorage.getItem('aeonium.theme') || '{}');
    if (t.mode === 'light' || t.mode === 'dark' || t.mode === 'system') mode = t.mode;
    if (/^#[0-9a-f]{6}$/i.test(t.accent || '')) accent = t.accent;
  } catch (e) { /* storage unavailable: use defaults */ }
  var dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  var root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.setProperty('--accent', accent);
  var n = parseInt(accent.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  root.style.setProperty('--accent-ink', (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#1b1420' : '#ffffff');
})();
