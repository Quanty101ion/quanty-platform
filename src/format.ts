import { pollResults, laptopStatus, listTasks } from './db.ts';

export const OPT_ICONS = ['❄️', '🏖️', '🌆', '✨', '🔥', '🌸', '🌙', '🎮'];
const STATUS_RU: Record<string, string> = { todo: 'в планах', doing: 'в работе', done: 'готово' };

export const h = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Plain text version of an HTML message (for Discord and logs). */
export const stripHtml = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export function fmtTime(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' }) + ' (Екб)';
}
function ago(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 10) return 'только что';
  if (s < 60) return `${s} с назад`;
  const m = Math.round(s / 60); if (m < 60) return `${m} мин назад`;
  const hh = Math.round(m / 60); if (hh < 48) return `${hh} ч назад`;
  return `${Math.round(hh / 24)} дн назад`;
}
export function bar(pct: number, cells = 10) {
  const p = Math.max(0, Math.min(100, pct));
  const filled = Math.round(p / 100 * cells);
  return '▰'.repeat(filled) + '▱'.repeat(cells - filled);
}
const level = (p: number) => (p >= 92 ? '🔴' : p >= 80 ? '🟡' : '🟢');
function plural(n: number, a: string, b: string, c: string) {
  const m = Math.abs(n) % 100, k = m % 10;
  if (m > 10 && m < 20) return c; if (k > 1 && k < 5) return b; if (k === 1) return a; return c;
}

export function pollHtml(lang: 'ru' | 'en' = 'ru') {
  const { options, total } = pollResults();
  const en = lang === 'en';
  if (!options.length) return en ? '🗳 <b>Vote</b>\n\nNo options yet.' : '🗳 <b>Голосование</b>\n\nВариантов пока нет.';
  const max = Math.max(...options.map(o => o.votes));
  const votesWord = (n: number) => en ? (n === 1 ? 'vote' : 'votes') : plural(n, 'голос', 'голоса', 'голосов');
  const lines = options.map((o, i) => {
    const pct = total ? Math.round((o.votes / total) * 100) : 0;
    const crown = max > 0 && o.votes === max ? ' 👑' : '';
    return `${OPT_ICONS[i % OPT_ICONS.length]} <b>${h(o.title)}</b>${crown}\n<code>${bar(pct)}</code> <b>${pct}%</b> · ${o.votes} ${votesWord(o.votes)}`;
  });
  const title = en ? '🗳 <b>Which Quanty art should be next?</b>' : '🗳 <b>Какой арт Кванти будет следующим?</b>';
  const totalLine = en ? `<i>Total votes: ${total}</i>` : `<i>Всего голосов: ${total}</i>`;
  return `${title}\n${totalLine}\n\n${lines.join('\n\n')}`;
}

export function statusHtml() {
  const s = laptopStatus();
  if (!s.lastHeartbeat) return '💻 <b>Ноутбук</b>\n\n💤 Данных ещё не было — heartbeat не приходил.';
  const st: any = s.status || {};
  const out = [`💻 <b>Ноутбук${st.hostname ? ` ${h(st.hostname)}` : ''}</b>`, `${s.online ? '🟢 <b>онлайн</b>' : '🔴 <b>офлайн</b>'} · heartbeat <tg-time unix="${Math.floor(Date.parse(s.lastHeartbeat) / 1000)}" format="r">${ago(s.lastHeartbeat)}</tg-time>`, ''];
  if (st.cpu?.loadPercent != null) out.push(`🧠 <b>CPU</b> ${level(st.cpu.loadPercent)}\n<code>${bar(st.cpu.loadPercent)}</code> ${st.cpu.loadPercent}%`);
  if (st.ram?.totalGB) { const p = Math.round(st.ram.usedGB / st.ram.totalGB * 100); out.push(`🧮 <b>RAM</b> ${level(p)}\n<code>${bar(p)}</code> ${p}% · ${st.ram.usedGB}/${st.ram.totalGB} ГБ`); }
  if (Array.isArray(st.gpu)) for (const g of st.gpu) {
    if (g.loadPercent != null) out.push(`🎮 <b>GPU</b> ${h(g.name)} ${level(g.loadPercent)}\n<code>${bar(g.loadPercent)}</code> ${g.loadPercent}%${g.memTotalMB ? ` · ${(g.memUsedMB / 1024).toFixed(1)}/${(g.memTotalMB / 1024).toFixed(1)} ГБ` : ''}`);
    else out.push(`🎮 <b>GPU</b> ${h(g.name)}`);
  }
  if (Array.isArray(st.disks) && st.disks.length) {
    out.push('', '💽 <b>Диски</b>');
    for (const d of st.disks) {
      const used = d.totalGB ? Math.round((d.totalGB - d.freeGB) / d.totalGB * 100) : 0;
      out.push(`${level(used)} <b>${h(d.name)}</b> <code>${bar(used)}</code> ${used}% · свободно ${d.freeGB} из ${d.totalGB} ГБ`);
    }
  }
  const foot: string[] = [];
  if (st.uptimeHours != null) foot.push(`⏱ аптайм ${st.uptimeHours} ч`);
  if (Array.isArray(st.jobs) && st.jobs.length) foot.push(`⚙️ ${st.jobs.map(h).join(', ')}`);
  if (foot.length) out.push('', foot.join(' · '));
  out.push('', `<i>${fmtTime(s.lastHeartbeat)}</i>`);
  return out.join('\n');
}

export function tasksHtml() {
  const t = listTasks() as any[];
  if (!t.length) return '📋 <b>Задачи</b>\n\n🌱 Задач пока нет.';
  const groups: [string, string][] = [['doing', '🔄 <b>В работе</b>'], ['todo', '⬜ <b>В планах</b>'], ['done', '✅ <b>Готово</b>']];
  const parts = groups.map(([k, title]) => {
    const list = t.filter(x => x.status === k).slice(0, 20);
    return list.length ? `${title} · ${list.length}\n${list.map(x => `• ${k === 'done' ? `<s>${h(x.title)}</s>` : h(x.title)}`).join('\n')}` : '';
  }).filter(Boolean);
  return `📋 <b>Задачи</b>\n\n${parts.join('\n\n')}`;
}

/* Plain-text variants (Discord and logs) */
export const pollText = () => stripHtml(pollHtml());
export const statusText = () => stripHtml(statusHtml());
export const tasksText = () => stripHtml(tasksHtml());
export { STATUS_RU };
