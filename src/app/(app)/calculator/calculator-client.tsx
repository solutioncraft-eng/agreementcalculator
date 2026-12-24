"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import type { Customer } from "@/lib/mspcadence";
import {
  achievedSgmPct,
  approvalTriggers,
  cents,
  costFloorLift,
  includedLines,
  floorWasChanged,
  money,
  round2,
  ratesDiffer,
  standardRateLabel,
  rawTermAdjustmentAmount,
  termAdjustmentBadge,
  termAdjustmentsOf,
  termLengthLabel,
  tierChain,
  moneyRounded,
  tierResultFor,
  forTier,
  type CalcInputs,
  type PricingConfig,
  type TierResult,
} from "@/lib/pricing/engine";
import { calculate } from "@/lib/pricing/models";
import { submitForReview, type SubmitState } from "./actions";
import { downloadExport } from "@/lib/export-client";

/**
 * The add-on multiplier is typed rather than dragged, so it is clamped to the
 * range the server accepts — a rate built from a value the server would reject
 * is not a rate anyone can quote.
 */
function clampMultiplier(raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return 1;
  // The quote stores this at two decimal places. Price and display that cent,
  // so a typed 5.125 is the 5.13× a later export reloads.
  return cents(Math.min(Math.max(value, 1), 20));
}

const UNIT_LABEL: Record<string, string> = {
  USER: "per user",
  DEVICE: "per device",
  LOCATION: "per location",
  FLAT: "per agreement",
};

export function CalculatorClient({
  config,
  defaults,
  customerDirectory,
  canAdminister,
}: {
  config: PricingConfig;
  defaults: CalcInputs;
  /** Whether this workspace has MSP Cadence connected. */
  customerDirectory: boolean;
  canAdminister: boolean;
}) {
  const [inputs, setInputs] = useState<CalcInputs>(defaults);
  const [tierKey, setTierKey] = useState<string>(config.tiers[0]?.key ?? "");
  const [clientName, setClientName] = useState("");
  // Set only by the customer picker: a quote built from a typed client name
  // stays exactly as it was.
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [notes, setNotes] = useState("");
  const [showCosts, setShowCosts] = useState(true);
  const [exportError, setExportError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [state, submitAction, submitting] = useActionState<SubmitState, FormData>(submitForReview, {});

  const result = useMemo(() => forTier(calculate(config, inputs), tierKey), [config, inputs, tierKey]);
  const reviewTriggers = approvalTriggers(result.triggers);
  const set = <K extends keyof CalcInputs>(key: K, value: CalcInputs[K]) =>
    setInputs((prev) => ({ ...prev, [key]: value }));

  const selected = tierResultFor(result, tierKey);
  const actualSgmPct = achievedSgmPct(selected);
  const justificationMissing = selected.belowMinUsers && !notes.trim();
  // An offering the client is too small for cannot stay selected as the seat
  // count moves, so the quote falls back to the first one that does sell.
  const firstAvailable = result.tiers.find((tierResult) => tierResult.available)?.key;
  useEffect(() => {
    if (!selected.available && firstAvailable) setTierKey(firstAvailable);
  }, [selected.available, firstAvailable]);
  // The share only exists where the version measures something against premium.
  const sharesPremium = result.tiers.some((tierResult) => tierResult.premiumPct !== null);
  const termAdjustments = termAdjustmentsOf(config);
  const selectedTermMonths = inputs.termMonths ?? termAdjustments.baselineMonths;
  // The root of the selected offering's chain: everything above it is an add-on.
  const baseKey = tierChain(result.tiers, selected.key)[0]?.key;

  async function runExport(docType: "QUOTE" | "COGS") {
    setExportError(null);
    if (!clientName.trim()) {
      setExportError("Enter a client name before exporting.");
      return;
    }
    setBusy(docType);
    const error = await downloadExport({
      docType,
      tierKey: selected.key,
      clientName,
      notes,
      inputs,
      ...(customer
        ? {
            customerLogoUrl: customer.logoUrl ?? undefined,
            customerWebsite: customer.website ?? undefined,
            customerContactPhone: customer.contactPhone ?? undefined,
            customerTechnicalContactName: customer.technicalContactName ?? undefined,
            customerTechnicalContactEmail: customer.technicalContactEmail ?? undefined,
            customerExecutiveContactName: customer.executiveContactName ?? undefined,
            customerExecutiveContactEmail: customer.executiveContactEmail ?? undefined,
          }
        : {}),
    });
    setBusy(null);
    if (error) setExportError(error);
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Agreement calculator</p>
          <h1 className="mt-2 text-[32px] leading-9">Build a managed services agreement</h1>
        </div>
        <div className="text-right text-[13px] text-slate">
          <p>
            Pricing version{" "}
            <span className="font-display font-bold text-navy">{config.versionLabel}</span>
          </p>
          <p>Cost basis {config.costBasis}</p>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[380px_1fr]">
        <div className="space-y-6">
          <section className="card">
            <h2 className="text-[18px]">Environment</h2>
            <div className="mt-4 space-y-4">
              <Counter label="Users" value={inputs.users} min={1} max={2000} onChange={(v) => set("users", v)} />
              <Counter
                label="Devices"
                value={inputs.devices}
                min={0}
                max={5000}
                onChange={(v) => set("devices", v)}
              />
              <Counter
                label="Locations"
                value={inputs.locations}
                min={0}
                max={100}
                onChange={(v) => set("locations", v)}
              />
            </div>
          </section>

          <section className="card">
            {config.model === "COST_PLUS" ? (
              <>
                <div className="flex items-baseline justify-between">
                  <h2 className="text-[18px]">Service gross margin</h2>
                  <span
                    className={clsx(
                      "font-display text-[18px] font-bold",
                      round2(inputs.sgmPct) < round2(config.settings.defaultSgmPct)
                        ? "text-orange"
                        : "text-navy",
                    )}
                  >
                    {inputs.sgmPct}%
                  </span>
                </div>
                <input
                  id="sgm"
                  type="range"
                  min={0}
                  max={config.settings.maxSgmPct}
                  step={1}
                  value={inputs.sgmPct}
                  onChange={(e) => set("sgmPct", Number(e.target.value))}
                  className="mt-3 w-full"
                  aria-label="Service gross margin"
                />
                <p className="mt-1 text-[12px] text-slate">
                  Default {config.settings.defaultSgmPct}% · derived multiplier{" "}
                  {result.multiplier.toFixed(2)}×
                </p>
              </>
            ) : (
              <>
                <div className="flex items-baseline justify-between">
                  <h2 className="text-[18px]">Markup on tool cost</h2>
                  <span
                    className={clsx(
                      "font-display text-[18px] font-bold",
                      round2(inputs.markupMultiple) < round2(config.settings.defaultMarkup)
                        ? "text-orange"
                        : "text-navy",
                    )}
                  >
                    {inputs.markupMultiple.toFixed(2)}×
                  </span>
                </div>
                <input
                  id="markup"
                  type="range"
                  min={1}
                  max={Math.max(config.settings.defaultMarkup * 2, 8)}
                  step={0.05}
                  value={inputs.markupMultiple}
                  onChange={(e) => set("markupMultiple", Number(e.target.value))}
                  className="mt-3 w-full"
                  aria-label="Markup on tool cost"
                />
                <p className="mt-1 text-[12px] text-slate">
                  Default {config.settings.defaultMarkup}× · review below{" "}
                  {config.settings.minMarkup}×
                </p>
              </>
            )}
            <p className="mt-2 text-[12px] text-slate">
              Actual margin at the quoted rate{" "}
              <span className="font-display font-bold text-navy">{actualSgmPct}%</span>
            </p>
          </section>

          <section className="card">
            <h2 className="text-[18px]">Pricing floors</h2>
            <div className="mt-4 space-y-5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label" htmlFor="floor">
                    Per-user floor
                  </label>
                  <input
                    id="floor"
                    type="number"
                    min={0}
                    step={5}
                    value={inputs.perUserFloor}
                    onChange={(e) => set("perUserFloor", Number(e.target.value))}
                    className={clsx(
                      "field mt-1",
                      floorWasChanged(inputs.perUserFloor, config.settings.minPerUserFloor) && "field-alert",
                    )}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="addon">
                    Add-on {config.model === "COST_PLUS" ? "multiplier" : "markup"}
                  </label>
                  <input
                    id="addon"
                    type="number"
                    min={1}
                    step={0.01}
                    max={20}
                    value={inputs.addonMultiplier}
                    onChange={(e) => set("addonMultiplier", clampMultiplier(e.target.value))}
                    disabled={config.model !== "COST_PLUS"}
                    className={clsx(
                      "field mt-1",
                      config.model === "COST_PLUS" &&
                        round2(inputs.addonMultiplier) < round2(config.settings.addonMultiplier) &&
                        "field-alert",
                    )}
                  />
                </div>
              </div>

              {sharesPremium ? (
                <div>
                  <label className="label" htmlFor="premiumPct">
                    Share of premium (%)
                  </label>
                  <input
                    id="premiumPct"
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    value={inputs.premiumPct ?? ""}
                    placeholder={selected.premiumPct === null ? "As configured" : String(selected.premiumPct)}
                    onChange={(e) =>
                      set("premiumPct", e.target.value === "" ? null : Number(e.target.value))
                    }
                    className={clsx("field mt-1", inputs.premiumPct !== null && "field-alert")}
                  />
                  <p className="mt-1 text-[12px] text-slate">
                    What co-managed offerings sell for as a share of the premium agreement. Blank holds each
                    to the share its offering carries; changing it needs leadership review.
                  </p>
                </div>
              ) : null}

              <label className="flex items-start gap-3 text-[14px]">
                <input
                  type="checkbox"
                  checked={inputs.floorOverride}
                  onChange={(e) => set("floorOverride", e.target.checked)}
                  className="mt-1 h-4 w-4 accent-orange"
                />
                <span>
                  <span className="font-semibold text-navy">Override the per-user floor</span>
                  <span className="block text-[12px] text-slate">
                    Show the calculated rate even when it falls below {money(inputs.perUserFloor)} per user.
                  </span>
                </span>
              </label>
            </div>
          </section>

          <section className="card">
            <h2 className="text-[18px]">Bundle</h2>
            <div className="mt-3 space-y-2">
              {config.bundles.map((b) => (
                <label
                  key={b.key}
                  className={clsx(
                    "flex cursor-pointer items-center justify-between rounded-brand border px-3 py-2 transition",
                    inputs.bundleKey === b.key
                      ? "border-orange bg-orange/5"
                      : "border-mist hover:border-slate",
                  )}
                >
                  <span className="flex items-center gap-3">
                    <input
                      type="radio"
                      name="bundle"
                      value={b.key}
                      checked={inputs.bundleKey === b.key}
                      onChange={() => set("bundleKey", b.key)}
                      className="h-4 w-4 accent-orange"
                    />
                    <span>
                      <span className="text-[14px] font-semibold text-navy">{b.label}</span>
                      {b.description ? (
                        <span className="block text-[12px] text-slate">{b.description}</span>
                      ) : null}
                    </span>
                  </span>
                  <span className="font-display text-[15px] font-bold text-orange">
                    {b.discountPct > 0 ? `-${b.discountPct}%` : "—"}
                  </span>
                </label>
              ))}
            </div>
          </section>

          {termAdjustments.enabled ? (
            <section className="card">
              <h2 className="text-[18px]">Contract term</h2>
              <p className="mt-1 text-[13px] text-slate">
                3-year is the standard agreement. A shorter term adds a premium to the monthly rate; a
                configured 5-year term can apply an extended-term discount.
              </p>
              <div className="mt-3 space-y-2">
                {[
                  { months: 12, pct: termAdjustments.options.find((option) => option.months === 12)?.adjustmentPct ?? 0 },
                  { months: 24, pct: termAdjustments.options.find((option) => option.months === 24)?.adjustmentPct ?? 0 },
                  { months: 36, pct: 0 },
                  { months: 60, pct: termAdjustments.options.find((option) => option.months === 60)?.adjustmentPct ?? 0 },
                ].map((option) => (
                  <label
                    key={option.months}
                    className={clsx(
                      "flex cursor-pointer items-center justify-between rounded-brand border px-3 py-2 transition",
                      selectedTermMonths === option.months
                        ? "border-orange bg-orange/5"
                        : "border-mist hover:border-slate",
                    )}
                  >
                    <span className="flex items-center gap-3">
                      <input
                        type="radio"
                        name="term"
                        value={option.months}
                        checked={selectedTermMonths === option.months}
                        onChange={() => set("termMonths", option.months)}
                        className="h-4 w-4 accent-orange"
                      />
                      <span>
                        <span className="text-[14px] font-semibold text-navy">
                          {termLengthLabel(option.months)}
                          {option.months === 36 ? " (Standard)" : ""}
                        </span>
                        <span className="block text-[12px] text-slate">{option.months} months</span>
                      </span>
                    </span>
                    <span className="font-display text-[15px] font-bold text-orange">
                      {termAdjustmentBadge(option.months, option.pct)}
                    </span>
                  </label>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <div className="space-y-6">
          {result.needsApproval ? (
            <section className="rounded-brand border border-orange bg-orange/5 p-5">
              <p className="eyebrow">Leadership review required</p>
              <h2 className="mt-2 text-[20px] text-orange-dark">
                This configuration falls outside standard pricing
              </h2>
              <ul className="mt-3 space-y-1 text-[14px]">
                {reviewTriggers.map((t, index) => (
                  <li key={`${t.code}-${index}`} className="flex gap-2">
                    <span className="text-orange">▸</span>
                    <span>{t.message}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-[13px] text-slate">
                PDF export is disabled until a leader approves. Submit it for review below.
              </p>
            </section>
          ) : (
            <section className="rounded-brand border border-mist bg-white p-4 text-[14px]">
              <span className="tag">{selected.belowFloor ? "Floor rate applied" : "Standard pricing"}</span>
              <span className="ml-3 text-slate">
                {selected.belowFloor
                  ? "Floor rate applied — within policy, no review needed"
                  : "Within policy — no review needed, PDFs can be exported now."}
              </span>
            </section>
          )}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {result.tiers.map((tierResult, index) => {
              const previous = result.tiers[index - 1];
              const step = result.deltas[index - 1];
              return (
                <TierCard
                  key={tierResult.key}
                  name={tierResult.label}
                  blurb={
                    tierResult.description ??
                    (previous ? `Everything in ${previous.label}, plus more` : "Base offering")
                  }
                  tierResult={tierResult}
                  selected={tierResult.key === selected.key}
                  onSelect={() => setTierKey(tierResult.key)}
                  footnote={
                    step && previous
                      ? ratesDiffer(tierResult.headlineRate, previous.headlineRate)
                        ? `${step.headlineRate > 0 ? "+" : "−"}${moneyRounded(
                            Math.abs(step.headlineRate),
                          )}/mo over ${previous.label}`
                        : `Same rate as ${previous.label} at this floor`
                      : undefined
                  }
                />
              );
            })}
          </div>

          <section className="card">
            <div className="flex items-center justify-between">
              <h2 className="text-[18px]">Cost build — {selected.label}</h2>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setShowCosts((v) => !v)}>
                {showCosts ? "Hide costs" : "Show costs"}
              </button>
            </div>

            {showCosts ? (
              <>
                <table className="mt-4 w-full text-[13px]">
                  <thead>
                    <tr className="border-b border-navy text-left font-display text-[11px] uppercase tracking-eyebrow text-slate">
                      <th className="pb-2">Item</th>
                      <th className="pb-2">Basis</th>
                      <th className="pb-2 text-right">Unit</th>
                      <th className="pb-2 text-right">Qty</th>
                      <th className="pb-2 text-right">Monthly</th>
                    </tr>
                  </thead>
                  <tbody>
                    {includedLines(result, selected.key).map((l) => (
                      <tr key={`${l.tierKey}-${l.key}`} className="border-b border-steel">
                        <td className="py-2">
                          {l.label}
                          {l.tierKey !== baseKey ? (
                            <span className="ml-2 font-mono text-[10px] uppercase text-orange">add-on</span>
                          ) : null}
                        </td>
                        <td className="py-2 text-slate">{UNIT_LABEL[l.unit]}</td>
                        <td className="py-2 text-right">{money(l.unitCost)}</td>
                        <td className="py-2 text-right">{l.quantity}</td>
                        <td className="py-2 text-right font-medium">{money(l.monthlyCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <dl className="mt-4 space-y-2 text-[14px]">
                  <Line label="Monthly tool cost" value={money(selected.toolCost)} />
                  {config.model === "COST_PLUS" ? (
                    <Line
                      label={`Imputed labor (${config.settings.laborMultiplier}× tool)`}
                      value={money(selected.costFloor - selected.toolCost)}
                      muted
                    />
                  ) : null}
                  <Line label="Hard cost floor" value={money(selected.costFloor)} strong />
                  <Line
                    label={standardRateLabel(selected, result)}
                    value={money(selected.standardRate)}
                  />
                  {selected.discount > 0 ? (
                    <Line
                      label={`${result.bundle.label} discount${selected.discountCappedAtCost ? " (capped at cost)" : ""}`}
                      value={`-${money(selected.discount)}`}
                    />
                  ) : null}
                  {costFloorLift(selected) > 0 ? (
                    <Line
                      label="Lifted to the hard cost floor"
                      value={money(costFloorLift(selected))}
                    />
                  ) : null}
                  {selected.preTermBelowFloor ? (
                    <Line
                      label={`Per-user floor applied (${money(selected.perUserFloor)}/user)`}
                      value={money(selected.preTermHeadlineRate - selected.discountedRate)}
                    />
                  ) : null}
                  {result.term.enabled && result.term.termAdjustmentPct !== 0 ? (
                    <Line
                      label={result.term.label}
                      value={`${rawTermAdjustmentAmount(selected) >= 0 ? "+" : "-"}${money(Math.abs(rawTermAdjustmentAmount(selected)))}`}
                    />
                  ) : null}
                  {selected.termCappedAtCost ? (
                    <Line
                      label="Term discount capped at the hard cost floor"
                      value={money(selected.preFloorTermRate - round2(selected.preTermHeadlineRate * (1 + result.term.termAdjustmentPct / 100)))}
                    />
                  ) : null}
                  {selected.belowFloor && selected.headlineRate > selected.preFloorTermRate ? (
                    <Line
                      label={`Per-user floor applied after the term adjustment (${money(selected.perUserFloor)}/user)`}
                      value={money(selected.headlineRate - selected.preFloorTermRate)}
                    />
                  ) : null}
                  {selected.premiumTarget !== null && selected.overridden ? (
                    <Line
                      muted
                      label={`${selected.premiumPct}% of the premium offering${
                        selected.belowPremiumPct ? " — quoted under it" : ""
                      }`}
                      value={money(selected.premiumTarget)}
                    />
                  ) : null}
                  <Line label="Agreement rate" value={money(selected.headlineRate)} strong />
                  <Line label="Actual gross margin" value={`${actualSgmPct}%`} strong />
                </dl>

                <div className="mt-4 flex gap-1 overflow-hidden rounded-brand text-center font-display text-[11px] font-bold uppercase tracking-eyebrow text-white">
                  <span className="bg-navy py-2" style={{ width: `${result.split.toolPct}%` }}>
                    Tool {result.split.toolPct}%
                  </span>
                  {result.split.laborPct > 0 ? (
                    <span className="bg-slate py-2" style={{ width: `${result.split.laborPct}%` }}>
                      Labor {result.split.laborPct}%
                    </span>
                  ) : null}
                  <span
                    className="bg-orange py-2 text-orange-contrast"
                    style={{ width: `${result.split.sgmPct}%` }}
                  >
                    GM {result.split.sgmPct}%
                  </span>
                </div>
              </>
            ) : null}
          </section>

          <section className="card">
            <h2 className="text-[18px]">Client and output</h2>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <label className="label" htmlFor="clientName">
                  Client name
                </label>
                <ClientNameField
                  value={clientName}
                  connected={customerDirectory}
                  canAdminister={canAdminister}
                  customer={customer}
                  onChange={(value) => {
                    setClientName(value);
                    // Typing over a picked customer means the header goes back
                    // to the plain one; the two must not disagree.
                    setCustomer(null);
                  }}
                  onPick={(picked) => {
                    setCustomer(picked);
                    setClientName(picked.name);
                  }}
                  onClear={() => setCustomer(null)}
                />
              </div>
              <div>
                <label className="label" htmlFor="notes">
                  {selected.belowMinUsers ? "Justification for leadership" : "Notes for the PDF / reviewer"}
                </label>
                <textarea
                  id="notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  required={selected.belowMinUsers}
                  aria-required={selected.belowMinUsers}
                  placeholder={
                    selected.belowMinUsers
                      ? "Why this client should be quoted under the user minimum"
                      : undefined
                  }
                  className="field mt-1"
                />
                {selected.belowMinUsers ? (
                  <p className="mt-1 text-[12px] text-slate">
                    Required. Leaders read this note on the review request.
                  </p>
                ) : null}
              </div>
            </div>

            {exportError ? (
              <p role="alert" className="mt-4 rounded-brand bg-orange/10 px-3 py-2 text-[13px] text-orange-dark">
                {exportError}
              </p>
            ) : null}
            {state.error ? (
              <p role="alert" className="mt-4 rounded-brand bg-orange/10 px-3 py-2 text-[13px] text-orange-dark">
                {state.error}
              </p>
            ) : null}

            <div className="mt-5 flex flex-wrap gap-3">
              {result.needsApproval ? (
                <form action={submitAction} className="contents">
                  <input type="hidden" name="clientName" value={clientName} />
                  <input type="hidden" name="notes" value={notes} />
                  <input type="hidden" name="requestedTierKey" value={selected.key} />
                  <input type="hidden" name="users" value={inputs.users} />
                  <input type="hidden" name="devices" value={inputs.devices} />
                  <input type="hidden" name="locations" value={inputs.locations} />
                  <input type="hidden" name="sgmPct" value={inputs.sgmPct} />
                  <input type="hidden" name="perUserFloor" value={inputs.perUserFloor} />
                  <input type="hidden" name="premiumPct" value={inputs.premiumPct ?? ""} />
                  <input type="hidden" name="floorOverride" value={String(inputs.floorOverride)} />
                  <input type="hidden" name="addonMultiplier" value={inputs.addonMultiplier} />
                  <input type="hidden" name="markupMultiple" value={inputs.markupMultiple} />
                  <input type="hidden" name="bundleKey" value={inputs.bundleKey} />
                  <input type="hidden" name="termMonths" value={selectedTermMonths} />
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={submitting || justificationMissing}
                    title={justificationMissing ? "Add a justification before submitting" : undefined}
                  >
                    {submitting ? "Submitting…" : "Submit for leadership review"}
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => runExport("QUOTE")}
                  disabled={busy !== null}
                >
                  {busy === "QUOTE" ? "Generating…" : "Export agreement PDF"}
                </button>
              )}
              <button
                type="button"
                className="btn-navy"
                onClick={() => runExport("COGS")}
                disabled={busy !== null || result.needsApproval}
              >
                {busy === "COGS" ? "Generating…" : "Export internal COGS PDF"}
              </button>
            </div>
            <p className="mt-3 text-[12px] text-slate">
              Nothing on this screen is stored unless you submit it for review. Every exported PDF is stamped
              with an export ID, timestamp, app build and pricing version, and recorded in the audit log.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}

function Counter({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const clamp = (n: number) => Math.min(Math.max(Number.isFinite(n) ? n : min, min), max);
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <label className="label" htmlFor={`count-${label}`}>
          {label}
        </label>
        <input
          id={`count-${label}`}
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(clamp(Number(e.target.value)))}
          className="field w-24 py-1 text-right"
        />
      </div>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(clamp(Number(e.target.value)))}
        className="mt-2 w-full"
        aria-label={`${label} slider`}
      />
    </div>
  );
}

/**
 * The client-name box. With MSP Cadence connected it is a typeahead: typing
 * searches the customer directory and picking a match fills in the name plus
 * the logo, website and contacts for a customer-facing quote. Without a
 * connection it is a plain text field with a hint on how to enable the lookup.
 */
function ClientNameField({
  value,
  connected,
  canAdminister,
  customer,
  onChange,
  onPick,
  onClear,
}: {
  value: string;
  connected: boolean;
  canAdminister: boolean;
  customer: Customer | null;
  onChange: (value: string) => void;
  onPick: (customer: Customer) => void;
  onClear: () => void;
}) {
  const [results, setResults] = useState<Customer[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const requestId = useRef(0);

  const query = value.trim();
  const searchable = connected && !customer && query.length >= 2;

  useEffect(() => {
    if (!searchable) {
      setResults([]);
      setError(null);
      setSearching(false);
      return;
    }
    const id = ++requestId.current;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/integrations/mspcadence/customers?q=${encodeURIComponent(query)}`);
        const body = await response.json();
        if (id !== requestId.current) return;
        if (!response.ok) {
          setError(typeof body?.error === "string" ? body.error : "Customer search failed.");
          setResults([]);
        } else {
          setError(null);
          setResults(Array.isArray(body?.customers) ? body.customers : []);
          setHighlight(0);
        }
      } catch {
        if (id !== requestId.current) return;
        setError("Customer search failed.");
        setResults([]);
      } finally {
        if (id === requestId.current) setSearching(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [searchable, query]);

  const showList = open && searchable;

  function pick(found: Customer) {
    onPick(found);
    setOpen(false);
    setResults([]);
  }

  return (
    <div className="relative">
      <input
        id="clientName"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (!showList || !results.length) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setHighlight((h) => Math.min(h + 1, results.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlight((h) => Math.max(h - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(results[highlight]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        placeholder={connected ? "Start typing to search MSP Cadence customers" : "Acme Manufacturing"}
        autoComplete="off"
        role={connected ? "combobox" : undefined}
        aria-expanded={connected ? showList : undefined}
        aria-controls={connected ? "clientNameResults" : undefined}
        className="field mt-1"
      />

      {showList ? (
        <ul
          id="clientNameResults"
          role="listbox"
          className="absolute left-0 right-0 z-10 mt-1 max-h-64 overflow-auto rounded-brand border border-mist bg-white p-1 shadow-lg"
        >
          {results.map((found, i) => (
            <li key={found.id} role="option" aria-selected={i === highlight}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(found)}
                onMouseEnter={() => setHighlight(i)}
                className={clsx(
                  "flex w-full items-center gap-2 rounded-brand px-2 py-1.5 text-left text-[13px]",
                  i === highlight ? "bg-paper" : "hover:bg-paper",
                )}
              >
                {found.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={found.logoUrl} alt="" className="h-5 w-5 rounded object-contain" />
                ) : (
                  <span className="h-5 w-5 rounded bg-mist" />
                )}
                <span className="truncate">{found.name}</span>
                {found.website ? <span className="truncate text-slate"> · {found.website}</span> : null}
              </button>
            </li>
          ))}
          {searching ? <li className="px-2 py-1.5 text-[12px] text-slate">Searching MSP Cadence…</li> : null}
          {!searching && error ? <li className="px-2 py-1.5 text-[12px] text-orange">{error}</li> : null}
          {!searching && !error && !results.length ? (
            <li className="px-2 py-1.5 text-[12px] text-slate">
              No MSP Cadence customer matches “{query}” — the name will be used as typed.
            </li>
          ) : null}
        </ul>
      ) : null}

      {customer ? (
        <div className="mt-3 rounded-brand border border-mist p-3">
          <p className="eyebrow">Customer-facing quote</p>
          <div className="mt-1 flex items-center gap-2">
            {customer.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={customer.logoUrl} alt="" className="h-6 w-6 rounded object-contain" />
            ) : null}
            <p className="text-[13px] text-navy">{customer.name}</p>
          </div>
          {customer.website ? <p className="text-[12px] text-slate">{customer.website}</p> : null}
          <button type="button" onClick={onClear} className="mt-2 text-[12px] text-slate underline">
            Remove customer details
          </button>
        </div>
      ) : connected ? (
        <p className="mt-1 text-[12px] text-slate">
          Pick a customer to add their logo, website and contacts to the PDF, or type any name.
        </p>
      ) : (
        <p className="mt-1 text-[12px] text-slate">
          Connect MSP Cadence to pick customers here.{" "}
          {canAdminister ? (
            <Link href="/admin/integrations" className="underline">
              Settings → Integrations
            </Link>
          ) : (
            "An administrator can set this up under Settings → Integrations."
          )}
        </p>
      )}
    </div>
  );
}

function TierCard({
  name,
  blurb,
  tierResult,
  selected,
  onSelect,
  footnote,
}: {
  name: string;
  blurb: string;
  tierResult: TierResult;
  selected: boolean;
  onSelect: () => void;
  footnote?: string;
}) {
  const available = tierResult.available;
  const needsApproval = tierResult.belowMinUsers;
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={!available}
      aria-disabled={!available}
      className={clsx(
        "rounded-brand border p-5 text-left transition",
        !available
          ? "cursor-not-allowed border-mist bg-paper text-slate opacity-60"
          : selected
            ? "border-orange bg-navy text-white"
            : "border-mist bg-white hover:border-slate",
      )}
    >
      <p className={clsx("eyebrow", ((selected && available) || needsApproval) && "text-orange")}>
        {!available ? "Unavailable" : needsApproval ? "Needs approval" : selected ? "Selected offering" : "Offering"}
      </p>
      <h3 className={clsx("mt-2 text-[20px]", selected && available && "text-white")}>{name}</h3>
      <p className={clsx("text-[13px]", selected && available ? "text-mist" : "text-slate")}>{blurb}</p>
      <p
        className={clsx(
          "mt-4 font-display text-[34px] font-bold leading-none",
          selected && available ? "text-white" : "text-navy",
        )}
      >
        {moneyRounded(tierResult.headlineRate)}
      </p>
      <p className={clsx("mt-1 text-[13px]", selected && available ? "text-orange" : "text-slate")}>
        {money(tierResult.headlinePerUser)} per user / month
      </p>
      {!available && tierResult.minUsers !== null ? (
        <p className="mt-2 font-display text-[11px] font-bold uppercase tracking-eyebrow text-orange-dark">
          Needs {tierResult.minUsers} users or more
        </p>
      ) : null}
      {needsApproval && tierResult.minUsers !== null ? (
        <p className="mt-2 font-display text-[11px] font-bold uppercase tracking-eyebrow text-orange">
          Under {tierResult.minUsers} users - leadership approval required
        </p>
      ) : null}
      {available && tierResult.belowPremiumPct && tierResult.premiumTarget !== null ? (
        <p className="mt-2 font-display text-[11px] font-bold uppercase tracking-eyebrow text-orange">
          Under {tierResult.premiumPct}% of premium ({moneyRounded(tierResult.premiumTarget)})
        </p>
      ) : null}
      {tierResult.belowFloor ? (
        <p className="mt-2 font-display text-[11px] font-bold uppercase tracking-eyebrow text-orange">
          Floor rate applied
        </p>
      ) : null}
      {footnote ? (
        <p className={clsx("mt-2 text-[12px]", selected && available ? "text-mist" : "text-slate")}>{footnote}</p>
      ) : null}
    </button>
  );
}

function Line({
  label,
  value,
  muted,
  strong,
}: {
  label: string;
  value: string;
  muted?: boolean;
  strong?: boolean;
}) {
  return (
    <div
      className={clsx(
        "flex justify-between",
        muted && "text-slate",
        strong && "border-t border-mist pt-2 font-display font-bold text-navy",
      )}
    >
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
