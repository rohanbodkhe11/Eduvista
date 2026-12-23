-- ============================================================================
-- Migration 015: EduVista Exams & Tests + Central Question Bank Upgrade
-- Additive, idempotent, non-destructive.
-- Preserves all existing questions, PDF imports, quizzes, attempts & results.
-- ============================================================================

-- 1. Expand public.questions for full Central Question Bank metadata
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS question_code text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS source_page_number integer;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS has_diagram boolean NOT NULL DEFAULT false;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS diagram_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS verification_status text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS negative_marks numeric(5,2) NOT NULL DEFAULT 0.00;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS exam_category text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Backfill question_code and verification_status safely where null
UPDATE public.questions
SET question_code = 'QB-' || upper(substr(replace(id::text, '-', ''), 1, 8))
WHERE question_code IS NULL;

UPDATE public.questions
SET verification_status = CASE
  WHEN approval_status = 'approved' THEN 'verified'
  WHEN approval_status = 'rejected' THEN 'rejected'
  ELSE 'pending_review'
END
WHERE verification_status IS NULL;

-- Relax question_type and approval_status check constraints safely
DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.questions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%question_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.questions DROP CONSTRAINT %I', c_name);
  END LOOP;
  ALTER TABLE public.questions
    ADD CONSTRAINT questions_question_type_check
    CHECK (question_type IN ('single_mcq','multi_mcq','true_false','numerical','descriptive','fill_blank','assertion_reason'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.questions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%approval_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.questions DROP CONSTRAINT %I', c_name);
  END LOOP;
  ALTER TABLE public.questions
    ADD CONSTRAINT questions_approval_status_check
    CHECK (approval_status IN ('draft','pending_review','approved','rejected','archived'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. Expand public.question_bank_sources with real extraction metrics
ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS questions_with_diagrams integer NOT NULL DEFAULT 0;
ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS questions_without_diagrams integer NOT NULL DEFAULT 0;
ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS missing_answer_keys integer NOT NULL DEFAULT 0;
ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS failed_questions integer NOT NULL DEFAULT 0;
ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS chapter_name text;
ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'pending_review';

DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.question_bank_sources'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.question_bank_sources DROP CONSTRAINT %I', c_name);
  END LOOP;
  ALTER TABLE public.question_bank_sources
    ADD CONSTRAINT question_bank_sources_status_check
    CHECK (status IN ('uploaded','queued','processing','partial','partially_completed','review_required','completed','failed'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 3. Question image/diagram assets (supports multiple diagrams per question + option images)
CREATE TABLE IF NOT EXISTS public.question_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  option_id uuid REFERENCES public.question_options(id) ON DELETE SET NULL,
  source_pdf_id uuid REFERENCES public.question_bank_sources(id) ON DELETE SET NULL,
  storage_bucket text,
  storage_path text,
  original_filename text NOT NULL DEFAULT 'diagram.png',
  mime_type text NOT NULL DEFAULT 'image/png',
  size_bytes bigint NOT NULL DEFAULT 0,
  asset_type text NOT NULL DEFAULT 'diagram'
    CHECK (asset_type IN ('diagram','page_crop','option_image','manual_upload')),
  page_number integer,
  display_order integer NOT NULL DEFAULT 0,
  caption text,
  width integer,
  height integer,
  uploaded_by_account_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Fallback bytea storage when Supabase Storage service role key is not configured
CREATE TABLE IF NOT EXISTS public.question_asset_blobs (
  asset_id uuid PRIMARY KEY REFERENCES public.question_assets(id) ON DELETE CASCADE,
  content_bytea bytea NOT NULL,
  mime_type text NOT NULL DEFAULT 'image/png',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Per-page extraction metadata for durable hybrid PDF imports
CREATE TABLE IF NOT EXISTS public.question_import_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_pdf_id uuid NOT NULL REFERENCES public.question_bank_sources(id) ON DELETE CASCADE,
  page_number integer NOT NULL,
  extracted_text text,
  char_count integer NOT NULL DEFAULT 0,
  has_images boolean NOT NULL DEFAULT false,
  image_count integer NOT NULL DEFAULT 0,
  ocr_used boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','extracted','needs_review','failed')),
  error_message text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_pdf_id, page_number)
);

-- 5. Exam-to-Question-Bank join table (NO duplication of master questions!)
CREATE TABLE IF NOT EXISTS public.exam_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  question_order integer NOT NULL DEFAULT 1,
  marks_override numeric(5,2),
  negative_marks_override numeric(5,2),
  section_label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exam_id, question_id)
);

-- 6. Extend public.quizzes for full Exam lifecycle
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false;
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS passing_marks numeric(6,2);
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS show_leaderboard boolean NOT NULL DEFAULT true;
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS anonymize_leaderboard boolean NOT NULL DEFAULT false;
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS uses_question_bank_refs boolean NOT NULL DEFAULT false;

DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.quizzes'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.quizzes DROP CONSTRAINT %I', c_name);
  END LOOP;
  ALTER TABLE public.quizzes
    ADD CONSTRAINT quizzes_status_check
    CHECK (status IN ('draft','scheduled','published','live','completed','closed','archived'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 7. Extend public.quiz_assignments (kept separate from Central Question Bank)
ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS student_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];
ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS academic_year_id uuid;
ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS class_standard text;
ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS assignment_status text NOT NULL DEFAULT 'active';
ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS assigned_at timestamptz NOT NULL DEFAULT now();

-- 8. Performance indexes
CREATE INDEX IF NOT EXISTS idx_questions_qb_filters
  ON public.questions(exam_name, subject_name, chapter_name, approval_status, is_archived, has_diagram)
  WHERE source_bank_question_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_questions_code
  ON public.questions(question_code)
  WHERE question_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_question_assets_q_order
  ON public.question_assets(question_id, display_order);
CREATE INDEX IF NOT EXISTS idx_question_assets_option
  ON public.question_assets(option_id)
  WHERE option_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_question_import_pages_src
  ON public.question_import_pages(source_pdf_id, page_number);
CREATE INDEX IF NOT EXISTS idx_exam_questions_exam_order
  ON public.exam_questions(exam_id, question_order);
CREATE INDEX IF NOT EXISTS idx_exam_questions_question
  ON public.exam_questions(question_id);

-- 9. Deny-by-default RLS on all new tables (all access mediated through server RBAC)
ALTER TABLE public.question_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_asset_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_import_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_questions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS question_assets_deny_all ON public.question_assets;
CREATE POLICY question_assets_deny_all ON public.question_assets FOR ALL USING (false);

DROP POLICY IF EXISTS question_asset_blobs_deny_all ON public.question_asset_blobs;
CREATE POLICY question_asset_blobs_deny_all ON public.question_asset_blobs FOR ALL USING (false);

DROP POLICY IF EXISTS question_import_pages_deny_all ON public.question_import_pages;
CREATE POLICY question_import_pages_deny_all ON public.question_import_pages FOR ALL USING (false);

DROP POLICY IF EXISTS exam_questions_deny_all ON public.exam_questions;
CREATE POLICY exam_questions_deny_all ON public.exam_questions FOR ALL USING (false);
