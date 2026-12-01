-- ============================================================================
-- IRTTAA NuzhAI — 004 Zoho Payments (UPI) at the desk
-- Run in Supabase SQL Editor after 001-003. Safe to re-run.
--
-- When a walk-in pays through the Zoho Payments UPI QR, the check-in stores the
-- Zoho payment link and payment IDs instead of the last 4 digits of the UTR.
-- Until this runs, only the manual UTR / cash check-ins work.
-- ============================================================================

ALTER TABLE "public"."event_registrations"
  ADD COLUMN IF NOT EXISTS "payment_gateway" varchar(20),
  ADD COLUMN IF NOT EXISTS "zoho_payment_link_id" varchar(64),
  ADD COLUMN IF NOT EXISTS "zoho_payment_id" varchar(64);

ALTER TABLE "public"."event_registrations"
  DROP CONSTRAINT IF EXISTS "chk_reg_payment_gateway",
  ADD CONSTRAINT "chk_reg_payment_gateway"
    CHECK ("payment_gateway" IS NULL OR "payment_gateway" IN ('ZOHO'));

-- One paid Zoho link can check in only one person
CREATE UNIQUE INDEX IF NOT EXISTS "uq_reg_zoho_payment_link"
  ON "public"."event_registrations" ("zoho_payment_link_id")
  WHERE "zoho_payment_link_id" IS NOT NULL;

COMMENT ON COLUMN "public"."event_registrations"."payment_gateway" IS
  'ZOHO when the UPI payment was collected through Zoho Payments; NULL for typed UTR or cash';
COMMENT ON COLUMN "public"."event_registrations"."zoho_payment_link_id" IS 'Zoho Payments payment link that was paid';
COMMENT ON COLUMN "public"."event_registrations"."zoho_payment_id" IS 'Zoho Payments payment ID of the successful UPI payment';

NOTIFY pgrst, 'reload schema';
