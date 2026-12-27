import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopMonitor } from '../src/desktop-monitor.ts';

const token = 'K_-' + 'H'.repeat(40);
const env = { QH_DESKTOP_MONITOR_TOKEN: token };
const url = new URL('https://test.invalid/api/desktop/metrics');
const auth = ['Bearer ' + token];
const example = {
  uptimeSec: 821,
  startedAt: '2026-12-27T11:00:00.000Z',
  memory: { rssMb: 517, limitMb: 450 },
  telegram: { mode: 'full', lastUpdateAt: '2026-12-27T11:12:07.003Z' },
  discord: { configured: true, state: 'ready' },
  alerts: { enabled: true },
};

test('a single valid GET emits only the approved fields and a fresh UTC time', () => {
  let reads = 0;
  const then = Date.now();
  const result = desktopMonitor('GET', url, auth, () => {
    reads++;
    return {
      ...example, capturedAt: 'stale', db: { bytes: 42 }, token,
      get backup() { throw Error('backup details must never be read'); },
      publish: { recent: [{ message: 'private text' }] },
      telegram: { ...example.telegram, lastError: token, delivery: { count: 123 } },
      discord: { ...example.discord, lastError: 'private' },
      alerts: { ...example.alerts, sentInWindow: 4 },
      memory: { ...example.memory, extra: 3 },
    };
  }, env);
  assert.equal(reads, 1);
  assert.equal(result.code, 200);
  const { capturedAt } = result.body as {capturedAt: string};
  assert.equal(new Date(capturedAt).toISOString(), capturedAt);
  assert.ok(Date.parse(capturedAt) >= then && Date.parse(capturedAt) <= Date.now());
  assert.deepEqual(result.body, { ...example, capturedAt });
});

test('default off, bad configuration and privilege collisions never call metrics', () => {
  let reads = 0;
  const source = () => { reads++; return example; };
  for (const value of [undefined, '', 'k'.repeat(42), 'k'.repeat(129), token+' ', token+'=', token+'\n']) {
    const disabled = desktopMonitor('GET', url, auth, source, { QH_DESKTOP_MONITOR_TOKEN: value });
    assert.equal(disabled.code, 404);
  }
  for (const name of ['ADMIN_TOKEN', 'LAPTOP_KEY', 'PUBLISH_KEY', 'QH_GROK_READ_TOKEN',
    'QH_CHATGPT_READ_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'DISCORD_BOT_TOKEN', 'VK_GROUP_TOKEN',
    'BACKUP_S3_SECRET_ACCESS_KEY', 'QH_READ_TOKEN', 'BACKUP_S3_ACCESS_KEY_ID']) {
    assert.equal(desktopMonitor('GET', url, auth, source, { ...env, [name]: token }).code, 404, name);
  }
  assert.equal(reads, 0);
});

test('wrong key, repeated credentials, alternate routes, queries and writes are rejected before collection', () => {
  let reads = 0;
  const source = () => { reads++; return example; };
  const admin = 'A'.repeat(43);
  for (const header of [undefined, [], [...auth,...auth], ['Basic '+token], [token], ['Bearer '+admin],
    ['Bearer '+token.toLowerCase()], ['Bearer '+token+' '], ['Bearer '+token+', '+token]]) {
    assert.equal(desktopMonitor('GET', url, header, source, {...env, ADMIN_TOKEN: admin}).code, 401);
  }
  for (const method of ['HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
    assert.equal(desktopMonitor(method, url, auth, source, env).code, 405);
  }
  assert.equal(desktopMonitor('GET', new URL('?detail=1',url), auth, source, env).code, 400);
  assert.equal(desktopMonitor('GET', new URL('/api/admin/metrics',url), auth, source, env).code, 404);
  assert.equal(reads, 0);
});

test('source failures and malformed data produce a generic response without a partial snapshot', () => {
  for (const value of [null, {...example, uptimeSec: -1}, {...example, uptimeSec: 4.2},
    {...example, startedAt: '2026-02-30T00:00:00.000Z'}, {...example, startedAt: token},
    {...example, memory: {rssMb: Infinity,limitMb: 450}}, {...example, memory: {rssMb: 100, limitMb: 0}},
    {...example, telegram: {mode: token, lastUpdateAt: null}}, {...example, telegram: {mode:'off'}},
    {...example, discord: {configured: 'yes', state:'ready'}}, {...example, discord: {configured: true, state: token}},
    {...example, alerts: {enabled: 1}}]) {
    assert.deepEqual(desktopMonitor('GET',url,auth,()=>value,env), {code:503,body:{error:'metrics unavailable'}});
  }
  const failed = desktopMonitor('GET',url,auth,()=>{throw Error(token)},env);
  assert.deepEqual(failed, {code:503,body:{error:'metrics unavailable'}});
});

test('null last update, disabled alerts and all documented service modes survive filtering', () => {
  const key = 'z'.repeat(128);
  for (const mode of ['full','webhook-reply','off']) for (const state of ['starting','ready','disconnected','error','disabled']) {
    const sample = {...example, telegram:{mode,lastUpdateAt:null}, discord:{configured:state!=='disabled',state}, alerts:{enabled:false}};
    const result = desktopMonitor('GET',url,['bearer '+key],()=>sample,{QH_DESKTOP_MONITOR_TOKEN:key});
    assert.equal(result.code,200);
    assert.deepEqual(result.body,{...sample,capturedAt:(result.body as {capturedAt:string}).capturedAt});
  }
});
