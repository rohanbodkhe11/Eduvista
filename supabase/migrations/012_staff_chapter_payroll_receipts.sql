-- 012_staff_chapter_payroll_receipts.sql
-- Extends staff_payment_records to support multiple chapter-wise faculty payouts per period,
-- Cash / Online payment methods, descriptions, and unique A4 PDF payment receipts.
-- Idempotent: safe to run multiple times on existing Supabase PostgreSQL databases.

ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS subject_name text;
ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS chapter_name text;
ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS payment_mode text;
ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS receipt_number text;
ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS paid_by_account_id uuid;
ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS paid_by_name text;
ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS storage_bucket text;
ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS storage_path text;

-- Allow multiple chapter-wise payouts for the same teacher/institute/month
DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.staff_payment_records'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) LIKE '%teacher_id%'
      AND pg_get_constraintdef(oid) LIKE '%period_label%'
  LOOP
    EXECUTE format('ALTER TABLE public.staff_payment_records DROP CONSTRAINT %I', c_name);
  END LOOP;
EXCEPTION WHEN others THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_payroll_receipt_unique
  ON public.staff_payment_records(receipt_number)
  WHERE receipt_number IS NOT NULL;

-- Private fallback PDF blob storage when SUPABASE_SERVICE_ROLE_KEY Storage isn't configured
CREATE TABLE IF NOT EXISTS public.staff_payment_receipt_blobs (
  payment_id uuid PRIMARY KEY REFERENCES public.staff_payment_records(id) ON DELETE CASCADE,
  content_bytea bytea NOT NULL,
  mime_type text NOT NULL DEFAULT 'application/pdf',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.staff_payment_receipt_blobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_pay_blobs_deny_anon ON public.staff_payment_receipt_blobs;
CREATE POLICY staff_pay_blobs_deny_anon ON public.staff_payment_receipt_blobs
  FOR ALL TO anon USING (false) WITH CHECK (false);
