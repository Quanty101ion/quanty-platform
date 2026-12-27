import { after, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATA_DIR = '/tmp/quanty-test-desktop-monitor-' + process.pid;
process.env.ADMIN_TOKEN = 'admin-token-desktop-monitor';
process.env.PUBLISH_KEY = 'publish-key-desktop-monitor';
process.env.LAPTOP_KEY = 'laptop-key-desktop-monitor';
process.env.TELEGRAM_WEBHOOK_SECRET = 'webhook-secret-desktop-monitor';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.MONITOR_ALERTS = '0';
process.env.BACKUP_ENABLED = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
process.env.PUBLIC_URL = '';
process.env.QH_DESKTOP_MONITOR_TOKEN = 'K_-' + 'M'.repeat(40);

const token = process.env.QH_DESKTOP_MONITOR_TOKEN;
const { server } = await import('../src/server.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
after(() => new Promise<void>(resolve => {
  server.closeAllConnections?.();
  server.close(() => resolve());
}));

async function api(path: string, opts: RequestInit = {}) {
  const res = await fetch(base + path, opts);
  const text = await res.text();
  let body: any = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  return { status: res.status, headers: res.headers, body, text };
}

const allowed = {
  capturedAt: true, startedAt: true, uptimeSec: true,
  memory: { rssMb: true, limitMb: true },
  telegram: { mode: true, lastUpdateAt: true },
  discord: { configured: true, state: true },
  alerts: { enabled: true },
};

function keysOf(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = keysOf(v);
  return out;
}

test('GET /api/health and /healthz stay public and unchanged', async () => {
  const health = await api('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(typeof health.body.uptimeSec, 'number');
  assert.equal(health.body.memory, undefined);
  const db = await api('/healthz');
  assert.equal(db.status, 200);
  assert.deepEqual(db.body, { ok: true });
});

test('GET /api/desktop/metrics returns only the approved snapshot for the monitor key', async () => {
  const denied = await api('/api/desktop/metrics');
  assert.equal(denied.status, 401);
  assert.deepEqual(denied.body, { error: 'unauthorized' });

  const admin = await api('/api/desktop/metrics', { headers: { authorization: 'Bearer ' + process.env.ADMIN_TOKEN } });
  assert.equal(admin.status, 401);

  const ok = await api('/api/desktop/metrics', {
    headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
  });
  assert.equal(ok.status, 200);
  assert.match(String(ok.headers.get('content-type')), /^application\/json\b/i);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual(keysOf(ok.body), allowed);
  assert.equal(new Date(ok.body.capturedAt).toISOString(), ok.body.capturedAt);
  assert.equal(new Date(ok.body.startedAt).toISOString(), ok.body.startedAt);
  assert.equal(Number.isSafeInteger(ok.body.uptimeSec) && ok.body.uptimeSec >= 0, true);
  assert.equal(Number.isSafeInteger(ok.body.memory.rssMb) && ok.body.memory.rssMb >= 0, true);
  assert.equal(Number.isSafeInteger(ok.body.memory.limitMb) && ok.body.memory.limitMb >= 50 && ok.body.memory.limitMb <= 65536, true);
  assert.ok(['full', 'webhook-reply', 'off'].includes(ok.body.telegram.mode));
  assert.ok(ok.body.telegram.lastUpdateAt === null || new Date(ok.body.telegram.lastUpdateAt).toISOString() === ok.body.telegram.lastUpdateAt);
  assert.equal(typeof ok.body.discord.configured, 'boolean');
  assert.ok(['starting', 'ready', 'error', 'disconnected', 'disabled'].includes(ok.body.discord.state));
  assert.equal(typeof ok.body.alerts.enabled, 'boolean');
  assert.equal(ok.text.includes(token), false);
  assert.equal(ok.body.db, undefined);
  assert.equal(ok.body.backup, undefined);
  assert.equal(ok.body.publish, undefined);

  const metricsAdmin = await api('/api/admin/metrics', { headers: { authorization: 'Bearer ' + token } });
  assert.equal(metricsAdmin.status, 403);
});

test('desktop metrics rejects writes, query strings, and stays hidden without a valid key config', async () => {
  const auth = { authorization: 'Bearer ' + token };
  const post = await api('/api/desktop/metrics', { method: 'POST', headers: auth });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  const query = await api('/api/desktop/metrics?detail=1', { headers: auth });
  assert.equal(query.status, 400);

  const previous = process.env.QH_DESKTOP_MONITOR_TOKEN;
  delete process.env.QH_DESKTOP_MONITOR_TOKEN;
  const hidden = await api('/api/desktop/metrics', { headers: auth });
  assert.equal(hidden.status, 404);
  process.env.QH_DESKTOP_MONITOR_TOKEN = previous;
});
