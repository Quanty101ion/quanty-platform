/**
 * Site texts (public/site-i18n.js, the same file the browser loads) for the server:
 * EN pages are pre-rendered so link previews, crawlers and no-JS readers see English, not the RU defaults.
 */
import { runInNewContext } from 'node:vm';
import { publicFile } from './http-util.ts';

export type SiteLang = 'ru' | 'en';
type Texts = Record<SiteLang, Record<string, string>>;
let cache: Texts | null = null;

/** Parse the file in an empty sandbox (it only assigns an object literal to window.QI18N). */
export function parseSiteTexts(src: string): Texts {
  const sandbox: { window: { QI18N?: Texts } } = { window: {} };
  runInNewContext(src, sandbox, { timeout: 50 });
  const t = sandbox.window.QI18N;
  if (!t || typeof t.ru !== 'object' || typeof t.en !== 'object') throw new Error('site-i18n.js: no QI18N.ru/en');
  return { ru: { ...t.ru }, en: { ...t.en } };
}

export async function siteTexts(lang: SiteLang): Promise<Record<string, string>> {
  if (!cache) cache = parseSiteTexts((await publicFile('site-i18n.js')).toString('utf8'));
  return cache[lang];
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** Swap the text of every leaf element with data-t="key" (no child tags), as portfolio.js does in the browser. */
export function translateHtml(html: string, texts: Record<string, string>): string {
  return html.replace(/(<[a-z][\w-]*\b[^>]*\sdata-t="([\w-]+)"[^>]*>)([^<]*)(<\/)/gi, (all, open, key, _old, close) =>
    typeof texts[key] === 'string' ? open + esc(texts[key]) + close : all);
}
