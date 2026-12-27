import type { Pool } from 'pg';
import { clearQuizSchemaCache, ensureQuestionBankImportSchema } from './quiz-schema.js';
import { clearChapterLinkCache } from './chapter-link.js';
import { sanitizePgError } from './pg.js';

let examsSchemaPromise: Promise<void> | null = null;

/**
 * Idempotent runtime schema bootstrap for the Exams & Tests + Central Question Bank upgrade.
 * Mirrors supabase/migrations/015_exams_tests_question_bank_upgrade.sql safely.
 * Strictly additive — preserves all existing questions, PDF imports, quizzes, attempts, and results.
 */
export function ensureExamsTestsSchema(pool: Pool): Promise<void> {
  if (!examsSchemaPromise) {
    examsSchemaPromise = runExamsSchemaSteps(pool).catch((err) => {
      examsSchemaPromise = null;
      throw err;
    });
  }
  return examsSchemaPromise;
}

async function safeQuery(pool: Pool, label: string, sql: string): Promise<void> {
  try {
    await pool.query(sql);
  } catch (err) {
    console.warn(`[EduVista Exams Schema] Step "${label}" skipped:`, JSON.stringify({ message: sanitizePgError(err) }));
  }
}

async function runExamsSchemaSteps(pool: Pool): Promise<void> {
  await ensureQuestionBankImportSchema(pool);

  // 1. Expand public.questions
  const questionAlters: Array<[string, string]> = [
    ['q_code', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS question_code text`],
    ['q_page', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS source_page_number integer`],
    ['q_has_diag', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS has_diagram boolean NOT NULL DEFAULT false`],
    ['q_diag_cnt', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS diagram_count integer NOT NULL DEFAULT 0`],
    ['q_archived', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false`],
    ['q_archived_at', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS archived_at timestamptz`],
    ['q_ver_status', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS verification_status text`],
    ['q_neg_marks', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS negative_marks numeric(5,2) NOT NULL DEFAULT 0.00`],
    ['q_exam_cat', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS exam_category text`],
    ['q_inst_id', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL`],
    ['q_course_id', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS course_id uuid REFERENCES public.courses(id) ON DELETE SET NULL`],
    ['q_updated_at', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`],
  ];
  for (const [label, sql] of questionAlters) {
    await safeQuery(pool, label, sql);
  }

  await safeQuery(
    pool,
    'q_backfill_code',
    `UPDATE public.questions SET question_code = 'QB-' || upper(substr(replace(id::text, '-', ''), 1, 8)) WHERE question_code IS NULL`
  );
  await safeQuery(
    pool,
    'q_backfill_ver',
    `UPDATE public.questions SET verification_status = CASE WHEN approval_status = 'approved' THEN 'verified' WHEN approval_status = 'rejected' THEN 'rejected' ELSE 'pending_review' END WHERE verification_status IS NULL`
  );

  await safeQuery(
    pool,
    'q_type_check',
    `DO $$
     DECLARE c_name text;
     BEGIN
       FOR c_name IN
         SELECT conname FROM pg_constraint
         WHERE conrelid = 'public.questions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%question_type%'
       LOOP
         EXECUTE format('ALTER TABLE public.questions DROP CONSTRAINT %I', c_name);
       END LOOP;
       ALTER TABLE public.questions
         ADD CONSTRAINT questions_question_type_check
         CHECK (question_type IN ('single_mcq','multi_mcq','true_false','numerical','descriptive','fill_blank','assertion_reason'));
     EXCEPTION WHEN duplicate_object THEN NULL;
     END $$;`
  );

  await safeQuery(
    pool,
    'q_status_check',
    `DO $$
     DECLARE c_name text;
     BEGIN
       FOR c_name IN
         SELECT conname FROM pg_constraint
         WHERE conrelid = 'public.questions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%approval_status%'
       LOOP
         EXECUTE format('ALTER TABLE public.questions DROP CONSTRAINT %I', c_name);
       END LOOP;
       ALTER TABLE public.questions
         ADD CONSTRAINT questions_approval_status_check
         CHECK (approval_status IN ('draft','pending_review','approved','rejected','archived'));
     EXCEPTION WHEN duplicate_object THEN NULL;
     END $$;`
  );

  // 2. Expand public.question_bank_sources
  const srcAlters: Array<[string, string]> = [
    ['src_with_diag', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS questions_with_diagrams integer NOT NULL DEFAULT 0`],
    ['src_no_diag', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS questions_without_diagrams integer NOT NULL DEFAULT 0`],
    ['src_miss_key', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS missing_answer_keys integer NOT NULL DEFAULT 0`],
    ['src_fail_q', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS failed_questions integer NOT NULL DEFAULT 0`],
    ['src_chapter', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS chapter_name text`],
    ['src_review', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'pending_review'`],
  ];
  for (const [label, sql] of srcAlters) {
    await safeQuery(pool, label, sql);
  }
  await safeQuery(
    pool,
    'src_status_check',
    `DO $$
     DECLARE c_name text;
     BEGIN
       FOR c_name IN
         SELECT conname FROM pg_constraint
         WHERE conrelid = 'public.question_bank_sources'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%status%'
       LOOP
         EXECUTE format('ALTER TABLE public.question_bank_sources DROP CONSTRAINT %I', c_name);
       END LOOP;
       ALTER TABLE public.question_bank_sources
         ADD CONSTRAINT question_bank_sources_status_check
         CHECK (status IN ('uploaded','queued','processing','partial','partially_completed','review_required','completed','failed'));
     EXCEPTION WHEN duplicate_object THEN NULL;
     END $$;`
  );

  // 3. New tables
  await pool.query(`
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
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.question_asset_blobs (
      asset_id uuid PRIMARY KEY REFERENCES public.question_assets(id) ON DELETE CASCADE,
      content_bytea bytea NOT NULL,
      mime_type text NOT NULL DEFAULT 'image/png',
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await pool.query(`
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
    )
  `);

  await pool.query(`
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
    )
  `);

  // 4. Expand quizzes & quiz_assignments
  const quizAlters: Array<[string, string]> = [
    ['qz_archived', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false`],
    ['qz_archived_at', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS archived_at timestamptz`],
    ['qz_passing', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS passing_marks numeric(6,2)`],
    ['qz_show_lb', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS show_leaderboard boolean NOT NULL DEFAULT true`],
    ['qz_anon_lb', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS anonymize_leaderboard boolean NOT NULL DEFAULT false`],
    ['qz_uses_refs', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS uses_question_bank_refs boolean NOT NULL DEFAULT false`],
    ['qa_students', `ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS student_ids uuid[] NOT NULL DEFAULT '{}'::uuid[]`],
    ['qa_acad_yr', `ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS academic_year_id uuid`],
    ['qa_class_std', `ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS class_standard text`],
    ['qa_status', `ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS assignment_status text NOT NULL DEFAULT 'active'`],
    ['qa_assigned_at', `ALTER TABLE public.quiz_assignments ADD COLUMN IF NOT EXISTS assigned_at timestamptz NOT NULL DEFAULT now()`],
    // Strict Exam Mode security policy columns (DEFAULT false so pre-existing published exams are NOT silently altered)
    ['qz_strict_mode', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS strict_mode boolean NOT NULL DEFAULT false`],
    ['qz_req_fs', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS require_fullscreen boolean NOT NULL DEFAULT false`],
    ['qz_max_warn', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS max_tab_warnings integer NOT NULL DEFAULT 3`],
    ['qz_auto_sub_warn', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS auto_submit_on_max_warnings boolean NOT NULL DEFAULT true`],
    ['qz_allow_mob_sub', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS allow_mobile_auto_submit boolean NOT NULL DEFAULT false`],
    ['qz_dis_copy', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS disable_copy_paste boolean NOT NULL DEFAULT false`],
    ['qz_dis_ctx', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS disable_context_menu boolean NOT NULL DEFAULT false`],
    ['qz_watermark', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS enable_watermark boolean NOT NULL DEFAULT false`],
    ['qz_activity_mon', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS enable_activity_monitoring boolean NOT NULL DEFAULT false`],
    ['qz_mock_pattern', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS mock_pattern text`],
    ['qz_lb_rank_metric', `ALTER TABLE public.quizzes ADD COLUMN IF NOT EXISTS leaderboard_rank_metric text NOT NULL DEFAULT 'first_attempt'`],
    // Attempt tracking columns for strict exam mode
    ['att_rules_ack', `ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS rules_accepted_at timestamptz`],
    ['att_violations', `ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS violation_count integer NOT NULL DEFAULT 0`],
    ['att_sub_reason', `ALTER TABLE public.quiz_attempts ADD COLUMN IF NOT EXISTS submission_reason text NOT NULL DEFAULT 'manual'`],
    // Student Chapterwise Practice publishing & visibility controls on Central Question Bank (zero duplication)
    ['q_prac_pub', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS practice_published boolean NOT NULL DEFAULT false`],
    ['q_prac_pub_at', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS practice_published_at timestamptz`],
    ['q_prac_insts', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS practice_institute_ids uuid[] NOT NULL DEFAULT '{}'::uuid[]`],
    ['q_prac_courses', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS practice_course_ids uuid[] NOT NULL DEFAULT '{}'::uuid[]`],
    ['q_prac_batches', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS practice_batch_ids uuid[] NOT NULL DEFAULT '{}'::uuid[]`],
    ['q_prac_classes', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS practice_class_standards text[] NOT NULL DEFAULT '{}'::text[]`],
  ];
  for (const [label, sql] of quizAlters) {
    await safeQuery(pool, label, sql);
  }

  // Practice visibility & marking policy rules (controlled by Class Owner / Teachers)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.practice_visibility_rules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      institute_id uuid REFERENCES public.institutes(id) ON DELETE CASCADE,
      exam_name text NOT NULL,
      subject_name text,
      course_id uuid REFERENCES public.courses(id) ON DELETE SET NULL,
      class_standard text,
      batch_id uuid REFERENCES public.batches(id) ON DELETE SET NULL,
      is_enabled boolean NOT NULL DEFAULT true,
      default_duration_minutes integer,
      negative_marking_enabled boolean NOT NULL DEFAULT false,
      negative_marks_per_wrong numeric(5,2) NOT NULL DEFAULT 0.00,
      show_pass_fail boolean NOT NULL DEFAULT false,
      passing_percentage numeric(5,2),
      updated_by_account_id uuid,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // Student Chapterwise Practice Attempts (reuses Question Bank IDs without duplication)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.student_practice_attempts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      student_id uuid NOT NULL,
      institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL,
      exam_name text NOT NULL,
      subject_name text NOT NULL,
      subject_id uuid,
      chapter_name text NOT NULL,
      chapter_id uuid,
      difficulty text NOT NULL DEFAULT 'mixed'
        CHECK (difficulty IN ('easy','medium','hard','mixed')),
      practice_mode text NOT NULL DEFAULT 'all'
        CHECK (practice_mode IN ('all','unanswered')),
      question_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      option_orders_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      answers_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      total_questions integer NOT NULL DEFAULT 0,
      answered_count integer NOT NULL DEFAULT 0,
      correct_count integer NOT NULL DEFAULT 0,
      incorrect_count integer NOT NULL DEFAULT 0,
      unanswered_count integer NOT NULL DEFAULT 0,
      marks_obtained numeric(8,2) NOT NULL DEFAULT 0.00,
      total_marks numeric(8,2) NOT NULL DEFAULT 0.00,
      percentage numeric(6,2) NOT NULL DEFAULT 0.00,
      accuracy numeric(6,2) NOT NULL DEFAULT 0.00,
      is_timed boolean NOT NULL DEFAULT false,
      duration_minutes integer,
      negative_marking_enabled boolean NOT NULL DEFAULT false,
      negative_marks_per_wrong numeric(5,2) NOT NULL DEFAULT 0.00,
      show_pass_fail boolean NOT NULL DEFAULT false,
      passing_percentage numeric(5,2),
      passed boolean,
      time_taken_seconds integer NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'in_progress'
        CHECK (status IN ('in_progress','submitted','abandoned')),
      started_at timestamptz NOT NULL DEFAULT now(),
      server_deadline_at timestamptz,
      submitted_at timestamptz,
      last_activity_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // Fast per-student per-question practice history for "unanswered only" & progress tracking
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.student_practice_question_history (
      student_id uuid NOT NULL,
      question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
      attempt_count integer NOT NULL DEFAULT 1,
      correct_count integer NOT NULL DEFAULT 0,
      last_is_correct boolean NOT NULL DEFAULT false,
      last_attempt_id uuid REFERENCES public.student_practice_attempts(id) ON DELETE SET NULL,
      last_attempted_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (student_id, question_id)
    )
  `);

  // Durable resumable bulk-publishing progress table (preserves Question Bank rows cleanly)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.practice_publish_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_by_account_id uuid NOT NULL,
      institute_id uuid REFERENCES public.institutes(id) ON DELETE SET NULL,
      mode text NOT NULL
        CHECK (mode IN ('all_chapters','selected_chapters','selected_subjects','only_unpublished','retry_failed')),
      scope_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','running','completed','completed_with_errors','paused','failed')),
      total_questions integer NOT NULL DEFAULT 0,
      cursor_index integer NOT NULL DEFAULT 0,
      processed_count integer NOT NULL DEFAULT 0,
      published_count integer NOT NULL DEFAULT 0,
      skipped_count integer NOT NULL DEFAULT 0,
      failed_count integer NOT NULL DEFAULT 0,
      current_exam text,
      current_subject text,
      current_chapter text,
      target_question_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      published_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      skipped_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      failed_items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      error_message text,
      started_at timestamptz,
      completed_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // Server-authoritative exam activity monitoring log
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.exam_activity_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      quiz_id uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
      attempt_id uuid NOT NULL REFERENCES public.quiz_attempts(id) ON DELETE CASCADE,
      student_id uuid NOT NULL,
      institute_id uuid,
      event_type text NOT NULL
        CHECK (event_type IN (
          'exam_started',
          'exam_resumed',
          'fullscreen_entered',
          'fullscreen_exited',
          'fullscreen_denied',
          'tab_hidden',
          'window_blur',
          'tab_returned',
          'page_hide',
          'copy_attempt',
          'cut_attempt',
          'paste_attempt',
          'context_menu_attempt',
          'print_attempt',
          'before_print_attempt',
          'save_attempt',
          'devtools_signal',
          'display_capture_signal',
          'screenshot_detected',
          'screen_recording_detected',
          'app_backgrounded',
          'multi_window_entered',
          'back_navigation_attempt',
          'orientation_change',
          'native_security_enabled',
          'native_security_unavailable',
          'exam_auto_submitted',
          'exam_completed'
        )),
      is_violation boolean NOT NULL DEFAULT false,
      violation_count integer NOT NULL DEFAULT 0,
      warning_number integer,
      warning_count integer NOT NULL DEFAULT 0,
      examination_id uuid,
      device_type text NOT NULL DEFAULT 'unknown',
      browser text NOT NULL DEFAULT 'unknown',
      os_name text NOT NULL DEFAULT 'unknown',
      protection_level text NOT NULL DEFAULT 'desktop_browser',
      event_timestamp timestamptz NOT NULL DEFAULT now(),
      submission_reason text,
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const ealAlters: Array<[string, string]> = [
    ['eal_exam_id', `ALTER TABLE public.exam_activity_logs ADD COLUMN IF NOT EXISTS examination_id uuid`],
    ['eal_device_type', `ALTER TABLE public.exam_activity_logs ADD COLUMN IF NOT EXISTS device_type text NOT NULL DEFAULT 'unknown'`],
    ['eal_browser', `ALTER TABLE public.exam_activity_logs ADD COLUMN IF NOT EXISTS browser text NOT NULL DEFAULT 'unknown'`],
    ['eal_os_name', `ALTER TABLE public.exam_activity_logs ADD COLUMN IF NOT EXISTS os_name text NOT NULL DEFAULT 'unknown'`],
    ['eal_prot_level', `ALTER TABLE public.exam_activity_logs ADD COLUMN IF NOT EXISTS protection_level text NOT NULL DEFAULT 'desktop_browser'`],
    ['eal_ev_ts', `ALTER TABLE public.exam_activity_logs ADD COLUMN IF NOT EXISTS event_timestamp timestamptz NOT NULL DEFAULT now()`],
    ['eal_warn_cnt', `ALTER TABLE public.exam_activity_logs ADD COLUMN IF NOT EXISTS warning_count integer NOT NULL DEFAULT 0`],
    [
      'eal_event_type_check',
      `DO $$
       DECLARE c_name text;
       BEGIN
         FOR c_name IN
           SELECT conname FROM pg_constraint
           WHERE conrelid = 'public.exam_activity_logs'::regclass
             AND contype = 'c'
             AND pg_get_constraintdef(oid) LIKE '%event_type%'
         LOOP
           EXECUTE format('ALTER TABLE public.exam_activity_logs DROP CONSTRAINT %I', c_name);
         END LOOP;
         ALTER TABLE public.exam_activity_logs
           ADD CONSTRAINT exam_activity_logs_event_type_check
           CHECK (event_type IN (
             'exam_started','exam_resumed','fullscreen_entered','fullscreen_exited','fullscreen_denied',
             'tab_hidden','window_blur','tab_returned','page_hide','copy_attempt','cut_attempt',
             'paste_attempt','context_menu_attempt','print_attempt','before_print_attempt','save_attempt',
             'devtools_signal','display_capture_signal','screenshot_detected','screen_recording_detected',
             'app_backgrounded','multi_window_entered','back_navigation_attempt','orientation_change',
             'native_security_enabled','native_security_unavailable','exam_auto_submitted','exam_completed'
           ));
       EXCEPTION WHEN duplicate_object THEN NULL;
       END $$;`,
    ],
  ];
  for (const [label, sql] of ealAlters) {
    await safeQuery(pool, label, sql);
  }

  await safeQuery(
    pool,
    'qz_status_check',
    `DO $$
     DECLARE c_name text;
     BEGIN
       FOR c_name IN
         SELECT conname FROM pg_constraint
         WHERE conrelid = 'public.quizzes'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%status%'
       LOOP
         EXECUTE format('ALTER TABLE public.quizzes DROP CONSTRAINT %I', c_name);
       END LOOP;
       ALTER TABLE public.quizzes
         ADD CONSTRAINT quizzes_status_check
         CHECK (status IN ('draft','scheduled','published','live','completed','closed','archived'));
     EXCEPTION WHEN duplicate_object THEN NULL;
     END $$;`
  );

  // 5. Indexes
  const indexes: Array<[string, string]> = [
    ['idx_qb_filters', `CREATE INDEX IF NOT EXISTS idx_questions_qb_filters ON public.questions(exam_name, subject_name, chapter_name, approval_status, is_archived, has_diagram) WHERE source_bank_question_id IS NULL`],
    ['idx_q_prac_pub', `CREATE INDEX IF NOT EXISTS idx_questions_practice_pub ON public.questions(exam_name, subject_name, chapter_name, difficulty) WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false AND approval_status = 'approved' AND practice_published = true`],
    ['idx_q_code', `CREATE INDEX IF NOT EXISTS idx_questions_code ON public.questions(question_code) WHERE question_code IS NOT NULL`],
    ['idx_qa_q_order', `CREATE INDEX IF NOT EXISTS idx_question_assets_q_order ON public.question_assets(question_id, display_order)`],
    ['idx_qa_opt', `CREATE INDEX IF NOT EXISTS idx_question_assets_option ON public.question_assets(option_id) WHERE option_id IS NOT NULL`],
    ['idx_qip_src', `CREATE INDEX IF NOT EXISTS idx_question_import_pages_src ON public.question_import_pages(source_pdf_id, page_number)`],
    ['idx_eq_exam_ord', `CREATE INDEX IF NOT EXISTS idx_exam_questions_exam_order ON public.exam_questions(exam_id, question_order)`],
    ['idx_eq_question', `CREATE INDEX IF NOT EXISTS idx_exam_questions_question ON public.exam_questions(question_id)`],
    ['idx_eal_attempt_time', `CREATE INDEX IF NOT EXISTS idx_exam_activity_logs_attempt_time ON public.exam_activity_logs(attempt_id, created_at ASC)`],
    ['idx_eal_quiz_student', `CREATE INDEX IF NOT EXISTS idx_exam_activity_logs_quiz_student ON public.exam_activity_logs(quiz_id, student_id)`],
    ['idx_eal_device_time', `CREATE INDEX IF NOT EXISTS idx_exam_activity_logs_device_time ON public.exam_activity_logs(device_type, event_timestamp DESC)`],
    ['idx_spa_student_time', `CREATE INDEX IF NOT EXISTS idx_practice_attempts_student_time ON public.student_practice_attempts(student_id, started_at DESC)`],
    ['idx_spa_scope', `CREATE INDEX IF NOT EXISTS idx_practice_attempts_scope ON public.student_practice_attempts(exam_name, subject_name, chapter_name, status)`],
    ['idx_spqh_student', `CREATE INDEX IF NOT EXISTS idx_practice_qhist_student ON public.student_practice_question_history(student_id, last_attempted_at DESC)`],
    ['idx_pvr_exam', `CREATE INDEX IF NOT EXISTS idx_practice_visibility_exam ON public.practice_visibility_rules(exam_name, subject_name)`],
    ['idx_ppj_creator_time', `CREATE INDEX IF NOT EXISTS idx_practice_publish_jobs_creator_time ON public.practice_publish_jobs(created_by_account_id, created_at DESC)`],
  ];
  for (const [label, sql] of indexes) {
    await safeQuery(pool, label, sql);
  }

  // 6. Deny-by-default RLS
  const rlsStatements = [
    `ALTER TABLE public.question_assets ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.question_asset_blobs ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.question_import_pages ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.exam_questions ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.exam_activity_logs ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.practice_visibility_rules ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.student_practice_attempts ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.student_practice_question_history ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public.practice_publish_jobs ENABLE ROW LEVEL SECURITY`,
    `DROP POLICY IF EXISTS question_assets_deny_all ON public.question_assets`,
    `CREATE POLICY question_assets_deny_all ON public.question_assets FOR ALL USING (false)`,
    `DROP POLICY IF EXISTS question_asset_blobs_deny_all ON public.question_asset_blobs`,
    `CREATE POLICY question_asset_blobs_deny_all ON public.question_asset_blobs FOR ALL USING (false)`,
    `DROP POLICY IF EXISTS question_import_pages_deny_all ON public.question_import_pages`,
    `CREATE POLICY question_import_pages_deny_all ON public.question_import_pages FOR ALL USING (false)`,
    `DROP POLICY IF EXISTS exam_questions_deny_all ON public.exam_questions`,
    `CREATE POLICY exam_questions_deny_all ON public.exam_questions FOR ALL USING (false)`,
    `DROP POLICY IF EXISTS exam_activity_logs_deny_all ON public.exam_activity_logs`,
    `CREATE POLICY exam_activity_logs_deny_all ON public.exam_activity_logs FOR ALL USING (false)`,
    `DROP POLICY IF EXISTS practice_visibility_rules_deny_all ON public.practice_visibility_rules`,
    `CREATE POLICY practice_visibility_rules_deny_all ON public.practice_visibility_rules FOR ALL USING (false)`,
    `DROP POLICY IF EXISTS student_practice_attempts_deny_all ON public.student_practice_attempts`,
    `CREATE POLICY student_practice_attempts_deny_all ON public.student_practice_attempts FOR ALL USING (false)`,
    `DROP POLICY IF EXISTS student_practice_question_history_deny_all ON public.student_practice_question_history`,
    `CREATE POLICY student_practice_question_history_deny_all ON public.student_practice_question_history FOR ALL USING (false)`,
    `DROP POLICY IF EXISTS practice_publish_jobs_deny_all ON public.practice_publish_jobs`,
    `CREATE POLICY practice_publish_jobs_deny_all ON public.practice_publish_jobs FOR ALL USING (false)`,
  ];
  for (const sql of rlsStatements) {
    await safeQuery(pool, 'rls', sql);
  }

  // 7. One-time idempotent backfill: make already-approved objective Question Bank questions
  // visible in Chapterwise Practice by default, while preserving any future teacher unpublish choices.
  await safeQuery(
    pool,
    'create_schema_migrations',
    `CREATE TABLE IF NOT EXISTS public.app_schema_migrations (
       key text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`
  );
  await safeQuery(pool, 'rls_schema_migrations', `ALTER TABLE public.app_schema_migrations ENABLE ROW LEVEL SECURITY`);
  await safeQuery(pool, 'rls_schema_migrations_drop', `DROP POLICY IF EXISTS app_schema_migrations_deny_all ON public.app_schema_migrations`);
  await safeQuery(pool, 'rls_schema_migrations_create', `CREATE POLICY app_schema_migrations_deny_all ON public.app_schema_migrations FOR ALL USING (false)`);

  try {
    const marker = await pool.query(
      `INSERT INTO public.app_schema_migrations (key)
       VALUES ('publish_approved_qb_for_practice_v1')
       ON CONFLICT (key) DO NOTHING
       RETURNING key`
    );
    if (marker.rows.length > 0) {
      const upd = await pool.query(
        `UPDATE public.questions
         SET practice_published = true,
             practice_published_at = COALESCE(practice_published_at, now())
         WHERE source_bank_question_id IS NULL
           AND COALESCE(is_archived, false) = false
           AND approval_status = 'approved'
           AND question_type = ANY($1::text[])
           AND COALESCE(practice_published, false) = false`,
        [['single_mcq', 'multi_mcq', 'true_false', 'assertion_reason', 'numerical', 'fill_blank']]
      );
      console.log(`[exams-schema] One-time backfill published ${upd.rowCount || 0} approved Question Bank question(s) for Chapterwise Practice.`);
    }

    const markerV2 = await pool.query(
      `INSERT INTO public.app_schema_migrations (key)
       VALUES ('publish_approved_qb_for_practice_v2')
       ON CONFLICT (key) DO NOTHING
       RETURNING key`
    );
    if (markerV2.rows.length > 0) {
      const upd2 = await pool.query(
        `UPDATE public.questions
         SET practice_published = true,
             practice_published_at = COALESCE(practice_published_at, now())
         WHERE source_bank_question_id IS NULL
           AND COALESCE(is_archived, false) = false
           AND approval_status = 'approved'
           AND COALESCE(NULLIF(trim(question_type::text), ''), 'single_mcq') = ANY($1::text[])
           AND COALESCE(practice_published, false) = false`,
        [['single_mcq', 'multi_mcq', 'true_false', 'assertion_reason', 'numerical', 'fill_blank', 'mcq']]
      );
      console.log(`[exams-schema] Backfill v2 published ${upd2.rowCount || 0} approved Question Bank question(s) for Chapterwise Practice.`);
    }
  } catch (err) {
    console.warn('[exams-schema] One-time practice backfill warning:', err instanceof Error ? err.message : String(err));
  }

  clearQuizSchemaCache();
  clearChapterLinkCache();
}
