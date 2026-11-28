import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-rl-' + process.pid;
process.env.RATE_LIMIT_BURST_MAX = '2';
process.env.RATE_LIMIT_BURST_WINDOW_MS = '10000';
process.env.RATE_LIMIT_USER_PER_MIN = '5';
process.env.RATE_LIMIT_CHAT_PER_MIN = '5';
process.env.RATE_LIMIT_DUP_WINDOW_MS = '5000';
process.env.RATE_LIMIT_NOTICE_COOLDOWN_MS = '20000';
process.env.RATE_LIMIT_IP_PER_MIN = '2';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '10';
process.env.RATE_LIMIT_UPDATE_TTL_MS = '60000';

const rl = await import('../src/ratelimit.ts');
const T = 1_700_000_000_000;

test('burst then one notice, then silence until the cooldown', () => {
  rl.resetLimits();
  assert.strictEqual(rl.checkBot('tg', '1', 'c', '/a', T).ok, true);
  assert.strictEqual(rl.checkBot('tg', '1', 'c', '/b', T).ok, true);
  const third = rl.checkBot('tg', '1', 'c', '/c', T);
  assert.strictEqual(third.ok, false);
  if (!third.ok) assert.strictEqual(third.notify, true);
  const fourth = rl.checkBot('tg', '1', 'c', '/d', T + 10);
  assert.strictEqual(fourth.ok, false);
  if (!fourth.ok) assert.strictEqual(fourth.notify, false);
});

test('identical command inside the window is dropped quietly and does not burn the burst', () => {
  rl.resetLimits();
  process.env.RATE_LIMIT_BURST_MAX = '2';
  assert.strictEqual(rl.checkBot('tg', '9', 'c', '/vote', T).ok, true);
  const dup = rl.checkBot('tg', '9', 'c', '/vote', T + 100);
  assert.strictEqual(dup.ok, false);
  if (!dup.ok) assert.strictEqual(dup.notify, false);
  assert.strictEqual(rl.checkBot('tg', '9', 'c', '/start', T + 200).ok, true);
});

test('per-chat limit counts every user; per-user limit is separate', () => {
  rl.resetLimits();
  process.env.RATE_LIMIT_BURST_MAX = '100';
  process.env.RATE_LIMIT_USER_PER_MIN = '100';
  process.env.RATE_LIMIT_CHAT_PER_MIN = '2';
  assert.strictEqual(rl.checkBot('tg', '1', 'room', '/a', T).ok, true);
  assert.strictEqual(rl.checkBot('tg', '2', 'room', '/b', T).ok, true);
  assert.strictEqual(rl.checkBot('tg', '3', 'room', '/c', T).ok, false);
  assert.strictEqual(rl.checkBot('tg', '3', 'other', '/c', T).ok, true);

  rl.resetLimits();
  process.env.RATE_LIMIT_CHAT_PER_MIN = '100';
  process.env.RATE_LIMIT_USER_PER_MIN = '2';
  assert.strictEqual(rl.checkBot('dc', '7', 'c', 'vote:', T).ok, true);
  assert.strictEqual(rl.checkBot('dc', '7', 'c', 'idea:x', T).ok, true);
  assert.strictEqual(rl.checkBot('dc', '7', 'c', 'stats:', T).ok, false);
  assert.strictEqual(rl.checkBot('dc', '8', 'c', 'stats:', T).ok, true);
});

test('http limits are per IP', () => {
  rl.resetLimits();
  process.env.RATE_LIMIT_IP_PER_MIN = '2';
  process.env.RATE_LIMIT_HTTP_BURST_MAX = '100';
  assert.strictEqual(rl.checkHttp('1.1.1.1', null, T).ok, true);
  assert.strictEqual(rl.checkHttp('1.1.1.1', null, T).ok, true);
  const denied = rl.checkHttp('1.1.1.1', null, T);
  assert.strictEqual(denied.ok, false);
  if (!denied.ok) assert.ok(denied.retryAfterSec >= 1);
  assert.strictEqual(rl.checkHttp('8.8.8.8', null, T).ok, true);
});

test('update ids are ignored only inside the ttl', () => {
  rl.resetLimits();
  assert.strictEqual(rl.duplicateUpdate('tg:5', T), false);
  assert.strictEqual(rl.duplicateUpdate('tg:5', T + 1000), true);
  assert.strictEqual(rl.duplicateUpdate('tg:5', T + 60_000), false);
  assert.strictEqual(rl.duplicateUpdate(undefined, T), false);
});
