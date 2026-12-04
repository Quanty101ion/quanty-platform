/**
 * Strict mat / 18+ filter for the general chat (CHAT_BADWORDS=1, default off).
 * Matching is by whole tokens (Unicode letters/digits), not substrings: ё→е, lower case, separators stripped,
 * repeats collapsed, Latin lookalikes and translit folded to Cyrillic. Prefix stems (еба, хуй, пизд, бля, …)
 * must start the token (after a real prefix like «за»/«на»); a short exact token list covers «ёб»/«еб».
 * A whitelist (себе, тебе, хлеб, небо, ребёнок, корабль, …) blocks false hits such as peel("с")+"ебе".
 * Built-in roots are never printed in server logs. Owner extras live in table badword_extra; /badword add|remove|list in DM.
 * Hit: delete the message, banChatMember for ban_days (default 14, /mod set ban_days) (until_date, Telegram auto-unbans), short bilingual notice
 * (auto-deleted after BADWORD_NOTICE_SECONDS, default 60), an admins-chat line; both show the reason and the exact word.
 * Owner, admins, bots and channel posts are skipped.
 */
import { db } from './db.ts';
import { tg, TOKEN } from './tgapi.ts';
import { h } from './format.ts';
import { isTelegramOwner } from './auth.ts';
import { adminChatId, generalChatId } from './community-chats.ts';
import { onShutdown } from './shutdown.ts';
import { logMod, modSetting } from './modlog.ts';

db.exec(`CREATE TABLE IF NOT EXISTS badword_extra (
  id INTEGER PRIMARY KEY AUTOINCREMENT, word TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
)`);

type Api = (method: string, body?: Record<string, unknown>) => Promise<any>;
let api: Api = tg;
export const _setBadwordsApi = (f: Api | null) => { api = f || tg; };
const flag = (name: string) => /^(1|true|yes|on)$/i.test(String(process.env[name] ?? '').trim());
export const badwordsOn = () => flag('CHAT_BADWORDS');
export const BADWORD_BAN_S = 14 * 86_400; // default; /mod set ban_days overrides
export const banDays = () => modSetting('ban_days');
export const noticeSeconds = () => modSetting('notice_seconds');

// --- built-in roots: do not log this array ---
// Prefix roots (match at the start of a token, after optional prefixes). Length >= 3, except a few carefully chosen ones.
const PREFIX: string[] = [
  'хуй', 'хуя', 'хуе', 'хую', 'хуи',
  'пизд', 'пезд', 'писд',
  'еба', 'ебе', 'ебу', 'ебл', 'еби', 'ебс', 'ебн',
  'бляд', 'блят', 'бляц', 'бля',
  'мудак', 'мудил', 'мудоз',
  'сука', 'сучи', 'сучк', 'сукин',
  'залуп', 'дроч', 'шлюх', 'шлюш', 'гандон', 'елд',
  'пидор', 'пидр',
  'порн', 'porn', 'porno',
  'минет', 'кунил', 'траха', 'трахн', 'анальн',
  'вагин', 'vagin', 'пенис', 'penis', 'дилдо', 'dildo',
  'сперм', 'sperm', 'оргазм', 'orgasm',
  'fuck', 'fucke', 'fuckin', 'fck', 'fuk',
  'shit', 'shitt', 'cunt', 'bitch', 'slut', 'whore',
  'blowjob', 'handjob', 'asshole', 'cocksuck',
];
// Whole token only, plus short grammatical endings (not arbitrary prefixes — avoids мандарин, трахея, анализ, cocktail…).
const FLEX: string[] = [
  'манда', 'анал', 'хер', 'похер', 'охер', 'куни', 'трах',
  'секс', 'sex', 'dick', 'cock', 'pussy', 'xxx',
];
const ENG_END = ['', 's', 'es', 'ed', 'er', 'ers', 'ing', 'y'];
const RU_END = ['', 'а', 'у', 'е', 'и', 'ы', 'о', 'й', 'я', 'ю', 'ой', 'ом', 'ов', 'ем', 'ах', 'ам', 'ями', 'ям', 'ей'];
// Exact whole tokens only (after normalisation). "ёб"/"еб" must not match inside себе, хлеб, ребёнок.
const EXACT: string[] = ['еб'];
export const SEED_COUNT = PREFIX.length + FLEX.length + EXACT.length;

const PRE = ['пере', 'пред', 'недо', 'бес', 'без', 'вос', 'воз', 'рас', 'раз', 'под', 'про', 'при', 'над', 'ото', 'обо', 'вы', 'во', 'за', 'до', 'от', 'об', 'из', 'ис', 'на', 'по', 'со', 'не', 'ни', 'у', 'с', 'о', 'в'];

// Innocent whole words that would otherwise false-hit (e.g. peel("с")+"ебе" → prefix "ебе").
const SAFE_RAW = [
  'себе', 'себя', 'собой', 'собою',
  'тебе', 'тебя', 'тобой', 'тобою',
  'хлеб', 'хлеба', 'хлебу', 'хлебом', 'хлебе', 'хлебов', 'хлебам', 'хлебами', 'хлебах',
  'небо', 'неба', 'небу', 'небом', 'небе', 'небеса', 'небес', 'небесам', 'небесами', 'небесах',
  'оскорблять', 'оскорбляет', 'оскорблял', 'оскорбляла', 'оскорбление', 'оскорбления',
  'употреблять', 'употребляет', 'употреблял', 'употребление',
  'корабль', 'корабля', 'кораблю', 'кораблем', 'корабле', 'корабли', 'кораблей', 'кораблям', 'кораблями', 'кораблях',
  'рубль', 'рубля', 'рублю', 'рублем', 'рубле', 'рубли', 'рублей', 'рублям', 'рублями', 'рублях',
  'сабля', 'сабли', 'саблю', 'саблей', 'сабель', 'саблям', 'саблями', 'саблях',
  'мебель', 'мебели', 'мебелью',
  'гребля', 'гребли', 'гребле', 'греблю', 'греблей',
  'колебание', 'колебания', 'колебанию', 'колебанием', 'колебании', 'колебаний', 'колебаниям', 'колебаниями', 'колебаниях',
  'ребенок', 'ребенка', 'ребенку', 'ребенком', 'ребенке', 'дети',
];
const SAFE = new Set(SAFE_RAW.map(w => w.replace(/ё/g, 'е')));

const LOOK: Record<string, string> = {
  a: 'а', e: 'е', o: 'о', p: 'р', c: 'с', x: 'х', y: 'у', k: 'к', h: 'н', b: 'в', m: 'м', t: 'т',
};
// translit sequences first (longer first)
const TR: [RegExp, string][] = [
  [/shch/g, 'щ'], [/sch/g, 'щ'], [/yo/g, 'е'], [/yu/g, 'ю'], [/ya/g, 'я'], [/ye/g, 'е'],
  [/ju/g, 'ю'], [/ja/g, 'я'], [/je/g, 'е'], [/zh/g, 'ж'], [/kh/g, 'х'], [/ts/g, 'ц'],
  [/ch/g, 'ч'], [/sh/g, 'ш'], [/iy/g, 'ий'],
];
const TR1: Record<string, string> = {
  a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'й',
  k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т',
  u: 'у', v: 'в', w: 'в', x: 'кс', y: 'й', z: 'з',
};

const stripSep = (s: string) => s.replace(/[*.\-_\u00b7\u2022\u200b-\u200f\u2060\ufeff\u00ad'`]+/g, '');
const collapse = (s: string) => s.replace(/(.)\1+/g, '$1');
const basic = (s: string) => stripSep(s.toLowerCase().replace(/ё/g, 'е')).replace(/[ъь]/g, '');

function visuallyCyr(s: string): string {
  let o = '';
  for (const ch of s) o += LOOK[ch] || ch;
  return o;
}
function translit(s: string): string {
  let t = s;
  for (const [re, to] of TR) t = t.replace(re, to);
  let o = '';
  for (const ch of t) o += TR1[ch] || ch;
  return o;
}
/** When a letter is replaced by * . - _, also try common vowels in that gap ("х*й" → "хуй"). */
function fillSeps(raw: string): string[] {
  if (!/[*.\-_]/.test(raw)) return [];
  const parts = raw.toLowerCase().replace(/ё/g, 'е').split(/[*.\-_\u00b7\u2022]+/).filter(Boolean);
  if (parts.length === 2) return ['', 'у', 'а', 'е', 'и', 'о', 'y', 'u', 'i', 'a', 'e'].map(v => parts[0] + v + parts[1]);
  return [parts.join('')];
}
export function normalizeForms(raw: string): string[] {
  const b = basic(raw);
  const forms = new Set<string>();
  const cands = [b, visuallyCyr(b), translit(b)];
  for (const filled of fillSeps(raw)) {
    const f = basic(filled);
    cands.push(f, visuallyCyr(f), translit(f));
  }
  for (const v of cands) {
    const x = v.replace(/[^0-9a-zа-я]+/g, '');
    if (x) { forms.add(x); forms.add(collapse(x)); }
  }
  return [...forms];
}
function peel(w: string): string[] {
  const out = new Set<string>([w]);
  let s = w;
  for (let n = 0; n < 2; n++) {
    const p = PRE.find(pr => s.startsWith(pr) && s.length - pr.length >= 2);
    if (!p) break;
    s = s.slice(p.length);
    out.add(s);
  }
  return [...out];
}
function flexHit(w: string, root: string): boolean {
  const ends = /[a-z]/.test(root) ? ENG_END : RU_END;
  return ends.some(e => w === root + e);
}
function isSafeForm(w: string): boolean {
  const x = w.replace(/ё/g, 'е');
  return SAFE.has(x) || SAFE.has(collapse(x));
}
/** True when the typed token (before prefix-peeling) is a known innocent word. */
export function isSafeToken(raw: string): boolean {
  if (!raw) return false;
  if (isSafeForm(basic(raw))) return true;
  return normalizeForms(raw).some(isSafeForm);
}
function tokenHits(w: string, extra: string[]): boolean {
  if (w.length < 2) return false;
  if (EXACT.includes(w)) return true;
  const forms = peel(w);
  for (const f of forms) {
    if (PREFIX.some(r => f.startsWith(r))) return true;
    if (extra.some(r => r.length >= 3 && f.startsWith(r))) return true;
    if (FLEX.some(r => flexHit(f, r))) return true;
  }
  return false;
}

const extraWords = (): string[] => (db.prepare('SELECT word FROM badword_extra').all() as any[]).map(r => String(r.word));
const extraRoots = (): string[] => extraWords().filter(w => !/\s/.test(w.trim())).map(w => normalizeForms(w)[0]).filter(Boolean);
const phraseNorm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Owner phrases (custom entries with a space): matched as whole words in order, punctuation and spacing ignored. */
const extraPhrases = (): string[] => extraWords().filter(w => /\s/.test(w.trim())).map(phraseNorm).filter(p => p.length >= 3);
export function findPhrase(text: string, phrases: string[] = extraPhrases()): string | null {
  if (!phrases.length) return null;
  const t = ` ${phraseNorm(String(text || ''))} `;
  for (const p of phrases) if (t.includes(` ${p} `)) return p;
  return null;
}

const TOKEN_SPLIT = /[^\p{L}\p{N}*.\-_]+/u;
/** Exact word (as the user typed it, trimmed, max 40 chars) that triggered the filter, or null. */
export function findBadWord(text: string, extra: string[] = extraRoots(), phrases: string[] = extraPhrases()): string | null {
  const raw = String(text || '');
  if (!raw) return null;
  const ph = findPhrase(raw, phrases);
  if (ph) return ph;
  // keep * . - _ inside a token so "х*й" / "f.u.c.k" stay one piece
  for (const orig of raw.split(TOKEN_SPLIT).filter(Boolean)) {
    if (isSafeToken(orig)) continue;
    for (const f of normalizeForms(orig.toLowerCase())) {
      if (isSafeForm(f)) continue;
      if (tokenHits(f, extra)) {
        const shown = orig.replace(/^[.\-_]+|[.\-_]+$/g, '') || orig;
        return [...shown].slice(0, 40).join('');
      }
    }
  }
  return null;
}
/** True when the text contains a seeded or extra root. */
export function isBadText(text: string, extra: string[] = extraRoots()): boolean {
  return findBadWord(text, extra) !== null;
}

export function extraList(): { id: number; word: string }[] {
  return (db.prepare('SELECT id, word FROM badword_extra ORDER BY id').all() as any[]).map(r => ({ id: Number(r.id), word: String(r.word) }));
}
export function badwordCommand(args: string): string {
  const a = args.trim();
  const add = /^add\s+([\s\S]+)$/i.exec(a);
  if (add) {
    const w = basic(add[1].trim());
    const w2 = w.replace(/\s+/g, ' ');
    if (w2.length < 3 || w2.length > 40) return 'Корень или фраза: 3–40 символов / Root or phrase: 3–40 characters';
    if (extraList().length >= 100) return 'Максимум 100 своих корней / Max 100 custom roots';
    const r = db.prepare('INSERT OR IGNORE INTO badword_extra (word, created_at) VALUES (?, ?)').run(w2, Date.now());
    return Number(r.changes) ? `✅ Добавлено в строгий список / Added to the strict list: <code>${h(w2)}</code>` : 'Уже есть / Already in the list';
  }
  const rm = /^(?:remove|del)\s+([\s\S]+)$/i.exec(a);
  if (rm) {
    const q = rm[1].trim();
    const r = /^#?\d+$/.test(q)
      ? db.prepare('DELETE FROM badword_extra WHERE id = ?').run(Number(q.replace('#', '')))
      : db.prepare('DELETE FROM badword_extra WHERE word = ?').run(basic(q));
    return Number(r.changes)
      ? '🗑 Удалено из своего списка (встроенные корни так не убрать) / Removed from your list (built-in roots cannot be removed this way)'
      : 'Нет в своём списке / Not in your list';
  }
  const l = extraList();
  const head = `🚫 <b>Строгий список (мат, 18+)</b> · бан 14 дней\n🇬🇧 <b>Strict list (profanity, 18+)</b> · 14-day ban\nВстроено корней / built-in roots: <b>${SEED_COUNT}</b> (сам список не показываю).\n`;
  const body = l.length ? 'Свои / custom:\n' + l.map(x => `#${x.id} <code>${h(x.word)}</code>`).join('\n') : 'Своих добавлений нет / No custom additions';
  return head + body + '\n\n<code>/badword add корень</code> · <code>/badword remove N|корень</code>';
}

const nameOf = (u: any) => [u?.first_name, u?.last_name].filter(Boolean).join(' ') || u?.username || '';
const adminCache = new Map<string, { t: number; admin: boolean }>();
async function isChatAdmin(chat: number, uid: number, now: number): Promise<boolean> {
  const k = `${chat}:${uid}`, c = adminCache.get(k);
  if (c && now - c.t < 600_000) return c.admin;
  const r = await api('getChatMember', { chat_id: chat, user_id: uid });
  const admin = !!r?.ok && ['administrator', 'creator'].includes(String(r.result?.status));
  if (r?.ok) { adminCache.set(k, { t: now, admin }); if (adminCache.size > 500) adminCache.clear(); }
  return admin;
}
const timers = new Set<ReturnType<typeof setTimeout>>();
export const _resetBadwords = () => { adminCache.clear(); for (const t of timers) clearTimeout(t); timers.clear(); };
onShutdown(() => { for (const t of timers) clearTimeout(t); timers.clear(); }, 'badwords');

const q = (w: string) => `«${h(w)}»`;
const daysRu = (d: number) => `${d} ${d % 10 === 1 && d % 100 !== 11 ? 'день' : [2, 3, 4].includes(d % 10) && ![12, 13, 14].includes(d % 100) ? 'дня' : 'дней'}`;
const daysEn = (d: number) => `${d} day${d === 1 ? '' : 's'}`;
function noticeHtml(name: string, word: string, d: number): string {
  return `🚫 ${name}: бан на ${daysRu(d)}.\nПричина: мат или 18+ · Слово: ${q(word)}\n\n🇬🇧 ${name}: banned for ${daysEn(d)}.\nReason: profanity or 18+ language · Word: ${q(word)}`;
}
function adminHtml(name: string, uid: number, word: string, d: number): string {
  return `🚫 Бан на ${daysRu(d)} в общем чате: ${name} (<code>${uid}</code>).\nПричина: мат или 18+ · Слово: ${q(word)}\n🇬🇧 ${d}-day ban in the general chat: ${name} (<code>${uid}</code>).\nReason: profanity or 18+ language · Word: ${q(word)}`;
}
/** Inline button under admin-chat alerts: lifts the ban (or mute) in the general chat. */
export const unbanKeyboard = (uid: number, kind: 'ban' | 'mute' = 'ban') => ({ inline_keyboard: [[{ text: kind === 'ban' ? '🕊 Разбанить / Unban' : '🔊 Снять мут / Unmute', callback_data: `mu:${kind === 'ban' ? 'b' : 'm'}:${uid}` }]] });

/** Returns true when the message was removed and the user banned. */
export async function badwordCheck(m: any, general: number, now = Date.now()): Promise<boolean> {
  if (!badwordsOn() || m?.chat?.id !== general) return false;
  const from = m.from;
  if (!from?.id || from.is_bot || m.sender_chat || m.is_automatic_forward || isTelegramOwner(from.id)) return false;
  const text = String(m.text || m.caption || '');
  const word = text ? findBadWord(text) : null;
  if (!word) return false;
  if (await isChatAdmin(general, Number(from.id), now)) return false;
  const uid = Number(from.id);
  const days = banDays();
  const until = Math.floor(now / 1000) + days * 86_400;
  await api('deleteMessage', { chat_id: general, message_id: m.message_id }).catch(() => {});
  await api('banChatMember', { chat_id: general, user_id: uid, until_date: until }).catch(() => {});
  const name = h(nameOf(from) || 'друг');
  const sent = await api('sendMessage', { chat_id: general, text: noticeHtml(name, word, days), parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  const mid = sent?.ok ? Number(sent.result?.message_id) : 0;
  const wait = noticeSeconds() * 1000;
  if (mid) {
    const del = () => { api('deleteMessage', { chat_id: general, message_id: mid }).catch(() => {}); };
    if (wait <= 0) del();
    else { const t = setTimeout(() => { timers.delete(t); del(); }, wait); t.unref?.(); timers.add(t); }
  }
  const adm = adminChatId();
  if (adm) await api('sendMessage', { chat_id: adm, text: adminHtml(name, uid, word, days), parse_mode: 'HTML', reply_markup: unbanKeyboard(uid), link_preview_options: { is_disabled: true } }).catch(() => {});
  logMod({ platform: 'tg', chatId: general, userId: uid, name: nameOf(from), action: 'ban', reason: 'мат или 18+ / profanity or 18+', word, until: until * 1000, ts: now });
  console.log(`[badword] ${days}d ban`); // the word goes to the chat notice and the admins chat, not to the server log
  return true;
}
