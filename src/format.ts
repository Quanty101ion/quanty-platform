import { pollResults, laptopStatus, listTasks } from './db.ts';

export function fmtTime(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' }) + ' (Екб)';
}

export function pollText() {
  const { options, total } = pollResults();
  if (!options.length) return 'Вариантов для голосования пока нет.';
  const lines = options.map(o => {
    const pct = total ? Math.round((o.votes / total) * 100) : 0;
    return `• ${o.title} — ${o.votes} (${pct}%)`;
  });
  return `🗳 Голосование за следующий арт Кванти\nВсего голосов: ${total}\n\n${lines.join('\n')}`;
}

export function statusText() {
  const s = laptopStatus();
  if (!s.lastHeartbeat) return '💻 Ноутбук: данных ещё не было (heartbeat не приходил).';
  const st: any = s.status || {};
  const lines = [`💻 Ноутбук: ${s.online ? '🟢 онлайн' : '🔴 офлайн'}`, `Последний heartbeat: ${fmtTime(s.lastHeartbeat)}`];
  if (st.hostname) lines.push(`Хост: ${st.hostname}`);
  if (st.cpu?.loadPercent != null) lines.push(`CPU: ${st.cpu.loadPercent}%`);
  if (st.ram?.totalGB) lines.push(`RAM: ${st.ram.usedGB} / ${st.ram.totalGB} ГБ`);
  if (Array.isArray(st.gpu)) for (const g of st.gpu) lines.push(`GPU: ${g.name}${g.loadPercent != null ? ` — ${g.loadPercent}%` : ''}`);
  if (Array.isArray(st.disks)) for (const d of st.disks) lines.push(`Диск ${d.name}: свободно ${d.freeGB} из ${d.totalGB} ГБ`);
  if (Array.isArray(st.jobs) && st.jobs.length) lines.push(`Задачи на ноутбуке: ${st.jobs.join(', ')}`);
  return lines.join('\n');
}

const ICON: Record<string, string> = { todo: '⬜', doing: '🔄', done: '✅' };
export function tasksText() {
  const t = listTasks() as any[];
  if (!t.length) return '📋 Задач пока нет.';
  return '📋 Задачи\n\n' + t.slice(0, 30).map(x => `${ICON[x.status] || '•'} ${x.title}`).join('\n');
}
