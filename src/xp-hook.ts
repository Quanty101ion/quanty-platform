/**
 * Thin seam over community.awardXp (src/community.ts).
 * Gallery likes use the existing reasons like_given and like_received.
 * This file does not add XP reasons and does not edit community.ts.
 */
import { awardXp as award, type AwardOptions, type AwardResult } from './community.ts';

export type { AwardOptions, AwardResult };

/** Forwards to community.awardXp(userId, reason, opts). Never throws for normal input. */
export function awardXp(userId: string, reason: string, opts: AwardOptions = {}): AwardResult {
  return award(userId, reason, opts);
}

/** One new gallery like: XP for the liker and, when the author is someone else, for the author. */
export function awardGalleryLike(artId: number, user: { id: number; name: string }, authorKey: string, now = Date.now()) {
  const eventKey = `like:${artId}:${user.id}`;
  const liker = `tg:${user.id}`;
  awardXp(liker, 'like_given', {
    eventKey,
    ...(authorKey ? { targetUserId: authorKey } : {}),
    name: user.name,
    now,
  });
  if (authorKey && authorKey !== liker) {
    awardXp(authorKey, 'like_received', { eventKey, targetUserId: liker, now });
  }
}
