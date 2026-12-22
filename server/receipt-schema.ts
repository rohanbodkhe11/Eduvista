import type { Pool } from 'pg';

let receiptSchemaPromise: Promise<void> | null = null;

export function ensureReceiptSystemSchema(pool: Pool): Promise<void> {
  if (!receiptSchemaPromise) {
    receiptSchemaPromise = runReceiptSchema(pool).catch((err) => {
      receiptSchemaPromise = null;
      throw err;
    });
  }
  return receiptSchemaPromise;
}

async function runReceiptSchema(pool: Pool): Promise<void> {
  await pool
    .query(`
      DO $$
      BEGIN
        ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'razorpay';
      EXCEPTION WHEN undefined_object THEN NULL;
      END $$;
    `)
    .catch(() => {});

  const alters = [
    `ALTER TABLE public.institutes ADD COLUMN IF NOT EXISTS gstin text`,
    `ALTER TABLE public.institutes ADD COLUMN IF NOT EXISTS logo_url text`,
    `ALTER TABLE public.fee_transactions ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'paid'`,
    `ALTER TABLE public.fee_transactions ADD COLUMN IF NOT EXISTS installment_label text`,
    `ALTER TABLE public.fee_transactions ADD COLUMN IF NOT EXISTS razorpay_order_id text`,
    `ALTER TABLE public.fee_transactions ADD COLUMN IF NOT EXISTS razorpay_payment_id text`,
    `ALTER TABLE public.fee_transactions ADD COLUMN IF NOT EXISTS collected_by_name text`,
    `ALTER TABLE public.fee_transactions ADD COLUMN IF NOT EXISTS collected_by_account_id uuid`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS academic_year text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS academic_year_code text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS sequence_number bigint`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS receipt_prefix text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS student_name text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS admission_number text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS class_name text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS course_name text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS batch_name text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS institute_name text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS institute_address text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS institute_phone text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS institute_email text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS institute_gstin text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS institute_logo_url text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS installment_label text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS total_course_fee numeric(12,2)`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS previous_amount_paid numeric(12,2)`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS amount_received numeric(12,2)`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS remaining_balance numeric(12,2)`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS payment_method text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS payment_reference text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS razorpay_payment_id text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS razorpay_order_id text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'PAID'`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS collected_by_name text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS payment_timestamp timestamptz NOT NULL DEFAULT now()`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS storage_bucket text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS storage_path text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS pdf_size_bytes integer`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS pdf_sha256 text`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS refund_amount numeric(12,2) NOT NULL DEFAULT 0`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS refunded_at timestamptz`,
    `ALTER TABLE public.receipts ADD COLUMN IF NOT EXISTS refund_reason text`,
  ];

  for (const sql of alters) {
    await pool.query(sql).catch((err) => {
      console.warn('[EduVista Receipt Schema] Skipping alter:', err?.message || err);
    });
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.receipt_sequences (
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE CASCADE,
      academic_year_code text NOT NULL,
      last_number bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (institute_id, academic_year_code)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.razorpay_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      razorpay_order_id text NOT NULL UNIQUE,
      razorpay_payment_id text UNIQUE,
      fee_account_id uuid NOT NULL REFERENCES public.student_fee_accounts(id) ON DELETE RESTRICT,
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE RESTRICT,
      student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
      amount numeric(12,2) NOT NULL CHECK (amount > 0),
      currency text NOT NULL DEFAULT 'INR',
      installment_label text,
      notes text,
      status text NOT NULL DEFAULT 'created'
        CHECK (status IN ('created', 'captured', 'failed', 'cancelled')),
      transaction_id uuid REFERENCES public.fee_transactions(id) ON DELETE SET NULL,
      receipt_id uuid REFERENCES public.receipts(id) ON DELETE SET NULL,
      webhook_event_id text,
      failure_reason text,
      created_by_account_id uuid,
      verified_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.razorpay_webhook_events (
      event_id text PRIMARY KEY,
      event_type text NOT NULL,
      payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      processed_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.receipt_pdf_blobs (
      receipt_id uuid PRIMARY KEY REFERENCES public.receipts(id) ON DELETE CASCADE,
      content_bytea bytea NOT NULL,
      mime_type text NOT NULL DEFAULT 'application/pdf',
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.fee_refunds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      refund_number text NOT NULL UNIQUE,
      original_receipt_id uuid NOT NULL REFERENCES public.receipts(id) ON DELETE RESTRICT,
      transaction_id uuid NOT NULL REFERENCES public.fee_transactions(id) ON DELETE RESTRICT,
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE RESTRICT,
      student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
      amount numeric(12,2) NOT NULL CHECK (amount > 0),
      reason text NOT NULL,
      reference_number text,
      storage_bucket text,
      storage_path text,
      processed_by_account_id uuid,
      processed_by_name text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.fee_refund_pdf_blobs (
      refund_id uuid PRIMARY KEY REFERENCES public.fee_refunds(id) ON DELETE CASCADE,
      content_bytea bytea NOT NULL,
      mime_type text NOT NULL DEFAULT 'application/pdf',
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const idxs = [
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_tx_razorpay_payment_unique ON public.fee_transactions(razorpay_payment_id) WHERE razorpay_payment_id IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_receipts_inst_issued ON public.receipts(institute_id, issued_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_receipts_student_issued ON public.receipts(student_id, issued_at DESC)`,
  ];
  for (const sql of idxs) {
    await pool.query(sql).catch(() => {});
  }
}
