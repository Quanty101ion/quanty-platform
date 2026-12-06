/**
 * Small pure helpers for bot commands: /help text built from the command tables, "did you mean" for typos,
 * the /ping answer. Nothing here talks to Telegram or storage.
 */
import { h } from './format.ts';

export type CommandInfo = { command: string; description: string };

/** Levenshtein distance, early exit above `max`. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Closest known command for a typo (`/vot` → `/vote`), or null. Compares without the slash. */
export function suggestCommand(typed: string, known: readonly string[]): string | null {
  const t = typed.replace(/^\//, '').toLowerCase();
  if (t.length < 2 || t.length > 32) return null;
  const limit = t.length <= 4 ? 1 : 2;
  let best: string | null = null, bestD = limit + 1;
  for (const k of known) {
    const d = editDistance(t, k.toLowerCase(), limit);
    if (d < bestD) { bestD = d; best = k; }
  }
  return best ? `/${best}` : null;
}

/** Text of the "unknown command" answer: the old base sentence plus a hint when a typo is close. */
export function didYouMean(typed: string, known: readonly string[]): string {
  const s = suggestCommand(typed, known);
  return s ? `\n💡 Может, ${s}? / Did you mean ${s}?` : '';
}

const PUBLIC_ORDER = ['start', 'vote', 'idea', 'site', 'newyear', 'fortune', 'profile', 'top', 'subscribe', 'help'];
/** /help for everyone, Telegram HTML. Descriptions come from the registered command menu so they never go stale. */
export function helpHtml(commands: readonly CommandInfo[], owner: boolean, ownerCommands: readonly CommandInfo[] = []): string {
  const byName = new Map(commands.map(c => [c.command, c.description]));
  const head = PUBLIC_ORDER.filter(n => byName.has(n));
  const rest = commands.map(c => c.command).filter(n => !head.includes(n));
  const line = (n: string, d: string) => `/${n} — ${h(d)}`;
  const main = [...head, ...rest].map(n => line(n, byName.get(n) || '')).join('\n');
  const parts = [`🦊 <b>Что я умею / What I can do</b>\n${main}`];
  if (owner && ownerCommands.length) {
    const pub = new Set(commands.map(c => c.command));
    const own = ownerCommands.filter(c => !pub.has(c.command)).map(c => line(c.command, c.description)).join('\n');
    if (own) parts.push(`<blockquote expandable>🔧 <b>Для владельца</b>\n${own}</blockquote>`);
  }
  parts.push('📱 Всё это и многое другое есть в Mini App: /start');
  return parts.join('\n\n');
}

export type PingInfo = { uptimeSec: number; commit: string; db: boolean; telegram: string; discord: string; backupAgeH: number | null };
export function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400), hh = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  return d ? `${d} д ${hh} ч` : hh ? `${hh} ч ${m} мин` : `${m} мин`;
}
/** /ping: a short pong for everyone, a server card for the owner. */
export function pingHtml(owner: boolean, info: PingInfo): string {
  if (!owner) return '🏓 pong! Я на связи 🦊';
  const lines = [
    '🏓 <b>pong</b>',
    `⏱ аптайм: ${formatUptime(info.uptimeSec)}`,
    info.commit ? `🔖 коммит: <code>${h(info.commit)}</code>` : '',
    `🗄 база: ${info.db ? 'ок ✅' : 'проблема ⚠️'}`,
    `✈️ Telegram: ${h(info.telegram)}`,
    `🎮 Discord: ${h(info.discord)}`,
    info.backupAgeH == null ? '💾 бэкап: ещё не было' : `💾 последний бэкап: ${info.backupAgeH} ч назад${info.backupAgeH > 30 ? ' ⚠️' : ''}`,
  ];
  return lines.filter(Boolean).join('\n');
}
