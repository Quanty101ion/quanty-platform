/**
 * Thin seam so the gallery can call community XP without editing src/community.ts
 * (that file belongs to feat/community / PR #1). Signature is awardXp(userId, reason, opts).
 *
 * The gallery like reason is registered here. After PR #1 merges, this file still
 * only adds the rule if community has not defined it.
 */
import { awardXp as award, XP_RULES, type AwardOptions, type AwardResult } from './community.ts';

if (!XP_RULES.like) {
  XP_RULES.like = { xp: 1, perDay: 20, cooldownMs: 5_000, title: 'Лайк арта' };
}

export type { AwardOptions, AwardResult };

/** Forwards to community.awardXp. userId is `tg:<id>` or `dc:<id>`. Never throws for normal input. */
export function awardXp(userId: string, reason: string, opts: AwardOptions = {}): AwardResult {
  return award(userId, reason, opts);
}
