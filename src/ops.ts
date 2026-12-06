/**
 * Operations helpers: security headers, environment audit at boot, safe request URL parsing.
 * Names of variables are inspected, values are never logged.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Headers added to every response. No X-Frame-Options / frame-ancestors on purpose: the Mini App is shown inside
 * Telegram's web view (an iframe on web.telegram.org). HSTS only when the request came over https.
 */
export function securityHeaders(req: Pick<IncomingMessage, 'headers'>): Record<string, string> {
  const h: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'cross-origin-opener-policy': 'same-origin-allow-popups',
  };
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') h['strict-transport-security'] = 'max-age=15552000';
  return h;
}
export function applySecurityHeaders(req: IncomingMessage, res: ServerResponse) {
  for (const [k, v] of Object.entries(securityHeaders(req))) res.setHeader(k, v);
}

/** Request URL, or null when it cannot be parsed (a malformed request line must give 400, not an unhandled rejection). */
export function parseRequestUrl(raw: string | undefined): URL | null {
  try { return new URL(raw || '/', 'http://x'); } catch { return null; }
}

const REQUIRED = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'ADMIN_TOKEN', 'OWNER_TELEGRAM_ID'];
const RECOMMENDED = ['PUBLISH_KEY', 'LAPTOP_KEY', 'DISCORD_BOT_TOKEN', 'BACKUP_S3_BUCKET', 'PUBLIC_URL', 'SITE_URL'];
const SUSPICIOUS_NAME = /[^A-Za-z0-9_]/;
const LOOKS_LIKE = /(TOKEN|SECRET|KEY|PASSWORD)/i;

export type EnvAudit = { missingRequired: string[]; missingRecommended: string[]; badNames: string[]; duplicates: string[] };
/**
 * Config check: required variables that are empty, recommended ones that are empty, names with spaces or odd characters
 * (a typo such as `TELEGRAM_BOT TOKEN` is a stray secret copy), and names that differ only by case.
 */
export function auditEnv(env: NodeJS.ProcessEnv = process.env): EnvAudit {
  const has = (k: string) => String(env[k] ?? '').trim() !== '';
  const names = Object.keys(env);
  const badNames = names.filter(n => SUSPICIOUS_NAME.test(n) && (LOOKS_LIKE.test(n) || /^(TELEGRAM|DISCORD|ADMIN|BACKUP|OWNER)/i.test(n)));
  const seen = new Map<string, string>();
  const duplicates: string[] = [];
  for (const n of names) {
    const k = n.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const prev = seen.get(k);
    if (prev && prev !== n) duplicates.push(`${prev} / ${n}`); else seen.set(k, n);
  }
  return { missingRequired: REQUIRED.filter(k => !has(k)), missingRecommended: RECOMMENDED.filter(k => !has(k)), badNames, duplicates };
}
/** One log line per finding, or an ok line. Returns the lines (tests) and prints them. */
export function logEnvAudit(env: NodeJS.ProcessEnv = process.env, log: (s: string) => void = s => console.log(s)): string[] {
  const a = auditEnv(env);
  const lines: string[] = [];
  if (a.missingRequired.length) lines.push(`[config] WARN required variables are empty: ${a.missingRequired.join(', ')}`);
  if (a.missingRecommended.length) lines.push(`[config] note: optional variables not set: ${a.missingRecommended.join(', ')}`);
  if (a.badNames.length) lines.push(`[config] WARN variable names with spaces or odd characters (probably a typo, delete in Railway): ${a.badNames.map(n => JSON.stringify(n)).join(', ')}`);
  if (a.duplicates.length) lines.push(`[config] WARN variable names that differ only by case or punctuation: ${a.duplicates.join('; ')}`);
  if (!lines.length) lines.push('[config] environment check: ok');
  for (const l of lines) log(l);
  return lines;
}
