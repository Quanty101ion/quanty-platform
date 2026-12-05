import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const f = (n: string) => readFileSync(new URL('../public/' + n, import.meta.url), 'utf8');
const site = f('portfolio.html'), app = f('app.html'), siteCss = f('portfolio.css'), style = f('style.css');

test('site and Mini App load the same design layer (tokens, theme, icons, season)', () => {
  for (const file of ['style.css', 'theme.js', 'icons.js', 'season.js']) {
    assert.ok(site.includes('/static/' + file), 'site: ' + file);
    assert.ok(app.includes('/static/' + file), 'app: ' + file);
  }
});

test('site CSS does not redefine the Mini App colour tokens', () => {
  const rootBlocks = [...siteCss.matchAll(/:root[^{]*\{([^}]*)\}/g)].map(m => m[1]).join(';');
  for (const tok of ['--bg', '--bg2', '--card', '--card2', '--line', '--line2', '--text', '--muted', '--accent', '--accent2', '--pink', '--radius', '--glow', '--shadow'])
    assert.ok(!new RegExp('(^|[;\\s])' + tok + '\\s*:').test(rootBlocks), tok + ' must come from style.css');
  assert.match(style, /--accent:#a855f7/);
});

test('one theme switch: same storage key and a shared fade on both surfaces', () => {
  const theme = f('theme.js');
  assert.match(theme, /var KEY = 'quanty-theme'/);
  assert.match(f('portfolio.js'), /QTheme\.fade\(\)/);
  assert.match(app, /QTheme\.fade\(\)/);
  assert.match(style, /\.theme-fade/); assert.ok(!/\.theme-fade/.test(siteCss), 'fade css lives in style.css only');
});

test('QTheme.fade: adds the class, removes it later, does nothing with reduced motion', async () => {
  const run = (reduced: boolean) => {
    const cls = new Set<string>(); const timers: (() => void)[] = [];
    const ctx: any = { document: { documentElement: { classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c) } } },
      matchMedia: () => ({ matches: reduced }), setTimeout: (fn: () => void) => { timers.push(fn); return 1; }, localStorage: { getItem: () => null, setItem: () => {} } };
    ctx.window = ctx; vm.runInNewContext(f('theme.js'), ctx);
    ctx.QTheme.fade(); const during = cls.has('theme-fade'); timers.forEach(t => t()); return { during, after: cls.has('theme-fade'), timers: timers.length };
  };
  assert.deepStrictEqual(run(false), { during: true, after: false, timers: 1 });
  assert.deepStrictEqual(run(true), { during: false, after: false, timers: 0 });
});

test('season.js honours the visitor\'s decor-off choice (quanty-decor) in the Mini App too', () => {
  assert.match(f('season.js'), /getItem\('quanty-decor'\) === 'off'\) season = null/);
});
