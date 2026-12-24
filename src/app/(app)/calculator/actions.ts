"use server";

import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireTenant } from "@/lib/auth";
import { appUrl, sendMail } from "@/lib/email";
import { getActiveConfig } from "@/lib/pricing/config";
import { forTier } from "@/lib/pricing/engine";
import { calculate } from "@/lib/pricing/models";
import { newQuoteRef, purgeDate } from "@/lib/quote-records";
import { reviewSubmissionError } from "@/lib/quote-policy";
import { tierRatesFrom } from "@/lib/quotes";
import { submitQuoteSchema } from "@/lib/schemas";

export interface SubmitState {
  error?: string;
}

export async function submitForReview(_prev: SubmitState, formData: FormData): Promise<SubmitState> {
  const { user, tenant, db } = await requireTenant();

  const parsed = submitQuoteSchema.safeParse({
    clientName: formData.get("clientName"),
    notes: formData.get("notes") ?? undefined,
    requestedTierKey: formData.get("requestedTierKey"),
    inputs: {
      users: formData.get("users"),
      devices: formData.get("devices"),
      locations: formData.get("locations"),
      sgmPct: formData.get("sgmPct"),
      perUserFloor: formData.get("perUserFloor"),
      premiumPct: formData.get("premiumPct") ?? undefined,
      floorOverride: formData.get("floorOverride") === "true",
      addonMultiplier: formData.get("addonMultiplier"),
      markupMultiple: formData.get("markupMultiple"),
      bundleKey: formData.get("bundleKey"),
      termMonths: formData.get("termMonths") ?? 36,
    },
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the client name and inputs." };
  }

  const config = await getActiveConfig(db);
  if (!config) return { error: "No published pricing version — ask an administrator to publish one." };

  const { clientName, notes, requestedTierKey, inputs } = parsed.data;
  const result = forTier(calculate(config, inputs), requestedTierKey);
  const tier = result.tiers.find((t) => t.key === requestedTierKey);
  const blocked = reviewSubmissionError({
    needsApproval: result.needsApproval,
    tier,
    triggers: result.triggers,
    notes,
    users: inputs.users,
  });
  if (blocked || !tier) return { error: blocked ?? "Check the client name and inputs." };
  const tierRates = tierRatesFrom(result.tiers);
  const quote = await db.quoteRequest.create({
    data: {
      tenantId: tenant.id,
      ref: newQuoteRef(),
      clientName,
      notes: notes || null,
      users: inputs.users,
      devices: inputs.devices,
      locations: inputs.locations,
      sgmPct: inputs.sgmPct,
      perUserFloor: inputs.perUserFloor,
      premiumPct: inputs.premiumPct,
      floorOverride: inputs.floorOverride,
      addonMultiplier: inputs.addonMultiplier,
      markupMultiple: inputs.markupMultiple,
      bundleKey: inputs.bundleKey,
      termMonths: inputs.termMonths ?? 36,
      requestedTierKey,
      tierRates,
      triggers: result.triggers.map((t) => t.code),
      pricingVersionId: config.versionId,
      submittedById: user.id,
      purgeAfter: purgeDate(tenant.retentionMonths),
      reviews: {
        create: {
          tenantId: tenant.id,
          action: "SUBMITTED",
          comment: notes || null,
          actorId: user.id,
        },
      },
    },
  });

  await audit({
    action: "QUOTE_SUBMITTED",
    entity: "QuoteRequest",
    entityId: quote.id,
    summary: `${quote.ref} submitted for review — ${clientName}, ${tier.label} at ${tier.headlineRate.toFixed(0)}/mo`,
    after: {
      ref: quote.ref,
      triggers: result.triggers.map((t) => t.code),
      pricingVersion: config.versionLabel,
    },
    tenantId: tenant.id,
    actor: user,
  });

  // Reviewers are the people with a reviewing role *in this workspace*.
  const reviewers = await db.membership.findMany({
    where: { role: { in: ["LEADER", "ADMIN"] }, user: { active: true } },
    select: { user: { select: { email: true } } },
  });
  if (reviewers.length) {
    await sendMail({
      to: reviewers.map((r) => r.user.email),
      subject: `[${tenant.name}] Approval needed · ${quote.ref} · ${clientName}`,
      heading: "Non-standard pricing needs your review",
      lines: [
        `${user.name} submitted ${clientName} for review.`,
        `Requested offering: ${tier.label}`,
        `Rate: $${tier.headlineRate.toFixed(0)}/month ($${tier.headlinePerUser.toFixed(2)}/user)`,
        `Environment: ${inputs.users} users · ${inputs.devices} devices · ${inputs.locations} locations`,
        ...result.triggers.map((t) => `Flag: ${t.message}`),
        ...(notes && result.triggers.some((t) => t.code === "BELOW_MIN_USERS")
          ? [`Justification: ${notes}`]
          : []),
      ],
      actionLabel: "Open the review",
      actionUrl: appUrl(`/reviews/${quote.id}`),
    });
  }

  redirect(`/quotes/${quote.id}`);
}
