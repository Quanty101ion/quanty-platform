import { secretEquals } from './net.ts';
export { secretEquals };

/**
 * Owner identity. Rights come ONLY from numeric ids (Telegram / Discord).
 * Usernames and the VK id are for display and for protection (the owner can never be a moderation target),
 * never for granting rights: a matching nickname without the matching id is an ordinary user.
 */
export const DEFAULT_OWNER_TELEGRAM_ID = 6346641244;

/** OWNER_TELEGRAM_ID (or OWNER_TG_ID). Unset → 6346641244. Explicitly empty → no owner. */
export function ownerTelegramId(): number | null {
  const raw = process.env.OWNER_TELEGRAM_ID ?? process.env.OWNER_TG_ID ?? String(DEFAULT_OWNER_TELEGRAM_ID);
  const n = Number(String(raw).trim() || 0);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
export function ownerDiscordId(): string {
  return (process.env.OWNER_DISCORD_ID || '').trim();
}
/** Telegram @username of the owner, lowercase, without '@'. Display/protection only. */
export function ownerTelegramUsername(): string {
  return (process.env.OWNER_TG_USERNAME || '').trim().replace(/^@/, '').toLowerCase();
}
/** VK user id of the owner. Display/protection only (the platform does not take VK commands). */
export function ownerVkId(): string {
  return (process.env.OWNER_VK_ID || '').trim();
}
export function isTelegramOwner(id: number | string | undefined | null): boolean {
  const owner = ownerTelegramId();
  return owner != null && id != null && String(id).trim() !== '' && Number(id) === owner;
}
export function isDiscordOwner(id: string | number | undefined | null): boolean {
  const owner = ownerDiscordId();
  return !!owner && String(id) === owner;
}
/** True when a username belongs to the owner. Protection only: never use it to grant rights. */
export function isOwnerUsername(username: string | undefined | null): boolean {
  const own = ownerTelegramUsername();
  return !!own && String(username || '').replace(/^@/, '').toLowerCase() === own;
}
