import { secretEquals } from './net.ts';
export { secretEquals };

export function ownerTelegramId(): number | null {
  const n = Number(process.env.OWNER_TELEGRAM_ID || 0);
  return Number.isInteger(n) && n > 0 ? n : null;
}
export function ownerDiscordId(): string {
  return (process.env.OWNER_DISCORD_ID || '').trim();
}
export function isTelegramOwner(id: number | string | undefined | null): boolean {
  const owner = ownerTelegramId();
  return owner != null && Number(id) === owner;
}
export function isDiscordOwner(id: string | number | undefined | null): boolean {
  const owner = ownerDiscordId();
  return !!owner && String(id) === owner;
}
