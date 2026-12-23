-- 013_syllabus_streams_and_batches.sql
-- Adds stream classification, Class 11/12 & section grouping, batch metadata,
-- syllabus distinction notes, and syllabus PDF storage while preserving all
-- existing courses, subjects, chapters, batches, and enrollments.

alter table if exists public.courses
  add column if not exists academic_year text,
  add column if not exists syllabus_note text;

alter table if exists public.subjects
  add column if not exists streams text[] not null default '{}'::text[],
  add column if not exists subject_group text;

alter table if exists public.chapters
  add column if not exists class_level text,
  add column if not exists section_group text;

alter table if exists public.batches
  add column if not exists stream text,
  add column if not exists start_date date,
  add column if not exists faculty_name text;

create table if not exists public.course_syllabus_pdfs (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  title text not null,
  academic_year text,
  original_filename text not null,
  mime_type text not null default 'application/pdf',
  size_bytes integer not null default 0,
  file_bytes bytea not null,
  uploaded_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists idx_course_syllabus_pdfs_course
  on public.course_syllabus_pdfs (course_id, created_at desc);

-- Update Maharashtra HSC Class 12 fee only (₹24,000 -> ₹30,000).
-- All other course fees remain untouched.
update public.courses
set default_fee = 30000, updated_at = now()
where upper(code) = 'HSC-12'
  and coalesce(default_fee, 0) = 24000;
