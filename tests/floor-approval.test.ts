import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  NO_BUNDLE,
  approvalTriggers,
  cents,
  forTier,
  money,
  type CalcInputs,
  type CogsLine,
  type PricingConfig,
  type ServiceTierDef,
} from "../src/lib/pricing/engine";
import { calculate } from "../src/lib/pricing/models";
import { calcInputsSchema } from "../src/lib/schemas";
import { tierRatesFrom } from "../src/lib/quotes";
import {
  approvalReviewLines,
  documentsIntro,
  freshExportBlock,
  savedExportApprovalState,
  savedExportOfferingError,
} from "../src/lib/quote-policy";

/**
 * 22 users, 23 devices, 1 location. Tool cost is $232.37, and cost-plus at a
 * 3.1× labor multiple and 50% service gross margin prices InfinIT Advantage at
 * $86.61/user — under the $100 floor, which lifts the quote to $2,200/mo.
 */
const REPRO: CalcInputs = {
  users: 22,
  devices: 23,
  locations: 1,
  sgmPct: 50,
  perUserFloor: 100,
  premiumPct: null,
  floorOverride: false,
  addonMultiplier: 4.83,
  markupMultiple: 4,
  bundleKey: NO_BUNDLE.key,
};

const ADVANTAGE: ServiceTierDef = {
  key: "advantage",
  label: "InfinIT Advantage",
  description: "Fully managed core service stack.",
  sortOrder: 0,
};

const ADVANTAGE_ITEMS: CogsLine[] = [
  { key: "devices", label: "Device stack", unit: "DEVICE", tierKeys: ["advantage"], unitCost: 8.19, sortOrder: 0 },
  { key: "users", label: "User stack", unit: "USER", tierKeys: ["advantage"], unitCost: 1.5, sortOrder: 1 },
  { key: "site", label: "Site monitoring", unit: "LOCATION", tierKeys: ["advantage"], unitCost: 11, sortOrder: 2 },
];

function costPlus(tiers: ServiceTierDef[], items: CogsLine[], bundles = [NO_BUNDLE]): PricingConfig {
  return {
    versionId: "v",
    versionLabel: "2026.3",
    costBasis: "Q3 2026",
    model: "COST_PLUS",
    settings: {
      laborMultiplier: 3.1,
      defaultSgmPct: 50,
      maxSgmPct: 70,
      minPerUserFloor: 100,
      addonMultiplier: 4.83,
      coManagedLaborMultiplier: 1,
    },
    tiers,
    items,
    bundles,
  };
}

function markup(tiers: ServiceTierDef[], items: CogsLine[], bundles = [NO_BUNDLE]): PricingConfig {
  return {
    versionId: "v",
    versionLabel: "2026.3",
    costBasis: "Q3 2026",
    model: "MARKUP_MULTIPLE",
    settings: {
      defaultMarkup: 4,
      minMarkup: 3,
      minPerUserFloor: 100,
      maxDiscountPct: 15,
      addonMarkup: 2.5,
      coManagedMarkup: 2,
    },
    tiers,
    items,
    bundles,
  };
}

const advantageConfig = costPlus([ADVANTAGE], ADVANTAGE_ITEMS);

function codes(result: { triggers: { code: string }[] }): string[] {
  return result.triggers.map((trigger) => trigger.code);
}

test("a floor-only InfinIT Advantage quote applies the floor and exports directly", () => {
  const result = forTier(calculate(advantageConfig, REPRO), "advantage");
  const tier = result.tiers[0];

  assert.equal(money(tier.perUser), "$86.61");
  assert.equal(tier.belowFloor, true);
  assert.equal(tier.headlinePerUser, 100);
  assert.equal(tier.headlineRate, 2200);
  assert.deepEqual(codes(result), ["TIER_BELOW_FLOOR"]);
  assert.equal(approvalTriggers(result.triggers).length, 0);
  assert.equal(result.needsApproval, false);
  assert.equal(freshExportBlock(result, tier), null);
  assert.deepEqual(approvalReviewLines(result.triggers), []);
});

test("a floor-only markup quote also exports without review", () => {
  const result = calculate(markup([ADVANTAGE], ADVANTAGE_ITEMS), REPRO);
  const tier = result.tiers[0];
  assert.equal(tier.belowFloor, true);
  assert.equal(tier.headlineRate, 2200);
  assert.ok(result.triggers.some((trigger) => trigger.code === "TIER_BELOW_FLOOR"));
  assert.equal(result.needsApproval, false);
  assert.equal(freshExportBlock(result, tier), null);
});

test("overriding or changing the floor still requires approval, with or without the floor applied", () => {
  const aboveFloor: ServiceTierDef = { ...ADVANTAGE, perUserFloor: 0 };
  const clear = costPlus([aboveFloor], ADVANTAGE_ITEMS);

  const overridden = calculate(advantageConfig, { ...REPRO, floorOverride: true });
  assert.ok(codes(overridden).includes("FLOOR_OVERRIDE"));
  assert.equal(overridden.needsApproval, true);
  assert.equal(freshExportBlock(overridden, overridden.tiers[0])?.status, 403);

  const overrideAlone = calculate(clear, { ...REPRO, floorOverride: true });
  assert.deepEqual(codes(overrideAlone), ["FLOOR_OVERRIDE"]);
  assert.equal(overrideAlone.needsApproval, true);

  const changed = calculate(advantageConfig, { ...REPRO, perUserFloor: 95 });
  assert.equal(changed.tiers[0].belowFloor, true);
  assert.equal(changed.tiers[0].headlineRate, 2090);
  assert.deepEqual(approvalTriggers(changed.triggers).map((trigger) => trigger.code), ["FLOOR_CHANGED"]);
  assert.equal(changed.needsApproval, true);
  assert.equal(freshExportBlock(changed, changed.tiers[0])?.status, 403);

  const changedAlone = calculate(clear, { ...REPRO, perUserFloor: 95 });
  assert.deepEqual(codes(changedAlone), ["FLOOR_CHANGED"]);
  assert.equal(changedAlone.needsApproval, true);
});

test("margin, add-on multiplier and markup changes still require approval alongside a floor", () => {
  const aboveFloor: ServiceTierDef = { ...ADVANTAGE, perUserFloor: 0 };
  const clear = costPlus([aboveFloor], ADVANTAGE_ITEMS);

  const margin = calculate(advantageConfig, { ...REPRO, sgmPct: 40 });
  assert.equal(margin.tiers[0].belowFloor, true);
  assert.ok(codes(margin).includes("SGM_NON_DEFAULT"));
  assert.ok(codes(margin).includes("TIER_BELOW_FLOOR"));
  assert.equal(margin.needsApproval, true);

  const marginAlone = calculate(clear, { ...REPRO, sgmPct: 40 });
  assert.deepEqual(codes(marginAlone), ["SGM_NON_DEFAULT"]);
  assert.equal(marginAlone.needsApproval, true);

  const addon = calculate(advantageConfig, { ...REPRO, addonMultiplier: 4 });
  assert.equal(addon.tiers[0].belowFloor, true);
  assert.deepEqual(approvalTriggers(addon.triggers).map((trigger) => trigger.code), [
    "ADDON_MULTIPLIER_NON_DEFAULT",
  ]);
  assert.equal(addon.needsApproval, true);

  const addonAlone = calculate(clear, { ...REPRO, addonMultiplier: 4 });
  assert.deepEqual(codes(addonAlone), ["ADDON_MULTIPLIER_NON_DEFAULT"]);
  assert.equal(addonAlone.needsApproval, true);

  const marked = calculate(markup([ADVANTAGE], ADVANTAGE_ITEMS), { ...REPRO, markupMultiple: 3.5 });
  assert.equal(marked.tiers[0].belowFloor, true);
  assert.ok(codes(marked).includes("MARKUP_BELOW_DEFAULT"));
  assert.equal(marked.needsApproval, true);

  const underMinimum = calculate(markup([aboveFloor], ADVANTAGE_ITEMS), { ...REPRO, markupMultiple: 2 });
  assert.deepEqual(codes(underMinimum), ["MARKUP_BELOW_MINIMUM"]);
  assert.equal(underMinimum.needsApproval, true);
});

test("raising service gross margin or markup above the default does not require approval or block export", () => {
  const aboveFloor: ServiceTierDef = { ...ADVANTAGE, perUserFloor: 0 };
  const clear = costPlus([aboveFloor], ADVANTAGE_ITEMS);
  const clearMarkup = markup([aboveFloor], ADVANTAGE_ITEMS);

  const raisedMargin = calculate(clear, { ...REPRO, sgmPct: 51 });
  assert.equal(raisedMargin.triggers.some((trigger) => trigger.code === "SGM_NON_DEFAULT"), false);
  assert.deepEqual(codes(raisedMargin), []);
  assert.equal(raisedMargin.needsApproval, false);
  assert.equal(freshExportBlock(raisedMargin, raisedMargin.tiers[0]), null);

  // The floor can still apply. A higher margin is not a second reason to review.
  const raisedOnFloor = calculate(advantageConfig, { ...REPRO, sgmPct: 51 });
  assert.equal(raisedOnFloor.triggers.some((trigger) => trigger.code === "SGM_NON_DEFAULT"), false);
  assert.equal(raisedOnFloor.needsApproval, false);
  assert.equal(freshExportBlock(raisedOnFloor, raisedOnFloor.tiers[0]), null);

  // A fraction that rounds to the default is still the default. One cent under is not.
  const roundedUp = calculate(clear, { ...REPRO, sgmPct: 50.004 });
  assert.equal(roundedUp.needsApproval, false);
  assert.equal(freshExportBlock(roundedUp, roundedUp.tiers[0]), null);
  const justUnder = calculate(clear, { ...REPRO, sgmPct: 49.994 });
  assert.deepEqual(codes(justUnder), ["SGM_NON_DEFAULT"]);
  assert.equal(justUnder.needsApproval, true);
  assert.equal(freshExportBlock(justUnder, justUnder.tiers[0])?.status, 403);

  const loweredMargin = calculate(clear, { ...REPRO, sgmPct: 40 });
  assert.deepEqual(codes(loweredMargin), ["SGM_NON_DEFAULT"]);
  assert.equal(loweredMargin.needsApproval, true);
  assert.equal(freshExportBlock(loweredMargin, loweredMargin.tiers[0])?.status, 403);

  const raisedMarkup = calculate(clearMarkup, { ...REPRO, markupMultiple: 4.5 });
  assert.equal(raisedMarkup.triggers.some((trigger) => trigger.code === "MARKUP_BELOW_DEFAULT"), false);
  assert.deepEqual(codes(raisedMarkup), []);
  assert.equal(raisedMarkup.needsApproval, false);
  assert.equal(freshExportBlock(raisedMarkup, raisedMarkup.tiers[0]), null);

  const loweredMarkup = calculate(clearMarkup, { ...REPRO, markupMultiple: 3.5 });
  assert.deepEqual(codes(loweredMarkup), ["MARKUP_BELOW_DEFAULT"]);
  assert.equal(loweredMarkup.needsApproval, true);
  assert.equal(freshExportBlock(loweredMarkup, loweredMarkup.tiers[0])?.status, 403);
});

test("raising the add-on multiplier above the default raises price and does not block export", () => {
  const base: ServiceTierDef = { ...ADVANTAGE, key: "base", label: "Base", perUserFloor: 0 };
  const child: ServiceTierDef = {
    key: "plus",
    label: "Plus",
    parentKey: "base",
    sortOrder: 1,
    perUserFloor: 0,
  };
  const items: CogsLine[] = [
    ...ADVANTAGE_ITEMS.map((item) => ({ ...item, tierKeys: ["base"] })),
    { key: "addon-tool", label: "Add-on tool", unit: "USER", tierKeys: ["plus"], unitCost: 2, sortOrder: 3 },
  ];
  const config = costPlus([base, child], items);
  const atDefault = calculate(config, REPRO);
  const raised = calculate(config, { ...REPRO, addonMultiplier: 6 });
  const lowered = calculate(config, { ...REPRO, addonMultiplier: 4 });
  const rate = (result: ReturnType<typeof calculate>, key: string) =>
    result.tiers.find((tier) => tier.key === key)!.standardRate;

  assert.ok(rate(raised, "plus") > rate(atDefault, "plus"));
  assert.equal(rate(raised, "base"), rate(atDefault, "base"));
  assert.ok(rate(lowered, "plus") < rate(atDefault, "plus"));
  assert.equal(raised.triggers.some((trigger) => trigger.code === "ADDON_MULTIPLIER_NON_DEFAULT"), false);
  assert.equal(raised.needsApproval, false);
  assert.equal(freshExportBlock(forTier(raised, "plus"), raised.tiers.find((tier) => tier.key === "plus")), null);

  assert.deepEqual(codes(lowered), ["ADDON_MULTIPLIER_NON_DEFAULT"]);
  assert.equal(lowered.needsApproval, true);
  assert.equal(freshExportBlock(forTier(lowered, "plus"), lowered.tiers.find((tier) => tier.key === "plus"))?.status, 403);
});

test("a raised lever is priced at the two decimals the quote stores, before and after save", () => {
  const base: ServiceTierDef = { ...ADVANTAGE, key: "base", label: "Base", perUserFloor: 0 };
  const child: ServiceTierDef = {
    key: "plus",
    label: "Plus",
    parentKey: "base",
    sortOrder: 1,
    perUserFloor: 0,
  };
  const items: CogsLine[] = [
    ...ADVANTAGE_ITEMS.map((item) => ({ ...item, tierKeys: ["base"] })),
    { key: "addon-tool", label: "Add-on tool", unit: "USER", tierKeys: ["plus"], unitCost: 2, sortOrder: 3 },
  ];
  const config = costPlus([base, child], items);
  const typed = { ...REPRO, addonMultiplier: 5.125 };
  const live = calculate(config, typed);
  const saved = calcInputsSchema.parse(typed);
  const reloaded = calculate(config, saved);
  const plus = (result: ReturnType<typeof calculate>) => result.tiers.find((tier) => tier.key === "plus")!;

  assert.equal(saved.addonMultiplier, 5.13);
  assert.equal(live.inputs.addonMultiplier, 5.13);
  assert.equal(plus(live).standardRate, plus(reloaded).standardRate);
  assert.deepEqual(tierRatesFrom(live.tiers), tierRatesFrom(reloaded.tiers));
  assert.equal(live.needsApproval, false);
  assert.equal(freshExportBlock(forTier(live, "plus"), plus(live)), null);
  assert.ok(plus(live).standardRate > plus(calculate(config, REPRO)).standardRate);

  const clear: ServiceTierDef = { ...ADVANTAGE, perUserFloor: 0 };
  const marked = { ...REPRO, markupMultiple: 4.125 };
  const liveMarkup = calculate(markup([clear], ADVANTAGE_ITEMS), marked);
  const savedMarkup = calcInputsSchema.parse(marked);
  const reloadedMarkup = calculate(markup([clear], ADVANTAGE_ITEMS), savedMarkup);
  assert.equal(savedMarkup.markupMultiple, 4.13);
  assert.equal(liveMarkup.inputs.markupMultiple, 4.13);
  assert.deepEqual(tierRatesFrom(liveMarkup.tiers), tierRatesFrom(reloadedMarkup.tiers));
  assert.equal(liveMarkup.needsApproval, false);
  assert.equal(freshExportBlock(liveMarkup, liveMarkup.tiers[0]), null);

  const raisedMargin = { ...REPRO, sgmPct: 51.125 };
  const liveMargin = calculate(costPlus([clear], ADVANTAGE_ITEMS), raisedMargin);
  const savedMargin = calcInputsSchema.parse(raisedMargin);
  assert.equal(savedMargin.sgmPct, 51.13);
  assert.equal(liveMargin.inputs.sgmPct, 51.13);
  assert.equal(liveMargin.needsApproval, false);
  assert.deepEqual(
    tierRatesFrom(liveMargin.tiers),
    tierRatesFrom(calculate(costPlus([clear], ADVANTAGE_ITEMS), savedMargin).tiers),
  );
});

test("discount, flat-rate, premium-share and minimum-user concessions still require approval", () => {
  const loyalty = { key: "loyalty", label: "Loyalty", discountPct: 60, sortOrder: 1 };
  const capped = calculate(costPlus([ADVANTAGE], ADVANTAGE_ITEMS, [NO_BUNDLE, loyalty]), {
    ...REPRO,
    bundleKey: "loyalty",
  });
  assert.equal(capped.tiers[0].belowFloor, true);
  assert.equal(capped.tiers[0].discountCappedAtCost, true);
  assert.ok(codes(capped).includes("DISCOUNT_CAPPED_AT_COST"));
  assert.equal(capped.needsApproval, true);

  const noFloor: ServiceTierDef = { ...ADVANTAGE, perUserFloor: 0 };
  const cappedAlone = calculate(costPlus([noFloor], ADVANTAGE_ITEMS, [NO_BUNDLE, loyalty]), {
    ...REPRO,
    bundleKey: "loyalty",
  });
  assert.deepEqual(codes(cappedAlone), ["DISCOUNT_CAPPED_AT_COST"]);
  assert.equal(cappedAlone.needsApproval, true);

  const wide = { key: "wide", label: "Wide", discountPct: 20, sortOrder: 1 };
  const overMax = calculate(markup([ADVANTAGE], ADVANTAGE_ITEMS, [NO_BUNDLE, wide]), {
    ...REPRO,
    bundleKey: "wide",
  });
  assert.equal(overMax.tiers[0].belowFloor, true);
  assert.ok(codes(overMax).includes("DISCOUNT_OVER_MAX"));
  assert.equal(overMax.needsApproval, true);

  const flat: ServiceTierDef = {
    ...ADVANTAGE,
    rateOverride: { perUser: 2, perDevice: 0, perLocation: 0, flat: 0 },
  };
  const underCost = calculate(costPlus([flat], ADVANTAGE_ITEMS), REPRO);
  assert.equal(underCost.tiers[0].belowFloor, true);
  assert.ok(codes(underCost).includes("OVERRIDE_BELOW_COST"));
  assert.equal(underCost.needsApproval, true);

  const flatAlone: ServiceTierDef = { ...flat, perUserFloor: 0 };
  const underCostAlone = calculate(costPlus([flatAlone], ADVANTAGE_ITEMS), REPRO);
  assert.deepEqual(codes(underCostAlone), ["OVERRIDE_BELOW_COST"]);
  assert.equal(underCostAlone.needsApproval, true);

  const premium: ServiceTierDef = { key: "premium", label: "Premium", premium: true };
  const thin: ServiceTierDef = {
    key: "helpdesk",
    label: "Helpdesk",
    coManaged: true,
    premiumPct: 10,
  };
  const premiumItems: CogsLine[] = [
    { key: "tool-premium", label: "Premium tool", unit: "USER", tierKeys: ["premium"], unitCost: 20, sortOrder: 0 },
    { key: "tool-help", label: "Helpdesk tool", unit: "USER", tierKeys: ["helpdesk"], unitCost: 20, sortOrder: 1 },
    ...ADVANTAGE_ITEMS,
  ];
  const shared = calculate(costPlus([premium, thin, ADVANTAGE], premiumItems), REPRO);
  assert.ok(shared.triggers.some((trigger) => trigger.code === "PREMIUM_SHARE_BELOW_COST"));
  assert.equal(shared.needsApproval, true);
  const floorOnly = forTier(shared, "advantage");
  assert.deepEqual(codes(floorOnly), ["TIER_BELOW_FLOOR"]);
  assert.equal(floorOnly.needsApproval, false);
  assert.equal(forTier(shared, "helpdesk").needsApproval, true);

  const moved: ServiceTierDef = { ...thin, premiumPct: 65 };
  const shareChanged = calculate(costPlus([premium, moved, ADVANTAGE], premiumItems), {
    ...REPRO,
    premiumPct: 50,
  });
  assert.ok(forTier(shareChanged, "helpdesk").triggers.some((trigger) => trigger.code === "PREMIUM_PCT_CHANGED"));
  assert.equal(forTier(shareChanged, "helpdesk").needsApproval, true);
  assert.equal(forTier(shareChanged, "advantage").needsApproval, false);

  const underShare: ServiceTierDef = {
    ...moved,
    rateOverride: { perUser: 50, perDevice: 0, perLocation: 0, flat: 0 },
  };
  const belowShare = calculate(costPlus([premium, underShare], premiumItems.slice(0, 2)), {
    ...REPRO,
    users: 10,
    devices: 0,
    locations: 0,
  });
  assert.ok(belowShare.triggers.some((trigger) => trigger.code === "BELOW_PREMIUM_PCT"));
  assert.equal(belowShare.triggers.some((trigger) => trigger.code === "TIER_BELOW_FLOOR"), false);
  assert.equal(belowShare.needsApproval, true);

  const small: ServiceTierDef = {
    key: "keystone",
    label: "Co-Managed Keystone",
    coManaged: true,
    minUsers: 50,
  };
  const smallItems: CogsLine[] = [
    { key: "tool-key", label: "Keystone tool", unit: "USER", tierKeys: ["keystone"], unitCost: 1, sortOrder: 0 },
  ];
  const underMinimum = calculate(costPlus([small], smallItems), { ...REPRO, users: 22, perUserFloor: 100 });
  assert.equal(underMinimum.tiers[0].belowFloor, true);
  assert.deepEqual(approvalTriggers(underMinimum.triggers).map((trigger) => trigger.code), ["BELOW_MIN_USERS"]);
  assert.equal(underMinimum.needsApproval, true);
  assert.equal(freshExportBlock(underMinimum, underMinimum.tiers[0])?.status, 403);

  const minimumAlone = calculate(costPlus([{ ...small, perUserFloor: 0 }], smallItems), {
    ...REPRO,
    users: 22,
  });
  assert.deepEqual(codes(minimumAlone), ["BELOW_MIN_USERS"]);
  assert.equal(minimumAlone.needsApproval, true);
});

test("a sub-cent floor is priced in cents, so the reviewed rate matches the export", () => {
  // Decimal(10, 2) keeps round-half-away-from-zero cents, the same rule as cents().
  const stored = (raw: number) => cents(raw);

  for (const config of [advantageConfig, markup([ADVANTAGE], ADVANTAGE_ITEMS)]) {
    for (const raw of [99.996, 99.994, 99.991, 100]) {
      const reviewedInputs = { ...REPRO, perUserFloor: raw };
      const reviewed = calculate(config, reviewedInputs);
      const savedFloor = stored(raw);
      assert.equal(reviewed.inputs.perUserFloor, savedFloor, `${config.model} ${raw}`);

      // What submitForReview persists, and what the export route reads back.
      const parsed = calcInputsSchema.parse(reviewedInputs);
      assert.equal(parsed.perUserFloor, savedFloor);
      const exported = calculate(config, { ...reviewedInputs, perUserFloor: savedFloor });

      assert.equal(reviewed.tiers[0].headlineRate, exported.tiers[0].headlineRate);
      assert.deepEqual(tierRatesFrom(reviewed.tiers), tierRatesFrom(exported.tiers));
      assert.equal(
        reviewed.triggers.some((trigger) => trigger.code === "FLOOR_CHANGED"),
        exported.triggers.some((trigger) => trigger.code === "FLOOR_CHANGED"),
      );

      const chargedBelowMinimum = reviewed.tiers.some(
        (tier) => tier.belowFloor && tier.perUserFloor < config.settings.minPerUserFloor,
      );
      if (chargedBelowMinimum) {
        assert.ok(
          reviewed.triggers.some((trigger) => trigger.code === "FLOOR_CHANGED"),
          `${config.model} charged under the floor without FLOOR_CHANGED`,
        );
        assert.equal(reviewed.needsApproval, true);
      }
    }
  }

  // 99.996 rounds to the published $100 floor: same price, no concession.
  const nudged = calculate(advantageConfig, { ...REPRO, perUserFloor: 99.996 });
  assert.equal(nudged.tiers[0].perUserFloor, 100);
  assert.equal(nudged.tiers[0].headlineRate, 2200);
  assert.equal(nudged.triggers.some((trigger) => trigger.code === "FLOOR_CHANGED"), false);
  assert.equal(nudged.needsApproval, false);

  // 99.994 rounds to $99.99. That is under the workspace floor, so both models
  // require review, and the saved cent reproduces the signed tierRates.
  // 128.015 is a half-cent tie. Binary `* 100` sits just under the tie and
  // would charge $128.01; decimal half-up, matching the quote column, is $128.02.
  assert.equal(cents(128.015), 128.02);
  const halfCent = calculate(advantageConfig, { ...REPRO, perUserFloor: 128.015 });
  assert.equal(halfCent.inputs.perUserFloor, 128.02);
  assert.equal(halfCent.tiers[0].belowFloor, true);
  assert.equal(halfCent.tiers[0].headlineRate, 2816.44);
  assert.equal(tierRatesFrom(halfCent.tiers)[0].rate, 2816.44);
  const halfCentStored = calculate(advantageConfig, { ...REPRO, perUserFloor: 128.02 });
  assert.deepEqual(tierRatesFrom(halfCentStored.tiers), tierRatesFrom(halfCent.tiers));

  for (const config of [advantageConfig, markup([ADVANTAGE], ADVANTAGE_ITEMS)]) {
    const cut = calculate(config, { ...REPRO, perUserFloor: 99.994 });
    assert.equal(cut.tiers[0].perUserFloor, 99.99, config.model);
    assert.equal(cut.tiers[0].headlineRate, 99.99 * REPRO.users, config.model);
    assert.ok(cut.triggers.some((trigger) => trigger.code === "FLOOR_CHANGED"), config.model);
    assert.equal(cut.needsApproval, true, config.model);
    assert.equal(freshExportBlock(cut, cut.tiers[0])?.status, 403);
    const reloaded = calculate(config, { ...REPRO, perUserFloor: 99.99 });
    assert.deepEqual(tierRatesFrom(reloaded.tiers), tierRatesFrom(cut.tiers));
  }
});

test("a floor-only quote exports as standard and cannot carry another offering", () => {
  const initial = forTier(calculate(advantageConfig, REPRO), "advantage");
  assert.equal(initial.needsApproval, false);
  assert.equal(freshExportBlock(initial, initial.tiers[0]), null);
  // The calculator save has no leadership decision, so a later export stays standard.
  assert.equal(savedExportApprovalState(false), "STANDARD");
  assert.equal(
    documentsIntro({ exportable: true, canExport: true, leadershipApproved: false }),
    "Within policy — exports are unlocked and stamped as standard pricing.",
  );
  assert.equal(savedExportOfferingError("advantage", "advantage"), null);
  assert.equal(freshExportBlock(initial, initial.tiers[0]), null);

  const gated: ServiceTierDef = {
    key: "keystone",
    label: "Co-Managed Keystone",
    coManaged: true,
    minUsers: 50,
  };
  const other = forTier(
    calculate(costPlus([ADVANTAGE, gated], [
      ...ADVANTAGE_ITEMS,
      { key: "tool-key", label: "Keystone tool", unit: "USER", tierKeys: ["keystone"], unitCost: 1, sortOrder: 3 },
    ]), REPRO),
    "keystone",
  );
  assert.equal(other.needsApproval, true);
  assert.equal(
    savedExportOfferingError("advantage", "keystone"),
    "This quote was saved for a different offering.",
  );
  assert.equal(freshExportBlock(other, other.tiers.find((tier) => tier.key === "keystone"))?.status, 403);

  assert.equal(savedExportApprovalState(true), "APPROVED");
  assert.equal(
    documentsIntro({ exportable: true, canExport: true, leadershipApproved: true }),
    "Approved — exports are unlocked and stamped with this quote reference.",
  );
});

test("PDF and quote-detail leadership warnings exclude the floor-applied trigger", () => {
  const floorOnly = forTier(calculate(advantageConfig, REPRO), "advantage");
  const withMargin = forTier(calculate(advantageConfig, { ...REPRO, sgmPct: 40 }), "advantage");
  const floorMessage = floorOnly.triggers[0]?.message ?? "";

  assert.match(floorMessage, /below the \$100\.00\/user floor/);
  assert.deepEqual(approvalReviewLines(floorOnly.triggers), []);
  assert.deepEqual(
    approvalReviewLines(withMargin.triggers).map((trigger) => trigger.code),
    ["SGM_NON_DEFAULT"],
  );
  assert.ok(
    approvalReviewLines(withMargin.triggers).every((trigger) => !trigger.message.includes("below the")),
  );

  const pdf = readFileSync(new URL("../src/lib/pdf/documents.tsx", import.meta.url), "utf8");
  const quoteDetail = readFileSync(new URL("../src/components/quote-detail.tsx", import.meta.url), "utf8");
  assert.match(pdf, /const reviewTriggers = approvalTriggers\(result\.triggers\)/);
  assert.match(pdf, /NON-STANDARD PRICING — LEADERSHIP REVIEW/);
  assert.match(pdf, /reviewTriggers\.map/);
  assert.match(pdf, /Per-user floor applied/);
  assert.doesNotMatch(pdf, /result\.triggers\.map/);
  assert.match(quoteDetail, /approvalReviewLines\(shownTriggers\)/);
  assert.match(quoteDetail, /Why this needs approval/);
  assert.doesNotMatch(quoteDetail, /result!\.triggers\.map/);
});
