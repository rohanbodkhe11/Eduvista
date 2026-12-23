import type { Pool } from 'pg';

export interface QuestionSchemaInfo {
  textCol: 'question_text' | 'stem';
  orderCol: 'option_order' | 'sort_order';
  hasQuizDescription: boolean;
  hasQuizInstructions: boolean;
  hasQuizIsPublished: boolean;
  hasQuizNegativeMarksCol: boolean;
  hasQuizTotalQuestions: boolean;
  hasQuizMaxMarks: boolean;
  hasQuizTotalMarks: boolean;
  hasQuizMarksPerQuestion: boolean;
  hasQuizMarksPerCorrect: boolean;
  hasQuizPassingMarks: boolean;
  hasQuizSubjectId: boolean;
  hasQuizCourseId: boolean;
  hasQuizSubjectName: boolean;
  hasQuizExamName: boolean;
  hasQuizStandard: boolean;
  hasQuizTargetClass: boolean;
  hasQuestionNumber: boolean;
  hasQuestionNegativeMarks: boolean;
  hasQuestionIsPublished: boolean;
}

export const SUBJECT_REQUIRED_MSG = 'Please select a subject before creating the examination.';
export const SUBJECT_INVALID_MSG = 'Selected subject is invalid. Please select a valid subject.';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ResolvedSubjectCourse {
  ok: true;
  subjectId: string;
  subjectName: string;
  courseId: string;
}

export interface ResolvedSubjectCourseError {
  ok: false;
  status: number;
  error: string;
}

export async function resolveValidSubjectAndCourse(
  pool: Pool,
  rawSubjectId: unknown,
  rawCourseId?: unknown
): Promise<ResolvedSubjectCourse | ResolvedSubjectCourseError> {
  const subjectIdStr = typeof rawSubjectId === 'string' ? rawSubjectId.trim() : '';
  if (!subjectIdStr) {
    return { ok: false, status: 400, error: SUBJECT_REQUIRED_MSG };
  }
  if (!UUID_REGEX.test(subjectIdStr)) {
    return { ok: false, status: 400, error: SUBJECT_INVALID_MSG };
  }

  const subjRes = await pool.query(
    `SELECT id, name, course_id, COALESCE(is_active, true) AS is_active
     FROM public.subjects
     WHERE id = $1
     LIMIT 1`,
    [subjectIdStr]
  );
  const subject = subjRes.rows[0];
  if (!subject || subject.is_active === false) {
    return { ok: false, status: 400, error: SUBJECT_INVALID_MSG };
  }

  const courseIdStr = typeof rawCourseId === 'string' ? rawCourseId.trim() : '';
  let resolvedCourseId = subject.course_id ? String(subject.course_id) : '';
  if (courseIdStr) {
    if (!UUID_REGEX.test(courseIdStr)) {
      return { ok: false, status: 400, error: 'Selected course is invalid. Please select a valid course.' };
    }
    const cRes = await pool.query(`SELECT id FROM public.courses WHERE id = $1 LIMIT 1`, [courseIdStr]);
    if (!cRes.rows[0]) {
      return { ok: false, status: 400, error: 'Selected course is invalid. Please select a valid course.' };
    }
    resolvedCourseId = String(cRes.rows[0].id);
  }

  if (!resolvedCourseId) {
    return { ok: false, status: 400, error: SUBJECT_INVALID_MSG };
  }

  return {
    ok: true,
    subjectId: String(subject.id),
    subjectName: String(subject.name),
    courseId: resolvedCourseId,
  };
}

export function mapQuizPgError(err: unknown): { status: number; error: string } | null {
  const e = err as { code?: string; column?: string; constraint?: string; message?: string };
  const code = e?.code;
  if (!code) return null;
  if (code === '23502') {
    if (e.column === 'subject_id' || String(e.message || '').includes('"subject_id"')) {
      return { status: 400, error: SUBJECT_REQUIRED_MSG };
    }
    if (e.column === 'course_id' || String(e.message || '').includes('"course_id"')) {
      return { status: 400, error: 'Please select a valid subject linked to a course before creating the examination.' };
    }
    return { status: 400, error: 'Required examination details are missing. Please check all required fields.' };
  }
  if (code === '23503') {
    const detail = `${e.constraint || ''} ${e.message || ''}`.toLowerCase();
    if (detail.includes('subject')) {
      return { status: 400, error: SUBJECT_INVALID_MSG };
    }
    if (detail.includes('course')) {
      return { status: 400, error: 'Selected course is invalid. Please select a valid course.' };
    }
    return { status: 400, error: 'One of the selected references no longer exists in the database.' };
  }
  if (code === '22P02') {
    return { status: 400, error: 'Invalid selection identifier provided. Please refresh and try again.' };
  }
  if (code === '23514') {
    return { status: 400, error: 'One or more examination settings are out of allowed range.' };
  }
  return null;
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
    hasQuizTotalQuestions: has('quizzes', 'total_questions'),
    hasQuizMaxMarks: has('quizzes', 'max_marks'),
    hasQuizTotalMarks: has('quizzes', 'total_marks'),
    hasQuizMarksPerQuestion: has('quizzes', 'marks_per_question'),
    hasQuizMarksPerCorrect: has('quizzes', 'marks_per_correct'),
    hasQuizPassingMarks: has('quizzes', 'passing_marks'),
    hasQuizSubjectId: has('quizzes', 'subject_id'),
    hasQuizCourseId: has('quizzes', 'course_id'),
    hasQuizSubjectName: has('quizzes', 'subject_name'),
    hasQuizExamName: has('quizzes', 'exam_name'),
    hasQuizStandard: has('quizzes', 'standard'),
    hasQuizTargetClass: has('quizzes', 'target_class'),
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

let qbImportSchemaPromise: Promise<void> | null = null;

export function ensureQuestionBankImportSchema(pool: Pool): Promise<void> {
  if (!qbImportSchemaPromise) {
    qbImportSchemaPromise = (async () => {
      await ensureQuizEngineSchema(pool);
      await pool.query(`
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
        )
      `);
      await pool.query(`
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
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS public.question_bank_source_blobs (
          source_pdf_id uuid PRIMARY KEY REFERENCES public.question_bank_sources(id) ON DELETE CASCADE,
          content_bytea bytea NOT NULL,
          mime_type text NOT NULL DEFAULT 'application/pdf',
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      // Allow standalone Question Bank rows (not yet tied to a specific quiz/course/subject)
      await pool.query(`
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
      `).catch((err) => {
        console.warn('[EduVista QB Import Schema] Could not relax NOT NULL on questions:', err?.message || err);
      });

      await pool.query(`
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
      `).catch((err) => {
        console.warn('[EduVista QB Import Schema] Could not update source_method check:', err?.message || err);
      });

      const alters = [
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS exam_name text`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS subject_name text`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS standard text`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS chapter_name text`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS chapter_number integer`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS source_pdf_id uuid REFERENCES public.question_bank_sources(id) ON DELETE SET NULL`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS original_question_number integer`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS difficulty_label text NOT NULL DEFAULT 'unclassified'`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS correct_option_label text`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS is_flagged boolean NOT NULL DEFAULT false`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS flag_reason text`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS reviewed_by_account_id uuid`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS reviewed_at timestamptz`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS import_fingerprint text`,
        `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS source_bank_question_id uuid REFERENCES public.questions(id) ON DELETE SET NULL`,
        `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS exam_name text`,
        `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS subject_name text`,
        `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS standard text`,
        `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS selected_chapters_json jsonb NOT NULL DEFAULT '[]'::jsonb`,
        `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS results_release_mode text NOT NULL DEFAULT 'after_end_time'`,
      ];
      for (const sql of alters) {
        await pool.query(sql).catch((err) => {
          console.warn('[EduVista QB Import Schema] Skipping alter:', err?.message || err);
        });
      }
      const idxs = [
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_questions_import_fingerprint_unique ON public.questions(import_fingerprint) WHERE import_fingerprint IS NOT NULL AND source_bank_question_id IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_questions_bank_lookup ON public.questions(exam_name, subject_name, standard, chapter_name, approval_status) WHERE source_bank_question_id IS NULL AND source_pdf_id IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_questions_source_pdf ON public.questions(source_pdf_id, chapter_number, original_question_number) WHERE source_bank_question_id IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_qb_sources_created ON public.question_bank_sources(created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_qb_batches_source_status ON public.question_bank_import_batches(source_pdf_id, status, batch_index)`,
      ];
      for (const sql of idxs) {
        await pool.query(sql).catch(() => {});
      }
      cachedInfo = null;
    })().catch((err) => {
      qbImportSchemaPromise = null;
      throw err;
    });
  }
  return qbImportSchemaPromise;
}

