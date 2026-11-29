/* Shared UI helpers for the dashboard and the Mini App */
function t(key, vars) { return (typeof QI !== 'undefined' && QI.t) ? QI.t(key, vars) : key; }
function votesStr(n) { return (typeof QI !== 'undefined' && QI.votes) ? QI.votes(n) : (n + ' ' + plural(n, 'голос', 'голоса', 'голосов')); }
const ICON = { todo: () => px('square'), doing: () => px('hourglass'), done: () => px('check') };
const STATUS_RU = { todo: 'в планах', doing: 'в работе', done: 'готово' };
const OPT_ICONS = ['snow', 'sun', 'city', 'spark', 'fire', 'flower', 'moon', 'gamepad']; // icon names (public/icons.js)
const SVG_GRAD = '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="gq" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c3aed"/><stop offset=".6" stop-color="#a855f7"/><stop offset="1" stop-color="#f472b6"/></linearGradient></defs></svg>';
document.addEventListener('DOMContentLoaded', () => document.body.insertAdjacentHTML('afterbegin', SVG_GRAD));

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtTime(iso) { if (!iso) return '—'; const loc = (typeof QI !== 'undefined' && QI.lang === 'en') ? 'en-GB' : 'ru-RU'; return new Date(iso).toLocaleString(loc, { timeZone: 'Asia/Yekaterinburg' }) + ' (' + t('tz') + ')'; }
function fmtAgo(iso) {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 10) return t('ago.just');
  if (s < 60) return t('ago.s', { n: s });
  const m = Math.round(s / 60); if (m < 60) return t('ago.m', { n: m });
  const h = Math.round(m / 60); if (h < 48) return t('ago.h', { n: h });
  return t('ago.d', { n: Math.round(h / 24) });
}
function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
  const lead = /^\s*(✅|⚠️?|❌|🔔|🔕)/u.exec(String(msg));
  const icon = lead ? ({ '✅': 'check', '⚠': 'warn', '❌': 'cross', '🔔': 'bell', '🔕': 'bell' }[lead[1].replace('\uFE0F', '')] || '') : '';
  const text = String(msg).replace(/[\u2600-\u27BF\u2B50\u{1F300}-\u{1FAFF}\uFE0F]/gu, '').replace(/\s+/g, ' ').trim();
  t.innerHTML = (icon ? px(icon) + ' ' : '') + esc(text); t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------- poll ---------- */
function pollPct(o, total) { return total ? Math.round(o.votes / total * 100) : 0; }
function renderPoll(el, poll, opts = {}) {
  const { onVote = null } = opts;
  if (!poll.options.length) { el.innerHTML = `<div class="empty"><span class="em">${px('vote')}</span>${t('vote.empty')}</div>`; return; }
  const max = Math.max(...poll.options.map(o => o.votes));
  const key = poll.options.map(o => o.id).join(',') + (onVote ? ':i' : ':s');
  const bars = () => el.querySelectorAll('.opt');
  if (el.dataset.key !== key) {
    el.dataset.key = key;
    el.innerHTML = poll.options.map((o, i) => {
      const tag = onVote ? 'button' : 'div';
      return `<${tag} class="opt" data-id="${o.id}" style="animation:rise .45s ease ${i * 60}ms both">
        <div class="row"><div class="ico">${px(OPT_ICONS[i % OPT_ICONS.length])}</div>
          <div class="txt"><div class="ttl"><span class="tn"></span><span class="crown hidden">${px('crown')}</span><span class="tag hidden"></span></div><div class="dsc"></div></div>
          <div class="pc">0%</div></div>
        <div class="bar"><i></i></div><div class="meta"><span class="vc"></span><span class="pct2"></span></div></${tag}>`;
    }).join('');
    if (onVote) bars().forEach(b => b.addEventListener('click', e => {
      const r = b.getBoundingClientRect(), d = Math.max(r.width, r.height);
      const rp = document.createElement('span'); rp.className = 'ripple';
      rp.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
      b.appendChild(rp); setTimeout(() => rp.remove(), 650);
      onVote(Number(b.dataset.id));
    }));
  }
  const nodes = [...bars()];
  poll.options.forEach((o, i) => {
    const n = nodes[i]; if (!n) return;
    const pct = pollPct(o, poll.total);
    n.querySelector('.tn').textContent = o.title;
    n.querySelector('.dsc').textContent = o.description || '';
    n.querySelector('.dsc').classList.toggle('hidden', !o.description);
    n.querySelector('.pc').textContent = pct + '%';
    n.querySelector('.vc').textContent = votesStr(o.votes);
    n.querySelector('.pct2').textContent = '';
    n.classList.toggle('mine', poll.myVote === o.id);
    const tag = n.querySelector('.tag'); tag.textContent = t('vote.mine'); tag.classList.toggle('hidden', poll.myVote !== o.id);
    n.querySelector('.crown').classList.toggle('hidden', !(max > 0 && o.votes === max));
    requestAnimationFrame(() => requestAnimationFrame(() => { n.querySelector('.bar i').style.width = pct + '%'; }));
  });
}
function plural(n, a, b, c) { const m = Math.abs(n) % 100, k = m % 10; if (m > 10 && m < 20) return c; if (k > 1 && k < 5) return b; if (k === 1) return a; return c; }

/* ---------- laptop status ---------- */
function gaugeSvg(pct, label, sub) {
  const R = 34, C = 2 * Math.PI * R, p = Math.max(0, Math.min(100, Number(pct) || 0));
  const cls = p >= 92 ? 'bad' : p >= 80 ? 'warn' : '';
  return `<div class="gauge ${cls}"><svg viewBox="0 0 84 84"><circle class="trk" cx="42" cy="42" r="${R}"/><circle class="val" cx="42" cy="42" r="${R}" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - p / 100)).toFixed(1)}"/><text x="42" y="43">${Math.round(p)}%</text></svg><div class="nm">${esc(label)}</div><div class="sb" title="${esc(sub)}">${esc(sub)}</div></div>`;
}
function renderStatus(el, s) {
  if (!s || !s.lastHeartbeat) { el.innerHTML = `<div class="empty"><span class="em">${px('zzz')}</span>${t('status.empty')}</div>`; return; }
  const st = s.status || {}, g = [];
  if (st.cpu?.loadPercent != null) g.push(gaugeSvg(st.cpu.loadPercent, 'CPU', st.cpu.name ? st.cpu.name.replace(/\(R\)|\(TM\)|CPU|Processor/g, '').replace(/\s+/g, ' ').trim() : t('status.load')));
  if (st.ram?.totalGB) g.push(gaugeSvg(st.ram.usedGB / st.ram.totalGB * 100, 'RAM', `${st.ram.usedGB} / ${st.ram.totalGB} GB`));
  for (const x of st.gpu || []) {
    if (x.loadPercent != null) g.push(gaugeSvg(x.loadPercent, 'GPU', x.memTotalMB ? `${x.name} · ${(x.memUsedMB / 1024).toFixed(1)}/${(x.memTotalMB / 1024).toFixed(1)} ГБ` : x.name));
  }
  const gpuNoLoad = (st.gpu || []).filter(x => x.loadPercent == null);
  const disks = (st.disks || []).map(d => {
    const used = d.totalGB ? (d.totalGB - d.freeGB) / d.totalGB * 100 : 0, cls = used >= 92 ? 'bad' : used >= 80 ? 'warn' : '';
    return `<div class="disk ${cls}"><div class="row"><b>${px('disk')} ${esc(d.name)}</b><span class="muted">${t('status.diskFree', { free: d.freeGB, total: d.totalGB, used: Math.round(used) })}</span></div><div class="bar"><i style="width:${used.toFixed(1)}%"></i></div></div>`;
  }).join('');
  const chips = [];
  if (st.hostname) chips.push(`<span class="pill">${px('monitor')} ${esc(st.hostname)}</span>`);
  if (st.uptimeHours != null) chips.push(`<span class="pill">${px('clock')} ${t('status.uptime', { h: st.uptimeHours })}</span>`);
  for (const x of gpuNoLoad) chips.push(`<span class="pill">${px('chip')} ${esc(x.name)}</span>`);
  for (const j of st.jobs || []) chips.push(`<span class="pill">${px('gear')} ${esc(j)}</span>`);
  el.innerHTML = `<div class="${s.online ? '' : 'stale'}">
    <div class="hero-status"><span class="dot ${s.online ? '' : 'off'}"></span><div><div class="big">${s.online ? t('status.online') : t('status.offline')}</div><div class="muted">Heartbeat ${fmtAgo(s.lastHeartbeat)} · ${fmtTime(s.lastHeartbeat)}</div></div></div>
    ${g.length ? `<div class="gauges">${g.join('')}</div>` : ''}
    ${disks ? `<h3>${t('status.disks')}</h3>${disks}` : ''}
    ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}</div>`;
  el.querySelectorAll('.gauge .val').forEach(c => { const to = c.getAttribute('stroke-dashoffset'); c.setAttribute('stroke-dashoffset', c.getAttribute('stroke-dasharray')); requestAnimationFrame(() => requestAnimationFrame(() => c.setAttribute('stroke-dashoffset', to))); });
}

/* ---------- tasks ---------- */
function renderTasks(el, tasks, opts = {}) {
  const { manage = false } = opts;
  if (!tasks.length) { el.innerHTML = `<div class="empty"><span class="em">${px('tasks')}</span>${t('tasks.empty')}</div>`; return; }
  const groups = [['doing', px('hourglass') + ' ' + t('tasks.doing')], ['todo', px('square') + ' ' + t('tasks.todo')], ['done', px('check') + ' ' + t('tasks.done')]];
  el.innerHTML = groups.map(([k, title]) => {
    const list = tasks.filter(t => t.status === k); if (!list.length) return '';
    return `<div class="tgroup"><h3>${title} · ${list.length}</h3>${list.map(x => `<div class="task ${x.status}"><span class="ti">${ICON[x.status]()}</span><span class="tt">${esc(x.title)}</span>${manage
      ? `<select data-act="status" data-id="${x.id}">${['todo', 'doing', 'done'].map(s => `<option value="${s}" ${s === x.status ? 'selected' : ''}>${t('task.' + s)}</option>`).join('')}</select><button class="danger small" data-act="del" data-id="${x.id}">${px('cross')}</button>`
      : `<span class="schip ${x.status}">${t('task.' + x.status)}</span>`}</div>`).join('')}</div>`;
  }).join('');
}

/* ---------- Channel publishing queue (admin) ---------- */
function mountSchedule(root, getHeaders) {
  root.innerHTML = `
    <p class="lead" id="scInfo" data-i18n="admin.loading">Загрузка…</p>
    <div class="form"><input type="file" id="scFile" accept="image/jpeg,image/png"></div>
    <div class="form"><input id="scCap" placeholder="Подпись (до 1024 символов)" data-i18n-placeholder="sched.caption" maxlength="1024"></div>
    <div class="form"><input type="datetime-local" id="scWhen"><button id="scAdd">${px('calendar')} ${t('sched.plan')}</button><button id="scNow" class="ghost">${px('send')} ${t('sched.now')}</button></div>
    <small class="muted" id="scTz"></small>
    <div id="scList"></div>`;
  const $ = id => root.querySelector('#' + id);
  const H = () => getHeaders();
  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: { ...H(), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j;
  }
  async function toJpeg(file) { // downscale to <=1600px, JPEG
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  }
  async function load() {
    try {
      const q = await api('GET', '/api/admin/schedule');
      $('scTz').textContent = t('sched.tz', { tz: q.tz });
      $('scInfo').textContent = (q.channelReady ? '' : t('sched.noChannel')) + (q.pending.length ? t('sched.pending', { n: q.pending.length }) : t('sched.empty')) + (q.waiting ? t('sched.waiting', { n: q.waiting }) : '');
      $('scList').innerHTML = q.pending.map(r => `<div class="admin-row"><span>#${r.id} · ${esc(r.when)}${r.status === 'sending' ? t('sched.sending') : ''}<br><small class="muted">${esc((r.caption || t('sched.nocap')).slice(0, 60))}</small></span>${r.status === 'pending' ? `<button class="danger small" data-sc-del="${r.id}">${t('sched.cancel')}</button>` : ''}</div>`).join('')
        + (q.recent.length ? '<small class="muted">' + t('sched.recent') + q.recent.map(r => px(r.status === 'sent' ? 'check' : 'cross') + '#' + r.id).join(' ') + '</small>' : '');
    } catch (e) { $('scInfo').textContent = e.message; }
  }
  async function add(now) {
    const f = $('scFile').files[0]; if (!f) return toast(t('sched.pickImg'));
    if (!now && !$('scWhen').value) return toast(t('sched.pickTime'));
    if (now && !confirm(t('sched.nowQ'))) return;
    try {
      const image = await toJpeg(f);
      await api('POST', '/api/admin/schedule', { image, caption: $('scCap').value, when: now ? 'now' : $('scWhen').value });
      toast((now ? t('sched.publishing') : t('sched.planned')) + ' ✅'); $('scFile').value = ''; $('scCap').value = ''; $('scWhen').value = ''; load();
    } catch (e) { toast('⚠️ ' + e.message); }
  }
  $('scAdd').onclick = () => add(false); $('scNow').onclick = () => add(true);
  $('scList').addEventListener('click', async e => {
    const b = e.target.closest('[data-sc-del]'); if (!b || !confirm(t('sched.cancelQ'))) return;
    try { await api('DELETE', '/api/admin/schedule/' + b.dataset.scDel); toast(t('sched.cancelled')); } catch (er) { toast('⚠️ ' + er.message); } load();
  });
  if (typeof QI !== 'undefined') QI.apply(root);
  load();
  return { reload: function () { if (typeof QI !== 'undefined') QI.apply(root); return load(); } };
}

/* ---------- Plain-art approval queue, calendar and publish stats (admin) ---------- */
function mountPublishing(parts, getHeaders) {
  const H = () => getHeaders();
  const urls = [];
  parts.inbox.innerHTML = `
    <p class="lead">Картинка без подписи. «Одобрить» публикует её тем же путём, что и POST /api/publish-art: сначала Telegram, затем тот же файл в Discord.</p>
    <div class="form"><input type="file" id="pubFile" accept="image/jpeg,image/png,image/webp" multiple></div>
    <div class="form"><input id="pubNote" placeholder="Заметка для себя (в канал не уходит)" maxlength="200"><button id="pubAdd">${px('plus')} Загрузить</button></div>
    <div id="pubPending"></div>
    <h3>Не вышло</h3><div id="pubFailed"></div>`;
  parts.calendar.innerHTML = `
    <p class="lead" id="pubCalInfo">Время — Екатеринбург, UTC+5. Очередь хранится в базе и дожидается своего часа после перезапуска.</p>
    <div id="pubCal"></div>`;
  parts.stats.innerHTML = `
    <div class="form"><button id="pubLive" class="ghost">${px('stats')} Обновить реакции</button></div>
    <div id="pubStat"></div><div id="pubErr"></div><h3>Опубликованные</h3><div id="pubRecent"></div>`;
  const $ = id => parts.inbox.querySelector('#' + id) || parts.calendar.querySelector('#' + id) || parts.stats.querySelector('#' + id);
  async function api(method, url, body, asForm) {
    const r = await fetch(url, { method, headers: asForm ? H() : { ...H(), 'content-type': 'application/json' }, body: asForm ? body : body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || r.status), { status: r.status, body: j });
    return j;
  }
  function revoke() { while (urls.length) URL.revokeObjectURL(urls.pop()); }
  async function fillImages(root) {
    await Promise.all([...root.querySelectorAll('img[data-art]')].map(async img => {
      const r = await fetch('/api/admin/inbox/' + img.dataset.art + '/image', { headers: H() });
      if (!r.ok) return;
      const u = URL.createObjectURL(await r.blob());
      urls.push(u); img.src = u;
    }));
  }
  function card(r, mode) {
    const img = r.hasImage ? `<img data-art="${r.id}" alt="">` : '';
    const err = r.error ? `<div class="pub-note">${px('warn')} ${esc(r.error)}</div>` : '';
    const uncertain = /перезапуск|проверь канал/.test(r.error || '');
    const force = r.error && /force=1/.test(r.error) ? `<button class="ghost small" data-pub="force" data-id="${r.id}">Опубликовать повторно</button>` : '';
    if (mode === 'cal') {
      return `<div class="cal-item"><div class="admin-row">${img ? `<img class="cal-thumb" data-art="${r.id}" alt="">` : ''}<span>#${r.id} · ${esc(r.when)}${r.note ? `<br><small class="muted">${esc(r.note)}</small>` : ''}${err}</span></div>
        <div class="form"><input type="datetime-local" data-move="${r.id}" aria-label="Новое время"><button class="small" data-pub="schedule" data-id="${r.id}">Перенести</button><button class="danger small" data-pub="cancel" data-id="${r.id}">Снять</button></div></div>`;
    }
    const when = `<div class="form"><input type="datetime-local" data-move="${r.id}" aria-label="Когда опубликовать"><button class="ghost small" data-pub="schedule" data-id="${r.id}">${px('calendar')} В календарь</button></div>`;
    return `<div class="art">${img}<div class="pub-note">#${r.id}${r.note ? ' · ' + esc(r.note) : ''}${r.status === 'publishing' ? ' · публикуется' : ''}</div>${err}
      <div class="acts"><button class="small" data-pub="approve" data-id="${r.id}" ${uncertain ? 'data-uncertain="1"' : ''}>${px('check')} Одобрить</button><button class="danger small" data-pub="reject" data-id="${r.id}">${px('cross')} Отклонить</button>${force}</div>${when}</div>`;
  }
  async function load(live) {
    revoke();
    try {
      const q = await api('GET', '/api/admin/inbox');
      $('pubPending').innerHTML = q.pending.length ? `<div class="art-grid">${q.pending.map(r => card(r, 'queue')).join('')}</div>` : '<p class="muted">Очередь пуста.</p>';
      $('pubFailed').innerHTML = q.failed.length ? `<div class="art-grid">${q.failed.map(r => card(r, 'queue')).join('')}</div>` : '<p class="muted">Ошибок нет.</p>';
      $('pubCalInfo').textContent = `Время — ${q.tz} (UTC+5). В календаре: ${q.scheduled.length}. Состояние в базе, перезапуск его не стирает.`;
      const byDay = new Map();
      for (const r of q.scheduled) {
        const day = (r.when || '').split(' ')[0] || 'без даты';
        if (!byDay.has(day)) byDay.set(day, []);
        byDay.get(day).push(r);
      }
      $('pubCal').innerHTML = q.scheduled.length ? [...byDay.entries()].map(([day, rows]) => `<h3>${esc(day)}</h3>${rows.map(r => card(r, 'cal')).join('')}`).join('') : '<p class="muted">Ничего не запланировано.</p>';
      await fillImages(parts.inbox); await fillImages(parts.calendar);
    } catch (e) { $('pubPending').textContent = e.message; }
    try {
      const s = await api('GET', '/api/admin/publish-stats?days=7' + (live ? '&live=1' : ''));
      const max = Math.max(1, ...s.days.map(d => d.telegram));
      $('pubStat').innerHTML = `
        <div class="stats">
          <div class="stat"><b>${s.channels.telegram}</b><small>Telegram</small></div>
          <div class="stat"><b>${s.channels.discord.sent}</b><small>Discord</small></div>
          <div class="stat"><b>${s.errorCount}</b><small>ошибок</small></div>
          <div class="stat"><b>${s.withX}</b><small>ссылок на X</small></div>
        </div>
        <div class="chart">${s.days.map((d, i) => `<div class="col" title="Discord ${d.discordSent}"><b>${d.telegram || ''}</b><i style="height:${Math.round(d.telegram / max * 78)}px;animation-delay:${i * 40}ms"></i><span>${esc(d.label)}</span></div>`).join('')}</div>
        <p class="pub-note">${s.notes.map(esc).join('<br>')}</p>
        <p class="pub-note">Discord: отправлено ${s.channels.discord.sent}, пропущено ${s.channels.discord.skipped}, с ошибкой ${s.channels.discord.failed}.</p>`;
      $('pubErr').innerHTML = s.errors.length ? '<h3>Ошибки публикации</h3>' + s.errors.slice(0, 12).map(e => `<div class="admin-row"><span>${esc(e.when)} · ${esc(e.stage)}${e.artId ? ' · #' + e.artId : ''}<br><small class="muted">${esc(e.error)}</small></span></div>`).join('') : '';
      $('pubRecent').innerHTML = s.recent.length ? s.recent.map(a => `<div class="admin-row"><span>#${a.id} · ${esc(a.when)} · ${esc(a.discord || '—')}${a.tgUrl ? `<br><a href="${esc(a.tgUrl)}" target="_blank" rel="noopener">Telegram</a>` : ''}
        <br><small class="muted">просмотры ${a.views == null ? '—' : a.views} · реакции TG ${a.reactions.telegram == null ? '—' : a.reactions.telegram} · Discord ${a.reactions.discord == null ? '—' : a.reactions.discord}</small>
        <div class="xrow"><input data-x="${a.id}" value="${esc(a.xUrl)}" placeholder="https://x.com/имя/status/123"><button class="small" data-pub="x" data-id="${a.id}">Сохранить</button></div></span></div>`).join('') : '<p class="muted">Публикаций пока нет.</p>';
    } catch (e) { $('pubStat').textContent = e.message; }
  }
  async function act(name, id, uncertain) {
    if (name === 'approve' || name === 'force') {
      const ask = uncertain ? 'Возможно, арт уже в канале. Опубликовать ещё раз?' : name === 'force' ? 'Опубликовать этот арт повторно?' : 'Опубликовать арт в Telegram и Discord?';
      if (!confirm(ask)) return;
      await api('POST', '/api/admin/inbox/' + id + '/approve' + (name === 'force' ? '?force=1' : ''));
      toast(name === 'force' ? 'Опубликовано повторно' : 'Опубликовано');
    } else if (name === 'reject') {
      if (!confirm('Отклонить арт?')) return;
      await api('POST', '/api/admin/inbox/' + id + '/reject');
      toast('Отклонено');
    } else if (name === 'cancel') {
      await api('POST', '/api/admin/inbox/' + id + '/cancel');
      toast('Снято с календаря');
    } else if (name === 'schedule') {
      const input = document.querySelector(`[data-move="${id}"]`);
      if (!input || !input.value) return toast('Выбери дату и время');
      await api('POST', '/api/admin/inbox/' + id + '/schedule', { when: input.value });
      toast('В календаре');
    } else if (name === 'x') {
      const input = document.querySelector(`[data-x="${id}"]`);
      await api('POST', '/api/publish-art/' + id + '/x-url', { url: input ? input.value : '' });
      toast('Ссылка сохранена');
    }
    await load(false);
  }
  $('pubAdd').onclick = async () => {
    const input = $('pubFile');
    const files = [...(input.files || [])];
    if (!files.length) return toast('Выбери картинку');
    const fd = new FormData();
    for (const f of files) fd.append('image', f);
    const note = $('pubNote').value.trim();
    if (note) fd.append('note', note);
    try {
      const j = await api('POST', '/api/admin/inbox', fd, true);
      toast('Загружено: ' + j.added.length);
      input.value = ''; $('pubNote').value = '';
      if (j.errors && j.errors.length) toast(j.errors[0].error);
    } catch (e) { toast(e.message); }
    load(false);
  };
  $('pubLive').onclick = () => load(true).then(() => toast('Реакции обновлены'), e => toast(e.message));
  for (const root of [parts.inbox, parts.calendar, parts.stats]) {
    root.addEventListener('click', e => {
      const b = e.target.closest('[data-pub]');
      if (!b || !root.contains(b)) return;
      act(b.dataset.pub, b.dataset.id, b.dataset.uncertain === '1').catch(err => toast(err.message));
    });
  }
  load(false);
  return { reload: () => load(false) };
}


/* ---------- Weekly stats ---------- */
function renderStats(el, s) {
  const max = Math.max(1, ...s.days.map(d => d.votes));
  el.innerHTML = `
    <div class="stats">
      <div class="stat"><b>${s.total}</b><small>${t('stats.votes')}</small></div>
      <div class="stat"><b>${s.unique}</b><small>${t('stats.people')}</small></div>
      <div class="stat"><b>${s.leader ? s.leader.pct + '%' : '—'}</b><small>${t('stats.leaderShare')}</small></div>
    </div>
    <div class="chart">${s.days.map((d, i) => `<div class="col"><b>${d.votes || ''}</b><i style="height:${Math.round(d.votes / max * 78)}px;animation-delay:${i * 60}ms"></i><span>${(typeof QI !== 'undefined' && QI.weekday) ? QI.weekday(d.label) : d.label}</span></div>`).join('')}</div>
    <div class="leader">${s.leader ? `${px('crown')} <span>${t('stats.leader')}<b>${esc(s.leader.title)}</b> · ${votesStr(s.leader.votes)}</span>` : px('crown') + ' <span class="muted">' + t('stats.noLeader') + '</span>'}</div>`;
}

/* ---------- Ideas (admin list) ---------- */
function safeHttp(url) {
  try {
    const u = new URL(String(url || ''));
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return '';
    return u.href;
  } catch { return ''; }
}
function renderOrders(el, orders, opts) {
  if (!el) return;
  if (!orders || !orders.length) { el.innerHTML = '<p class="muted">' + t(opts && opts.manage ? 'admin.noOrders' : 'order.empty') + '</p>'; return; }
  el.innerHTML = orders.map(o => {
    const id = Number(o.id);
    if (!Number.isInteger(id) || id <= 0) return '';
    const st = t('order.st.' + o.status);
    const kind = t('order.kind.' + o.kind);
    const open = o.status === 'new' || o.status === 'accepted';
    const href = safeHttp(o.refUrl);
    const ref = href ? '<br><a href="' + esc(href) + '" rel="noopener noreferrer" target="_blank">' + esc(href) + '</a>' : '';
    const who = opts && opts.manage ? '<br><small class="muted">' + esc(o.userName || '') + (o.userId ? ' · ' + esc(String(o.userId)) : '') + '</small>' : '';
    const accept = o.status === 'new' ? '<button class="small" type="button" data-order="' + id + '" data-act="accept">' + t('order.accept') + '</button>' : '';
    const actions = opts && opts.manage && open
      ? '<div class="order-acts">' + accept + '<button class="danger small" type="button" data-order="' + id + '" data-act="reject">' + t('order.reject') + '</button><button class="ghost small" type="button" data-order="' + id + '" data-act="done">' + t('order.done') + '</button></div>'
      : '';
    return '<div class="admin-row"><span><b>#' + id + '</b> ' + esc(kind === 'order.kind.' + o.kind ? o.kind : kind) + ' · ' + esc(st === 'order.st.' + o.status ? o.status : st) + '<br>' + esc(o.description) + ref + who + '</span>' + actions + '</div>';
  }).join('');
}
function renderIdeas(el, ideas) {
  if (!ideas.length) { el.innerHTML = '<p class="muted">' + t('admin.noIdeas') + '</p>'; return; }
  const st = { new: px('spark'), accepted: px('check'), rejected: px('trash'), closed: px('crown') };
  el.innerHTML = ideas.map(i => `<div class="admin-row"><span>${st[i.status] || ''} <b>#${i.id}</b> ${esc(i.text)}${i.votes != null ? ` <small class="muted">· ${i.votes}</small>` : ''}<br><small class="muted">${esc(i.user_name || 'anon')} · ${i.source === 'dc' ? 'Discord' : 'Telegram'}${i.status === 'closed' ? ' · голосование закрыто' : ''}${i.hidden ? ' · скрыта' : ''}</small></span>${i.status === 'new' ? `<button class="small" data-idea="${i.id}" data-act="accept">${t('admin.accept')}</button><button class="danger small" data-idea="${i.id}" data-act="reject">${t('admin.reject')}</button>` : ''}${i.status === 'accepted' ? `<button class="ghost small" data-idea="${i.id}" data-act="close">Закрыть голосование</button>` : ''}${i.hidden ? `<button class="ghost small" data-idea="${i.id}" data-act="restore">Вернуть</button>` : `<button class="ghost small" data-idea="${i.id}" data-act="hide">Скрыть</button>`}</div>`).join('');
}
