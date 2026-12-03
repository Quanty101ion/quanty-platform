import { test, after } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
process.env.DATA_DIR = '/tmp/quanty-test-gallery-tags-' + process.pid;
process.env.TELEGRAM_BOT_ID = '123';
process.env.TELEGRAM_PUBKEY_HEX = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
process.env.PORT = '0';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '10000';
process.env.RATE_LIMIT_IP_PER_MIN = '100000';
process.env.RATE_LIMIT_HTTP_USER_PER_MIN = '100000';
process.env.OWNER_TELEGRAM_ID = '6346641244';
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.DISCORD_BOT_TOKEN;
delete process.env.GALLERY_ART_OF_DAY_POST;

const g = await import('../src/gallery.ts');
await import('../src/publish.ts');
const { db } = await import('../src/db.ts');
const { server } = await import('../src/server.ts');

await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const addr = server.address();
const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
after(() => new Promise<void>(r => server.close(() => r())));

const OWNER = 6346641244;

function sign(user: { id: number; name: string }, authDate = Math.floor(Date.now() / 1000)) {
  const fields: Record<string, string> = { auth_date: String(authDate), user: JSON.stringify({ id: user.id, first_name: user.name }) };
  const dc = '123:WebAppData\n' + Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const signature = edSign(null, Buffer.from(dc), privateKey).toString('base64url');
  return new URLSearchParams({ ...fields, signature }).toString();
}
async function api(method: string, path: string, opts: { user?: { id: number; name: string }; body?: unknown; raw?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.user) headers['x-telegram-init-data'] = sign(opts.user);
  let body: string | undefined;
  if (opts.raw != null) { headers['content-type'] = 'application/json'; body = opts.raw; }
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body); }
  const res = await fetch(base + path, { method, headers, body });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json, text, headers: res.headers };
}

const T0 = 1_800_000_000_000;
const mk = (n: number, tags: string[], title = '', caption = '') => g.recordGalleryArt({
  publishedId: 91000 + n, fileId: 'F-' + n, url: 'https://t.me/c/1/' + n, sha: 'sha-tags-' + n, createdAt: T0 + n * 1000, tags, authorKey: 'tg:111', title, caption,
});
const fox = mk(1, ['fox', 'winter', 'garland'], 'Лиса у ёлки');
const wolf = mk(2, ['wolf', 'autumn']);
const raccoon = mk(3, ['raccoon', 'bath', 'newyear'], '', 'Енот в ванне 100%');
const plain = mk(4, ['neon']);
const U = { id: 77, name: 'Fan' };
const ids = (r: any) => r.json.arts.map((a: any) => a.id).sort((a: number, b: number) => a - b);

test('tags carry group and RU/EN label; unknown tags are themes', async () => {
  const r = await api('GET', '/api/gallery/tags');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.groups, ['species', 'season', 'theme']);
  const by = Object.fromEntries(r.json.tags.map((t: any) => [t.tag, t]));
  assert.equal(by.fox.group, 'species'); assert.deepEqual(by.fox.label, { ru: 'лиса', en: 'fox' });
  assert.equal(by.winter.group, 'season');
  assert.equal(by.neon.group, 'theme'); assert.deepEqual(by.neon.label, { ru: 'неон', en: 'neon' });
  assert.equal(by.garland.group, 'theme');
  assert.ok(by.fox.count >= 1);
});

test('group filter: species, season, theme', async () => {
  assert.deepEqual(ids(await api('GET', '/api/gallery?group=species')), [fox, wolf, raccoon].sort((a, b) => a - b));
  assert.deepEqual(ids(await api('GET', '/api/gallery?group=season')), [fox, wolf, raccoon].sort((a, b) => a - b));
  assert.deepEqual(ids(await api('GET', '/api/gallery?group=theme')), [fox, raccoon, plain].sort((a, b) => a - b));
  assert.equal((await api('GET', '/api/gallery?group=nope')).status, 400);
  assert.deepEqual(ids(await api('GET', '/api/gallery?group=season&tag=winter')), [fox]);
});

test('search: tag, RU label, title, caption; LIKE wildcards are literal; no match is empty', async () => {
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=fox')), [fox]);
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=' + encodeURIComponent('лис'))), [fox]); // label and title
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=' + encodeURIComponent('ЕНОТ'))), [raccoon]);
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=' + encodeURIComponent('новый год'))), [raccoon]);
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=' + encodeURIComponent('100%'))), [raccoon]);
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=' + encodeURIComponent('%'))), [raccoon]);
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=' + encodeURIComponent('_'))), []);
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=zzzz')), []);
  assert.equal((await api('GET', '/api/gallery?q=' + 'x'.repeat(500))).status, 200); // cut, not an error
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=winter&group=species')), [fox]);
});

test('favorites: per user, need initData, hidden arts refused, filter and flag', async () => {
  assert.equal((await api('POST', `/api/gallery/${fox}/favorite`)).status, 401);
  assert.equal((await api('GET', '/api/gallery?fav=1')).status, 401);
  assert.equal((await api('POST', `/api/gallery/99999/favorite`, { user: U })).status, 404);
  assert.equal((await api('PATCH', `/api/gallery/${fox}/favorite`, { user: U })).status, 405);
  const on = await api('POST', `/api/gallery/${fox}/favorite`, { user: U });
  assert.deepEqual(on.json, { favorite: true, count: 1 });
  assert.deepEqual((await api('POST', `/api/gallery/${fox}/favorite`, { user: U })).json, { favorite: true, count: 1 }); // idempotent
  await api('POST', `/api/gallery/${wolf}/favorite`, { user: U });
  assert.deepEqual(ids(await api('GET', '/api/gallery?fav=1', { user: U })), [fox, wolf]);
  assert.deepEqual(ids(await api('GET', '/api/gallery?fav=1&q=wolf', { user: U })), [wolf]);
  assert.deepEqual(ids(await api('GET', '/api/gallery?fav=1', { user: { id: 78, name: 'Other' } })), []);
  const list = await api('GET', '/api/gallery', { user: U });
  assert.equal(list.json.arts.find((a: any) => a.id === fox).favorite, true);
  assert.equal(list.json.arts.find((a: any) => a.id === plain).favorite, false);
  assert.equal((await api('GET', '/api/gallery')).json.arts.find((a: any) => a.id === fox).favorite, false);
  assert.equal((await api('GET', `/api/gallery/${fox}`, { user: U })).json.favorite, true);
  assert.deepEqual((await api('DELETE', `/api/gallery/${wolf}/favorite`, { user: U })).json, { favorite: false, count: 1 });
  db.prepare('UPDATE gallery_arts SET hidden = 1 WHERE id = ?').run(wolf);
  assert.equal((await api('POST', `/api/gallery/${wolf}/favorite`, { user: U })).status, 404);
  db.prepare('UPDATE gallery_arts SET hidden = 0 WHERE id = ?').run(wolf);
});

test('setting tags: owner only, normalised, max 8, invalid refused', async () => {
  assert.equal((await api('PUT', `/api/gallery/${plain}/tags`, { body: { tags: ['fox'] } })).status, 403);
  assert.equal((await api('PUT', `/api/gallery/${plain}/tags`, { user: U, body: { tags: ['fox'] } })).status, 403);
  assert.equal((await api('PUT', `/api/gallery/${plain}/tags`, { user: { id: OWNER, name: 'Q' }, body: { tags: ['bad tag!'] } })).status, 400);
  assert.equal((await api('PUT', `/api/gallery/${plain}/tags`, { user: { id: OWNER, name: 'Q' }, body: { tags: Array.from({ length: 9 }, (_, i) => 't' + i) } })).status, 400);
  const ok = await api('PUT', `/api/gallery/${plain}/tags`, { user: { id: OWNER, name: 'Q' }, body: { tags: ['#Hare', 'spring', 'hare'] } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.tags, ['hare', 'spring']);
  assert.deepEqual(ids(await api('GET', '/api/gallery?q=' + encodeURIComponent('заяц'))), [plain]);
  assert.equal((await api('PUT', `/api/gallery/99999/tags`, { user: { id: OWNER, name: 'Q' }, body: { tags: [] } })).status, 404);
  assert.equal((await api('POST', `/api/gallery/${plain}/tags`, { user: { id: OWNER, name: 'Q' }, body: { tags: [] } })).status, 405);
});
