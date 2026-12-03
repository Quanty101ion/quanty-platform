import { test } from 'node:test';
import assert from 'node:assert';

process.env.DATA_DIR = '/tmp/quanty-test-crops-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.OWNER_TELEGRAM_ID = '6346641244';

const c = await import('../src/crops.ts');
const { db } = await import('../src/db.ts');
await import('../src/publish.ts'); // creates published_arts and runs migrations
const sharp = (await import('sharp')).default;

test('cropWindow: right aspect, inside the image, box kept in frame, centred when it cannot fit', () => {
  // 832×1216 portrait → 4:5 window is 832×1040, 1:1 is 832×832
  const w45 = c.cropWindow(832, 1216, 1080, 1350, null);
  assert.deepStrictEqual([w45.width, w45.height], [832, 1040]);
  assert.strictEqual(w45.top, 88);
  const sq = c.cropWindow(832, 1216, 1080, 1080, { x0: 0.3, y0: 0.0, x1: 0.7, y1: 0.55 });
  assert.deepStrictEqual([sq.width, sq.height], [832, 832]);
  assert.ok(sq.top === 0 && sq.top + sq.height >= 0.55 * 1216); // head at the top and body fit
  // tail at the bottom, head at the top: a 1:1 window (832 tall) cannot hold 90% of 1216, so it centres
  const wide = c.cropWindow(832, 1216, 1080, 1080, { x0: 0.4, y0: 0.05, x1: 0.6, y1: 0.95 });
  assert.strictEqual(wide.top, Math.round(0.5 * 1216 - 416));
  // a point near the bottom edge is clamped inside the image
  const low = c.cropWindow(832, 1216, 1080, 1080, { x0: 0.5, y0: 0.99, x1: 0.5, y1: 0.99 });
  assert.strictEqual(low.top + low.height, 1216);
  // landscape source: horizontal placement follows the box
  const land = c.cropWindow(2000, 1000, 1080, 1350, { x0: 0.8, y0: 0.5, x1: 0.9, y1: 0.5 });
  assert.deepStrictEqual([land.width, land.height], [800, 1000]);
  assert.ok(land.left + land.width <= 2000 && land.left <= 0.8 * 2000 && land.left + land.width >= 0.9 * 2000);
});

test('parseFocus: point or box in 0..1, normalised, junk refused', () => {
  assert.deepStrictEqual(c.parseFocus({ x: 0.5, y: '0.25' }), { ok: true, box: { x0: 0.5, y0: 0.25, x1: 0.5, y1: 0.25 } });
  assert.deepStrictEqual(c.parseFocus({ x0: 0.9, y0: 0.8, x1: 0.1, y1: 0.2 }), { ok: true, box: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 } });
  for (const bad of [null, {}, { x: 2, y: 0 }, { x: -0.1, y: 0 }, { x: 'a', y: 0 }, { x: '', y: 0.1 }, { x0: 0.1, y0: 0.1, x1: 0.2 }, 'x']) assert.strictEqual((c.parseFocus(bad) as any).ok, false, JSON.stringify(bad));
});

// A dark picture with a bright "head" block at the top and a bright "tail" block at the bottom right.
async function sample() {
  const W = 832, H = 1216;
  const raw = Buffer.alloc(W * H * 3, 20);
  const paint = (x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number]) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * W + x) * 3; raw[i] = rgb[0]; raw[i + 1] = rgb[1]; raw[i + 2] = rgb[2]; }
  };
  paint(300, 40, 540, 280, [255, 200, 40]); // head
  paint(560, 1050, 800, 1190, [40, 220, 255]); // tail
  return sharp(raw, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
}
const meanAt = async (buf: Buffer, x: number, y: number) => {
  const { data } = await sharp(buf).extract({ left: x, top: y, width: 8, height: 8 }).raw().toBuffer({ resolveWithObject: true });
  return [data[0], data[1], data[2]];
};

test('renderCrop: exact sizes, focus keeps head and tail, fit keeps the whole art', async () => {
  const src = await sample();
  for (const [k, mode, focus] of [['4x5', 'smart', null], ['1x1', 'smart', null], ['4x5', 'fit', null], ['1x1', 'fit', null]] as const) {
    const out = await c.renderCrop(src, k, mode, focus);
    const m = await sharp(out).metadata();
    assert.deepStrictEqual([m.width, m.height, m.format], [c.RATIOS[k].w, c.RATIOS[k].h, 'jpeg'], `${k} ${mode}`);
  }
  // A focus box over the head and most of the body (3%..80% of the height) fits in the 832×1040 window.
  const focus = { x0: 0.35, y0: 0.03, x1: 0.95, y1: 0.80 };
  const out = await c.renderCrop(src, '4x5', 'smart', focus);
  const win = c.cropWindow(832, 1216, 1080, 1350, focus);
  assert.ok(win.top <= 0.03 * 1216 && win.top + win.height >= 0.80 * 1216);
  const scale = 1080 / win.width;
  const [r, g] = await meanAt(out, Math.round((420 - win.left) * scale), Math.round((150 - win.top) * scale));
  assert.ok(r > 200 && g > 150, 'head is in the crop');
  // fit: both blocks are visible, scaled to the full height of the frame
  const fit = await c.renderCrop(src, '4x5', 'fit', null);
  const sc = 1350 / 1216, offX = Math.round((1080 - 832 * sc) / 2);
  const head = await meanAt(fit, offX + Math.round(400 * sc), Math.round(150 * sc));
  const tail = await meanAt(fit, offX + Math.round(650 * sc), Math.round(1110 * sc));
  assert.ok(head[0] > 200, 'head visible in fit'); assert.ok(tail[2] > 200, 'tail visible in fit');
});

test('planCrops: auto windows stay inside the image and focus wins over auto', async () => {
  const src = await sample();
  const auto = await c.planCrops(src, null);
  assert.deepStrictEqual([auto.width, auto.height], [832, 1216]);
  for (const k of ['4x5', '1x1'] as const) {
    const w = auto.windows[k];
    assert.ok(w.left >= 0 && w.top >= 0 && w.left + w.width <= 832 && w.top + w.height <= 1216, k);
    assert.ok(['auto', 'center'].includes(w.source));
  }
  const manual = await c.planCrops(src, { x0: 0.5, y0: 0.9, x1: 0.5, y1: 0.9 });
  assert.strictEqual(manual.windows['1x1'].source, 'focus');
  assert.strictEqual(manual.windows['1x1'].top + manual.windows['1x1'].height, 1216);
});

test('approved arts only; API: focus, plan, crop file, send to owner (stubbed Telegram)', async () => {
  const src = await sample();
  const g = (id: number, fileId: string, hidden: number) => db.prepare(`INSERT INTO gallery_arts (id, published_id, file_id, sha, created_at, hidden) VALUES (?, NULL, ?, ?, 1, ?)`).run(id, fileId, 'sha' + id, hidden);
  g(901, 'file-ok', 0); g(902, 'file-hidden', 1); g(903, '', 0);
  assert.ok(c.approvedArt(901)); assert.strictEqual(c.approvedArt(902), null); assert.strictEqual(c.approvedArt(903), null); assert.strictEqual(c.approvedArt(999), null);
  c._setSourceLoader(async id => id === 'file-ok' ? { ok: true, bytes: src } : { ok: false, status: 502, error: 'nope' });
  const q = new URLSearchParams();
  assert.strictEqual((await c.handleCrops('GET', '/api/admin/arts/902/crops', q, {}))!.status, 404);
  assert.strictEqual(await c.handleCrops('GET', '/api/admin/other', q, {}), null);
  assert.strictEqual((await c.handleCrops('POST', '/api/admin/arts/901/focus', q, { x: 3, y: 0 }))!.status, 400);
  assert.strictEqual((await c.handleCrops('POST', '/api/admin/arts/901/focus', q, { x0: 0.3, y0: 0.0, x1: 0.8, y1: 0.7 }))!.status, 200);
  const plan: any = (await c.handleCrops('GET', '/api/admin/arts/901/crops', q, {}))!.body;
  assert.strictEqual(plan.plan.windows['4x5'].source, 'focus');
  const file = (await c.handleCrops('GET', '/api/admin/arts/901/crop', new URLSearchParams({ ratio: '1x1' }), {}))!;
  assert.strictEqual(file.status, 200);
  assert.match(file.file!.filename, /^quanty-art-901-1x1-1080x1080\.jpg$/);
  assert.strictEqual((await c.handleCrops('GET', '/api/admin/arts/901/crop', new URLSearchParams({ ratio: '9x9' }), {}))!.status, 400);
  const fit = (await c.handleCrops('GET', '/api/admin/arts/901/crop', new URLSearchParams({ ratio: '4x5', mode: 'fit' }), {}))!;
  assert.match(fit.file!.filename, /4x5-fit-1080x1350/);
  // send: both crops go to the owner id as documents; a Telegram failure is reported, not hidden
  const sent: string[] = [];
  c._setCropSender(async (chat, name) => { sent.push(`${chat}:${name}`); return { ok: true }; });
  const r = (await c.handleCrops('POST', '/api/admin/arts/901/crops/send', q, {}))!;
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(sent, ['6346641244:quanty-art-901-4x5-1080x1350.jpg', '6346641244:quanty-art-901-1x1-1080x1080.jpg']);
  c._setCropSender(async () => ({ ok: false, description: 'blocked' }));
  assert.strictEqual((await c.handleCrops('POST', '/api/admin/arts/901/crops/send', q, { mode: 'fit' }))!.status, 502);
  c._setCropSender(async () => ({ ok: true }));
  assert.match(await c.ownerCropCommand('/crop 901 fit'), /Отправил 2/);
  assert.match(await c.ownerCropCommand('/crop 902'), /не найден/);
  assert.match(await c.ownerCropCommand('/crop'), /Использование/);
  assert.strictEqual((await c.handleCrops('DELETE', '/api/admin/arts/901/focus', q, {}))!.status, 200);
  assert.strictEqual(c.getFocus(901), null);
});

test('ART_CROPS_AUTO is off unless explicitly on', () => {
  assert.strictEqual(c.autoCropsEnabled({}), false);
  assert.strictEqual(c.autoCropsEnabled({ ART_CROPS_AUTO: '0' }), false);
  assert.strictEqual(c.autoCropsEnabled({ ART_CROPS_AUTO: '1' }), true);
});
