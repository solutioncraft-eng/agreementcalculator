/**
 * Agreement pricing engine.
 *
 * A tenant chooses a pricing *model* when its workspace is created, and every
 * pricing version records which model produced it. The models share
 * everything around the calculation — the COGS item list, the offering ladder,
 * the bundle discounts, the approval thresholds concept, the audit trail and
 * the stamped PDFs — and differ only in how cost becomes a sell rate:
 *
 *   COST_PLUS        rate = (tool + imputed labor) / (1 - service gross margin)
 *   MARKUP_MULTIPLE  rate = tool × markup multiple
 *
 * Each model lives in ./models/<model>.ts behind {@link PricingModelAdapter},
 * so adding one is additive: a settings type, a calculate function and a set
 * of approval triggers. Nothing outside this directory branches on the model.
 *
 * A version defines its own offerings (service tiers). An offering either
 * stands alone — priced from the COGS items assigned to it — or builds on a
 * parent, in which case it includes its whole parent chain's items and the
 * items it adds are priced with the add-on multiplier rather than the base one.
 * {@link priceTiers} owns that arithmetic for every model, so a model only
 * decides a few multipliers.
 *
 * Two things bend that arithmetic per offering. A *co-managed* offering is
 * delivered alongside the client's own IT staff, so the root of its chain is
 * priced with the model's co-managed lever (less imputed labor, or a lower
 * markup) instead of the main one. A *rate override* replaces the formula with
 * a flat rate per user / device / location / agreement the admin set on the
 * offering; the COGS cost floor, bundle cap and per-user floor still apply.
 *
 * One offering per version is the *premium* agreement. A co-managed offering is
 * measured against it rather than against the per-user floor: it carries the
 * share of the premium rate it is expected to hold — 65% for a helpdesk level
 * agreement, 53% for a higher-tier one — and a rate under that share is flagged
 * for leadership rather than lifted, because the co-managed formula sets the
 * price and the share is the policy on it.
 *
 * A co-managed offering can also name the fewest users it is meant for. A
 * quote under that count still prices at the actual user count — there is no
 * minimum charge — and selecting it flags the quote for leadership review.
 * Any other offering under its minimum cannot be selected. A calculated rate
 * under the per-user floor is not a concession: the floor is charged, the
 * quote notes it, and that alone does not require review.
 */

export type Unit = "USER" | "DEVICE" | "LOCATION" | "FLAT";
export type PricingModelKey = "COST_PLUS" | "MARKUP_MULTIPLE";

/** One offering a workspace sells, as frozen into a pricing version. */
export interface ServiceTierDef {
  key: string;
  label: string;
  description?: string | null;
  sortOrder?: number;
  /** Key of the offering this one builds on. Null/undefined when standalone. */
  parentKey?: string | null;
  /** Delivered alongside the client's IT staff; prices with the co-managed lever. */
  coManaged?: boolean;
  /** The offering co-managed offerings are measured against. One per version. */
  premium?: boolean;
  /**
   * Share of the premium offering's rate this co-managed offering is expected to
   * hold, percent: 65 means it sells for 65% of premium, i.e. 35% off it. Null
   * or undefined leaves the offering measured by the per-user floor instead.
   */
  premiumPct?: number | null;
  /**
   * Fewest users the offering is meant for. A co-managed offering under it can
   * still be quoted, at the actual user count, and leadership has to approve.
   * Any other offering under it cannot be selected. Null/undefined sells at
   * any size.
   */
  minUsers?: number | null;
  /** Flat rate that replaces the formula. Null/undefined when priced from cost. */
  rateOverride?: RateOverride | null;
  /**
   * Per-user floor for this offering alone. Null/undefined follows the quote's
   * floor; 0 sells with no floor.
   */
  perUserFloor?: number | null;
}

/** Flat monthly rate components an admin can pin on an offering. */
export interface RateOverride {
  perUser: number;
  perDevice: number;
  perLocation: number;
  flat: number;
}

export function overrideRate(override: RateOverride, i: CalcInputs): number {
  return (
    override.perUser * i.users +
    override.perDevice * i.devices +
    override.perLocation * i.locations +
    override.flat
  );
}

/** True when at least one component of the override is set. */
export function hasOverride(override: RateOverride | null | undefined): override is RateOverride {
  return (
    !!override &&
    (override.perUser > 0 || override.perDevice > 0 || override.perLocation > 0 || override.flat > 0)
  );
}

export interface CogsLine {
  key: string;
  label: string;
  vendor?: string | null;
  /** Customer-facing heading this item is listed under; null is guessed from the label. */
  category?: string | null;
  unit: Unit;
  /** Every offering this item is assigned to, by ServiceTier.key. */
  tierKeys: string[];
  unitCost: number;
  sortOrder?: number;
}

export interface BundleOption {
  key: string;
  label: string;
  description?: string | null;
  discountPct: number;
  highlight?: boolean;
  sortOrder?: number;
}

export interface CostPlusSettings {
  /** Labor is imputed as a multiple of tool cost (InfinIT's v11 default 3.10). */
  laborMultiplier: number;
  /** Default Service Gross Margin, percent. */
  defaultSgmPct: number;
  /** Maximum Service Gross Margin the slider allows, percent. */
  maxSgmPct: number;
  minPerUserFloor: number;
  /** Reduced multiplier applied to low-touch add-on tools. */
  addonMultiplier: number;
  /** Imputed labor on a co-managed offering's base tools, as a multiple of tool cost. */
  coManagedLaborMultiplier: number;
}

export interface MarkupSettings {
  /** Sell rate is tool cost times this multiple. */
  defaultMarkup: number;
  /** Lowest markup an AM can dial in without leadership review. */
  minMarkup: number;
  minPerUserFloor: number;
  /** Discount beyond this needs leadership review. */
  maxDiscountPct: number;
  /** Multiple applied to low-touch add-on tools. */
  addonMarkup: number;
  /** Markup on a co-managed offering's base tools. */
  coManagedMarkup: number;
}

export type ModelSettings = CostPlusSettings | MarkupSettings;

/** Standard contract length. Every published version prices this term at 0%. */
export const BASELINE_TERM_MONTHS = 36;

/** Shorter and longer terms an admin can price against the 3-year baseline. */
export const ADJUSTABLE_TERM_MONTHS = [12, 24, 60] as const;
export type AdjustableTermMonths = (typeof ADJUSTABLE_TERM_MONTHS)[number];

/** Every contract length the calculator can quote. */
export const ALLOWED_TERM_MONTHS = [12, 24, 36, 60] as const;
export type AllowedTermMonths = (typeof ALLOWED_TERM_MONTHS)[number];

export interface TermAdjustmentOption {
  months: AdjustableTermMonths;
  /**
   * Percent applied to the 3-year headline rate. Positive is a shorter-term
   * premium; negative is an extended-term discount.
   */
  adjustmentPct: number;
}

/**
 * Contract-term pricing on a pricing version. Ships disabled at 0% so existing
 * published versions keep today's rates until an admin turns it on.
 */
export interface TermAdjustments {
  enabled: boolean;
  baselineMonths: number;
  options: TermAdjustmentOption[];
}

export const DEFAULT_TERM_ADJUSTMENTS: TermAdjustments = {
  enabled: false,
  baselineMonths: BASELINE_TERM_MONTHS,
  options: [
    { months: 12, adjustmentPct: 0 },
    { months: 24, adjustmentPct: 0 },
    { months: 60, adjustmentPct: 0 },
  ],
};

/** The term the quote was priced at, and how that moved the 3-year rate. */
export interface TermQuote {
  enabled: boolean;
  termMonths: number;
  termAdjustmentPct: number;
  baselineMonths: number;
  /** Display copy, e.g. "2-year term (+10% shorter-term premium)". */
  label: string;
}

interface ConfigBase {
  versionId: string;
  versionLabel: string;
  costBasis: string;
  items: CogsLine[];
  bundles: BundleOption[];
  /** The version's offerings, in display order. Always at least one. */
  tiers: ServiceTierDef[];
  /**
   * Contract-term adjustments. Omitted on configs built before the setting
   * existed; the engine then prices the 3-year baseline.
   */
  termAdjustments?: TermAdjustments;
}

export type CostPlusConfig = ConfigBase & { model: "COST_PLUS"; settings: CostPlusSettings };
export type MarkupConfig = ConfigBase & { model: "MARKUP_MULTIPLE"; settings: MarkupSettings };

export type PricingConfig = CostPlusConfig | MarkupConfig;

/**
 * Levers an account manager can move on a single quote. Every model reads the
 * subset it cares about, so the calculator form, the QuoteRequest columns and
 * the PDF stamp stay one shape regardless of model.
 */
export interface CalcInputs {
  users: number;
  devices: number;
  locations: number;
  floorOverride: boolean;
  bundleKey: string;
  perUserFloor: number;
  /**
   * Share of the premium offering this quote holds co-managed offerings to,
   * percent. Null follows each offering's own share.
   */
  premiumPct: number | null;
  /** COST_PLUS: service gross margin, percent. */
  sgmPct: number;
  /** COST_PLUS: multiplier on low-touch add-on tools. */
  addonMultiplier: number;
  /** MARKUP_MULTIPLE: markup applied to tool cost. */
  markupMultiple: number;
  /**
   * Contract length in months. Omitted prices the 3-year baseline. Ignored
   * when the published version has term adjustments turned off.
   */
  termMonths?: number;
}

export type TriggerCode =
  | "SGM_NON_DEFAULT"
  | "FLOOR_CHANGED"
  | "TIER_BELOW_FLOOR"
  | "FLOOR_OVERRIDE"
  | "DISCOUNT_CAPPED_AT_COST"
  | "ADDON_MULTIPLIER_NON_DEFAULT"
  | "MARKUP_BELOW_DEFAULT"
  | "MARKUP_BELOW_MINIMUM"
  | "DISCOUNT_OVER_MAX"
  | "OVERRIDE_BELOW_COST"
  | "BELOW_PREMIUM_PCT"
  | "PREMIUM_SHARE_BELOW_COST"
  | "PREMIUM_PCT_CHANGED"
  | "BELOW_MIN_USERS";

export interface Trigger {
  code: TriggerCode;
  message: string;
  /** Set when the trigger is about one offering rather than the quote as a whole. */
  tierKey?: string;
}

export interface LineResult extends CogsLine {
  /** The offering this line was priced under: its own, not an inherited one. */
  tierKey: string;
  quantity: number;
  monthlyCost: number;
}

export interface TierResult {
  key: string;
  label: string;
  description?: string | null;
  /** Position in display order. */
  index: number;
  /** The offering this one builds on, or null when it stands alone. */
  parentKey: string | null;
  /** The root of this offering's chain is co-managed. */
  coManaged: boolean;
  /** The standard rate came from the offering's flat-rate override, not the formula. */
  overridden: boolean;
  /** Monthly tool cost — confidential, cumulative with the tiers below. */
  toolCost: number;
  /** The rate can never fall below this. Cost-plus adds imputed labor. */
  costFloor: number;
  /** Rate from the model's formula, before any bundle discount. */
  standardRate: number;
  /** Bundle discount actually applied (capped so the rate never goes below cost). */
  discount: number;
  discountedRate: number;
  /** Rate shown to the AM: the per-user floor rate when below floor and not overridden. */
  headlineRate: number;
  perUser: number;
  headlinePerUser: number;
  belowFloor: boolean;
  /**
   * Headline rate after the bundle and per-user floor, before any contract-term
   * adjustment. Equal to `headlineRate` on the 3-year baseline.
   */
  preTermHeadlineRate: number;
  /** Whether the per-user floor was applied before the term adjustment. */
  preTermBelowFloor: boolean;
  /**
   * Rate after the term percentage and the cost-floor cap, before the per-user
   * floor is re-checked. Equal to `headlineRate` when no term adjustment ran.
   */
  preFloorTermRate: number;
  /** A longer-term discount was lifted to the cost floor. Display only. */
  termCappedAtCost: boolean;
  /** The per-user floor this offering was held to: the quote's, or its own. */
  perUserFloor: number;
  /**
   * Share of the premium offering this co-managed offering is held to, percent.
   * Null when it is not measured against premium — every fully managed
   * offering, and a co-managed one in a version with no premium chosen.
   */
  premiumPct: number | null;
  /**
   * The rate `premiumPct` of the premium offering comes to, which is what the
   * offering sells for. Null with no share.
   */
  premiumTarget: number | null;
  /** The standard rate sits under `premiumTarget` — only a rate override can. */
  belowPremiumPct: boolean;
  /** Fewest users this offering is meant for. Null sells at any size. */
  minUsers: number | null;
  /**
   * Co-managed and under `minUsers`. The offering stays selectable and is
   * priced at the actual user count; quoting it needs leadership approval.
   */
  belowMinUsers: boolean;
  /**
   * The offering can be selected. False only when it is under `minUsers` and
   * is not co-managed.
   */
  available: boolean;
  discountCappedAtCost: boolean;
  /** This tier's own COGS lines. Its parent chain carries the rest. */
  lines: LineResult[];
}

/** A step up from a parent offering to the one built on it. */
export interface TierDelta {
  fromKey: string;
  toKey: string;
  toolCost: number;
  standardRate: number;
  discountedRate: number;
  perUser: number;
  /**
   * The step between the two headline rates — what the client actually pays to
   * move up. Zero when both offerings sit on the per-user floor, so anything
   * quoting an upgrade price must use this rather than `discountedRate`.
   */
  headlineRate: number;
  headlinePerUser: number;
}

export interface CalcResult {
  model: PricingModelKey;
  inputs: CalcInputs;
  bundle: BundleOption;
  /** The model's headline multiplier, for display: derived, never an input. */
  multiplier: number;
  /**
   * Where a dollar of the agreement rate goes. Cost-plus splits tool / labor /
   * margin; markup has no imputed labor, so labor is zero.
   */
  split: { toolPct: number; laborPct: number; sgmPct: number };
  /** Every offering priced, in display order. Never empty. */
  tiers: TierResult[];
  /** One entry per offering that builds on a parent. */
  deltas: TierDelta[];
  floorRate: number;
  triggers: Trigger[];
  needsApproval: boolean;
  /** Contract term the rates were priced at. Always present. */
  term: TermQuote;
}

export const NO_BUNDLE: BundleOption = {
  key: "none",
  label: "No bundle",
  description: "Standard rate",
  discountPct: 0,
  sortOrder: 0,
};

export const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * A per-user floor as the quote stores it. `QuoteRequest.perUserFloor` is
 * `Decimal(10, 2)`, which rounds half away from zero on the decimal digits.
 *
 * {@link round2} multiplies by 100 first. That misses a tie when the binary
 * value sits just under the decimal — `128.015 * 100` is `12801.4999…`, so it
 * becomes `$128.01` and the agreement is a cent per user short. This reads the
 * number's own decimal digits and rounds those half away from zero.
 */
export function cents(n: number): number {
  if (!Number.isFinite(n)) return n;
  const negative = n < 0;
  const text = Math.abs(n).toString();
  const decimal = /e/i.test(text) ? Math.abs(n).toFixed(12).replace(/\.?0+$/, "") : text;
  const [whole, fraction = ""] = decimal.split(".");
  const keep = fraction.slice(0, 2).padEnd(2, "0");
  const roundUp = (fraction[2] ?? "0") >= "5";
  const scaled = Number(whole) * 100 + Number(keep) + (roundUp ? 1 : 0);
  const result = scaled / 100;
  return negative ? -result : result;
}

/**
 * True when the floor the quote will charge is not the workspace minimum.
 * Compared in cents, and also when that cent is still under the raw minimum,
 * so a sub-cent entry cannot sell below policy without review.
 */
export function floorWasChanged(inputFloor: number, minimumFloor: number): boolean {
  const floor = cents(inputFloor);
  return floor !== cents(minimumFloor) || floor < minimumFloor;
}

/**
 * Quote inputs at the precision `QuoteRequest` stores.
 *
 * The floor, service gross margin, add-on multiplier and markup are all
 * `Decimal(*, 2)`. Pricing has to use that cent, or a direct export and a
 * later export of the saved quote disagree — a raised multiplier no longer
 * waits for review, so the first PDF is the one that has to match.
 */
export function normalizeCalcInputs(inputs: CalcInputs): CalcInputs {
  const perUserFloor = cents(inputs.perUserFloor);
  const sgmPct = cents(inputs.sgmPct);
  const addonMultiplier = cents(inputs.addonMultiplier);
  const markupMultiple = cents(inputs.markupMultiple);
  if (
    perUserFloor === inputs.perUserFloor &&
    sgmPct === inputs.sgmPct &&
    addonMultiplier === inputs.addonMultiplier &&
    markupMultiple === inputs.markupMultiple
  ) {
    return inputs;
  }
  return { ...inputs, perUserFloor, sgmPct, addonMultiplier, markupMultiple };
}

export function money(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
}

export function moneyRounded(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}

export function quantityFor(unit: Unit, i: CalcInputs): number {
  switch (unit) {
    case "USER":
      return i.users;
    case "DEVICE":
      return i.devices;
    case "LOCATION":
      return i.locations;
    case "FLAT":
      return 1;
  }
}

export function bundleFor(config: PricingConfig, key: string): BundleOption {
  return config.bundles.find((b) => b.key === key) ?? NO_BUNDLE;
}

export function linesFor(config: PricingConfig, tierKey: string, inputs: CalcInputs): LineResult[] {
  return config.items
    .filter((it) => it.tierKeys.includes(tierKey))
    .map((it) => {
      const quantity = quantityFor(it.unit, inputs);
      return { ...it, tierKey, quantity, monthlyCost: it.unitCost * quantity };
    })
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

/** The version's offerings in display order. */
export function orderedTiers(config: PricingConfig): ServiceTierDef[] {
  return [...config.tiers].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

/**
 * An offering's parent chain, root first and the offering itself last. A cycle
 * or a parent that names an offering the version does not define is treated as
 * the chain ending there, so a broken draft still prices rather than hanging.
 */
export function tierChain(tiers: ServiceTierDef[], key: string): ServiceTierDef[] {
  const chain: ServiceTierDef[] = [];
  const seen = new Set<string>();
  let current = tiers.find((tier) => tier.key === key);

  while (current && !seen.has(current.key)) {
    seen.add(current.key);
    chain.unshift(current);
    const parentKey = current.parentKey;
    current = parentKey ? tiers.find((tier) => tier.key === parentKey) : undefined;
  }

  return chain;
}

/** The offering a key names, or the base offering when it names none. */
export function tierResultFor(result: CalcResult, key: string): TierResult {
  return result.tiers.find((t) => t.key === key) ?? result.tiers[0];
}

/**
 * Triggers that require leadership review.
 *
 * `TIER_BELOW_FLOOR` stays on the full trigger list so the calculator, quote
 * detail and PDFs can say the floor rate was applied. Charging that floor is
 * the published policy, so it does not set `needsApproval`. Overriding the
 * floor, editing it, or any other concession still does.
 */
export function approvalTriggers<T extends { code: string }>(triggers: readonly T[]): T[] {
  return triggers.filter((trigger) => trigger.code !== "TIER_BELOW_FLOOR");
}

/**
 * The result as it applies to one quoted offering: quote-wide triggers stay,
 * triggers about other offerings drop out, and approval follows the triggers
 * that still require review. Every surface that knows which offering is being
 * sold reads through this.
 */
export function forTier(result: CalcResult, key: string): CalcResult {
  const tierKey = tierResultFor(result, key).key;
  const triggers = result.triggers.filter((t) => t.tierKey === undefined || t.tierKey === tierKey);
  return { ...result, triggers, needsApproval: approvalTriggers(triggers).length > 0 };
}

/**
 * Gross margin actually achieved at the rate being quoted, i.e. after the
 * bundle discount, the discount cap and the per-user floor have moved the rate
 * away from what the model's lever asked for. Measured against the tier's cost
 * floor, so cost-plus reads as margin over tool plus imputed labor and markup
 * as margin over tool cost.
 */
export function achievedSgmPct(tier: TierResult): number {
  if (tier.headlineRate <= 0) return 0;
  return round2((1 - tier.costFloor / tier.headlineRate) * 100);
}

/**
 * Every line included in an offering: its own, plus its parent chain's. An item
 * assigned to more than one offering in the chain is counted once, at the
 * offering closest to the root, which is where it is priced.
 */
export function includedLines(result: CalcResult, key: string): LineResult[] {
  const chain = tierChain(result.tiers, tierResultFor(result, key).key);
  const seen = new Set<string>();

  return chain
    .flatMap((tier) => result.tiers.find((t) => t.key === tier.key)?.lines ?? [])
    .filter((line) => {
      if (seen.has(line.key)) return false;
      seen.add(line.key);
      return true;
    });
}

/**
 * Applies the bundle discount, capped so a discount can never sell below the
 * cost floor. Shared by every model — the cap is a business rule, not a
 * property of a particular formula.
 */
export function applyBundle(standard: number, costFloor: number, bundlePct: number) {
  const raw = standard * (1 - bundlePct);
  const capped = bundlePct > 0 && raw < costFloor;
  const final = Math.max(raw, costFloor);
  // A standard rate that is itself under cost (a low add-on multiplier or a
  // markup below 1) is lifted to the floor, which is a surcharge rather than a
  // discount, so the discount stays at zero and `costFloorLift` carries it.
  return { final, capped, discount: Math.max(standard - final, 0) };
}

/** What the cost floor added back to a rate the levers put below cost. */
export function costFloorLift(tier: TierResult): number {
  return round2(Math.max(tier.discountedRate - tier.standardRate, 0));
}

/**
 * Two headline rates are the same quote when they are within half a dollar:
 * the per-user floor routinely lands several offerings on one rate, and no
 * surface may advertise a step between them.
 */
export function ratesDiffer(a: number, b: number): boolean {
  return Math.abs(a - b) > 0.5;
}

/** The per-user floor an offering is held to: its own when set, else the quote's. */
export function tierFloor(def: Pick<ServiceTierDef, "perUserFloor">, inputs: CalcInputs): number {
  return def.perUserFloor ?? inputs.perUserFloor;
}

/**
 * Share of the premium offering a co-managed offering is held to, percent: the
 * quote's when the account manager set one, else the offering's own. Null on
 * anything not measured against premium.
 */
export function premiumShare(
  def: Pick<ServiceTierDef, "premiumPct">,
  inputs: CalcInputs,
): number | null {
  return inputs.premiumPct ?? def.premiumPct ?? null;
}

/**
 * Per-user floor handling, shared by every model. Callers pass a floor already
 * in cents for the quote's own floor; an offering floor keeps the precision
 * its version stored.
 */
export function applyFloor(rate: number, inputs: CalcInputs, perUserFloor = inputs.perUserFloor) {
  const users = Math.max(inputs.users, 1);
  const floorRate = perUserFloor * users;
  const belowFloor = !inputs.floorOverride && rate / users < perUserFloor;
  return { users, floorRate, belowFloor, headlineRate: belowFloor ? floorRate : rate };
}

/** How a model turns tool cost into a rate, for one set of quote inputs. */
export interface TierPricing {
  /** Cost floor multiplier on the base tier's tools, e.g. 1 + labor multiple. */
  costMultiplier: number;
  /** Sell multiplier on the base tier's tools. */
  baseMultiplier: number;
  /** Sell multiplier on the tools each tier above the base adds. */
  addonMultiplier: number;
  /** Cost floor and sell multipliers for the base tools of a co-managed chain. */
  coManaged: { costMultiplier: number; baseMultiplier: number };
  /** Bundle discount as a fraction, e.g. 0.15. */
  bundlePct: number;
}

/**
 * Prices every offering the version defines. An offering carries the COGS items
 * of its parent chain on top of its own: the chain's root is priced with the
 * base multiplier (cost-plus imputes labor on it), everything the chain adds
 * above the root with the add-on multiplier. A standalone offering is its own
 * root, and a strict ladder — every offering parented to the one below it —
 * reduces to the original cumulative arithmetic exactly.
 */
export function priceTiers(
  config: PricingConfig,
  inputs: CalcInputs,
  pricing: TierPricing,
): { tiers: TierResult[]; deltas: TierDelta[]; floorRate: number; users: number } {
  const defs = orderedTiers(config);
  const users = Math.max(inputs.users, 1);
  const floorRate = inputs.perUserFloor * users;

  const priced = defs.map((def, index) => {
    const chain = tierChain(defs, def.key);
    const lines = linesFor(config, def.key, inputs);

    // An item assigned to several offerings in the chain is priced once, at the
    // offering nearest the root, so sharing a tool never charges for it twice.
    const counted = new Set<string>();
    let baseTool = 0;
    let addonTool = 0;
    chain.forEach((member, depth) => {
      for (const line of linesFor(config, member.key, inputs)) {
        if (counted.has(line.key)) continue;
        counted.add(line.key);
        if (depth === 0) baseTool += line.monthlyCost;
        else addonTool += line.monthlyCost;
      }
    });

    const coManaged = chain[0]?.coManaged === true;
    const base = coManaged ? pricing.coManaged : pricing;
    const costFloor = baseTool * base.costMultiplier + addonTool;
    const override = hasOverride(def.rateOverride) ? def.rateOverride : null;
    const standardRate = override
      ? overrideRate(override, inputs)
      : baseTool * base.baseMultiplier + addonTool * pricing.addonMultiplier;
    const bundle = applyBundle(standardRate, costFloor, pricing.bundlePct);

    return { def, index, chain, lines, coManaged, override, baseTool, addonTool, costFloor, standardRate, bundle };
  });

  // The premium offering's rate before any bundle discount, held to its own
  // per-user floor: what a co-managed offering's share is a share of.
  const premium = priced.find((entry) => entry.def.premium === true);
  const premiumBasis = premium
    ? applyFloor(premium.standardRate, inputs, tierFloor(premium.def, inputs)).headlineRate
    : null;

  const tiers = priced.map((entry) => {
    const { def, index, chain, lines, coManaged, override, baseTool, addonTool, costFloor } = entry;

    // A co-managed offering sells for its share of the premium offering rather
    // than for what its own costs come to, and the per-user floor no longer
    // holds it. With no premium chosen — every version published before premium
    // offerings existed — it is priced from cost and held to the floor as before.
    const share = coManaged && def.premium !== true ? premiumShare(def, inputs) : null;
    const measuredOnPremium = share !== null && premiumBasis !== null;
    const premiumTarget = measuredOnPremium ? round2((premiumBasis * share) / 100) : null;

    // A rate typed straight onto the offering still wins, so an admin can price
    // one off the share deliberately.
    const onPremium = premiumTarget !== null && override === null;
    const standardRate = onPremium ? premiumTarget : entry.standardRate;
    const bundle = onPremium ? applyBundle(standardRate, costFloor, pricing.bundlePct) : entry.bundle;

    const perUserFloor = measuredOnPremium ? 0 : tierFloor(def, inputs);
    const floor = applyFloor(bundle.final, inputs, perUserFloor);

    // An offering built on one with a minimum inherits the strictest one in
    // the chain. A co-managed chain under it can still be quoted — leadership
    // approves the exception, and the rate uses this quote's user count.
    // Anything else under its minimum cannot be selected.
    const minUsers = chain.reduce<number | null>(
      (lowest, member) =>
        member.minUsers === null || member.minUsers === undefined
          ? lowest
          : Math.max(lowest ?? 0, member.minUsers),
      null,
    );
    const underMinimum = minUsers !== null && inputs.users < minUsers;
    const belowMinUsers = coManaged && underMinimum;

    return {
      key: def.key,
      label: def.label,
      description: def.description,
      index,
      parentKey: chain.length > 1 ? chain[chain.length - 2].key : null,
      coManaged,
      overridden: override !== null,
      toolCost: baseTool + addonTool,
      costFloor,
      standardRate,
      discount: bundle.discount,
      discountedRate: bundle.final,
      headlineRate: floor.headlineRate,
      perUser: bundle.final / users,
      headlinePerUser: floor.headlineRate / users,
      belowFloor: floor.belowFloor,
      preTermHeadlineRate: floor.headlineRate,
      preTermBelowFloor: floor.belowFloor,
      preFloorTermRate: floor.headlineRate,
      termCappedAtCost: false,
      perUserFloor,
      premiumPct: measuredOnPremium ? share : null,
      premiumTarget,
      minUsers,
      belowMinUsers,
      available: !underMinimum || belowMinUsers,
      belowPremiumPct: premiumTarget !== null && round2(standardRate) < premiumTarget,
      discountCappedAtCost: bundle.capped,
      lines,
    };
  });

  const deltas = tiers.flatMap((tier) => {
    const parent = tier.parentKey ? tiers.find((t) => t.key === tier.parentKey) : undefined;
    if (!parent) return [];
    return [
      {
        fromKey: parent.key,
        toKey: tier.key,
        toolCost: tier.toolCost - parent.toolCost,
        standardRate: tier.standardRate - parent.standardRate,
        discountedRate: tier.discountedRate - parent.discountedRate,
        perUser: (tier.discountedRate - parent.discountedRate) / users,
        headlineRate: tier.headlineRate - parent.headlineRate,
        headlinePerUser: (tier.headlineRate - parent.headlineRate) / users,
      },
    ];
  });

  return { tiers, deltas, floorRate, users };
}

/** Where an offering's standard rate came from, for the rate breakdown line. */
export function standardRateLabel(tier: TierResult, result: CalcResult): string {
  if (tier.overridden) return "Flat rate set by your admin";
  if (tier.premiumTarget !== null) {
    return `Standard rate at ${tier.premiumPct}% of the premium offering`;
  }
  if (result.model === "COST_PLUS") {
    return `Standard rate at ${result.split.sgmPct}% SGM${tier.coManaged ? ", co-managed labor" : ""}`;
  }
  return tier.coManaged
    ? "Standard rate at the co-managed markup"
    : `Standard rate at ${result.multiplier.toFixed(2)}× tool cost`;
}

/** One trigger per offering whose flat-rate override sits under its cost floor. */
export function overrideTriggers(tiers: TierResult[]): Trigger[] {
  return tiers
    .filter((tier) => tier.overridden && tier.standardRate < tier.costFloor)
    .map((tier) => ({
      code: "OVERRIDE_BELOW_COST" as const,
      tierKey: tier.key,
      message: `${tier.label} flat rate ${money(tier.standardRate)} is below its ${money(tier.costFloor)} cost floor — floor charged`,
    }));
}

/** One trigger per offering whose bundle discount was capped at its cost floor. */
export function discountCappedTriggers(tiers: TierResult[], floorName: string): Trigger[] {
  return tiers
    .filter((tier) => tier.discountCappedAtCost)
    .map((tier) => ({
      code: "DISCOUNT_CAPPED_AT_COST" as const,
      tierKey: tier.key,
      message: `${tier.label} bundle discount capped at ${floorName}`,
    }));
}

/**
 * One trigger per offering the quote holds to a share other than the one the
 * version configured, one per offering whose rate override lands under its
 * share, and one per offering whose share does not cover what it costs to
 * deliver.
 */
export function premiumTriggers(tiers: TierResult[], defs: ServiceTierDef[]): Trigger[] {
  return tiers.flatMap((tier) => {
    if (tier.premiumPct === null || tier.premiumTarget === null) return [];
    const configured = defs.find((def) => def.key === tier.key)?.premiumPct ?? null;
    const triggers: Trigger[] = [];
    if (configured !== null && round2(tier.premiumPct) !== round2(configured)) {
      triggers.push({
        code: "PREMIUM_PCT_CHANGED",
        tierKey: tier.key,
        message: `${tier.label} held to ${tier.premiumPct}% of the premium offering (configured ${configured}%)`,
      });
    }
    if (tier.belowPremiumPct) {
      triggers.push({
        code: "BELOW_PREMIUM_PCT",
        tierKey: tier.key,
        message: `${tier.label} at ${money(tier.standardRate)} is under ${tier.premiumPct}% of the premium offering (${money(tier.premiumTarget)})`,
      });
    }
    if (round2(tier.premiumTarget) < round2(tier.costFloor)) {
      triggers.push({
        code: "PREMIUM_SHARE_BELOW_COST",
        tierKey: tier.key,
        message: `${tier.label} at ${tier.premiumPct}% of the premium offering (${money(tier.premiumTarget)}) is under its cost of ${money(tier.costFloor)}`,
      });
    }
    return triggers;
  });
}

/**
 * One trigger per co-managed offering quoted for fewer users than it is meant
 * for. The rate is still the one the offering computes at the actual user
 * count; the trigger only sends that quote through leadership review.
 */
export function belowMinUsersTriggers(tiers: TierResult[], users: number): Trigger[] {
  return tiers
    .filter((tier) => tier.belowMinUsers)
    .map((tier) => ({
      code: "BELOW_MIN_USERS" as const,
      tierKey: tier.key,
      message: `${tier.label} requested for ${users} users (minimum ${tier.minUsers})`,
    }));
}

/**
 * One trigger per offering whose rate landed under the per-user floor.
 * Informational: the floor rate is what gets quoted, and this trigger does not
 * by itself require leadership approval.
 */
export function belowFloorTriggers(tiers: TierResult[]): Trigger[] {
  return tiers
    .filter((tier) => tier.belowFloor)
    .map((tier) => ({
      code: "TIER_BELOW_FLOOR" as const,
      tierKey: tier.key,
      message: `${tier.label} rate ${money(tier.perUser)}/user is below the ${money(tier.perUserFloor)}/user floor — floor rate applied`,
    }));
}

export function isAllowedTermMonths(value: number): value is AllowedTermMonths {
  return (ALLOWED_TERM_MONTHS as readonly number[]).includes(value);
}

export function isAdjustableTermMonths(value: number): value is AdjustableTermMonths {
  return (ADJUSTABLE_TERM_MONTHS as readonly number[]).includes(value);
}

/** Fill in any missing term rows so every version prices the same four lengths. */
export function normalizeTermAdjustments(value?: TermAdjustments | null): TermAdjustments {
  const source = value ?? DEFAULT_TERM_ADJUSTMENTS;
  const byMonths = new Map(source.options.map((option) => [option.months, option.adjustmentPct]));
  return {
    enabled: source.enabled === true,
    baselineMonths: BASELINE_TERM_MONTHS,
    options: ADJUSTABLE_TERM_MONTHS.map((months) => ({
      months,
      adjustmentPct: Number.isFinite(byMonths.get(months)) ? (byMonths.get(months) as number) : 0,
    })),
  };
}

export function termAdjustmentsOf(config: Pick<PricingConfig, "termAdjustments">): TermAdjustments {
  return normalizeTermAdjustments(config.termAdjustments);
}

/**
 * The contract length this quote is priced at. Disabled versions, omitted
 * inputs and unknown lengths all fall back to the 3-year baseline.
 */
export function resolvedTermMonths(
  config: Pick<PricingConfig, "termAdjustments">,
  inputs: Pick<CalcInputs, "termMonths">,
): AllowedTermMonths {
  const adjustments = termAdjustmentsOf(config);
  if (!adjustments.enabled) return BASELINE_TERM_MONTHS;
  const requested = inputs.termMonths ?? adjustments.baselineMonths;
  return isAllowedTermMonths(requested) ? requested : BASELINE_TERM_MONTHS;
}

export function termAdjustmentPctFor(
  config: Pick<PricingConfig, "termAdjustments">,
  termMonths: number,
): number {
  const adjustments = termAdjustmentsOf(config);
  if (!adjustments.enabled || termMonths === adjustments.baselineMonths) return 0;
  return adjustments.options.find((option) => option.months === termMonths)?.adjustmentPct ?? 0;
}

function formatPct(pct: number): string {
  const rounded = round2(pct);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

/** "1-year", "2-year", "3-year", "5-year". */
export function termLengthLabel(termMonths: number): string {
  const years = termMonths / 12;
  return `${years}-year`;
}

/**
 * Copy for the selected term. 3-year stays "3-year term" with no discount
 * framing; shorter terms are premiums and a configured longer term can be a
 * discount.
 */
export function termAdjustmentLabel(
  termMonths: number,
  adjustmentPct: number,
  enabled: boolean,
): string {
  if (!enabled) return "";
  const length = `${termLengthLabel(termMonths)} term`;
  if (termMonths === BASELINE_TERM_MONTHS) return length;
  if (adjustmentPct === 0) return length;
  const signed = `${adjustmentPct > 0 ? "+" : ""}${formatPct(adjustmentPct)}%`;
  if (adjustmentPct > 0) return `${length} (${signed} shorter-term premium)`;
  return `${length} (${signed} extended-term discount)`;
}

/** Badge next to a term option: "+10%", "Standard", "-5%", "0%". */
export function termAdjustmentBadge(termMonths: number, adjustmentPct: number): string {
  if (termMonths === BASELINE_TERM_MONTHS) return "Standard";
  if (adjustmentPct === 0) return "0%";
  return `${adjustmentPct > 0 ? "+" : ""}${formatPct(adjustmentPct)}%`;
}

function rebuildDeltas(tiers: TierResult[], users: number): TierDelta[] {
  return tiers.flatMap((tier) => {
    const parent = tier.parentKey ? tiers.find((t) => t.key === tier.parentKey) : undefined;
    if (!parent) return [];
    return [
      {
        fromKey: parent.key,
        toKey: tier.key,
        toolCost: tier.toolCost - parent.toolCost,
        standardRate: tier.standardRate - parent.standardRate,
        discountedRate: tier.discountedRate - parent.discountedRate,
        perUser: (tier.discountedRate - parent.discountedRate) / users,
        headlineRate: tier.headlineRate - parent.headlineRate,
        headlinePerUser: (tier.headlineRate - parent.headlineRate) / users,
      },
    ];
  });
}

/**
 * Apply the selected contract-term adjustment once, after the bundle and the
 * per-user floor. A longer-term discount cannot sell below the cost floor or
 * the per-user floor. Choosing a published term is policy, so this never adds
 * an approval trigger of its own.
 */
export function applyTermAdjustments(config: PricingConfig, result: CalcResult): CalcResult {
  const adjustments = termAdjustmentsOf(config);
  const termMonths = resolvedTermMonths(config, result.inputs);
  const termAdjustmentPct = termAdjustmentPctFor(config, termMonths);
  const term: TermQuote = {
    enabled: adjustments.enabled,
    termMonths,
    termAdjustmentPct,
    baselineMonths: adjustments.baselineMonths,
    label: termAdjustmentLabel(termMonths, termAdjustmentPct, adjustments.enabled),
  };

  const inputs = { ...result.inputs, termMonths };
  if (!adjustments.enabled || termAdjustmentPct === 0) {
    return {
      ...result,
      inputs,
      term,
      tiers: result.tiers.map((tier) => ({
        ...tier,
        preTermHeadlineRate: tier.preTermHeadlineRate ?? tier.headlineRate,
        preTermBelowFloor: tier.preTermBelowFloor ?? tier.belowFloor,
        preFloorTermRate: tier.preFloorTermRate ?? tier.headlineRate,
        termCappedAtCost: tier.termCappedAtCost ?? false,
      })),
    };
  }

  const users = Math.max(inputs.users, 1);
  const factor = 1 + termAdjustmentPct / 100;
  const tiers = result.tiers.map((tier) => {
    const preTermHeadlineRate = tier.headlineRate;
    let rate = round2(preTermHeadlineRate * factor);
    let termCappedAtCost = false;
    // A premium only raises the rate. A published term discount is held to
    // cost, but that cap is policy rather than a bundle concession, so it
    // does not reuse discountCappedAtCost or send the quote for review.
    if (termAdjustmentPct < 0 && rate < tier.costFloor) {
      rate = round2(tier.costFloor);
      termCappedAtCost = true;
    }
    const preFloorTermRate = rate;
    const floor = applyFloor(rate, inputs, tier.perUserFloor);
    return {
      ...tier,
      preTermHeadlineRate,
      preTermBelowFloor: tier.belowFloor,
      preFloorTermRate,
      termCappedAtCost,
      perUser: rate / users,
      headlineRate: floor.headlineRate,
      headlinePerUser: floor.headlineRate / users,
      belowFloor: floor.belowFloor,
    };
  });

  const kept = result.triggers.filter((trigger) => trigger.code !== "TIER_BELOW_FLOOR");
  const triggers = [...kept, ...belowFloorTriggers(tiers)];

  return {
    ...result,
    inputs,
    term,
    tiers,
    deltas: rebuildDeltas(tiers, users),
    triggers,
    needsApproval: approvalTriggers(triggers).length > 0,
  };
}

/** Dollar change the term adjustment made to an offering's headline rate. */
export function termAdjustmentAmount(tier: TierResult): number {
  return round2(tier.headlineRate - (tier.preTermHeadlineRate ?? tier.headlineRate));
}

/** Raw term percentage applied before any post-term floor lift. */
export function rawTermAdjustmentAmount(tier: TierResult): number {
  return round2((tier.preFloorTermRate ?? tier.headlineRate) - (tier.preTermHeadlineRate ?? tier.headlineRate));
}

/**
 * Customer-facing term note for one offering. A floor that absorbs a published
 * discount drops the percentage so the PDF does not claim a saving the rate
 * does not show.
 */
export function termDocumentNote(result: CalcResult, tier: TierResult): string {
  if (!result.term.enabled) return "";
  const length = `${termLengthLabel(result.term.termMonths)} term`;
  if (result.term.termAdjustmentPct === 0) return `${result.term.label || length}.`;
  const actual = termAdjustmentAmount(tier);
  if (actual === 0) return `${length}.`;
  const expected = round2((tier.preTermHeadlineRate * result.term.termAdjustmentPct) / 100);
  if (Math.abs(actual - expected) < 0.015) return `Priced as a ${result.term.label}.`;
  return `Priced as a ${length}.`;
}

export interface PricingModelAdapter<S extends ModelSettings> {
  key: PricingModelKey;
  label: string;
  /** One line an admin sees when choosing the model. */
  summary: string;
  defaults: S;
  /** Inputs a fresh quote starts from under this model. */
  startingInputs(settings: S): Omit<CalcInputs, "users" | "devices" | "locations">;
  calculate(config: PricingConfig & { settings: S }, inputs: CalcInputs): CalcResult;
}
