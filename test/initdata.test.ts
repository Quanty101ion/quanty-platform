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
