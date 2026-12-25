import type { Pool } from 'pg';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { sanitizePgError } from './pg.js';

let aiAuditSchemaPromise: Promise<void> | null = null;

/**
 * Idempotent, strictly additive schema upgrade for the AI Question Bank Audit,
 * OCR Extraction, Official PYQ Source Tracking, Answer Verification & Solution System.
 * Reuses public.questions, question_options, answer_keys, question_assets,
 * question_bank_sources, and question_import_pages without duplicating data.
 */
export function ensureAiAuditSchema(pool: Pool): Promise<void> {
  if (!aiAuditSchemaPromise) {
    aiAuditSchemaPromise = runAiAuditSchema(pool).catch((err) => {
      aiAuditSchemaPromise = null;
      throw err;
    });
  }
  return aiAuditSchemaPromise;
}

async function safeAlter(pool: Pool, label: string, sql: string): Promise<void> {
  try {
    await pool.query(sql);
  } catch (err) {
    console.warn(`[EduVista AI Audit Schema] Step "${label}" skipped:`, sanitizePgError(err));
  }
}

export const OFFICIAL_PYQ_PORTALS = [
  {
    authority_name: 'State Common Entrance Test Cell, Maharashtra',
    exam_name: 'MHT-CET',
    official_portal_url: 'https://cetcell.mahacet.org/',
    notes: 'Official portal for MHT-CET notifications, syllabi, answer keys, and candidate response papers.',
    reuse_status: 'official_archive',
  },
  {
    authority_name: 'National Testing Agency (NTA) — JEE Main',
    exam_name: 'JEE Main',
    official_portal_url: 'https://jeemain.nta.nic.in/',
    notes: 'Official portal for JEE Main question papers, provisional and revised final answer keys.',
    reuse_status: 'official_archive',
  },
  {
    authority_name: 'JEE Advanced Organizing IIT Archive',
    exam_name: 'JEE Advanced',
    official_portal_url: 'https://jeeadv.ac.in/archive.html',
    notes: 'Official historical archive of Paper 1, Paper 2 PDFs and final answer keys.',
    reuse_status: 'official_archive',
  },
  {
    authority_name: 'National Testing Agency (NTA) — NEET UG',
    exam_name: 'NEET UG',
    official_portal_url: 'https://neet.nta.nic.in/',
    notes: 'Official portal for NEET UG examination bulletins, revised final answer keys, and documents.',
    reuse_status: 'official_archive',
  },
] as const;

async function runAiAuditSchema(pool: Pool): Promise<void> {
  await ensureExamsTestsSchema(pool);

  // 1. Additive audit, solution, and PYQ source tracking columns on public.questions
  const alters: Array<[string, string]> = [
    ['q_orig_stem', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS original_stem text`],
    ['q_orig_opts', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS original_options_json jsonb`],
    ['q_corr_stem', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS corrected_stem text`],
    ['q_corr_opts', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS corrected_options_json jsonb`],
    ['q_det_sol', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS detailed_solution text`],
    ['q_formula', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS formula_used text`],
    ['q_concept', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS concept_tested text`],
    ['q_diag_exp', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS diagram_explanation text`],
    ['q_off_ans', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS official_answer_label text`],
    ['q_ver_ans', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS verified_answer_label text`],
    ['q_ans_status', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS answer_key_status text NOT NULL DEFAULT 'unverified'`],
    ['q_src_auth', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS source_authority text`],
    ['q_src_url', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS source_url text`],
    ['q_exam_year', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS exam_year integer`],
    ['q_exam_session', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS exam_session text`],
    ['q_exam_shift', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS exam_shift text`],
    ['q_paper_code', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS paper_code text`],
    ['q_ans_ref', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS answer_key_ref text`],
    ['q_reuse', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS reuse_status text NOT NULL DEFAULT 'internal_only'`],
    ['q_is_pyq', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS is_pyq boolean NOT NULL DEFAULT false`],
    ['q_ocr_conf', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS ocr_confidence numeric(5,2)`],
    ['q_ai_conf', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS ai_confidence numeric(5,2)`],
    ['q_audit_status', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS audit_status text NOT NULL DEFAULT 'unaudited'`],
    ['q_audited_at', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS audited_at timestamptz`],
    ['q_corr_sum', `ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS correction_summary text`],
  ];
  for (const [label, sql] of alters) {
    await safeAlter(pool, label, sql);
  }

  // 2. Extend question_bank_sources with official portal/year/reuse tracking
  const srcAlters: Array<[string, string]> = [
    ['src_auth', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS source_authority text`],
    ['src_url', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS source_url text`],
    ['src_year', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS exam_year integer`],
    ['src_shift', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS exam_shift text`],
    ['src_paper_code', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS paper_code text`],
    ['src_key_ref', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS answer_key_ref text`],
    ['src_reuse', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS reuse_status text NOT NULL DEFAULT 'official_archive'`],
    ['src_is_pyq', `ALTER TABLE public.question_bank_sources ADD COLUMN IF NOT EXISTS is_pyq boolean NOT NULL DEFAULT false`],
  ];
  for (const [label, sql] of srcAlters) {
    await safeAlter(pool, label, sql);
  }

  // 3. Immutable correction & verification audit log
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.question_correction_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
      audit_job_id uuid,
      actor_account_id uuid,
      actor_type text NOT NULL DEFAULT 'ai'
        CHECK (actor_type IN ('ai','admin','system')),
      original_stem text,
      new_stem text,
      original_options_json jsonb,
      new_options_json jsonb,
      original_answer text,
      new_answer text,
      ai_answer text,
      official_answer text,
      changes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      confidence numeric(5,2),
      decision text NOT NULL DEFAULT 'proposed'
        CHECK (decision IN ('proposed','applied','approved','rejected','needs_review','duplicate_flagged')),
      reason text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // 4. Resumable batch audit jobs
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.question_audit_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_by_account_id uuid,
      job_type text NOT NULL DEFAULT 'deterministic'
        CHECK (job_type IN ('deterministic','ai_audit','ai_solution','pyq_ocr')),
      scope_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'running'
        CHECK (status IN ('pending','running','completed','completed_with_errors','paused','failed')),
      total_questions integer NOT NULL DEFAULT 0,
      cursor_offset integer NOT NULL DEFAULT 0,
      processed_count integer NOT NULL DEFAULT 0,
      corrected_count integer NOT NULL DEFAULT 0,
      verified_count integer NOT NULL DEFAULT 0,
      needs_review_count integer NOT NULL DEFAULT 0,
      duplicate_count integer NOT NULL DEFAULT 0,
      missing_solution_count integer NOT NULL DEFAULT 0,
      error_message text,
      started_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // 5. Official PYQ Source Catalog (tracks available / missing / restricted papers honestly)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.pyq_source_catalog (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      authority_name text NOT NULL,
      exam_name text NOT NULL,
      official_portal_url text NOT NULL,
      exam_year integer,
      exam_session text,
      exam_shift text,
      paper_code text,
      document_url text,
      answer_key_url text,
      availability_status text NOT NULL DEFAULT 'pending_upload'
        CHECK (availability_status IN ('available','imported','unavailable','restricted','pending_upload')),
      reuse_status text NOT NULL DEFAULT 'official_archive'
        CHECK (reuse_status IN ('official_archive','permitted_educational','internal_only','restricted_metadata_only')),
      imported_count integer NOT NULL DEFAULT 0,
      notes text,
      source_pdf_id uuid REFERENCES public.question_bank_sources(id) ON DELETE SET NULL,
      created_by_account_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // 6. Student Question Bookmarks
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.student_question_bookmarks (
      student_id uuid NOT NULL,
      question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (student_id, question_id)
    )
  `);

  // 7. Indexes for fast filtering & audit queries
  const idxs: Array<[string, string]> = [
    ['idx_q_audit_status', `CREATE INDEX IF NOT EXISTS idx_questions_audit_status ON public.questions(audit_status, exam_year, is_pyq) WHERE source_bank_question_id IS NULL`],
    ['idx_q_exam_year', `CREATE INDEX IF NOT EXISTS idx_questions_exam_year ON public.questions(exam_name, subject_name, exam_year) WHERE source_bank_question_id IS NULL`],
    ['idx_qcl_question', `CREATE INDEX IF NOT EXISTS idx_qcl_question_time ON public.question_correction_logs(question_id, created_at DESC)`],
    ['idx_sqb_student', `CREATE INDEX IF NOT EXISTS idx_sqb_student_time ON public.student_question_bookmarks(student_id, created_at DESC)`],
    ['idx_pyq_cat_exam', `CREATE INDEX IF NOT EXISTS idx_pyq_catalog_exam_year ON public.pyq_source_catalog(exam_name, exam_year)`],
  ];
  for (const [label, sql] of idxs) {
    await safeAlter(pool, label, sql);
  }

  // 8. Lock internal tables with RLS deny-all (access only via Express backend with role checks)
  const rlsTables = [
    'question_correction_logs',
    'question_audit_jobs',
    'pyq_source_catalog',
    'student_question_bookmarks',
  ];
  for (const tbl of rlsTables) {
    await safeAlter(pool, `rls_${tbl}`, `ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`);
    await safeAlter(
      pool,
      `pol_${tbl}`,
      `DO $$ BEGIN
         CREATE POLICY ${tbl}_deny_direct ON public.${tbl} FOR ALL USING (false) WITH CHECK (false);
       EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
    );
  }

  // 9. Seed official portal registry rows (idempotent, metadata ONLY — ZERO fake questions!)
  for (const portal of OFFICIAL_PYQ_PORTALS) {
    const existing = await pool.query(
      `SELECT id FROM public.pyq_source_catalog WHERE exam_name = $1 AND official_portal_url = $2 AND document_url IS NULL AND exam_year IS NULL LIMIT 1`,
      [portal.exam_name, portal.official_portal_url]
    );
    if (existing.rows.length === 0) {
      await pool.query(
        `INSERT INTO public.pyq_source_catalog (authority_name, exam_name, official_portal_url, availability_status, reuse_status, notes)
         VALUES ($1,$2,$3,'available',$4,$5)`,
        [portal.authority_name, portal.exam_name, portal.official_portal_url, portal.reuse_status, portal.notes]
      );
    }
  }
}
