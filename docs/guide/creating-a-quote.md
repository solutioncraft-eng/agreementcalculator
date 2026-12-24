---
title: Creating a quote
summary: The Calculator screen, field by field, and what happens when you export or submit.
order: 30
---

## Before you start

The calculator prices against the workspace's **current published pricing version**. If there is none yet you will see *No published pricing version* and an administrator needs to publish one first — see [Changing the pricing schedule](/help/guide/pricing-versions).

Nothing you type on the Calculator screen is stored unless you submit it for review. You can experiment freely.

## Step 1 — describe the environment

Under **Environment**, enter the prospect's size:

- **Users** — people who will be covered by the agreement. Most tool costs and the agreement rate are expressed per user.
- **Devices** — endpoints under management. Per-device COGS items scale with this number.
- **Locations** — sites. Per-location items scale with this number.

Each COGS item in the catalogue is priced per user, per device, per location or flat per agreement, so all three numbers matter even though the headline rate is per user.

## Step 2 — set the pricing lever

The middle section depends on which pricing model your workspace uses. Both are described here; the one this workspace uses is highlighted.

:::model COST_PLUS
The section is titled **Service gross margin**. The rate is solved from cost: `agreementRate = (tool + labor) / (1 − SGM)`, where labor is a fixed multiple of tool cost set by your administrator. The slider starts at the workspace default. Setting it below that default flags the quote for review. Raising it does not. It cannot exceed the workspace maximum.
:::

:::model MARKUP_MULTIPLE
The section is titled **Markup on tool cost**. The rate is `agreementRate = tool × markup`. The field starts at the workspace default markup. Setting it *below* the default flags the quote for review; setting it below the workspace minimum is flagged more strongly. Raising it above the default does not require review.
:::

## Step 3 — check the pricing floors

Under **Pricing floors**:

- **Per-user floor** — the lowest per-user rate the workspace will sell at. It starts at the workspace minimum. If a tier's calculated rate falls below the floor, the floor is charged instead. That is within policy and does not require review. Changing the floor itself is flagged, as is ticking **Show the calculated rate** to sell below the floor. An offering with a [floor of its own](/help/guide/pricing-models#per-offering-floor) (typically a co-managed one) ignores this field and is held to its own floor, or to none.
- **Add-on multiplier** (cost-plus) or **Add-on markup** (markup) — how tools that an offering *adds* on top of its parent are priced. Only editable on cost-plus workspaces. Setting it below the workspace default is flagged; raising it raises the price of those tools and is not.
- **Show the calculated rate even when it falls below the floor** — a checkbox that turns the floor off so the true below-floor rate is used. This is always flagged.

Any field that differs from policy is outlined in amber so you can see at a glance why a quote will need review.

## Step 4 — choose a bundle

Under **Bundle**, pick one of the bundle discounts defined by your administrator — for example *None* or *VoIP + managed services −5%*. The discount is applied to the rate but never below cost; if the discount would take the rate under cost it is capped there and the quote is flagged.

## Step 4a — choose a contract term

When the published pricing version has **contract term adjustments** turned on, a **Contract term** list appears under the bundle. The Calculator always shows **1-year**, **2-year**, **3-year (Standard)** and **5-year**, each with its published badge (`+10%`, `Standard`, `-5%` or `0%`). The quote starts on the 3-year baseline. A shorter term adds the configured premium to the monthly rate; a 5-year discount, if configured, comes off it and still cannot sell below the cost floor or the per-user floor. Choosing a published term does not by itself send the quote for review. When the feature is off, every quote stays on the 3-year rate and the selector is hidden.

## Step 5 — read the result

The right-hand panel shows every offering in the published version with its per-user rate, the monthly total for this environment and the underlying cost. Use the offering tabs to compare, and note the actual gross margin each achieves.

If the panel says **Floor rate applied — within policy, no review needed**, the floor was charged and the quote can be exported. If it says **This configuration falls outside standard pricing**, it lists exactly which choices tripped a review. You can adjust the inputs to clear them, or submit for review.

A co-managed offering under its configured user minimum stays selectable. Its card reads **Needs approval**, with a note that leadership approval is required, and the rate is the normal per-user rate for the user count you entered. Selecting it is one of the reasons in that panel. At or above the minimum the card behaves as any other offering.

## Step 6 — client and output

Under **Client and output**:

- **Client name** — printed on the PDF and used as the quote's name in Quotes and Reviews. Required. If the workspace is connected to MSP Cadence this field also searches your client roster — see [MSP Cadence integration](/help/guide/mspcadence-integration).
- **Notes for the PDF / reviewer** — optional, except when the selected offering is a co-managed agreement under its user minimum. Then the field is a required justification, and the reviewer reads it on the request. On an exported agreement these notes appear on the document.

Then either:

- **Export agreement PDF** — available when nothing is flagged. Downloads the client-facing document immediately.
- **Export internal COGS PDF** — the confidential cost breakdown. Also blocked while anything is flagged.
- **Submit for leadership review** — replaces the export button when the quote is flagged. Creates a quote request, emails the leaders, and takes you to the quote's page.

:::tip
The internal COGS PDF shows your tool costs and margin. Never send it to a client — use the agreement PDF for that.
:::

## After you submit

Your submitted quote appears under **Quotes** with a reference like `QR-2026-09-3F2A`, its status and the review thread. See [How approvals work](/help/guide/approvals) for what happens next.
