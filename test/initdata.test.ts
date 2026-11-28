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
