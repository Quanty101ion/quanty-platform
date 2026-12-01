/**
 * Auth for X API writes on behalf of @Quanty_101_ion.
 *
 * 1) OAuth 1.0a user context (existing apps): X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_TOKEN_SECRET
 *    (alias X_ACCESS_SECRET). The app needs «Read and write»; tokens made before switching must be regenerated.
 * 2) OAuth 2.0 user token (new apps — X disabled OAuth 1.0a for newly created apps): X_CLIENT_ID (+ X_CLIENT_SECRET
 *    for a confidential «Web App / Automated App or bot»). The owner connects once through
 *    GET /api/admin/x/oauth2/start → x.com consent → /x/oauth2/callback. Scopes: tweet.read tweet.write users.read
 *    media.write offline.access. Access/refresh tokens live in SQLite kv (x.oauth2), refreshed automatically
 *    (X rotates the refresh token, the new one is saved every time).
 * OAuth 1.0a wins when its four keys are set. Secrets never reach a log line or a response.
 */
import { createHash, randomBytes } from 'node:crypto';
import { db } from './db.ts';
import { oauth1Header, xConfig } from './weektop.ts';

export const X_AUTHORIZE = 'https://x.com/i/oauth2/authorize';
export const X_TOKEN = 'https://api.x.com/2/oauth2/token';
export const X_SCOPES = 'tweet.read tweet.write users.read media.write offline.access';

type Fetch = typeof fetch;
let fetchImpl: Fetch = (i, init) => fetch(i, init);
export function _setXAuthFetch(f: Fetch | null) { fetchImpl = f || ((i, init) => fetch(i, init)); }

const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
const kvDel = (k: string) => { db.prepare('DELETE FROM kv WHERE k = ?').run(k); };

type O2 = { access: string; refresh: string; expiresAt: number; scope: string };
const readO2 = (): O2 | null => { try { const j = JSON.parse(kvGet('x.oauth2') || 'null'); return j?.refresh || j?.access ? j : null; } catch { return null; } };

const clientId = (env = process.env) => String(env.X_CLIENT_ID || '').trim();
const clientSecret = (env = process.env) => String(env.X_CLIENT_SECRET || '').trim();

export type XAuthMode = 'oauth1' | 'oauth2' | null;
/** Which credentials will be used. oauth2 counts only once the owner has connected (tokens stored). */
export function xAuthMode(env: NodeJS.ProcessEnv = process.env): XAuthMode {
  if (xConfig(env)) return 'oauth1';
  if (clientId(env) && readO2()) return 'oauth2';
  return null;
}
export const xReady = (env: NodeJS.ProcessEnv = process.env) => xAuthMode(env) != null;

function tokenRequestInit(params: Record<string, string>, env: NodeJS.ProcessEnv): RequestInit {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  const body = new URLSearchParams(params);
  if (clientSecret(env)) headers.authorization = 'Basic ' + Buffer.from(`${clientId(env)}:${clientSecret(env)}`).toString('base64');
  else body.set('client_id', clientId(env));
  return { method: 'POST', headers, body: body.toString(), redirect: 'error', signal: AbortSignal.timeout(20_000) };
}
async function saveTokenResponse(res: Response): Promise<{ ok: true } | { ok: false; error: string }> {
  let j: any = null; try { j = await res.json(); } catch { /* */ }
  if (!res.ok || !j?.access_token) return { ok: false, error: `HTTP ${res.status} ${String(j?.error_description || j?.error || '').slice(0, 120)}`.trim() };
  const prev = readO2();
  kvSet('x.oauth2', JSON.stringify({ access: String(j.access_token), refresh: String(j.refresh_token || prev?.refresh || ''), expiresAt: Date.now() + Math.max(60, Number(j.expires_in) || 7200) * 1000, scope: String(j.scope || '') } satisfies O2));
  return { ok: true };
}

/** Owner step 1: URL to open in the browser. The PKCE verifier and state are kept for 10 minutes. */
export function oauth2StartUrl(redirectUri: string, env: NodeJS.ProcessEnv = process.env): { ok: true; url: string } | { ok: false; error: string } {
  if (!clientId(env)) return { ok: false, error: 'Нет X_CLIENT_ID' };
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(16).toString('hex');
  kvSet('x.oauth2.pending', JSON.stringify({ state, verifier, redirectUri, at: Date.now() }));
  const q = new URLSearchParams({
    response_type: 'code', client_id: clientId(env), redirect_uri: redirectUri, scope: X_SCOPES, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  return { ok: true, url: `${X_AUTHORIZE}?${q}` };
}
/** Owner step 2: x.com redirects here with ?code&state; the code lives ~30 s, so it is exchanged right away. */
export async function oauth2Callback(code: string, state: string, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: true } | { ok: false; error: string }> {
  let p: any = null; try { p = JSON.parse(kvGet('x.oauth2.pending') || 'null'); } catch { /* */ }
  if (!p || !state || p.state !== state || Date.now() - Number(p.at) > 10 * 60_000) return { ok: false, error: 'Ссылка устарела или state не совпал — начни заново' };
  kvDel('x.oauth2.pending');
  const res = await fetchImpl(X_TOKEN, tokenRequestInit({ grant_type: 'authorization_code', code, redirect_uri: p.redirectUri, code_verifier: p.verifier }, env));
  return saveTokenResponse(res);
}
async function oauth2Access(env: NodeJS.ProcessEnv): Promise<string> {
  const t = readO2();
  if (!t) throw new Error('X не подключён (OAuth 2.0)');
  if (t.access && t.expiresAt - Date.now() > 60_000) return t.access;
  if (!t.refresh) throw new Error('X: токен истёк, нет refresh — подключи заново');
  const r = await saveTokenResponse(await fetchImpl(X_TOKEN, tokenRequestInit({ grant_type: 'refresh_token', refresh_token: t.refresh }, env)));
  if (!r.ok) throw new Error(`X: обновление токена — ${r.error}`);
  return readO2()!.access;
}

/** Authorization header for one POST to the X API. */
export async function xAuthorization(method: string, url: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const c = xConfig(env);
  if (c) {
    return oauth1Header({
      method, url, consumerKey: c.key, consumerSecret: c.secret, token: c.token, tokenSecret: c.tokenSecret,
      nonce: randomBytes(16).toString('hex'), timestamp: String(Math.floor(Date.now() / 1000)),
    });
  }
  if (clientId(env)) return `Bearer ${await oauth2Access(env)}`;
  throw new Error('нет ключей X API');
}
/** Admin: forget the stored OAuth 2.0 tokens. */
export function oauth2Disconnect() { kvDel('x.oauth2'); kvDel('x.oauth2.pending'); }
