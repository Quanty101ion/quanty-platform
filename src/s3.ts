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
  return { endpoint: url.origin, bucket, accessKeyId, secretAccessKey, region, prefix, host: url.host };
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

/** SigV4 Authorization header for a path-style PUT. `path` is the encoded path, starting with /. */
export function signS3Put(cfg: S3Config, path: string, payload: Uint8Array, now = new Date()) {
  const stamp = amzDate(now);
  const date = stamp.slice(0, 8);
  const payloadHash = sha256(payload);
  const headers: Record<string, string> = {
    host: cfg.host,
    'content-length': String(payload.byteLength),
    'content-type': 'application/octet-stream',
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': stamp,
  };
  const names = Object.keys(headers).map(h => h.toLowerCase()).sort();
  const canonicalHeaders = names.map(n => `${n}:${headers[n].trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = ['PUT', path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${cfg.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(cfg.secretAccessKey, date, cfg.region)).update(stringToSign).digest('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { authorization, stamp, payloadHash, headers, signedHeaders };
}

export type S3PutResult = { ok: true } | { ok: false; error: string };

/** PUT one object. Resolves the host and refuses a private address before connecting. Does not follow redirects. */
export function putS3Object(cfg: S3Config, objectKey: string, body: Uint8Array, timeoutMs = 120_000): Promise<S3PutResult> {
  const path = `/${encodeKey(cfg.bucket)}/${encodeKey(objectKey)}`;
  const signed = signS3Put(cfg, path, body);
  const url = new URL(cfg.endpoint + path);
  return new Promise(resolve => {
    let settled = false;
    const finish = (v: S3PutResult) => { if (!settled) { settled = true; resolve(v); } };
    const req = https.request(url, {
      method: 'PUT',
      timeout: timeoutMs,
      headers: {
        ...signed.headers,
        authorization: signed.authorization,
      },
      lookup: (hostname, _options, cb) => {
        lookup(hostname, { all: true, verbatim: true }).then(addrs => {
          const chosen = choosePublicAddress(addrs);
          if (!chosen || addrs.some(a => isPrivateAddress(a.address))) {
            cb(Object.assign(new Error('blocked'), { code: 'EBLOCKED' }), '', 0);
            return;
          }
          cb(null, chosen.address, chosen.family);
        }).catch(err => cb(err, '', 0));
      },
    }, res => {
      const code = res.statusCode || 0;
      res.resume();
      if (code >= 200 && code < 300) finish({ ok: true });
      else if (code >= 300 && code < 400) finish({ ok: false, error: `s3 redirect ${code} refused` });
      else finish({ ok: false, error: `s3 ${code}` });
    });
    req.on('timeout', () => { req.destroy(); finish({ ok: false, error: 's3 timeout' }); });
    req.on('error', (e: NodeJS.ErrnoException) => finish({ ok: false, error: e?.code === 'EBLOCKED' ? 's3 endpoint is not a public address' : `s3 ${e?.message || 'request failed'}` }));
    req.end(Buffer.from(body));
  });
}

/** Upload one backup file. `skipped` when S3 is not configured. Never throws. */
export async function uploadBackupObject(name: string, bytes: Uint8Array, env: NodeJS.ProcessEnv = process.env): Promise<'sent' | 'skipped' | 'failed'> {
  const cfg = s3BackupConfig(env);
  if (!cfg) return 'skipped';
  const key = `${cfg.prefix}${name}`;
  try {
    const r = await putS3Object(cfg, key, bytes);
    if (r.ok) return 'sent';
    console.error(`[backup] off-box copy failed: ${r.error}`);
    return 'failed';
  } catch (e) {
    console.error(`[backup] off-box copy failed: ${e instanceof Error ? e.message : String(e)}`);
    return 'failed';
  }
}
