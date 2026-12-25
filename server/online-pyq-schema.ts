import type { Pool } from 'pg';
import { ensureAiAuditSchema } from './ai-audit-schema.js';
import { sanitizePgError } from './pg.js';

let schemaPromise: Promise<void> | null = null;

export const OFFICIAL_ONLINE_PORTALS = [
  {
    key: 'jee-advanced',
    exam_name: 'JEE Advanced',
    authority_name: 'JEE Advanced Organizing IIT Archive',
    url: 'https://jeeadv.ac.in/archive.html',
    reuse_status: 'official_archive' as const,
  },
  {
    key: 'jee-main',
    exam_name: 'JEE Main',
    authority_name: 'National Testing Agency (NTA) — JEE Main',
    url: 'https://jeemain.nta.nic.in/',
    reuse_status: 'official_archive' as const,
  },
  {
    key: 'neet-ug',
    exam_name: 'NEET UG',
    authority_name: 'National Testing Agency (NTA) — NEET UG',
    url: 'https://neet.nta.nic.in/archive/',
    reuse_status: 'official_archive' as const,
  },
  {
    key: 'mht-cet',
    exam_name: 'MHT-CET',
    authority_name: 'State Common Entrance Test Cell, Maharashtra',
    url: 'https://cetcell.mahacet.org/',
    reuse_status: 'official_archive' as const,
  },
] as const;

export function ensureOnlinePyqSchema(pool: Pool): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = runOnlinePyqSchema(pool).catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

async function safeExec(pool: Pool, label: string, sql: string): Promise<void> {
  try {
    await pool.query(sql);
  } catch (err) {
    console.warn(`[EduVista Online PYQ Schema] Step "${label}" skipped:`, sanitizePgError(err));
  }
}

async function runOnlinePyqSchema(pool: Pool): Promise<void> {
  await ensureAiAuditSchema(pool);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.online_pyq_discovered_docs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      exam_name text NOT NULL,
      authority_name text NOT NULL,
      archive_url text NOT NULL,
      document_url text NOT NULL UNIQUE,
      title text NOT NULL DEFAULT 'Official Document',
      doc_type text NOT NULL DEFAULT 'question_paper'
        CHECK (doc_type IN ('question_paper','answer_key','notice','unknown')),
      exam_year integer,
      paper_label text,
      exam_shift text,
      access_status text NOT NULL DEFAULT 'accessible'
        CHECK (access_status IN ('accessible','auth_required','blocked_403','unavailable')),
      import_status text NOT NULL DEFAULT 'discovered'
        CHECK (import_status IN ('discovered','queued','processing','imported','failed','skipped')),
      reuse_status text NOT NULL DEFAULT 'official_archive'
        CHECK (reuse_status IN ('official_archive','permitted_educational','internal_only','restricted_metadata_only')),
      storage_bucket text,
      storage_path text,
      content_sha256 text,
      source_pdf_id uuid REFERENCES public.question_bank_sources(id) ON DELETE SET NULL,
      total_pages integer NOT NULL DEFAULT 0,
      extracted_count integer NOT NULL DEFAULT 0,
      verified_count integer NOT NULL DEFAULT 0,
      duplicate_count integer NOT NULL DEFAULT 0,
      flagged_count integer NOT NULL DEFAULT 0,
      error_message text,
      last_scanned_at timestamptz NOT NULL DEFAULT now(),
      imported_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.online_pyq_import_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_by_account_id uuid,
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','running','paused','completed','completed_with_errors','failed')),
      doc_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      options_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      current_index integer NOT NULL DEFAULT 0,
      total_docs integer NOT NULL DEFAULT 0,
      processed_docs integer NOT NULL DEFAULT 0,
      succeeded_docs integer NOT NULL DEFAULT 0,
      failed_docs integer NOT NULL DEFAULT 0,
      extracted_questions integer NOT NULL DEFAULT 0,
      verified_questions integer NOT NULL DEFAULT 0,
      duplicate_questions integer NOT NULL DEFAULT 0,
      pending_review_questions integer NOT NULL DEFAULT 0,
      current_doc_title text,
      error_log_json jsonb NOT NULL DEFAULT '[]'::jsonb,
      started_at timestamptz,
      completed_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.online_pyq_portal_status (
      portal_key text PRIMARY KEY,
      archive_url text NOT NULL,
      exam_name text NOT NULL,
      authority_name text NOT NULL,
      access_status text NOT NULL DEFAULT 'unknown'
        CHECK (access_status IN ('unknown','accessible','auth_required','blocked_403','unavailable')),
      last_message text,
      last_discovered_count integer NOT NULL DEFAULT 0,
      last_scanned_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await safeExec(
    pool,
    'idx_opdd_exam',
    `CREATE INDEX IF NOT EXISTS idx_online_pyq_docs_exam_year ON public.online_pyq_discovered_docs(exam_name, exam_year DESC, import_status)`
  );
  await safeExec(
    pool,
    'idx_opij_status',
    `CREATE INDEX IF NOT EXISTS idx_online_pyq_jobs_status ON public.online_pyq_import_jobs(status, created_at DESC)`
  );

  for (const tbl of ['online_pyq_discovered_docs', 'online_pyq_import_jobs', 'online_pyq_portal_status']) {
    await safeExec(pool, `rls_${tbl}`, `ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`);
    await safeExec(
      pool,
      `pol_${tbl}`,
      `DO $$ BEGIN
         CREATE POLICY ${tbl}_deny_direct ON public.${tbl} FOR ALL USING (false) WITH CHECK (false);
       EXCEPTION WHEN duplicate_object THEN NULL; END $$;`
    );
  }
}
