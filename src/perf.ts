/**
 * Request timing (in-memory, no request bodies or ids): per route (numbers → :id) count, p50, p95, max and slow
 * requests over the last PERF_WINDOW_MIN (15) minutes. Shown in /api/admin/metrics and the Mini App metrics card.
 * The watcher alerts when overall p95 over the last 5 minutes is above MONITOR_SLOW_MS (1500) with 20+ requests.
 * POST /api/publish-art is kept in metrics but excluded from that overall p95: it waits on Telegram + Discord
 * uploads (~2 s is normal). It has its own threshold MONITOR_PUBLISH_SLOW_MS (15000) for real stalls.
 * Also a tiny TTL cache for anonymous public GETs (gallery feed), invalidated by any write to the same area.
 */
type Sample = { t: number; ms: number; status: number };
const samples = new Map<string, Sample[]>();
const MAX_PER_ROUTE = 2000;
const num = (k: string, def: number, min: number, max: number) => { const n = Number(process.env[k]); return Number.isFinite(n) && n >= min && n <= max ? n : def; };
export const slowMs = () => num('MONITOR_SLOW_MS', 1500, 50, 60_000);
/** Separate stall threshold for POST /api/publish-art (expected to wait on external uploads). */
export const publishSlowMs = () => num('MONITOR_PUBLISH_SLOW_MS', 15_000, 1_000, 300_000);
export const PUBLISH_ART_ROUTE = 'POST /api/publish-art';
const windowMs = () => num('PERF_WINDOW_MIN', 15, 1, 240) * 60_000;

export function routeKey(method: string, path: string): string {
  const p = path.replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\/[0-9a-f]{16,}(?=\/|$)/gi, '/:hash');
  const short = p.startsWith('/static/') ? '/static/*' : p.length > 60 ? p.slice(0, 60) : p;
  return `${method} ${short}`;
}
export function recordRequest(method: string, path: string, ms: number, status: number, now = Date.now()) {
  const k = routeKey(method, path);
  let arr = samples.get(k);
  if (!arr) { if (samples.size > 300) return; arr = []; samples.set(k, arr); }
  arr.push({ t: now, ms, status });
  if (arr.length > MAX_PER_ROUTE) arr.splice(0, arr.length - MAX_PER_ROUTE);
}
const pct = (sorted: number[], p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;
export type RouteStat = { route: string; count: number; p50: number; p95: number; max: number; slow: number; errors5xx: number };
export function perfStats(now = Date.now(), win = windowMs()) {
  const routes: RouteStat[] = [];
  const all: number[] = [];
  const alertMs: number[] = [];
  for (const [route, arr] of samples) {
    while (arr.length && now - arr[0].t > Math.max(win, 5 * 60_000)) arr.shift();
    const recent = arr.filter(s => now - s.t <= win);
    if (!recent.length) continue;
    const ms = recent.map(s => s.ms).sort((a, b) => a - b);
    all.push(...ms);
    if (route !== PUBLISH_ART_ROUTE) alertMs.push(...ms);
    routes.push({ route, count: ms.length, p50: Math.round(pct(ms, 0.5)), p95: Math.round(pct(ms, 0.95)), max: Math.round(ms[ms.length - 1]), slow: ms.filter(x => x >= slowMs()).length, errors5xx: recent.filter(s => s.status >= 500).length });
  }
  all.sort((a, b) => a - b);
  alertMs.sort((a, b) => a - b);
  routes.sort((a, b) => b.p95 - a.p95 || b.count - a.count);
  return {
    windowMin: Math.round(win / 60_000),
    slowMs: slowMs(),
    publishSlowMs: publishSlowMs(),
    total: all.length, p50: Math.round(pct(all, 0.5)), p95: Math.round(pct(all, 0.95)),
    alertTotal: alertMs.length, alertP50: Math.round(pct(alertMs, 0.5)), alertP95: Math.round(pct(alertMs, 0.95)),
    routes: routes.slice(0, 15),
  };
}
/** Alert text when the last 5 minutes are slow, else null. publish-art is excluded from overall p95. */
export function perfAlert(now = Date.now()): string | null {
  const s = perfStats(now, 5 * 60_000);
  const publish = s.routes.find(r => r.route === PUBLISH_ART_ROUTE);
  const publishHot = !!(publish && publish.p95 >= s.publishSlowMs);
  const generalHot = s.alertTotal >= 20 && s.alertP95 >= s.slowMs;
  if (!publishHot && !generalHot) return null;
  if (generalHot) {
    const worst = s.routes.find(r => r.route !== PUBLISH_ART_ROUTE);
    let msg = `Медленные ответы: p95 ${s.alertP95} мс за 5 мин (порог ${s.slowMs} мс), ${s.alertTotal} запросов${worst ? `; хуже всех ${worst.route} p95 ${worst.p95} мс` : ''}`;
    if (publishHot && publish) msg += `; ${PUBLISH_ART_ROUTE} p95 ${publish.p95} мс (порог ${s.publishSlowMs} мс)`;
    return `${msg} / Slow responses: p95 ${s.alertP95} ms in 5 min`;
  }
  return `Медленные ответы: ${PUBLISH_ART_ROUTE} p95 ${publish!.p95} мс за 5 мин (порог ${s.publishSlowMs} мс), ${publish!.count} запросов / Slow responses: ${PUBLISH_ART_ROUTE} p95 ${publish!.p95} ms in 5 min`;
}
export const _resetPerf = () => { samples.clear(); cache.clear(); };

// ---------- micro cache ----------
type Entry = { at: number; status: number; body: unknown; headers?: Record<string, string> };
const cache = new Map<string, Entry>();
export const cacheTtlMs = () => num('PUBLIC_CACHE_SECONDS', 15, 0, 600) * 1000;
export function cacheGet(key: string, now = Date.now()): Entry | null {
  const e = cache.get(key);
  if (!e) return null;
  if (now - e.at > cacheTtlMs()) { cache.delete(key); return null; }
  return e;
}
export function cachePut(key: string, e: Omit<Entry, 'at'>, now = Date.now()) {
  if (cacheTtlMs() <= 0) return;
  if (cache.size > 200) cache.clear();
  cache.set(key, { ...e, at: now });
}
export function cacheInvalidate(prefix: string) { for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k); }
export const cacheSize = () => cache.size;
