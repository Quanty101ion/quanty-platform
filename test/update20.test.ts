import { after, test } from 'node:test';
import assert from 'node:assert';
import net from 'node:net';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

delete process.env.TELEGRAM_BOT_TOKEN;
process.env.TELEGRAM_BOT_ID = '123';
process.env.DATA_DIR = '/tmp/quanty-test-update20-' + process.pid;
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.MONITOR_ALERTS = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
process.env.RATE_LIMIT_USER_PER_MIN = '5000';
process.env.RATE_LIMIT_BURST_MAX = '500';
process.env.PUBLIC_URL = '';

const ny = await import('../src/newyear.ts');
const cmds = await import('../src/botcmds.ts');
const ops = await import('../src/ops.ts');
const tgapi = await import('../src/tgapi.ts');
const { buildReplies, PUBLIC_COMMANDS, OWNER_COMMANDS, UNKNOWN_PUBLIC } = await import('../src/telegram.ts');
const { server } = await import('../src/server.ts');
await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as { port: number }).port;
after(() => new Promise<void>(r => { server.closeAllConnections?.(); server.close(() => r()); }));

// Ekb = UTC+5
const ekb = (y: number, mo: number, d: number, h = 12, mi = 0) => Date.UTC(y, mo - 1, d, h - 5, mi, 0);
const OWNER = 6346641244;
const say = (text: string, from = 77, chat = from, type = 'private') =>
  buildReplies({ message: { message_id: 1, text, chat: { id: chat, type }, from: { id: from, first_name: 'Ann' } } }, 'https://ex.test').filter(c => !c.optional);

// ---------- New Year ----------
test('newYearInfo: countdown in December, celebration Jan 1-15, off otherwise (Ekb calendar)', () => {
  const a = ny.newYearInfo(ekb(2026, 12, 6, 13, 0)) as any;
  assert.strictEqual(a.phase, 'countdown');
  assert.strictEqual(a.year, 2027);
  assert.strictEqual(a.days, 25); // 25 d 11 h to Jan 1 00:00
  assert.strictEqual(a.hours, 11);
  assert.strictEqual(a.today, false);
  const last = ny.newYearInfo(ekb(2026, 12, 31, 22, 30)) as any;
  assert.deepStrictEqual([last.days, last.hours, last.minutes, last.today], [0, 1, 30, true]);
  // 20:00 UTC on Dec 31 is already 01:00 Jan 1 in Ekb
  assert.strictEqual(ny.newYearInfo(Date.UTC(2026, 11, 31, 20, 0)).phase, 'celebration');
  assert.strictEqual((ny.newYearInfo(ekb(2027, 1, 15)) as any).phase, 'celebration');
  assert.strictEqual(ny.newYearInfo(ekb(2027, 1, 16)).phase, 'off');
  assert.strictEqual(ny.newYearInfo(ekb(2026, 11, 30, 23, 59)).phase, 'off');
});
test('plural and labels', () => {
  assert.deepStrictEqual([1, 2, 5, 11, 21, 25].map(n => ny.plural(n, 'день', 'дня', 'дней')), ['день', 'дня', 'дней', 'дней', 'день', 'дней']);
  assert.strictEqual(ny.newYearLabel(ekb(2026, 12, 6), 'ru'), '25 дней до Нового года');
  assert.strictEqual(ny.newYearLabel(ekb(2026, 12, 6), 'en'), '25 d to New Year');
  assert.strictEqual(ny.newYearLabel(ekb(2027, 1, 2)), 'С Новым годом!');
  assert.strictEqual(ny.newYearLabel(ekb(2027, 6, 1)), null);
  assert.match(ny.newYearHtml(ekb(2026, 12, 6, 13)), /До Нового 2027 года: 25 дней 11 ч/);
  assert.match(ny.newYearHtml(ekb(2026, 12, 31, 23, 0)), /До Нового 2027 года: 1 ч 0 мин/);
  assert.match(ny.newYearHtml(ekb(2027, 7, 1)), /не новогодний/);
});
test('fortune: stable for one user within an Ekb day, changes by day, escapes names', () => {
  const t = ekb(2026, 12, 6, 9);
  assert.strictEqual(ny.fortuneIndex(5, t), ny.fortuneIndex(5, t + 3 * 3_600_000));
  const days = new Set(Array.from({ length: 30 }, (_, i) => ny.fortuneIndex(5, t + i * 86_400_000)));
  assert.ok(days.size > 4, 'varies by day');
  const users = new Set(Array.from({ length: 30 }, (_, i) => ny.fortuneIndex(i, t)));
  assert.ok(users.size > 4, 'varies by user');
  assert.ok([...days, ...users].every(i => i >= 0 && i < ny.FORTUNE_COUNT));
  assert.match(ny.fortuneHtml(1, '<b>X</b>', t), /&lt;b&gt;X&lt;\/b&gt;/);
});
test('bot: /newyear, /ny, /fortune, /ping, /help answer; owner extras only for the owner in private', () => {
  assert.match(String(say('/newyear')[0].text), /Нового|Новым|не новогодний/);
  assert.match(String(say('/ny')[0].text), /Нового|Новым|не новогодний/);
  const f = say('/fortune').find(c => c.method === 'sendMessage')!;
  assert.match(String(f.text), /Предсказание лиса, Ann/);
  assert.strictEqual(String(say('/ping')[0].text), '🏓 pong! Я на связи 🦊');
  assert.match(String(say('/ping', OWNER)[0].text), /аптайм/);
  assert.doesNotMatch(String(say('/ping', OWNER, -100, 'supergroup')[0].text), /аптайм/, 'no server card in a group');
  const help = String(say('/help')[0].text);
  for (const c of PUBLIC_COMMANDS) assert.ok(help.includes(`/${c.command}`), c.command);
  assert.doesNotMatch(help, /\/ban|\/modlog|Для владельца/);
  const ownerHelp = String(say('/help', OWNER)[0].text);
  assert.match(ownerHelp, /Для владельца/);
  assert.match(ownerHelp, /\/modlog/);
  assert.doesNotMatch(String(say('/help', OWNER, -100, 'supergroup')[0].text), /Для владельца/);
});
test('command menus list the new commands and stay valid for Telegram (names, length, no duplicates)', () => {
  for (const list of [PUBLIC_COMMANDS, OWNER_COMMANDS]) {
    const names = list.map(c => c.command);
    assert.strictEqual(new Set(names).size, names.length, 'duplicates');
    for (const c of list) { assert.match(c.command, /^[a-z0-9_]{1,32}$/); assert.ok(c.description.length >= 3 && c.description.length <= 256, c.command); }
  }
  assert.ok(PUBLIC_COMMANDS.some(c => c.command === 'newyear') && PUBLIC_COMMANDS.some(c => c.command === 'fortune') && PUBLIC_COMMANDS.some(c => c.command === 'help'));
  assert.ok(OWNER_COMMANDS.some(c => c.command === 'ping') && !PUBLIC_COMMANDS.some(c => c.command === 'ping'));
});

// ---------- did you mean ----------
test('suggestCommand: close typos only; strangers never learn owner commands', () => {
  assert.strictEqual(cmds.suggestCommand('/vot', ['start', 'vote']), '/vote');
  assert.strictEqual(cmds.suggestCommand('/sart', ['start', 'vote']), '/start');
  assert.strictEqual(cmds.suggestCommand('/xyzzy', ['start', 'vote']), null);
  assert.strictEqual(cmds.suggestCommand('/v', ['start', 'vote']), null);
  assert.strictEqual(cmds.editDistance('kitten', 'sitting', 5), 3);
  const typo = say('/vot')[0];
  assert.match(String(typo.text), /Может, \/vote\?/);
  assert.doesNotMatch(String(say('/secret')[0].text), /Может/);
  // an owner-only command typed by a stranger looks exactly like any unknown command
  assert.strictEqual(say('/status')[0].text, `🤔 ${UNKNOWN_PUBLIC}`);
  assert.match(String(say('/bann', OWNER)[0].text), /Может, \/ban\?/);
  assert.doesNotMatch(String(say('/bann')[0].text), /\/ban\?/);
});

// ---------- ops ----------
test('auditEnv flags empty required vars, stray names with spaces and near-duplicates, never values', () => {
  const lines: string[] = [];
  const env = { TELEGRAM_BOT_TOKEN: 'sekret-1', 'TELEGRAM_BOT TOKEN': 'sekret-2', TELEGRAM_WEBHOOK_SECRET: '', ADMIN_TOKEN: 'a', OWNER_TELEGRAM_ID: '1', PATH: '/bin' } as NodeJS.ProcessEnv;
  const a = ops.auditEnv(env);
  assert.deepStrictEqual(a.missingRequired, ['TELEGRAM_WEBHOOK_SECRET']);
  assert.deepStrictEqual(a.badNames, ['TELEGRAM_BOT TOKEN']);
  assert.strictEqual(a.duplicates.length, 1);
  ops.logEnvAudit(env, s => lines.push(s));
  assert.ok(lines.length >= 3);
  assert.doesNotMatch(lines.join('\n'), /sekret/);
  const ok = ops.logEnvAudit({ TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: 'x', ADMIN_TOKEN: 'x', OWNER_TELEGRAM_ID: '1', PUBLISH_KEY: 'x', LAPTOP_KEY: 'x', DISCORD_BOT_TOKEN: 'x', BACKUP_S3_BUCKET: 'x', PUBLIC_URL: 'x', SITE_URL: 'x' } as NodeJS.ProcessEnv, () => {});
  assert.deepStrictEqual(ok, ['[config] environment check: ok']);
});
test('securityHeaders: nosniff and friends, HSTS only behind https, no frame blocking (Telegram web view)', () => {
  const plain = ops.securityHeaders({ headers: {} } as any);
  assert.strictEqual(plain['x-content-type-options'], 'nosniff');
  assert.ok(!('strict-transport-security' in plain));
  assert.ok(!('x-frame-options' in plain));
  assert.match(ops.securityHeaders({ headers: { 'x-forwarded-proto': 'https' } } as any)['strict-transport-security'], /max-age=\d+/);
  assert.strictEqual(ops.parseRequestUrl('//[::'), null);
  assert.strictEqual(ops.parseRequestUrl('/a?b=1')!.pathname, '/a');
});
test('tg: blocked-user refusals are benign, real errors are not', () => {
  for (const d of ["Forbidden: bot can't initiate conversation with a user", 'Forbidden: bot was blocked by the user', 'Forbidden: user is deactivated']) assert.strictEqual(tgapi.isBenignRecipientError(d), true, d);
  for (const d of ['Bad Request: chat not found', 'Unauthorized', 'Too Many Requests', undefined]) assert.strictEqual(tgapi.isBenignRecipientError(d), false, String(d));
});

// ---------- HTTP ----------
function raw(request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(request));
    let out = '';
    s.on('data', d => { out += d; if (/\r\n\r\n/.test(out)) s.end(); });
    s.on('end', () => resolve(out)); s.on('error', reject);
    setTimeout(() => { s.destroy(); resolve(out); }, 3000).unref();
  });
}
test('a malformed request URL gets 400 and the server keeps answering (it used to crash the process)', async () => {
  const r = await raw('GET //[:: HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
  assert.match(r, /^HTTP\/1\.1 400/);
  assert.match(r, /x-content-type-options: nosniff/i);
  const ok = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.strictEqual(ok.status, 200);
});
test('security headers on JSON, HTML and static files; HSTS follows x-forwarded-proto', async () => {
  for (const path of ['/api/health', '/app', '/static/season.js', '/nope']) {
    const r = await fetch(`http://127.0.0.1:${port}${path}`);
    await r.arrayBuffer();
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff', path);
    assert.strictEqual(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', path);
    assert.strictEqual(r.headers.get('strict-transport-security'), null, path);
  }
  const https = await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { 'x-forwarded-proto': 'https' } });
  assert.match(String(https.headers.get('strict-transport-security')), /max-age/);
});
test('HEAD works on /healthz and /api/health; health has uptime and commit but no database details', async () => {
  for (const path of ['/healthz', '/api/health']) {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'HEAD' });
    assert.strictEqual(r.status, 200, path);
    assert.strictEqual(await r.text(), '');
  }
  const j: any = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  assert.strictEqual(j.ok, true);
  assert.ok(Number.isInteger(j.uptimeSec) && j.uptimeSec >= 0);
  assert.ok('commit' in j);
  assert.strictEqual(j.db, undefined);
});
test('big JSON is gzipped on request and small JSON is not', async () => {
  const { json } = await import('../src/http-util.ts');
  const { createServer } = await import('node:http');
  const big = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, title: `art number ${i}` })) };
  const srv = createServer((req, res) => json(res, 200, req.url === '/big' ? big : { ok: true }));
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const p = (srv.address() as { port: number }).port;
  const get = (path: string, enc: string) => new Promise<{ headers: any; body: Buffer }>((resolve, reject) => {
    import('node:http').then(({ request }) => {
      const q = request({ port: p, host: '127.0.0.1', path, headers: { 'accept-encoding': enc } }, res => { const parts: Buffer[] = []; res.on('data', d => parts.push(d)); res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(parts) })); });
      q.on('error', reject); q.end();
    });
  });
  const g = await get('/big', 'gzip, br');
  assert.strictEqual(g.headers['content-encoding'], 'gzip');
  assert.match(String(g.headers.vary), /Accept-Encoding/);
  assert.strictEqual(JSON.parse(gunzipSync(g.body).toString()).items.length, 200);
  assert.strictEqual(Number(g.headers['content-length']), g.body.length);
  const plain = await get('/big', 'identity');
  assert.strictEqual(plain.headers['content-encoding'], undefined);
  assert.strictEqual(JSON.parse(plain.body.toString()).items.length, 200);
  const small = await get('/small', 'gzip');
  assert.strictEqual(small.headers['content-encoding'], undefined);
  await new Promise<void>(r => srv.close(() => r()));
});

// ---------- client scripts ----------
const load = (file: string, extra: Record<string, unknown> = {}) => {
  const ctx: any = { console, URL, Date, Object, ...extra };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8'), ctx);
  return ctx;
};
test('season.js countdown matches the server (Ekb calendar) in days, hours and phases', () => {
  const c = load('season.js');
  const s = c.QSeason;
  const t = ekb(2026, 12, 6, 13, 0);
  assert.deepStrictEqual({ ...s.newYearLeft(t) }, { phase: 'countdown', days: 25, hours: 11 });
  assert.strictEqual(s.newYearShort(t, 'ru'), '25 дн.');
  assert.strictEqual(s.newYearShort(t, 'en'), '25 d');
  assert.strictEqual(s.newYearShort(ekb(2026, 12, 31, 20, 0), 'ru'), '4 ч');
  assert.strictEqual(s.newYearShort(ekb(2027, 1, 3), 'ru'), '\uD83C\uDF89');
  assert.strictEqual(s.newYearShort(ekb(2027, 3, 3), 'ru'), '');
  const server = ny.newYearInfo(t) as any;
  assert.strictEqual(s.newYearLeft(t).days, server.days);
  assert.strictEqual(s.newYearLeft(t).hours, server.hours);
});
test('ux.js: only same-origin GET /api requests get the timeout; others keep the native fetch', async () => {
  const calls: any[] = [];
  const fetchStub = (input: any, init: any) => { calls.push({ input, init }); return Promise.resolve({ ok: true }); };
  class Ctl { signal = { aborted: false }; abort() { this.signal.aborted = true; } }
  const c = load('ux.js', { fetch: fetchStub, AbortController: Ctl, location: { href: 'https://hub.test/app', origin: 'https://hub.test' }, navigator: { onLine: true }, setTimeout, clearTimeout, addEventListener() {} });
  assert.strictEqual(c.QNet.isApiGet('/api/poll'), true);
  assert.strictEqual(c.QNet.isApiGet('/api/poll', { method: 'POST' }), false);
  assert.strictEqual(c.QNet.isApiGet('https://other.test/api/x'), false);
  assert.strictEqual(c.QNet.isApiGet('/static/app.js'), false);
  await c.fetch('/api/poll');
  assert.ok(calls[0].init?.signal, 'GET /api gets an abort signal');
  await c.fetch('/api/vote', { method: 'POST', body: '{}' });
  assert.strictEqual(calls[1].init.signal, undefined, 'POST is never cut');
  await c.fetch('/static/x.png');
  assert.strictEqual(calls[2].init, undefined);
  assert.ok(c.QNet.TEXT.ru.offline && c.QNet.TEXT.en.offline);
});
test('pages load ux.js; ping/uptime formatting', () => {
  for (const f of ['app.html', 'portfolio.html']) assert.match(readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'), /\/static\/ux\.js" defer/);
  assert.strictEqual(cmds.formatUptime(59), '0 мин');
  assert.strictEqual(cmds.formatUptime(3700), '1 ч 1 мин');
  assert.strictEqual(cmds.formatUptime(90_000), '1 д 1 ч');
  assert.match(cmds.pingHtml(true, { uptimeSec: 100, commit: 'abc1234', db: false, telegram: 'full', discord: 'ready', backupAgeH: 40 }), /проблема[\s\S]*40 ч назад ⚠️/);
});
