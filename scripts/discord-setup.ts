/**
 * One-off Discord server setup for the Quanty Hub update. Run AFTER the deploy (the running bot must
 * answer the buttons), from any machine with DISCORD_BOT_TOKEN in the environment:
 *
 *   node scripts/discord-setup.ts                 # dry run: prints the plan, changes nothing
 *   node scripts/discord-setup.ts --apply         # roles, Member for current people, gate, 18+, buttons
 *   node scripts/discord-setup.ts --apply --steps=roles,buttons
 *   node scripts/discord-setup.ts --apply --steps=names          # bilingual names only
 *   node scripts/discord-setup.ts --rollback=discord-setup-backup-<ts>.json --apply
 *
 * Steps (in this order):
 *   names    rename categories/channels to "emoji рус · eng" (📢объявления・announcements); ids stay the same
 *   roles    create missing roles (✅ Участник / Member, 🔞 18+, level roles) - never renames or deletes
 *   members  give Member to every current non-bot member, so nobody loses access when the gate closes
 *   gate     everything outside 📢 ИНФО (and outside 🔞 18+) becomes visible to Member only
 *   adult    category 🔞 18+ with NSFW channels, visible to the 18+ role only
 *   buttons  "✅ Принять правила / Accept rules" and "Мне есть 18 / I am 18+" messages in #📜правила・rules
 *
 * Before `gate`/`adult` change anything, the current overwrites are saved to discord-setup-backup-<ts>.json;
 * before `names`, the current names go to discord-names-backup-<ts>.json. --rollback=<file> puts either back. The token is never printed. Env: DISCORD_BOT_TOKEN, DISCORD_GUILD_ID (or --guild=).
 */
import { writeFileSync, readFileSync } from 'node:fs';
import {
  ALL_ROLES, MEMBER_ROLE, ADULT_ROLE, planRoles, roleCreateBody, resolveChannels, planGate, adultOverwrites,
  ADULT_CATEGORY, ADULT_CHANNELS, findAdultChannel, planRenames, rulesGateMessage, ageGateMessage, GATE, type Chan, type Overwrite,
} from '../src/discord-server.ts';

const API = 'https://discord.com/api/v10';
const args = new Map(process.argv.slice(2).map(a => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=') || 'true'] as [string, string]; }));
const APPLY = args.has('apply');
const TOKEN = process.env.DISCORD_BOT_TOKEN || '';
const GUILD = args.get('guild') || process.env.DISCORD_GUILD_ID || '1576317082662998076';
const ALL_STEPS = ['names', 'roles', 'members', 'gate', 'adult', 'buttons'];
const STEPS = new Set((args.get('steps') || ALL_STEPS.join(',')).split(',').map(s => s.trim()).filter(Boolean));
if (!TOKEN) { console.error('DISCORD_BOT_TOKEN is not set'); process.exit(2); }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function api(method: string, path: string, body?: unknown): Promise<any> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch(API + path, {
      method,
      headers: { authorization: `Bot ${TOKEN}`, 'user-agent': 'DiscordBot (quanty-setup, 1)', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), 'x-audit-log-reason': encodeURIComponent('Quanty: настройка сервера') },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (r.status === 429) { const j: any = await r.json().catch(() => ({})); await sleep(Math.ceil((Number(j.retry_after) || 1) * 1000) + 250); continue; }
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }
  throw new Error(`${method} ${path}: rate limited`);
}
const log = (s: string) => console.log(s);
const act = async (what: string, f: () => Promise<unknown>) => { log(`${APPLY ? '→' : '[dry]'} ${what}`); if (APPLY) await f(); };

async function rollback(file: string) {
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { channels?: { id: string; name: string; permission_overwrites: Overwrite[] }[]; names?: { id: string; name: string }[] };
  for (const c of saved.names || []) await act(`rename back (${c.id}) -> "${c.name}"`, () => api('PATCH', `/channels/${c.id}`, { name: c.name }));
  for (const c of saved.channels || []) await act(`restore overwrites #${c.name} (${c.id})`, () => api('PATCH', `/channels/${c.id}`, { permission_overwrites: c.permission_overwrites }));
  log(APPLY ? 'rollback done' : 'dry run: add --apply to restore');
}

async function main() {
  if (args.has('rollback')) return rollback(args.get('rollback')!);
  const me = await api('GET', '/users/@me');
  const guild = await api('GET', `/guilds/${GUILD}`);
  log(`guild "${guild.name}" (${GUILD}), bot ${me.username} (${me.id}), mode: ${APPLY ? 'APPLY' : 'dry run'}, steps: ${[...STEPS].join(',')}`);

  // roles
  const roles = await api('GET', `/guilds/${GUILD}/roles`) as { id: string; name: string }[];
  const plan = planRoles(roles);
  if (STEPS.has('roles')) {
    for (const spec of plan.create) await act(`create role "${spec.name}"`, async () => { const r = await api('POST', `/guilds/${GUILD}/roles`, roleCreateBody(spec)); plan.found[spec.key] = r.id; });
    if (!plan.create.length) log('roles: all present');
  }
  // Dry run: show the gate / 18+ plan even before the roles exist (placeholder ids, nothing is sent).
  const memberRole = plan.found[MEMBER_ROLE.key] || (APPLY ? '' : 'NEW_MEMBER_ROLE');
  const adultRole = plan.found[ADULT_ROLE.key] || (APPLY ? '' : 'NEW_ADULT_ROLE');
  const missing = ALL_ROLES.filter(s => !plan.found[s.key]).map(s => s.name);
  if (missing.length) log(`roles still missing${APPLY ? '' : ' (created on --apply)'}: ${missing.join(', ')}`);

  // members
  if (STEPS.has('members')) {
    if (!memberRole && APPLY) throw new Error('Member role missing');
    let after = '0';
    let count = 0;
    for (;;) {
      const page = await api('GET', `/guilds/${GUILD}/members?limit=1000&after=${after}`) as any[];
      for (const m of page) {
        if (m.user?.bot || (memberRole && m.roles.includes(memberRole))) continue;
        count++;
        await act(`give Member to ${m.user?.username} (${m.user?.id})`, () => api('PUT', `/guilds/${GUILD}/members/${m.user.id}/roles/${memberRole}`));
      }
      if (page.length < 1000) break;
      after = page[page.length - 1].user.id;
    }
    if (!count) log('members: everyone already has Member');
  }

  let channels = await api('GET', `/guilds/${GUILD}/channels`) as Chan[];

  // names
  if (STEPS.has('names')) {
    const renames = planRenames(channels);
    if (!renames.length) log('names: all bilingual already');
    else {
      if (APPLY) {
        const file = `discord-names-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
        writeFileSync(file, JSON.stringify({ kind: 'names', guild: GUILD, names: channels.map(c => ({ id: c.id, type: c.type, name: c.name })) }, null, 1));
        log(`backup of previous names: ${file}`);
      }
      for (const r of renames) await act(`rename "${r.before}" -> "${r.after}" (${r.id})`, () => api('PATCH', `/channels/${r.id}`, { name: r.after }));
      if (APPLY) channels = await api('GET', `/guilds/${GUILD}/channels`) as Chan[];
    }
  }
  const backup: { channels: { id: string; name: string; permission_overwrites: Overwrite[] }[] } = { channels: [] };
  const saveBackup = () => {
    if (!APPLY || !backup.channels.length) return;
    const file = `discord-setup-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    writeFileSync(file, JSON.stringify(backup, null, 1));
    log(`backup of previous overwrites: ${file}`);
  };

  // gate
  if (STEPS.has('gate')) {
    if (!memberRole) log('gate: skipped, Member role does not exist yet (run with --apply, roles step)');
    else {
      if (!STEPS.has('members')) log('⚠️ gate without the members step: people without Member lose access to the hidden channels');
      const changes = planGate(channels, GUILD, memberRole, me.id);
      for (const c of changes) backup.channels.push({ id: c.id, name: c.name, permission_overwrites: c.before });
      saveBackup();
      for (const c of changes) await act(`gate #${c.name} (${c.id}): @everyone -View, Member +View`, () => api('PATCH', `/channels/${c.id}`, { permission_overwrites: c.after }));
      if (!changes.length) log('gate: already in place');
    }
  }

  // adult
  if (STEPS.has('adult')) {
    if (!adultRole) log('adult: skipped, 18+ role does not exist yet (run with --apply, roles step)');
    else {
      let cat = channels.find(c => Number(c.type) === 4 && c.name === ADULT_CATEGORY);
      const catOw = adultOverwrites(GUILD, adultRole, me.id, false);
      if (!cat) await act(`create category "${ADULT_CATEGORY}"`, async () => { cat = await api('POST', `/guilds/${GUILD}/channels`, { name: ADULT_CATEGORY, type: 4, permission_overwrites: catOw }); });
      else log(`adult: category exists (${cat.id})`);
      for (const spec of ADULT_CHANNELS) {
        const ow = adultOverwrites(GUILD, adultRole, me.id, spec.readOnly);
        const existing = cat ? findAdultChannel(channels, cat.id, spec) : undefined;
        if (!existing) await act(`create NSFW channel #${spec.name}`, () => api('POST', `/guilds/${GUILD}/channels`, { name: spec.name, type: 0, nsfw: true, topic: spec.topic, parent_id: cat?.id, permission_overwrites: ow }));
        else if (!existing.nsfw) {
          backup.channels.push({ id: existing.id, name: existing.name, permission_overwrites: existing.permission_overwrites || [] });
          await act(`mark #${spec.name} NSFW and hide it`, () => api('PATCH', `/channels/${existing.id}`, { nsfw: true, permission_overwrites: ow }));
        } else log(`adult: #${spec.name} exists`);
      }
    }
  }

  // buttons
  if (STEPS.has('buttons')) {
    const ch = resolveChannels(channels as any);
    if (!ch.rules) log('buttons: #📜правила・rules not found');
    else {
      const recent = await api('GET', `/channels/${ch.rules}/messages?limit=50`) as any[];
      const has = (cid: string) => recent.some(m => m.author?.id === me.id && JSON.stringify(m.components || []).includes(`"${cid}"`));
      if (!has(GATE.rules)) await act('post "✅ Принять правила / Accept rules" in #📜правила・rules', () => api('POST', `/channels/${ch.rules}/messages`, rulesGateMessage()));
      else log('buttons: rules button already posted');
      if (!has(GATE.age)) await act('post "Мне есть 18 / I am 18+" in #📜правила・rules', () => api('POST', `/channels/${ch.rules}/messages`, ageGateMessage()));
      else log('buttons: 18+ button already posted');
    }
  }
  log(APPLY ? 'done' : 'dry run finished: nothing changed. Add --apply to run it.');
}

main().catch(e => { console.error(String(e?.message || e).replaceAll(TOKEN, '<token>')); process.exit(1); });
