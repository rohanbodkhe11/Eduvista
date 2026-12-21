-- =============================================================================
-- EduVista – Coaching ERP + LMS
-- Complete Unified Supabase PostgreSQL Schema (Single File)
-- =============================================================================
-- Combines migrations 004, 005, 006, and 007 into one self-contained,
-- idempotent SQL script safe for BOTH:
--   1. Fresh empty Supabase PostgreSQL projects
--   2. Existing live databases (zero data loss; preserves existing rows)
--
-- Includes:
--   • Extensions & Enums
--   • Core Multi-Institute ERP, Auth, RBAC & Audit Tables
--   • Academics, Teachers, Students, Guardians, Admissions & Enrollments
--   • LMS (Study Materials, Visibility, Assignments, Evaluations)
--   • Attendance Sessions & Records
--   • Fees & Immutable Append-Only Financial Ledger + Receipts
--   • Staff Salary & Payroll
--   • AI Quiz Generator, Question Bank, Examinations & Answer Keys
--   • Notifications (EN/MR templates), Preferences & Backup Tracking
--   • Persistent Server Auth Sessions (app_accounts, app_sessions, app_broadcasts)
--   • Performance Indexes (tuned for 500 -> 50,000+ students)
--   • Row Level Security (RLS) on ALL public tables + Helper Functions
--   • Atomic RPCs: record_fee_payment(), submit_quiz_attempt()
--   • EduVista Platform Branding & Supabase Storage Buckets
--
-- NOTE: Binary assets (PDFs, images, videos) are NEVER stored as DB blobs.
--       Only metadata and Supabase Storage paths are stored in PostgreSQL.
-- =============================================================================

create extension if not exists "pgcrypto";
create extension if not exists "pg_trgm";

-- ---------------------------------------------------------------------------
-- 1. ENUMS (Idempotent)
-- ---------------------------------------------------------------------------
do $$ begin create type app_role as enum ('superadmin', 'owner', 'teacher', 'student'); exception when duplicate_object then null; end $$;
do $$ begin create type account_status as enum ('active', 'inactive', 'suspended', 'pending'); exception when duplicate_object then null; end $$;
do $$ begin create type gender_type as enum ('male', 'female', 'other'); exception when duplicate_object then null; end $$;
do $$ begin create type attendance_status as enum ('present', 'absent', 'late', 'excused'); exception when duplicate_object then null; end $$;
do $$ begin create type payment_method as enum ('cash', 'upi', 'bank_transfer', 'cheque', 'other'); exception when duplicate_object then null; end $$;
do $$ begin create type salary_model as enum ('monthly_fixed', 'per_lecture', 'per_hour', 'custom'); exception when duplicate_object then null; end $$;
do $$ begin create type question_type as enum ('single_mcq', 'multi_mcq', 'numerical', 'assertion_reason', 'descriptive'); exception when duplicate_object then null; end $$;
do $$ begin create type difficulty_level as enum ('easy', 'medium', 'hard', 'mixed'); exception when duplicate_object then null; end $$;
do $$ begin create type material_type as enum ('pdf', 'document', 'image', 'video', 'youtube', 'external_link', 'practice_sheet'); exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- 2. PLATFORM SETTINGS & FILE METADATA (NO BLOBS)
-- ---------------------------------------------------------------------------
create table if not exists platform_settings (
  id uuid primary key default gen_random_uuid(),
  app_name text not null default 'EduVista',
  brand_tagline text not null default 'Learn • Practice • Excel',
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
-- 3. INSTITUTES, PROFILES, ROLES, MEMBERSHIPS & AUDIT LOGS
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
-- 4. SHARED ACADEMICS (Courses, Subjects, Chapters, Topics, Batches)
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

create table if not exists subjects (
  id uuid primary key default gen_random_uuid(),
  course_id uuid references courses(id) on delete set null,
  code text,
  name text not null,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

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
-- 5. SHARED TEACHER DIRECTORY & MULTI-INSTITUTE ALLOCATIONS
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
-- 6. INSTITUTE-SPECIFIC STUDENTS, GUARDIANS, ADMISSIONS & ENROLLMENTS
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
-- 7. LMS — SHARED STUDY MATERIALS & ASSIGNMENTS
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
-- 8. INSTITUTE-SPECIFIC ATTENDANCE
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
-- 9. FEES & IMMUTABLE APPEND-ONLY FINANCIAL LEDGER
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
-- 10. STAFF SALARY & PAYROLL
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
-- 11. AI QUIZ GENERATOR, QUESTION BANK & ONLINE EXAMINATIONS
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

-- Base tables for quizzes, questions, question_options & answer_keys
-- (created only if absent, so existing live DB tables stay untouched)
create table if not exists quizzes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  instructions text,
  subject_id uuid references subjects(id) on delete set null,
  duration_minutes integer not null default 30,
  total_marks numeric(7,2) not null default 30,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid references quizzes(id) on delete set null,
  subject_id uuid references subjects(id) on delete set null,
  question_type text not null default 'single_mcq',
  stem text not null,
  explanation text,
  marks numeric(5,2) not null default 1.00,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists question_options (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references questions(id) on delete cascade,
  option_label text not null,
  option_text text not null,
  sort_order integer not null default 0,
  unique (question_id, option_label)
);

create table if not exists answer_keys (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references questions(id) on delete cascade,
  option_id uuid not null references question_options(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (question_id, option_id)
);

-- Safely extend quizzes & questions with EduVista ERP/LMS columns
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
-- 12. NOTIFICATIONS, TEMPLATES & BACKUP TRACKING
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
-- 13. PERSISTENT SERVER-SIDE AUTH ACCOUNTS, SESSIONS & BROADCASTS
-- (Scrypt hashes only — zero hardcoded/seeded passwords)
-- ---------------------------------------------------------------------------
create table if not exists public.app_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  full_name text not null,
  phone text,
  role app_role not null,
  status account_status not null default 'active',
  institute_ids uuid[] not null default '{}',
  teacher_id uuid references public.teachers(id) on delete set null,
  student_id uuid references public.students(id) on delete set null,
  password_salt text not null,
  password_hash text not null,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.app_sessions (
  token_hash text primary key,
  account_id uuid not null references public.app_accounts(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.app_broadcasts (
  id uuid primary key default gen_random_uuid(),
  recipient_role text not null default 'all',
  institute_id uuid references public.institutes(id) on delete cascade,
  event_key text not null default 'announcement',
  title text not null,
  body text not null,
  read_by uuid[] not null default '{}',
  created_by uuid references public.app_accounts(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 14. PERFORMANCE INDEXES (tuned for 500 -> 50,000+ students)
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
create index if not exists idx_app_sessions_expires on public.app_sessions(expires_at);
create index if not exists idx_app_broadcasts_created on public.app_broadcasts(created_at desc);

-- ---------------------------------------------------------------------------
-- 15. HELPER FUNCTIONS, RLS (ALL PUBLIC TABLES) & POLICIES
-- ---------------------------------------------------------------------------
create or replace function public.current_user_role()
returns app_role language sql stable security definer set search_path = public as $$
  select role from user_roles where user_id = auth.uid() and is_primary = true limit 1;
$$;

create or replace function public.is_superadmin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles where user_id = auth.uid() and role = 'superadmin');
$$;

create or replace function public.is_owner_of(p_institute_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_superadmin() or exists (
    select 1 from institute_memberships
    where user_id = auth.uid() and institute_id = p_institute_id and role = 'owner' and is_active = true
  );
$$;

create or replace function public.has_institute_membership(p_institute_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_superadmin() or exists (
    select 1 from institute_memberships
    where user_id = auth.uid() and institute_id = p_institute_id and is_active = true
  );
$$;

create or replace function public.current_student_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from students where user_id = auth.uid() limit 1;
$$;

create or replace function public.current_teacher_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from teachers where user_id = auth.uid() limit 1;
$$;

-- Enable Row Level Security on ALL public tables
do $$ declare tbl record;
begin
  for tbl in
    select tablename from pg_tables where schemaname = 'public'
  loop
    execute format('alter table public.%I enable row level security;', tbl.tablename);
  end loop;
end $$;

-- Core idempotent RLS policies
drop policy if exists "institutes_read" on institutes;
create policy "institutes_read" on institutes for select using (public.has_institute_membership(id) or public.is_superadmin());
drop policy if exists "institutes_write" on institutes;
create policy "institutes_write" on institutes for all using (public.is_superadmin() or public.is_owner_of(id));

drop policy if exists "courses_read" on courses;
create policy "courses_read" on courses for select using (auth.uid() is not null);
drop policy if exists "courses_write" on courses;
create policy "courses_write" on courses for all using (public.is_superadmin() or public.current_user_role() = 'owner');

drop policy if exists "subjects_read" on subjects;
create policy "subjects_read" on subjects for select using (auth.uid() is not null);
drop policy if exists "subjects_write" on subjects;
create policy "subjects_write" on subjects for all using (public.is_superadmin() or public.current_user_role() = 'owner');

drop policy if exists "students_select" on students;
create policy "students_select" on students for select using (
  public.is_owner_of(institute_id) or user_id = auth.uid()
);
drop policy if exists "students_write" on students;
create policy "students_write" on students for all using (public.is_owner_of(institute_id));

drop policy if exists "fee_accounts_select" on student_fee_accounts;
create policy "fee_accounts_select" on student_fee_accounts for select using (
  public.is_owner_of(institute_id) or student_id = public.current_student_id()
);
drop policy if exists "fee_transactions_select" on fee_transactions;
create policy "fee_transactions_select" on fee_transactions for select using (
  public.is_owner_of(institute_id) or student_id = public.current_student_id()
);
drop policy if exists "fee_transactions_insert" on fee_transactions;
create policy "fee_transactions_insert" on fee_transactions for insert with check (public.is_owner_of(institute_id));

-- Strictly lock answer_keys from students (staff / server RPC only)
drop policy if exists "answer_keys_staff_only" on answer_keys;
create policy "answer_keys_staff_only" on answer_keys for all using (
  public.is_superadmin() or public.current_user_role() in ('owner', 'teacher')
);

drop policy if exists "profiles_self" on profiles;
create policy "profiles_self" on profiles for select using (
  id = auth.uid() or public.is_superadmin() or public.current_user_role() in ('owner', 'teacher')
);

drop policy if exists "user_roles_read" on user_roles;
create policy "user_roles_read" on user_roles for select using (user_id = auth.uid() or public.is_superadmin());

drop policy if exists "audit_read" on audit_logs;
create policy "audit_read" on audit_logs for select using (
  public.is_superadmin() or (institute_id is not null and public.is_owner_of(institute_id))
);
drop policy if exists "audit_insert" on audit_logs;
create policy "audit_insert" on audit_logs for insert with check (auth.uid() is not null);

drop policy if exists "notifications_own" on notifications;
create policy "notifications_own" on notifications for select using (recipient_id = auth.uid() or public.is_superadmin());
drop policy if exists "notifications_update_own" on notifications;
create policy "notifications_update_own" on notifications for update using (recipient_id = auth.uid());

drop policy if exists "backup_jobs_super" on backup_jobs;
create policy "backup_jobs_super" on backup_jobs for all using (public.is_superadmin());

-- ---------------------------------------------------------------------------
-- 16. ATOMIC RPC FUNCTIONS & TRIGGER HELPERS
-- ---------------------------------------------------------------------------
create or replace function public.record_fee_payment(
  p_idempotency_key text,
  p_fee_account_id uuid,
  p_amount numeric,
  p_payment_method payment_method,
  p_reference_number text default null,
  p_notes text default null,
  p_payment_date date default current_date
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_account student_fee_accounts%rowtype;
  v_existing fee_transactions%rowtype;
  v_tx fee_transactions%rowtype;
  v_inst institutes%rowtype;
  v_receipt_no text;
  v_receipt_id uuid;
begin
  if p_amount <= 0 then
    raise exception 'Payment amount must be greater than zero';
  end if;
  select * into v_existing from fee_transactions where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('duplicate', true, 'transaction_id', v_existing.id, 'amount', v_existing.amount);
  end if;
  select * into v_account from student_fee_accounts where id = p_fee_account_id for update;
  if not found then
    raise exception 'Fee account not found';
  end if;
  if not public.is_owner_of(v_account.institute_id) then
    raise exception 'Unauthorized';
  end if;
  if p_amount > v_account.balance_due then
    raise exception 'Amount exceeds balance due of %', v_account.balance_due;
  end if;
  select * into v_inst from institutes where id = v_account.institute_id;
  insert into fee_transactions (
    idempotency_key, fee_account_id, institute_id, student_id,
    amount, payment_method, payment_date, reference_number, notes, recorded_by
  ) values (
    p_idempotency_key, v_account.id, v_account.institute_id, v_account.student_id,
    p_amount, p_payment_method, p_payment_date, p_reference_number, p_notes, auth.uid()
  ) returning * into v_tx;
  update student_fee_accounts set total_paid = total_paid + p_amount where id = v_account.id;
  v_receipt_no := v_inst.receipt_prefix || '-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  insert into receipts (receipt_number, transaction_id, institute_id, student_id, amount)
  values (v_receipt_no, v_tx.id, v_account.institute_id, v_account.student_id, p_amount)
  returning id into v_receipt_id;
  return jsonb_build_object('duplicate', false, 'transaction_id', v_tx.id, 'receipt_id', v_receipt_id, 'receipt_number', v_receipt_no);
end;
$$;

create or replace function public.submit_quiz_attempt(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_attempt quiz_attempts%rowtype;
  v_quiz quizzes%rowtype;
  v_correct integer := 0;
  v_incorrect integer := 0;
  v_unanswered integer := 0;
  v_marks numeric(7,2) := 0;
  v_time_taken integer;
  v_rec record;
  v_correct_ids uuid[];
begin
  select * into v_attempt from quiz_attempts where id = p_attempt_id for update;
  if not found then raise exception 'Attempt not found'; end if;
  if v_attempt.status in ('submitted', 'evaluated') then raise exception 'Already submitted'; end if;
  select * into v_quiz from quizzes where id = v_attempt.quiz_id;
  v_time_taken := least(coalesce(v_quiz.duration_minutes, 30) * 60, greatest(1, extract(epoch from (now() - v_attempt.started_at))::integer));
  for v_rec in
    select q.id, coalesce(q.marks, 1) as q_marks, qa.selected_option_ids
    from questions q
    left join quiz_answers qa on qa.attempt_id = p_attempt_id and qa.question_id = q.id
    where q.quiz_id = v_quiz.id
  loop
    if v_rec.selected_option_ids is null or array_length(v_rec.selected_option_ids, 1) is null then
      v_unanswered := v_unanswered + 1;
    else
      select array_agg(option_id order by option_id) into v_correct_ids
      from answer_keys where question_id = v_rec.id;
      if (select array_agg(x order by x) from unnest(v_rec.selected_option_ids) x) = v_correct_ids then
        v_correct := v_correct + 1;
        v_marks := v_marks + v_rec.q_marks;
      else
        v_incorrect := v_incorrect + 1;
        if coalesce(v_quiz.negative_marking, false) then
          v_marks := v_marks - coalesce(v_quiz.negative_marks_per_wrong, 0);
        end if;
      end if;
    end if;
  end loop;
  v_marks := greatest(0, v_marks);
  update quiz_attempts set status = 'evaluated', submitted_at = now(), auto_submitted = (now() > server_deadline_at), time_taken_seconds = v_time_taken where id = p_attempt_id;
  insert into quiz_results (attempt_id, quiz_id, student_id, institute_id, marks_obtained, max_marks, percentage, correct_count, incorrect_count, unanswered_count, time_taken_seconds)
  values (p_attempt_id, v_quiz.id, v_attempt.student_id, v_attempt.institute_id, v_marks, coalesce(v_quiz.total_marks, 30), round((v_marks / nullif(coalesce(v_quiz.total_marks, 30), 0)) * 100, 2), v_correct, v_incorrect, v_unanswered, v_time_taken)
  on conflict (attempt_id) do nothing;
  return jsonb_build_object('marks_obtained', v_marks, 'correct', v_correct, 'incorrect', v_incorrect, 'unanswered', v_unanswered, 'time_taken_seconds', v_time_taken);
end;
$$;

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 17. BASELINE CONFIGURATION & EDUVISTA BRANDING (Idempotent, No Demo Data)
-- ---------------------------------------------------------------------------
insert into platform_settings (app_name, brand_tagline, primary_color, ai_provider, ai_model)
select 'EduVista', 'Learn • Practice • Excel', '#2563EB', 'gemini', 'gemini-helium'
where not exists (select 1 from platform_settings);

update platform_settings
set app_name = 'EduVista',
    brand_tagline = 'Learn • Practice • Excel',
    primary_color = '#2563EB',
    updated_at = now()
where app_name in ('Coaching ERP + LMS', '') or brand_tagline like 'Centralized Multi-Institute%';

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
-- 18. SUPABASE STORAGE BUCKETS (Files in Storage, metadata in Postgres)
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
