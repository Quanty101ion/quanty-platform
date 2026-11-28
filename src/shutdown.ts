/**
 * Shutdown hooks. Modules that own background work (Discord client, publish-queue timers,
 * channel scheduler) register a stop function here; server.ts runs them all at the very
 * start of the SIGTERM drain, before it waits for in-flight HTTP requests.
 * Hooks run in parallel, never throw out of here, and are bounded by a timeout.
 */
import { logError } from './net.ts';

export type ShutdownHook = () => unknown | Promise<unknown>;
const hooks = new Map<ShutdownHook, string>();
let ran = false;

/** Register fn to run when the drain starts. Returns an unsubscribe function. */
export function onShutdown(fn: ShutdownHook, name = fn.name || 'hook'): () => void {
  hooks.set(fn, name);
  return () => { hooks.delete(fn); };
}

export const shutdownStarted = () => ran;

/** Run every hook once (later calls are no-ops). Resolves after all settle or after timeoutMs. */
export async function runShutdownHooks(timeoutMs = 3_000): Promise<void> {
  if (ran) return;
  ran = true;
  const list = [...hooks.entries()];
  const all = Promise.allSettled(list.map(async ([fn, name]) => {
    try { await fn(); }
    catch (e) { logError('shutdown', `${name}: ${e instanceof Error ? e.message : String(e)}`); }
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>(r => { timer = setTimeout(() => { console.warn(`[shutdown] hooks still running after ${timeoutMs} ms, continuing`); r(); }, timeoutMs); timer.unref?.(); });
  await Promise.race([all.then(() => undefined), limit]);
  if (timer) clearTimeout(timer);
}

/** Names of registered hooks (diagnostics/tests). */
export const shutdownHookNames = () => [...hooks.values()];

/** Tests only. */
export function _resetShutdownHooks() { hooks.clear(); ran = false; }
