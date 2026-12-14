/**
 * A co-managed offering sells for a share of the premium agreement rather than
 * for what its own costs come to. Under its configured user minimum it stays
 * quotable, at the actual user count, and needs leadership approval.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NO_BUNDLE,
  type CalcInputs,
  type CogsLine,
  type PricingConfig,
  type ServiceTierDef,
} from "../src/lib/pricing/engine";
import { calculate } from "../src/lib/pricing/models";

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

/** Each offering carries one $1/user tool, so base tool cost is $10 at 10 users. */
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

function costPlus(tiers: ServiceTierDef[], bundlePct = 0): PricingConfig {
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
    bundles: [NO_BUNDLE, { key: "loyalty", label: "Loyalty", discountPct: bundlePct, sortOrder: 1 }],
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

/** Premium prices at $80 cost-plus; co-managed at $40. */
const premium: ServiceTierDef = {
  key: "premium",
  label: "Premium",
  parentKey: null,
  premium: true,
};
const helpdesk: ServiceTierDef = {
  key: "helpdesk",
  label: "Co-managed helpdesk",
  parentKey: null,
  coManaged: true,
  premiumPct: 65,
};

test("cost-plus sells a co-managed offering for its share of the premium rate, discounted after", () => {
  const result = calculate(costPlus([premium, helpdesk], 50), { ...INPUTS, bundleKey: "loyalty" });
  const [top, co] = result.tiers;
  assert.equal(top.standardRate, 80);
  assert.equal(co.premiumPct, 65);
  // 65% of the $80 pre-discount premium rate, not of the $40 discounted one.
  assert.equal(co.premiumTarget, 52);
  assert.equal(co.standardRate, 52);
  // The bundle discount comes off the share, and its own $40 cost-plus rate
  // never features.
  assert.equal(co.headlineRate, 26);
});

test("markup prices the same way on its own multiples", () => {
  const [top, co] = calculate(markup([premium, helpdesk]), INPUTS).tiers;
  assert.equal(top.standardRate, 40);
  assert.equal(co.premiumTarget, 26);
  assert.equal(co.standardRate, 26);
  assert.equal(co.headlineRate, 26);
});

test("a co-managed offering priced on its share needs no approval", () => {
  const result = calculate(costPlus([premium, helpdesk]), INPUTS);
  const co = result.tiers[1];
  assert.equal(co.standardRate, 52);
  assert.equal(co.belowPremiumPct, false);
  assert.equal(result.needsApproval, false);
});

test("two co-managed offerings on different shares sell for different rates", () => {
  const higherTier: ServiceTierDef = { ...helpdesk, key: "higher", label: "Higher", premiumPct: 53 };
  const [, hd, high] = calculate(costPlus([premium, helpdesk, higherTier]), INPUTS).tiers;
  assert.equal(hd.headlineRate, 52);
  assert.equal(high.headlineRate, 42.4);
});

test("a share that does not cover cost is lifted to cost and flagged", () => {
  const thin: ServiceTierDef = { ...helpdesk, premiumPct: 10 };
  const result = calculate(costPlus([premium, thin]), INPUTS);
  const co = result.tiers[1];
  assert.equal(co.premiumTarget, 8);
  assert.equal(co.costFloor, 20);
  assert.equal(co.headlineRate, 20);
  const trigger = result.triggers.find((t) => t.code === "PREMIUM_SHARE_BELOW_COST");
  assert.equal(trigger?.tierKey, "helpdesk");
  assert.equal(result.needsApproval, true);
});

test("a flat rate pinned on the offering wins over the share, and under it is flagged", () => {
  const pinned: ServiceTierDef = {
    ...helpdesk,
    rateOverride: { perUser: 3, perDevice: 0, perLocation: 0, flat: 0 },
  };
  const result = calculate(costPlus([premium, pinned]), INPUTS);
  const co = result.tiers[1];
  assert.equal(co.standardRate, 30);
  assert.equal(co.premiumTarget, 52);
  assert.equal(co.belowPremiumPct, true);
  const trigger = result.triggers.find((t) => t.code === "BELOW_PREMIUM_PCT");
  assert.equal(trigger?.tierKey, "helpdesk");
});

test("the premium share replaces the per-user floor for a co-managed offering", () => {
  const [top, co] = calculate(costPlus([premium, helpdesk]), { ...INPUTS, perUserFloor: 9 }).tiers;
  assert.equal(co.perUserFloor, 0);
  assert.equal(co.belowFloor, false);
  assert.equal(co.headlineRate, 58.5);
  // The floor still holds the fully managed premium offering, and the share is
  // a share of the rate it actually sells for.
  assert.equal(top.belowFloor, true);
  assert.equal(top.headlineRate, 90);
  assert.equal(co.premiumTarget, 58.5);
});

test("a share the account manager set overrides the configured one and is flagged", () => {
  const result = calculate(costPlus([premium, helpdesk]), { ...INPUTS, premiumPct: 40 });
  const co = result.tiers[1];
  assert.equal(co.premiumPct, 40);
  assert.equal(co.premiumTarget, 32);
  assert.equal(co.standardRate, 32);
  assert.equal(co.belowPremiumPct, false);
  const changed = result.triggers.find((t) => t.code === "PREMIUM_PCT_CHANGED");
  assert.equal(changed?.tierKey, "helpdesk");
});

test("with no premium offering chosen the per-user floor still holds a co-managed offering", () => {
  const [co] = calculate(costPlus([helpdesk]), { ...INPUTS, perUserFloor: 9 }).tiers;
  assert.equal(co.premiumPct, null);
  assert.equal(co.premiumTarget, null);
  assert.equal(co.belowFloor, true);
  assert.equal(co.headlinePerUser, 9);
});

test("an offering sells at any size with no minimum configured", () => {
  const [top, co] = calculate(costPlus([premium, helpdesk]), { ...INPUTS, users: 1 }).tiers;
  assert.equal(top.minUsers, null);
  assert.equal(top.available, true);
  assert.equal(co.available, true);
});

test("a co-managed offering under its user minimum stays quotable and needs approval", () => {
  const gated: ServiceTierDef = { ...helpdesk, minUsers: 50 };
  const underResult = calculate(costPlus([premium, gated]), { ...INPUTS, users: 40 });
  const under = underResult.tiers[1];
  const at = calculate(costPlus([premium, gated]), { ...INPUTS, users: 50 }).tiers[1];
  const over = calculate(costPlus([premium, gated]), { ...INPUTS, users: 60 }).tiers[1];
  assert.equal(under.minUsers, 50);
  assert.equal(under.belowMinUsers, true);
  assert.equal(under.available, true);
  assert.equal(underResult.triggers.some((trigger) => trigger.code === "BELOW_MIN_USERS"), true);
  assert.equal(at.belowMinUsers, false);
  assert.equal(at.available, true);
  assert.equal(over.available, true);
});

test("an offering built on a gated co-managed one inherits the strictest minimum", () => {
  const gated: ServiceTierDef = { ...helpdesk, minUsers: 50 };
  const child: ServiceTierDef = { key: "plus", label: "Plus", parentKey: "helpdesk", minUsers: 25 };
  const [, , plus] = calculate(costPlus([premium, gated, child]), { ...INPUTS, users: 40 }).tiers;
  assert.equal(plus.minUsers, 50);
  assert.equal(plus.coManaged, true);
  assert.equal(plus.belowMinUsers, true);
  assert.equal(plus.available, true);
});
