import type { Pool } from 'pg';

let upgradeSchemaPromise: Promise<void> | null = null;

/**
 * Idempotently applies all additive tables, columns, indexes, and RLS flags
 * required for the integrated Admissions, Provisioning, Resend Email,
 * Fee Structures, Installments, Cash Requests, Reminders & Revocation upgrade.
 */
export function ensureUpgradeSchema(pool: Pool): Promise<void> {
  if (!upgradeSchemaPromise) {
    upgradeSchemaPromise = applyUpgradeSchema(pool).catch((err) => {
      upgradeSchemaPromise = null;
      throw err;
    });
  }
  return upgradeSchemaPromise;
}

async function runStep(pool: Pool, label: string, sql: string): Promise<void> {
  try {
    await pool.query(sql);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[upgrade-schema] step "${label}" failed: ${msg}`);
    throw new Error(`Schema upgrade step "${label}" failed: ${msg}`);
  }
}

async function applyUpgradeSchema(pool: Pool): Promise<void> {
  await runStep(
    pool,
    'alter_students',
    `ALTER TABLE public.students
      ADD COLUMN IF NOT EXISTS student_code text,
      ADD COLUMN IF NOT EXISTS class_standard text,
      ADD COLUMN IF NOT EXISTS roll_number text,
      ADD COLUMN IF NOT EXISTS exam_preferences text[] NOT NULL DEFAULT '{}'::text[],
      ADD COLUMN IF NOT EXISTS custom_exam_preferences text[] NOT NULL DEFAULT '{}'::text[],
      ADD COLUMN IF NOT EXISTS subject_preferences text[] NOT NULL DEFAULT '{}'::text[],
      ADD COLUMN IF NOT EXISTS assigned_teacher_id uuid,
      ADD COLUMN IF NOT EXISTS previous_academic_details text,
      ADD COLUMN IF NOT EXISTS admission_remarks text,
      ADD COLUMN IF NOT EXISTS profile_photo_bucket text,
      ADD COLUMN IF NOT EXISTS profile_photo_path text,
      ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'pending_activation',
      ADD COLUMN IF NOT EXISTS auth_user_id uuid,
      ADD COLUMN IF NOT EXISTS idempotency_key text,
      ADD COLUMN IF NOT EXISTS is_hidden boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
    CREATE UNIQUE INDEX IF NOT EXISTS students_student_code_uidx
      ON public.students (student_code) WHERE student_code IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS students_idempotency_key_uidx
      ON public.students (idempotency_key) WHERE idempotency_key IS NOT NULL;`
  );

  await runStep(
    pool,
    'alter_admissions',
    `ALTER TABLE public.admissions
      ADD COLUMN IF NOT EXISTS admission_number text,
      ADD COLUMN IF NOT EXISTS class_standard text,
      ADD COLUMN IF NOT EXISTS exam_preferences text[] NOT NULL DEFAULT '{}'::text[],
      ADD COLUMN IF NOT EXISTS custom_exam_preferences text[] NOT NULL DEFAULT '{}'::text[],
      ADD COLUMN IF NOT EXISTS subject_preferences text[] NOT NULL DEFAULT '{}'::text[],
      ADD COLUMN IF NOT EXISTS assigned_teacher_id uuid,
      ADD COLUMN IF NOT EXISTS remarks text,
      ADD COLUMN IF NOT EXISTS idempotency_key text;
    CREATE UNIQUE INDEX IF NOT EXISTS admissions_idempotency_key_uidx
      ON public.admissions (idempotency_key) WHERE idempotency_key IS NOT NULL;`
  );

  await runStep(
    pool,
    'alter_teachers',
    `ALTER TABLE public.teachers
      ADD COLUMN IF NOT EXISTS date_of_birth date,
      ADD COLUMN IF NOT EXISTS address text,
      ADD COLUMN IF NOT EXISTS designation text,
      ADD COLUMN IF NOT EXISTS department text,
      ADD COLUMN IF NOT EXISTS joining_date date,
      ADD COLUMN IF NOT EXISTS employment_type text,
      ADD COLUMN IF NOT EXISTS assigned_classes text[] NOT NULL DEFAULT '{}'::text[],
      ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'pending_activation',
      ADD COLUMN IF NOT EXISTS auth_user_id uuid,
      ADD COLUMN IF NOT EXISTS idempotency_key text,
      ADD COLUMN IF NOT EXISTS is_hidden boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS hidden_at timestamptz;
    CREATE UNIQUE INDEX IF NOT EXISTS teachers_idempotency_key_uidx
      ON public.teachers (idempotency_key) WHERE idempotency_key IS NOT NULL;`
  );

  await runStep(
    pool,
    'alter_app_accounts',
    `ALTER TABLE public.app_accounts
      ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'active',
      ADD COLUMN IF NOT EXISTS student_code text,
      ADD COLUMN IF NOT EXISTS employee_code text,
      ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
      ADD COLUMN IF NOT EXISTS revoked_by_account_id uuid,
      ADD COLUMN IF NOT EXISTS revoked_by_name text,
      ADD COLUMN IF NOT EXISTS revocation_reason text,
      ADD COLUMN IF NOT EXISTS restored_at timestamptz,
      ADD COLUMN IF NOT EXISTS auth_provider text NOT NULL DEFAULT 'local',
      ADD COLUMN IF NOT EXISTS supabase_auth_id uuid;`
  );

  await runStep(
    pool,
    'alter_student_fee_accounts',
    `ALTER TABLE public.student_fee_accounts
      ADD COLUMN IF NOT EXISTS fee_structure_id uuid,
      ADD COLUMN IF NOT EXISTS admission_fee numeric(12,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS tuition_fee numeric(12,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS study_material_fee numeric(12,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS exam_fee numeric(12,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS other_charges numeric(12,2) NOT NULL DEFAULT 0;`
  );

  await runStep(
    pool,
    'create_sequences',
    `CREATE TABLE IF NOT EXISTS public.admission_sequences (
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE CASCADE,
      year_code text NOT NULL,
      last_number bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (institute_id, year_code)
    );
    CREATE TABLE IF NOT EXISTS public.employee_sequences (
      year_code text PRIMARY KEY,
      last_number bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.cash_request_sequences (
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE CASCADE,
      year_code text NOT NULL,
      last_number bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (institute_id, year_code)
    );`
  );

  await runStep(
    pool,
    'create_activation_tokens',
    `CREATE TABLE IF NOT EXISTS public.account_activation_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id uuid NOT NULL REFERENCES public.app_accounts(id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      purpose text NOT NULL CHECK (purpose IN ('activation', 'password_setup', 'password_reset')),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_by_account_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS activation_tokens_account_idx
      ON public.account_activation_tokens (account_id, expires_at DESC);`
  );

  await runStep(
    pool,
    'create_email_logs',
    `CREATE TABLE IF NOT EXISTS public.email_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL,
      recipient_email text NOT NULL,
      recipient_name text,
      template_type text NOT NULL,
      subject text NOT NULL,
      provider text NOT NULL DEFAULT 'resend',
      sender_address text,
      test_mode boolean NOT NULL DEFAULT true,
      status text NOT NULL CHECK (status IN ('sent', 'failed', 'blocked_test_mode', 'skipped')),
      provider_message_id text,
      error_message text,
      related_entity_type text,
      related_entity_id text,
      attempt_count int NOT NULL DEFAULT 1,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      sent_at timestamptz
    );
    ALTER TABLE public.email_logs
      ADD COLUMN IF NOT EXISTS institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS recipient_name text,
      ADD COLUMN IF NOT EXISTS template_type text,
      ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'resend',
      ADD COLUMN IF NOT EXISTS sender_address text,
      ADD COLUMN IF NOT EXISTS test_mode boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS provider_message_id text,
      ADD COLUMN IF NOT EXISTS error_message text,
      ADD COLUMN IF NOT EXISTS related_entity_type text,
      ADD COLUMN IF NOT EXISTS related_entity_id text,
      ADD COLUMN IF NOT EXISTS attempt_count int NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS sent_at timestamptz;
    CREATE INDEX IF NOT EXISTS email_logs_status_idx ON public.email_logs (status, created_at DESC);
    CREATE INDEX IF NOT EXISTS email_logs_inst_idx ON public.email_logs (institute_id, created_at DESC);`
  );

  await runStep(
    pool,
    'create_fee_structures',
    `CREATE TABLE IF NOT EXISTS public.fee_structures (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE CASCADE,
      academic_year_id uuid REFERENCES public.academic_years(id) ON DELETE SET NULL,
      class_standard text,
      course_id uuid REFERENCES public.courses(id) ON DELETE SET NULL,
      batch_id uuid REFERENCES public.batches(id) ON DELETE SET NULL,
      name text NOT NULL,
      admission_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (admission_fee >= 0),
      tuition_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (tuition_fee >= 0),
      study_material_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (study_material_fee >= 0),
      exam_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (exam_fee >= 0),
      other_charges numeric(12,2) NOT NULL DEFAULT 0 CHECK (other_charges >= 0),
      total_fee numeric(12,2) GENERATED ALWAYS AS (admission_fee + tuition_fee + study_material_fee + exam_fee + other_charges) STORED,
      installment_template jsonb NOT NULL DEFAULT '[]'::jsonb,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.fee_structures
      ADD COLUMN IF NOT EXISTS institute_id uuid REFERENCES public.institutes(id) ON DELETE CASCADE,
      ADD COLUMN IF NOT EXISTS class_standard text,
      ADD COLUMN IF NOT EXISTS installment_template jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;`
  );

  await runStep(
    pool,
    'create_fee_installments',
    `CREATE TABLE IF NOT EXISTS public.fee_installments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      fee_account_id uuid NOT NULL REFERENCES public.student_fee_accounts(id) ON DELETE CASCADE,
      student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE CASCADE,
      installment_number int NOT NULL CHECK (installment_number >= 1),
      label text NOT NULL,
      amount numeric(12,2) NOT NULL CHECK (amount > 0),
      paid_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
      due_date date NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partial', 'paid', 'overdue')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (fee_account_id, installment_number)
    );
    ALTER TABLE public.fee_installments
      ADD COLUMN IF NOT EXISTS institute_id uuid REFERENCES public.institutes(id) ON DELETE CASCADE,
      ADD COLUMN IF NOT EXISTS due_date date,
      ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';
    CREATE INDEX IF NOT EXISTS fee_installments_due_idx ON public.fee_installments (institute_id, due_date, status);`
  );

  await runStep(
    pool,
    'create_cash_payment_requests',
    `CREATE TABLE IF NOT EXISTS public.cash_payment_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      request_number text NOT NULL UNIQUE,
      fee_account_id uuid NOT NULL REFERENCES public.student_fee_accounts(id) ON DELETE CASCADE,
      student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE CASCADE,
      installment_id uuid REFERENCES public.fee_installments(id) ON DELETE SET NULL,
      requested_amount numeric(12,2) NOT NULL CHECK (requested_amount > 0),
      confirmed_amount numeric(12,2),
      collection_date date,
      collector_name text,
      remarks text,
      admin_remarks text,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled')),
      transaction_id uuid,
      receipt_id uuid,
      confirmed_by_account_id uuid,
      confirmed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.cash_payment_requests
      ADD COLUMN IF NOT EXISTS institute_id uuid REFERENCES public.institutes(id) ON DELETE CASCADE,
      ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';
    CREATE INDEX IF NOT EXISTS cash_req_inst_status_idx ON public.cash_payment_requests (institute_id, status, created_at DESC);`
  );

  await runStep(
    pool,
    'create_fee_reminders',
    `CREATE TABLE IF NOT EXISTS public.fee_reminder_schedules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      institute_id uuid NOT NULL UNIQUE REFERENCES public.institutes(id) ON DELETE CASCADE,
      days_before_due int NOT NULL DEFAULT 3 CHECK (days_before_due >= 0 AND days_before_due <= 60),
      send_on_due boolean NOT NULL DEFAULT true,
      overdue_interval_days int NOT NULL DEFAULT 7 CHECK (overdue_interval_days >= 1 AND overdue_interval_days <= 60),
      is_enabled boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.fee_reminder_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      installment_id uuid REFERENCES public.fee_installments(id) ON DELETE SET NULL,
      fee_account_id uuid REFERENCES public.student_fee_accounts(id) ON DELETE CASCADE,
      student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE CASCADE,
      reminder_type text NOT NULL CHECK (reminder_type IN ('upcoming', 'due_today', 'overdue', 'manual')),
      dedupe_key text NOT NULL UNIQUE,
      email_log_id uuid REFERENCES public.email_logs(id) ON DELETE SET NULL,
      status text NOT NULL,
      sent_at timestamptz NOT NULL DEFAULT now()
    );`
  );

  await runStep(
    pool,
    'create_receipt_download_tokens',
    `CREATE TABLE IF NOT EXISTS public.receipt_download_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      receipt_id uuid NOT NULL REFERENCES public.receipts(id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS receipt_dl_tokens_receipt_idx ON public.receipt_download_tokens (receipt_id, expires_at DESC);`
  );

  await runStep(
    pool,
    'enable_rls',
    `ALTER TABLE public.admission_sequences ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.employee_sequences ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.cash_request_sequences ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.account_activation_tokens ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.fee_structures ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.fee_installments ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.cash_payment_requests ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.fee_reminder_schedules ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.fee_reminder_logs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.receipt_download_tokens ENABLE ROW LEVEL SECURITY;`
  );
}
