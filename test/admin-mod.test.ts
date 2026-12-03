import { after, test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-admin-mod-' + process.pid;
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_BOT_ID = '123';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.OWNER_TG_USERNAME = 'quanty';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
process.env.RATE_LIMIT_USER_PER_MIN = '5000';
process.env.RATE_LIMIT_BURST_MAX = '500';

const { handleAdminMod, parseUserId } = await import('../src/admin-mod.ts');
const { isBlockedTelegram } = await import('../src/moderation.ts');
const owner = { id: 6346641244, name: 'Q' };

test('parseUserId accepts only positive digit strings', () => {
  assert.strictEqual(parseUserId('42'), 42);
  assert.strictEqual(parseUserId(42), 42);
  for (const bad of ['', '-1', '1e3', '@name', 'abc', '0', '9'.repeat(20), null, undefined, {}]) assert.strictEqual(parseUserId(bad), null, String(bad));
});

test('only the owner id passes: a stranger, a username lookalike and no user are refused', () => {
  for (const u of [null, undefined, { id: 42, name: 'quanty' }, { id: 1, name: 'Quanty' }]) {
    assert.strictEqual(handleAdminMod('GET', '/api/admin/mod', u as any, {})!.status, 403);
    assert.strictEqual(handleAdminMod('POST', '/api/admin/mod/ban', u as any, { userId: 5 })!.status, 403);
  }
  assert.strictEqual(isBlockedTelegram(5), null);
  assert.strictEqual(handleAdminMod('GET', '/api/other', owner, {}), null);
});

test('ban and unban by ID: timed and permanent, audit trail, protected ids refused', () => {
  const now = Date.now();
  assert.strictEqual(handleAdminMod('POST', '/api/admin/mod/ban', owner, { userId: 'abc' }, now)!.status, 400);
  assert.strictEqual(handleAdminMod('POST', '/api/admin/mod/ban', owner, { userId: 6346641244 }, now)!.status, 403);
  assert.strictEqual(handleAdminMod('POST', '/api/admin/mod/ban', owner, { userId: 123 }, now)!.status, 403); // the bot itself
  assert.strictEqual(handleAdminMod('POST', '/api/admin/mod/ban', owner, { userId: 55, hours: -3 }, now)!.status, 400);
  const r = handleAdminMod('POST', '/api/admin/mod/ban', owner, { userId: '55', reason: 'spam', hours: 2 }, now)!;
  assert.strictEqual(r.status, 200);
  assert.strictEqual(isBlockedTelegram(55, now + 1000), 'ban');
  handleAdminMod('POST', '/api/admin/mod/ban', owner, { userId: 56 }, now);
  const list: any = handleAdminMod('GET', '/api/admin/mod', owner, {}, now)!.body;
  const ids = list.sanctions.map((s: any) => s.userId);
  assert.ok(ids.includes(55) && ids.includes(56));
  assert.strictEqual(list.sanctions.find((s: any) => s.userId === 56).until, null);
  assert.strictEqual(isBlockedTelegram(55, now + 3 * 3_600_000), null); // timed ban expired
  const un: any = handleAdminMod('POST', '/api/admin/mod/unban', owner, { userId: 56 }, now)!;
  assert.strictEqual(un.body.wasBanned, true);
  assert.strictEqual(isBlockedTelegram(56, now), null);
  assert.strictEqual((handleAdminMod('POST', '/api/admin/mod/unban', owner, { userId: 56 }, now)!.body as any).wasBanned, false);
  const after_: any = handleAdminMod('GET', '/api/admin/mod', owner, {}, now)!.body;
  assert.deepStrictEqual(after_.audit.map((a: any) => a.action).slice(0, 3), ['unban', 'unban', 'ban']);
});

test('summary returns counts only', () => {
  const s: any = handleAdminMod('GET', '/api/admin/summary', owner, {})!.body;
  assert.strictEqual(typeof s.queue.inboxPending, 'number');
  assert.strictEqual(typeof s.stats.banned, 'number');
  assert.ok(!JSON.stringify(s).includes('TOKEN'));
});

// ---- over HTTP: the route enforces initData, not ADMIN_TOKEN ----
const { server } = await import('../src/server.ts');
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }));
function sign(id: number) {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: 'Q' }) };
  // Bad hash: a forged initData naming the owner must be refused.
  return new URLSearchParams({ ...fields, hash: 'f'.repeat(64) }).toString();
}
test('HTTP: ADMIN_TOKEN and forged initData do not open owner moderation', async () => {
  for (const headers of [{ authorization: 'Bearer admin-token-test' }, { 'x-telegram-init-data': sign(6346641244) }, {}] as any[]) {
    const r = await fetch(base + '/api/admin/mod', { headers });
    assert.strictEqual(r.status, 403);
    const p = await fetch(base + '/api/admin/mod/ban', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ userId: 77 }) });
    assert.strictEqual(p.status, 403);
  }
  assert.strictEqual(isBlockedTelegram(77), null);
});
