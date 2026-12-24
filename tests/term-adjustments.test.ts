import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NO_BUNDLE,
  forTier,
  round2,
  type CalcInputs,
  type CogsLine,
  type PricingConfig,
  type ServiceTierDef,
  type TermAdjustments,
  termDocumentNote,
} from "../src/lib/pricing/engine";
import { calculate, parseTermAdjustments, parseVersionSettings } from "../src/lib/pricing/models";
import { calcInputsSchema } from "../src/lib/schemas";
import { quoteInputs } from "../src/lib/quotes";
import { freshExportBlock } from "../src/lib/quote-policy";
import type { QuoteRequest } from "@prisma/client";

const INPUTS: CalcInputs = {
  users: 25,
  devices: 30,
  locations: 2,
  sgmPct: 50,
  perUserFloor: 1,
  premiumPct: null,
  floorOverride: false,
  addonMultiplier: 4,
  markupMultiple: 4,
  bundleKey: NO_BUNDLE.key,
};

const PARENT: ServiceTierDef = {
  key: "parent",
  label: "Parent Agreement",
  sortOrder: 0,
};

const ADDON: ServiceTierDef = {
  key: "addon",
  label: "Add-On Agreement",
  parentKey: "parent",
  sortOrder: 1,
};

const ITEMS: CogsLine[] = [
  { key: "user-tool", label: "User tool", unit: "USER", tierKeys: ["parent"], unitCost: 10, sortOrder: 0 },
  { key: "addon-tool", label: "Add-on tool", unit: "USER", tierKeys: ["addon"], unitCost: 4, sortOrder: 1 },
];

const ENABLED: TermAdjustments = {
  enabled: true,
  baselineMonths: 36,
  options: [
    { months: 12, adjustmentPct: 15 },
    { months: 24, adjustmentPct: 10 },
    { months: 60, adjustmentPct: -5 },
  ],
};

function costPlus(termAdjustments?: TermAdjustments, floor = 1): PricingConfig {
  return {
    versionId: "v",
    versionLabel: "2026.4",
    costBasis: "test",
    model: "COST_PLUS",
    settings: {
      laborMultiplier: 3,
      defaultSgmPct: 50,
      maxSgmPct: 70,
      minPerUserFloor: floor,
      addonMultiplier: 4,
      coManagedLaborMultiplier: 1,
    },
    tiers: [PARENT, ADDON],
    items: ITEMS,
    bundles: [
      NO_BUNDLE,
      { key: "loyalty", label: "Loyalty", discountPct: 10, sortOrder: 1 },
    ],
    termAdjustments,
  };
}

function markup(termAdjustments?: TermAdjustments): PricingConfig {
  return {
    versionId: "v",
    versionLabel: "2026.4",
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
    tiers: [PARENT, ADDON],
    items: ITEMS,
    bundles: [NO_BUNDLE],
    termAdjustments,
  };
}

test("legacy settings without termAdjustments parse as disabled at 0%", () => {
  const parsed = parseTermAdjustments({
    laborMultiplier: 3.1,
    defaultSgmPct: 50,
    maxSgmPct: 70,
    minPerUserFloor: 100,
    addonMultiplier: 4.83,
  });
  assert.equal(parsed.enabled, false);
  assert.equal(parsed.baselineMonths, 36);
  assert.deepEqual(
    parsed.options.map((option) => option.adjustmentPct),
    [0, 0, 0],
  );

  const version = parseVersionSettings("COST_PLUS", {
    laborMultiplier: 3.1,
    defaultSgmPct: 50,
    maxSgmPct: 70,
    minPerUserFloor: 100,
    addonMultiplier: 4.83,
    coManagedLaborMultiplier: 1,
  });
  assert.equal(version.termAdjustments.enabled, false);
});

test("disabled term adjustments leave prices identical even if termMonths is passed", () => {
  const baseline = calculate(costPlus(), INPUTS);
  const disabled = calculate(costPlus({ ...ENABLED, enabled: false }), { ...INPUTS, termMonths: 24 });
  assert.equal(disabled.term.enabled, false);
  assert.equal(disabled.term.termMonths, 36);
  assert.equal(disabled.term.termAdjustmentPct, 0);
  for (const [index, tier] of baseline.tiers.entries()) {
    assert.equal(disabled.tiers[index].headlineRate, tier.headlineRate);
    assert.equal(disabled.tiers[index].headlinePerUser, tier.headlinePerUser);
  }
  assert.equal(disabled.needsApproval, false);
});

test("the 3-year baseline is a 0% adjustment and matches existing pricing", () => {
  const without = calculate(costPlus(), INPUTS);
  const enabled = calculate(costPlus(ENABLED), { ...INPUTS, termMonths: 36 });
  assert.equal(enabled.term.termMonths, 36);
  assert.equal(enabled.term.termAdjustmentPct, 0);
  assert.equal(enabled.term.label, "3-year term");
  for (const [index, tier] of without.tiers.entries()) {
    assert.equal(enabled.tiers[index].headlineRate, tier.headlineRate);
    assert.equal(enabled.tiers[index].headlinePerUser, tier.headlinePerUser);
  }
  for (const [index, delta] of without.deltas.entries()) {
    assert.equal(enabled.deltas[index].headlineRate, delta.headlineRate);
  }
});

test("a 2-year shorter-term premium applies after the bundle and the per-user floor", () => {
  const bundled = { ...INPUTS, bundleKey: "loyalty", termMonths: 24 };
  const before = calculate(costPlus(ENABLED), { ...bundled, termMonths: 36 });
  const after = calculate(costPlus(ENABLED), bundled);

  assert.equal(after.term.termAdjustmentPct, 10);
  assert.equal(after.term.label, "2-year term (+10% shorter-term premium)");
  assert.equal(after.needsApproval, false);

  for (const [index, tier] of before.tiers.entries()) {
    const adjusted = after.tiers[index];
    assert.equal(adjusted.preTermHeadlineRate, tier.headlineRate);
    assert.equal(adjusted.headlineRate, round2(tier.headlineRate * 1.1));
    assert.equal(adjusted.headlinePerUser, adjusted.headlineRate / bundled.users);
    assert.equal(adjusted.discount, tier.discount);
  }

  const parent = after.tiers[0];
  const addon = after.tiers[1];
  assert.equal(after.deltas[0].headlineRate, addon.headlineRate - parent.headlineRate);
  assert.equal(after.deltas[0].headlinePerUser, (addon.headlineRate - parent.headlineRate) / bundled.users);
});

test("a 1-year premium uses the configured percentage on headline and per-user rates", () => {
  const before = calculate(markup(ENABLED), INPUTS);
  const after = calculate(markup(ENABLED), { ...INPUTS, termMonths: 12 });
  assert.equal(after.term.label, "1-year term (+15% shorter-term premium)");
  for (const [index, tier] of before.tiers.entries()) {
    assert.equal(after.tiers[index].headlineRate, round2(tier.headlineRate * 1.15));
    assert.equal(after.tiers[index].headlinePerUser, after.tiers[index].headlineRate / INPUTS.users);
  }
  assert.equal(after.needsApproval, false);
});

test("a 5-year discount cannot sell below the cost floor or the per-user floor", () => {
  const steep: TermAdjustments = {
    ...ENABLED,
    options: [
      { months: 12, adjustmentPct: 15 },
      { months: 24, adjustmentPct: 10 },
      { months: 60, adjustmentPct: -50 },
    ],
  };
  const discounted = calculate(costPlus(steep), {
    ...INPUTS,
    bundleKey: "loyalty",
    termMonths: 60,
    perUserFloor: 1,
  });
  for (const tier of discounted.tiers) {
    assert.ok(tier.headlineRate + 1e-9 >= tier.costFloor);
    assert.equal(tier.termCappedAtCost, true);
    assert.equal(tier.discountCappedAtCost, false);
  }
  assert.equal(discounted.needsApproval, false);
  assert.equal(freshExportBlock(forTier(discounted, "parent"), discounted.tiers[0]), null);

  const floorHeld = calculate(costPlus(ENABLED, 100), {
    ...INPUTS,
    users: 10,
    devices: 0,
    locations: 0,
    perUserFloor: 100,
    termMonths: 60,
  });
  // 10 users × $10 tool × (1+3) / 0.5 = $800 standard, $80/user, under the $100 floor.
  // The 3-year quote is already on the floor; a 5% discount is lifted back to it.
  assert.equal(floorHeld.tiers[0].preTermHeadlineRate, 1000);
  assert.equal(floorHeld.tiers[0].headlineRate, 1000);
  assert.equal(floorHeld.tiers[0].belowFloor, true);
  assert.ok(floorHeld.triggers.some((trigger) => trigger.code === "TIER_BELOW_FLOOR"));
  assert.equal(floorHeld.needsApproval, false);
  assert.equal(termDocumentNote(floorHeld, floorHeld.tiers[0]), "5-year term.");
});

test("a bundle discount capped at cost still requires review after a term adjustment", () => {
  const thin = costPlus(ENABLED);
  thin.settings = { ...thin.settings, defaultSgmPct: 10, maxSgmPct: 10 };
  thin.bundles = [
    NO_BUNDLE,
    { key: "loyalty", label: "Loyalty", discountPct: 40, sortOrder: 1 },
  ];
  const result = calculate(thin, { ...INPUTS, sgmPct: 10, bundleKey: "loyalty", termMonths: 24 });
  assert.ok(result.tiers.some((tier) => tier.discountCappedAtCost));
  assert.equal(result.needsApproval, true);
});

test("disabled terms persist the resolved 3-year baseline rather than a stale request", () => {
  const result = calculate(costPlus({ ...ENABLED, enabled: false }), { ...INPUTS, termMonths: 12 });
  assert.equal(result.term.termMonths, 36);
  assert.equal(result.inputs.termMonths, 36);
});

test("picking any configured term does not require approval on its own", () => {
  for (const termMonths of [12, 24, 36, 60]) {
    const result = forTier(calculate(costPlus(ENABLED), { ...INPUTS, termMonths }), "parent");
    assert.equal(result.needsApproval, false, `term ${termMonths} should stay within policy`);
    assert.equal(
      result.triggers.some((trigger) => trigger.code !== "TIER_BELOW_FLOOR"),
      false,
    );
  }
});

test("legacy quotes with termMonths null reprice at the 3-year baseline", () => {
  const quote = {
    users: INPUTS.users,
    devices: INPUTS.devices,
    locations: INPUTS.locations,
    sgmPct: { toNumber: () => INPUTS.sgmPct },
    perUserFloor: { toNumber: () => INPUTS.perUserFloor },
    premiumPct: null,
    floorOverride: false,
    addonMultiplier: { toNumber: () => INPUTS.addonMultiplier },
    markupMultiple: { toNumber: () => INPUTS.markupMultiple },
    bundleKey: INPUTS.bundleKey,
    termMonths: null,
  } as unknown as QuoteRequest;

  const inputs = quoteInputs(quote);
  assert.equal(inputs.termMonths, 36);
  const fromNull = calculate(costPlus(ENABLED), inputs);
  const fromBaseline = calculate(costPlus(ENABLED), { ...INPUTS, termMonths: 36 });
  assert.equal(fromNull.tiers[0].headlineRate, fromBaseline.tiers[0].headlineRate);
});

test("calcInputsSchema accepts the four sold terms and rejects anything else", () => {
  const base = {
    users: 25,
    devices: 30,
    locations: 2,
    sgmPct: 50,
    perUserFloor: 100,
    premiumPct: null,
    floorOverride: false,
    addonMultiplier: 4.83,
    markupMultiple: 4,
    bundleKey: "none",
  };
  assert.equal(calcInputsSchema.parse(base).termMonths, 36);
  assert.equal(calcInputsSchema.parse({ ...base, termMonths: 24 }).termMonths, 24);
  assert.equal(calcInputsSchema.safeParse({ ...base, termMonths: 18 }).success, false);
});
