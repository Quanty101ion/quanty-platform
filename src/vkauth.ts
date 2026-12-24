/**
 * VK ID OAuth 2.1 for posting approved arts to the Quanty family community wall.
 *
 * The owner opens /vk/connect (ADMIN_TOKEN), the VK ID OneTap widget returns an authorization code,
 * and the server exchanges it at POST https://id.vk.ru/oauth2/auth with PKCE (code_verifier never
 * leaves the server). Access token, refresh token, device_id, expiry, user_id and granted scopes
 * live in SQLite kv (`vk.oauth`). Tokens are refreshed with grant_type=refresh_token before they
 * expire. Secrets never reach a log line or an API response.
 *
 * App id defaults to 54993343. Redirect URL must stay
 * https://quanty-hub-production.up.railway.app/vk/callback (or $PUBLIC_URL/vk/callback).
 * Optional VK_SERVICE_TOKEN is sent when the VK ID app is marked confidential.
 */
import { createHash, randomBytes } from 'node:crypto';
import { db } from './db.ts';

export const VK_TOKEN_URL = 'https://id.vk.ru/oauth2/auth';
export const VK_APP_ID_DEFAULT = '54993343';
export const VK_GROUP_ID_DEFAULT = 240416218;
/**
 * Scopes requested at login: wall, photos, groups. Offline is not requested;
 * long-lived access uses the VK ID refresh_token. groups is requested but posting
 * still proceeds if that grant is missing.
 */
export const VK_SCOPES = 'wall photos groups';
export const VK_NEEDED_SCOPES = ['wall', 'photos'] as const;
export const VK_OPTIONAL_SCOPES = ['groups'] as const;

type Fetch = typeof fetch;
let fetchImpl: Fetch = (i, init) => fetch(i, init);
export function _setVkAuthFetch(f: Fetch | null) { fetchImpl = f || ((i, init) => fetch(i, init)); }

const kvGet = (k: string): string | null => (db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as any)?.v ?? null;
const kvSet = (k: string, v: string) => { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); };
const kvDel = (k: string) => { db.prepare('DELETE FROM kv WHERE k = ?').run(k); };

export type VkTokens = {
  access: string;
  refresh: string;
  deviceId: string;
  expiresAt: number;
  userId: string;
  scope: string;
};

const readTokens = (): VkTokens | null => {
  try {
    const j = JSON.parse(kvGet('vk.oauth') || 'null');
    return j?.refresh || j?.access ? j as VkTokens : null;
  } catch { return null; }
};

export const vkAppId = (env: NodeJS.ProcessEnv = process.env) => String(env.VK_APP_ID || VK_APP_ID_DEFAULT).trim() || VK_APP_ID_DEFAULT;
export const vkGroupId = (env: NodeJS.ProcessEnv = process.env) => {
  const n = Number(String(env.VK_PUBLISH_GROUP_ID || VK_GROUP_ID_DEFAULT).trim());
  return Number.isSafeInteger(n) && n > 0 ? n : VK_GROUP_ID_DEFAULT;
};
const serviceToken = (env: NodeJS.ProcessEnv = process.env) => String(env.VK_SERVICE_TOKEN || '').trim();

export function publicBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/$/, '');
}
export function vkRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  const base = publicBaseUrl(env);
  return base ? `${base}/vk/callback` : '';
}

export function vkReady(): boolean {
  const t = readTokens();
  return !!(t && (t.access || t.refresh));
}

/** Classic VK scope bits, used when the token response stores scope as an integer mask. */
const SCOPE_BITS: Record<string, number> = { photos: 4, wall: 8192, offline: 65536, groups: 262144 };
function scopeList(raw: string): string[] {
  const s = String(raw || '').trim();
  if (!s) return [];
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return Object.entries(SCOPE_BITS).filter(([, bit]) => (n & bit) === bit).map(([k]) => k);
  }
  return s.split(/[\s,]+/).map(x => x.trim()).filter(Boolean);
}

export type VkStatus = {
  connected: boolean;
  userId: string | null;
  scopes: string[];
  needed: string[];
  missing: string[];
  optional: string[];
  optionalMissing: string[];
  expiresAt: number | null;
  appId: string;
  groupId: number;
  redirectUrl: string;
  hint: string;
};

/** Admin status: connected flag and granted scopes. Never includes tokens. */
export function vkStatus(env: NodeJS.ProcessEnv = process.env): VkStatus {
  const t = readTokens();
  const scopes = t ? scopeList(t.scope) : [];
  const missing = VK_NEEDED_SCOPES.filter(s => !scopes.includes(s));
  const optionalMissing = VK_OPTIONAL_SCOPES.filter(s => !scopes.includes(s));
  let hint = 'Открой /vk/connect и войди через VK ID.';
  if (t && missing.length) hint = `В кабинете VK ID приложения ${vkAppId(env)} включи доступы wall, photos и groups в разделе «Доступы», затем подключи заново.`;
  else if (t && optionalMissing.length) hint = 'VK подключён. Доступ groups не выдан — пост на стену всё равно пробуем. Долгий доступ держится на refresh_token.';
  else if (t) hint = 'VK подключён. Одобренные арты будут уходить на стену сообщества Quanty family. Долгий доступ держится на refresh_token.';
  return {
    connected: !!t,
    userId: t?.userId || null,
    scopes,
    needed: [...VK_NEEDED_SCOPES],
    missing: t ? missing : [...VK_NEEDED_SCOPES],
    optional: [...VK_OPTIONAL_SCOPES],
    optionalMissing: t ? optionalMissing : [...VK_OPTIONAL_SCOPES],
    expiresAt: t?.expiresAt ?? null,
    appId: vkAppId(env),
    groupId: vkGroupId(env),
    redirectUrl: vkRedirectUri(env),
    hint,
  };
}

function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');
  return { verifier, challenge, state };
}

export type VkStart = {
  ok: true;
  app: number;
  redirectUrl: string;
  state: string;
  codeChallenge: string;
  scope: string;
} | { ok: false; error: string };

/** Admin: start PKCE. The verifier stays on the server; the page only gets the challenge. */
export function vkStart(env: NodeJS.ProcessEnv = process.env): VkStart {
  const redirectUrl = vkRedirectUri(env);
  if (!redirectUrl) return { ok: false, error: 'Нужен PUBLIC_URL' };
  const { verifier, challenge, state } = pkcePair();
  kvSet('vk.oauth.pending', JSON.stringify({ state, verifier, redirectUri: redirectUrl, at: Date.now() }));
  return { ok: true, app: Number(vkAppId(env)), redirectUrl, state, codeChallenge: challenge, scope: VK_SCOPES };
}

type Pending = { state: string; verifier: string; redirectUri: string; at: number };
function readPending(): Pending | null {
  try { return JSON.parse(kvGet('vk.oauth.pending') || 'null'); } catch { return null; }
}

function tokenBody(params: Record<string, string>, env: NodeJS.ProcessEnv): string {
  const body = new URLSearchParams(params);
  const secret = serviceToken(env);
  if (secret) body.set('service_token', secret);
  return body.toString();
}

async function postToken(params: Record<string, string>, env: NodeJS.ProcessEnv): Promise<{ ok: true; json: any } | { ok: false; error: string }> {
  const res = await fetchImpl(VK_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tokenBody(params, env),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  let j: any = null;
  try { j = await res.json(); } catch { /* empty */ }
  if (!res.ok || !j?.access_token) {
    const detail = String(j?.error_description || j?.error || '').slice(0, 160);
    return { ok: false, error: `HTTP ${res.status}${detail ? ` ${detail}` : ''}`.trim() };
  }
  return { ok: true, json: j };
}

function saveTokenResponse(j: any, deviceId: string, prev?: VkTokens | null) {
  const expiresIn = Math.max(60, Number(j.expires_in) || 3600);
  const next: VkTokens = {
    access: String(j.access_token),
    refresh: String(j.refresh_token || prev?.refresh || ''),
    deviceId: String(deviceId || prev?.deviceId || ''),
    expiresAt: Date.now() + expiresIn * 1000,
    userId: String(j.user_id || prev?.userId || ''),
    scope: String(j.scope || prev?.scope || ''),
  };
  kvSet('vk.oauth', JSON.stringify(next));
}

/**
 * Exchange the authorization code on the server. `state` must match the pending PKCE start.
 * Used by POST /api/admin/vk/exchange and by GET /vk/callback.
 */
export async function vkExchange(code: string, deviceId: string, state: string, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: true } | { ok: false; error: string }> {
  const p = readPending();
  if (!p || !state || p.state !== state || Date.now() - Number(p.at) > 10 * 60_000) {
    return { ok: false, error: 'Ссылка устарела или state не совпал — начни заново на /vk/connect' };
  }
  if (!code || !deviceId) return { ok: false, error: 'VK не вернул code или device_id' };
  kvDel('vk.oauth.pending');
  const r = await postToken({
    grant_type: 'authorization_code',
    code,
    code_verifier: p.verifier,
    client_id: vkAppId(env),
    device_id: deviceId,
    redirect_uri: p.redirectUri,
    state,
  }, env);
  if (!r.ok) return r;
  saveTokenResponse(r.json, deviceId);
  return { ok: true };
}

let refreshLock: Promise<string> | null = null;

async function refreshAccess(env: NodeJS.ProcessEnv): Promise<string> {
  const t = readTokens();
  if (!t) throw new Error('VK не подключён');
  if (!t.refresh) throw new Error('VK: токен истёк, нет refresh — подключи заново');
  if (!t.deviceId) throw new Error('VK: нет device_id — подключи заново');
  const state = randomBytes(24).toString('base64url');
  const r = await postToken({
    grant_type: 'refresh_token',
    refresh_token: t.refresh,
    client_id: vkAppId(env),
    device_id: t.deviceId,
    state,
  }, env);
  if (!r.ok) throw new Error(`VK: обновление токена — ${r.error}`);
  saveTokenResponse(r.json, t.deviceId, t);
  return readTokens()!.access;
}

/** Valid access token, refreshing when fewer than 60 s remain. Never logs the token. */
export async function vkAccessToken(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const t = readTokens();
  if (!t) throw new Error('VK не подключён');
  if (t.access && t.expiresAt - Date.now() > 60_000) return t.access;
  if (!refreshLock) refreshLock = refreshAccess(env).finally(() => { refreshLock = null; });
  return refreshLock;
}

export function vkDisconnect() {
  kvDel('vk.oauth');
  kvDel('vk.oauth.pending');
}

const esc = (s: string) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Admin connect page: OneTap widget. The page asks for ADMIN_TOKEN, then starts PKCE on the server. */
export function vkConnectHtml(): string {
  return `<!doctype html>
<html lang="ru" data-scheme="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0b0716">
<title>Quanty Hub — подключить VK</title>
<link rel="icon" href="/favicon.ico">
<link rel="stylesheet" href="/static/style.css">
</head><body>
<div class="bg"><i class="blob b1"></i><i class="blob b2"></i><i class="blob b3"></i><div class="stars"></div></div>
<div class="app">
  <header class="top">
    <div class="grow"><h1>Подключить VK</h1><small>Сообщество Quanty family · автопост одобренных артов</small></div>
    <a class="ghost" href="/dashboard">Дашборд</a>
  </header>
  <section class="card" id="gate">
    <p class="lead">Страница только для владельца. Введи ADMIN_TOKEN дашборда.</p>
    <div class="form"><input id="adminTok" type="password" placeholder="ADMIN_TOKEN" autocomplete="off"><button id="adminGo">Войти</button></div>
    <p class="lead" id="gateErr"></p>
  </section>
  <section class="card hidden" id="panel">
    <p class="lead" id="vkStatus">…</p>
    <div id="vkOneTap" style="margin:16px 0"></div>
    <p class="lead" id="vkMsg"></p>
    <div class="form"><button class="danger small hidden" id="vkOff">Отключить VK</button></div>
    <p class="lead"><small>В кабинете <a href="https://id.vk.ru/business/go" target="_blank" rel="noopener">VK ID</a> у приложения должны быть: доверенный Redirect URL этой площадки, домен страницы и доступы wall, photos и groups (Сообщества) в разделе «Доступы».</small></p>
  </section>
</div>
<script src="https://unpkg.com/@vkid/sdk@2.6.12/dist-sdk/umd/index.js"></script>
<script src="/static/vk-connect.js"></script>
</body></html>`;
}

/** OAuth redirect landing page. No scripts: the code is exchanged on the server. */
export function vkCallbackHtml(ok: boolean, message: string, title = ok ? 'VK подключён' : 'VK не подключён'): string {
  return `<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — Quanty Hub</title>
</head><body>
<p>${esc(message)}</p>
<p><a href="/vk/connect">Вернуться к подключению VK</a></p>
</body></html>`;
}
