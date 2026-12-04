import { errorBoth, errorEn } from './i18n.ts';
import { COMMANDS, handleCommand, handleButton, handleSelect, crosspostPayload, crosspostChannelId, inviteUrl, setInviteUrl, levelChannelId, levelUpPayload, discordIdFor, kvGet, kvSet, isCommunityGuild } from './discord-logic.ts';
import { awardXp, onLevelUp, rolePlan, lastWeekChampion, weekStart, rememberDiscordArt, isDiscordArt } from './community.ts';
import { onArtPublished, addIdea, getIdea } from './features.ts';
import { notifyOwnerIdea } from './telegram.ts';
import { tg, TOKEN as TG_TOKEN, uploadTimeoutMs } from './tgapi.ts';
import { setDiscordSender } from './publish.ts';
import { setDiscordEngagement } from './artmeta.ts';
import { isShuttingDown, reportError, setDiscordStatus } from './monitor.ts';
import { checkBot } from './ratelimit.ts';
import { errText, fetchWithTimeout, logError, retryConnect } from './net.ts';
import { onShutdown } from './shutdown.ts';
import { discordFilterOn, dcVerdict, dcStrike, dcPlan, dcAdminHtml } from './discord-filter.ts';
import { noteJoin, raidActive, isRaider, hasLink, raidStartHtml } from './antiraid.ts';
import { logMod, modSetting } from './modlog.ts';
import { adminChatId } from './community-chats.ts';
import { ownerDiscordId } from './auth.ts';
import { h as hEsc } from './format.ts';
import {
  ALL_ROLES, planRoles, roleCreateBody, resolveChannels, pickArtChannel, isGateButton, gateAction, welcomeDm, welcomePublic,
  pickArtOfWeek, artOfWeekPayload, ideaPostPayload, ideaThanks, IDEA_LIKE, type ChannelMap, type DcArtCandidate,
} from './discord-server.ts';
import {
  storeRoleIds, memberRoleId, adultRoleId, levelTiers, recordIdeaPost, ideaForPost, setIdeaPostLikes,
  dueArtOfWeek, claimArtOfWeek, finishArtOfWeek, galleryScores, artOfWeekSlot, artOfWeekRow,
} from './discord-community.ts';

const TOO_FAST = 'Слишком часто. Подожди немного. / Too fast, please wait a bit.';
let discordClient: { destroy: () => Promise<void> | void } | null = null;
let championTimer: ReturnType<typeof setInterval> | null = null;
let discordStopped = false;
/** Privileged intents (Server Members, Message Content) actually granted on this connection. */
let privilegedActive = false;
export const discordPrivilegedIntents = () => privilegedActive;

/** Tests: a fake gateway client, so shutdown can be asserted without logging in. */
export function _setDiscordClient(c: { destroy: () => Promise<void> | void } | null) { discordClient = c; }

/** Stop the gateway client and its timers. Safe to call before/while startDiscord() runs. */
export async function stopDiscord() {
  discordStopped = true;
  dcAdmin = null;
  if (championTimer) { clearInterval(championTimer); championTimer = null; }
  const c = discordClient;
  discordClient = null;
  if (!c) return;
  try { await c.destroy(); } catch (e) { logError('discord', e); }
}
onShutdown(stopDiscord, 'discord');

export const discordEnabled = () => !!process.env.DISCORD_BOT_TOKEN;

/** Admin panel hooks, set once the gateway is ready (null = bot not connected). */
export type DiscordAdmin = {
  status: () => Promise<any>;
  artPreview: () => Promise<any>;
  artRun: (force: boolean) => Promise<any>;
};
let dcAdmin: DiscordAdmin | null = null;
export const discordAdmin = () => dcAdmin;
export function _setDiscordAdmin(a: DiscordAdmin | null) { dcAdmin = a; }

/** Gateway close 4014 / "Used disallowed intents": the Developer Portal toggles are off. */
export const isDisallowedIntents = (e: any) => e?.code === 'DisallowedIntents' || e?.code === 4014 || /disallowed intents|privileged intent/i.test(String(e?.message || e || ''));
/** DISCORD_PRIVILEGED_INTENTS=0 never asks for Server Members / Message Content. Default: ask, fall back when refused. */
export const wantPrivilegedIntents = (env: Record<string, string | undefined> = process.env) => !['0', 'false', 'no', 'off'].includes(String(env.DISCORD_PRIVILEGED_INTENTS ?? '').trim().toLowerCase());

/** Optional Discord bot. Starts only when DISCORD_BOT_TOKEN is set. Logic lives in discord-logic.ts / discord-server.ts. */
export async function startDiscord() {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) { setDiscordStatus('disabled'); console.log('[discord] disabled (no DISCORD_BOT_TOKEN)'); return; }
  setDiscordStatus('starting');
  try {
    const d = await import('discord.js');
    if (discordStopped) return;
    let privileged = wantPrivilegedIntents();
    try {
      await connect(d, token, privileged);
    } catch (e) {
      if (!privileged || !isDisallowedIntents(e) || discordStopped) throw e;
      console.warn('[discord] privileged intents are off in the Developer Portal: running without welcome DMs and #идеи-артов messages');
      reportError('discord', 'в Developer Portal выключены Server Members / Message Content intents: приветствие и идеи из сообщений не работают').catch(() => {});
      const old = discordClient; discordClient = null;
      try { await old?.destroy(); } catch {}
      privileged = false;
      await connect(d, token, false);
    }
  } catch (e: any) {
    const message = errText(e);
    setDiscordStatus('error', message);
    console.error(`[discord] start error: ${message}`);
    await reportError('discord', `не удалось запустить: ${message}`).catch(() => {});
  }
}

let hooksWired = false;
let current: any = null;
let channels: ChannelMap = {};
let lastChannelScan = 0;

async function connect(d: any, token: string, privileged: boolean) {
  const { Client, GatewayIntentBits, REST, Routes, Partials } = d as any;
  // One REST timeout for all calls; art cross-posts upload files up to 10 MB, so use the upload timeout (~60 s).
  const timeout = uploadTimeoutMs();
  // discord.js REST retries timeouts and 5xx on its own, including message sends: a timed-out
  // post may already be in the channel. No hidden retries here; callers decide.
  const retries = 0;
  // GuildMessages: activity XP. Reactions: XP for art reactions, 👍 on ideas. Privileged (when allowed):
  // GuildMembers = welcome on join, MessageContent = plain messages in #идеи-артов become ideas.
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions];
  if (privileged) intents.push(GatewayIntentBits.GuildMembers, GatewayIntentBits.MessageContent);
  const client = new Client({
    intents,
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User, Partials.GuildMember],
    rest: { timeout, retries },
  });
  discordClient = client;
  current = client;
  privilegedActive = privileged;
  const rest = new REST({ version: '10', timeout, retries }).setToken(token);
  const primary = () => client.guilds.cache.first()?.id;
  const community = (guildId: string | null | undefined) => isCommunityGuild(guildId, primary());

  const registerFor = async (guildId: string) => {
    console.log(`[discord] guild: "${client.guilds.cache.get(guildId)?.name}" (${guildId})`);
    try { await rest.put(Routes.applicationGuildCommands(client.user.id, guildId), { body: COMMANDS }); console.log(`[discord] commands registered in guild ${guildId}`); }
    catch (e) {
      logError('discord', e);
      reportError('discord', `команды не зарегистрированы: ${errText(e)}`).catch(() => {});
    }
  };
  client.on('error', (e: any) => {
    const message = errText(e);
    setDiscordStatus('error', message);
    reportError('discord', message).catch(() => {});
  });
  client.on('shardDisconnect', () => {
    if (isShuttingDown()) return;
    setDiscordStatus('disconnected');
    // Short drops reconnect by themselves; the monitor watcher alerts only on a long outage.
    reportError('discord', 'соединение с Discord разорвано', { alert: false }).catch(() => {});
  });
  client.once('clientReady', async () => {
    setDiscordStatus('ready');
    const link = inviteUrl(client.user.id);
    setInviteUrl(link);
    console.log(`[discord] logged in as ${client.user.tag}; invite: ${link}; privileged intents: ${privileged ? 'on' : 'off'}`);
    console.log(`[discord] guilds: ${client.guilds.cache.size}${client.guilds.cache.size ? '' : ' (bot is not on any server yet - use the invite link)'}`);
    for (const g of client.guilds.cache.values()) await registerFor(g.id);
    await ensureRoles().catch(e => console.error('[discord] roles setup failed', e?.message));
    await scanChannels(true).catch(() => {});
    const hourly = () => {
      rotateChampion().catch(e => console.error('[discord] champion rotation failed', e?.message));
      artOfWeekTick().catch(e => console.error('[discord] art of the week failed', e?.message));
    };
    hourly();
    if (championTimer) clearInterval(championTimer);
    championTimer = setInterval(hourly, 15 * 60_000);
    championTimer.unref?.();
  });

  // ---------- server helpers ----------
  const guild = async () => {
    const id = process.env.DISCORD_GUILD_ID;
    return id ? client.guilds.cache.get(id) ?? await client.guilds.fetch(id).catch(() => null) : client.guilds.cache.first() ?? null;
  };
  /** Channel ids by role (#арты, #объявления, #идеи-артов, #правила, #основной), re-read at most every 10 minutes. */
  async function scanChannels(force = false) {
    if (!force && Date.now() - lastChannelScan < 10 * 60_000) return channels;
    const g = await guild(); if (!g) return channels;
    const list = await g.channels.fetch().catch(() => null);
    if (!list) return channels;
    channels = resolveChannels([...list.values()].filter(Boolean).map((c: any) => ({ id: c.id, name: c.name, type: c.type })));
    lastChannelScan = Date.now();
    return channels;
  }
  /** Member, 18+ and level roles: created when missing (DISCORD_AUTO_ROLES=0 turns it off). Never renamed or deleted. */
  async function ensureRoles() {
    const g = await guild(); if (!g) return;
    const roles = await g.roles.fetch();
    const plan = planRoles([...roles.values()].map((r: any) => ({ id: r.id, name: r.name })));
    const auto = !['0', 'false', 'no', 'off'].includes(String(process.env.DISCORD_AUTO_ROLES ?? '').trim().toLowerCase());
    if (auto) {
      for (const spec of plan.create) {
        try {
          const b = roleCreateBody(spec);
          const r = await g.roles.create({ name: b.name, colors: { primaryColor: b.color }, hoist: b.hoist, mentionable: false, permissions: [], reason: 'Quanty: роли сервера' });
          plan.found[spec.key] = r.id;
          console.log(`[discord] role created: ${spec.key}`);
        } catch (e: any) { console.error(`[discord] role ${spec.key} not created`, e?.message); }
      }
    }
    storeRoleIds(plan.found);
    const missing = ALL_ROLES.filter(s => !plan.found[s.key]).map(s => s.key);
    if (missing.length) console.warn(`[discord] roles missing: ${missing.join(', ')}`);
  }
  const syncLevelRoles = async (member: any, level: number) => {
    if (!member) return;
    const plan = rolePlan(level, [...member.roles.cache.keys()], levelTiers());
    for (const r of plan.remove) await member.roles.remove(r, 'Quanty: уровень').catch((e: any) => console.error('[discord] role remove failed', e?.message));
    for (const r of plan.add) await member.roles.add(r, 'Quanty: уровень').catch((e: any) => console.error('[discord] role add failed', e?.message));
    return plan.add.length + plan.remove.length;
  };
  /** Rotating "champion of the week" role: on a new week the role moves to last week's #1 (if they have Discord). */
  async function rotateChampion() {
    const roleId = process.env.DISCORD_CHAMPION_ROLE_ID;
    if (!roleId) return;
    const week = String(weekStart());
    if (kvGet('dc.champion.week') === week) return;
    const g = await guild(); if (!g) return;
    const prev = kvGet('dc.champion.user');
    if (prev) { const m = await g.members.fetch(prev).catch(() => null); if (m) await m.roles.remove(roleId, 'Quanty: чемпион недели сменился').catch(() => {}); }
    const champ = lastWeekChampion();
    const discordId = champ ? discordIdFor(champ.userKey) : null;
    kvSet('dc.champion.user', '');
    if (discordId) {
      const m = await g.members.fetch(discordId).catch(() => null);
      if (m) { await m.roles.add(roleId, 'Quanty: чемпион недели'); kvSet('dc.champion.user', discordId); }
      const chId = levelChannelId();
      const ch = chId ? await client.channels.fetch(chId).catch(() => null) : null;
      if (m && ch?.isTextBased?.()) await ch.send({ content: `👑 Чемпион прошлой недели — <@${discordId}> (${champ!.weekXp} XP)!\n👑 Last week's champion: <@${discordId}> (${champ!.weekXp} XP)!`, allowed_mentions: { users: [discordId] } }).catch(() => {});
    }
    kvSet('dc.champion.week', week);
    console.log(`[discord] champion rotated${discordId ? '' : ' (no Discord champion this week)'}`);
  }

  /** "Art of the week": best art in #арты by reactions (+ gallery likes of the same art) goes to #объявления once per week. */
  async function artOfWeekTick(now = Date.now()) {
    const due = dueArtOfWeek(now);
    if (!due) return;
    return artOfWeekFor(due, now);
  }
  async function artOfWeekCandidates(due: { start: number; end: number }) {
    const ch = await scanChannels();
    if (!ch.art || !ch.announce) throw new Error('#арты или #объявления не найдены');
    const candidates = await collectArtCandidates(ch.art, due.start, due.end);
    return { ch, candidates, winner: pickArtOfWeek(candidates, galleryScores(due.start, due.end)) };
  }
  async function artOfWeekFor(due: { weekKey: string; start: number; end: number }, now = Date.now()) {
    const ch = await scanChannels();
    if (!ch.art || !ch.announce) { console.warn('[discord] art of the week: #арты or #объявления not found'); return { ok: false, error: '#арты или #объявления не найдены' }; }
    if (!claimArtOfWeek(due.weekKey, now)) return { ok: false, error: 'неделя уже обработана' };
    let winner;
    try {
      winner = (await artOfWeekCandidates(due)).winner;
    } catch (e) {
      finishArtOfWeek(due.weekKey, 'failed', { error: errText(e) });
      throw e;
    }
    if (!winner) { finishArtOfWeek(due.weekKey, 'empty'); console.log(`[discord] art of the week ${due.weekKey}: no reactions`); return { ok: true, posted: false, reason: 'нет реакций' }; }
    let bytes: Uint8Array | undefined;
    try {
      if (winner.imageUrl) {
        const r = await retryConnect(() => fetchWithTimeout(winner.imageUrl!, {}, uploadTimeoutMs()));
        if (r.ok) bytes = new Uint8Array(await r.arrayBuffer());
      } else if (winner.fileId) bytes = await telegramFile(winner.fileId);
    } catch (e) { logError('discord', e); }
    const target = await client.channels.fetch(ch.announce).catch(() => null);
    if (!target?.isTextBased?.()) { finishArtOfWeek(due.weekKey, 'failed', { error: 'announce channel unavailable' }); return { ok: false, error: 'канал объявлений недоступен' }; }
    try {
      const g = await guild();
      const sent = await target.send({ ...artOfWeekPayload(winner, due.weekKey, g?.id ?? null, !!bytes), ...(bytes ? { files: [{ attachment: Buffer.from(bytes), name: 'art-of-week.jpg' }] } : {}) });
      finishArtOfWeek(due.weekKey, 'posted', { messageId: String(sent?.id || ''), winner });
      console.log(`[discord] art of the week ${due.weekKey} posted (score ${winner.score})`);
      return { ok: true, posted: true, messageId: String(sent?.id || ''), winner };
    } catch (e) {
      // The post may already be in the channel (timeout): never retried automatically.
      finishArtOfWeek(due.weekKey, 'uncertain', { error: errText(e), winner });
      throw e;
    }
  }
  dcAdmin = {
    async status() {
      const g = await guild();
      const roles = g ? await g.roles.fetch().catch(() => null) : null;
      const me = g ? await g.members.fetchMe().catch(() => null) : null;
      const ch = await scanChannels(true).catch(() => channels);
      const plan = roles ? planRoles([...roles.values()].map((r: any) => ({ id: r.id, name: r.name }))) : null;
      return {
        user: client.user?.tag ?? null, privilegedIntents: privilegedActive, ping: client.ws?.ping ?? null,
        guild: g ? { id: g.id, name: g.name, members: g.memberCount ?? null } : null,
        botPermissions: me?.permissions?.toArray?.() ?? null, botTopRole: me?.roles?.highest ? { name: me.roles.highest.name, position: me.roles.highest.position } : null,
        roles: ALL_ROLES.map(spec => {
          const id = plan?.found[spec.key] ?? null;
          const r = id && roles ? roles.get(id) : null;
          return { key: spec.key, name: spec.name, id, members: r?.members?.size ?? null, position: r?.position ?? null };
        }),
        channels: ch,
      };
    },
    async artPreview() {
      const slot = artOfWeekSlot();
      const row = artOfWeekRow(slot.weekKey);
      const { candidates, winner } = await artOfWeekCandidates(slot);
      return { week: slot.weekKey, status: row?.status ?? null, candidates: candidates.length, winner };
    },
    async artRun(force: boolean) {
      const slot = artOfWeekSlot();
      const row = artOfWeekRow(slot.weekKey);
      if (row && row.status !== 'failed' && !force) return { ok: false, error: `неделя ${slot.weekKey} уже: ${row.status}` };
      // force: a separate key, so the original row (posted/uncertain) stays as history
      const key = row && row.status !== 'failed' ? `${slot.weekKey}#${Date.now()}` : slot.weekKey;
      return artOfWeekFor({ ...slot, weekKey: key });
    },
  };
  /** Bot posts with an image in the art channel inside [start, end), with their reaction count (bot's own excluded). */
  async function collectArtCandidates(channelId: string, start: number, end: number): Promise<DcArtCandidate[]> {
    const ch = await client.channels.fetch(channelId);
    if (!ch?.messages?.fetch) return [];
    const out: DcArtCandidate[] = [];
    let before: string | undefined;
    for (let page = 0; page < 5; page++) {
      const batch = await ch.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
      if (!batch?.size) break;
      let oldest = Infinity;
      for (const m of batch.values()) {
        const at = Number(m.createdTimestamp);
        oldest = Math.min(oldest, at);
        if (at < start || at >= end || m.author?.id !== client.user.id) continue;
        const att = [...(m.attachments?.values?.() ?? [])].find((a: any) => String(a.contentType || '').startsWith('image/') || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(String(a.url || '')));
        const embedImg = m.embeds?.find?.((e: any) => e.image?.url)?.image?.url;
        const imageUrl = att?.url || (embedImg && !String(embedImg).startsWith('attachment://') ? embedImg : undefined);
        if (!imageUrl) continue;
        let reactions = 0;
        for (const r of m.reactions?.cache?.values?.() ?? []) reactions += Math.max(0, (Number(r.count) || 0) - (r.me ? 1 : 0));
        const caption = String(m.content || m.embeds?.[0]?.description || m.embeds?.[0]?.title || '').slice(0, 300);
        out.push({ messageId: m.id, channelId, reactions, postedAt: at, imageUrl, caption });
      }
      if (oldest < start) break;
      before = batch.last()?.id;
      if (!before) break;
    }
    return out;
  }

  // ---------- events ----------
  const tgAdmin = async (html: string) => {
    const adm = adminChatId();
    if (adm && TG_TOKEN) await tg('sendMessage', { chat_id: adm, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }).catch(() => {});
  };
  const exempt = (m: any) => String(m.author?.id) === ownerDiscordId() || !!m.member?.permissions?.has?.('ManageMessages');
  /** Word filter + raid link filter. Returns true when the message was removed. */
  async function filterMessage(m: any, name: string): Promise<boolean> {
    if (exempt(m)) return false;
    const uid = String(m.author.id);
    if (raidActive('dc') && isRaider('dc', uid) && hasLink(m.content)) {
      await m.delete().catch(() => {});
      logMod({ platform: 'dc', chatId: m.channelId, userId: uid, name, action: 'delete', reason: 'анти-рейд: ссылка от новичка / anti-raid: link from a newcomer' });
      return true;
    }
    if (!discordFilterOn()) return false;
    const v = dcVerdict(m.content);
    if (!v) return false;
    const strike = v.kind === 'stop' ? dcStrike(uid) : 1;
    const plan = dcPlan(v, strike, `<@${uid}>`);
    await m.delete().catch(() => {});
    if (plan.timeoutMs && m.member?.moderatable !== false) await m.member?.timeout?.(plan.timeoutMs, `${plan.reasonEn}: ${v.word}`.slice(0, 500)).catch(() => {});
    const note = await m.channel?.send?.({ content: plan.notice, allowedMentions: { users: [uid] } }).catch(() => null);
    const keep = modSetting('notice_seconds') * 1000;
    if (note) { if (keep <= 0) note.delete().catch(() => {}); else setTimeout(() => note.delete().catch(() => {}), keep).unref?.(); }
    logMod({ platform: 'dc', chatId: m.channelId, userId: uid, name, action: plan.action, reason: `${plan.reasonRu} / ${plan.reasonEn}`, word: v.word, until: plan.timeoutMs ? Date.now() + plan.timeoutMs : null });
    await tgAdmin(dcAdminHtml(plan, name, uid, v.word, hEsc));
    console.log(`[discord] word filter: ${plan.action}`); // the word is not logged
    return true;
  }
  client.on('messageCreate', async (m: any) => {
    if (!community(m.guildId) || m.author?.bot || m.system || m.webhookId) return; // other servers never give XP
    const name = m.member?.displayName || m.author.globalName || m.author.username;
    if (await filterMessage(m, name).catch(e => { logError('discord-filter', e); return false; })) return;
    const res = awardXp(`dc:${m.author.id}`, 'discord_message', { name });
    // Keep the level role in step (also for people who levelled up before roles existed).
    // A level-up is handled by the onLevelUp hook; otherwise only fix a missing/stale tier role (cheap, from cache).
    if (!res.leveledUp && m.member) { try { await syncLevelRoles(m.member, res.level); } catch {} }
    const ch = await scanChannels().catch(() => channels);
    if (ch.ideas && m.channelId === ch.ideas) await ideaFromMessage(m, name).catch(e => logError('discord', e));
  });
  async function ideaFromMessage(m: any, name: string) {
    const text = String(m.content || '').trim();
    if (!text || text.startsWith('/')) return; // no Message Content intent -> empty content; slash text is not an idea
    if (!checkBot('dc', String(m.author.id), String(m.channelId), `idea-msg:${text.slice(0, 100)}`).ok) return;
    const r = addIdea('dc', `dc:${m.author.id}`, name, text);
    if (!r.ok) {
      const warn = await m.reply({ content: errorEn(r.error) ? errorBoth(r.error) : `⚠️ ${r.error}\n⚠️ Idea not saved: too short, too long, duplicate or daily limit.`, allowed_mentions: { replied_user: false } }).catch(() => null);
      if (warn) setTimeout(() => warn.delete().catch(() => {}), 20_000).unref?.();
      return;
    }
    recordIdeaPost(m.id, r.id, m.channelId);
    await m.react(IDEA_LIKE).catch(() => {});
    await notifyOwnerIdea(getIdea(r.id));
  }
  const reactionChanged = async (r: any, u: any, added: boolean) => {
    if (u?.bot || !community(r?.message?.guildId)) return;
    const ch = await scanChannels().catch(() => channels);
    const msgId = String(r.message?.id || '');
    // 👍 on an idea post: keep the like count for /api/ideas/top.
    if (ch.ideas && r.message?.channelId === ch.ideas && r.emoji?.name === IDEA_LIKE && ideaForPost(msgId) != null) {
      try { if (r.partial) await r.fetch(); } catch {}
      const n = r.partial ? null : Math.max(0, (Number(r.count) || 0) - (r.me ? 1 : 0));
      if (n != null) setIdeaPostLikes(msgId, n);
      else if (!added) { /* reaction removed entirely: count is gone */ setIdeaPostLikes(msgId, 0); }
    }
    if (!added) return;
    let art = isDiscordArt(msgId);
    if (!art && ch.art && r.message?.channelId === ch.art) {
      // Arts moved into #арты by hand were never remembered: any bot post with an image there counts.
      try {
        const msg = r.message.partial ? await r.message.fetch() : r.message;
        art = msg?.author?.id === client.user.id && (msg.attachments?.size > 0 || !!msg.embeds?.some?.((e: any) => e.image));
        if (art) rememberDiscordArt(msgId);
      } catch {}
    }
    if (art) awardXp(`dc:${u.id}`, 'art_reaction', { eventKey: `dc:${msgId}`, name: u.globalName || u.username });
  };
  client.on('messageReactionAdd', (r: any, u: any) => { reactionChanged(r, u, true).catch(e => logError('discord', e)); });
  client.on('messageReactionRemove', (r: any, u: any) => { reactionChanged(r, u, false).catch(e => logError('discord', e)); });
  client.on('guildCreate', (g: any) => registerFor(g.id));
  // Needs the Server Members intent; without it the event never fires (the rules button still works).
  client.on('guildMemberAdd', async (member: any) => {
    if (member.user?.bot || !community(member.guild?.id)) return;
    if (noteJoin('dc', String(member.user?.id || member.id)) === 'start') { console.log('[antiraid] dc raid mode on'); await tgAdmin(raidStartHtml('dc')); }
    const ch = await scanChannels().catch(() => channels);
    await member.send(welcomeDm(member.displayName || member.user?.username || '', ch.rules)).catch(() => {}); // DMs may be closed
  });

  const limited = async (i: any, fingerprint: string) => {
    const decision = checkBot('dc', String(i.user.id), String(i.channelId || i.user.id), fingerprint);
    if (decision.ok) return false;
    if (decision.notify) await i.reply({ content: TOO_FAST, flags: 64 });
    else if (i.isButton() || i.isStringSelectMenu?.()) await i.deferUpdate();
    else await i.reply({ content: '⏳', flags: 64 });
    return true;
  };
  async function onGateButton(i: any) {
    const member = i.member?.roles?.cache ? i.member : await (await guild())?.members.fetch(i.user.id).catch(() => null);
    const has = (id: string | null) => !!(id && member?.roles?.cache?.has?.(id));
    const mRole = memberRoleId(), aRole = adultRoleId();
    const act = gateAction(i.customId, { memberRoleId: mRole, adultRoleId: aRole, hasMember: has(mRole), hasAdult: has(aRole) });
    if (!act) return;
    if (act.addRole) {
      try { await member.roles.add(act.addRole, 'Quanty: кнопка в #правила'); }
      catch (e) {
        logError('discord', e);
        const msg = { content: '⚠️ Не получилось выдать роль, напиши владельцу. / Could not give the role, please tell the owner.', components: [] };
        return act.mode === 'update' ? i.update(msg) : i.reply({ ...msg, flags: 64 });
      }
    }
    const body = { content: act.content, ...(act.components ? { components: act.components } : {}) };
    if (act.mode === 'update') await i.update(body); else await i.reply({ ...body, flags: 64 });
    if (act.announce && act.addRole) {
      const ch = await scanChannels().catch(() => channels);
      const general = ch.general ? await client.channels.fetch(ch.general).catch(() => null) : null;
      if (general?.isTextBased?.()) await general.send(welcomePublic(i.user.id)).catch(() => {});
    }
  }
  /** /idea in #идеи-артов: a public post that people vote on with 👍. Elsewhere: the private flow as before. */
  async function publicIdea(i: any, text: string) {
    const name = i.member?.displayName || i.user.globalName || i.user.username;
    const r = addIdea('dc', `dc:${i.user.id}`, name, text);
    if (!r.ok) return i.reply({ content: errorBoth(r.error), flags: 64 });
    await i.reply(ideaPostPayload(r.id, name, String(getIdea(r.id)?.text || text)));
    const msg = await i.fetchReply().catch(() => null);
    if (msg?.id) { recordIdeaPost(msg.id, r.id, i.channelId); await msg.react(IDEA_LIKE).catch(() => {}); }
    await i.followUp({ content: ideaThanks, flags: 64 }).catch(() => {});
    await notifyOwnerIdea(getIdea(r.id));
  }
  client.on('interactionCreate', async (i: any) => {
    try {
      if (i.isChatInputCommand()) {
        const text = i.options.getString?.('text') ?? '';
        if (await limited(i, `${i.commandName}:${text}`)) return;
        if (i.commandName === 'idea' && community(i.guildId)) {
          const ch = await scanChannels().catch(() => channels);
          if (ch.ideas && i.channelId === ch.ideas) return await publicIdea(i, text);
        }
        const payload = await handleCommand({
          name: i.commandName, userId: i.user.id, userName: i.user.globalName || i.user.username,
          text: i.options.getString?.('text') ?? undefined, channelId: i.options.getChannel?.('channel')?.id, currentChannelId: i.channelId,
          targetUserId: i.options.getUser?.('user')?.id, targetName: i.options.getUser?.('user') ? (i.options.getUser('user').globalName || i.options.getUser('user').username) : undefined,
          period: i.options.getString?.('period') ?? undefined, code: i.options.getString?.('code') ?? undefined, mode: i.options.getString?.('mode') ?? undefined,
          pollId: i.options.getInteger?.('id') ?? undefined, contestId: i.options.getInteger?.('contest') ?? undefined, title: i.options.getString?.('title') ?? undefined,
        }, { notifyIdea: notifyOwnerIdea });
        const { ephemeral, ...rest2 } = payload;
        await i.reply({ ...rest2, ...(ephemeral ? { flags: 64 } : {}) });
      } else if (i.isButton() || i.isStringSelectMenu?.()) {
        if (!community(i.guildId)) {
          await i.reply({ content: 'Голосование в Discord доступно на сервере Кванти. / Voting works on the Quanty server.', flags: 64 }).catch(() => {});
          return;
        }
        if (await limited(i, `${String(i.customId || '')}${i.values?.length ? ':' + i.values.join(',') : ''}`)) return;
        if (i.isButton() && isGateButton(i.customId)) return await onGateButton(i);
        const name = i.user.globalName || i.user.username;
        const payload = i.isButton() ? handleButton(i.customId, i.user.id, name) : handleSelect(i.customId, i.values || [], i.user.id, name);
        if (!payload) return;
        if ('ephemeral' in payload && payload.ephemeral) await i.reply({ content: payload.content, flags: 64 });
        else await i.update(payload);
      }
    } catch (e) { logError('discord', e); }
  });

  wireHooksOnce(client);
  await client.login(token);
}

async function telegramFile(fileId: string): Promise<Uint8Array | undefined> {
  if (!fileId || !TG_TOKEN) return undefined;
  const f = await tg('getFile', { file_id: fileId });
  if (!f.ok) return undefined;
  const r = await retryConnect(() => fetchWithTimeout(`https://api.telegram.org/file/bot${TG_TOKEN}/${f.result.file_path}`, {}, uploadTimeoutMs()));
  return r.ok ? new Uint8Array(await r.arrayBuffer()) : undefined;
}
/** Cross-post target: DISCORD_ART_CHANNEL_ID, /setchannel (never #основной while #арты exists), otherwise #арты. */
const artTarget = () => pickArtChannel(crosspostChannelId(), channels);

/** Process-wide hooks (art cross-post, level-ups, engagement): registered once, always use the live client. */
function wireHooksOnce(_first: any) {
  if (hooksWired) return;
  hooksWired = true;
  onLevelUp(async e => {
    const client = current;
    const discordId = discordIdFor(e.userKey);
    if (!discordId || !client?.isReady?.()) return;
    const id = process.env.DISCORD_GUILD_ID;
    const g = id ? client.guilds.cache.get(id) ?? await client.guilds.fetch(id).catch(() => null) : client.guilds.cache.first() ?? null;
    const m = g ? await g.members.fetch(discordId).catch(() => null) : null;
    if (m) {
      const plan = rolePlan(e.level, [...m.roles.cache.keys()], levelTiers());
      for (const r of plan.remove) await m.roles.remove(r, 'Quanty: уровень').catch((er: any) => console.error('[discord] role remove failed', er?.message));
      for (const r of plan.add) await m.roles.add(r, 'Quanty: уровень').catch((er: any) => console.error('[discord] role add failed', er?.message));
    }
    const chId = levelChannelId() || channels.general;
    if (chId && e.level > e.prevLevel) {
      const ch = await client.channels.fetch(chId).catch(() => null);
      if (ch?.isTextBased?.()) await ch.send(levelUpPayload(e, discordId)).catch((er: any) => console.error('[discord] level announce failed', er?.message));
    }
  });

  // cross-post published arts to the channel chosen with /setchannel (or #арты)
  onArtPublished(async info => {
    const client = current;
    if (info.kind !== 'art' || !client) return;
    const channelId = artTarget();
    if (!channelId) return;
    let bytes: Uint8Array | undefined = info.bytes;
    if (!bytes && info.fileId) {
      try { bytes = await telegramFile(info.fileId); } catch (e) { logError('discord', e); }
    }
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.()) return;
    const sent = await ch.send({ ...crosspostPayload(info, !!bytes), ...(bytes ? { files: [{ attachment: Buffer.from(bytes), name: 'art.jpg' }] } : {}) });
    if (sent?.id) rememberDiscordArt(sent.id);
  });

  // plain art cross-post (used by POST /api/publish-art): the same file, no text
  setDiscordSender(async (bytes, filename) => {
    const client = current;
    const channelId = artTarget();
    if (!channelId) return { status: 'skipped', reason: 'канал для кросспоста не выбран (/setchannel)' };
    if (!client?.isReady?.()) throw new Error('Discord ещё не подключился');
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.()) throw new Error('выбранный канал не текстовый или недоступен');
    const sent = await ch.send({ files: [{ attachment: Buffer.from(bytes), name: filename }] });
    if (sent?.id) rememberDiscordArt(sent.id);
    return { status: 'sent', messageId: sent?.id ? String(sent.id) : '' };
  });

  setDiscordEngagement(async (messageId: string) => {
    const client = current;
    if (!client?.isReady?.()) return null;
    const channelId = artTarget();
    if (!channelId) return null;
    const ch = await client.channels.fetch(channelId);
    if (!ch?.isTextBased?.() || !ch.messages?.fetch) return null;
    const msg = await ch.messages.fetch(messageId);
    let reactions = 0;
    const cache = msg?.reactions?.cache;
    if (cache) for (const r of cache.values()) reactions += Number(r.count) || 0;
    return { reactions };
  });
}
