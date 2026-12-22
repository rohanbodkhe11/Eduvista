-- 010_question_bank_pdf_import.sql
-- Production-ready PDF Question Bank Import system extending existing EduVista tables.
-- Idempotent: safe to run multiple times on existing Supabase PostgreSQL databases.
-- Preserves existing questions, question_options, answer_keys, quizzes, quiz_attempts, quiz_results.

-- 1. Source PDF tracking & durable import job table
CREATE TABLE IF NOT EXISTS public.question_bank_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content_hash text NOT NULL UNIQUE,
  filename text NOT NULL,
  mime_type text NOT NULL DEFAULT 'application/pdf',
  size_bytes bigint NOT NULL DEFAULT 0,
  total_pages integer NOT NULL DEFAULT 1,
  storage_bucket text,
  storage_path text,
  blob_material_id uuid,
  exam_name text NOT NULL DEFAULT 'MHT-CET',
  subject_name text NOT NULL DEFAULT 'Physics',
  standard text NOT NULL DEFAULT '12',
  parser_format text NOT NULL DEFAULT 'chapter_key',
  extraction_method text NOT NULL DEFAULT 'pdfjs_deterministic',
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'partial', 'completed', 'failed')),
  total_chapters integer NOT NULL DEFAULT 0,
  total_detected integer NOT NULL DEFAULT 0,
  total_imported integer NOT NULL DEFAULT 0,
  total_duplicates integer NOT NULL DEFAULT 0,
  total_flagged integer NOT NULL DEFAULT 0,
  total_batches integer NOT NULL DEFAULT 0,
  completed_batches integer NOT NULL DEFAULT 0,
  failed_batches integer NOT NULL DEFAULT 0,
  progress_percent integer NOT NULL DEFAULT 0,
  warnings_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_error text,
  uploaded_by_account_id uuid,
  institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Durable per-chapter import batches (supports resume across refresh & retry failed batches)
CREATE TABLE IF NOT EXISTS public.question_bank_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_pdf_id uuid NOT NULL REFERENCES public.question_bank_sources(id) ON DELETE CASCADE,
  batch_index integer NOT NULL,
  chapter_number integer,
  chapter_name text NOT NULL,
  subject_name text NOT NULL,
  standard text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  payload_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_questions integer NOT NULL DEFAULT 0,
  inserted_count integer NOT NULL DEFAULT 0,
  duplicate_count integer NOT NULL DEFAULT 0,
  flagged_count integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  error_message text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_pdf_id, batch_index)
);

-- 3. Extend existing questions table (non-destructive, preserves legacy enum & answer_keys relation)
-- Allow standalone reusable Question Bank MCQs not yet attached to a specific quiz/course/subject
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions' AND column_name = 'quiz_id' AND is_nullable = 'NO') THEN
    ALTER TABLE public.questions ALTER COLUMN quiz_id DROP NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions' AND column_name = 'course_id' AND is_nullable = 'NO') THEN
    ALTER TABLE public.questions ALTER COLUMN course_id DROP NOT NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions' AND column_name = 'subject_id' AND is_nullable = 'NO') THEN
    ALTER TABLE public.questions ALTER COLUMN subject_id DROP NOT NULL;
  END IF;
END $$;

DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.questions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%source_method%'
  LOOP
    EXECUTE format('ALTER TABLE public.questions DROP CONSTRAINT %I', c_name);
  END LOOP;
  ALTER TABLE public.questions
    ADD CONSTRAINT questions_source_method_check
    CHECK (source_method IN ('manual', 'ai_pdf', 'ai_text', 'ai_topic', 'imported', 'pdf_import', 'question_bank'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS exam_name text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS subject_name text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS standard text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS chapter_name text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS chapter_number integer;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS source_pdf_id uuid REFERENCES public.question_bank_sources(id) ON DELETE SET NULL;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS original_question_number integer;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS difficulty_label text NOT NULL DEFAULT 'unclassified';
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS correct_option_label text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS is_flagged boolean NOT NULL DEFAULT false;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS flag_reason text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS reviewed_by_account_id uuid;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS import_fingerprint text;
ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS source_bank_question_id uuid REFERENCES public.questions(id) ON DELETE SET NULL;

-- Ensure difficulty_label accepts only valid labels
DO $$
BEGIN
  ALTER TABLE public.questions
    DROP CONSTRAINT IF EXISTS questions_difficulty_label_check;
  ALTER TABLE public.questions
    ADD CONSTRAINT questions_difficulty_label_check
    CHECK (difficulty_label IN ('unclassified', 'easy', 'medium', 'hard'));
EXCEPTION WHEN others THEN NULL;
END $$;

-- Ensure correct_option_label accepts A/B/C/D or NULL (never assume missing answer)
DO $$
BEGIN
  ALTER TABLE public.questions
    DROP CONSTRAINT IF EXISTS questions_correct_option_label_check;
  ALTER TABLE public.questions
    ADD CONSTRAINT questions_correct_option_label_check
    CHECK (correct_option_label IS NULL OR correct_option_label IN ('A', 'B', 'C', 'D'));
EXCEPTION WHEN others THEN NULL;
END $$;

-- 4. Optional PDF blob fallback when SUPABASE_SERVICE_ROLE_KEY Storage is not configured
CREATE TABLE IF NOT EXISTS public.question_bank_source_blobs (
  source_pdf_id uuid PRIMARY KEY REFERENCES public.question_bank_sources(id) ON DELETE CASCADE,
  content_bytea bytea NOT NULL,
  mime_type text NOT NULL DEFAULT 'application/pdf',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Indexes & duplicate prevention
CREATE UNIQUE INDEX IF NOT EXISTS idx_questions_import_fingerprint_unique
  ON public.questions(import_fingerprint)
  WHERE import_fingerprint IS NOT NULL AND source_bank_question_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_questions_bank_lookup
  ON public.questions(exam_name, subject_name, standard, chapter_name, approval_status)
  WHERE source_bank_question_id IS NULL AND source_pdf_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_questions_source_pdf
  ON public.questions(source_pdf_id, chapter_number, original_question_number)
  WHERE source_bank_question_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_qb_sources_created
  ON public.question_bank_sources(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_qb_batches_source_status
  ON public.question_bank_import_batches(source_pdf_id, status, batch_index);

-- 6. Extend quizzes for chapter-wise quiz metadata & result release timing
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS exam_name text;
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS subject_name text;
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS standard text;
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS selected_chapters_json jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS results_release_mode text NOT NULL DEFAULT 'after_end_time';

-- 7. Strict Row Level Security (RLS)
-- Server-side Node/Express connects via privileged pool; RLS defends direct PostgREST access.
ALTER TABLE public.question_bank_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_bank_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_bank_source_blobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS qb_sources_deny_anon ON public.question_bank_sources;
CREATE POLICY qb_sources_deny_anon ON public.question_bank_sources
  FOR ALL TO anon USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS qb_batches_deny_anon ON public.question_bank_import_batches;
CREATE POLICY qb_batches_deny_anon ON public.question_bank_import_batches
  FOR ALL TO anon USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS qb_blobs_deny_anon ON public.question_bank_source_blobs;
CREATE POLICY qb_blobs_deny_anon ON public.question_bank_source_blobs
  FOR ALL TO anon USING (false) WITH CHECK (false);

-- Ensure authenticated users cannot mutate answer keys directly via client PostgREST
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'answer_keys') THEN
    ALTER TABLE public.answer_keys ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS answer_keys_deny_anon ON public.answer_keys;
    CREATE POLICY answer_keys_deny_anon ON public.answer_keys
      FOR ALL TO anon USING (false) WITH CHECK (false);
  END IF;
END $$;
