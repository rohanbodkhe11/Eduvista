import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { Express, Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';
import multer from 'multer';
import { z } from 'zod';
import { ensureAiAuditSchema } from './ai-audit-schema.js';
import {
  auditAndCorrectQuestionWithAI,
  extractQuestionsFromPdfWithVision,
  isAiPipelineConfigured,
} from './ai-question-pipeline.js';
import { getQuizSchemaInfo } from './quiz-schema.js';
import { getQuestionFkColumns, resolveAndEnsureChapterHierarchy } from './chapter-link.js';
import { computeStemHash, validateQuestionQuality } from './question-quality.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

interface AiAuditDeps {
  requirePool: () => Pool;
  requireAuth: (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  requireRole: (...roles: AppRole[]) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (val: unknown) => val is string;
  asyncHandler: (fn: (req: AuthedRequest, res: Response) => Promise<void>) => RequestHandler;
}

const TARGET_MIN_PYQS = 5000;
const TARGET_MAX_PYQS = 6000;

const uploadPdfOrImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok =
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'image/png' ||
      file.mimetype === 'image/jpeg' ||
      file.mimetype === 'image/webp';
    cb(null, ok);
  },
});

const uploadDiagramImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok =
      file.mimetype === 'image/png' ||
      file.mimetype === 'image/jpeg' ||
      file.mimetype === 'image/webp';
    cb(null, ok);
  },
});

// Simple per-account sliding-window rate limiter for AI endpoints (prevents abuse/quota spikes)
const aiCallTimestamps = new Map<string, number[]>();
function checkAiRateLimit(accountId: string, maxPerMinute = 20): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const list = (aiCallTimestamps.get(accountId) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxPerMinute) {
    aiCallTimestamps.set(accountId, list);
    return false;
  }
  list.push(now);
  aiCallTimestamps.set(accountId, list);
  return true;
}

function csvCell(val: unknown): string {
  const raw = String(val ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    return low === '::1' || low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80') || low.startsWith('::ffff:127.');
  }
  return true;
}

async function assertSafePublicHttpsUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Please enter a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS source URLs are permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Private or local hostnames are not permitted.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private IP addresses are not permitted.');
    return parsed;
  }
  const addrs = await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error('Resolved host address is not publicly routable.');
  }
  return parsed;
}

function getParticipantId(user: AuthUser): string | null {
  if (user.role === 'teacher') return String(user.id);
  return user.student_id ? String(user.student_id) : null;
}

export function registerAiAuditPyqRoutes(apiApp: Express, deps: AiAuditDeps): void {
  const { requirePool, requireAuth, requireRole, isValidUuid, asyncHandler } = deps;

  // =========================================================================
  // 1. ADMIN OVERVIEW — Honest real stats + official PYQ progress
  // =========================================================================
  apiApp.get(
    '/api/ai-audit/overview',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const [statsRes, dupRes, byExamRes, byYearRes, bySubjectRes, jobsRes, sourcesRes] = await Promise.all([
        pool.query(
          `SELECT
             COUNT(*)::int AS existing_questions,
             COUNT(*) FILTER (WHERE COALESCE(q.audit_status, 'unaudited') <> 'unaudited')::int AS audited_questions,
             COUNT(*) FILTER (WHERE q.corrected_stem IS NOT NULL OR q.correction_summary IS NOT NULL)::int AS corrected_questions,
             COUNT(*) FILTER (WHERE q.approval_status = 'approved' AND COALESCE(q.is_flagged, false) = false AND NULLIF(TRIM(COALESCE(q.correct_option_label, q.correct_answer_text, '')), '') IS NOT NULL)::int AS verified_questions,
             COUNT(*) FILTER (WHERE q.approval_status = 'pending_review' OR COALESCE(q.is_flagged, false) = true OR q.audit_status = 'needs_review' OR q.answer_key_status = 'conflict')::int AS needs_review_questions,
             COUNT(*) FILTER (WHERE length(TRIM(COALESCE(q.explanation, ''))) < 18 AND length(TRIM(COALESCE(q.detailed_solution, ''))) < 18)::int AS missing_solutions,
             COUNT(*) FILTER (WHERE COALESCE(q.has_diagram, false) = true OR EXISTS (SELECT 1 FROM public.question_assets qa WHERE qa.question_id = q.id))::int AS diagram_based_questions,
             COUNT(*) FILTER (WHERE q.created_at >= now() - interval '30 days')::int AS newly_imported_30d,
             COUNT(*) FILTER (WHERE (COALESCE(q.is_pyq, false) = true OR q.source_pdf_id IS NOT NULL) AND q.approval_status = 'approved' AND COALESCE(q.practice_published, false) = true)::int AS total_published_pyqs,
             COUNT(*) FILTER (WHERE q.approval_status = 'approved' AND COALESCE(q.practice_published, false) = true)::int AS total_published_all
           FROM public.questions q
           WHERE q.source_bank_question_id IS NULL AND COALESCE(q.is_archived, false) = false`
        ),
        pool.query(
          `SELECT COALESCE(SUM(cnt - 1), 0)::int AS dup_count
           FROM (
             SELECT lower(regexp_replace(TRIM(COALESCE(q.${qCols.textCol}, '')), '\\s+', ' ', 'g')) AS norm, COUNT(*)::int AS cnt
             FROM public.questions q
             WHERE q.source_bank_question_id IS NULL AND COALESCE(q.is_archived, false) = false
               AND length(TRIM(COALESCE(q.${qCols.textCol}, ''))) >= 8
             GROUP BY norm HAVING COUNT(*) > 1
           ) d`
        ),
        pool.query(
          `SELECT
             COALESCE(NULLIF(TRIM(exam_name), ''), NULLIF(TRIM(exam_category), ''), 'Unclassified') AS exam_name,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE approval_status = 'approved' AND COALESCE(practice_published, false) = true)::int AS published,
             COUNT(*) FILTER (WHERE COALESCE(audit_status, 'unaudited') = 'needs_review' OR COALESCE(is_flagged, false) = true)::int AS needs_review
           FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
           GROUP BY 1 ORDER BY total DESC`
        ),
        pool.query(
          `SELECT COALESCE(exam_year, 0)::int AS exam_year, COUNT(*)::int AS total
           FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
           GROUP BY 1 ORDER BY exam_year DESC`
        ),
        pool.query(
          `SELECT COALESCE(NULLIF(TRIM(subject_name), ''), 'Unclassified') AS subject_name, COUNT(*)::int AS total
           FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
           GROUP BY 1 ORDER BY total DESC`
        ),
        pool.query(`SELECT * FROM public.question_audit_jobs ORDER BY created_at DESC LIMIT 10`),
        pool.query(`SELECT * FROM public.pyq_source_catalog ORDER BY exam_name ASC, exam_year DESC NULLS LAST, created_at DESC LIMIT 100`),
      ]);

      const s = statsRes.rows[0] || {};
      const publishedUniquePyqs = Number(s.total_published_pyqs || 0);
      res.json({
        ai_configured: isAiPipelineConfigured(),
        target: {
          min: TARGET_MIN_PYQS,
          max: TARGET_MAX_PYQS,
          current_total_questions: Number(s.existing_questions || 0),
          current_published_pyqs: publishedUniquePyqs,
          progress_pct: Math.min(100, Math.round((publishedUniquePyqs / TARGET_MIN_PYQS) * 1000) / 10),
          remaining_to_min_target: Math.max(0, TARGET_MIN_PYQS - Number(s.existing_questions || 0)),
        },
        stats: {
          existing_questions: Number(s.existing_questions || 0),
          audited_questions: Number(s.audited_questions || 0),
          corrected_questions: Number(s.corrected_questions || 0),
          verified_questions: Number(s.verified_questions || 0),
          needs_review_questions: Number(s.needs_review_questions || 0),
          missing_solutions: Number(s.missing_solutions || 0),
          duplicate_questions: Number(dupRes.rows[0]?.dup_count || 0),
          diagram_based_questions: Number(s.diagram_based_questions || 0),
          newly_imported_30d: Number(s.newly_imported_30d || 0),
          total_published_pyqs: publishedUniquePyqs,
          total_published_all: Number(s.total_published_all || 0),
        },
        breakdown: {
          by_exam: byExamRes.rows,
          by_year: byYearRes.rows,
          by_subject: bySubjectRes.rows,
        },
        recent_jobs: jobsRes.rows,
        pyq_sources: sourcesRes.rows,
      });
    })
  );

  // =========================================================================
  // 2. AUDIT QUEUE LIST (Filterable & paginated)
  // =========================================================================
  apiApp.get(
    '/api/ai-audit/questions',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const exam = typeof req.query.exam === 'string' && req.query.exam !== 'all' ? req.query.exam.trim() : null;
      const subject = typeof req.query.subject === 'string' && req.query.subject !== 'all' ? req.query.subject.trim() : null;
      const chapter = typeof req.query.chapter === 'string' && req.query.chapter !== 'all' ? req.query.chapter.trim() : null;
      const auditStatus = typeof req.query.auditStatus === 'string' && req.query.auditStatus !== 'all' ? req.query.auditStatus.trim() : null;
      const hasDiagram = typeof req.query.hasDiagram === 'string' ? req.query.hasDiagram : 'all';
      const missingSolution = req.query.missingSolution === 'true';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || '40'), 10) || 40, 5), 100);
      const offset = Math.max(Number.parseInt(String(req.query.offset || '0'), 10) || 0, 0);

      const conds: string[] = ['q.source_bank_question_id IS NULL', 'COALESCE(q.is_archived, false) = false'];
      const params: unknown[] = [];
      if (exam) {
        params.push(exam);
        conds.push(`COALESCE(NULLIF(TRIM(q.exam_name), ''), NULLIF(TRIM(q.exam_category), '')) = $${params.length}`);
      }
      if (subject) {
        params.push(subject);
        conds.push(`COALESCE(NULLIF(TRIM(q.subject_name), ''), 'Unclassified') = $${params.length}`);
      }
      if (chapter) {
        params.push(chapter);
        conds.push(`q.chapter_name = $${params.length}`);
      }
      if (auditStatus === 'needs_review') {
        conds.push(`(q.audit_status = 'needs_review' OR COALESCE(q.is_flagged, false) = true OR q.approval_status = 'pending_review')`);
      } else if (auditStatus === 'unaudited') {
        conds.push(`COALESCE(q.audit_status, 'unaudited') = 'unaudited'`);
      } else if (auditStatus === 'verified') {
        conds.push(`q.approval_status = 'approved' AND COALESCE(q.is_flagged, false) = false`);
      } else if (auditStatus === 'corrected') {
        conds.push(`q.corrected_stem IS NOT NULL`);
      } else if (auditStatus === 'published') {
        conds.push(`q.approval_status = 'approved' AND COALESCE(q.practice_published, false) = true`);
      } else if (auditStatus === 'conflict') {
        conds.push(`q.answer_key_status = 'conflict'`);
      }
      if (hasDiagram === 'true') {
        conds.push(`(COALESCE(q.has_diagram, false) = true OR EXISTS (SELECT 1 FROM public.question_assets qa WHERE qa.question_id = q.id))`);
      } else if (hasDiagram === 'false') {
        conds.push(`COALESCE(q.has_diagram, false) = false AND NOT EXISTS (SELECT 1 FROM public.question_assets qa WHERE qa.question_id = q.id)`);
      }
      if (missingSolution) {
        conds.push(`length(TRIM(COALESCE(q.explanation, ''))) < 18 AND length(TRIM(COALESCE(q.detailed_solution, ''))) < 18`);
      }
      if (search) {
        params.push(`%${search}%`);
        conds.push(`(q.${qCols.textCol} ILIKE $${params.length} OR COALESCE(q.chapter_name, '') ILIKE $${params.length} OR COALESCE(q.topic, '') ILIKE $${params.length})`);
      }

      const whereSql = conds.join(' AND ');
      const countRes = await pool.query(`SELECT COUNT(*)::int AS c FROM public.questions q WHERE ${whereSql}`, params);

      params.push(limit, offset);
      const rowsRes = await pool.query(
        `SELECT q.id, q.question_code, q.${qCols.textCol} AS stem, q.original_stem, q.corrected_stem,
                q.question_type, COALESCE(NULLIF(TRIM(q.exam_name), ''), q.exam_category) AS exam_name,
                q.subject_name, q.chapter_name, q.topic, q.difficulty_label, q.difficulty,
                q.approval_status, COALESCE(q.practice_published, false) AS practice_published,
                COALESCE(q.is_flagged, false) AS is_flagged, q.flag_reason,
                q.correct_option_label, q.official_answer_label, q.verified_answer_label, q.correct_answer_text,
                q.answer_key_status, q.explanation, q.detailed_solution, q.formula_used, q.concept_tested, q.diagram_explanation,
                q.source_authority, q.source_url, q.exam_year, q.exam_shift, q.paper_code, q.reuse_status,
                COALESCE(q.is_pyq, false) AS is_pyq, q.audit_status, q.ai_confidence, q.ocr_confidence, q.correction_summary,
                COALESCE(q.has_diagram, false) AS has_diagram,
                (SELECT COUNT(*)::int FROM public.question_assets qa WHERE qa.question_id = q.id) AS asset_count
         FROM public.questions q
         WHERE ${whereSql}
         ORDER BY (CASE WHEN q.answer_key_status = 'conflict' THEN 0 WHEN COALESCE(q.is_flagged, false) = true THEN 1 WHEN q.audit_status = 'needs_review' THEN 2 WHEN q.approval_status = 'pending_review' THEN 3 ELSE 4 END),
                  q.updated_at DESC NULLS LAST, q.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const qIds = rowsRes.rows.map((r) => String(r.id));
      const optsByQ = new Map<string, Array<{ id: string; label: string; text: string }>>();
      const assetsByQ = new Map<string, Array<{ id: string; url: string; caption: string | null }>>();
      if (qIds.length > 0) {
        const [optsRes, assetsRes] = await Promise.all([
          pool.query(
            `SELECT id, question_id, option_label, option_text FROM public.question_options WHERE question_id = ANY($1::uuid[]) ORDER BY "${qCols.orderCol}" ASC, option_label ASC`,
            [qIds]
          ),
          pool.query(
            `SELECT id, question_id, caption FROM public.question_assets WHERE question_id = ANY($1::uuid[]) ORDER BY display_order ASC, created_at ASC`,
            [qIds]
          ),
        ]);
        for (const o of optsRes.rows) {
          const list = optsByQ.get(String(o.question_id)) || [];
          list.push({ id: String(o.id), label: String(o.option_label || ''), text: String(o.option_text || '') });
          optsByQ.set(String(o.question_id), list);
        }
        for (const a of assetsRes.rows) {
          const list = assetsByQ.get(String(a.question_id)) || [];
          list.push({ id: String(a.id), url: `/api/question-bank/assets/${a.id}`, caption: a.caption || null });
          assetsByQ.set(String(a.question_id), list);
        }
      }

      res.json({
        total: Number(countRes.rows[0]?.c || 0),
        items: rowsRes.rows.map((r) => ({
          ...r,
          options: optsByQ.get(String(r.id)) || [],
          assets: assetsByQ.get(String(r.id)) || [],
        })),
      });
    })
  );

  // =========================================================================
  // 3. BULK DETERMINISTIC AUDIT JOB (processes ALL existing questions in batches of 150)
  // =========================================================================
  apiApp.post(
    '/api/ai-audit/jobs/start',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        exam: z.string().optional(),
        subject: z.string().optional(),
        chapter: z.string().optional(),
        onlyUnaudited: z.boolean().optional().default(false),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid audit scope.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const conds: string[] = ['q.source_bank_question_id IS NULL', 'COALESCE(q.is_archived, false) = false'];
      const params: unknown[] = [];
      if (d.exam && d.exam !== 'all') {
        params.push(d.exam);
        conds.push(`COALESCE(NULLIF(TRIM(q.exam_name), ''), NULLIF(TRIM(q.exam_category), '')) = $${params.length}`);
      }
      if (d.subject && d.subject !== 'all') {
        params.push(d.subject);
        conds.push(`q.subject_name = $${params.length}`);
      }
      if (d.chapter && d.chapter !== 'all') {
        params.push(d.chapter);
        conds.push(`q.chapter_name = $${params.length}`);
      }
      if (d.onlyUnaudited) {
        conds.push(`COALESCE(q.audit_status, 'unaudited') = 'unaudited'`);
      }

      const whereSql = conds.join(' AND ');
      const totalRes = await pool.query(`SELECT COUNT(*)::int AS c FROM public.questions q WHERE ${whereSql}`, params);
      const total = Number(totalRes.rows[0]?.c || 0);

      const jobIns = await pool.query(
        `INSERT INTO public.question_audit_jobs (created_by_account_id, job_type, scope_json, status, total_questions)
         VALUES ($1, 'deterministic', $2::jsonb, 'running', $3) RETURNING *`,
        [req.user!.id, JSON.stringify(d), total]
      );
      const jobId = String(jobIns.rows[0].id);

      const batchSize = 150;
      let offset = 0;
      let processed = 0;
      let verified = 0;
      let needsReview = 0;
      let missingSolutions = 0;
      let duplicates = 0;
      const seenHashes = new Set<string>();

      while (offset < total) {
        const batchParams = [...params, batchSize, offset];
        const batchRes = await pool.query(
          `SELECT q.id, q.${qCols.textCol} AS stem, q.question_type, q.subject_name, q.chapter_name,
                  q.correct_option_label, q.correct_answer_text, q.explanation, q.detailed_solution, q.is_ai_generated,
                  (SELECT COUNT(*)::int FROM public.question_assets qa WHERE qa.question_id = q.id) AS asset_count
           FROM public.questions q
           WHERE ${whereSql}
           ORDER BY q.created_at ASC, q.id ASC
           LIMIT $${batchParams.length - 1} OFFSET $${batchParams.length}`,
          batchParams
        );
        if (batchRes.rows.length === 0) break;

        const qIds = batchRes.rows.map((r) => String(r.id));
        const optsRes = await pool.query(
          `SELECT question_id, option_label, option_text FROM public.question_options WHERE question_id = ANY($1::uuid[])`,
          [qIds]
        );
        const optsMap = new Map<string, Array<{ label: string; text: string }>>();
        for (const o of optsRes.rows) {
          const list = optsMap.get(String(o.question_id)) || [];
          list.push({ label: String(o.option_label || ''), text: String(o.option_text || '') });
          optsMap.set(String(o.question_id), list);
        }

        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          for (const row of batchRes.rows) {
            const opts = optsMap.get(String(row.id)) || [];
            const qc = validateQuestionQuality({
              stem: String(row.stem || ''),
              question_type: row.question_type,
              subject_name: row.subject_name,
              chapter_name: row.chapter_name,
              options: opts.map((o) => ({ label: o.label, text: o.text, is_correct: row.correct_option_label === o.label })),
              correct_option_label: row.correct_option_label,
              correct_answer_text: row.correct_answer_text,
              explanation: row.detailed_solution || row.explanation || '',
              asset_count: Number(row.asset_count || 0),
              is_ai_generated: Boolean(row.is_ai_generated),
              manually_verified: false,
            });
            const isDup = seenHashes.has(qc.normalized_hash);
            seenHashes.add(qc.normalized_hash);
            if (isDup) duplicates++;
            if (qc.missing_explanation) missingSolutions++;

            const status = qc.ok && !isDup ? 'verified' : 'needs_review';
            if (status === 'verified') verified++;
            else needsReview++;

            const reason = [...qc.issues, isDup ? 'Duplicate normalized stem detected.' : ''].filter(Boolean).join(' | ') || null;
            await client.query(
              `UPDATE public.questions
               SET audit_status = $1,
                   audited_at = now(),
                   original_stem = COALESCE(original_stem, ${qCols.textCol}),
                   is_flagged = CASE WHEN $2 THEN true ELSE is_flagged END,
                   flag_reason = CASE WHEN $3::text IS NOT NULL THEN left($3::text, 500) ELSE flag_reason END
               WHERE id = $4`,
              [status, status === 'needs_review', reason, row.id]
            );
            processed++;
          }
          await client.query(
            `UPDATE public.question_audit_jobs
             SET cursor_offset = $1, processed_count = $2, verified_count = $3,
                 needs_review_count = $4, duplicate_count = $5, missing_solution_count = $6, updated_at = now()
             WHERE id = $7`,
            [offset + batchRes.rows.length, processed, verified, needsReview, duplicates, missingSolutions, jobId]
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          await pool.query(
            `UPDATE public.question_audit_jobs SET status = 'failed', error_message = $1, updated_at = now() WHERE id = $2`,
            [err instanceof Error ? err.message : 'Batch failed', jobId]
          );
          throw err;
        } finally {
          client.release();
        }
        offset += batchRes.rows.length;
      }

      const finalJob = await pool.query(
        `UPDATE public.question_audit_jobs
         SET status = 'completed', completed_at = now(), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [jobId]
      );
      res.json({ job: finalJob.rows[0] });
    })
  );

  // =========================================================================
  // 4. SINGLE-QUESTION AI AUDIT, CORRECTION, SOLVE & SOLUTION (Gemini)
  // =========================================================================
  apiApp.post(
    '/api/ai-audit/questions/:id/ai-audit',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      if (!isAiPipelineConfigured()) {
        res.status(503).json({ error: 'GEMINI_API_KEY is not configured in server environment.' });
        return;
      }
      if (!checkAiRateLimit(req.user!.id, 25)) {
        res.status(429).json({ error: 'AI rate limit reached. Please wait a minute and try again.' });
        return;
      }
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const qRes = await pool.query(
        `SELECT id, ${qCols.textCol} AS stem, question_type, exam_name, exam_category, subject_name, chapter_name,
                correct_option_label, official_answer_label, correct_answer_text, explanation, has_diagram
         FROM public.questions WHERE id = $1`,
        [req.params.id]
      );
      const q = qRes.rows[0];
      if (!q) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }

      const [optsRes, assetsRes] = await Promise.all([
        pool.query(
          `SELECT option_label AS label, option_text AS text FROM public.question_options WHERE question_id = $1 ORDER BY "${qCols.orderCol}" ASC, option_label ASC`,
          [q.id]
        ),
        pool.query(
          `SELECT b.content_bytea, b.mime_type
           FROM public.question_assets qa
           JOIN public.question_asset_blobs b ON b.asset_id = qa.id
           WHERE qa.question_id = $1
           ORDER BY qa.display_order ASC LIMIT 2`,
          [q.id]
        ).catch(() => ({ rows: [] })),
      ]);

      const diagramImages = assetsRes.rows
        .filter((r) => r.content_bytea)
        .map((r) => ({
          mime_type: String(r.mime_type || 'image/png'),
          base64: Buffer.from(r.content_bytea).toString('base64'),
        }));

      const result = await auditAndCorrectQuestionWithAI({
        id: String(q.id),
        stem: String(q.stem || ''),
        question_type: q.question_type,
        exam_name: q.exam_name || q.exam_category,
        subject_name: q.subject_name,
        chapter_name: q.chapter_name,
        options: optsRes.rows.map((o) => ({ label: String(o.label || ''), text: String(o.text || '') })),
        existing_answer_label: q.correct_option_label,
        official_answer_label: q.official_answer_label,
        correct_answer_text: q.correct_answer_text,
        explanation: q.explanation,
        has_diagram: Boolean(q.has_diagram || diagramImages.length > 0),
        diagram_images: diagramImages,
      });

      const refAns = q.official_answer_label || q.correct_option_label || q.correct_answer_text || null;
      const keyStatus = !refAns
        ? 'needs_review'
        : result.ai.answer_matches_existing
        ? 'matched_official'
        : 'conflict';

      // Store proposal + preserve original WITHOUT silently overwriting live question text
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE public.questions
           SET original_stem = COALESCE(original_stem, ${qCols.textCol}),
               original_options_json = COALESCE(original_options_json, $1::jsonb),
               corrected_stem = $2,
               corrected_options_json = $3::jsonb,
               verified_answer_label = $4,
               answer_key_status = $5,
               detailed_solution = $6,
               formula_used = $7,
               concept_tested = $8,
               diagram_explanation = $9,
               ai_confidence = $10,
               audit_status = $11,
               audited_at = now(),
               correction_summary = $12,
               is_flagged = CASE WHEN $11 = 'needs_review' THEN true ELSE is_flagged END,
               flag_reason = CASE WHEN $13::text <> '' THEN left($13::text, 500) ELSE flag_reason END
           WHERE id = $14`,
          [
            JSON.stringify(optsRes.rows),
            result.ai.corrected_stem,
            JSON.stringify(result.ai.corrected_options),
            result.ai.ai_solved_answer,
            keyStatus,
            result.ai.detailed_solution,
            result.ai.formula_used || null,
            result.ai.concept_tested || null,
            result.ai.diagram_explanation || null,
            Math.round(result.ai.confidence * 100),
            result.final_status,
            result.ai.changes_made.join('; ') || 'Audited with AI solver',
            result.final_reason,
            q.id,
          ]
        );
        await client.query(
          `INSERT INTO public.question_correction_logs (
             question_id, actor_account_id, actor_type, original_stem, new_stem,
             original_options_json, new_options_json, original_answer, ai_answer, official_answer,
             changes_json, confidence, decision, reason
           ) VALUES ($1,$2,'ai',$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10::jsonb,$11,$12,$13)`,
          [
            q.id,
            req.user!.id,
            q.stem,
            result.ai.corrected_stem,
            JSON.stringify(optsRes.rows),
            JSON.stringify(result.ai.corrected_options),
            q.correct_option_label || q.correct_answer_text || null,
            result.ai.ai_solved_answer,
            q.official_answer_label || null,
            JSON.stringify(result.ai.changes_made),
            Math.round(result.ai.confidence * 100),
            result.final_status === 'verified' ? 'proposed' : 'needs_review',
            result.final_reason || null,
          ]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      res.json({
        question_id: q.id,
        original: {
          stem: q.stem,
          options: optsRes.rows,
          answer: refAns,
        },
        proposal: result.ai,
        final_status: result.final_status,
        final_reason: result.final_reason,
        answer_key_status: keyStatus,
      });
    })
  );

  // =========================================================================
  // 5. APPLY ADMIN-APPROVED CORRECTION (transactional + immutable audit log)
  // =========================================================================
  apiApp.post(
    '/api/ai-audit/questions/:id/apply-fix',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const schema = z.object({
        stem: z.string().min(6).max(4000),
        options: z.array(z.object({ label: z.string().min(1).max(4), text: z.string().min(1).max(1500) })).optional(),
        correct_option_label: z.string().max(10).nullable().optional(),
        official_answer_label: z.string().max(10).nullable().optional(),
        explanation: z.string().max(2000).optional().default(''),
        detailed_solution: z.string().max(6000).optional().default(''),
        formula_used: z.string().max(600).optional().nullable(),
        concept_tested: z.string().max(300).optional().nullable(),
        diagram_explanation: z.string().max(1500).optional().nullable(),
        difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
        topic: z.string().max(200).optional().nullable(),
        exam_year: z.coerce.number().int().min(1990).max(2035).optional().nullable(),
        exam_shift: z.string().max(100).optional().nullable(),
        paper_code: z.string().max(80).optional().nullable(),
        approve_and_publish: z.boolean().optional().default(false),
        reason: z.string().max(500).optional().default('Admin reviewed and applied correction.'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please check corrected question fields.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const curRes = await client.query(
          `SELECT id, ${qCols.textCol} AS stem, question_type, subject_name, chapter_name,
                  correct_option_label, official_answer_label, correct_answer_text, is_ai_generated,
                  (SELECT COUNT(*)::int FROM public.question_assets qa WHERE qa.question_id = id) AS asset_count
           FROM public.questions WHERE id = $1`,
          [req.params.id]
        );
        const cur = curRes.rows[0];
        if (!cur) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Question not found.' });
          return;
        }
        const curOptsRes = await client.query(
          `SELECT option_label AS label, option_text AS text FROM public.question_options WHERE question_id = $1 ORDER BY "${qCols.orderCol}" ASC`,
          [cur.id]
        );

        const effOptions = d.options && d.options.length > 0 ? d.options : curOptsRes.rows;
        const effCorrect =
          d.correct_option_label !== undefined
            ? (d.correct_option_label || '').toUpperCase().trim() || null
            : cur.correct_option_label;

        if (d.approve_and_publish) {
          const qc = validateQuestionQuality({
            stem: d.stem.trim(),
            question_type: cur.question_type || 'single_mcq',
            subject_name: cur.subject_name,
            chapter_name: cur.chapter_name,
            options: effOptions.map((o: { label: string; text: string }) => ({
              label: o.label.toUpperCase(),
              text: o.text,
              is_correct: effCorrect === o.label.toUpperCase(),
            })),
            correct_option_label: effCorrect,
            correct_answer_text: cur.correct_answer_text,
            explanation: d.explanation || d.detailed_solution || '',
            asset_count: Number(cur.asset_count || 0),
            is_ai_generated: Boolean(cur.is_ai_generated),
            manually_verified: true,
          });
          if (!qc.ok) {
            await client.query('ROLLBACK');
            res.status(400).json({ error: `Cannot publish yet: ${qc.issues.join(' ')}`, issues: qc.issues });
            return;
          }
        }

        await client.query(
          `UPDATE public.questions
           SET original_stem = COALESCE(original_stem, ${qCols.textCol}),
               original_options_json = COALESCE(original_options_json, $1::jsonb),
               ${qCols.textCol} = $2,
               corrected_stem = $2,
               corrected_options_json = $3::jsonb,
               correct_option_label = $4,
               official_answer_label = COALESCE($5, official_answer_label),
               verified_answer_label = $4,
               answer_key_status = CASE WHEN $5 IS NOT NULL AND $4 = $5 THEN 'matched_official' WHEN $4 IS NOT NULL THEN 'revised_official' ELSE answer_key_status END,
               explanation = $6,
               detailed_solution = $7,
               formula_used = $8,
               concept_tested = $9,
               diagram_explanation = $10,
               difficulty = COALESCE($11, difficulty),
               difficulty_label = COALESCE($11, difficulty_label),
               topic = COALESCE($12, topic),
               exam_year = COALESCE($13, exam_year),
               exam_shift = COALESCE($14, exam_shift),
               paper_code = COALESCE($15, paper_code),
               audit_status = CASE WHEN $16 THEN 'verified' ELSE 'corrected' END,
               audited_at = now(),
               is_flagged = CASE WHEN $16 THEN false ELSE is_flagged END,
               flag_reason = CASE WHEN $16 THEN NULL ELSE flag_reason END,
               approval_status = CASE WHEN $16 THEN 'approved' ELSE approval_status END,
               practice_published = CASE WHEN $16 THEN true ELSE practice_published END,
               practice_published_at = CASE WHEN $16 THEN COALESCE(practice_published_at, now()) ELSE practice_published_at END,
               reviewed_by_account_id = $17,
               reviewed_at = now(),
               updated_at = now()
           WHERE id = $18`,
          [
            JSON.stringify(curOptsRes.rows),
            d.stem.trim(),
            JSON.stringify(effOptions),
            effCorrect,
            d.official_answer_label ? d.official_answer_label.toUpperCase().trim() : null,
            d.explanation.trim(),
            d.detailed_solution.trim(),
            d.formula_used || null,
            d.concept_tested || null,
            d.diagram_explanation || null,
            d.difficulty || null,
            d.topic || null,
            d.exam_year ?? null,
            d.exam_shift || null,
            d.paper_code || null,
            d.approve_and_publish,
            req.user!.id,
            cur.id,
          ]
        );

        if (d.options && d.options.length > 0) {
          for (let i = 0; i < d.options.length; i++) {
            const opt = d.options[i];
            const lbl = opt.label.toUpperCase().trim();
            const upd = await client.query(
              `UPDATE public.question_options SET option_text = $1 WHERE question_id = $2 AND option_label = $3`,
              [opt.text.trim(), cur.id, lbl]
            );
            if ((upd.rowCount || 0) === 0) {
              await client.query(
                `INSERT INTO public.question_options (question_id, option_label, option_text, "${qCols.orderCol}") VALUES ($1,$2,$3,$4)`,
                [cur.id, lbl, opt.text.trim(), i + 1]
              );
            }
          }
        }
        if (effCorrect) {
          await client.query(`DELETE FROM public.answer_keys WHERE question_id = $1`, [cur.id]);
          const optRow = await client.query(
            `SELECT id FROM public.question_options WHERE question_id = $1 AND option_label = $2 LIMIT 1`,
            [cur.id, effCorrect]
          );
          if (optRow.rows[0]) {
            await client.query(
              `INSERT INTO public.answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
              [cur.id, optRow.rows[0].id]
            );
          }
        }

        await client.query(
          `INSERT INTO public.question_correction_logs (
             question_id, actor_account_id, actor_type, original_stem, new_stem,
             original_options_json, new_options_json, original_answer, new_answer,
             official_answer, decision, reason
           ) VALUES ($1,$2,'admin',$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11)`,
          [
            cur.id,
            req.user!.id,
            cur.stem,
            d.stem.trim(),
            JSON.stringify(curOptsRes.rows),
            JSON.stringify(effOptions),
            cur.correct_option_label || null,
            effCorrect,
            d.official_answer_label || cur.official_answer_label || null,
            d.approve_and_publish ? 'approved' : 'applied',
            d.reason,
          ]
        );

        await client.query('COMMIT');
        res.json({ ok: true, id: cur.id, published: d.approve_and_publish });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // =========================================================================
  // 6. CORRECTION AUDIT LOG & DUPLICATES & BULK PUBLISH & CSV EXPORT
  // =========================================================================
  apiApp.get(
    '/api/ai-audit/questions/:id/audit-log',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const rows = await pool.query(
        `SELECT * FROM public.question_correction_logs WHERE question_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [req.params.id]
      );
      res.json({ items: rows.rows });
    })
  );

  apiApp.get(
    '/api/ai-audit/duplicates',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const rows = await pool.query(
        `SELECT
           lower(regexp_replace(TRIM(COALESCE(${qCols.textCol}, '')), '\\s+', ' ', 'g')) AS norm_stem,
           COUNT(*)::int AS count,
           ARRAY_AGG(id::text ORDER BY created_at ASC) AS question_ids,
           MIN(${qCols.textCol}) AS sample_stem,
           ARRAY_AGG(DISTINCT COALESCE(exam_name, exam_category, 'General')) AS exams,
           ARRAY_AGG(DISTINCT COALESCE(subject_name, 'General')) AS subjects
         FROM public.questions
         WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
           AND length(TRIM(COALESCE(${qCols.textCol}, ''))) >= 10
         GROUP BY norm_stem
         HAVING COUNT(*) > 1
         ORDER BY count DESC
         LIMIT 100`
      );
      res.json({ groups: rows.rows });
    })
  );

  apiApp.post(
    '/api/ai-audit/questions/bulk-publish',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({ questionIds: z.array(z.string().uuid()).min(1).max(200) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Select 1 to 200 question IDs to publish.' });
        return;
      }
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const upd = await client.query(
          `UPDATE public.questions
           SET approval_status = 'approved',
               practice_published = true,
               practice_published_at = COALESCE(practice_published_at, now()),
               audit_status = 'verified',
               reviewed_by_account_id = $1,
               reviewed_at = now(),
               updated_at = now()
           WHERE id = ANY($2::uuid[])
             AND COALESCE(is_flagged, false) = false
             AND answer_key_status <> 'conflict'
             AND NULLIF(TRIM(COALESCE(correct_option_label, correct_answer_text, '')), '') IS NOT NULL
             AND (length(TRIM(COALESCE(explanation, ''))) >= 18 OR length(TRIM(COALESCE(detailed_solution, ''))) >= 18)`,
          [req.user!.id, parsed.data.questionIds]
        );
        await client.query('COMMIT');
        res.json({
          ok: true,
          published_count: upd.rowCount || 0,
          skipped_count: parsed.data.questionIds.length - (upd.rowCount || 0),
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  apiApp.get(
    '/api/ai-audit/report/export',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const rows = await pool.query(
        `SELECT question_code, COALESCE(exam_name, exam_category) AS exam_name, subject_name, chapter_name,
                exam_year, approval_status, audit_status, answer_key_status, correct_option_label,
                official_answer_label, is_flagged, flag_reason,
                CASE WHEN length(TRIM(COALESCE(explanation,''))) >= 18 OR length(TRIM(COALESCE(detailed_solution,''))) >= 18 THEN 'Yes' ELSE 'Missing' END AS has_solution,
                has_diagram, is_pyq, source_authority, source_url, left(${qCols.textCol}, 180) AS stem_preview
         FROM public.questions
         WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
         ORDER BY exam_name ASC, subject_name ASC, created_at DESC
         LIMIT 10000`
      );
      const headers = [
        'Question Code', 'Exam', 'Subject', 'Chapter', 'Year', 'Approval Status', 'Audit Status',
        'Answer Key Status', 'Answer Key', 'Official Key', 'Flagged', 'Flag Reason', 'Has Solution',
        'Has Diagram', 'Is PYQ', 'Source Authority', 'Source URL', 'Stem Preview',
      ];
      const lines = [
        headers.map(csvCell).join(','),
        ...rows.rows.map((r) =>
          [
            r.question_code, r.exam_name, r.subject_name, r.chapter_name, r.exam_year, r.approval_status,
            r.audit_status, r.answer_key_status, r.correct_option_label, r.official_answer_label,
            r.is_flagged, r.flag_reason, r.has_solution, r.has_diagram, r.is_pyq, r.source_authority,
            r.source_url, r.stem_preview,
          ].map(csvCell).join(',')
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="eduvista-question-quality-report.csv"');
      res.send(lines.join('\n'));
    })
  );

  // =========================================================================
  // 7. OFFICIAL PYQ SOURCE REGISTRY, SAFE URL IMPORTER & MULTIMODAL OCR
  // =========================================================================
  apiApp.get(
    '/api/ai-audit/pyq-sources',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const [sourcesRes, importsRes] = await Promise.all([
        pool.query(`SELECT * FROM public.pyq_source_catalog ORDER BY exam_name ASC, exam_year DESC NULLS LAST, created_at DESC`),
        pool.query(
          `SELECT id, filename, exam_name, subject_name, standard, status, total_pages, total_detected, total_imported, total_flagged,
                  source_authority, source_url, exam_year, exam_shift, paper_code, reuse_status, created_at
           FROM public.question_bank_sources
           ORDER BY created_at DESC LIMIT 40`
        ),
      ]);
      res.json({ sources: sourcesRes.rows, imports: importsRes.rows });
    })
  );

  apiApp.post(
    '/api/ai-audit/pyq-sources/register-url',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        authority_name: z.string().min(2).max(160),
        exam_name: z.enum(['MHT-CET', 'JEE Main', 'JEE Advanced', 'NEET UG', 'Other']),
        official_portal_url: z.string().url(),
        document_url: z.string().url().optional().nullable(),
        answer_key_url: z.string().url().optional().nullable(),
        exam_year: z.coerce.number().int().min(2000).max(2035).optional().nullable(),
        exam_session: z.string().max(80).optional().nullable(),
        exam_shift: z.string().max(80).optional().nullable(),
        paper_code: z.string().max(80).optional().nullable(),
        reuse_status: z.enum(['official_archive', 'permitted_educational', 'internal_only', 'restricted_metadata_only']).default('official_archive'),
        availability_status: z.enum(['available', 'imported', 'unavailable', 'restricted', 'pending_upload']).default('pending_upload'),
        notes: z.string().max(1000).optional().nullable(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please enter valid source URL and metadata.' });
        return;
      }
      const d = parsed.data;
      await assertSafePublicHttpsUrl(d.official_portal_url);
      if (d.document_url) await assertSafePublicHttpsUrl(d.document_url);
      if (d.answer_key_url) await assertSafePublicHttpsUrl(d.answer_key_url);

      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const ins = await pool.query(
        `INSERT INTO public.pyq_source_catalog (
           authority_name, exam_name, official_portal_url, exam_year, exam_session, exam_shift,
           paper_code, document_url, answer_key_url, availability_status, reuse_status, notes, created_by_account_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [
          d.authority_name, d.exam_name, d.official_portal_url, d.exam_year ?? null, d.exam_session || null,
          d.exam_shift || null, d.paper_code || null, d.document_url || null, d.answer_key_url || null,
          d.availability_status, d.reuse_status, d.notes || null, req.user!.id,
        ]
      );
      res.status(201).json({ item: ins.rows[0] });
    })
  );

  // Upload scanned PDF or page image directly -> Gemini Vision OCR -> saves as pending_review PYQs
  apiApp.post(
    '/api/ai-audit/ocr-upload',
    requireAuth,
    requireRole('superadmin', 'owner'),
    (req, res, next) => {
      uploadPdfOrImage.single('file')(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'Upload a PDF, PNG, JPG, or WEBP file (max 15 MB).' });
          return;
        }
        next();
      });
    },
    asyncHandler(async (req, res) => {
      if (!isAiPipelineConfigured()) {
        res.status(503).json({ error: 'GEMINI_API_KEY is not configured in server environment.' });
        return;
      }
      if (!checkAiRateLimit(req.user!.id, 10)) {
        res.status(429).json({ error: 'OCR rate limit reached. Wait a minute before uploading another file.' });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Attach a scanned PDF or question paper page image.' });
        return;
      }
      const examName = String(req.body?.exam_name || 'MHT-CET').trim();
      const subjectName = String(req.body?.subject_name || 'Physics').trim();
      const standard = String(req.body?.standard || '12').trim();
      const examYear = req.body?.exam_year ? Number.parseInt(String(req.body.exam_year), 10) : null;
      const examShift = String(req.body?.exam_shift || '').trim() || null;
      const paperCode = String(req.body?.paper_code || '').trim() || null;
      const sourceAuthority = String(req.body?.source_authority || '').trim() || null;
      const sourceUrl = String(req.body?.source_url || '').trim() || null;
      const pageNumber = req.body?.page_number ? Number.parseInt(String(req.body.page_number), 10) : null;

      if (sourceUrl) {
        await assertSafePublicHttpsUrl(sourceUrl);
      }

      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const fkCols = await getQuestionFkColumns(pool);

      const extraction = await extractQuestionsFromPdfWithVision({
        base64Data: file.buffer.toString('base64'),
        mimeType: file.mimetype,
        examName,
        defaultSubject: subjectName,
        pageNumber,
      });

      const client = await pool.connect();
      let inserted = 0;
      let duplicates = 0;
      let flagged = 0;
      let sourceId: string;

      try {
        await client.query('BEGIN');
        const srcIns = await client.query(
          `INSERT INTO public.question_bank_sources (
             filename, exam_name, subject_name, standard, status, total_pages, total_detected,
             extraction_method, source_authority, source_url, exam_year, exam_shift, paper_code,
             reuse_status, is_pyq, created_by_account_id
           ) VALUES ($1,$2,$3,$4,'review_required',1,$5,'gemini_vision_ocr',$6,$7,$8,$9,$10,'official_archive',true,$11)
           RETURNING id`,
          [
            file.originalname.slice(0, 200), examName, subjectName, standard, extraction.questions.length,
            sourceAuthority, sourceUrl, Number.isFinite(examYear) ? examYear : null, examShift, paperCode, req.user!.id,
          ]
        );
        sourceId = String(srcIns.rows[0].id);

        for (const q of extraction.questions) {
          const fingerprint = crypto.createHash('sha256').update(computeStemHash(q.stem)).digest('hex').slice(0, 32);
          const resolved = await resolveAndEnsureChapterHierarchy(client, {
            examName,
            subjectName: q.subject_name || subjectName,
            chapterName: q.chapter_name || 'General',
            standard,
          });
          const needsFlag = Boolean(q.needs_review || q.has_diagram || !q.answer_label_if_printed || q.ocr_confidence < 0.8);
          const reasonParts = [
            q.review_reason,
            q.has_diagram ? `Diagram detected (${q.diagram_caption || 'attach original PDF crop'}).` : '',
            !q.answer_label_if_printed ? 'Official answer key not printed on page — verify before publish.' : '',
          ].filter(Boolean);

          const cols = [
            qCols.textCol, 'question_type', 'difficulty', 'difficulty_label', 'marks',
            'source_method', 'approval_status', 'exam_name', 'exam_category', 'subject_name',
            'standard', 'chapter_name', 'topic', 'source_pdf_id', 'original_question_number',
            'source_page_number', 'correct_option_label', 'official_answer_label', 'has_diagram',
            'is_flagged', 'flag_reason', 'import_fingerprint', 'created_by_account_id',
            'is_pyq', 'source_authority', 'source_url', 'exam_year', 'exam_shift', 'paper_code',
            'ocr_confidence', 'audit_status', 'reuse_status', 'practice_published',
          ];
          const vals: unknown[] = [
            q.stem.trim(), q.question_type, q.difficulty, q.difficulty, 1,
            'ocr_vision', 'pending_review', examName, examName, q.subject_name || subjectName,
            standard, q.chapter_name || 'General', q.topic || null, sourceId, q.original_question_number ?? null,
            pageNumber ?? 1, q.answer_label_if_printed?.toUpperCase() || null, q.answer_label_if_printed?.toUpperCase() || null,
            q.has_diagram, needsFlag, reasonParts.join(' | ').slice(0, 500) || null, fingerprint, req.user!.id,
            true, sourceAuthority, sourceUrl, Number.isFinite(examYear) ? examYear : null, examShift, paperCode,
            Math.round(q.ocr_confidence * 100), needsFlag ? 'needs_review' : 'unaudited', 'official_archive', false,
          ];
          if (fkCols.hasCourseId) { cols.push('course_id'); vals.push(resolved.courseId); }
          if (fkCols.hasSubjectId) { cols.push('subject_id'); vals.push(resolved.subjectId); }
          if (fkCols.hasChapterId) { cols.push('chapter_id'); vals.push(resolved.chapterId); }

          const ph = vals.map((_, idx) => `$${idx + 1}`).join(',');
          const qIns = await client.query(
            `INSERT INTO public.questions (${cols.join(',')}) VALUES (${ph})
             ON CONFLICT (import_fingerprint) WHERE import_fingerprint IS NOT NULL AND source_bank_question_id IS NULL
             DO NOTHING RETURNING id`,
            vals
          );
          if (!qIns.rows[0]) {
            duplicates++;
            continue;
          }
          const qId = String(qIns.rows[0].id);
          inserted++;
          if (needsFlag) flagged++;

          for (let i = 0; i < q.options.length; i++) {
            const opt = q.options[i];
            const oIns = await client.query(
              `INSERT INTO public.question_options (question_id, option_label, option_text, "${qCols.orderCol}")
               VALUES ($1,$2,$3,$4) RETURNING id`,
              [qId, opt.label.toUpperCase().trim(), opt.text.trim(), i + 1]
            );
            if (q.answer_label_if_printed && opt.label.toUpperCase().trim() === q.answer_label_if_printed.toUpperCase().trim()) {
              await client.query(
                `INSERT INTO public.answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
                [qId, oIns.rows[0].id]
              );
            }
          }
        }

        await client.query(
          `UPDATE public.question_bank_sources SET total_imported = $1, total_duplicates = $2, total_flagged = $3 WHERE id = $4`,
          [inserted, duplicates, flagged, sourceId]
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      res.status(201).json({
        source_id: sourceId,
        detected: extraction.questions.length,
        inserted,
        duplicates,
        flagged,
        page_notes: extraction.page_notes,
      });
    })
  );

  // Attach a real cropped diagram image to any question (preserves original exam diagram)
  apiApp.post(
    '/api/ai-audit/questions/:id/diagram',
    requireAuth,
    requireRole('superadmin', 'owner'),
    (req, res, next) => {
      uploadDiagramImage.single('file')(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'Upload a PNG, JPG, or WEBP diagram image (max 8 MB).' });
          return;
        }
        next();
      });
    },
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Select a diagram image file.' });
        return;
      }
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const caption = String(req.body?.caption || 'Original examination diagram').slice(0, 300);
      const pageNum = req.body?.page_number ? Number.parseInt(String(req.body.page_number), 10) : null;

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const assetIns = await client.query(
          `INSERT INTO public.question_assets (question_id, storage_bucket, original_filename, mime_type, size_bytes, asset_type, page_number, caption, uploaded_by_account_id)
           VALUES ($1,'postgres-storage',$2,$3,$4,'diagram',$5,$6,$7) RETURNING id`,
          [req.params.id, req.file.originalname.slice(0, 180), req.file.mimetype, req.file.size, Number.isFinite(pageNum) ? pageNum : null, caption, req.user!.id]
        );
        const assetId = String(assetIns.rows[0].id);
        await client.query(
          `INSERT INTO public.question_asset_blobs (asset_id, content_bytea, mime_type) VALUES ($1,$2,$3)`,
          [assetId, req.file.buffer, req.file.mimetype]
        );
        await client.query(
          `UPDATE public.questions SET has_diagram = true, diagram_count = COALESCE(diagram_count, 0) + 1 WHERE id = $1`,
          [req.params.id]
        );
        await client.query('COMMIT');
        res.status(201).json({ id: assetId, url: `/api/question-bank/assets/${assetId}` });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // =========================================================================
  // 8. STUDENT / TEACHER COMBINED MULTI-FILTER QUESTION BROWSER & BOOKMARKS
  // =========================================================================
  apiApp.get(
    '/api/practice/questions/browse',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const participantId = getParticipantId(req.user!);
      if (!participantId) {
        res.status(400).json({ error: 'Student or teacher profile required.' });
        return;
      }

      const exam = typeof req.query.exam === 'string' && req.query.exam !== 'all' ? req.query.exam.trim() : null;
      const subject = typeof req.query.subject === 'string' && req.query.subject !== 'all' ? req.query.subject.trim() : null;
      const chapter = typeof req.query.chapter === 'string' && req.query.chapter !== 'all' ? req.query.chapter.trim() : null;
      const year = typeof req.query.year === 'string' && req.query.year !== 'all' ? Number.parseInt(req.query.year, 10) : null;
      const difficulty = typeof req.query.difficulty === 'string' && req.query.difficulty !== 'all' ? req.query.difficulty.trim().toLowerCase() : null;
      const hasDiagram = typeof req.query.hasDiagram === 'string' ? req.query.hasDiagram : 'all';
      const hasSolution = typeof req.query.hasSolution === 'string' ? req.query.hasSolution : 'all';
      const bookmarkedOnly = req.query.bookmarkedOnly === 'true';
      const attemptedFilter = typeof req.query.attemptedFilter === 'string' ? req.query.attemptedFilter : 'all';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const sort = typeof req.query.sort === 'string' ? req.query.sort : 'latest_year';
      const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || '20'), 10) || 20, 5), 60);
      const offset = Math.max(Number.parseInt(String(req.query.offset || '0'), 10) || 0, 0);

      // Students & teachers strictly see ONLY approved & published questions
      const conds: string[] = [
        'q.source_bank_question_id IS NULL',
        'COALESCE(q.is_archived, false) = false',
        `q.approval_status = 'approved'`,
        'COALESCE(q.practice_published, false) = true',
      ];
      const params: unknown[] = [participantId]; // $1 = participantId for joins

      if (exam) {
        if (exam === 'JEE') {
          conds.push(`COALESCE(q.exam_name, q.exam_category, '') ILIKE '%JEE%'`);
        } else if (exam === 'NEET') {
          conds.push(`COALESCE(q.exam_name, q.exam_category, '') ILIKE '%NEET%'`);
        } else {
          params.push(exam);
          conds.push(`COALESCE(NULLIF(TRIM(q.exam_name), ''), NULLIF(TRIM(q.exam_category), '')) = $${params.length}`);
        }
      }
      if (subject) {
        params.push(subject);
        conds.push(`COALESCE(NULLIF(TRIM(q.subject_name), ''), 'General') = $${params.length}`);
      }
      if (chapter) {
        params.push(chapter);
        conds.push(`q.chapter_name = $${params.length}`);
      }
      if (year && Number.isFinite(year)) {
        params.push(year);
        conds.push(`q.exam_year = $${params.length}`);
      }
      if (difficulty && ['easy', 'medium', 'hard'].includes(difficulty)) {
        params.push(difficulty);
        conds.push(`LOWER(COALESCE(q.difficulty_label, q.difficulty::text, 'medium')) = $${params.length}`);
      }
      if (hasDiagram === 'true') {
        conds.push(`(COALESCE(q.has_diagram, false) = true OR EXISTS (SELECT 1 FROM public.question_assets qa WHERE qa.question_id = q.id))`);
      } else if (hasDiagram === 'false') {
        conds.push(`COALESCE(q.has_diagram, false) = false AND NOT EXISTS (SELECT 1 FROM public.question_assets qa WHERE qa.question_id = q.id)`);
      }
      if (hasSolution === 'true') {
        conds.push(`(length(TRIM(COALESCE(q.explanation, ''))) >= 18 OR length(TRIM(COALESCE(q.detailed_solution, ''))) >= 18)`);
      }
      if (bookmarkedOnly) {
        conds.push(`b.question_id IS NOT NULL`);
      }
      if (attemptedFilter === 'attempted') {
        conds.push(`h.question_id IS NOT NULL`);
      } else if (attemptedFilter === 'unattempted') {
        conds.push(`h.question_id IS NULL`);
      }
      if (search) {
        params.push(`%${search}%`);
        conds.push(`(q.${qCols.textCol} ILIKE $${params.length} OR COALESCE(q.chapter_name, '') ILIKE $${params.length} OR COALESCE(q.topic, '') ILIKE $${params.length} OR COALESCE(q.exam_year::text, '') ILIKE $${params.length})`);
      }

      const orderSql =
        sort === 'oldest_year'
          ? `q.exam_year ASC NULLS LAST, q.original_question_number ASC NULLS LAST, q.created_at ASC`
          : sort === 'difficulty'
          ? `(CASE LOWER(COALESCE(q.difficulty_label, q.difficulty::text, 'medium')) WHEN 'easy' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END) ASC, q.exam_year DESC NULLS LAST`
          : sort === 'question_number'
          ? `q.original_question_number ASC NULLS LAST, q.exam_year DESC NULLS LAST, q.created_at ASC`
          : `q.exam_year DESC NULLS LAST, q.original_question_number ASC NULLS LAST, q.created_at DESC`;

      const whereSql = conds.join(' AND ');

      const [facetsRes, countRes] = await Promise.all([
        pool.query(
          `SELECT
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT COALESCE(NULLIF(TRIM(exam_name), ''), NULLIF(TRIM(exam_category), ''))), NULL) AS exams,
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT COALESCE(NULLIF(TRIM(subject_name), ''), 'General')), NULL) AS subjects,
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT chapter_name), NULL) AS chapters,
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT exam_year), NULL) AS years
           FROM public.questions
           WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false
             AND approval_status = 'approved' AND COALESCE(practice_published, false) = true`
        ),
        pool.query(
          `SELECT COUNT(*)::int AS c
           FROM public.questions q
           LEFT JOIN public.student_question_bookmarks b ON b.student_id = $1 AND b.question_id = q.id
           LEFT JOIN public.student_practice_question_history h ON h.student_id = $1 AND h.question_id = q.id
           WHERE ${whereSql}`,
          params
        ),
      ]);

      params.push(limit, offset);
      const rowsRes = await pool.query(
        `SELECT q.id, q.question_code, q.${qCols.textCol} AS stem, q.question_type,
                COALESCE(NULLIF(TRIM(q.exam_name), ''), q.exam_category) AS exam_name,
                COALESCE(NULLIF(TRIM(q.subject_name), ''), 'General') AS subject_name,
                q.chapter_name, q.topic, q.exam_year, q.exam_shift, q.paper_code,
                q.original_question_number, LOWER(COALESCE(q.difficulty_label, q.difficulty::text, 'medium')) AS difficulty,
                q.marks, COALESCE(q.has_diagram, false) AS has_diagram,
                (length(TRIM(COALESCE(q.explanation, ''))) >= 18 OR length(TRIM(COALESCE(q.detailed_solution, ''))) >= 18) AS has_solution,
                (b.question_id IS NOT NULL) AS is_bookmarked,
                (h.question_id IS NOT NULL) AS is_attempted,
                h.last_is_correct
         FROM public.questions q
         LEFT JOIN public.student_question_bookmarks b ON b.student_id = $1 AND b.question_id = q.id
         LEFT JOIN public.student_practice_question_history h ON h.student_id = $1 AND h.question_id = q.id
         WHERE ${whereSql}
         ORDER BY ${orderSql}
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const qIds = rowsRes.rows.map((r) => String(r.id));
      const optsByQ = new Map<string, Array<{ id: string; label: string; text: string; assets: Array<{ id: string; url: string; caption: string | null }> }>>();
      const assetsByQ = new Map<string, Array<{ id: string; url: string; caption: string | null }>>();
      if (qIds.length > 0) {
        const [optsRes, assetsRes] = await Promise.all([
          pool.query(
            `SELECT id, question_id, option_label, option_text FROM public.question_options WHERE question_id = ANY($1::uuid[]) ORDER BY "${qCols.orderCol}" ASC, option_label ASC`,
            [qIds]
          ),
          pool.query(
            `SELECT id, question_id, option_id, caption FROM public.question_assets WHERE question_id = ANY($1::uuid[]) ORDER BY display_order ASC, created_at ASC`,
            [qIds]
          ),
        ]);
        const assetsByOpt = new Map<string, Array<{ id: string; url: string; caption: string | null }>>();
        for (const a of assetsRes.rows) {
          const entry = { id: String(a.id), url: `/api/question-bank/assets/${a.id}`, caption: a.caption || null };
          if (a.option_id) {
            const l = assetsByOpt.get(String(a.option_id)) || [];
            l.push(entry);
            assetsByOpt.set(String(a.option_id), l);
          } else {
            const l = assetsByQ.get(String(a.question_id)) || [];
            l.push(entry);
            assetsByQ.set(String(a.question_id), l);
          }
        }
        for (const o of optsRes.rows) {
          const l = optsByQ.get(String(o.question_id)) || [];
          l.push({
            id: String(o.id),
            label: String(o.option_label || ''),
            text: String(o.option_text || ''),
            assets: assetsByOpt.get(String(o.id)) || [],
          });
          optsByQ.set(String(o.question_id), l);
        }
      }

      const f = facetsRes.rows[0] || {};
      res.json({
        total: Number(countRes.rows[0]?.c || 0),
        facets: {
          exams: (Array.isArray(f.exams) ? f.exams : []).sort(),
          subjects: (Array.isArray(f.subjects) ? f.subjects : []).sort(),
          chapters: (Array.isArray(f.chapters) ? f.chapters : []).sort(),
          years: (Array.isArray(f.years) ? f.years : []).map(Number).filter(Number.isFinite).sort((a: number, b: number) => b - a),
        },
        items: rowsRes.rows.map((r) => ({
          ...r,
          options: optsByQ.get(String(r.id)) || [],
          assets: assetsByQ.get(String(r.id)) || [],
        })),
      });
    })
  );

  apiApp.post(
    '/api/practice/bookmarks/toggle',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      const qId = String(req.body?.question_id || '');
      if (!isValidUuid(qId)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const participantId = getParticipantId(req.user!);
      if (!participantId) {
        res.status(400).json({ error: 'Student or teacher profile required.' });
        return;
      }
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const exists = await pool.query(
        `SELECT 1 FROM public.student_question_bookmarks WHERE student_id = $1 AND question_id = $2`,
        [participantId, qId]
      );
      if (exists.rows.length > 0) {
        await pool.query(`DELETE FROM public.student_question_bookmarks WHERE student_id = $1 AND question_id = $2`, [participantId, qId]);
        res.json({ bookmarked: false });
      } else {
        await pool.query(`INSERT INTO public.student_question_bookmarks (student_id, question_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [participantId, qId]);
        res.json({ bookmarked: true });
      }
    })
  );

  apiApp.post(
    '/api/practice/questions/:questionId/check',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      const qId = req.params.questionId;
      if (!isValidUuid(qId)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const participantId = getParticipantId(req.user!);
      if (!participantId) {
        res.status(400).json({ error: 'Student or teacher profile required.' });
        return;
      }
      const selectedOptionId = typeof req.body?.selected_option_id === 'string' ? req.body.selected_option_id : null;
      const pool = requirePool();
      await ensureAiAuditSchema(pool);

      const qRes = await pool.query(
        `SELECT id, correct_option_label, correct_answer_text, explanation, detailed_solution,
                formula_used, concept_tested, diagram_explanation, marks
         FROM public.questions
         WHERE id = $1 AND approval_status = 'approved' AND COALESCE(practice_published, false) = true`,
        [qId]
      );
      const q = qRes.rows[0];
      if (!q) {
        res.status(404).json({ error: 'Published question not found.' });
        return;
      }
      const [optsRes, keysRes] = await Promise.all([
        pool.query(`SELECT id, option_label, option_text FROM public.question_options WHERE question_id = $1`, [qId]),
        pool.query(`SELECT option_id FROM public.answer_keys WHERE question_id = $1`, [qId]),
      ]);
      const correctOptIds = new Set(keysRes.rows.map((r) => String(r.option_id)));
      const fallbackCorrectLabel = String(q.correct_option_label || '').toUpperCase().trim();
      const correctOpts = optsRes.rows.filter(
        (o) => correctOptIds.has(String(o.id)) || (correctOptIds.size === 0 && String(o.option_label || '').toUpperCase() === fallbackCorrectLabel)
      );
      const isCorrect = Boolean(selectedOptionId && correctOpts.some((o) => String(o.id) === selectedOptionId));

      await pool.query(
        `INSERT INTO public.student_practice_question_history (student_id, question_id, attempt_count, correct_count, last_is_correct, last_attempted_at)
         VALUES ($1,$2,1,$3,$4,now())
         ON CONFLICT (student_id, question_id)
         DO UPDATE SET
           attempt_count = student_practice_question_history.attempt_count + 1,
           correct_count = student_practice_question_history.correct_count + excluded.correct_count,
           last_is_correct = excluded.last_is_correct,
           last_attempted_at = now()`,
        [participantId, qId, isCorrect ? 1 : 0, isCorrect]
      );

      res.json({
        is_correct: isCorrect,
        correct_option_ids: correctOpts.map((o) => String(o.id)),
        correct_answer_text: correctOpts.map((o) => `${o.option_label}. ${o.option_text}`).join(', ') || q.correct_answer_text || '',
        explanation: q.explanation || '',
        detailed_solution: q.detailed_solution || '',
        formula_used: q.formula_used || '',
        concept_tested: q.concept_tested || '',
        diagram_explanation: q.diagram_explanation || '',
      });
    })
  );
}
