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
