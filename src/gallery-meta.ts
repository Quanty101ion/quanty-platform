/** Pure gallery helpers: tag/X-url/author normalizers, Yekaterinburg day key, art-of-day pick. Split out of gallery.ts. */
import { createHash } from 'node:crypto';
import { ownerTelegramId } from './auth.ts';
import { normalizeXUrl as normalizeXPostUrl } from './artmeta.ts';

const TZ_OFFSET_MS = 5 * 3_600_000;
const TAG_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

export function defaultAuthorKey(): string {
  const id = ownerTelegramId();
  return id ? `tg:${id}` : '';
}

export function yekaterinburgDateKey(now = Date.now()): string {
  const d = new Date(now + TZ_OFFSET_MS);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** Stable pick: sha256(day) modulo the sorted id list. Used once per day, then pinned in kv. */
export function pickArtId(ids: number[], dayKey: string): number {
  const sorted = [...ids].sort((a, b) => a - b);
  const n = createHash('sha256').update(`quanty-art-of-day:${dayKey}`).digest().readUInt32BE(0);
  return sorted[n % sorted.length];
}

export function artOfDayPostEnabled(env = process.env): boolean {
  return /^(1|true|yes)$/i.test(String(env.GALLERY_ART_OF_DAY_POST || '').trim());
}

export function normalizeTags(input: unknown): { ok: true; tags: string[] } | { ok: false; error: string } {
  if (input == null || input === '') return { ok: true, tags: [] };
  let parts: string[] = [];
  if (Array.isArray(input)) parts = input.map(x => String(x));
  else if (typeof input === 'string') {
    const s = input.trim();
    if (!s) return { ok: true, tags: [] };
    if (s.startsWith('[')) {
      try {
        const j = JSON.parse(s);
        if (!Array.isArray(j)) return { ok: false, error: 'tags: ожидается список' };
        parts = j.map(x => String(x));
      } catch { return { ok: false, error: 'tags: некорректный JSON' }; }
    } else parts = s.split(/[,#\s]+/);
  } else return { ok: false, error: 'tags: ожидается список' };
  const tags: string[] = [];
  for (const raw of parts) {
    const t = raw.trim().toLowerCase().replace(/^#/, '');
    if (!t) continue;
    if (!TAG_RE.test(t)) return { ok: false, error: `Некорректный тег: ${t.slice(0, 40)}` };
    if (!tags.includes(t)) tags.push(t);
  }
  if (tags.length > 8) return { ok: false, error: 'Не больше 8 тегов' };
  return { ok: true, tags };
}

/** Same rule as POST /api/publish-art/:id/x-url (artmeta): https://x.com/<user>/status/<id>. */
export function normalizeXUrl(input: unknown): { ok: true; xUrl: string } | { ok: false; error: string } {
  if (input == null || input === '') return { ok: true, xUrl: '' };
  const u = normalizeXPostUrl(input);
  if (u == null) return { ok: false, error: 'Некорректный x_url: нужна ссылка на пост https://x.com/имя/status/123' };
  return { ok: true, xUrl: u };
}

/** `tg:123`, `dc:123` or a bare Telegram id. Empty input is empty. */
export function normalizeAuthorKey(input: unknown): string {
  if (input == null || input === '') return '';
  const s = String(input).trim();
  if (/^(tg|dc):\d{1,25}$/.test(s)) return s;
  if (/^\d{1,25}$/.test(s)) return `tg:${s}`;
  return '';
}

export function parsePublishMeta(src: any): { ok: true; tags: string[]; xUrl: string; authorKey?: string } | { ok: false; error: string } {
  const tags = normalizeTags(src?.tags);
  if (!tags.ok) return tags;
  const x = normalizeXUrl(src?.x_url ?? src?.xUrl);
  if (!x.ok) return x;
  const hasAuthor = (src?.author != null && src.author !== '') || (src?.authorKey != null && src.authorKey !== '');
  if (!hasAuthor) return { ok: true, tags: tags.tags, xUrl: x.xUrl };
  const authorKey = normalizeAuthorKey(src.author ?? src.authorKey);
  if (!authorKey) return { ok: false, error: 'Некорректный author' };
  return { ok: true, tags: tags.tags, xUrl: x.xUrl, authorKey };
}

export function parseTags(s: string): string[] {
  try {
    const j = JSON.parse(s || '[]');
    return Array.isArray(j) ? j.map(x => String(x)) : [];
  } catch { return []; }
}
