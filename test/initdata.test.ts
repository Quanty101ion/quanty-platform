import { test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.DATA_DIR = '/tmp/quanty-test-' + process.pid;
const { verifyInitData } = await import('../src/telegram.ts');

function sign(fields: Record<string, string>) {
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(dc).digest('hex') }).toString();
}
test('valid initData accepted', () => {
  const s = sign({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 42, first_name: 'Q' }) });
  assert.deepStrictEqual(verifyInitData(s), { id: 42, name: 'Q' });
});
test('https photo_url is returned and other photo urls are dropped', () => {
  const now = String(Math.floor(Date.now() / 1000));
  const ok = sign({ auth_date: now, user: JSON.stringify({ id: 42, first_name: 'Q', photo_url: 'https://t.me/i/userpic/320/abc.jpg' }) });
  assert.deepStrictEqual(verifyInitData(ok), { id: 42, name: 'Q', photoUrl: 'https://t.me/i/userpic/320/abc.jpg' });
  const http = sign({ auth_date: now, user: JSON.stringify({ id: 42, first_name: 'Q', photo_url: 'http://evil.test/a.jpg' }) });
  assert.deepStrictEqual(verifyInitData(http), { id: 42, name: 'Q' });
  const creds = sign({ auth_date: now, user: JSON.stringify({ id: 42, first_name: 'Q', photo_url: 'https://user:pass@t.me/a.jpg' }) });
  assert.deepStrictEqual(verifyInitData(creds), { id: 42, name: 'Q' });
});
test('tampered initData rejected', () => {
  const s = sign({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 42, first_name: 'Q' }) });
  assert.strictEqual(verifyInitData(s.replace('42', '43')), null);
});
test('expired initData rejected', () => {
  assert.strictEqual(verifyInitData(sign({ auth_date: '1000', user: JSON.stringify({ id: 1 }) })), null);
});
test('future auth_date rejected', () => {
  const future = String(Math.floor(Date.now() / 1000) + 3600);
  assert.strictEqual(verifyInitData(sign({ auth_date: future, user: JSON.stringify({ id: 1, first_name: 'Q' }) })), null);
});
test('hash of a different length does not throw', () => {
  const s = sign({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 1, first_name: 'Q' }) });
  assert.strictEqual(verifyInitData(s.replace(/hash=[^&]+/, 'hash=ab')), null);
});
test('future initData and non-integer user id are rejected', () => {
  const future = String(Math.floor(Date.now() / 1000) + 3600);
  assert.strictEqual(verifyInitData(sign({ auth_date: future, user: JSON.stringify({ id: 1, first_name: 'Q' }) })), null);
  assert.strictEqual(verifyInitData(sign({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 1.5, first_name: 'Q' }) })), null);
  assert.strictEqual(verifyInitData(sign({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 'nope', first_name: 'Q' }) })), null);
});
test('malformed hash does not throw', () => {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 1, first_name: 'Q' }) };
  const raw = new URLSearchParams({ ...fields, hash: 'é'.repeat(64) }).toString();
  assert.strictEqual(verifyInitData(raw), null);
});
test('empty TELEGRAM_BOT_TOKEN warns without naming other variables', async () => {
  const { warnMissingBotToken } = await import('../src/telegram.ts');
  const prev = process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_BOT_TOKEN;
  const lines: string[] = [];
  const orig = console.warn;
  console.warn = (m?: unknown) => { lines.push(String(m ?? '')); };
  try { warnMissingBotToken(); }
  finally { console.warn = orig; if (prev != null) process.env.TELEGRAM_BOT_TOKEN = prev; }
  assert.ok(lines.some(l => l.includes('TELEGRAM_BOT_TOKEN is empty')));
  assert.ok(lines.every(l => !l.includes('TELEGRAM_BOT TOKEN')));
});

test('Ed25519 signature path (no token)', async () => {
  const { generateKeyPairSync, sign: edSign } = await import('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
  const { execFileSync } = await import('node:child_process');
  const fields: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 7, first_name: 'E' }) };
  const dc = '999:WebAppData\n' + Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const sig = edSign(null, Buffer.from(dc), privateKey).toString('base64url');
  const good = new URLSearchParams({ ...fields, hash: 'x', signature: sig }).toString();
  const bad = good.replace('%22id%22%3A7', '%22id%22%3A8');
  const code = `const { verifyInitData } = await import('./src/telegram.ts'); console.log(JSON.stringify([verifyInitData(process.argv[1]), verifyInitData(process.argv[2])]));`;
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code, good, bad], {
    env: { PATH: process.env.PATH, TELEGRAM_BOT_ID: '999', TELEGRAM_PUBKEY_HEX: raw, DATA_DIR: '/tmp/quanty-test-ed' }, encoding: 'utf8' });
  assert.deepStrictEqual(JSON.parse(out), [{ id: 7, name: 'E' }, null]);
});
