-- ============================================================================
-- EduVista AI-Powered Quiz Generator v2 — Durable Batch & Analytics Migration
-- Safe, idempotent migration: preserves all existing tables and live records.
-- ============================================================================

-- 1. Reusable PDF Extraction Cache (Metadata + Extracted Text only, NO blobs!)
create table if not exists public.quiz_extracted_documents (
  id uuid primary key default gen_random_uuid(),
  content_hash text not null unique,
  filename text not null,
  storage_bucket text,
  storage_path text,
  size_bytes bigint not null default 0,
  total_pages integer not null default 1,
  pages_json jsonb not null default '[]'::jsonb,
  is_scanned boolean not null default false,
  ocr_used boolean not null default false,
  uploaded_by uuid references public.profiles(id) on delete set null,
  uploaded_by_account_id uuid,
  institute_id uuid references public.institutes(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_quiz_extracted_docs_hash on public.quiz_extracted_documents(content_hash);
create index if not exists idx_quiz_extracted_docs_created on public.quiz_extracted_documents(created_at desc);

-- 2. Extend quiz_generation_jobs for Durable Batch Processing
alter table public.quiz_generation_jobs add column if not exists quiz_id uuid references public.quizzes(id) on delete set null;
alter table public.quiz_generation_jobs add column if not exists idempotency_key text;
alter table public.quiz_generation_jobs add column if not exists created_by_account_id uuid;
alter table public.quiz_generation_jobs add column if not exists institute_id uuid references public.institutes(id) on delete set null;
alter table public.quiz_generation_jobs add column if not exists title text;
alter table public.quiz_generation_jobs add column if not exists exam_category text not null default 'MHT-CET';
alter table public.quiz_generation_jobs add column if not exists target_class text;
alter table public.quiz_generation_jobs add column if not exists subtopic text;
alter table public.quiz_generation_jobs add column if not exists language text not null default 'English';
alter table public.quiz_generation_jobs add column if not exists custom_instructions text;
alter table public.quiz_generation_jobs add column if not exists question_type text not null default 'single_mcq';
alter table public.quiz_generation_jobs add column if not exists marks_per_correct numeric(5,2) not null default 1.00;
alter table public.quiz_generation_jobs add column if not exists negative_marking boolean not null default false;
alter table public.quiz_generation_jobs add column if not exists negative_marks numeric(5,2) not null default 0.00;
alter table public.quiz_generation_jobs add column if not exists unanswered_marks numeric(5,2) not null default 0.00;
alter table public.quiz_generation_jobs add column if not exists is_timed boolean not null default true;
alter table public.quiz_generation_jobs add column if not exists duration_minutes integer not null default 30;
alter table public.quiz_generation_jobs add column if not exists available_from timestamptz;
alter table public.quiz_generation_jobs add column if not exists available_until timestamptz;
alter table public.quiz_generation_jobs add column if not exists source_document_id uuid references public.quiz_extracted_documents(id) on delete set null;
alter table public.quiz_generation_jobs add column if not exists source_document_hash text;
alter table public.quiz_generation_jobs add column if not exists source_text text;
alter table public.quiz_generation_jobs add column if not exists selected_pages text;
alter table public.quiz_generation_jobs add column if not exists batch_size integer not null default 5;
alter table public.quiz_generation_jobs add column if not exists total_batches integer not null default 1;
alter table public.quiz_generation_jobs add column if not exists completed_batches integer not null default 0;
alter table public.quiz_generation_jobs add column if not exists failed_batches integer not null default 0;
alter table public.quiz_generation_jobs add column if not exists progress_percent integer not null default 0;
alter table public.quiz_generation_jobs add column if not exists batches_json jsonb not null default '[]'::jsonb;
alter table public.quiz_generation_jobs add column if not exists insufficient_content boolean not null default false;
alter table public.quiz_generation_jobs add column if not exists warnings_json jsonb not null default '[]'::jsonb;
alter table public.quiz_generation_jobs add column if not exists started_at timestamptz;
alter table public.quiz_generation_jobs add column if not exists completed_at timestamptz;
alter table public.quiz_generation_jobs add column if not exists last_error text;

-- Drop narrow status check if present and allow full durable job lifecycle statuses
do $$
declare
  c_name text;
begin
  for c_name in
    select conname from pg_constraint
    where conrelid = 'public.quiz_generation_jobs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%status%'
  loop
    execute format('alter table public.quiz_generation_jobs drop constraint %I', c_name);
  end loop;
  alter table public.quiz_generation_jobs
    add constraint quiz_generation_jobs_status_check
    check (status in ('pending','queued','processing','partial','review_required','completed','approved','failed','cancelled'));
exception when duplicate_object then null;
end $$;

create unique index if not exists idx_quiz_gen_jobs_idempotency
  on public.quiz_generation_jobs(idempotency_key)
  where idempotency_key is not null;
create index if not exists idx_quiz_gen_jobs_status_created
  on public.quiz_generation_jobs(status, created_at desc);
create index if not exists idx_quiz_gen_jobs_account
  on public.quiz_generation_jobs(created_by_account_id, created_at desc);

-- 3. Extend quizzes for Exam Category, Scoring, Language, Randomization & Modes
alter table public.quizzes add column if not exists exam_category text not null default 'General Practice';
alter table public.quizzes add column if not exists target_class text;
alter table public.quizzes add column if not exists chapter_name text;
alter table public.quizzes add column if not exists topic text;
alter table public.quizzes add column if not exists language text not null default 'English';
alter table public.quizzes add column if not exists mode text not null default 'assessment';
alter table public.quizzes add column if not exists is_timed boolean not null default true;
alter table public.quizzes add column if not exists marks_per_correct numeric(5,2) not null default 1.00;
alter table public.quizzes add column if not exists unanswered_marks numeric(5,2) not null default 0.00;
alter table public.quizzes add column if not exists max_attempts integer not null default 1;
alter table public.quizzes add column if not exists randomize_questions boolean not null default false;
alter table public.quizzes add column if not exists randomize_options boolean not null default false;
alter table public.quizzes add column if not exists show_answers_after_submit boolean not null default true;
alter table public.quizzes add column if not exists show_explanations_after_submit boolean not null default true;
alter table public.quizzes add column if not exists created_by_account_id uuid;
alter table public.quizzes add column if not exists generation_job_id uuid references public.quiz_generation_jobs(id) on delete set null;
alter table public.quizzes add column if not exists completed_at timestamptz;

create index if not exists idx_quizzes_status_created on public.quizzes(status, created_at desc);
create index if not exists idx_quizzes_creator on public.quizzes(created_by_account_id, created_at desc);
create index if not exists idx_quizzes_exam_cat on public.quizzes(exam_category);

-- 4. Extend questions for Deduplication, Batch Tracking & Rich Question Types
alter table public.questions add column if not exists topic text;
alter table public.questions add column if not exists language text not null default 'English';
alter table public.questions add column if not exists correct_answer_text text;
alter table public.questions add column if not exists generation_batch_index integer;
alter table public.questions add column if not exists fingerprint_hash text;
alter table public.questions add column if not exists created_by_account_id uuid;
alter table public.questions add column if not exists is_ai_generated boolean not null default false;

create index if not exists idx_questions_quiz_num on public.questions(quiz_id, question_number);
create index if not exists idx_questions_job_batch on public.questions(generation_job_id, generation_batch_index);
create index if not exists idx_questions_fingerprint on public.questions(fingerprint_hash);

-- 5. Granular Quiz Assignments (Institute / Course / Batch / Class / Window)
create table if not exists public.quiz_assignments (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  institute_id uuid not null references public.institutes(id) on delete cascade,
  course_id uuid references public.courses(id) on delete set null,
  batch_id uuid references public.batches(id) on delete set null,
  target_class text,
  available_from timestamptz,
  deadline_at timestamptz,
  assigned_by_account_id uuid,
  created_at timestamptz not null default now()
);

create unique index if not exists idx_quiz_assignments_unique
  on public.quiz_assignments(quiz_id, institute_id, coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists idx_quiz_assignments_inst on public.quiz_assignments(institute_id, quiz_id);
create index if not exists idx_quiz_assignments_batch on public.quiz_assignments(batch_id) where batch_id is not null;

-- 6. Extend quiz_attempts for Reconnection, Randomization & Untimed Practice
alter table public.quiz_attempts add column if not exists question_order_json jsonb;
alter table public.quiz_attempts add column if not exists option_orders_json jsonb;
alter table public.quiz_attempts add column if not exists mode text not null default 'assessment';
alter table public.quiz_attempts add column if not exists is_untimed boolean not null default false;
alter table public.quiz_attempts add column if not exists last_activity_at timestamptz not null default now();

create index if not exists idx_quiz_attempts_quiz_student on public.quiz_attempts(quiz_id, student_id, status);

-- 7. Extend quiz_results for Per-Question Breakdown Analytics
alter table public.quiz_results add column if not exists question_breakdown_json jsonb not null default '[]'::jsonb;
create index if not exists idx_quiz_results_quiz_inst on public.quiz_results(quiz_id, institute_id, marks_obtained desc);

-- 8. Row Level Security Policies (Defense in Depth for Direct Supabase Access)
alter table public.quiz_extracted_documents enable row level security;
alter table public.quiz_assignments enable row level security;

drop policy if exists "staff_manage_quiz_docs" on public.quiz_extracted_documents;
create policy "staff_manage_quiz_docs" on public.quiz_extracted_documents
  for all to authenticated
  using (
    exists (
      select 1 from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.role in ('superadmin', 'owner', 'teacher')
    )
  )
  with check (
    exists (
      select 1 from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.role in ('superadmin', 'owner', 'teacher')
    )
  );

drop policy if exists "read_quiz_assignments" on public.quiz_assignments;
create policy "read_quiz_assignments" on public.quiz_assignments
  for select to authenticated
  using (
    exists (
      select 1 from public.user_roles ur
      where ur.user_id = auth.uid() and ur.role = 'superadmin'
    )
    or exists (
      select 1 from public.institute_memberships im
      where im.user_id = auth.uid()
        and im.institute_id = quiz_assignments.institute_id
        and im.is_active = true
    )
  );

drop policy if exists "staff_write_quiz_assignments" on public.quiz_assignments;
create policy "staff_write_quiz_assignments" on public.quiz_assignments
  for all to authenticated
  using (
    exists (
      select 1 from public.user_roles ur
      where ur.user_id = auth.uid() and ur.role in ('superadmin', 'owner', 'teacher')
    )
    and (
      exists (select 1 from public.user_roles ur where ur.user_id = auth.uid() and ur.role = 'superadmin')
      or exists (
        select 1 from public.institute_memberships im
        where im.user_id = auth.uid()
          and im.institute_id = quiz_assignments.institute_id
          and im.is_active = true
      )
    )
  )
  with check (
    exists (
      select 1 from public.user_roles ur
      where ur.user_id = auth.uid() and ur.role in ('superadmin', 'owner', 'teacher')
    )
  );
