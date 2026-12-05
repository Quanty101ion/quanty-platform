import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const f = (n: string) => readFileSync(new URL('../public/' + n, import.meta.url), 'utf8');
const app = f('app.html');

test('Mini App: mascot assets, switch in the profile tab, hooks for achievements, level and theme', () => {
  assert.match(app, /href="\/static\/chibi\.css"/); assert.match(app, /src="\/static\/chibi\.js"/);
  assert.match(app, /id="mascotTg" role="switch"/);
  assert.match(app, /QChibi\.mount\(\{ key: 'quanty-mascot-app', className: 'qc-app'/);
  assert.match(app, /m\.react\('achievement', \{ text: t\('mascot\.ach'/);
  assert.match(app, /m\.react\('level', \{ text: t\('mascot\.lvl'/);
  assert.match(app, /mascot\.noteProfile\(p\)/);
  assert.match(app, /QChibi\.react\('theme'\)/);
  assert.match(f('chibi.css'), /\.qc-mascot\.qc-app\{bottom:calc\(var\(--nav-h/);
});

test('Mini App mascot texts exist in RU and EN', () => {
  const i = f('i18n.js');
  for (const k of ['mascot.title', 'mascot.lead', 'mascot.hello', 'mascot.ach', 'mascot.lvl']) assert.strictEqual(i.split("'" + k + "':").length, 3, k);
  const ctx: any = {}; vm.runInNewContext(i + ';this.QI=QI', ctx);
  assert.match(ctx.QI.t('mascot.ach', { title: 'X' }), /X/);
});

test('chibi.js: hide() persists and className is applied (shared by site and Mini App)', () => {
  const src = f('chibi.js');
  assert.match(src, /hide: function \(\) \{ store\('set', KEY, 'off'\); api\.setVisible\(false\); \}/);
  assert.match(src, /opts\.className \? ' ' \+ opts\.className/);
});

test('the first visit only records achievements (no confetti), later ones are compared with the saved set', () => {
  assert.match(app, /if \(!seen\) \{ helloOnce\(p\.name \|\| ''\); return; \}/);
  assert.match(app, /localStorage\.setItem\(SEEN, JSON\.stringify\(\{ codes, level/);
});
