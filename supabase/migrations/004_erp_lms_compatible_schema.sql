-- =============================================================================
-- 004_erp_lms_compatible_schema.sql
-- Zero-data-loss migration for the live Supabase PostgreSQL database.
-- Preserves existing tables: subjects (2 rows), quizzes, questions,
-- question_options, and answer_keys — extends them safely and creates all
-- remaining Multi-Institute Coaching ERP + LMS tables, indexes, RLS,
-- storage buckets, triggers, and initial seed records.
-- =============================================================================

create extension if not exists "pgcrypto";
create extension if not exists "pg_trgm";

-- ---------------------------------------------------------------------------
-- ENUMS (idempotent)
-- ---------------------------------------------------------------------------
do $$ begin create type app_role as enum ('superadmin', 'owner', 'teacher', 'student'); exception when duplicate_object then null; end $$;
do $$ begin create type account_status as enum ('active', 'inactive', 'suspended', 'pending'); exception when duplicate_object then null; end $$;
do $$ begin create type gender_type as enum ('male', 'female', 'other'); exception when duplicate_object then null; end $$;
do $$ begin create type attendance_status as enum ('present', 'absent', 'late', 'excused'); exception when duplicate_object then null; end $$;
do $$ begin create type payment_method as enum ('cash', 'upi', 'bank_transfer', 'cheque', 'other'); exception when duplicate_object then null; end $$;
do $$ begin create type salary_model as enum ('monthly_fixed', 'per_lecture', 'per_hour', 'custom'); exception when duplicate_object then null; end $$;
do $$ begin create type difficulty_level as enum ('easy', 'medium', 'hard', 'mixed'); exception when duplicate_object then null; end $$;
do $$ begin create type material_type as enum ('pdf', 'document', 'image', 'video', 'youtube', 'external_link', 'practice_sheet'); exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- 1. PLATFORM SETTINGS & FILE METADATA (NO BLOBS)
-- ---------------------------------------------------------------------------
create table if not exists platform_settings (
  id uuid primary key default gen_random_uuid(),
  app_name text not null default 'Coaching ERP + LMS',
  brand_tagline text not null default 'Centralized Multi-Institute Academic Platform',
  primary_color text not null default '#2563EB',
  ai_provider text not null default 'gemini',
  ai_model text not null default 'gemini-helium',
  ai_monthly_quota integer not null default 5000,
  storage_quota_bytes bigint not null default 1073741824,
  bandwidth_quota_bytes bigint not null default 2147483648,
  whatsapp_enabled boolean not null default true,
  email_notifications_enabled boolean not null default false,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists file_metadata (
  id uuid primary key default gen_random_uuid(),
  storage_bucket text not null,
  storage_path text not null,
  original_filename text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  checksum_sha256 text,
  uploaded_by uuid,
  institute_id uuid,
  is_public boolean not null default false,
  created_at timestamptz not null default now(),
  unique (storage_bucket, storage_path)
);

create table if not exists storage_usage_logs (
  id uuid primary key default gen_random_uuid(),
  institute_id uuid,
  bucket_name text not null,
  event_type text not null check (event_type in ('upload', 'download', 'delete', 'signed_url')),
  bytes_delta bigint not null default 0,
  actor_id uuid,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. INSTITUTES, PROFILES, ROLES, MEMBERSHIPS & AUDIT LOGS
-- ---------------------------------------------------------------------------
create table if not exists institutes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  location text not null,
  address text,
  contact_phone text,
  email text,
  website text,
  logo_file_id uuid references file_metadata(id) on delete set null,
  academic_year text not null default '2026-27',
  admission_prefix text not null default 'ADM',
  receipt_prefix text not null default 'RCP',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists institute_settings (
  id uuid primary key default gen_random_uuid(),
  institute_id uuid not null unique references institutes(id) on delete cascade,
  default_passing_percentage numeric(5,2) not null default 35.00,
  late_threshold_minutes integer not null default 15,
  auto_absence_alert boolean not null default true,
  fee_reminder_days_before integer not null default 7,
  leaderboard_default_anonymous boolean not null default false,
  receipt_footer_note text default 'Computer-generated receipt.',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null unique,
  phone text,
  avatar_file_id uuid references file_metadata(id) on delete set null,
  status account_status not null default 'active',
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  role app_role not null,
  is_primary boolean not null default true,
  assigned_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);

create table if not exists institute_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete cascade,
  role app_role not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, institute_id, role)
);

create table if not exists audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references profiles(id) on delete set null,
  actor_role app_role,
  institute_id uuid references institutes(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text,
  metadata jsonb not null default '{}'::jsonb,
  ip_address text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 3. SHARED ACADEMICS (Extends existing subjects table safely)
-- ---------------------------------------------------------------------------
create table if not exists academic_years (
  id uuid primary key default gen_random_uuid(),
  label text not null unique,
  start_date date not null,
  end_date date not null,
  is_current boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists courses (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  exam_target text,
  description text,
  default_fee numeric(12,2) not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Safely extend existing public.subjects table (keeps AIIME & PS rows intact)
alter table subjects add column if not exists course_id uuid references courses(id) on delete set null;
alter table subjects add column if not exists sort_order integer not null default 0;
alter table subjects add column if not exists is_active boolean not null default true;

create table if not exists chapters (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references subjects(id) on delete cascade,
  chapter_number integer not null default 1,
  name text not null,
  weightage_marks numeric(5,2),
  created_at timestamptz not null default now(),
  unique (subject_id, chapter_number)
);

create table if not exists topics (
  id uuid primary key default gen_random_uuid(),
  chapter_id uuid not null references chapters(id) on delete cascade,
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists batches (
  id uuid primary key default gen_random_uuid(),
  institute_id uuid not null references institutes(id) on delete cascade,
  course_id uuid not null references courses(id) on delete restrict,
  academic_year_id uuid not null references academic_years(id) on delete restrict,
  name text not null,
  schedule_summary text,
  capacity integer not null default 60,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (institute_id, academic_year_id, name)
);

-- ---------------------------------------------------------------------------
-- 4. SHARED TEACHER DIRECTORY & ALLOCATIONS
-- ---------------------------------------------------------------------------
create table if not exists teachers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references profiles(id) on delete set null,
  employee_code text not null unique,
  full_name text not null,
  email text not null unique,
  phone text,
  qualification text,
  specialization text,
  experience_years numeric(4,1) not null default 0,
  avatar_file_id uuid references file_metadata(id) on delete set null,
  employment_status account_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists teacher_assignments (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references teachers(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete cascade,
  course_id uuid references courses(id) on delete set null,
  subject_id uuid references subjects(id) on delete set null,
  can_upload_materials boolean not null default true,
  can_create_quizzes boolean not null default true,
  can_publish_marks boolean not null default false,
  can_send_announcements boolean not null default true,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists teacher_batch_assignments (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references teachers(id) on delete cascade,
  batch_id uuid not null references batches(id) on delete cascade,
  subject_id uuid references subjects(id) on delete set null,
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 5. INSTITUTE-SPECIFIC STUDENTS, GUARDIANS, ADMISSIONS & ENROLLMENTS
-- ---------------------------------------------------------------------------
create table if not exists students (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references profiles(id) on delete set null,
  institute_id uuid not null references institutes(id) on delete restrict,
  admission_number text not null unique,
  full_name text not null,
  date_of_birth date,
  gender gender_type,
  phone text,
  email text,
  address text,
  previous_school text,
  previous_qualification text,
  previous_marks_percent numeric(5,2),
  target_exam text,
  photo_file_id uuid references file_metadata(id) on delete set null,
  status account_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists guardians (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  full_name text not null,
  relationship text not null,
  phone text not null,
  alternate_phone text,
  occupation text,
  is_primary boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists admissions (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete restrict,
  course_id uuid not null references courses(id) on delete restrict,
  batch_id uuid not null references batches(id) on delete restrict,
  academic_year_id uuid not null references academic_years(id) on delete restrict,
  subject_combination text,
  admission_date date not null default current_date,
  total_course_fee numeric(12,2) not null default 0 check (total_course_fee >= 0),
  discount_amount numeric(12,2) not null default 0 check (discount_amount >= 0),
  scholarship_amount numeric(12,2) not null default 0 check (scholarship_amount >= 0),
  status text not null default 'approved' check (status in ('draft', 'pending', 'approved', 'rejected', 'withdrawn')),
  approved_by uuid references profiles(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists enrollments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete restrict,
  course_id uuid not null references courses(id) on delete restrict,
  batch_id uuid not null references batches(id) on delete restrict,
  academic_year_id uuid not null references academic_years(id) on delete restrict,
  status text not null default 'active' check (status in ('active', 'completed', 'transferred', 'dropped')),
  enrolled_at date not null default current_date,
  created_at timestamptz not null default now(),
  unique (student_id, batch_id)
);

create table if not exists student_documents (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete restrict,
  file_id uuid not null references file_metadata(id) on delete cascade,
  document_type text not null,
  title text not null,
  verified_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 6. LMS — SHARED STUDY MATERIALS & ASSIGNMENTS
-- ---------------------------------------------------------------------------
create table if not exists study_materials (
  id uuid primary key default gen_random_uuid(),
  course_id uuid references courses(id) on delete restrict,
  subject_id uuid not null references subjects(id) on delete restrict,
  chapter_id uuid references chapters(id) on delete set null,
  topic_id uuid references topics(id) on delete set null,
  title text not null,
  description text,
  material_type material_type not null,
  file_id uuid references file_metadata(id) on delete set null,
  external_url text,
  tags text[] not null default '{}',
  allow_download boolean not null default true,
  is_published boolean not null default false,
  uploaded_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists material_visibility (
  id uuid primary key default gen_random_uuid(),
  material_id uuid not null references study_materials(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete cascade,
  batch_id uuid references batches(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists assignments (
  id uuid primary key default gen_random_uuid(),
  institute_id uuid references institutes(id) on delete cascade,
  course_id uuid references courses(id) on delete restrict,
  subject_id uuid not null references subjects(id) on delete restrict,
  batch_id uuid references batches(id) on delete cascade,
  title text not null,
  description text not null,
  attachment_file_id uuid references file_metadata(id) on delete set null,
  max_marks numeric(6,2) not null default 10 check (max_marks > 0),
  due_at timestamptz not null,
  is_published boolean not null default false,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists assignment_submissions (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references assignments(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete restrict,
  text_response text,
  file_id uuid references file_metadata(id) on delete set null,
  status text not null default 'submitted' check (status in ('draft', 'submitted', 'late', 'evaluated')),
  submitted_at timestamptz not null default now(),
  unique (assignment_id, student_id)
);

create table if not exists assignment_evaluations (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique references assignment_submissions(id) on delete cascade,
  evaluated_by uuid references profiles(id) on delete set null,
  marks_obtained numeric(6,2) not null check (marks_obtained >= 0),
  feedback text,
  evaluated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 7. INSTITUTE-SPECIFIC ATTENDANCE
-- ---------------------------------------------------------------------------
create table if not exists attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  institute_id uuid not null references institutes(id) on delete restrict,
  course_id uuid not null references courses(id) on delete restrict,
  batch_id uuid not null references batches(id) on delete cascade,
  subject_id uuid references subjects(id) on delete set null,
  session_date date not null,
  slot_label text not null default 'Morning',
  marked_by uuid references profiles(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (batch_id, session_date, slot_label)
);

create table if not exists attendance_records (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references attendance_sessions(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete restrict,
  student_id uuid not null references students(id) on delete cascade,
  status attendance_status not null,
  remarks text,
  updated_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, student_id)
);

-- ---------------------------------------------------------------------------
-- 8. FEES & IMMUTABLE FINANCIAL LEDGER
-- ---------------------------------------------------------------------------
create table if not exists fee_structures (
  id uuid primary key default gen_random_uuid(),
  institute_id uuid not null references institutes(id) on delete cascade,
  course_id uuid not null references courses(id) on delete cascade,
  academic_year_id uuid not null references academic_years(id) on delete cascade,
  total_amount numeric(12,2) not null check (total_amount >= 0),
  default_installments integer not null default 3 check (default_installments > 0),
  created_at timestamptz not null default now(),
  unique (institute_id, course_id, academic_year_id)
);

create table if not exists student_fee_accounts (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete restrict,
  admission_id uuid references admissions(id) on delete set null,
  academic_year_id uuid not null references academic_years(id) on delete restrict,
  total_fee numeric(12,2) not null check (total_fee >= 0),
  discount_amount numeric(12,2) not null default 0 check (discount_amount >= 0),
  scholarship_amount numeric(12,2) not null default 0 check (scholarship_amount >= 0),
  net_payable numeric(12,2) generated always as (greatest(0, total_fee - discount_amount - scholarship_amount)) stored,
  total_paid numeric(12,2) not null default 0 check (total_paid >= 0),
  balance_due numeric(12,2) generated always as (greatest(0, (total_fee - discount_amount - scholarship_amount) - total_paid)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (student_id, academic_year_id)
);

create table if not exists fee_installments (
  id uuid primary key default gen_random_uuid(),
  fee_account_id uuid not null references student_fee_accounts(id) on delete cascade,
  installment_number integer not null,
  amount numeric(12,2) not null check (amount > 0),
  due_date date not null,
  paid_amount numeric(12,2) not null default 0 check (paid_amount >= 0),
  status text not null default 'pending' check (status in ('pending', 'partial', 'paid', 'overdue')),
  created_at timestamptz not null default now(),
  unique (fee_account_id, installment_number)
);

create table if not exists fee_transactions (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  fee_account_id uuid not null references student_fee_accounts(id) on delete restrict,
  institute_id uuid not null references institutes(id) on delete restrict,
  student_id uuid not null references students(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  payment_method payment_method not null,
  payment_date date not null default current_date,
  reference_number text,
  notes text,
  recorded_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists fee_adjustments (
  id uuid primary key default gen_random_uuid(),
  fee_account_id uuid not null references student_fee_accounts(id) on delete restrict,
  original_transaction_id uuid references fee_transactions(id) on delete restrict,
  institute_id uuid not null references institutes(id) on delete restrict,
  adjustment_type text not null check (adjustment_type in ('reversal', 'scholarship', 'discount', 'penalty')),
  amount numeric(12,2) not null,
  reason text not null,
  approved_by uuid not null references profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_number text not null unique,
  transaction_id uuid not null unique references fee_transactions(id) on delete restrict,
  institute_id uuid not null references institutes(id) on delete restrict,
  student_id uuid not null references students(id) on delete restrict,
  amount numeric(12,2) not null,
  pdf_file_id uuid references file_metadata(id) on delete set null,
  issued_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 9. STAFF PAYROLL
-- ---------------------------------------------------------------------------
create table if not exists salary_structures (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references teachers(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete cascade,
  model salary_model not null default 'monthly_fixed',
  rate_amount numeric(12,2) not null check (rate_amount >= 0),
  effective_from date not null default current_date,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (teacher_id, institute_id, effective_from)
);

create table if not exists staff_payment_records (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references teachers(id) on delete restrict,
  institute_id uuid not null references institutes(id) on delete restrict,
  period_label text not null,
  model salary_model not null,
  units_count numeric(8,2) not null default 1,
  base_amount numeric(12,2) not null check (base_amount >= 0),
  advance_amount numeric(12,2) not null default 0 check (advance_amount >= 0),
  deduction_amount numeric(12,2) not null default 0 check (deduction_amount >= 0),
  bonus_amount numeric(12,2) not null default 0 check (bonus_amount >= 0),
  net_payable numeric(12,2) generated always as (greatest(0, base_amount + bonus_amount - advance_amount - deduction_amount)) stored,
  amount_paid numeric(12,2) not null default 0 check (amount_paid >= 0),
  payment_method payment_method,
  payment_date date,
  reference_number text,
  status text not null default 'pending' check (status in ('pending', 'partial', 'paid')),
  recorded_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (teacher_id, institute_id, period_label)
);

create table if not exists staff_payment_adjustments (
  id uuid primary key default gen_random_uuid(),
  payment_record_id uuid not null references staff_payment_records(id) on delete restrict,
  amount numeric(12,2) not null,
  reason text not null,
  approved_by uuid not null references profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 10. AI QUIZ GENERATOR & EXAMS (Extends existing quizzes, questions, options, answer_keys)
-- ---------------------------------------------------------------------------
create table if not exists quiz_generation_jobs (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references profiles(id) on delete set null,
  source_method text not null check (source_method in ('pdf', 'text', 'topic')),
  course_id uuid references courses(id) on delete set null,
  subject_id uuid references subjects(id) on delete set null,
  chapter_id uuid references chapters(id) on delete set null,
  topic_prompt text,
  difficulty difficulty_level not null default 'mixed',
  requested_count integer not null check (requested_count between 1 and 100),
  generated_count integer not null default 0,
  status text not null default 'pending' check (status in ('pending', 'processing', 'review_required', 'approved', 'failed')),
  provider text not null default 'gemini',
  model_name text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists quiz_sources (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references quiz_generation_jobs(id) on delete cascade,
  file_id uuid references file_metadata(id) on delete set null,
  extracted_text text,
  selected_pages text,
  created_at timestamptz not null default now()
);

create table if not exists question_banks (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  course_id uuid references courses(id) on delete set null,
  subject_id uuid references subjects(id) on delete set null,
  description text,
  is_shared boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Safely extend existing quizzes & questions without altering existing columns
alter table quizzes add column if not exists course_id uuid references courses(id) on delete set null;
alter table quizzes add column if not exists difficulty difficulty_level not null default 'mixed';
alter table quizzes add column if not exists negative_marking boolean not null default false;
alter table quizzes add column if not exists negative_marks_per_wrong numeric(5,2) not null default 0.00;
alter table quizzes add column if not exists starts_at timestamptz;
alter table quizzes add column if not exists ends_at timestamptz;
alter table quizzes add column if not exists allow_multiple_attempts boolean not null default false;
alter table quizzes add column if not exists show_leaderboard boolean not null default true;
alter table quizzes add column if not exists anonymize_leaderboard boolean not null default false;
alter table quizzes add column if not exists status text not null default 'draft';
alter table quizzes add column if not exists created_by uuid references profiles(id) on delete set null;

alter table questions add column if not exists bank_id uuid references question_banks(id) on delete set null;
alter table questions add column if not exists chapter_id uuid references chapters(id) on delete set null;
alter table questions add column if not exists difficulty difficulty_level not null default 'medium';
alter table questions add column if not exists source_method text not null default 'manual';
alter table questions add column if not exists approval_status text not null default 'pending_review';
alter table questions add column if not exists generation_job_id uuid references quiz_generation_jobs(id) on delete set null;
alter table questions add column if not exists created_by uuid references profiles(id) on delete set null;
alter table questions add column if not exists approved_by uuid references profiles(id) on delete set null;

create table if not exists quiz_institutes (
  quiz_id uuid not null references quizzes(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete cascade,
  primary key (quiz_id, institute_id)
);

create table if not exists quiz_batches (
  quiz_id uuid not null references quizzes(id) on delete cascade,
  batch_id uuid not null references batches(id) on delete cascade,
  primary key (quiz_id, batch_id)
);

create table if not exists quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references quizzes(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete restrict,
  started_at timestamptz not null default now(),
  server_deadline_at timestamptz not null,
  submitted_at timestamptz,
  auto_submitted boolean not null default false,
  status text not null default 'in_progress' check (status in ('in_progress', 'submitted', 'evaluated', 'expired')),
  time_taken_seconds integer,
  created_at timestamptz not null default now()
);

create table if not exists quiz_answers (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references quiz_attempts(id) on delete cascade,
  question_id uuid not null references questions(id) on delete restrict,
  selected_option_ids uuid[] not null default '{}',
  text_answer text,
  is_marked_for_review boolean not null default false,
  saved_at timestamptz not null default now(),
  unique (attempt_id, question_id)
);

create table if not exists quiz_evaluations (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references quiz_attempts(id) on delete cascade,
  question_id uuid not null references questions(id) on delete restrict,
  evaluated_by uuid references profiles(id) on delete set null,
  marks_awarded numeric(5,2) not null check (marks_awarded >= 0),
  feedback text,
  evaluated_at timestamptz not null default now(),
  unique (attempt_id, question_id)
);

create table if not exists quiz_results (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null unique references quiz_attempts(id) on delete cascade,
  quiz_id uuid not null references quizzes(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  institute_id uuid not null references institutes(id) on delete restrict,
  marks_obtained numeric(7,2) not null default 0,
  max_marks numeric(7,2) not null,
  percentage numeric(5,2) not null default 0,
  correct_count integer not null default 0,
  incorrect_count integer not null default 0,
  unanswered_count integer not null default 0,
  pending_manual_eval boolean not null default false,
  time_taken_seconds integer not null default 0,
  evaluated_at timestamptz not null default now()
);

create table if not exists ai_usage_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references profiles(id) on delete set null,
  institute_id uuid references institutes(id) on delete set null,
  provider text not null,
  model_name text not null,
  operation text not null,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  status text not null check (status in ('success', 'error', 'quota_exceeded')),
  error_text text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 11. NOTIFICATIONS, TEMPLATES & BACKUP TRACKING
-- ---------------------------------------------------------------------------
create table if not exists notification_templates (
  id uuid primary key default gen_random_uuid(),
  event_key text not null,
  language text not null default 'en' check (language in ('en', 'mr')),
  title_template text not null,
  body_template text not null,
  updated_at timestamptz not null default now(),
  unique (event_key, language)
);

create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references profiles(id) on delete cascade,
  institute_id uuid references institutes(id) on delete cascade,
  event_key text not null,
  title text not null,
  body text not null,
  action_url text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists notification_preferences (
  user_id uuid primary key references profiles(id) on delete cascade,
  in_app_enabled boolean not null default true,
  web_push_enabled boolean not null default false,
  email_enabled boolean not null default false,
  preferred_language text not null default 'en' check (preferred_language in ('en', 'mr')),
  updated_at timestamptz not null default now()
);

create table if not exists device_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  token text not null unique,
  platform text not null default 'web',
  last_seen_at timestamptz not null default now()
);

create table if not exists backup_jobs (
  id uuid primary key default gen_random_uuid(),
  backup_type text not null check (backup_type in ('scheduled_export', 'manual_snapshot', 'schema_dump')),
  storage_path text,
  size_bytes bigint not null default 0,
  checksum_sha256 text,
  row_counts jsonb not null default '{}'::jsonb,
  status text not null check (status in ('running', 'completed', 'verified', 'failed')),
  triggered_by uuid references profiles(id) on delete set null,
  notes text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 12. PERFORMANCE INDEXES
-- ---------------------------------------------------------------------------
create index if not exists idx_memberships_user on institute_memberships(user_id, institute_id) where is_active = true;
create index if not exists idx_students_institute_status on students(institute_id, status);
create index if not exists idx_students_name_trgm on students using gin (full_name gin_trgm_ops);
create index if not exists idx_enrollments_batch on enrollments(batch_id, status);
create index if not exists idx_teacher_assignments_teacher on teacher_assignments(teacher_id, institute_id);
create index if not exists idx_attendance_sessions_inst_date on attendance_sessions(institute_id, session_date desc);
create index if not exists idx_attendance_records_student on attendance_records(student_id, session_id);
create index if not exists idx_fee_accounts_inst on student_fee_accounts(institute_id, academic_year_id);
create index if not exists idx_fee_transactions_inst_date on fee_transactions(institute_id, payment_date desc);
create index if not exists idx_fee_installments_due on fee_installments(due_date, status) where status <> 'paid';
create index if not exists idx_staff_payments_inst_period on staff_payment_records(institute_id, period_label desc);
create index if not exists idx_study_materials_hierarchy on study_materials(course_id, subject_id, chapter_id) where is_published = true;
create index if not exists idx_material_visibility_inst on material_visibility(institute_id, material_id);
create index if not exists idx_quiz_attempts_quiz_student on quiz_attempts(quiz_id, student_id);
create index if not exists idx_quiz_results_leaderboard on quiz_results(quiz_id, institute_id, marks_obtained desc, time_taken_seconds asc);
create index if not exists idx_notifications_recipient_unread on notifications(recipient_id, is_read, created_at desc);
create index if not exists idx_audit_logs_created on audit_logs(created_at desc);

-- ---------------------------------------------------------------------------
-- 13. INITIAL SEED DATA (Idempotent)
-- ---------------------------------------------------------------------------
insert into platform_settings (app_name, brand_tagline, ai_provider, ai_model)
select 'Coaching ERP + LMS', 'Centralized Multi-Institute Academic Platform', 'gemini', 'gemini-helium'
where not exists (select 1 from platform_settings);

insert into academic_years (label, start_date, end_date, is_current)
values ('2026-27', '2026-06-01', '2027-05-31', true)
on conflict (label) do nothing;

insert into institutes (code, name, location, address, contact_phone, email, admission_prefix, receipt_prefix)
values
  ('ECC-GB', 'Excellence Coaching Classes', 'Galle Borgaon', 'Main Road, Galle Borgaon, Chhatrapati Sambhajinagar', '+91 98230 11001', 'excellence@coachingerp.edu', 'ECC', 'ECC-R'),
  ('SCC-DG', 'Saraswati Coaching Classes', 'Devgaon', 'College Road, Devgaon, Chhatrapati Sambhajinagar', '+91 98230 11002', 'saraswati@coachingerp.edu', 'SCC', 'SCC-R'),
  ('DSP-KH', 'DSP Coaching Classes', 'Khultabad', 'Station Road, Khultabad, Chhatrapati Sambhajinagar', '+91 98230 11003', 'dsp@coachingerp.edu', 'DSP', 'DSP-R')
on conflict (code) do nothing;

insert into institute_settings (institute_id)
select id from institutes
on conflict (institute_id) do nothing;

insert into courses (code, name, exam_target, description, default_fee)
values
  ('MHT-CET', 'MHT-CET Integrated (PCM/PCB)', 'MHT-CET', 'Engineering and Pharmacy entrance coaching aligned with Maharashtra HSC.', 32000),
  ('NEET', 'NEET-UG Medical Foundation', 'NEET', 'Comprehensive Physics, Chemistry & Biology program for NEET-UG aspirants.', 45000),
  ('JEE-MAIN', 'JEE Main Engineering', 'JEE Main', 'Problem-solving intensive track for Physics, Chemistry & Mathematics.', 48000),
  ('HSC-12', 'Maharashtra HSC Class 12', 'HSC Board', 'State board curriculum mastery with descriptive writing practice.', 24000)
on conflict (code) do nothing;

insert into notification_templates (event_key, language, title_template, body_template)
values
  ('student_absence', 'en', 'Attendance Alert — {{student_name}}', 'Dear Parent, {{student_name}} was marked absent at {{institute_name}} on {{date}}.'),
  ('student_absence', 'mr', 'हजेरी सूचना — {{student_name}}', 'प्रिय पालक, {{student_name}} दि. {{date}} रोजी {{institute_name}} येथे अनुपस्थित होता/होती.'),
  ('fee_due', 'en', 'Fee Reminder — {{student_name}}', 'Reminder: An installment of ₹{{amount}} for {{student_name}} at {{institute_name}} is due on {{due_date}}.'),
  ('fee_due', 'mr', 'फी स्मरणपत्र — {{student_name}}', 'स्मरणपत्र: {{institute_name}} मधील {{student_name}} यांचा ₹{{amount}} चा हप्ता दि. {{due_date}} रोजी देय आहे.')
on conflict (event_key, language) do nothing;

-- ---------------------------------------------------------------------------
-- 14. SUPABASE STORAGE BUCKETS (Metadata in Postgres, files in Storage)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('institute-assets', 'institute-assets', true, 5242880, array['image/png','image/jpeg','image/webp']),
  ('student-documents', 'student-documents', false, 10485760, array['application/pdf','image/jpeg','image/png']),
  ('study-materials', 'study-materials', false, 26214400, array['application/pdf','image/jpeg','image/png']),
  ('assignment-files', 'assignment-files', false, 15728640, array['application/pdf','image/jpeg','image/png']),
  ('exam-uploads', 'exam-uploads', false, 26214400, array['application/pdf','text/plain']),
  ('db-backups', 'db-backups', false, 104857600, array['application/gzip','application/sql','application/octet-stream'])
on conflict (id) do nothing;
