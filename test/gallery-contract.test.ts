import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';

// Front (public/gallery.js) against the live backend handler (src/gallery.ts). Each lives on its own
// branch; this test only runs where both exist (the merged tree) and is skipped otherwise.
const backend = new URL('../src/gallery.ts', import.meta.url);
const front = new URL('../public/gallery.js', import.meta.url);
const both = existsSync(backend) && existsSync(front);

test('Mini App normalizers accept what the live handleGallery returns', { skip: both ? false : 'needs src/gallery.ts and public/gallery.js (merged tree)' }, async () => {
  process.env.DATA_DIR = '/tmp/quanty-test-gallery-contract-' + process.pid;
  process.env.OWNER_TELEGRAM_ID = '6346641244';
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.DISCORD_BOT_TOKEN;
  delete process.env.GALLERY_ART_OF_DAY_POST;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('network blocked in contract test'); }) as typeof fetch;
  try {
    await import('../src/publish.ts'); // runs migrations (gallery tables are v3)
    const g: any = await import(backend.href);
    const sandbox: any = {};
    new Function('module', 'g', readFileSync(front, 'utf8').replace(/\}\)\(typeof window.*$/s, '})(g);'))({ exports: {} }, sandbox);
    const G = sandbox.Gallery;
    const t0 = Date.parse('2026-11-28T12:00:00Z');
    for (let i = 0; i < 23; i++) {
      g.recordGalleryArt({ publishedId: 9000 + i, fileId: 'F' + i, thumbFileId: 'T' + i, url: 'https://t.me/c/1/' + i,
        sha: 'contract-' + i, createdAt: t0 + i * 1000, tags: i % 2 ? ['neon'] : ['space'], authorKey: '' });
    }
    g.recordGalleryArt({ publishedId: 9100, fileId: '', url: 'https://t.me/c/1/x', sha: 'contract-noimg', createdAt: t0, tags: [], authorKey: '' });
    const call = async (path: string) => {
      const r = await g.handleGallery('GET', new URL('http://local' + path), {});
      assert.ok(r && r.status === 200, path + ' -> ' + r?.status);
      return r.body;
    };
    const p1 = G.normalizePage(await call('/api/gallery?page=1&sort=new'));
    assert.equal(p1.items.length, G.PAGE_SIZE);
    assert.equal(p1.hasMore, true);
    for (const a of p1.items) {
      assert.match(a.image, /^\/api\/gallery\/\d+\/image$/);
      assert.match(a.thumb, /^\/api\/gallery\/\d+\/thumb\?v=\d+$/);
      assert.equal(typeof a.likes, 'number');
      assert.equal(a.postUrl.startsWith('https://t.me/'), true);
    }
    const p2 = G.normalizePage(await call('/api/gallery?page=2&sort=new'));
    assert.equal(p2.items.length, 3);
    assert.equal(p2.hasMore, false);
    assert.equal(new Set([...p1.items, ...p2.items].map((a: any) => a.id)).size, 23, 'no image-less art, no duplicates');
    const tags = G.normalizeTags(await call('/api/gallery/tags'));
    assert.deepEqual(tags.map((x: any) => x.name).sort(), ['neon', 'space']);
    const neon = G.normalizePage(await call('/api/gallery?page=1&sort=top&tag=neon'));
    assert.ok(neon.items.length > 0 && neon.items.every((a: any) => a.tags.includes('neon')));
    const day = G.normalizeArtOfDay(await call('/api/gallery/art-of-day'));
    assert.ok(day.art && day.art.id);
    const one = G.normalizeArt(await call('/api/gallery/' + day.art.id));
    assert.equal(one.id, day.art.id);
  } finally {
    globalThis.fetch = origFetch;
  }
});
