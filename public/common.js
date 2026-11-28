const ICON = { todo: '⬜', doing: '🔄', done: '✅' };
const STATUS_RU = { todo: 'в планах', doing: 'в работе', done: 'готово' };
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtTime(iso) { return iso ? new Date(iso).toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' }) + ' (Екб)' : '—'; }
function renderStatus(el, s) {
  if (!s.lastHeartbeat) { el.innerHTML = '<span class="pill off">нет данных</span><p class="muted">Heartbeat от ноутбука ещё не приходил.</p>'; return; }
  const st = s.status || {}; const rows = [];
  rows.push(['Последний heartbeat', fmtTime(s.lastHeartbeat)]);
  if (st.hostname) rows.push(['Хост', st.hostname]);
  if (st.cpu) rows.push(['CPU', `${st.cpu.name ? st.cpu.name + ' — ' : ''}${st.cpu.loadPercent ?? '?'}%`]);
  if (st.ram) rows.push(['RAM', `${st.ram.usedGB} / ${st.ram.totalGB} ГБ`]);
  for (const g of st.gpu || []) rows.push(['GPU', `${g.name}${g.loadPercent != null ? ' — ' + g.loadPercent + '%' : ''}${g.memUsedMB != null ? ` (${g.memUsedMB}/${g.memTotalMB} МБ)` : ''}`]);
  for (const d of st.disks || []) rows.push([`Диск ${d.name}`, `свободно ${d.freeGB} из ${d.totalGB} ГБ`]);
  if (st.jobs?.length) rows.push(['Задачи ноутбука', st.jobs.join(', ')]);
  if (st.uptimeHours != null) rows.push(['Аптайм', st.uptimeHours + ' ч']);
  el.innerHTML = `<span class="pill ${s.online ? 'on' : 'off'}">${s.online ? '🟢 онлайн' : '🔴 офлайн'}</span>
    <div class="kv">${rows.map(([k, v]) => `<b>${esc(k)}</b><span>${esc(v)}</span>`).join('')}</div>`;
}
function renderBars(el, poll) {
  if (!poll.options.length) { el.innerHTML = '<p class="muted">Вариантов пока нет.</p>'; return; }
  el.innerHTML = `<p class="muted">Всего голосов: ${poll.total}</p>` + poll.options.map(o => {
    const pct = poll.total ? Math.round(o.votes / poll.total * 100) : 0;
    return `<div class="opt"><div class="row"><span>${esc(o.title)}${poll.myVote === o.id ? ' ✔' : ''}</span><span>${o.votes} · ${pct}%</span></div>
      ${o.description ? `<div class="muted">${esc(o.description)}</div>` : ''}<div class="bar"><i style="width:${pct}%"></i></div></div>`;
  }).join('');
}
