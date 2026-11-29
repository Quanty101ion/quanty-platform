import { after, test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

process.env.DATA_DIR = '/tmp/quanty-test-theme-' + process.pid;
process.env.TELEGRAM_BOT_TOKEN = '123:TEST';
process.env.OWNER_TELEGRAM_ID = '6346641244';
process.env.ADMIN_TOKEN = 'admin-token-test';
process.env.RATE_LIMIT_HTTP_BURST_MAX = '500';
process.env.RATE_LIMIT_IP_PER_MIN = '5000';
process.env.RATE_LIMIT_USER_PER_MIN = '5000';
process.env.RATE_LIMIT_BURST_MAX = '500';
process.env.PUBLIC_URL = '';

const { server } = await import('../src/server.ts');
const c = await import('../src/community.ts');
const { db } = await import('../src/db.ts');

await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;
after(() => new Promise<void>(resolve => {
  server.closeAllConnections?.();
  server.close(() => resolve());
}));

function sign(id: number, name = 'Ann') {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) };
  const dc = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123:TEST').digest();
  const hash = createHmac('sha256', secret).update(dc).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}
async function api(path: string, initData?: string, method = 'GET', body?: unknown) {
  const headers: Record<string, string> = {};
  if (initData) headers['x-telegram-init-data'] = initData;
  let payload: string | undefined;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(base + path, { method, headers, body: payload });
  const text = await res.text();
  let parsed: any = {};
  try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = { raw: text }; }
  return { status: res.status, body: parsed };
}
const stored = (id: number) => (db.prepare('SELECT theme FROM profiles WHERE user_key = ?').get('tg:' + id) as { theme: string | null } | undefined)?.theme ?? null;

test('migration v22 adds profiles.theme without taking v6', () => {
  const row = db.prepare('SELECT name FROM schema_migrations WHERE version = 22').get() as { name: string } | undefined;
  assert.strictEqual(row?.name, 'profile_theme');
  assert.notStrictEqual((db.prepare('SELECT name FROM schema_migrations WHERE version = 6').get() as { name: string }).name, 'profile_theme');
  assert.ok((db.prepare('PRAGMA table_info(profiles)').all() as { name: string }[]).some(col => col.name === 'theme'));
});

test('setProfileTheme stores only auto|dark|light and keeps the previous value otherwise', () => {
  assert.deepStrictEqual([...c.PROFILE_THEMES], ['auto', 'dark', 'light']);
  assert.strictEqual(c.profileTheme('tg:7301'), null);
  assert.strictEqual(c.getProfile('tg:7301').theme, null);
  assert.strictEqual(c.setProfileTheme('tg:7301', 'light'), 'light');
  assert.strictEqual(c.profileTheme('tg:7301'), 'light');
  assert.strictEqual(c.getProfile('tg:7301').theme, 'light');
  assert.strictEqual(c.setProfileTheme('tg:7301', ' dark '), 'dark');
  assert.strictEqual(c.profileTheme('tg:7301'), 'dark');
  for (const bad of ['', 'AUTO', 'pink', 'light-mode', 'quanty', ' quanty ', 1, null, undefined, ['light']]) {
    assert.strictEqual(c.setProfileTheme('tg:7301', bad), null);
  }
  assert.strictEqual(c.setProfileTheme('nope', 'light'), null);
  assert.strictEqual(c.profileTheme('tg:7301'), 'dark');
  assert.strictEqual(Number((db.prepare('SELECT COUNT(*) c FROM profiles WHERE user_key = ?').get('tg:7301') as { c: number }).c), 1);
});

test('a stored legacy quanty theme is read back as auto without rewriting the row', () => {
  c.setProfileTheme('tg:7305', 'dark');
  db.prepare('UPDATE profiles SET theme = ? WHERE user_key = ?').run('quanty', 'tg:7305');
  assert.strictEqual(c.profileTheme('tg:7305'), 'auto');
  assert.strictEqual(c.getProfile('tg:7305').theme, 'auto');
  assert.strictEqual((db.prepare('SELECT theme FROM profiles WHERE user_key = ?').get('tg:7305') as { theme: string }).theme, 'quanty');
  assert.strictEqual(c.setProfileTheme('tg:7305', 'light'), 'light');
  assert.strictEqual(c.profileTheme('tg:7305'), 'light');
});

test('linking keeps the Telegram theme and fills it from Discord only when unset', () => {
  c.setProfileTheme('tg:7302', 'dark');
  c.setProfileTheme('dc:8302', 'light');
  const kept = c.linkDiscord('dc:8302', c.createLinkCode('tg:7302'));
  assert.strictEqual(kept.ok, true);
  assert.strictEqual(c.getProfile('tg:7302').theme, 'dark');
  assert.strictEqual(c.profileTheme('dc:8302'), 'dark');

  c.setProfileTheme('dc:8303', 'dark');
  const filled = c.linkDiscord('dc:8303', c.createLinkCode('tg:7303'));
  assert.strictEqual(filled.ok, true);
  assert.strictEqual(c.getProfile('tg:7303').theme, 'dark');
});

test('profile settings API requires initData and saves the theme', async () => {
  assert.strictEqual((await api('/api/profile/settings', undefined, 'POST', { theme: 'dark' })).status, 401);
  assert.strictEqual((await api('/api/profile')).status, 401);
  const good = sign(7401, 'Ann');
  const tampered = good.replace('7401', '7402');
  assert.strictEqual((await api('/api/profile/settings', tampered, 'POST', { theme: 'dark' })).status, 401);
  assert.strictEqual((await api('/api/profile', tampered)).status, 401);

  const before = await api('/api/profile', good);
  assert.strictEqual(before.status, 200);
  assert.strictEqual(before.body.theme, null);
  assert.deepStrictEqual(before.body.settings, { theme: null });

  assert.strictEqual((await api('/api/profile/settings', good, 'GET')).status, 405);
  assert.strictEqual((await api('/api/profile/settings', good, 'PUT', { theme: 'light' })).status, 405);
  for (const bad of [{}, { theme: 'pink' }, { theme: '' }, { theme: 1 }, { theme: null }, { theme: 'quanty' }, { theme: ' quanty ' }]) {
    const res = await api('/api/profile/settings', good, 'POST', bad);
    assert.strictEqual(res.status, 400, JSON.stringify(bad));
  }
  assert.strictEqual((await api('/api/profile/settings', good, 'POST', '{')).status, 400);
  assert.strictEqual(stored(7401), null);

  const saved = await api('/api/profile/settings', good, 'POST', { theme: ' dark ' });
  assert.strictEqual(saved.status, 200);
  assert.strictEqual(saved.body.theme, 'dark');
  assert.deepStrictEqual(saved.body.settings, { theme: 'dark' });
  assert.strictEqual(stored(7401), 'dark');

  const again = await api('/api/profile', good);
  assert.strictEqual(again.status, 200);
  assert.strictEqual(again.body.theme, 'dark');
  assert.deepStrictEqual(again.body.settings, { theme: 'dark' });
  assert.strictEqual(again.body.name, 'Ann');

  const other = await api('/api/profile', sign(7403, 'Bea'));
  assert.strictEqual(other.body.theme, null);
  const switched = await api('/api/profile/settings', good, 'POST', { theme: 'light' });
  assert.strictEqual(switched.body.theme, 'light');
  assert.strictEqual((await api('/api/profile', good)).body.theme, 'light');
  assert.strictEqual(stored(7401), 'light');
  assert.strictEqual((await api('/api/profile/settings', good, 'POST', { theme: 'nope' })).status, 400);
  assert.strictEqual(stored(7401), 'light');

  for (const theme of ['auto', 'dark', 'light']) {
    const res = await api('/api/profile/settings', sign(7410, 'Sam'), 'POST', { theme });
    assert.strictEqual(res.status, 200, theme);
    assert.strictEqual(res.body.theme, theme);
  }

  const legacy = sign(7411, 'Lee');
  assert.strictEqual((await api('/api/profile/settings', legacy, 'POST', { theme: 'dark' })).status, 200);
  db.prepare('UPDATE profiles SET theme = ? WHERE user_key = ?').run('quanty', 'tg:7411');
  const read = await api('/api/profile', legacy);
  assert.strictEqual(read.status, 200);
  assert.strictEqual(read.body.theme, 'auto');
  assert.deepStrictEqual(read.body.settings, { theme: 'auto' });
  assert.strictEqual((await api('/api/profile/settings', legacy, 'POST', { theme: 'quanty' })).status, 400);
  assert.strictEqual(stored(7411), 'quanty');
});

function loadTheme(storage: Record<string, string>) {
  const sandbox: any = {
    localStorage: {
      getItem(k: string) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
      setItem(k: string, v: string) { storage[k] = String(v); },
    },
  };
  const code = readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8');
  new Function('window', 'globalThis', code.replace(/\}\)\(typeof window.*$/s, '})(window);'))(sandbox, sandbox);
  return sandbox.QTheme;
}
function fakeDoc() {
  const style: { props: Record<string, string>; setProperty: (k: string, v: string) => void; removeProperty: (k: string) => void } = {
    props: {},
    setProperty(k, v) { this.props[k] = v; },
    removeProperty(k) { delete this.props[k]; },
  };
  const meta = { content: '' };
  const el = { dataset: {} as Record<string, string>, style };
  return {
    documentElement: el,
    querySelector(sel: string) { return sel === 'meta[name="theme-color"]' ? meta : null; },
    el, meta,
  };
}

test('theme choice is saved in localStorage and auto follows themeParams', () => {
  const store: Record<string, string> = {};
  const Q = loadTheme(store);
  assert.deepStrictEqual(Q.THEMES, ['auto', 'dark', 'light']);
  assert.strictEqual(Q.KEY, 'quanty-theme');
  assert.strictEqual(Q.read(), 'auto');
  assert.strictEqual(Q.write('nope'), null);
  assert.strictEqual(Q.read(), 'auto');
  assert.strictEqual(store['quanty-theme'], undefined);
  assert.strictEqual(Q.write(' quanty '), null);
  assert.strictEqual(store['quanty-theme'], undefined);
  assert.strictEqual(Q.normalize('quanty'), null);
  assert.strictEqual(Q.write(' light '), 'light');
  assert.strictEqual(store['quanty-theme'], 'light');
  assert.strictEqual(Q.read(), 'light');

  store['quanty-theme'] = 'quanty';
  const Q2 = loadTheme(store);
  assert.strictEqual(Q2.read(), 'auto');
  assert.strictEqual(store['quanty-theme'], 'auto');
  assert.strictEqual(Q2.schemeOf('auto', { themeParams: { bg_color: '#ffffff' }, colorScheme: 'dark' }), 'light');
  assert.strictEqual(Q2.schemeOf('auto', { themeParams: { bg_color: '#0b0716' }, colorScheme: 'light' }), 'dark');
  assert.strictEqual(Q2.schemeOf('auto', { colorScheme: 'light' }), 'light');
  assert.strictEqual(Q2.schemeOf('auto', {}), 'dark');
  assert.strictEqual(Q2.schemeOf('quanty', { colorScheme: 'light', themeParams: { bg_color: '#ffffff' } }), 'light');
  assert.strictEqual(Q2.schemeOf('auto', { forced: 'quanty', colorScheme: 'dark' }), 'dark');
  assert.strictEqual(Q2.schemeOf('dark', { forced: 'light' }), 'light');

  const doc = fakeDoc();
  const applied = Q2.apply(doc, 'dark', { themeParams: { bg_color: '#ffffff', destructive_text_color: '#ff0000' } });
  assert.strictEqual(applied.scheme, 'dark');
  assert.strictEqual(applied.bg, '#0b0716');
  assert.strictEqual(doc.el.dataset.scheme, 'dark');
  assert.strictEqual(doc.el.dataset.theme, 'dark');
  assert.strictEqual(doc.meta.content, '#0b0716');
  assert.strictEqual(doc.el.style.props['--bg'], undefined);
  assert.strictEqual(doc.el.style.props['--bad'], undefined);

  const legacy = Q2.apply(doc, 'quanty', { colorScheme: 'light' });
  assert.strictEqual(legacy.theme, 'auto');
  assert.strictEqual(legacy.scheme, 'light');
  assert.strictEqual(doc.el.dataset.theme, 'auto');

  const auto = Q2.apply(doc, 'auto', { themeParams: { bg_color: '#112233', text_color: '#eeeeee', button_color: '#a855f7', destructive_text_color: 'red; }' } });
  assert.strictEqual(auto.scheme, 'dark');
  assert.strictEqual(auto.bg, '#112233');
  assert.strictEqual(doc.el.style.props['--bg'], '#112233');
  assert.strictEqual(doc.el.style.props['--text'], '#eeeeee');
  assert.strictEqual(doc.el.style.props['--accent'], '#a855f7');
  assert.strictEqual(doc.el.style.props['--bad'], undefined);

  const forced = Q2.apply(doc, 'auto', { forced: 'light', themeParams: { bg_color: '#112233' } });
  assert.strictEqual(forced.scheme, 'light');
  assert.strictEqual(forced.bg, '#f5efff');
  assert.strictEqual(doc.el.style.props['--bg'], undefined);
});

test('Mini App wires the switcher, server sync, card motion and reduced motion', () => {
  const html = readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const gallery = readFileSync(new URL('../public/gallery.js', import.meta.url), 'utf8');
  assert.match(html, /id="themeSeg"/);
  assert.match(html, /data-theme="auto"/);
  assert.match(html, /data-theme="dark"/);
  assert.match(html, /data-theme="light"/);
  assert.doesNotMatch(html, /data-theme="quanty"/);
  assert.doesNotMatch(html, /theme\.quanty/);
  assert.match(html, /\/static\/theme\.js/);
  assert.match(html, /\/api\/profile\/settings/);
  assert.match(html, /QTheme\.write\(next\)/);
  assert.match(html, /prefers-reduced-motion: reduce/);
  assert.match(html, /gcell skel/);
  assert.doesNotMatch(css, /data-scheme="?quanty/);
  assert.doesNotMatch(css, /--bg:#000000/);
  assert.doesNotMatch(readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8'), /theme\.quanty/);
  assert.match(css, /@keyframes tab-in/);
  assert.match(css, /@keyframes card-in/);
  assert.match(css, /@keyframes gpop/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /animation:none!important/);
  assert.match(gallery, /classList\.add\('react'\)/);
  assert.match(gallery, /classList\.add\('pop'\)/);
});
