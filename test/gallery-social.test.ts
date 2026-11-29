import { test, after } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
process.env.DATA_DIR = '/tmp/quanty-test-gallery-social-' + process.pid;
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

const artId = g.recordGalleryArt({
  publishedId: 88001, fileId: 'F-social', url: 'https://t.me/c/1/social', sha: 'sha-social',
  createdAt: 1_800_000_000_000, tags: ['neon'], authorKey: 'tg:111', authorName: 'Quanty',
});

test('reactions are one per emoji per user, toggle off, and do not change likes', async () => {
  assert.equal((await api('POST', `/api/gallery/${artId}/reactions`, { body: { emoji: '🔥' } })).status, 401);
  assert.equal((await api('POST', `/api/gallery/${artId}/reactions`, { user: { id: 77, name: 'Fan' }, body: { emoji: '💩' } })).status, 400);

  const on = await api('POST', `/api/gallery/${artId}/reactions`, { user: { id: 77, name: 'Fan' }, body: { emoji: '🔥' } });
  assert.equal(on.status, 200);
  const fire = on.json.reactions.find((r: any) => r.emoji === '🔥');
  assert.deepEqual(fire, { emoji: '🔥', count: 1, mine: true });
  assert.equal(on.json.reactions.length, g.REACTION_EMOJIS.length);
  assert.deepEqual(on.json.reactions.map((r: any) => r.emoji), [...g.REACTION_EMOJIS]);

  const other = await api('POST', `/api/gallery/${artId}/reactions`, { user: { id: 78, name: 'Bee' }, body: { emoji: '🔥' } });
  assert.equal(other.json.reactions.find((r: any) => r.emoji === '🔥').count, 2);
  assert.equal(other.json.reactions.find((r: any) => r.emoji === '🔥').mine, true);

  const clap = await api('POST', `/api/gallery/${artId}/reactions`, { user: { id: 77, name: 'Fan' }, body: { emoji: '👏' } });
  assert.equal(clap.json.reactions.find((r: any) => r.emoji === '🔥').mine, true);
  assert.equal(clap.json.reactions.find((r: any) => r.emoji === '👏').mine, true);
  assert.equal(clap.json.reactions.find((r: any) => r.emoji === '🔥').count, 2);

  const off = await api('POST', `/api/gallery/${artId}/reactions`, { user: { id: 77, name: 'Fan' }, body: { emoji: '🔥' } });
  assert.equal(off.json.reactions.find((r: any) => r.emoji === '🔥').mine, false);
  assert.equal(off.json.reactions.find((r: any) => r.emoji === '🔥').count, 1);
  assert.equal(off.json.reactions.find((r: any) => r.emoji === '👏').mine, true);

  const again = await api('POST', `/api/gallery/${artId}/reactions`, { user: { id: 77, name: 'Fan' }, body: { emoji: '🔥' } });
  assert.equal(again.json.reactions.find((r: any) => r.emoji === '🔥').count, 2);

  const card = await api('GET', `/api/gallery/${artId}`, { user: { id: 77, name: 'Fan' } });
  assert.equal(card.json.reactions.find((r: any) => r.emoji === '🔥').mine, true);
  assert.equal(card.json.likes, 0);
  const anon = await api('GET', `/api/gallery/${artId}/reactions`);
  assert.equal(anon.json.reactions.every((r: any) => r.mine === false), true);
  assert.equal(anon.json.reactions.find((r: any) => r.emoji === '🔥').count, 2);

  const like = await api('POST', `/api/gallery/${artId}/like`, { user: { id: 77, name: 'Fan' } });
  assert.deepEqual(like.json, { liked: true, likes: 1 });
  const keys = (db.prepare(`SELECT event_key FROM xp_log WHERE user_key = ? AND reason = 'art_reaction'`).all('tg:77') as any[]).map(r => r.event_key).sort();
  assert.deepEqual(keys, [`gallery-react:${artId}:77:🔥`, `gallery-react:${artId}:77:👏`].sort());
});

test('comments: pagination, own delete, owner delete, plain text, limits', async () => {
  const pageArt = g.recordGalleryArt({
    publishedId: 88002, fileId: 'F-c', url: 'https://t.me/c/1/c', sha: 'sha-comments',
    createdAt: 1_800_000_000_100, tags: [], authorKey: 'tg:111',
  });
  const ins = db.prepare('INSERT INTO gallery_comments (art_id, user_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < 25; i++) ins.run(pageArt, 42, 'Ada', 'c' + i, 1_900_000_000_000 + i);
  const p1 = await api('GET', `/api/gallery/${pageArt}/comments?page=1`);
  assert.equal(p1.status, 200);
  assert.equal(p1.json.pageSize, 20);
  assert.equal(p1.json.comments.length, 20);
  assert.equal(p1.json.total, 25);
  assert.equal(p1.json.hasMore, true);
  assert.equal(p1.json.comments[0].text, 'c24');
  assert.equal(p1.json.comments[0].mine, false);
  assert.equal(p1.text.includes('user_id'), false);
  const p2 = await api('GET', `/api/gallery/${pageArt}/comments?page=2`, { user: { id: 42, name: 'Ada' } });
  assert.equal(p2.json.comments.length, 5);
  assert.equal(p2.json.hasMore, false);
  assert.equal(p2.json.comments.every((c: any) => c.mine && c.canDelete), true);
  assert.equal((await api('GET', `/api/gallery/${pageArt}/comments?page=0`)).status, 400);

  const mine = p2.json.comments[0];
  assert.equal((await api('DELETE', `/api/gallery/${pageArt}/comments/${mine.id}`)).status, 401);
  assert.equal((await api('DELETE', `/api/gallery/${pageArt}/comments/${mine.id}`, { user: { id: 99, name: 'Other' } })).status, 403);
  const removed = await api('DELETE', `/api/gallery/${pageArt}/comments/${mine.id}`, { user: { id: 42, name: 'Ada' } });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.ok, true);
  assert.equal(removed.json.total, 24);
  const ownerDel = await api('DELETE', `/api/gallery/${pageArt}/comments/${p1.json.comments[0].id}`, { user: { id: OWNER, name: 'Owner' } });
  assert.equal(ownerDel.status, 200);
  assert.equal(ownerDel.json.total, 23);
  assert.equal((await api('DELETE', `/api/gallery/${pageArt}/comments/999999`, { user: { id: 42, name: 'Ada' } })).status, 404);

  const nasty = '<img src=x onerror=alert(1)>';
  const posted = await api('POST', `/api/gallery/${pageArt}/comments`, { user: { id: 42, name: 'Ada <b>' }, body: { text: '  ' + nasty + '\u200B  ' } });
  assert.equal(posted.status, 200);
  assert.equal(posted.headers.get('content-type')?.includes('application/json'), true);
  assert.equal(posted.json.comment.text, nasty);
  assert.equal(posted.json.comment.author.name.includes('<b>'), true);
  assert.equal(posted.json.total, 24);
  const card = await api('GET', `/api/gallery/${pageArt}`);
  assert.equal(card.json.commentCount, 24);

  assert.equal((await api('POST', `/api/gallery/${pageArt}/comments`, { user: { id: 42, name: 'Ada' }, body: { text: nasty } })).json.code, 'duplicate');
  assert.equal((await api('POST', `/api/gallery/${pageArt}/comments`, { user: { id: 50, name: 'A' }, body: { text: '   ' } })).json.code, 'empty');
  assert.equal((await api('POST', `/api/gallery/${pageArt}/comments`, { user: { id: 50, name: 'A' }, body: { text: 'я'.repeat(501) } })).json.code, 'too_long');
  assert.equal((await api('POST', `/api/gallery/${pageArt}/comments`, { user: { id: 50, name: 'A' }, body: { text: 'я'.repeat(500) } })).status, 200);
  assert.equal((await api('POST', `/api/gallery/${pageArt}/comments`, { user: { id: 50, name: 'A' }, body: { text: 'see https://a.test https://b.test https://c.test https://d.test' } })).json.code, 'links');
  assert.equal((await api('POST', `/api/gallery/${pageArt}/comments`, { user: { id: 50, name: 'A' }, body: { text: 'bad\u0001text' } })).json.code, 'bad_chars');
  assert.equal((await api('POST', `/api/gallery/${pageArt}/comments`)).status, 401);
  assert.equal((await api('POST', `/api/gallery/${pageArt}/comments`, { user: { id: 50, name: 'A' }, raw: '{' })).status, 400);

  g._resetCaches();
  const limited = g.recordGalleryArt({
    publishedId: 88003, fileId: 'F-r', url: 'https://t.me/c/1/r', sha: 'sha-rate',
    createdAt: 1_800_000_000_200, tags: [], authorKey: '',
  });
  let last: any = null;
  for (let i = 0; i < g.SOCIAL_LIMITS.comment.burst + 1; i++) {
    last = await api('POST', `/api/gallery/${limited}/comments`, { user: { id: 880, name: 'Spam' }, body: { text: 'n' + i } });
  }
  assert.equal(last.status, 429);
  assert.equal(last.json.code, 'rate');
  assert.ok(Number(last.headers.get('retry-after')) >= 1);
  const ownerOk = await api('POST', `/api/gallery/${limited}/comments`, { user: { id: OWNER, name: 'Owner' }, body: { text: 'owner note' } });
  assert.equal(ownerOk.status, 200);

  for (let i = 0; i < g.COMMENT_PER_ART; i++) ins.run(limited, 881, 'Cap', 'cap' + i, 2_000_000_000_000 + i);
  const capped = await api('POST', `/api/gallery/${limited}/comments`, { user: { id: 881, name: 'Cap' }, body: { text: 'one more' } });
  assert.equal(capped.status, 429);
  assert.equal(capped.json.code, 'cap');

  const hidden = g.recordGalleryArt({
    publishedId: 88004, fileId: 'F-h', url: 'https://t.me/c/1/h', sha: 'sha-hidden-social',
    createdAt: 1_800_000_000_300, tags: [], authorKey: '',
  });
  assert.equal((await api('DELETE', `/api/gallery/${hidden}`, { user: { id: OWNER, name: 'Owner' } })).status, 200);
  assert.equal((await api('POST', `/api/gallery/${hidden}/reactions`, { user: { id: 77, name: 'Fan' }, body: { emoji: '✨' } })).status, 404);
  assert.equal((await api('GET', `/api/gallery/${hidden}/comments`)).status, 404);
});

test('Mini App reaction set matches the server', () => {
  const js = readFileSync(new URL('../public/gallery.js', import.meta.url), 'utf8');
  for (const e of g.REACTION_EMOJIS) assert.ok(js.includes("'" + e + "'"), e);
  assert.match(js, /p\.textContent = c\.text/);
  assert.match(js, /name\.textContent = c\.author/);
});
