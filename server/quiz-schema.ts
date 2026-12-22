import type { Pool } from 'pg';

export interface QuestionSchemaInfo {
  textCol: 'question_text' | 'stem';
  orderCol: 'option_order' | 'sort_order';
  hasQuizDescription: boolean;
  hasQuizInstructions: boolean;
  hasQuizIsPublished: boolean;
  hasQuizNegativeMarksCol: boolean;
  hasQuestionNumber: boolean;
  hasQuestionNegativeMarks: boolean;
  hasQuestionIsPublished: boolean;
}

let schemaReadyPromise: Promise<void> | null = null;
let cachedInfo: QuestionSchemaInfo | null = null;

export async function getQuizSchemaInfo(pool: Pool): Promise<QuestionSchemaInfo> {
  if (cachedInfo) return cachedInfo;
  const res = await pool.query(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('questions', 'question_options', 'quizzes')
  `);
  const has = (t: string, c: string) => res.rows.some((r) => r.table_name === t && r.column_name === c);
  cachedInfo = {
    textCol: has('questions', 'question_text') ? 'question_text' : 'stem',
    orderCol: has('question_options', 'option_order') ? 'option_order' : 'sort_order',
    hasQuizDescription: has('quizzes', 'description'),
    hasQuizInstructions: has('quizzes', 'instructions'),
    hasQuizIsPublished: has('quizzes', 'is_published'),
    hasQuizNegativeMarksCol: has('quizzes', 'negative_marks_per_wrong'),
    hasQuestionNumber: has('questions', 'question_number'),
    hasQuestionNegativeMarks: has('questions', 'negative_marks'),
    hasQuestionIsPublished: has('questions', 'is_published'),
  };
  return cachedInfo;
}

export function ensureQuizEngineSchema(pool: Pool): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = runIdempotentMigrations(pool).catch((err) => {
      // Allow retry on transient DB error
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

async function runIdempotentMigrations(pool: Pool): Promise<void> {
  // 1. Reusable PDF extraction cache table (metadata + extracted text, NO PDF blobs)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.quiz_extracted_documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      content_hash text NOT NULL UNIQUE,
      filename text NOT NULL,
      storage_bucket text,
      storage_path text,
      size_bytes bigint NOT NULL DEFAULT 0,
      total_pages integer NOT NULL DEFAULT 1,
      pages_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      is_scanned boolean NOT NULL DEFAULT false,
      ocr_used boolean NOT NULL DEFAULT false,
      uploaded_by uuid,
      uploaded_by_account_id uuid,
      institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // 2. Extend quiz_generation_jobs cleanly for durable batch execution
  const jobAlters = [
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS quiz_id uuid REFERENCES public.quizzes(id) ON DELETE SET NULL`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS idempotency_key text`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS created_by_account_id uuid`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS title text`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS exam_category text NOT NULL DEFAULT 'MHT-CET'`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS target_class text`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS subtopic text`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'English'`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS custom_instructions text`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS question_type text NOT NULL DEFAULT 'single_mcq'`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS marks_per_correct numeric(5,2) NOT NULL DEFAULT 1.00`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS negative_marking boolean NOT NULL DEFAULT false`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS negative_marks numeric(5,2) NOT NULL DEFAULT 0.00`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS unanswered_marks numeric(5,2) NOT NULL DEFAULT 0.00`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS is_timed boolean NOT NULL DEFAULT true`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS duration_minutes integer NOT NULL DEFAULT 30`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS available_from timestamptz`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS available_until timestamptz`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS source_document_id uuid REFERENCES public.quiz_extracted_documents(id) ON DELETE SET NULL`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS source_document_hash text`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS source_text text`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS selected_pages text`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS batch_size integer NOT NULL DEFAULT 5`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS total_batches integer NOT NULL DEFAULT 1`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS completed_batches integer NOT NULL DEFAULT 0`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS failed_batches integer NOT NULL DEFAULT 0`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS progress_percent integer NOT NULL DEFAULT 0`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS batches_json jsonb NOT NULL DEFAULT '[]'::jsonb`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS insufficient_content boolean NOT NULL DEFAULT false`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS warnings_json jsonb NOT NULL DEFAULT '[]'::jsonb`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS started_at timestamptz`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS completed_at timestamptz`,
    `ALTER TABLE public.quiz_generation_jobs ADD COLUMN IF NOT EXISTS last_error text`,
  ];

  // Expand status check constraint on quiz_generation_jobs
  await pool.query(`
    DO $$
    DECLARE
      c_name text;
    BEGIN
      FOR c_name IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.quiz_generation_jobs'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%status%'
      LOOP
        EXECUTE format('ALTER TABLE public.quiz_generation_jobs DROP CONSTRAINT %I', c_name);
      END LOOP;
      ALTER TABLE public.quiz_generation_jobs
        ADD CONSTRAINT quiz_generation_jobs_status_check
        CHECK (status IN ('pending','queued','processing','partial','review_required','completed','approved','failed','cancelled'));
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;
  `);

  const quizAlters = [
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS exam_category text NOT NULL DEFAULT 'General Practice'`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS target_class text`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS chapter_name text`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS topic text`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'English'`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'assessment'`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS is_timed boolean NOT NULL DEFAULT true`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS marks_per_correct numeric(5,2) NOT NULL DEFAULT 1.00`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS unanswered_marks numeric(5,2) NOT NULL DEFAULT 0.00`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 1`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS randomize_questions boolean NOT NULL DEFAULT false`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS randomize_options boolean NOT NULL DEFAULT false`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS show_answers_after_submit boolean NOT NULL DEFAULT true`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS show_explanations_after_submit boolean NOT NULL DEFAULT true`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS created_by_account_id uuid`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS generation_job_id uuid REFERENCES public.quiz_generation_jobs(id) ON DELETE SET NULL`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS completed_at timestamptz`,
    `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS negative_marks_per_wrong numeric(5,2) NOT NULL DEFAULT 0.00`,
  ];

  const questionAlters = [
    `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS topic text`,
    `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'English'`,
    `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS correct_answer_text text`,
    `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS generation_batch_index integer`,
    `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS fingerprint_hash text`,
    `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS created_by_account_id uuid`,
    `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS is_ai_generated boolean NOT NULL DEFAULT false`,
  ];

  const attemptAlters = [
    `ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS question_order_json jsonb`,
    `ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS option_orders_json jsonb`,
    `ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'assessment'`,
    `ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS is_untimed boolean NOT NULL DEFAULT false`,
    `ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS last_activity_at timestamptz NOT NULL DEFAULT now()`,
  ];

  const resultAlters = [
    `ALTER TABLE public.quiz_results ADD COLUMN IF NOT EXISTS question_breakdown_json jsonb NOT NULL DEFAULT '[]'::jsonb`,
  ];

  for (const sql of [...jobAlters, ...quizAlters, ...questionAlters, ...attemptAlters, ...resultAlters]) {
    await pool.query(sql).catch((err) => {
      console.warn('[EduVista Quiz Schema] Skipping alter:', err?.message || err);
    });
  }

  // 3. Quiz assignments table (synced with quiz_institutes & quiz_batches)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.quiz_assignments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      quiz_id uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
      institute_id uuid NOT NULL REFERENCES public.institutes(id) ON DELETE CASCADE,
      course_id uuid REFERENCES public.courses(id) ON DELETE SET NULL,
      batch_id uuid REFERENCES public.batches(id) ON DELETE SET NULL,
      target_class text,
      available_from timestamptz,
      deadline_at timestamptz,
      assigned_by_account_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // 4. Performance indexes
  const indexes = [
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_quiz_gen_jobs_idempotency ON public.quiz_generation_jobs(idempotency_key) WHERE idempotency_key IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_quiz_gen_jobs_status_created ON public.quiz_generation_jobs(status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_quiz_gen_jobs_account ON public.quiz_generation_jobs(created_by_account_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_quizzes_status_created ON public.quizzes(status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_quizzes_creator ON public.quizzes(created_by_account_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_questions_quiz_id ON public.questions(quiz_id)`,
    `CREATE INDEX IF NOT EXISTS idx_questions_job_batch ON public.questions(generation_job_id, generation_batch_index)`,
    `CREATE INDEX IF NOT EXISTS idx_questions_fingerprint ON public.questions(fingerprint_hash)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_quiz_assignments_unique ON public.quiz_assignments(quiz_id, institute_id, coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid))`,
    `CREATE INDEX IF NOT EXISTS idx_quiz_assignments_inst ON public.quiz_assignments(institute_id, quiz_id)`,
    `CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz_student ON public.quiz_attempts(quiz_id, student_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_quiz_results_quiz_inst ON public.quiz_results(quiz_id, institute_id, marks_obtained DESC)`,
  ];
  for (const sql of indexes) {
    await pool.query(sql).catch(() => {});
  }

  // Invalidate cached schema info so new columns are visible immediately
  cachedInfo = null;
}
