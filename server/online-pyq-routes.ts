import type { Express, Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ensureOnlinePyqSchema, OFFICIAL_ONLINE_PORTALS } from './online-pyq-schema.js';
import {
  assertSafeHttpsUrl,
  runOnlineImportJobInBackground,
  scanOfficialArchivePage,
} from './online-pyq-service.js';
import { getQuizSchemaInfo } from './quiz-schema.js';
import { isAiPipelineConfigured } from './ai-question-pipeline.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

export interface OnlinePyqRouteDeps {
  requirePool: () => Pool;
  requireAuth: (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  requireRole: (...roles: AppRole[]) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  isValidUuid: (val: unknown) => val is string;
  asyncHandler: (fn: (req: AuthedRequest, res: Response) => Promise<void>) => RequestHandler;
}

const ScanSchema = z.object({
  portalKeys: z.array(z.string().min(1).max(60)).max(10).optional(),
  customUrl: z.string().url().max(1000).optional(),
  examName: z.string().min(2).max(80).optional(),
  authorityName: z.string().min(2).max(160).optional(),
});

const ImportUrlSchema = z.object({
  url: z.string().url().max(1000),
  examName: z.string().min(2).max(80).default('JEE Advanced'),
  authorityName: z.string().min(2).max(160).optional(),
  importImmediately: z.boolean().optional().default(true),
  useVisionOcr: z.boolean().optional().default(true),
  generateAiSolutions: z.boolean().optional().default(false),
});

const StartJobSchema = z.object({
  docIds: z.array(z.string().uuid()).max(250).optional(),
  importAllAccessible: z.boolean().optional().default(false),
  exam: z.string().max(80).optional(),
  year: z.number().int().min(1990).max(2035).optional(),
  docType: z.enum(['question_paper', 'answer_key', 'notice', 'unknown', 'all']).optional(),
  useVisionOcr: z.boolean().optional().default(true),
  generateAiSolutions: z.boolean().optional().default(false),
  maxQuestionsPerDoc: z.number().int().min(10).max(250).optional().default(200),
  subjectFallback: z.string().max(60).optional().default('Physics'),
});

export function registerOnlinePyqRoutes(app: Express, deps: OnlinePyqRouteDeps): void {
  const { requirePool, requireAuth, requireRole, isValidUuid, asyncHandler } = deps;
  const adminOnly = [requireAuth, requireRole('superadmin', 'owner')] as const;

  // 1. Official portals enriched with live DB counts and persisted reachability status
  app.get(
    '/api/online-pyq/portals',
    ...adminOnly,
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);

      const [countsRes, statusRes] = await Promise.all([
        pool.query(`
          SELECT
            exam_name,
            COUNT(*)::int AS discovered_count,
            COUNT(*) FILTER (WHERE doc_type = 'question_paper')::int AS question_paper_count,
            COUNT(*) FILTER (WHERE doc_type = 'answer_key')::int AS answer_key_count,
            COUNT(*) FILTER (WHERE import_status = 'imported')::int AS imported_count,
            COUNT(*) FILTER (WHERE import_status = 'failed')::int AS failed_count,
            MAX(last_scanned_at) AS last_doc_scanned_at
          FROM public.online_pyq_discovered_docs
          GROUP BY exam_name
        `),
        pool.query(`SELECT * FROM public.online_pyq_portal_status`),
      ]);

      const countByExam = new Map<string, Record<string, unknown>>();
      for (const r of countsRes.rows) {
        countByExam.set(String(r.exam_name), r);
      }
      const statusByKey = new Map<string, Record<string, unknown>>();
      for (const r of statusRes.rows) {
        statusByKey.set(String(r.portal_key), r);
      }

      const portals = OFFICIAL_ONLINE_PORTALS.map((p) => {
        const c = countByExam.get(p.exam_name) || {};
        const s = statusByKey.get(p.key) || {};
        return {
          ...p,
          discovered_count: Number(c.discovered_count || 0),
          question_paper_count: Number(c.question_paper_count || 0),
          answer_key_count: Number(c.answer_key_count || 0),
          imported_count: Number(c.imported_count || 0),
          failed_count: Number(c.failed_count || 0),
          last_access_status: String(s.access_status || 'unknown'),
          last_message: s.last_message ? String(s.last_message) : null,
          last_scanned_at: s.last_scanned_at || c.last_doc_scanned_at || null,
        };
      });

      res.json({
        portals,
        ai_vision_ready: isAiPipelineConfigured(),
      });
    })
  );

  // 2. Scan one, several, or all official archive portals (or a custom public HTTPS archive URL)
  app.post(
    '/api/online-pyq/scan',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      const parsed = ScanSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid scan request.' });
        return;
      }
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);

      const { portalKeys, customUrl, examName, authorityName } = parsed.data;
      const results: Array<Record<string, unknown>> = [];

      if (customUrl) {
        try {
          await assertSafeHttpsUrl(customUrl);
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid HTTPS URL.' });
          return;
        }
        const scan = await scanOfficialArchivePage(pool, {
          archiveUrl: customUrl,
          examName: examName || 'Official Exam',
          authorityName: authorityName || new URL(customUrl).hostname,
        });
        results.push({ key: 'custom', exam_name: examName || 'Official Exam', ...scan });
      } else {
        const targets =
          portalKeys && portalKeys.length > 0
            ? OFFICIAL_ONLINE_PORTALS.filter((p) => portalKeys.includes(p.key))
            : [...OFFICIAL_ONLINE_PORTALS];

        if (targets.length === 0) {
          res.status(400).json({ error: 'No matching official portals specified.' });
          return;
        }

        for (const p of targets) {
          const scan = await scanOfficialArchivePage(pool, {
            archiveUrl: p.url,
            examName: p.exam_name,
            authorityName: p.authority_name,
          });
          results.push({ key: p.key, exam_name: p.exam_name, ...scan });
        }
      }

      res.json({ results });
    })
  );

  // 3. List discovered official documents with filters & facets
  app.get(
    '/api/online-pyq/discovered',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);

      const exam = typeof req.query.exam === 'string' && req.query.exam !== 'all' ? req.query.exam.trim() : '';
      const docType = typeof req.query.docType === 'string' && req.query.docType !== 'all' ? req.query.docType.trim() : '';
      const importStatus =
        typeof req.query.importStatus === 'string' && req.query.importStatus !== 'all'
          ? req.query.importStatus.trim()
          : '';
      const accessStatus =
        typeof req.query.accessStatus === 'string' && req.query.accessStatus !== 'all'
          ? req.query.accessStatus.trim()
          : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const yearNum = req.query.year && req.query.year !== 'all' ? Number.parseInt(String(req.query.year), 10) : NaN;
      const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || '80'), 10) || 80, 1), 250);
      const offset = Math.max(Number.parseInt(String(req.query.offset || '0'), 10) || 0, 0);

      const where: string[] = [];
      const vals: unknown[] = [];

      if (exam) {
        vals.push(exam);
        where.push(`exam_name = $${vals.length}`);
      }
      if (!Number.isNaN(yearNum)) {
        vals.push(yearNum);
        where.push(`exam_year = $${vals.length}`);
      }
      if (docType) {
        vals.push(docType);
        where.push(`doc_type = $${vals.length}`);
      }
      if (importStatus) {
        vals.push(importStatus);
        where.push(`import_status = $${vals.length}`);
      }
      if (accessStatus) {
        vals.push(accessStatus);
        where.push(`access_status = $${vals.length}`);
      }
      if (search) {
        vals.push(`%${search}%`);
        where.push(`(title ILIKE $${vals.length} OR document_url ILIKE $${vals.length} OR COALESCE(paper_label,'') ILIKE $${vals.length})`);
      }

      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const [countRes, itemsRes, facetsRes] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total FROM public.online_pyq_discovered_docs ${whereSql}`, vals),
        pool.query(
          `SELECT * FROM public.online_pyq_discovered_docs ${whereSql}
           ORDER BY
             CASE WHEN doc_type = 'question_paper' THEN 0 WHEN doc_type = 'answer_key' THEN 1 ELSE 2 END,
             exam_year DESC NULLS LAST,
             created_at DESC
           LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`,
          [...vals, limit, offset]
        ),
        pool.query(`
          SELECT
            ARRAY_AGG(DISTINCT exam_name ORDER BY exam_name) FILTER (WHERE exam_name IS NOT NULL) AS exams,
            ARRAY_AGG(DISTINCT exam_year ORDER BY exam_year DESC) FILTER (WHERE exam_year IS NOT NULL) AS years,
            ARRAY_AGG(DISTINCT doc_type ORDER BY doc_type) FILTER (WHERE doc_type IS NOT NULL) AS doc_types
          FROM public.online_pyq_discovered_docs
        `),
      ]);

      const f = facetsRes.rows[0] || {};
      res.json({
        total: Number(countRes.rows[0]?.total || 0),
        facets: {
          exams: Array.isArray(f.exams) ? f.exams : [],
          years: Array.isArray(f.years) ? f.years : [],
          docTypes: Array.isArray(f.doc_types) ? f.doc_types : [],
        },
        items: itemsRes.rows,
      });
    })
  );

  // 4. Paste URL import (direct public PDF or official archive HTML page)
  app.post(
    '/api/online-pyq/import-url',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      const parsed = ImportUrlSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Please provide a valid HTTPS URL.' });
        return;
      }

      const { url, examName, authorityName, importImmediately, useVisionOcr, generateAiSolutions } = parsed.data;
      let parsedUrl: URL;
      try {
        parsedUrl = await assertSafeHttpsUrl(url);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Only public HTTPS URLs are permitted.' });
        return;
      }

      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);

      const scan = await scanOfficialArchivePage(pool, {
        archiveUrl: parsedUrl.toString(),
        examName,
        authorityName: authorityName || parsedUrl.hostname,
      });

      let job: Record<string, unknown> | null = null;
      if (importImmediately && scan.ok && scan.discoveredCount === 1) {
        const docRow = await pool.query(
          `SELECT id FROM public.online_pyq_discovered_docs WHERE document_url = $1 LIMIT 1`,
          [scan.archiveUrl]
        );
        const docId = docRow.rows[0]?.id ? String(docRow.rows[0].id) : null;
        if (docId) {
          const ins = await pool.query(
            `INSERT INTO public.online_pyq_import_jobs (
               created_by_account_id, status, doc_ids_json, options_json, total_docs
             ) VALUES ($1,'pending',$2::jsonb,$3::jsonb,1)
             RETURNING *`,
            [
              req.user?.id || null,
              JSON.stringify([docId]),
              JSON.stringify({ useVisionOcr, generateAiSolutions, maxQuestionsPerDoc: 200 }),
            ]
          );
          job = ins.rows[0];
          await pool.query(
            `UPDATE public.online_pyq_discovered_docs SET import_status = 'queued', updated_at = now() WHERE id = $1`,
            [docId]
          );
          runOnlineImportJobInBackground(pool, String(job.id));
        }
      }

      res.status(job ? 202 : 200).json({ scan, job });
    })
  );

  // 5. Start background batch import job (selected docIds OR all accessible papers)
  app.post(
    '/api/online-pyq/jobs/start',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      const parsed = StartJobSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid job parameters.' });
        return;
      }

      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);

      const {
        docIds,
        importAllAccessible,
        exam,
        year,
        docType,
        useVisionOcr,
        generateAiSolutions,
        maxQuestionsPerDoc,
        subjectFallback,
      } = parsed.data;

      let targetIds: string[] = [];
      if (docIds && docIds.length > 0) {
        const checkRes = await pool.query(
          `SELECT id FROM public.online_pyq_discovered_docs
           WHERE id = ANY($1::uuid[]) AND access_status = 'accessible'`,
          [docIds]
        );
        targetIds = checkRes.rows.map((r) => String(r.id));
      } else if (importAllAccessible) {
        const where: string[] = [`access_status = 'accessible'`, `import_status IN ('discovered','failed')`];
        const vals: unknown[] = [];
        if (exam && exam !== 'all') {
          vals.push(exam);
          where.push(`exam_name = $${vals.length}`);
        }
        if (year) {
          vals.push(year);
          where.push(`exam_year = $${vals.length}`);
        }
        if (docType && docType !== 'all') {
          vals.push(docType);
          where.push(`doc_type = $${vals.length}`);
        } else {
          where.push(`doc_type = 'question_paper'`);
        }
        const qRes = await pool.query(
          `SELECT id FROM public.online_pyq_discovered_docs
           WHERE ${where.join(' AND ')}
           ORDER BY exam_year DESC NULLS LAST, created_at ASC
           LIMIT 100`,
          vals
        );
        targetIds = qRes.rows.map((r) => String(r.id));
      }

      if (targetIds.length === 0) {
        res.status(400).json({
          error: 'No accessible papers found to import. Scan an official archive first or select accessible papers.',
        });
        return;
      }

      const options = { useVisionOcr, generateAiSolutions, maxQuestionsPerDoc, subjectFallback };
      const ins = await pool.query(
        `INSERT INTO public.online_pyq_import_jobs (
           created_by_account_id, status, doc_ids_json, options_json, total_docs
         ) VALUES ($1,'pending',$2::jsonb,$3::jsonb,$4)
         RETURNING *`,
        [req.user?.id || null, JSON.stringify(targetIds), JSON.stringify(options), targetIds.length]
      );
      const job = ins.rows[0];

      await pool.query(
        `UPDATE public.online_pyq_discovered_docs
         SET import_status = 'queued', error_message = NULL, updated_at = now()
         WHERE id = ANY($1::uuid[])`,
        [targetIds]
      );

      runOnlineImportJobInBackground(pool, String(job.id));
      res.status(202).json({ job });
    })
  );

  // 6. List recent import jobs
  app.get(
    '/api/online-pyq/jobs',
    ...adminOnly,
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);
      const jobsRes = await pool.query(
        `SELECT * FROM public.online_pyq_import_jobs ORDER BY created_at DESC LIMIT 20`
      );
      res.json({ jobs: jobsRes.rows });
    })
  );

  // 7. Get single job status
  app.get(
    '/api/online-pyq/jobs/:id',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);
      const jobRes = await pool.query(`SELECT * FROM public.online_pyq_import_jobs WHERE id = $1`, [req.params.id]);
      if (!jobRes.rows[0]) {
        res.status(404).json({ error: 'Import job not found.' });
        return;
      }
      res.json({ job: jobRes.rows[0] });
    })
  );

  // 8. Pause running job
  app.post(
    '/api/online-pyq/jobs/:id/pause',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);
      const upd = await pool.query(
        `UPDATE public.online_pyq_import_jobs
         SET status = 'paused', updated_at = now()
         WHERE id = $1 AND status IN ('pending','running')
         RETURNING *`,
        [req.params.id]
      );
      if (!upd.rows[0]) {
        res.status(400).json({ error: 'Job is not currently running or pending.' });
        return;
      }
      res.json({ job: upd.rows[0] });
    })
  );

  // 9. Resume paused or interrupted job
  app.post(
    '/api/online-pyq/jobs/:id/resume',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);
      const existing = await pool.query(`SELECT * FROM public.online_pyq_import_jobs WHERE id = $1`, [req.params.id]);
      const job = existing.rows[0];
      if (!job) {
        res.status(404).json({ error: 'Import job not found.' });
        return;
      }
      if (job.current_index >= job.total_docs) {
        res.status(400).json({ error: 'No remaining documents to resume in this job.' });
        return;
      }
      const upd = await pool.query(
        `UPDATE public.online_pyq_import_jobs SET status = 'running', updated_at = now() WHERE id = $1 RETURNING *`,
        [req.params.id]
      );
      runOnlineImportJobInBackground(pool, String(req.params.id));
      res.json({ job: upd.rows[0] });
    })
  );

  // 10. Retry failed documents from a job
  app.post(
    '/api/online-pyq/jobs/:id/retry',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);
      const existing = await pool.query(`SELECT * FROM public.online_pyq_import_jobs WHERE id = $1`, [req.params.id]);
      const job = existing.rows[0];
      if (!job) {
        res.status(404).json({ error: 'Import job not found.' });
        return;
      }

      const errLog: Array<{ doc_id?: string }> = Array.isArray(job.error_log_json) ? job.error_log_json : [];
      let retryIds = Array.from(new Set(errLog.map((e) => String(e.doc_id || '')).filter((id) => isValidUuid(id))));
      if (retryIds.length === 0) {
        const failedRes = await pool.query(
          `SELECT id FROM public.online_pyq_discovered_docs WHERE import_status = 'failed' LIMIT 50`
        );
        retryIds = failedRes.rows.map((r) => String(r.id));
      }
      if (retryIds.length === 0) {
        res.status(400).json({ error: 'No failed documents found to retry.' });
        return;
      }

      const ins = await pool.query(
        `INSERT INTO public.online_pyq_import_jobs (
           created_by_account_id, status, doc_ids_json, options_json, total_docs
         ) VALUES ($1,'pending',$2::jsonb,$3::jsonb,$4)
         RETURNING *`,
        [req.user?.id || null, JSON.stringify(retryIds), JSON.stringify(job.options_json || {}), retryIds.length]
      );
      const newJob = ins.rows[0];
      await pool.query(
        `UPDATE public.online_pyq_discovered_docs
         SET import_status = 'queued', error_message = NULL, updated_at = now()
         WHERE id = ANY($1::uuid[])`,
        [retryIds]
      );
      runOnlineImportJobInBackground(pool, String(newJob.id));
      res.status(202).json({ job: newJob });
    })
  );

  // 11. Aggregated live import report
  app.get(
    '/api/online-pyq/report',
    ...adminOnly,
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);

      const [totalsRes, byExamRes] = await Promise.all([
        pool.query(`
          SELECT
            COUNT(*)::int AS discovered_papers,
            COUNT(*) FILTER (WHERE import_status = 'imported')::int AS processed_papers,
            COALESCE(SUM(extracted_count), 0)::int AS extracted_questions,
            COALESCE(SUM(verified_count), 0)::int AS verified_questions,
            COALESCE(SUM(duplicate_count), 0)::int AS rejected_duplicates,
            COALESCE(SUM(flagged_count), 0)::int AS pending_reviews,
            COUNT(*) FILTER (WHERE import_status = 'failed')::int AS failed_imports,
            COUNT(*) FILTER (WHERE access_status IN ('blocked_403','auth_required'))::int AS blocked_docs
          FROM public.online_pyq_discovered_docs
        `),
        pool.query(`
          SELECT
            exam_name,
            COUNT(*)::int AS discovered,
            COUNT(*) FILTER (WHERE import_status = 'imported')::int AS processed,
            COALESCE(SUM(extracted_count), 0)::int AS extracted,
            COALESCE(SUM(verified_count), 0)::int AS verified,
            COALESCE(SUM(duplicate_count), 0)::int AS duplicates,
            COUNT(*) FILTER (WHERE import_status = 'failed')::int AS failed
          FROM public.online_pyq_discovered_docs
          GROUP BY exam_name
          ORDER BY exam_name
        `),
      ]);

      const t = totalsRes.rows[0] || {};
      res.json({
        discovered_papers: Number(t.discovered_papers || 0),
        processed_papers: Number(t.processed_papers || 0),
        extracted_questions: Number(t.extracted_questions || 0),
        verified_questions: Number(t.verified_questions || 0),
        rejected_duplicates: Number(t.rejected_duplicates || 0),
        pending_reviews: Number(t.pending_reviews || 0),
        failed_imports: Number(t.failed_imports || 0),
        blocked_docs: Number(t.blocked_docs || 0),
        by_exam: byExamRes.rows,
      });
    })
  );

  // 12. Admin preview of extracted questions for a discovered paper before publication
  app.get(
    '/api/online-pyq/docs/:docId/preview',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.docId)) {
        res.status(400).json({ error: 'Invalid document ID.' });
        return;
      }
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);
      const docRes = await pool.query(`SELECT * FROM public.online_pyq_discovered_docs WHERE id = $1`, [req.params.docId]);
      const doc = docRes.rows[0];
      if (!doc) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      if (!doc.source_pdf_id) {
        res.json({ doc, questions: [] });
        return;
      }

      const qCols = await getQuizSchemaInfo(pool);
      const qRes = await pool.query(
        `SELECT
           q.id, q.${qCols.textCol} AS stem, q.question_type, q.subject_name, q.chapter_name,
           q.original_question_number, q.source_page_number, q.correct_option_label,
           q.explanation, q.detailed_solution, q.approval_status, q.practice_published,
           q.is_flagged, q.flag_reason, q.has_diagram, q.audit_status, q.answer_key_status
         FROM public.questions q
         WHERE q.source_pdf_id = $1 AND q.source_bank_question_id IS NULL
         ORDER BY q.original_question_number ASC NULLS LAST, q.created_at ASC
         LIMIT 250`,
        [doc.source_pdf_id]
      );

      const qIds = qRes.rows.map((r) => String(r.id));
      const optsByQ = new Map<string, Array<{ id: string; label: string; text: string }>>();
      const assetsByQ = new Map<string, Array<{ id: string; url: string; caption: string | null }>>();

      if (qIds.length > 0) {
        const [optsRes, assetsRes] = await Promise.all([
          pool.query(
            `SELECT id, question_id, option_label AS label, option_text AS text
             FROM public.question_options
             WHERE question_id = ANY($1::uuid[])
             ORDER BY "${qCols.orderCol}" ASC`,
            [qIds]
          ),
          pool.query(
            `SELECT id, question_id, caption
             FROM public.question_assets
             WHERE question_id = ANY($1::uuid[])
             ORDER BY display_order ASC`,
            [qIds]
          ),
        ]);
        for (const o of optsRes.rows) {
          const list = optsByQ.get(String(o.question_id)) || [];
          list.push({ id: String(o.id), label: String(o.label), text: String(o.text) });
          optsByQ.set(String(o.question_id), list);
        }
        for (const a of assetsRes.rows) {
          const list = assetsByQ.get(String(a.question_id)) || [];
          list.push({
            id: String(a.id),
            url: `/api/question-bank/assets/${a.id}/file`,
            caption: a.caption ? String(a.caption) : null,
          });
          assetsByQ.set(String(a.question_id), list);
        }
      }

      res.json({
        doc,
        questions: qRes.rows.map((r) => ({
          ...r,
          options: optsByQ.get(String(r.id)) || [],
          assets: assetsByQ.get(String(r.id)) || [],
        })),
      });
    })
  );

  // 13. Transactional publish of verified questions from a specific imported paper
  app.post(
    '/api/online-pyq/docs/:docId/publish',
    ...adminOnly,
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.docId)) {
        res.status(400).json({ error: 'Invalid document ID.' });
        return;
      }
      const pool = requirePool();
      await ensureOnlinePyqSchema(pool);
      const docRes = await pool.query(`SELECT source_pdf_id FROM public.online_pyq_discovered_docs WHERE id = $1`, [
        req.params.docId,
      ]);
      const sourcePdfId = docRes.rows[0]?.source_pdf_id;
      if (!sourcePdfId) {
        res.status(400).json({ error: 'This paper has not been imported into the Question Bank yet.' });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const pubRes = await client.query(
          `UPDATE public.questions
           SET approval_status = 'approved',
               practice_published = true
           WHERE source_pdf_id = $1
             AND source_bank_question_id IS NULL
             AND COALESCE(is_flagged, false) = false
             AND COALESCE(answer_key_status, 'provisional') <> 'conflict'
             AND NULLIF(TRIM(COALESCE(correct_option_label, '')), '') IS NOT NULL
             AND practice_published = false
           RETURNING id`,
          [sourcePdfId]
        );
        const totalRes = await client.query(
          `SELECT COUNT(*)::int AS total FROM public.questions WHERE source_pdf_id = $1 AND source_bank_question_id IS NULL`,
          [sourcePdfId]
        );
        await client.query('COMMIT');
        const publishedCount = pubRes.rowCount || 0;
        const totalCount = Number(totalRes.rows[0]?.total || 0);
        res.json({
          published_count: publishedCount,
          skipped_count: Math.max(0, totalCount - publishedCount),
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );
}
