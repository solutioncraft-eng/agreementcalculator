/**
 * Quoting a co-managed offering under its user minimum.
 *
 * The offering stays selectable. The rate is the one it would compute at the
 * actual user count — not a charge for the minimum — and the quote joins the
 * same leadership review as a rate under the per-user floor. At the minimum
 * and above, nothing extra is flagged. An offering that is not co-managed
 * stays unselectable under its minimum.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NO_BUNDLE,
  forTier,
  type CalcInputs,
  type CogsLine,
  type PricingConfig,
  type ServiceTierDef,
} from "../src/lib/pricing/engine";
import { calculate } from "../src/lib/pricing/models";
import { freshExportBlock, reviewSubmissionError } from "../src/lib/quote-policy";

const INPUTS: CalcInputs = {
  users: 10,
  devices: 20,
  locations: 2,
  sgmPct: 50,
  perUserFloor: 1,
  premiumPct: null,
  floorOverride: false,
  addonMultiplier: 4,
  markupMultiple: 4,
  bundleKey: NO_BUNDLE.key,
};

function items(tiers: ServiceTierDef[]): CogsLine[] {
  return tiers.map((tier, index) => ({
    key: `tool-${tier.key}`,
    label: `Tool ${tier.label}`,
    unit: "USER",
    tierKeys: [tier.key],
    unitCost: 1,
    sortOrder: index,
  }));
}

function costPlus(tiers: ServiceTierDef[]): PricingConfig {
  return {
    versionId: "v",
    versionLabel: "2026.1",
    costBasis: "test",
    model: "COST_PLUS",
    settings: {
      laborMultiplier: 3,
      defaultSgmPct: 50,
      maxSgmPct: 70,
      minPerUserFloor: 1,
      addonMultiplier: 4,
      coManagedLaborMultiplier: 1,
    },
    tiers,
    items: items(tiers),
    bundles: [NO_BUNDLE],
  };
}

function markup(tiers: ServiceTierDef[]): PricingConfig {
  return {
    versionId: "v",
    versionLabel: "2026.1",
    costBasis: "test",
    model: "MARKUP_MULTIPLE",
    settings: {
      defaultMarkup: 4,
      minMarkup: 3,
      minPerUserFloor: 1,
      maxDiscountPct: 15,
      addonMarkup: 2.5,
      coManagedMarkup: 2,
    },
    tiers,
    items: items(tiers),
    bundles: [NO_BUNDLE],
  };
}

const premium: ServiceTierDef = {
  key: "premium",
  label: "Premium",
  premium: true,
};
const keystone: ServiceTierDef = {
  key: "keystone",
  label: "Co-Managed Keystone",
  coManaged: true,
  premiumPct: 65,
  minUsers: 50,
};
const frontline: ServiceTierDef = {
  key: "frontline",
  label: "Co-Managed Frontline",
  coManaged: true,
  premiumPct: 53,
  minUsers: 50,
};

test("both co-managed offerings under 50 users are quotable and each names its own reason", () => {
  const result = calculate(costPlus([premium, frontline, keystone]), { ...INPUTS, users: 42 });
  for (const offering of [result.tiers[1], result.tiers[2]]) {
    assert.equal(offering.available, true);
    assert.equal(offering.belowMinUsers, true);
    assert.equal(offering.minUsers, 50);
  }

  const frontlineQuote = forTier(result, "frontline");
  const keystoneQuote = forTier(result, "keystone");
  assert.deepEqual(
    frontlineQuote.triggers.map((trigger) => trigger.code),
    ["BELOW_MIN_USERS"],
  );
  assert.equal(
    frontlineQuote.triggers[0]?.message,
    "Co-Managed Frontline requested for 42 users (minimum 50)",
  );
  assert.equal(
    keystoneQuote.triggers[0]?.message,
    "Co-Managed Keystone requested for 42 users (minimum 50)",
  );
  assert.equal(frontlineQuote.needsApproval, true);
  assert.equal(keystoneQuote.needsApproval, true);
  // Selecting the fully managed premium does not inherit the co-managed flag.
  assert.equal(forTier(result, "premium").needsApproval, false);
});

test("the rate uses the actual user count, not a 50-user minimum charge", () => {
  // Premium tool cost is $1/user at an 8× cost-plus multiple, so its headline
  // is $8/user. Keystone sells for 65% of that: $5.20/user. 42 users is
  // 42 × $5.20, not the 50-user total.
  const at42 = calculate(costPlus([premium, keystone]), { ...INPUTS, users: 42 }).tiers[1];
  const at50 = calculate(costPlus([premium, keystone]), { ...INPUTS, users: 50 }).tiers[1];
  assert.equal(at42.toolCost, 42);
  assert.equal(at42.headlinePerUser, 5.2);
  assert.equal(at50.headlinePerUser, 5.2);
  assert.equal(at42.headlineRate, 218.4);
  assert.equal(at50.headlineRate, 260);
  assert.notEqual(at42.headlineRate, at50.headlineRate);
});

test("a co-managed offering with no premium still prices the actual seats", () => {
  const solo: ServiceTierDef = { ...keystone, premiumPct: null };
  const at42 = calculate(costPlus([solo]), { ...INPUTS, users: 42 }).tiers[0];
  const at50 = calculate(costPlus([solo]), { ...INPUTS, users: 50 }).tiers[0];
  // Co-managed labor 1× and 50% SGM is a 4× multiple of the $1/user tool.
  assert.equal(at42.headlineRate, 168);
  assert.equal(at50.headlineRate, 200);
  assert.equal(at42.headlinePerUser, 4);
  assert.equal(at50.headlinePerUser, 4);
});

test("the per-user floor, when it applies, multiplies the actual user count", () => {
  const solo: ServiceTierDef = { ...keystone, premiumPct: null };
  const result = calculate(costPlus([solo]), { ...INPUTS, users: 42, perUserFloor: 10 });
  const offering = result.tiers[0];
  assert.equal(offering.headlineRate, 420);
  assert.notEqual(offering.headlineRate, 500);
  const codes = forTier(result, "keystone").triggers.map((trigger) => trigger.code);
  assert.deepEqual(codes, ["FLOOR_CHANGED", "TIER_BELOW_FLOOR", "BELOW_MIN_USERS"]);
});

test("at and above the minimum there is no extra flag", () => {
  for (const users of [50, 80]) {
    const result = calculate(costPlus([premium, keystone]), { ...INPUTS, users });
    const offering = result.tiers[1];
    assert.equal(offering.available, true);
    assert.equal(offering.belowMinUsers, false);
    assert.equal(forTier(result, "keystone").needsApproval, false);
    assert.equal(freshExportBlock(forTier(result, "keystone"), offering), null);
  }
});

test("changing the user count or the offering changes whether approval is required", () => {
  const under = calculate(costPlus([premium, frontline, keystone]), { ...INPUTS, users: 42 });
  const cleared = calculate(costPlus([premium, frontline, keystone]), { ...INPUTS, users: 50 });
  assert.equal(forTier(under, "keystone").needsApproval, true);
  assert.equal(forTier(cleared, "keystone").needsApproval, false);
  assert.equal(forTier(under, "premium").needsApproval, false);
  assert.notEqual(
    forTier(under, "keystone").tiers[2].headlineRate,
    forTier(cleared, "keystone").tiers[2].headlineRate,
  );
});

test("several review reasons are all listed on the offering being quoted", () => {
  const result = calculate(costPlus([premium, keystone]), { ...INPUTS, users: 42, sgmPct: 40 });
  const quote = forTier(result, "keystone");
  assert.deepEqual(
    quote.triggers.map((trigger) => trigger.code),
    ["SGM_NON_DEFAULT", "BELOW_MIN_USERS"],
  );
  assert.equal(quote.needsApproval, true);
  assert.equal(forTier(result, "premium").triggers.map((trigger) => trigger.code).join(), "SGM_NON_DEFAULT");
});

test("markup flags a co-managed offering under its minimum the same way", () => {
  const result = calculate(markup([premium, keystone]), { ...INPUTS, users: 42 });
  const offering = result.tiers[1];
  // Co-managed markup is 2× a $1/user tool, and the premium share replaces it:
  // premium sells at the default 4× markup, so 65% is $2.60/user.
  assert.equal(offering.headlinePerUser, 2.6);
  assert.equal(offering.headlineRate, 109.2);
  assert.equal(offering.available, true);
  const quote = forTier(result, "keystone");
  assert.deepEqual(
    quote.triggers.map((trigger) => trigger.code),
    ["BELOW_MIN_USERS"],
  );
  assert.equal(forTier(result, "keystone").needsApproval, true);
  const atMinimum = calculate(markup([premium, keystone]), { ...INPUTS, users: 50 });
  assert.equal(forTier(atMinimum, "keystone").needsApproval, false);
});

test("an offering that is not co-managed stays unselectable under its minimum", () => {
  const managed: ServiceTierDef = { key: "core", label: "Core", minUsers: 50 };
  const result = calculate(costPlus([managed]), { ...INPUTS, users: 42 });
  const offering = result.tiers[0];
  assert.equal(offering.coManaged, false);
  assert.equal(offering.belowMinUsers, false);
  assert.equal(offering.available, false);
  assert.equal(result.triggers.some((trigger) => trigger.code === "BELOW_MIN_USERS"), false);
  assert.equal(forTier(result, "core").needsApproval, false);
});

test("a fully managed offering built on a gated one still cannot be selected", () => {
  const parent: ServiceTierDef = { key: "core", label: "Core", minUsers: 50 };
  const child: ServiceTierDef = { key: "plus", label: "Plus", parentKey: "core", minUsers: 25 };
  const plus = calculate(costPlus([parent, child]), { ...INPUTS, users: 40 }).tiers[1];
  assert.equal(plus.minUsers, 50);
  assert.equal(plus.coManaged, false);
  assert.equal(plus.available, false);
  assert.equal(plus.belowMinUsers, false);
});

test("a fresh export of an under-minimum co-managed offering is blocked until approved", () => {
  const result = forTier(
    calculate(costPlus([premium, keystone]), { ...INPUTS, users: 42 }),
    "keystone",
  );
  const block = freshExportBlock(result, result.tiers[1]);
  assert.deepEqual(block, {
    status: 403,
    error: "This configuration needs leadership approval before it can be exported.",
  });
});

test("a fresh export of an unselectable offering is still refused", () => {
  const managed: ServiceTierDef = { key: "core", label: "Core", minUsers: 50 };
  const result = calculate(costPlus([managed]), { ...INPUTS, users: 42 });
  assert.deepEqual(freshExportBlock(result, result.tiers[0]), {
    status: 400,
    error: "Core sells to 50 users or more.",
  });
});

test("submitting the under-minimum reason requires a justification, and other flags do not", () => {
  const under = forTier(
    calculate(costPlus([premium, keystone]), { ...INPUTS, users: 42 }),
    "keystone",
  );
  const tier = under.tiers[1];
  const missing = reviewSubmissionError({
    needsApproval: under.needsApproval,
    tier,
    triggers: under.triggers,
    notes: "   ",
    users: 42,
  });
  assert.equal(
    missing,
    "A justification is required to quote a co-managed offering under its user minimum.",
  );
  assert.equal(
    reviewSubmissionError({
      needsApproval: under.needsApproval,
      tier,
      triggers: under.triggers,
      notes: "Client IT team covers the front line.",
      users: 42,
    }),
    null,
  );

  const otherFlag = forTier(
    calculate(costPlus([premium, keystone]), { ...INPUTS, users: 80, sgmPct: 40 }),
    "keystone",
  );
  assert.equal(otherFlag.needsApproval, true);
  assert.equal(otherFlag.triggers.some((trigger) => trigger.code === "BELOW_MIN_USERS"), false);
  assert.equal(
    reviewSubmissionError({
      needsApproval: otherFlag.needsApproval,
      tier: otherFlag.tiers[1],
      triggers: otherFlag.triggers,
      notes: "",
      users: 80,
    }),
    null,
  );
});

test("a standard quote and an unselectable offering are refused before a review is filed", () => {
  const clear = forTier(
    calculate(costPlus([premium, keystone]), { ...INPUTS, users: 50 }),
    "keystone",
  );
  assert.match(
    reviewSubmissionError({
      needsApproval: clear.needsApproval,
      tier: clear.tiers[1],
      triggers: clear.triggers,
      notes: "",
      users: 50,
    }) ?? "",
    /within standard pricing/,
  );

  const managed: ServiceTierDef = { key: "core", label: "Core", minUsers: 50 };
  const blocked = calculate(costPlus([managed]), { ...INPUTS, users: 12, sgmPct: 40 });
  assert.match(
    reviewSubmissionError({
      needsApproval: true,
      tier: blocked.tiers[0],
      triggers: blocked.triggers,
      notes: "please",
      users: 12,
    }) ?? "",
    /Core sells to 50 users or more/,
  );
});
