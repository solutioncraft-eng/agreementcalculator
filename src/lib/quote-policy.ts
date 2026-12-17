import { approvalTriggers, type CalcResult, type TierResult, type Trigger } from "@/lib/pricing/engine";

/**
 * Lines for the "Why this needs approval" list on a quote. Applying the
 * per-user floor is noted separately and is not one of these reasons.
 */
export function approvalReviewLines<T extends { code: string; message: string }>(
  triggers: readonly T[],
): T[] {
  return approvalTriggers(triggers);
}

/**
 * Why a review submission is refused, or null when it can be filed.
 *
 * A co-managed offering under its user minimum uses the same review as every
 * other flag. The account manager has to write a justification for that
 * reason; other flags still submit with the notes field empty.
 */
export function reviewSubmissionError(args: {
  needsApproval: boolean;
  tier: Pick<TierResult, "label" | "available" | "minUsers"> | undefined;
  triggers: Pick<Trigger, "code">[];
  notes: string | undefined;
  users: number;
}): string | null {
  if (!args.needsApproval) {
    return "This configuration is within standard pricing — export it directly, no review needed.";
  }
  if (!args.tier) {
    return "That offering is not part of the published pricing version — reload the calculator.";
  }
  if (!args.tier.available) {
    return `${args.tier.label} sells to ${args.tier.minUsers} users or more — this quote has ${args.users}.`;
  }
  if (args.triggers.some((trigger) => trigger.code === "BELOW_MIN_USERS") && !args.notes?.trim()) {
    return "A justification is required to quote a co-managed offering under its user minimum.";
  }
  return null;
}

/**
 * How a saved quote is stamped when it is exported again.
 *
 * Leadership approval is a recorded decision. A quote completed from the
 * calculator — including one whose only note is that the floor was applied —
 * has none, so a later export stays standard pricing.
 */
export function savedExportApprovalState(hasApprovedReview: boolean): "STANDARD" | "APPROVED" {
  return hasApprovedReview ? "APPROVED" : "STANDARD";
}

/**
 * A saved quote exports the offering it was saved for. Pointing it at another
 * offering is a new calculator export, so an approved or completed quote cannot
 * be reused to price a different one.
 */
export function savedExportOfferingError(savedTierKey: string, requestedTierKey: string): string | null {
  if (savedTierKey === requestedTierKey) return null;
  return "This quote was saved for a different offering.";
}

/** The Documents panel on a saved quote. Completion is not the same as approval. */
export function documentsIntro(args: {
  exportable: boolean;
  canExport: boolean;
  leadershipApproved: boolean;
}): string {
  if (args.exportable && args.leadershipApproved) {
    return "Approved — exports are unlocked and stamped with this quote reference.";
  }
  if (args.exportable) {
    return "Within policy — exports are unlocked and stamped as standard pricing.";
  }
  if (!args.canExport) return "Only the submitter or a leader can export this quote.";
  return "Export stays locked until a leader approves this quote.";
}

/**
 * Why a fresh export — one that is not an already-approved quote — must be
 * refused. Approved quotes are a stored snapshot and do not pass through here:
 * changing the user count, offering or pricing means a new calculator export,
 * which is refused until that configuration is approved. A quote whose only
 * departure is the per-user floor being applied has `needsApproval` false, so
 * it exports directly and is saved as completed.
 */
export function freshExportBlock(
  result: Pick<CalcResult, "needsApproval">,
  tier: Pick<TierResult, "available" | "label" | "minUsers"> | undefined,
): { status: 400 | 403; error: string } | null {
  if (tier && !tier.available) {
    return {
      status: 400,
      error: `${tier.label} sells to ${tier.minUsers} users or more.`,
    };
  }
  if (result.needsApproval) {
    return {
      status: 403,
      error: "This configuration needs leadership approval before it can be exported.",
    };
  }
  return null;
}
