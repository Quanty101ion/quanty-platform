/**
 * Optional off-box copy of a SQLite snapshot to an S3-compatible bucket (Railway buckets included).
 * Unconfigured (no endpoint, bucket and both keys) is a no-op. A partial config is also a no-op,
 * with one warning. The endpoint must be public https: a private, loopback or link-local host is refused
 * so the access key is never sent to an internal address. Redirects are not followed.
 */
import { createHash, createHmac } from 'node:crypto';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { blockedHost, choosePublicAddress, isPrivateAddress } from './net.ts';

export type S3Config = {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  prefix: string;
  host: string;
  /** `virtual`: https://<bucket>.<host>/<key> (new Railway buckets); `path`: https://<host>/<bucket>/<key>. */
  urlStyle: 'virtual' | 'path';
  /** Daily / manual objects kept in the bucket; older ones are deleted after a successful upload. */
  keep: number;
  keepManual: number;
};

let warnedConfig = false;
function warnConfig(message: string) {
  if (warnedConfig) return;
  warnedConfig = true;
  console.warn(`[backup] ${message}`);
}

export function s3BackupConfig(env: NodeJS.ProcessEnv = process.env): S3Config | null {
  const endpoint = (env.BACKUP_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const bucket = (env.BACKUP_S3_BUCKET || '').trim();
  const accessKeyId = (env.BACKUP_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = env.BACKUP_S3_SECRET_ACCESS_KEY || '';
  const any = !!(endpoint || bucket || accessKeyId || secretAccessKey);
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    if (any) warnConfig('S3 copy skipped: set BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY together');
    return null;
  }
  let url: URL;
  try { url = new URL(endpoint); } catch {
    warnConfig('S3 copy skipped: BACKUP_S3_ENDPOINT is not a URL');
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || blockedHost(url.hostname) || (url.port && url.port !== '443')) {
    warnConfig('S3 copy skipped: BACKUP_S3_ENDPOINT must be a public https origin');
    return null;
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,62}[a-z0-9]$/i.test(bucket)) {
    warnConfig('S3 copy skipped: BACKUP_S3_BUCKET is not a bucket name');
    return null;
  }
  let prefix = (env.BACKUP_S3_PREFIX || '').trim().replace(/^\/+/, '');
  if (prefix && !prefix.endsWith('/')) prefix += '/';
  const region = (env.BACKUP_S3_REGION || 'auto').trim() || 'auto';
  // Railway buckets (Tigris) created after mid-2026 want virtual-hosted URLs; older ones and most S3 clones take path style.
  const style = (env.BACKUP_S3_URL_STYLE || '').trim().toLowerCase();
  const railwayHost = /(^|\.)(storageapi\.dev|storage\.railway\.app)$/i.test(url.hostname);
  const urlStyle: S3Config['urlStyle'] = style === 'virtual' || style === 'path' ? style : railwayHost ? 'virtual' : 'path';
  const int = (raw: string | undefined, d: number) => { const n = Number(raw); return Number.isInteger(n) && n >= 1 && n <= 365 ? n : d; };
  return { endpoint: url.origin, bucket, accessKeyId, secretAccessKey, region, prefix, host: url.host, urlStyle, keep: int(env.BACKUP_S3_KEEP, 14), keepManual: int(env.BACKUP_S3_KEEP_MANUAL, 5) };
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();

function signingKey(secret: string, date: string, region: string) {
  const kDate = hmac('AWS4' + secret, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  return hmac(kService, 'aws4_request');
}

export function amzDate(now = new Date()): string {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function encodeKey(key: string) {
  return key.split('/').map(s => encodeURIComponent(s)).join('/');
}

/** Canonical query string for SigV4 (sorted, RFC 3986 encoded). */
export function canonicalQuery(query: Record<string, string> = {}) {
  const enc = (x: string) => encodeURIComponent(x).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return Object.keys(query).sort().map(k => `${enc(k)}=${enc(query[k])}`).join('&');
}

/** SigV4 headers for one request. `path` is the encoded path, starting with /; `host` the Host header. */
export function signS3(cfg: S3Config, method: string, host: string, path: string, query: Record<string, string>, payload: Uint8Array, now = new Date()) {
  const stamp = amzDate(now);
  const date = stamp.slice(0, 8);
  const payloadHash = sha256(payload);
  const headers: Record<string, string> = {
    host,
    ...(method === 'PUT' ? { 'content-length': String(payload.byteLength), 'content-type': 'application/octet-stream' } : {}),
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': stamp,
  };
  const names = Object.keys(headers).map(h => h.toLowerCase()).sort();
  const canonicalHeaders = names.map(n => `${n}:${headers[n].trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = [method, path, canonicalQuery(query), canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${cfg.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(cfg.secretAccessKey, date, cfg.region)).update(stringToSign).digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { authorization, stamp, payloadHash, headers, signedHeaders };
}
/** SigV4 Authorization header for a path-style PUT (kept for callers/tests). */
export function signS3Put(cfg: S3Config, path: string, payload: Uint8Array, now = new Date()) {
  return signS3(cfg, 'PUT', cfg.host, path, {}, payload, now);
}

/** Host + path for an object key (empty key = the bucket itself, for listing). */
export function s3Target(cfg: S3Config, objectKey: string) {
  const key = objectKey ? encodeKey(objectKey) : '';
  if (cfg.urlStyle === 'virtual') return { host: `${cfg.bucket}.${cfg.host}`, path: `/${key}` };
  return { host: cfg.host, path: `/${encodeKey(cfg.bucket)}${key ? '/' + key : ''}` };
}

export type S3PutResult = { ok: true } | { ok: false; error: string };
type S3Raw = { ok: true; status: number; body: string; buf: Buffer; headers: Record<string, string | string[] | undefined> } | { ok: false; error: string };

/**
 * DNS for the bucket host: refuses any private answer and pins the connection to the checked address.
 * Node's https agent calls lookup with `{ all: true }` (Happy Eyeballs, autoSelectFamily) and then expects
 * an array; answering with (address, family) there gives "Invalid IP address: undefined".
 */
export function s3Lookup(hostname: string, options: unknown, cb: (err: NodeJS.ErrnoException | null, address: any, family?: number) => void, resolve: typeof lookup = lookup) {
  const all = !!(options && typeof options === 'object' && (options as { all?: boolean }).all);
  resolve(hostname, { all: true, verbatim: true }).then(addrs => {
    const chosen = choosePublicAddress(addrs);
    if (!chosen || addrs.some(a => isPrivateAddress(a.address))) {
      cb(Object.assign(new Error('blocked'), { code: 'EBLOCKED' }), all ? [] : '', 0);
      return;
    }
    if (all) cb(null, [{ address: chosen.address, family: chosen.family }]);
    else cb(null, chosen.address, chosen.family);
  }).catch(err => cb(err, all ? [] : '', 0));
}

/** One signed request. Resolves the host and refuses a private address before connecting. Does not follow redirects. */
function s3Request(cfg: S3Config, method: 'GET' | 'PUT' | 'DELETE' | 'HEAD', objectKey: string, query: Record<string, string>, body: Uint8Array, timeoutMs: number, maxBody = 2_000_000): Promise<S3Raw> {
  const t = s3Target(cfg, objectKey);
  const signed = signS3(cfg, method, t.host, t.path, query, body);
  const qs = canonicalQuery(query);
  const url = new URL(`https://${t.host}${t.path}${qs ? '?' + qs : ''}`);
  return new Promise(resolve => {
    let settled = false;
    const finish = (v: S3Raw) => { if (!settled) { settled = true; resolve(v); } };
    const req = https.request(url, {
      method,
      timeout: timeoutMs,
      headers: { ...signed.headers, authorization: signed.authorization },
      lookup: s3Lookup as any,
    }, res => {
      const code = res.statusCode || 0;
      const chunks: Buffer[] = [];
      let size = 0;
      let over = false;
      res.on('data', (c: Buffer) => { size += c.length; if (size <= maxBody) chunks.push(c); else over = true; });
      res.on('end', () => {
        if (code >= 300 && code < 400) return finish({ ok: false, error: `s3 redirect ${code} refused` });
        if (over) return finish({ ok: false, error: `s3 body over ${maxBody} bytes` });
        const buf = Buffer.concat(chunks);
        finish({ ok: true, status: code, body: buf.toString('utf8'), buf, headers: res.headers });
      });
      res.on('error', e => finish({ ok: false, error: `s3 ${e.message}` }));
    });
    req.on('timeout', () => { req.destroy(); finish({ ok: false, error: 's3 timeout' }); });
    req.on('error', (e: NodeJS.ErrnoException) => finish({ ok: false, error: e?.code === 'EBLOCKED' ? 's3 endpoint is not a public address' : `s3 ${e?.message || 'request failed'}` }));
    req.end(method === 'PUT' ? Buffer.from(body) : undefined);
  });
}

/** PUT one object. */
export async function putS3Object(cfg: S3Config, objectKey: string, body: Uint8Array, timeoutMs = 120_000): Promise<S3PutResult> {
  const r = await s3Request(cfg, 'PUT', objectKey, {}, body, timeoutMs);
  if (!r.ok) return r;
  return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, error: `s3 ${r.status}` };
}

export type S3Object = { key: string; size: number; lastModified: string };
/** Keys/sizes from a ListObjectsV2 XML body (tests use it directly). */
export function parseListObjects(xml: string): { objects: S3Object[]; next: string | null } {
  const objects: S3Object[] = [];
  const unxml = (v: string) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1];
    if (!key) continue;
    objects.push({ key: unxml(key), size: Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1] || 0), lastModified: /<LastModified>([^<]*)<\/LastModified>/.exec(m[1])?.[1] || '' });
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const next = truncated ? (/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? null) : null;
  return { objects, next };
}
/** All objects under the backup prefix, or under `prefix` when given (ListObjectsV2, paged, at most 10 pages). */
export async function listS3Objects(cfg: S3Config, timeoutMs = 30_000, prefix = cfg.prefix): Promise<{ ok: true; objects: S3Object[] } | { ok: false; error: string }> {
  const out: S3Object[] = [];
  let token: string | null = null;
  for (let page = 0; page < 10; page++) {
    const query: Record<string, string> = { 'list-type': '2', prefix, 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) };
    const r = await s3Request(cfg, 'GET', '', query, new Uint8Array(), timeoutMs);
    if (!r.ok) return r;
    if (r.status !== 200) return { ok: false, error: `s3 list ${r.status}` };
    const p = parseListObjects(r.body);
    out.push(...p.objects);
    if (!p.next) break;
    token = p.next;
  }
  return { ok: true, objects: out };
}
/** GET one object as bytes (art backup verification). `null` bytes when the object does not exist. */
export async function getS3Object(cfg: S3Config, objectKey: string, maxBytes = 16 * 1024 * 1024, timeoutMs = 60_000): Promise<{ ok: true; bytes: Uint8Array | null } | { ok: false; error: string }> {
  const r = await s3Request(cfg, 'GET', objectKey, {}, new Uint8Array(), timeoutMs, maxBytes);
  if (!r.ok) return r;
  if (r.status === 404) return { ok: true, bytes: null };
  if (r.status !== 200) return { ok: false, error: `s3 get ${r.status}` };
  return { ok: true, bytes: new Uint8Array(r.buf) };
}
export async function deleteS3Object(cfg: S3Config, objectKey: string, timeoutMs = 30_000): Promise<S3PutResult> {
  const r = await s3Request(cfg, 'DELETE', objectKey, {}, new Uint8Array(), timeoutMs);
  if (!r.ok) return r;
  return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, error: `s3 delete ${r.status}` };
}

const BACKUP_KEY = /^quanty-(manual-)?(\d{8}-\d{6})\.db$/;
/** Which bucket objects to delete: per kind, keep the newest `keep`; only our backup names are ever touched. */
export function planS3Rotation(objects: S3Object[], prefix: string, keep: number, keepManual: number, protect?: string): string[] {
  const groups: Record<'daily' | 'manual', { key: string; stamp: string }[]> = { daily: [], manual: [] };
  for (const o of objects) {
    if (!o.key.startsWith(prefix)) continue;
    const m = BACKUP_KEY.exec(o.key.slice(prefix.length));
    if (!m) continue;
    groups[m[1] ? 'manual' : 'daily'].push({ key: o.key, stamp: m[2] });
  }
  const del: string[] = [];
  for (const [kind, list] of Object.entries(groups) as ['daily' | 'manual', { key: string; stamp: string }[]][]) {
    list.sort((a, b) => b.stamp.localeCompare(a.stamp));
    const n = Math.max(1, kind === 'manual' ? keepManual : keep);
    for (const x of list.slice(n)) if (x.key !== protect) del.push(x.key);
  }
  return del;
}
/** After an upload: delete old backups in the bucket. Never throws; returns deleted keys. */
export async function rotateS3Backups(justUploaded?: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const cfg = s3BackupConfig(env);
  if (!cfg) return [];
  try {
    const list = await listS3Objects(cfg);
    if (!list.ok) { console.error(`[backup] bucket rotation skipped: ${list.error}`); return []; }
    const protect = justUploaded ? `${cfg.prefix}${justUploaded}` : undefined;
    const del = planS3Rotation(list.objects, cfg.prefix, cfg.keep, cfg.keepManual, protect);
    const done: string[] = [];
    for (const key of del) {
      const r = await deleteS3Object(cfg, key);
      if (r.ok) done.push(key); else console.error(`[backup] bucket rotation: cannot delete ${key}: ${r.error}`);
    }
    if (done.length) console.log(`[backup] bucket rotated ${done.length}`);
    return done;
  } catch (e) {
    console.error(`[backup] bucket rotation failed: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

/** Upload one backup file. `skipped` when S3 is not configured. Never throws. */
export async function uploadBackupObject(name: string, bytes: Uint8Array, env: NodeJS.ProcessEnv = process.env): Promise<'sent' | 'skipped' | 'failed'> {
  const cfg = s3BackupConfig(env);
  if (!cfg) return 'skipped';
  const key = `${cfg.prefix}${name}`;
  try {
    const r = await putS3Object(cfg, key, bytes);
    if (r.ok) { await rotateS3Backups(name, env); return 'sent'; }
    console.error(`[backup] off-box copy failed: ${r.error}`);
    return 'failed';
  } catch (e) {
    console.error(`[backup] off-box copy failed: ${e instanceof Error ? e.message : String(e)}`);
    return 'failed';
  }
}
