import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../public/sound.js', import.meta.url), 'utf8');
const sandbox: any = {}; // no window/document: only createSound / bindSoundUI are exported
new Function('module', 'globalThis_', `${code}`.replace(/\}\)\(typeof window.*$/s, '})(globalThis_);'))({ exports: {} }, sandbox);
const { createSound, bindSoundUI } = sandbox;

function fakeEnv(opts: { stored?: string } = {}) {
  const created: any[] = []; let count = { ctx: 0 };
  class P { value = 0; calls: any[] = []; setValueAtTime(v: number, t: number) { this.value = v; this.calls.push(['set', v, t]); } linearRampToValueAtTime(v: number, t: number) { this.calls.push(['ramp', v, t]); } }
  class Node { frequency = new P(); gain = new P(); type = ''; connected: any[] = []; started = false; stopped = false;
    connect(n: any) { this.connected.push(n); return n; } start() { this.started = true; } stop() { this.stopped = true; } }
  class Ctx { state = 'suspended'; currentTime = 1; destination = new Node(); resumed = 0;
    constructor() { count.ctx++; }
    createOscillator() { const n: any = new Node(); n.kind = 'osc'; created.push(n); return n; }
    createGain() { const n: any = new Node(); n.kind = 'gain'; return n; }
    silentPlayed = 0;
    createBuffer() { return {}; }
    createBufferSource() { const self = this; const n: any = new Node(); n.start = () => { self.silentPlayed++; }; return n; }
    resume() { this.resumed++; if (!(this as any).stuck) this.state = 'running'; return Promise.resolve(); } suspend() { this.state = 'suspended'; } }
  const mem: Record<string, string> = opts.stored ? { quantyMuted: opts.stored } : {};
  const storage = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; } };
  const cloudMem: Record<string, string> = {};
  const cloud = { getItem: (k: string, cb: any) => cb(null, cloudMem[k] ?? ''), setItem: (k: string, v: string, cb: any) => { cloudMem[k] = v; cb(null, true); } };
  return { env: { AudioContext: Ctx, storage, cloud }, created, count, mem, cloudMem };
}

test('nothing is created or played before the first user gesture', () => {
  const f = fakeEnv(); const s = createSound(f.env);
  s.progress(10); s.progress(50); s.click();
  assert.strictEqual(f.count.ctx, 0); assert.strictEqual(f.created.length, 0);
  assert.strictEqual(s.isUnlocked(), false);
});

test('after a gesture: audio context resumes and loading blips are square waves, rising in pitch, one per 4%', () => {
  const f = fakeEnv(); const s = createSound(f.env);
  s.gesture();
  assert.strictEqual(f.count.ctx, 1);
  const freqs: number[] = [];
  for (let p = 0; p <= 100; p++) { const before = f.created.length; s.progress(p); if (f.created.length > before) { const o = f.created.at(-1); assert.strictEqual(o.type, 'square'); freqs.push(o.frequency.value); } }
  assert.strictEqual(freqs.length, 26);                 // steps 0,4,...,100
  assert.ok(freqs.every((v, i) => i === 0 || v > freqs[i - 1]), 'pitch rises monotonically');
  assert.ok(freqs[0] >= 215 && freqs.at(-1)! <= 900);
  s.progress(100);                                       // same step again: no extra blip
  assert.strictEqual(f.created.length, 26);
});

test('volume is low: master gain is capped and each blip peaks below 1 of master', () => {
  const f = fakeEnv(); const s = createSound(f.env); s.gesture();
  const { master } = s._state();
  assert.ok(master.gain.value > 0 && master.gain.value <= 0.06);
  s.click();
  const o = f.created.at(-1); assert.strictEqual(o.type, 'square');
  const g = o.connected[0]; const peak = Math.max(...g.gain.calls.filter((c: any) => c[0] === 'ramp').map((c: any) => c[1]));
  assert.ok(peak <= 1);
});

test('button click is a short square blip; works only after a gesture', () => {
  const f = fakeEnv(); const s = createSound(f.env);
  s.click(); assert.strictEqual(f.created.length, 0);
  s.gesture(); s.click(); s.click();
  assert.strictEqual(f.created.length, 2);
  const o = f.created[0]; assert.strictEqual(o.type, 'square'); assert.ok(o.started && o.stopped);
  assert.ok(o.frequency.value > 800);
});

test('no victory chord: after end() the loading blips stop, nothing extra is played', () => {
  const f = fakeEnv(); const s = createSound(f.env); s.gesture();
  s.progress(40); const n = f.created.length;
  s.end(); s.progress(100);
  assert.strictEqual(f.created.length, n);
});

test('mute: silences loading and clicks, persists to localStorage and CloudStorage, toggles back', () => {
  const f = fakeEnv(); const s = createSound(f.env); s.gesture();
  const seen: boolean[] = []; s.onChange((m: boolean) => seen.push(m));
  s.setMuted(true);
  assert.strictEqual(s.isMuted(), true);
  assert.strictEqual(s._state().master.gain.value, 0);
  assert.strictEqual(f.mem.quantyMuted, '1'); assert.strictEqual(f.cloudMem.muted, '1');
  const n = f.created.length; s.progress(60); s.click();
  assert.strictEqual(f.created.length, n);
  assert.strictEqual(s.toggle(), false);                 // un-muting confirms itself with one blip
  assert.ok(s._state().master.gain.value > 0);
  assert.strictEqual(f.mem.quantyMuted, '0');
  assert.strictEqual(f.created.length, n + 1);
  s.click(); assert.strictEqual(f.created.length, n + 2);
  assert.deepStrictEqual(seen, [true, false]);
});

test('saved mute state is restored (localStorage and CloudStorage); toggle button counts as the first gesture', () => {
  const f = fakeEnv({ stored: '1' }); const s = createSound(f.env);
  assert.strictEqual(s.isMuted(), true);
  s.toggle();                                   // unmute via the tumbler
  assert.strictEqual(s.isUnlocked(), true); assert.strictEqual(s.isMuted(), false);
  const f2 = fakeEnv(); f2.cloudMem.muted = '1'; const s2 = createSound(f2.env);
  assert.strictEqual(s2.isMuted(), true);       // from CloudStorage
});

test('no AudioContext available (old webview): everything is a silent no-op', () => {
  const s = createSound({ AudioContext: undefined, storage: null, cloud: null });
  s.gesture(); s.progress(50); s.click(); s.toggle();
});

// ---------- unlock + delegated pointerdown handling ----------
function fakeDoc() {
  const h: Record<string, Function[]> = {};
  const doc: any = { hidden: false, addEventListener: (ev: string, f: Function) => { (h[ev] ||= []).push(f); }, fire: (ev: string, e: any = {}) => (h[ev] || []).forEach(f => f(e)) };
  const win: any = { performance: { now: () => win.t }, t: 1000, addEventListener: (ev: string, f: Function) => { (h['w:' + ev] ||= []).push(f); }, fire: (ev: string) => (h['w:' + ev] || []).forEach(f => f({})) };
  return { doc, win };
}
const btn = (extra: any = {}) => { const b: any = { disabled: false, getAttribute: () => null, ...extra }; b.closest = () => b; return b; };
const plain = { closest: () => null };

test('first pointerdown creates + resumes the context, plays the silent unlock buffer AND already clicks', () => {
  const f = fakeEnv(); const s = createSound(f.env); const { doc, win } = fakeDoc(); bindSoundUI(s, doc, win);
  doc.fire('pointerdown', { target: btn() });
  const { ctx } = s._state();
  assert.ok(ctx && ctx.resumed >= 1 && ctx.state === 'running');
  assert.strictEqual(ctx.silentPlayed, 1);
  assert.strictEqual(f.created.length, 1, 'the very first press is not silent');
  assert.ok(s.isUnlocked());
});

test('click sound is on pointerdown, not on click; one tap (pointerdown+touchstart+mousedown+click) = one blip', () => {
  const f = fakeEnv(); const s = createSound(f.env); const { doc, win } = fakeDoc(); bindSoundUI(s, doc, win);
  doc.fire('pointerdown', { target: btn() }); doc.fire('touchstart', { target: btn() }); doc.fire('mousedown', { target: btn() });
  doc.fire('click', { target: btn() });
  assert.strictEqual(f.created.length, 1);
  win.t += 300; doc.fire('pointerdown', { target: btn() });   // next tap
  assert.strictEqual(f.created.length, 2);
  win.t += 300; doc.fire('click', { target: btn() });         // a lone click (e.g. synthesized) does not blip
  assert.strictEqual(f.created.length, 2);
});

test('dynamic buttons work through delegation; non-buttons and disabled buttons are silent; keyboard Enter on a button blips', () => {
  const f = fakeEnv(); const s = createSound(f.env); const { doc, win } = fakeDoc(); bindSoundUI(s, doc, win);
  doc.fire('pointerdown', { target: plain });                       // unlock only
  assert.strictEqual(f.created.length, 0); assert.ok(s.isUnlocked());
  win.t += 300; doc.fire('pointerdown', { target: btn({ disabled: true }) }); assert.strictEqual(f.created.length, 0);
  win.t += 300; doc.fire('pointerdown', { target: btn() }); assert.strictEqual(f.created.length, 1);
  win.t += 300; doc.fire('keydown', { key: 'Enter', target: btn() }); assert.strictEqual(f.created.length, 2);
  win.t += 300; doc.fire('keydown', { key: 'a', target: btn() }); assert.strictEqual(f.created.length, 2);
});

test('every sound resumes a non-running context first and is scheduled at currentTime + 0.005', () => {
  const f = fakeEnv(); const s = createSound(f.env); s.gesture();
  const { ctx } = s._state();
  ctx.state = 'interrupted'; const r = ctx.resumed;               // iOS interrupts the context
  s.click();
  assert.ok(ctx.resumed > r, 'resume() before the blip');
  const o = f.created.at(-1); const t0 = o.frequency.calls[0][2];
  assert.ok(Math.abs(t0 - (ctx.currentTime + 0.005)) < 1e-9);
});

test('a context that stays suspended keeps getting unlock retries on later gestures; touchend/click also retry', () => {
  const f = fakeEnv(); const s = createSound(f.env); const { doc, win } = fakeDoc(); bindSoundUI(s, doc, win);
  doc.fire('touchstart', { target: plain });
  const { ctx } = s._state(); ctx.stuck = true; ctx.state = 'suspended';
  const before = ctx.silentPlayed; win.t += 300;
  doc.fire('touchend', {});
  assert.ok(ctx.silentPlayed > before);
  ctx.stuck = false; doc.fire('click', {}); assert.strictEqual(ctx.state, 'running');
});

test('coming back to the app (visibilitychange / pageshow / focus) resumes the context', () => {
  const f = fakeEnv(); const s = createSound(f.env); const { doc, win } = fakeDoc(); bindSoundUI(s, doc, win);
  doc.fire('pointerdown', { target: plain });
  const { ctx } = s._state();
  ctx.state = 'suspended'; doc.hidden = true; doc.fire('visibilitychange'); assert.strictEqual(ctx.state, 'suspended');
  doc.hidden = false; doc.fire('visibilitychange'); assert.strictEqual(ctx.state, 'running');
  ctx.state = 'suspended'; win.fire('pageshow'); assert.strictEqual(ctx.state, 'running');
  ctx.state = 'interrupted'; win.fire('focus'); assert.strictEqual(ctx.state, 'running');
});

test('muted: pointerdown still unlocks but stays silent', () => {
  const f = fakeEnv({ stored: '1' }); const s = createSound(f.env); const { doc, win } = fakeDoc(); bindSoundUI(s, doc, win);
  doc.fire('pointerdown', { target: btn() });
  assert.strictEqual(f.created.length, 0); assert.ok(s.isUnlocked());
});
