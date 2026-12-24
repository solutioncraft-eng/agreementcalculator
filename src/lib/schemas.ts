import { z } from "zod";
import { cents } from "@/lib/pricing/engine";

/** A ServiceTier.key, unique within the pricing version that defines it. */
export const tierKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[a-z0-9][a-z0-9_-]*$/i, "Use letters, numbers, dashes or underscores");
export const unitSchema = z.enum(["USER", "DEVICE", "LOCATION", "FLAT"]);

export const calcInputsSchema = z.object({
  users: z.coerce.number().int().min(1).max(100_000),
  devices: z.coerce.number().int().min(0).max(200_000),
  locations: z.coerce.number().int().min(0).max(5_000),
  sgmPct: z.coerce.number().min(0).max(95).transform(cents),
  perUserFloor: z.coerce.number().min(0).max(10_000).transform(cents),
  /**
   * Share of the premium offering co-managed offerings are held to, percent.
   * Blank follows the share each offering carries.
   */
  premiumPct: z.preprocess(
    (value) => (value === "" || value === undefined ? null : value),
    z.coerce.number().min(1).max(100).nullable(),
  ),
  floorOverride: z.coerce.boolean(),
  addonMultiplier: z.coerce
    .number()
    .min(1, "Add-on multiplier must be at least 1× cost.")
    .max(20)
    .transform(cents),
  markupMultiple: z.coerce.number().min(1, "Markup must be at least 1× cost.").max(50).transform(cents),
  bundleKey: z.string().min(1).max(64),
  /**
   * Contract length in months. Blank or omitted prices the 3-year baseline.
   * Only 12, 24, 36 and 60 are sold.
   */
  termMonths: z.preprocess(
    (value) => (value === "" || value === undefined || value === null ? 36 : value),
    z.coerce
      .number()
      .int()
      .refine((months) => months === 12 || months === 24 || months === 36 || months === 60, {
        message: "Choose a 1-year, 2-year, 3-year or 5-year contract term.",
      }),
  ),
});

/** An optional, well-formed URL on one of `protocols`; blank is allowed and means "none". */
function optionalHttpUrl(protocols: string[], message: string) {
  return z
    .string()
    .trim()
    .max(500)
    .refine((value) => {
      if (value === "") return true;
      try {
        return protocols.includes(new URL(value).protocol);
      } catch {
        return false;
      }
    }, message)
    .optional();
}

export const exportPayloadSchema = z.object({
  docType: z.enum(["QUOTE", "COGS"]),
  tierKey: tierKeySchema,
  clientName: z.string().trim().min(1).max(120),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
  quoteId: z.string().trim().min(1).max(64).optional().or(z.literal("")),
  inputs: calcInputsSchema.optional(),
  timeZone: z.string().trim().max(64).optional(),
  // Customer-facing quote header, pulled from MSP Cadence. All optional, so an
  // export that does not use the integration is unchanged.
  customerLogoUrl: optionalHttpUrl(["https:"], "A customer logo URL must be https."),
  customerWebsite: optionalHttpUrl(["http:", "https:"], "A customer website must be a web address."),
  customerContactPhone: z.string().trim().max(60).optional(),
  customerTechnicalContactName: z.string().trim().max(120).optional(),
  customerTechnicalContactEmail: z.string().trim().max(160).optional(),
  customerExecutiveContactName: z.string().trim().max(120).optional(),
  customerExecutiveContactEmail: z.string().trim().max(160).optional(),
});

export const submitQuoteSchema = z.object({
  clientName: z.string().trim().min(2, "Client name is required").max(120),
  notes: z.string().trim().max(2000).optional(),
  requestedTierKey: tierKeySchema,
  inputs: calcInputsSchema,
});

export const reviewDecisionSchema = z.object({
  quoteId: z.string().min(1),
  decision: z.enum(["APPROVED", "CHANGES_REQUESTED", "DENIED", "COMMENTED"]),
  comment: z.string().trim().max(2000).optional(),
});

export const cogsItemSchema = z.object({
  label: z.string().trim().min(2).max(80),
  vendor: z.string().trim().max(80).optional().or(z.literal("")),
  category: z.string().trim().max(60).optional().or(z.literal("")),
  unit: unitSchema,
  /**
   * The offerings this item is part of. An item may serve several, or none
   * while the draft is being arranged; publish refuses an active item nobody
   * carries.
   */
  tierKeys: z.array(tierKeySchema).max(24),
  unitCost: z.coerce.number().min(0).max(100_000),
  active: z.coerce.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
});

/**
 * A version's own metadata. The pricing numbers are model-specific and live
 * behind the model's settings schema in `@/lib/pricing/models`.
 */
export const versionMetaSchema = z.object({
  label: z.string().trim().min(1).max(40),
  costBasis: z.string().trim().min(1).max(60),
  notes: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const tenantBrandingSchema = z.object({
  name: z.string().trim().min(2).max(80),
  accentColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Use a hex colour such as #F26B21")
    .optional()
    .or(z.literal("")),
  pdfFooter: z.string().trim().max(200).optional().or(z.literal("")),
});

const overrideRateSchema = z.preprocess(
  (value) => (value === "" || value === undefined ? null : value),
  z.coerce.number().min(0).max(100_000).nullable(),
);

/** One offering on a draft pricing version. */
export const serviceTierSchema = z.object({
  label: z.string().trim().min(2, "Name the offering.").max(40),
  description: z.string().trim().max(120).optional().or(z.literal("")),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
  /** The offering this one builds on. Empty means it stands alone. */
  parentKey: tierKeySchema.optional().or(z.literal("")),
  /** Delivered alongside the client's IT staff; priced with the co-managed lever. */
  coManaged: z.coerce.boolean().default(false),
  /** The offering co-managed offerings are measured against. One per version. */
  premium: z.coerce.boolean().default(false),
  /**
   * Share of the premium offering's rate this co-managed offering is expected to
   * hold, percent: 65 for a helpdesk level agreement, 53 for a higher-tier one.
   * Blank leaves the offering measured by the per-user floor instead.
   */
  premiumPct: z.preprocess(
    (value) => (value === "" || value === undefined ? null : value),
    z.coerce.number().min(1).max(100).nullable(),
  ),
  /**
   * Fewest users the offering is meant for. Blank sells at any size. A
   * co-managed offering under it can still be quoted and needs leadership
   * approval; any other offering under it cannot be selected.
   */
  minUsers: z.preprocess(
    (value) => (value === "" || value === undefined ? null : value),
    z.coerce.number().int().min(0).max(100_000).nullable(),
  ),
  /**
   * Flat-rate override components. Blank means "none"; any positive component
   * makes the offering sell for the sum instead of the model's formula.
   */
  overridePerUser: overrideRateSchema,
  overridePerDevice: overrideRateSchema,
  overridePerLocation: overrideRateSchema,
  overrideFlat: overrideRateSchema,
  /** Blank follows the quote's per-user floor; 0 means no floor for this offering. */
  perUserFloor: overrideRateSchema,
});

/**
 * Every offering's rate as stored on a submitted quote. Read back through this
 * schema so the review screen never has to trust the JSON column's shape.
 */
export const quoteTierRatesSchema = z
  .array(
    z.object({
      key: z.string().min(1),
      label: z.string().min(1),
      rate: z.coerce.number(),
      perUser: z.coerce.number(),
    }),
  )
  .min(1);

export const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/, "Use 3-32 lowercase letters, numbers or dashes"),
  pricingModel: z.enum(["COST_PLUS", "MARKUP_MULTIPLE"]),
  adminEmail: z.string().trim().toLowerCase().email(),
  adminName: z.string().trim().min(2).max(80),
  seedPricing: z.coerce.boolean().optional(),
});

export const bundleSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9_-]+$/, "Use lowercase letters, numbers, dashes or underscores"),
  label: z.string().trim().min(2).max(60),
  description: z.string().trim().max(160).optional().or(z.literal("")),
  discountPct: z.coerce.number().min(0).max(90),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
});

/// Slug used as the stable COGS item key inside a pricing version.
export function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}
