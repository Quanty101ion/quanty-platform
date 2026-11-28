/* Shared UI helpers for the dashboard and the Mini App */
const ICON = { todo: () => px('square'), doing: () => px('hourglass'), done: () => px('check') };
const STATUS_RU = { todo: 'в планах', doing: 'в работе', done: 'готово' };
const OPT_ICONS = ['snow', 'sun', 'city', 'spark', 'fire', 'flower', 'moon', 'gamepad']; // pixel icon names
const SVG_GRAD = '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="gq" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c3aed"/><stop offset=".6" stop-color="#a855f7"/><stop offset="1" stop-color="#f472b6"/></linearGradient></defs></svg>';
document.addEventListener('DOMContentLoaded', () => document.body.insertAdjacentHTML('afterbegin', SVG_GRAD));

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtTime(iso) { return iso ? new Date(iso).toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' }) + ' (Екб)' : '—'; }
function fmtAgo(iso) {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 10) return 'только что';
  if (s < 60) return s + ' с назад';
  const m = Math.round(s / 60); if (m < 60) return m + ' мин назад';
  const h = Math.round(m / 60); if (h < 48) return h + ' ч назад';
  return Math.round(h / 24) + ' дн назад';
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
  if (!poll.options.length) { el.innerHTML = `<div class="empty"><span class="em">${px('vote')}</span>Вариантов пока нет.</div>`; return; }
  const max = Math.max(...poll.options.map(o => o.votes));
  const key = poll.options.map(o => o.id).join(',') + (onVote ? ':i' : ':s');
  const bars = () => el.querySelectorAll('.opt');
  if (el.dataset.key !== key) {
    el.dataset.key = key;
    el.innerHTML = poll.options.map((o, i) => {
      const tag = onVote ? 'button' : 'div';
      return `<${tag} class="opt" data-id="${o.id}" style="animation:rise .45s ease ${i * 60}ms both">
        <div class="row"><div class="ico">${px(OPT_ICONS[i % OPT_ICONS.length])}</div>
          <div class="txt"><div class="ttl"><span class="tn"></span><span class="crown hidden">${px('crown')}</span><span class="tag hidden">твой голос</span></div><div class="dsc"></div></div>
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
    n.querySelector('.vc').textContent = o.votes + ' ' + plural(o.votes, 'голос', 'голоса', 'голосов');
    n.querySelector('.pct2').textContent = '';
    n.classList.toggle('mine', poll.myVote === o.id);
    n.querySelector('.tag').classList.toggle('hidden', poll.myVote !== o.id);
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
  if (!s || !s.lastHeartbeat) { el.innerHTML = `<div class="empty"><span class="em">${px('zzz')}</span>Heartbeat от ноутбука ещё не приходил.</div>`; return; }
  const st = s.status || {}, g = [];
  if (st.cpu?.loadPercent != null) g.push(gaugeSvg(st.cpu.loadPercent, 'CPU', st.cpu.name ? st.cpu.name.replace(/\(R\)|\(TM\)|CPU|Processor/g, '').replace(/\s+/g, ' ').trim() : 'загрузка'));
  if (st.ram?.totalGB) g.push(gaugeSvg(st.ram.usedGB / st.ram.totalGB * 100, 'RAM', `${st.ram.usedGB} / ${st.ram.totalGB} ГБ`));
  for (const x of st.gpu || []) {
    if (x.loadPercent != null) g.push(gaugeSvg(x.loadPercent, 'GPU', x.memTotalMB ? `${x.name} · ${(x.memUsedMB / 1024).toFixed(1)}/${(x.memTotalMB / 1024).toFixed(1)} ГБ` : x.name));
  }
  const gpuNoLoad = (st.gpu || []).filter(x => x.loadPercent == null);
  const disks = (st.disks || []).map(d => {
    const used = d.totalGB ? (d.totalGB - d.freeGB) / d.totalGB * 100 : 0, cls = used >= 92 ? 'bad' : used >= 80 ? 'warn' : '';
    return `<div class="disk ${cls}"><div class="row"><b>${px('disk')} ${esc(d.name)}</b><span class="muted">свободно ${d.freeGB} из ${d.totalGB} ГБ · занято ${Math.round(used)}%</span></div><div class="bar"><i style="width:${used.toFixed(1)}%"></i></div></div>`;
  }).join('');
  const chips = [];
  if (st.hostname) chips.push(`<span class="pill">${px('monitor')} ${esc(st.hostname)}</span>`);
  if (st.uptimeHours != null) chips.push(`<span class="pill">${px('clock')} аптайм ${st.uptimeHours} ч</span>`);
  for (const x of gpuNoLoad) chips.push(`<span class="pill">${px('chip')} ${esc(x.name)}</span>`);
  for (const j of st.jobs || []) chips.push(`<span class="pill">${px('gear')} ${esc(j)}</span>`);
  el.innerHTML = `<div class="${s.online ? '' : 'stale'}">
    <div class="hero-status"><span class="dot ${s.online ? '' : 'off'}"></span><div><div class="big">${s.online ? 'Онлайн' : 'Офлайн'}</div><div class="muted">Heartbeat ${fmtAgo(s.lastHeartbeat)} · ${fmtTime(s.lastHeartbeat)}</div></div></div>
    ${g.length ? `<div class="gauges">${g.join('')}</div>` : ''}
    ${disks ? `<h3>Диски</h3>${disks}` : ''}
    ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}</div>`;
  el.querySelectorAll('.gauge .val').forEach(c => { const to = c.getAttribute('stroke-dashoffset'); c.setAttribute('stroke-dashoffset', c.getAttribute('stroke-dasharray')); requestAnimationFrame(() => requestAnimationFrame(() => c.setAttribute('stroke-dashoffset', to))); });
}

/* ---------- tasks ---------- */
function renderTasks(el, tasks, opts = {}) {
  const { manage = false } = opts;
  if (!tasks.length) { el.innerHTML = `<div class="empty"><span class="em">${px('tasks')}</span>Задач пока нет.</div>`; return; }
  const groups = [['doing', px('hourglass') + ' В работе'], ['todo', px('square') + ' В планах'], ['done', px('check') + ' Готово']];
  el.innerHTML = groups.map(([k, title]) => {
    const list = tasks.filter(t => t.status === k); if (!list.length) return '';
    return `<div class="tgroup"><h3>${title} · ${list.length}</h3>${list.map(x => `<div class="task ${x.status}"><span class="ti">${ICON[x.status]()}</span><span class="tt">${esc(x.title)}</span>${manage
      ? `<select data-act="status" data-id="${x.id}">${['todo', 'doing', 'done'].map(s => `<option value="${s}" ${s === x.status ? 'selected' : ''}>${STATUS_RU[s]}</option>`).join('')}</select><button class="danger small" data-act="del" data-id="${x.id}">${px('cross')}</button>`
      : `<span class="schip ${x.status}">${STATUS_RU[x.status]}</span>`}</div>`).join('')}</div>`;
  }).join('');
}

/* ---------- Channel publishing queue (admin) ---------- */
function mountSchedule(root, getHeaders) {
  root.innerHTML = `
    <p class="lead" id="scInfo">Загрузка…</p>
    <div class="form"><input type="file" id="scFile" accept="image/jpeg,image/png"></div>
    <div class="form"><input id="scCap" placeholder="Подпись (до 1024 символов)" maxlength="1024"></div>
    <div class="form"><input type="datetime-local" id="scWhen"><button id="scAdd">${px('calendar')} Запланировать</button><button id="scNow" class="ghost">${px('send')} Сейчас</button></div>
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
      $('scTz').textContent = 'Время — ' + q.tz + ' (UTC+5)';
      $('scInfo').textContent = (q.channelReady ? '' : 'Канал не привязан — посты будут ждать. ') + (q.pending.length ? `В очереди: ${q.pending.length}` : 'Очередь пуста') + (q.waiting ? ` · ждут времени в боте: ${q.waiting}` : '');
      $('scList').innerHTML = q.pending.map(r => `<div class="admin-row"><span>#${r.id} · ${esc(r.when)}${r.status === 'sending' ? ' (публикуется)' : ''}<br><small class="muted">${esc((r.caption || '(без подписи)').slice(0, 60))}</small></span>${r.status === 'pending' ? `<button class="danger small" data-sc-del="${r.id}">отмена</button>` : ''}</div>`).join('')
        + (q.recent.length ? '<small class="muted">Недавние: ' + q.recent.map(r => px(r.status === 'sent' ? 'check' : 'cross') + '#' + r.id).join(' ') + '</small>' : '');
    } catch (e) { $('scInfo').textContent = e.message; }
  }
  async function add(now) {
    const f = $('scFile').files[0]; if (!f) return toast('Выбери картинку');
    if (!now && !$('scWhen').value) return toast('Выбери время');
    if (now && !confirm('Опубликовать в канале прямо сейчас?')) return;
    try {
      const image = await toJpeg(f);
      await api('POST', '/api/admin/schedule', { image, caption: $('scCap').value, when: now ? 'now' : $('scWhen').value });
      toast(now ? 'Публикую ✅' : 'Запланировано ✅'); $('scFile').value = ''; $('scCap').value = ''; $('scWhen').value = ''; load();
    } catch (e) { toast('⚠️ ' + e.message); }
  }
  $('scAdd').onclick = () => add(false); $('scNow').onclick = () => add(true);
  $('scList').addEventListener('click', async e => {
    const b = e.target.closest('[data-sc-del]'); if (!b || !confirm('Отменить публикацию?')) return;
    try { await api('DELETE', '/api/admin/schedule/' + b.dataset.scDel); toast('Отменено'); } catch (er) { toast('⚠️ ' + er.message); } load();
  });
  load();
  return { reload: load };
}


/* ---------- Weekly stats ---------- */
function renderStats(el, s) {
  const max = Math.max(1, ...s.days.map(d => d.votes));
  el.innerHTML = `
    <div class="stats">
      <div class="stat"><b>${s.total}</b><small>голосов</small></div>
      <div class="stat"><b>${s.unique}</b><small>участников</small></div>
      <div class="stat"><b>${s.leader ? s.leader.pct + '%' : '—'}</b><small>у лидера</small></div>
    </div>
    <div class="chart">${s.days.map((d, i) => `<div class="col"><b>${d.votes || ''}</b><i style="height:${Math.round(d.votes / max * 78)}px;animation-delay:${i * 60}ms"></i><span>${d.label}</span></div>`).join('')}</div>
    <div class="leader">${s.leader ? `${px('crown')} <span>Лидер: <b>${esc(s.leader.title)}</b> · ${s.leader.votes} ${plural(s.leader.votes, 'голос', 'голоса', 'голосов')}</span>` : px('crown') + ' <span class="muted">Лидера пока нет</span>'}</div>`;
}

/* ---------- Ideas (admin list) ---------- */
function renderIdeas(el, ideas) {
  if (!ideas.length) { el.innerHTML = '<p class="muted">Идей пока нет.</p>'; return; }
  const st = { new: px('spark'), accepted: px('check'), rejected: px('trash'), closed: px('crown') };
  el.innerHTML = ideas.map(i => `<div class="admin-row"><span>${st[i.status] || ''} <b>#${i.id}</b> ${esc(i.text)}${i.votes != null ? ` <small class="muted">· ${i.votes}</small>` : ''}<br><small class="muted">${esc(i.user_name || 'аноним')} · ${i.source === 'dc' ? 'Discord' : 'Telegram'}${i.status === 'closed' ? ' · голосование закрыто' : ''}</small></span>${i.status === 'new' ? `<button class="small" data-idea="${i.id}" data-act="accept">В голосование</button><button class="danger small" data-idea="${i.id}" data-act="reject">Отклонить</button>` : ''}${i.status === 'accepted' ? `<button class="ghost small" data-idea="${i.id}" data-act="close">Закрыть голосование</button>` : ''}</div>`).join('');
}
