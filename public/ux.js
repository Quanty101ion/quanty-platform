/* Connection UX for the Mini App and the site: a thin banner when the phone goes offline, and a timeout for GET /api requests
   so a dead server shows "server unavailable" instead of an endless spinner. Loaded with `defer`, no dependencies.
   Only same-origin GET requests under /api/ get the timeout (uploads and writes are never cut). */
(function (root) {
  var TIMEOUT_MS = 20000;
  var TEXT = {
    ru: { offline: 'Нет связи с интернетом', slow: 'Сервер долго не отвечает, попробуй ещё раз' },
    en: { offline: 'No internet connection', slow: 'The server is not answering, try again' }
  };
  function lng() { return (root.QI && root.QI.lang === 'en') || (root.document && /^en/i.test(root.document.documentElement.lang || '')) ? 'en' : 'ru'; }
  function banner(text, kind) {
    var d = root.document; if (!d || !d.body) return;
    var el = d.getElementById('netBanner');
    if (!text) { if (el && el.parentNode) el.parentNode.removeChild(el); return; }
    if (!el) {
      el = d.createElement('div'); el.id = 'netBanner'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
      d.body.appendChild(el);
    }
    el.className = 'net-banner ' + (kind || 'off'); el.textContent = text;
  }
  var slowTimer = null;
  function flash(text) {
    banner(text, 'slow'); clearTimeout(slowTimer);
    slowTimer = setTimeout(function () { if (root.navigator && root.navigator.onLine === false) banner(TEXT[lng()].offline, 'off'); else banner(''); }, 5000);
  }
  function sync() { if (root.navigator && root.navigator.onLine === false) banner(TEXT[lng()].offline, 'off'); else banner(''); }
  if (root.addEventListener) { root.addEventListener('offline', sync); root.addEventListener('online', sync); }
  if (root.document) { if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', sync); else sync(); }

  function isApiGet(input, init) {
    try {
      var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (method !== 'GET') return false;
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var u = new URL(url, root.location && root.location.href);
      return u.origin === (root.location && root.location.origin) && u.pathname.indexOf('/api/') === 0;
    } catch (e) { return false; }
  }
  if (typeof root.fetch === 'function' && typeof root.AbortController === 'function') {
    var native = root.fetch.bind(root);
    root.fetch = function (input, init) {
      if (!isApiGet(input, init) || (init && init.signal) || (input && input.signal)) return native(input, init);
      var ctl = new root.AbortController(), timer = setTimeout(function () { ctl.abort(); flash(TEXT[lng()].slow); }, TIMEOUT_MS);
      var next = Object.assign({}, init || {}, { signal: ctl.signal });
      return native(input, next).then(function (r) { clearTimeout(timer); return r; }, function (e) { clearTimeout(timer); throw e; });
    };
  }
  root.QNet = { isApiGet: isApiGet, TIMEOUT_MS: TIMEOUT_MS, TEXT: TEXT };
})(typeof window !== 'undefined' ? window : globalThis);
