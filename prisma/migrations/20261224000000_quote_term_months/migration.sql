-- Persist the contract term a quote was priced at.
--
-- Null means the 3-year (36-month) baseline, so every quote saved before
-- contract-term adjustments existed keeps reproducing the same monthly rate.
-- The adjustment percentages themselves live on PricingVersion.settings JSON
-- and ship disabled, so existing published versions need no data rewrite.

-- AlterTable
ALTER TABLE "QuoteRequest" ADD COLUMN "termMonths" INTEGER;
