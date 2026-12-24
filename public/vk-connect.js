/* Admin VK ID connect: ADMIN_TOKEN, PKCE start on the server, OneTap, code exchange on the server. */
(function () {
  var tok = '';
  try { tok = localStorage.getItem('quantyAdmin') || ''; } catch (e) {}
  var gate = document.getElementById('gate');
  var panel = document.getElementById('panel');
  var statusEl = document.getElementById('vkStatus');
  var msgEl = document.getElementById('vkMsg');
  var offBtn = document.getElementById('vkOff');
  var auth = function () { return { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }; };

  function showPanel() {
    gate.classList.add('hidden');
    panel.classList.remove('hidden');
  }
  function setMsg(t) { msgEl.textContent = t || ''; }

  async function loadStatus() {
    var r = await fetch('/api/admin/vk', { headers: auth() });
    if (r.status === 401 || r.status === 403) throw new Error('Нужен ADMIN_TOKEN');
    var j = await r.json();
    var scopes = (j.scopes || []).join(', ') || 'нет';
    var miss = (j.missing || []).join(', ');
    var opt = (j.optionalMissing || []).join(', ');
    statusEl.textContent = j.connected
      ? ('VK подключён' + (j.userId ? ' · user ' + j.userId : '') + '. Доступы: ' + scopes + (miss ? '. Не хватает: ' + miss : '') + (opt ? '. Нет ' + opt + ' — пост всё равно пробуем' : '') + '. ' + (j.hint || ''))
      : ('VK не подключён. ' + (j.hint || ''));
    offBtn.classList.toggle('hidden', !j.connected);
    return j;
  }

  async function startWidget() {
    var r = await fetch('/api/admin/vk/start', { headers: auth() });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) { setMsg(j.error || 'Не удалось начать вход'); return; }
    if (!window.VKIDSDK) { setMsg('Не загрузился VK ID SDK'); return; }
    var VKID = window.VKIDSDK;
    VKID.Config.init({
      app: j.app,
      redirectUrl: j.redirectUrl,
      responseMode: VKID.ConfigResponseMode.Callback,
      source: VKID.ConfigSource.LOWCODE,
      scope: j.scope,
      state: j.state,
      codeChallenge: j.codeChallenge
    });
    var box = document.getElementById('vkOneTap');
    box.innerHTML = '';
    var oneTap = new VKID.OneTap();
    oneTap.render({ container: box, showAlternativeLogin: true })
      .on(VKID.WidgetEvents.ERROR, function (err) {
        setMsg('Ошибка VK ID: ' + (err && (err.message || err.error || JSON.stringify(err)) || 'unknown'));
      })
      .on(VKID.OneTapInternalEvents.LOGIN_SUCCESS, async function (payload) {
        setMsg('Обмениваю код на сервере…');
        var ex = await fetch('/api/admin/vk/exchange', {
          method: 'POST',
          headers: auth(),
          body: JSON.stringify({ code: payload.code, device_id: payload.device_id, state: payload.state || j.state })
        });
        var body = await ex.json().catch(function () { return {}; });
        if (!ex.ok) { setMsg(body.error || 'Обмен кода не удался'); return; }
        setMsg('VK подключён. Можно закрыть вкладку.');
        await loadStatus();
      });
  }

  async function enter(token) {
    tok = token;
    var check = await fetch('/api/admin/check', { headers: { authorization: 'Bearer ' + tok } });
    if (!check.ok) {
      document.getElementById('gateErr').textContent = 'Неверный ADMIN_TOKEN';
      return;
    }
    try { localStorage.setItem('quantyAdmin', tok); } catch (e) {}
    showPanel();
    await loadStatus();
    await startWidget();
  }

  document.getElementById('adminGo').onclick = function () {
    var v = document.getElementById('adminTok').value.trim();
    if (v) enter(v);
  };
  offBtn.onclick = async function () {
    if (!confirm('Отключить VK? Автопост на стену остановится.')) return;
    await fetch('/api/admin/vk/disconnect', { method: 'POST', headers: auth() });
    await loadStatus();
    setMsg('VK отключён.');
  };

  if (tok) enter(tok);
})();
