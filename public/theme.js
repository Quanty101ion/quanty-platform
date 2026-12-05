/* Mini App theme. Choice is localStorage (`quanty-theme`); the page also syncs it to the profile when initData is present.
   auto follows Telegram themeParams (bg colour, then colorScheme). No libraries. */
(function (root) {
  var KEY = 'quanty-theme';
  var THEMES = ['auto', 'dark', 'light'];
  /* Removed themes: a saved value is read back as auto and replaced in storage. */
  var LEGACY = ['quanty'];
  var memory = null;

  function normalize(value) {
    var v = typeof value === 'string' ? value.trim() : '';
    return THEMES.indexOf(v) >= 0 ? v : null;
  }
  function hex(value) {
    var s = String(value || '').trim();
    return /^#[0-9a-f]{6}$/i.test(s) ? s : '';
  }
  function lightHex(s) {
    var n = parseInt(s.slice(1), 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (r * 299 + g * 587 + b * 114) / 1000 >= 160;
  }
  function read() {
    try {
      var raw = root.localStorage && root.localStorage.getItem(KEY);
      var saved = normalize(raw);
      if (saved) return saved;
      if (typeof raw === 'string' && LEGACY.indexOf(raw.trim()) >= 0) {
        root.localStorage.setItem(KEY, 'auto');
        return 'auto';
      }
    } catch (e) {}
    return memory || 'auto';
  }
  function write(value) {
    var next = normalize(value);
    if (!next) return null;
    memory = next;
    try { if (root.localStorage) root.localStorage.setItem(KEY, next); } catch (e) {}
    return next;
  }
  /** Resolved palette. `forced` (query ?scheme=) wins and is not stored. */
  function schemeOf(choice, opts) {
    opts = opts || {};
    var forced = opts.forced;
    if (forced === 'light' || forced === 'dark') return forced;
    var theme = normalize(choice) || 'auto';
    if (theme !== 'auto') return theme;
    var bg = hex(opts.themeParams && opts.themeParams.bg_color);
    if (bg) return lightHex(bg) ? 'light' : 'dark';
    return opts.colorScheme === 'light' ? 'light' : 'dark';
  }
  var AUTO_VARS = ['--bg', '--bg2', '--text', '--muted', '--accent', '--card', '--card2', '--bad'];
  function apply(doc, choice, opts) {
    opts = opts || {};
    var theme = normalize(choice) || 'auto';
    var scheme = schemeOf(theme, opts);
    var el = doc.documentElement || doc;
    el.dataset.scheme = scheme;
    el.dataset.theme = theme;
    if (el.style && el.style.removeProperty) {
      for (var i = 0; i < AUTO_VARS.length; i++) el.style.removeProperty(AUTO_VARS[i]);
    }
    var bg = scheme === 'light' ? '#f5efff' : '#0b0716';
    var params = theme === 'auto' && !opts.forced ? (opts.themeParams || null) : null;
    if (params && el.style && el.style.setProperty) {
      var bgHex = hex(params.bg_color);
      var bg2 = hex(params.secondary_bg_color);
      var text = hex(params.text_color);
      var muted = hex(params.hint_color);
      var accent = hex(params.button_color) || hex(params.accent_text_color) || hex(params.link_color);
      var card = hex(params.section_bg_color);
      var card2 = hex(params.bottom_bar_bg_color) || hex(params.secondary_bg_color);
      var bad = hex(params.destructive_text_color);
      if (bgHex) { el.style.setProperty('--bg', bgHex); bg = bgHex; }
      if (bg2) el.style.setProperty('--bg2', bg2);
      if (text) el.style.setProperty('--text', text);
      if (muted) el.style.setProperty('--muted', muted);
      if (accent) el.style.setProperty('--accent', accent);
      if (card) el.style.setProperty('--card', card);
      if (card2) el.style.setProperty('--card2', card2);
      if (bad) el.style.setProperty('--bad', bad);
    }
    var meta = doc.querySelector && doc.querySelector('meta[name="theme-color"]');
    if (meta) {
      if (meta.setAttribute) meta.setAttribute('content', bg);
      else meta.content = bg;
    }
    return { theme: theme, scheme: scheme, bg: bg };
  }

  /** Smooth colour change (site and Mini App): .theme-fade lives in style.css and is on for 450 ms. Skipped with prefers-reduced-motion. */
  function fade() {
    try {
      if (!root.document || (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
      var el = root.document.documentElement; el.classList.add('theme-fade');
      setTimeout(function () { el.classList.remove('theme-fade'); }, 450);
    } catch (e) {}
  }
  root.QTheme = {
    KEY: KEY,
    THEMES: THEMES.slice(),
    normalize: normalize,
    read: read,
    write: write,
    fade: fade,
    schemeOf: schemeOf,
    apply: apply,
  };
})(typeof window !== 'undefined' ? window : globalThis);
