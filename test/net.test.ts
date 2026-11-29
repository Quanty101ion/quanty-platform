import { test } from 'node:test';
import assert from 'node:assert';
import { readFile } from 'node:fs/promises';

process.env.DATA_DIR = '/tmp/quanty-test-net-' + process.pid;

const net = await import('../src/net.ts');

test('private and mapped addresses are blocked, public ones are not', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '100.127.255.254', '224.0.0.1', '240.0.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1', '198.18.0.1', '::1', '::', 'fd00::1', 'fe80::1', 'ff02::1', '2001:db8::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:10.1.2.3', '::ffff:100.64.0.1', '::ffff:7f00:1', '::ffff:a00:1']) {
    assert.strictEqual(net.isPrivateAddress(ip), true, ip);
  }
  assert.strictEqual(net.isPrivateAddress('8.8.8.8'), false);
  assert.strictEqual(net.isPrivateAddress('1.1.1.1'), false);
  assert.strictEqual(net.isPrivateAddress('::ffff:8.8.8.8'), false);
  assert.strictEqual(net.isPrivateAddress('::ffff:808:808'), false);
  assert.strictEqual(net.blockedHost('localhost'), true);
  assert.strictEqual(net.blockedHost('metadata.google.internal'), true);
  assert.strictEqual(net.blockedHost('[::1]'), true);
  assert.strictEqual(net.blockedHost('2130706433'), true);
  assert.strictEqual(net.blockedHost('0x7f000001'), true);
  assert.strictEqual(net.blockedHost('cdn.example.com'), false);
});

test('redirects are re-checked: private, loopback and non-https targets are refused', () => {
  const from = new URL('https://cdn.example/a.jpg');
  assert.strictEqual(net.resolveRedirect(from, 'https://169.254.169.254/latest'), null);
  assert.strictEqual(net.resolveRedirect(from, 'https://127.0.0.1/x'), null);
  assert.strictEqual(net.resolveRedirect(from, 'https://[::1]/x'), null);
  assert.strictEqual(net.resolveRedirect(from, 'https://100.64.1.1/x'), null);
  assert.strictEqual(net.resolveRedirect(from, 'http://cdn.example/b'), null);
  assert.strictEqual(net.resolveRedirect(from, 'https://user:pass@cdn.example/b'), null);
  assert.strictEqual(net.resolveRedirect(from, 'https://cdn.example:8443/b'), null);
  assert.strictEqual(net.resolveRedirect(from, '/b.jpg')?.href, 'https://cdn.example/b.jpg');
  assert.strictEqual(net.resolveRedirect(from, 'https://images.example/b.jpg')?.href, 'https://images.example/b.jpg');
  assert.strictEqual(net.choosePublicAddress([]), null);
  assert.strictEqual(net.choosePublicAddress([{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]), null);
  assert.deepStrictEqual(net.choosePublicAddress([{ address: '8.8.8.8', family: 4 }]), { address: '8.8.8.8', family: 4 });
});

test('readLimited enforces the cap', async () => {
  async function* ok() { yield Buffer.from('hello'); yield Buffer.from('!'); }
  assert.strictEqual((await net.readLimited(ok(), 10)).toString(), 'hello!');
  async function* big() { yield Buffer.alloc(4); yield Buffer.alloc(4); }
  await assert.rejects(() => net.readLimited(big(), 6), (e: any) => e.statusCode === 413);
});

test('redact strips bot tokens from log text', () => {
  const prev = process.env.TELEGRAM_BOT_TOKEN;
  process.env.TELEGRAM_BOT_TOKEN = '123456:ABCDEF_test_token';
  try {
    const out = net.redact('fetch https://api.telegram.org/bot123456:ABCDEF_test_token/getMe failed');
    assert.ok(!out.includes('ABCDEF'));
    assert.ok(out.includes('[redacted]'));
  } finally {
    if (prev == null) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = prev;
  }
});

test('connect errors and timeouts are retryable; other errors are not', () => {
  const timeout = new Error('The operation was aborted due to timeout');
  timeout.name = 'TimeoutError';
  assert.strictEqual(net.retryableConnectError(timeout), true);
  const wrapped = new TypeError('fetch failed');
  (wrapped as any).cause = { errors: [{ code: 'ETIMEDOUT' }] };
  assert.strictEqual(net.retryableConnectError(wrapped), true);
  assert.strictEqual(net.retryableConnectError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), true);
  assert.strictEqual(net.retryableConnectError(new Error('connect ETIMEDOUT 1.2.3.4:443')), true);
  assert.strictEqual(net.retryableConnectError(new Error('nope')), false);
  assert.strictEqual(net.retryableConnectError(Object.assign(new Error('reset'), { code: 'ECONNRESET' })), false);
  assert.strictEqual(net.errorCode(wrapped), 'ETIMEDOUT');
});

test('retry delay keeps the 1.5s base and adds jitter', () => {
  const prev = process.env.NET_RETRY_BASE_MS;
  delete process.env.NET_RETRY_BASE_MS;
  try {
    for (let i = 0; i < 20; i++) {
      const d = net.retryDelayMs(0);
      assert.ok(d >= 1500 && d < 2100, String(d));
      const d2 = net.retryDelayMs(1);
      assert.ok(d2 >= 3000 && d2 < 3600, String(d2));
    }
  } finally { if (prev != null) process.env.NET_RETRY_BASE_MS = prev; }
});

test('remote image fetch refuses private, local and non-https targets', async () => {
  for (const raw of ['https://127.0.0.1/a.jpg', 'https://[::1]/a', 'https://localhost/a', 'https://metadata.google.internal/a', 'https://169.254.169.254/', 'https://100.64.0.1/a', 'https://2130706433/a', 'https://1.1.1.1:8443/a', 'http://example.com/a']) {
    const got = await net.fetchPublicHttps(new URL(raw), 1000);
    assert.strictEqual(got.ok, false, raw);
    assert.ok(got.ok === false && (got.error === 'Адрес недоступен' || got.error === 'Только https-ссылки'), raw + ' ' + (got.ok ? '' : got.error));
  }
});

test('production start command is node itself', async () => {
  const docker = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  const railway = await readFile(new URL('../railway.json', import.meta.url), 'utf8');
  assert.match(docker, /CMD \["node", "--disable-warning=ExperimentalWarning", "src\/server\.ts"\]/);
  assert.doesNotMatch(docker, /CMD \[.npm/);
  assert.match(docker, /RUN npm ci --omit=dev/);
  assert.match(railway, /node --disable-warning=ExperimentalWarning src\/server\.ts/);
});

test('railway.json: SIGTERM→SIGKILL window (deploy.drainingSeconds) covers the in-process drain', async () => {
  const railway = JSON.parse(await readFile(new URL('../railway.json', import.meta.url), 'utf8'));
  assert.strictEqual(railway.deploy.drainingSeconds, 20);
  const drainMs = 12_000; // SHUTDOWN_DRAIN_MS default in server.ts
  assert.ok(drainMs + 1_000 < railway.deploy.drainingSeconds * 1000);
});

test('safeConnectError: only "connection never opened" codes; timeoutError: ETIMEDOUT and attempt timeouts', () => {
  const withCause = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
  for (const c of ['ECONNREFUSED', 'ENETUNREACH', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']) {
    assert.strictEqual(net.safeConnectError(withCause(c)), true, c);
    assert.strictEqual(net.timeoutError(withCause(c)), false, c);
  }
  assert.strictEqual(net.safeConnectError(withCause('ETIMEDOUT')), false);
  assert.strictEqual(net.timeoutError(withCause('ETIMEDOUT')), true);
  const abort = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  assert.strictEqual(net.safeConnectError(abort), false);
  assert.strictEqual(net.timeoutError(abort), true);
  assert.strictEqual(net.safeConnectError(withCause('ECONNRESET')), false);
  assert.strictEqual(net.timeoutError(withCause('ECONNRESET')), false);
});

test('clientIp: X-Real-IP (Railway edge), never the last X-Forwarded-For hop; socket peer as fallback', () => {
  assert.strictEqual(net.clientIp({ 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '1.2.3.4, 100.64.0.2' } as any, '100.64.0.2'), '203.0.113.7');
  assert.strictEqual(net.clientIp({ 'x-real-ip': ' 2001:db8::1 ' }, '10.0.0.1'), '2001:db8::1');
  assert.strictEqual(net.clientIp({ 'x-forwarded-for': '1.2.3.4, 100.64.0.2' } as any, '100.64.0.2'), '100.64.0.2');
  assert.strictEqual(net.clientIp({ 'x-real-ip': 'not-an-ip' }, '127.0.0.1'), '127.0.0.1');
  assert.strictEqual(net.clientIp({}, undefined), 'unknown');
});

test('redact masks any secret-looking env value and bare bot tokens', () => {
  const env = { MY_API_KEY: 'k-1234567890', SOME_SECRET: 'shh-secret-1', PUBLIC_URL: 'https://example.org', SHORT_TOKEN: 'abc' } as NodeJS.ProcessEnv;
  const out = net.redact('k-1234567890 shh-secret-1 https://example.org abc 1234567:AAbbccddeeffgghhiijjkkllmmnnooppq', env);
  assert.doesNotMatch(out, /k-1234567890|shh-secret-1|AAbbccdd/);
  assert.match(out, /https:\/\/example\.org/);
  assert.match(out, / abc /);
  assert.strictEqual(net.errText(new Error('a\n  b')), 'a b');
});

test('launch: Dockerfile CMD, railway.json startCommand and npm start are the same node command', async () => {
  const docker = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  const railway = JSON.parse(await readFile(new URL('../railway.json', import.meta.url), 'utf8'));
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const cmd = JSON.parse(/^CMD (\[.*\])$/m.exec(docker)![1]).join(' ');
  assert.strictEqual(railway.build.builder, 'DOCKERFILE');
  assert.strictEqual(railway.deploy.startCommand, cmd);
  assert.strictEqual(pkg.scripts.start, cmd);
  assert.match(docker, /^STOPSIGNAL SIGTERM$/m);
  assert.doesNotMatch(cmd, /npm|yarn|pnpm|sh -c/);
});

test('safeConnectError: ETIMEDOUT during connect (Happy Eyeballs) never reached the server', () => {
  const inner = Object.assign(new Error('connect ETIMEDOUT 149.154.166.110:443'), { code: 'ETIMEDOUT', syscall: 'connect' });
  const agg = Object.assign(new AggregateError([inner], ''), { code: 'ETIMEDOUT' });
  const err = Object.assign(new TypeError('fetch failed'), { cause: agg });
  assert.strictEqual(net.safeConnectError(err), true);
  const readTimeout = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT', syscall: 'read' }) });
  assert.strictEqual(net.safeConnectError(readTimeout), false);
});
