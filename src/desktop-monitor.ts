import { timingSafeEqual } from 'node:crypto';

type Config = Readonly<Record<string, string | undefined>>;
type Reply = { code: number; body: unknown };
const scope = 'QH_DESKTOP_MONITOR_TOKEN';
const tokenShape = /^[A-Za-z0-9_-]{43,128}$/;
const endpoint = '/api/desktop/metrics';

function configuredKey(env: Config) {
  const token = env[scope];
  if (!token || !tokenShape.test(token)) return;
  // Reject a second use of the same credential, including the owner, publisher,
  // assistant, bot, backup and heartbeat keys. Never accept an admin fallback.
  for (const name of Object.keys(env)) {
    if (name === scope || !/(?:^|_)(?:TOKEN|KEY|SECRET|PASSWORD|ACCESS_KEY_ID)$/i.test(name)) continue;
    if (env[name]?.trim() === token) return;
  }
  return token;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
  return value as Record<string, unknown>;
}
function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw Error();
  return value;
}
function flag(value: unknown) {
  if (typeof value !== 'boolean') throw Error();
  return value;
}
function instant(value: unknown) {
  // monitor.ts emits UTC timestamps via Date.toISOString().
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
      || new Date(value).toISOString() !== value) throw Error();
  return value;
}
function choice(value: unknown, options: string[]) {
  if (typeof value !== 'string' || !options.includes(value)) throw Error();
  return value;
}

function snapshot(source: unknown) {
  const m = object(source), memory = object(m.memory), tg = object(m.telegram);
  const discord = object(m.discord), alerts = object(m.alerts);
  const update = tg.lastUpdateAt;
  // Build fresh objects from primitives. Logs, user IDs and provider errors stay on the server.
  return {
    capturedAt: new Date().toISOString(),
    uptimeSec: integer(m.uptimeSec),
    startedAt: instant(m.startedAt),
    memory: {
      rssMb: integer(memory.rssMb),
      limitMb: integer(memory.limitMb, 50, 65536), // alert threshold, not installed RAM
    },
    telegram: {
      mode: choice(tg.mode, ['full', 'webhook-reply', 'off']),
      lastUpdateAt: update === null ? null : instant(update),
    },
    discord: {
      configured: flag(discord.configured),
      state: choice(discord.state, ['starting', 'ready', 'error', 'disconnected', 'disabled']),
    },
    alerts: { enabled: flag(alerts.enabled) },
  };
}

/** Call after the existing HTTP rate limiter. Pass req.headersDistinct.authorization. */
export function desktopMonitor(method: string, url: URL, authorization: readonly string[] | undefined,
  metrics: () => unknown, env: Config): Reply {
  const token = configuredKey(env);
  if (!token || url.pathname !== endpoint) return { code: 404, body: { error: 'not found' } };
  const given = authorization?.length === 1
    ? /^Bearer ([A-Za-z0-9_-]{43,128})$/i.exec(authorization[0])?.[1] : undefined;
  if (!given || given.length !== token.length || !timingSafeEqual(Buffer.from(given), Buffer.from(token))) {
    return { code: 401, body: { error: 'unauthorized' } };
  }
  if (method !== 'GET') return { code: 405, body: { error: 'GET only' } };
  if (url.search || url.hash) return { code: 400, body: { error: 'invalid request' } };
  try {
    return { code: 200, body: snapshot(metrics()) };
  } catch {
    return { code: 503, body: { error: 'metrics unavailable' } };
  }
}
