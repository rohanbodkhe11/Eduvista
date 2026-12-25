import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Express, Request, Response, RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import multer from 'multer';
import { z } from 'zod';
import {
  ensureQuestionBankImportSchema,
  getQuizSchemaInfo,
  mapQuizPgError,
  resolveValidSubjectAndCourse,
  SUBJECT_INVALID_MSG,
  type QuestionSchemaInfo,
} from './quiz-schema.js';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { getQuestionFkColumns, resolveAndEnsureChapterHierarchy, syncQuestionBankChapterLinks } from './chapter-link.js';
import { parseQuestionBankPdf, type ParsedBankQuestion, type ParsedChapterSummary } from './pdf-question-parser.js';
import { getExtraQuestionCols, insertClassifiedQuestionBatch, MHT_CET_2026_PCM_FILENAME, MHT_CET_2026_PCM_REL_PATH, ensureMhtCet2026PcmBankImported } from './mhtcet-pcm-2026-importer.js';
import { ensureMhtCet2026PcbBankImported, MHT_CET_2026_PCB_PAPERS } from './mhtcet-pcb-2026-importer.js';
import { uploadPdfToSupabaseStorage } from './storage.js';
import { validateQuestionQuality } from './question-quality.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

interface QuestionBankDeps {
  requirePool: () => Pool;
  requireAuth: (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  requireRole: (...roles: AppRole[]) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (val: unknown) => val is string;
  asyncHandler: (fn: (req: AuthedRequest, res: Response) => Promise<void>) => RequestHandler;
}

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

// Strict server-side allowlist for pre-attached workspace PDFs (zero path traversal risk)
const WORKSPACE_PDF_ALLOWLIST: Array<{
  key: string;
  filename: string;
  relPath: string;
  exam_name: string;
  subject_name: string;
  standard: string;
  description: string;
}> = [
  {
    key: 'mhtcet_2026_pcm_qb',
    filename: MHT_CET_2026_PCM_FILENAME,
    relPath: MHT_CET_2026_PCM_REL_PATH,
    exam_name: 'MHT-CET',
    subject_name: 'PCM',
    standard: '11-12',
    description: '72 chapters · 600 classified MHT-CET 2026 MCQs (Physics 200, Chemistry 200, Mathematics 200) with Answer Keys & question cards',
  },
  {
    key: 'mhtcet_physics_12',
    filename: 'MHT-CET_Physics_12_MCQs.pdf',
    relPath: 'public/assets/aistudio/MHT-CET_Physics_12_MCQs_1e6a7df0.pdf',
    exam_name: 'MHT-CET',
    subject_name: 'Physics',
    standard: '12',
    description: '16 chapters × 20 MCQs = 320 Physics MCQs with chapter-wise answer keys',
  },
  {
    key: 'mhtcet_pcmb_mod_hard',
    filename: 'MHT-CET_PCMB_Moderate_Hard.pdf',
    relPath: 'public/assets/aistudio/MHT-CET_PCMB_Moderate_Hard_111efd96.pdf',
    exam_name: 'MHT-CET',
    subject_name: 'PCMB',
    standard: '11-12',
    description: '252 tagged Moderate & Hard MCQs across Physics, Chemistry, Math & Biology (Std. 11 & 12)',
  },
  ...MHT_CET_2026_PCB_PAPERS.map((p) => ({
    key: p.key,
    filename: p.filename,
    relPath: p.relPath,
    exam_name: 'MHT-CET',
    subject_name: 'PCB',
    standard: '11-12',
    description: `${p.shift_name} (200 Questions: 50 Physics, 50 Chemistry, 100 Biology with diagrams)`,
  })),
];

function isPdfMagicBytes(buf: Buffer): boolean {
  return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function difficultyLabelToEnum(label: string): 'easy' | 'medium' | 'hard' {
  if (label === 'easy') return 'easy';
  if (label === 'hard') return 'hard';
  return 'medium'; // legacy NOT NULL enum placeholder; UI reads difficulty_label ('unclassified')
}

function shuffleArray<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Packs chapters into durable batches (max ~25 questions per batch) so each batch
 * commits quickly in a single PostgreSQL transaction.
 */
function buildImportBatches(chapters: ParsedChapterSummary[]): Array<{
  chapter_number: number | null;
  chapter_name: string;
  subject_name: string;
  standard: string;
  questions: ParsedBankQuestion[];
}> {
  const batches: Array<{
    chapter_number: number | null;
    chapter_name: string;
    subject_name: string;
    standard: string;
    questions: ParsedBankQuestion[];
  }> = [];

  for (const ch of chapters) {
    if (ch.questions.length === 0) continue;
    // If a chapter has >= 10 questions keep 1 batch per chapter; combine tiny 2-question chapters in groups of up to 20
    if (ch.questions.length >= 10) {
      batches.push({
        chapter_number: ch.chapter_number,
        chapter_name: ch.chapter_name,
        subject_name: ch.subject_name,
        standard: ch.standard,
        questions: ch.questions,
      });
    } else {
      const last = batches[batches.length - 1];
      if (last && last.questions.length + ch.questions.length <= 20 && last.subject_name === ch.subject_name && last.standard === ch.standard) {
        last.questions.push(...ch.questions);
        last.chapter_name = `${last.chapter_name} (+${ch.chapter_name})`;
        if (last.chapter_name.length > 120) {
          last.chapter_name = `${last.subject_name} Std ${last.standard} (Multiple Chapters)`;
        }
      } else {
        batches.push({
          chapter_number: ch.chapter_number,
          chapter_name: ch.chapter_name,
          subject_name: ch.subject_name,
          standard: ch.standard,
          questions: [...ch.questions],
        });
      }
    }
  }
  return batches;
}

async function recalculateSourceStats(client: Pool | PoolClient, sourceId: string) {
  const agg = await client.query(
    `SELECT
       COUNT(*)::int AS total_batches,
       COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_batches,
       COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_batches,
       COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_batches,
       COALESCE(SUM(inserted_count), 0)::int AS inserted_sum,
       COALESCE(SUM(duplicate_count), 0)::int AS dup_sum,
       COALESCE(SUM(flagged_count), 0)::int AS flag_sum
     FROM question_bank_import_batches
     WHERE source_pdf_id = $1`,
    [sourceId]
  );
  const r = agg.rows[0];
  const totalB = Number(r.total_batches || 0);
  const doneB = Number(r.completed_batches || 0);
  const failB = Number(r.failed_batches || 0);
  const pendB = Number(r.pending_batches || 0);

  let status: 'queued' | 'processing' | 'partial' | 'completed' | 'failed' = 'queued';
  if (totalB > 0 && doneB === totalB) {
    status = 'completed';
  } else if (pendB === 0 && failB > 0 && doneB > 0) {
    status = 'partial';
  } else if (pendB === 0 && failB > 0 && doneB === 0) {
    status = 'failed';
  } else if (doneB > 0 || failB > 0) {
    status = 'processing';
  }
  const progress = totalB > 0 ? Math.round(((doneB + failB) / totalB) * 100) : 100;

  const updated = await client.query(
    `UPDATE question_bank_sources
     SET status = $1,
         total_imported = $2,
         total_duplicates = $3,
         total_flagged = $4,
         completed_batches = $5,
         failed_batches = $6,
         progress_percent = $7,
         completed_at = CASE WHEN $1 IN ('completed','partial','failed') THEN COALESCE(completed_at, now()) ELSE NULL END,
         updated_at = now()
     WHERE id = $8
     RETURNING *`,
    [status, r.inserted_sum, r.dup_sum, r.flag_sum, doneB, failB, progress, sourceId]
  );
  return updated.rows[0];
}

async function fetchImportDetail(pool: Pool, sourceId: string) {
  const srcRes = await pool.query(`SELECT * FROM question_bank_sources WHERE id = $1`, [sourceId]);
  if (!srcRes.rows[0]) return null;
  const [batchesRes, chapterStatsRes, statusCountsRes] = await Promise.all([
    pool.query(
      `SELECT id, batch_index, chapter_number, chapter_name, subject_name, standard,
              status, total_questions, inserted_count, duplicate_count, flagged_count,
              attempts, error_message, processed_at
       FROM question_bank_import_batches
       WHERE source_pdf_id = $1
       ORDER BY batch_index ASC`,
      [sourceId]
    ),
    pool.query(
      `SELECT
         COALESCE(chapter_number, 0) AS chapter_number,
         COALESCE(chapter_name, 'General') AS chapter_name,
         COALESCE(subject_name, 'General') AS subject_name,
         COALESCE(standard, '') AS standard,
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE approval_status = 'approved')::int AS approved,
         COUNT(*) FILTER (WHERE approval_status = 'pending_review')::int AS pending_review,
         COUNT(*) FILTER (WHERE approval_status = 'rejected')::int AS rejected,
         COUNT(*) FILTER (WHERE is_flagged = true)::int AS flagged
       FROM questions
       WHERE source_pdf_id = $1 AND source_bank_question_id IS NULL
       GROUP BY chapter_number, chapter_name, subject_name, standard
       ORDER BY subject_name ASC, standard ASC, chapter_number ASC, chapter_name ASC`,
      [sourceId]
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE approval_status = 'approved')::int AS approved,
         COUNT(*) FILTER (WHERE approval_status = 'pending_review')::int AS pending_review,
         COUNT(*) FILTER (WHERE approval_status = 'rejected')::int AS rejected,
         COUNT(*) FILTER (WHERE is_flagged = true)::int AS flagged
       FROM questions
       WHERE source_pdf_id = $1 AND source_bank_question_id IS NULL`,
      [sourceId]
    ),
  ]);

  return {
    source: srcRes.rows[0],
    batches: batchesRes.rows,
    chapters: chapterStatsRes.rows,
    counts: statusCountsRes.rows[0],
  };
}

async function insertBankQuestionWithOptions(
  client: PoolClient,
  qCols: QuestionSchemaInfo,
  q: ParsedBankQuestion,
  sourcePdfId: string,
  accountId: string
): Promise<'inserted' | 'duplicate'> {
  const cols: string[] = [
    qCols.textCol,
    'question_type',
    'difficulty',
    'difficulty_label',
    'explanation',
    'marks',
    'source_method',
    'approval_status',
    'exam_name',
    'subject_name',
    'standard',
    'chapter_name',
    'chapter_number',
    'source_pdf_id',
    'original_question_number',
    'correct_option_label',
    'is_flagged',
    'flag_reason',
    'import_fingerprint',
    'created_by_account_id',
    'topic',
    'language',
    'is_ai_generated',
  ];
  const qc = validateQuestionQuality({
    stem: q.question_text,
    question_type: 'single_mcq',
    subject_name: q.subject_name,
    chapter_name: q.chapter_name,
    options: q.options.map((o) => ({ label: o.label, text: o.text, is_correct: q.correct_option_label === o.label })),
    correct_option_label: q.correct_option_label,
    explanation: q.explanation || '',
    has_diagram: false,
    is_ai_generated: false,
  });
  const effectiveFlagged = Boolean(q.is_flagged || qc.status === 'needs_review');
  const combinedReason = [q.flag_reason, ...qc.issues].filter(Boolean).join(' | ').slice(0, 500) || null;

  const vals: unknown[] = [
    q.question_text,
    'single_mcq',
    difficultyLabelToEnum(q.difficulty_label),
    q.difficulty_label,
    q.explanation || '',
    q.marks ?? 1,
    'imported',
    'pending_review',
    q.exam_name,
    q.subject_name,
    q.standard,
    q.chapter_name,
    q.chapter_number,
    sourcePdfId,
    q.original_question_number,
    q.correct_option_label,
    effectiveFlagged,
    combinedReason,
    q.import_fingerprint,
    accountId,
    q.topic || null,
    'English',
    false,
  ];
  if (qCols.hasQuestionNumber) {
    cols.push('question_number');
    vals.push(q.original_question_number);
  }
  if (qCols.hasQuestionIsPublished) {
    cols.push('is_published');
    vals.push(false);
  }
  const fkCols = await getQuestionFkColumns(client);
  if (fkCols.hasCourseId || fkCols.hasSubjectId || fkCols.hasChapterId) {
    const resolved = await resolveAndEnsureChapterHierarchy(client, {
      examName: q.exam_name,
      subjectName: q.subject_name,
      chapterName: q.chapter_name,
      chapterNumber: q.chapter_number,
      standard: q.standard,
    });
    if (fkCols.hasCourseId) {
      cols.push('course_id');
      vals.push(resolved.courseId);
    }
    if (fkCols.hasSubjectId) {
      cols.push('subject_id');
      vals.push(resolved.subjectId);
    }
    if (fkCols.hasChapterId) {
      cols.push('chapter_id');
      vals.push(resolved.chapterId);
    }
  }

  const ph = vals.map((_, i) => `$${i + 1}`).join(',');
  const ins = await client.query(
    `INSERT INTO questions (${cols.join(',')})
     VALUES (${ph})
     ON CONFLICT (import_fingerprint) WHERE import_fingerprint IS NOT NULL AND source_bank_question_id IS NULL
     DO NOTHING
     RETURNING id`,
    vals
  );
  if (!ins.rows[0]) {
    return 'duplicate';
  }
  const questionId = String(ins.rows[0].id);

  for (let i = 0; i < q.options.length; i++) {
    const opt = q.options[i];
    const optIns = await client.query(
      `INSERT INTO question_options (question_id, option_label, option_text, ${qCols.orderCol})
       VALUES ($1,$2,$3,$4)
       RETURNING id`,
      [questionId, opt.label, opt.text, i + 1]
    );
    const optionId = String(optIns.rows[0].id);
    if (q.correct_option_label && opt.label === q.correct_option_label) {
      await client.query(
        `INSERT INTO answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [questionId, optionId]
      );
    }
  }
  return 'inserted';
}

export function registerQuestionBankRoutes(apiApp: Express, deps: QuestionBankDeps) {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler } = deps;

  // 1. List allowlisted pre-attached workspace PDFs for quick 1-click import
  apiApp.get(
    '/api/question-bank/workspace-pdfs',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (_req, res) => {
      const items = WORKSPACE_PDF_ALLOWLIST.filter((entry) => fs.existsSync(path.resolve(process.cwd(), entry.relPath))).map(
        (entry) => {
          const stat = fs.statSync(path.resolve(process.cwd(), entry.relPath));
          return {
            key: entry.key,
            filename: entry.filename,
            exam_name: entry.exam_name,
            subject_name: entry.subject_name,
            standard: entry.standard,
            description: entry.description,
            size_bytes: stat.size,
          };
        }
      );
      res.json({ items });
    })
  );

  // 2. Start PDF Import (multipart upload OR workspaceFileKey allowlist) -> HTTP 202
  apiApp.post(
    '/api/question-bank/imports',
    requireAuth,
    requireRole('superadmin', 'owner'),
    (req, res, next) => {
      if (req.is('multipart/form-data')) {
        pdfUpload.single('file')(req, res, (err) => {
          if (err) {
            res.status(400).json({ error: err.message || 'Invalid PDF upload (max 15 MB).' });
            return;
          }
          next();
        });
      } else {
        next();
      }
    },
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);

      let buffer: Buffer;
      let filename: string;
      let defaultExam = typeof req.body?.examName === 'string' && req.body.examName.trim() ? req.body.examName.trim() : undefined;
      let defaultSubject = typeof req.body?.subjectName === 'string' && req.body.subjectName.trim() ? req.body.subjectName.trim() : undefined;
      let defaultStandard = typeof req.body?.standard === 'string' && req.body.standard.trim() ? req.body.standard.trim() : undefined;

      const workspaceKey = typeof req.body?.workspaceFileKey === 'string' ? req.body.workspaceFileKey.trim() : '';
      if (workspaceKey) {
        const entry = WORKSPACE_PDF_ALLOWLIST.find((w) => w.key === workspaceKey);
        if (!entry) {
          res.status(400).json({ error: 'Unknown workspace PDF key.' });
          return;
        }
        const absPath = path.resolve(process.cwd(), entry.relPath);
        if (!fs.existsSync(absPath)) {
          res.status(404).json({ error: 'Attached PDF file was not found on the server.' });
          return;
        }
        buffer = fs.readFileSync(absPath);
        filename = entry.filename;
        defaultExam = defaultExam || entry.exam_name;
        defaultSubject = defaultSubject || entry.subject_name;
        defaultStandard = defaultStandard || entry.standard;
      } else if (req.file?.buffer) {
        buffer = req.file.buffer;
        filename = req.file.originalname.replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'questions.pdf';
      } else {
        res.status(400).json({ error: 'Upload a PDF file to extract questions.' });
        return;
      }

      if (!isPdfMagicBytes(buffer)) {
        res.status(400).json({ error: 'Invalid file format. Please upload a real PDF document.' });
        return;
      }

      const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');

      // Check if this exact PDF was already registered (idempotent duplicate protection)
      const existing = await pool.query(`SELECT * FROM question_bank_sources WHERE content_hash = $1 LIMIT 1`, [contentHash]);
      if (existing.rows[0]) {
        const existingId = String(existing.rows[0].id);
        const failedCheck = await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM question_bank_import_batches WHERE source_pdf_id = $1 AND status = 'failed'`,
          [existingId]
        );
        if (Number(failedCheck.rows[0]?.cnt || 0) > 0) {
          await pool.query(
            `UPDATE question_bank_import_batches SET status = 'pending', error_message = NULL WHERE source_pdf_id = $1 AND status = 'failed'`,
            [existingId]
          );
          await recalculateSourceStats(pool, existingId);
          const detail = await fetchImportDetail(pool, existingId);
          res.status(202).json({
            accepted: true,
            already_imported: false,
            retrying_failed: true,
            ...detail,
          });
          return;
        }
        const detail = await fetchImportDetail(pool, existingId);
        res.status(200).json({
          accepted: true,
          already_imported: true,
          ...detail,
        });
        return;
      }

      const parsed = await parseQuestionBankPdf(buffer, {
        exam_name: defaultExam,
        subject_name: defaultSubject,
        standard: defaultStandard,
      });

      if (parsed.is_scanned || parsed.questions.length === 0) {
        res.status(422).json({
          error: parsed.is_scanned
            ? 'This PDF appears to be scanned with no selectable text layer. Please upload a selectable-text PDF or use AI Quiz Generator OCR.'
            : 'No structured MCQ format detected (expected Q1. / (A)-(D) / Answers: or [Moderate]/[Hard] / Answer: (X)).',
          warnings: parsed.warnings,
          preview: parsed.raw_preview.slice(0, 500),
        });
        return;
      }

      const storageRes = await uploadPdfToSupabaseStorage({
        contentHash,
        filename,
        buffer,
      });

      const batches = buildImportBatches(parsed.chapters);
      const instituteId = isValidUuid(req.user!.institute_ids?.[0]) ? req.user!.institute_ids[0] : null;

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const srcIns = await client.query(
          `INSERT INTO question_bank_sources (
             content_hash, filename, mime_type, size_bytes, total_pages,
             storage_bucket, storage_path, exam_name, subject_name, standard,
             parser_format, extraction_method, status,
             total_chapters, total_detected, total_batches,
             warnings_json, uploaded_by_account_id, institute_id, started_at
           ) VALUES ($1,$2,'application/pdf',$3,$4,$5,$6,$7,$8,$9,$10,'pdfjs_deterministic','queued',$11,$12,$13,$14::jsonb,$15,$16,now())
           RETURNING id`,
          [
            contentHash,
            filename,
            buffer.length,
            parsed.total_pages,
            storageRes.uploaded ? storageRes.bucket : null,
            storageRes.uploaded ? storageRes.path : null,
            parsed.exam_name,
            parsed.subject_name,
            parsed.standard,
            parsed.parser_format,
            parsed.chapters.length,
            parsed.questions.length,
            batches.length,
            JSON.stringify(parsed.warnings),
            req.user!.id,
            instituteId,
          ]
        );
        const sourceId = String(srcIns.rows[0].id);

        // Store binary PDF fallback in DB if Supabase Storage credentials aren't configured
        if (!storageRes.uploaded && buffer.length <= 25 * 1024 * 1024) {
          await client.query(
            `INSERT INTO question_bank_source_blobs (source_pdf_id, content_bytea, mime_type)
             VALUES ($1,$2,'application/pdf') ON CONFLICT (source_pdf_id) DO NOTHING`,
            [sourceId, buffer]
          );
        }

        for (let i = 0; i < batches.length; i++) {
          const b = batches[i];
          const serializableQuestions = b.questions.map((q) =>
            q.image_asset?.buffer
              ? {
                  ...q,
                  image_asset: {
                    filename: q.image_asset.filename,
                    mime_type: q.image_asset.mime_type,
                    width: q.image_asset.width,
                    height: q.image_asset.height,
                    page_number: q.image_asset.page_number,
                    caption: q.image_asset.caption,
                    base64: q.image_asset.buffer.toString('base64'),
                  },
                }
              : q
          );
          await client.query(
            `INSERT INTO question_bank_import_batches (
               source_pdf_id, batch_index, chapter_number, chapter_name,
               subject_name, standard, status, payload_json, total_questions
             ) VALUES ($1,$2,$3,$4,$5,$6,'pending',$7::jsonb,$8)`,
            [
              sourceId,
              i,
              b.chapter_number,
              b.chapter_name,
              b.subject_name,
              b.standard,
              JSON.stringify(serializableQuestions),
              b.questions.length,
            ]
          );
        }

        await client.query('COMMIT');
        const detail = await fetchImportDetail(pool, sourceId);
        res.status(202).json({
          accepted: true,
          already_imported: false,
          storage_mode: storageRes.uploaded ? 'supabase_storage' : 'postgres_blob_fallback',
          ...detail,
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // 3. Process next pending batch atomically (idempotent, fast, retryable)
  apiApp.post(
    '/api/question-bank/imports/:importId/process-batch',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.importId)) {
        res.status(400).json({ error: 'Invalid import ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const sourceId = req.params.importId;

      const client = await pool.connect();
      let batchId: string | null = null;
      let batchPayload: ParsedBankQuestion[] = [];
      let processed = false;

      try {
        await client.query('BEGIN');
        const claim = await client.query(
          `SELECT id, payload_json, attempts
           FROM question_bank_import_batches
           WHERE source_pdf_id = $1 AND status = 'pending'
           ORDER BY batch_index ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED`,
          [sourceId]
        );
        if (!claim.rows[0]) {
          await client.query('COMMIT');
          const detail = await fetchImportDetail(pool, sourceId);
          res.json({ processed: false, ...detail });
          return;
        }
        batchId = String(claim.rows[0].id);
        batchPayload = Array.isArray(claim.rows[0].payload_json) ? claim.rows[0].payload_json : [];
        await client.query(
          `UPDATE question_bank_import_batches SET status = 'processing', attempts = attempts + 1 WHERE id = $1`,
          [batchId]
        );
        await client.query(
          `UPDATE question_bank_sources SET status = 'processing', updated_at = now() WHERE id = $1 AND status = 'queued'`,
          [sourceId]
        );

        const hasClassifiedAssets = batchPayload.some((q) => Boolean(q.image_asset || q.question_code || q.marks != null));
        let inserted = 0;
        let duplicates = 0;
        let flagged = 0;

        if (hasClassifiedAssets) {
          await ensureExamsTestsSchema(pool);
          const extraCols = await getExtraQuestionCols(pool);
          const resBatch = await insertClassifiedQuestionBatch(client, qCols, extraCols, batchPayload, sourceId, req.user!.id);
          inserted = resBatch.inserted;
          duplicates = resBatch.duplicates;
          flagged = resBatch.flagged;
        } else {
          for (const q of batchPayload) {
            const outcome = await insertBankQuestionWithOptions(client, qCols, q, sourceId, req.user!.id);
            if (outcome === 'inserted') {
              inserted++;
              if (q.is_flagged) flagged++;
            } else {
              duplicates++;
            }
          }
        }

        await client.query(
          `UPDATE question_bank_import_batches
           SET status = 'completed',
               inserted_count = $1,
               duplicate_count = $2,
               flagged_count = $3,
               error_message = NULL,
               processed_at = now()
           WHERE id = $4`,
          [inserted, duplicates, flagged, batchId]
        );
        await recalculateSourceStats(client, sourceId);
        await client.query('COMMIT');
        processed = true;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (batchId) {
          await pool.query(
            `UPDATE question_bank_import_batches
             SET status = 'failed', error_message = $1, processed_at = now()
             WHERE id = $2`,
            [err instanceof Error ? err.message : 'Batch import failed', batchId]
          );
          await recalculateSourceStats(pool, sourceId);
        }
        throw err;
      } finally {
        client.release();
      }

      const detail = await fetchImportDetail(pool, sourceId);
      res.json({ processed, ...detail });
    })
  );

  // 4. Retry failed batches for an import job
  apiApp.post(
    '/api/question-bank/imports/:importId/retry-failed',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.importId)) {
        res.status(400).json({ error: 'Invalid import ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);
      await pool.query(
        `UPDATE question_bank_import_batches
         SET status = 'pending', error_message = NULL
         WHERE source_pdf_id = $1 AND status = 'failed'`,
        [req.params.importId]
      );
      await recalculateSourceStats(pool, req.params.importId);
      const detail = await fetchImportDetail(pool, req.params.importId);
      res.json({ ...detail });
    })
  );

  // 5. List all PDF imports & single import status
  apiApp.get(
    '/api/question-bank/imports',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);
      const rows = await pool.query(
        `SELECT s.*,
           COALESCE(q.approved, 0)::int AS approved_count,
           COALESCE(q.pending_review, 0)::int AS pending_count,
           COALESCE(q.rejected, 0)::int AS rejected_count,
           COALESCE(q.flagged, 0)::int AS current_flagged_count,
           COALESCE(q.total, 0)::int AS db_question_count
         FROM question_bank_sources s
         LEFT JOIN (
           SELECT source_pdf_id,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE approval_status = 'approved')::int AS approved,
             COUNT(*) FILTER (WHERE approval_status = 'pending_review')::int AS pending_review,
             COUNT(*) FILTER (WHERE approval_status = 'rejected')::int AS rejected,
             COUNT(*) FILTER (WHERE is_flagged = true)::int AS flagged
           FROM questions
           WHERE source_bank_question_id IS NULL
           GROUP BY source_pdf_id
         ) q ON q.source_pdf_id = s.id
         ORDER BY s.created_at DESC
         LIMIT 50`
      );
      res.json({ items: rows.rows });
    })
  );

  apiApp.get(
    '/api/question-bank/imports/:importId',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.importId)) {
        res.status(400).json({ error: 'Invalid import ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);
      const detail = await fetchImportDetail(pool, req.params.importId);
      if (!detail) {
        res.status(404).json({ error: 'Import job not found.' });
        return;
      }
      res.json(detail);
    })
  );

  // 6. Real PostgreSQL summary grouped by exam, subject, standard, chapter
  apiApp.get(
    '/api/question-bank/summary',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);
      await ensureMhtCet2026PcmBankImported(pool).catch(() => {});
      await ensureMhtCet2026PcbBankImported(pool).catch(() => {});
      const exam = typeof req.query.exam === 'string' && req.query.exam !== 'all' ? req.query.exam : null;
      const subject = typeof req.query.subject === 'string' && req.query.subject !== 'all' ? req.query.subject : null;
      const standard = typeof req.query.standard === 'string' && req.query.standard !== 'all' ? req.query.standard : null;

      const conds: string[] = ['source_bank_question_id IS NULL', 'source_pdf_id IS NOT NULL'];
      const params: unknown[] = [];
      if (exam) {
        params.push(exam);
        conds.push(`exam_name = $${params.length}`);
      }
      if (subject) {
        params.push(subject);
        conds.push(`subject_name = $${params.length}`);
      }
      if (standard) {
        params.push(standard);
        conds.push(`standard = $${params.length}`);
      }
      const where = conds.join(' AND ');

      const [totalsRes, facetsRes, chaptersRes] = await Promise.all([
        pool.query(
          `SELECT
             COUNT(*)::int AS total_questions,
             COUNT(DISTINCT (COALESCE(subject_name,''), COALESCE(standard,''), COALESCE(chapter_name,'')))::int AS total_chapters,
             COUNT(*) FILTER (WHERE approval_status = 'approved')::int AS approved,
             COUNT(*) FILTER (WHERE approval_status = 'pending_review')::int AS pending_review,
             COUNT(*) FILTER (WHERE approval_status = 'rejected')::int AS rejected,
             COUNT(*) FILTER (WHERE is_flagged = true)::int AS flagged
           FROM questions WHERE ${where}`,
          params
        ),
        pool.query(
          `SELECT
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT exam_name), NULL) AS exams,
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT subject_name), NULL) AS subjects,
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT standard), NULL) AS standards
           FROM questions
           WHERE source_bank_question_id IS NULL AND source_pdf_id IS NOT NULL`
        ),
        pool.query(
          `SELECT
             COALESCE(exam_name, '') AS exam_name,
             COALESCE(subject_name, '') AS subject_name,
             COALESCE(standard, '') AS standard,
             COALESCE(chapter_number, 0) AS chapter_number,
             COALESCE(chapter_name, 'General') AS chapter_name,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE approval_status = 'approved')::int AS approved,
             COUNT(*) FILTER (WHERE approval_status = 'pending_review')::int AS pending_review,
             COUNT(*) FILTER (WHERE approval_status = 'rejected')::int AS rejected,
             COUNT(*) FILTER (WHERE is_flagged = true)::int AS flagged,
             COUNT(*) FILTER (WHERE approval_status = 'approved' AND difficulty_label = 'easy')::int AS approved_easy,
             COUNT(*) FILTER (WHERE approval_status = 'approved' AND difficulty_label = 'medium')::int AS approved_medium,
             COUNT(*) FILTER (WHERE approval_status = 'approved' AND difficulty_label = 'hard')::int AS approved_hard
           FROM questions
           WHERE ${where}
           GROUP BY exam_name, subject_name, standard, chapter_number, chapter_name
           ORDER BY exam_name ASC, subject_name ASC, standard ASC, chapter_number ASC, chapter_name ASC`,
          params
        ),
      ]);

      res.json({
        totals: totalsRes.rows[0],
        facets: {
          exams: facetsRes.rows[0]?.exams || [],
          subjects: facetsRes.rows[0]?.subjects || [],
          standards: facetsRes.rows[0]?.standards || [],
        },
        chapters: chaptersRes.rows,
      });
    })
  );

  // 7. Paginated Question Bank Explorer
  apiApp.get(
    '/api/question-bank/questions',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const conds: string[] = ['q.source_bank_question_id IS NULL', 'q.source_pdf_id IS NOT NULL'];
      const params: unknown[] = [];

      const addEq = (col: string, val: unknown) => {
        if (typeof val === 'string' && val.trim() && val !== 'all') {
          params.push(val.trim());
          conds.push(`${col} = $${params.length}`);
        }
      };

      addEq('q.exam_name', req.query.exam);
      addEq('q.subject_name', req.query.subject);
      addEq('q.standard', req.query.standard);
      addEq('q.chapter_name', req.query.chapter);
      addEq('q.approval_status', req.query.status);
      addEq('q.difficulty_label', req.query.difficulty);

      if (typeof req.query.sourcePdfId === 'string' && isValidUuid(req.query.sourcePdfId)) {
        params.push(req.query.sourcePdfId);
        conds.push(`q.source_pdf_id = $${params.length}`);
      }
      if (req.query.flagged === 'true') {
        conds.push(`q.is_flagged = true`);
      }
      if (typeof req.query.search === 'string' && req.query.search.trim()) {
        params.push(`%${req.query.search.trim()}%`);
        conds.push(`(q.${qCols.textCol} ILIKE $${params.length} OR q.chapter_name ILIKE $${params.length} OR COALESCE(q.topic,'') ILIKE $${params.length})`);
      }

      const page = Math.max(1, Number(req.query.page) || 1);
      const pageSize = Math.max(5, Math.min(100, Number(req.query.pageSize) || 20));
      const offset = (page - 1) * pageSize;

      const where = conds.join(' AND ');
      const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM questions q WHERE ${where}`, params);
      const total = Number(countRes.rows[0]?.total || 0);

      params.push(pageSize, offset);
      const rowsRes = await pool.query(
        `SELECT q.id, q.${qCols.textCol} AS stem, q.exam_name, q.subject_name, q.standard,
                q.chapter_number, q.chapter_name, q.topic, q.original_question_number,
                q.difficulty_label, q.correct_option_label, q.explanation,
                q.approval_status, COALESCE(q.practice_published, false) AS practice_published,
                q.is_flagged, q.flag_reason, q.source_pdf_id, q.created_at
         FROM questions q
         WHERE ${where}
         ORDER BY q.subject_name ASC, q.standard ASC, COALESCE(q.chapter_number, 0) ASC,
                  COALESCE(q.original_question_number, 0) ASC, q.created_at ASC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const qIds = rowsRes.rows.map((r) => String(r.id));
      const optsByQ = new Map<string, Array<{ id: string; label: string; text: string; is_correct: boolean }>>();

      if (qIds.length > 0) {
        const [optsRes, keysRes] = await Promise.all([
          pool.query(
            `SELECT id, question_id, option_label, option_text
             FROM question_options
             WHERE question_id = ANY($1::uuid[])
             ORDER BY ${qCols.orderCol} ASC, option_label ASC`,
            [qIds]
          ),
          pool.query(`SELECT question_id, option_id FROM answer_keys WHERE question_id = ANY($1::uuid[])`, [qIds]),
        ]);
        const correctSet = new Set(keysRes.rows.map((k) => `${k.question_id}:${k.option_id}`));
        for (const o of optsRes.rows) {
          const qid = String(o.question_id);
          const list = optsByQ.get(qid) || [];
          list.push({
            id: String(o.id),
            label: String(o.option_label),
            text: String(o.option_text),
            is_correct: correctSet.has(`${qid}:${o.id}`),
          });
          optsByQ.set(qid, list);
        }
      }

      res.json({
        total,
        page,
        pageSize,
        items: rowsRes.rows.map((r) => ({
          ...r,
          options: optsByQ.get(String(r.id)) || [],
        })),
      });
    })
  );

  // 8. Edit single Question Bank question (stem, options A-D, answer key, topic, difficulty, status)
  apiApp.patch(
    '/api/question-bank/questions/:id',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const schema = z.object({
        stem: z.string().min(3).max(4000).optional(),
        topic: z.string().max(300).optional().nullable(),
        explanation: z.string().max(3000).optional(),
        exam_name: z.string().min(1).max(80).optional(),
        subject_name: z.string().min(1).max(80).optional(),
        chapter_name: z.string().min(1).max(180).optional(),
        chapter_number: z.coerce.number().int().positive().max(200).nullable().optional(),
        course_id: z.string().uuid().nullable().optional(),
        subject_id: z.string().uuid().nullable().optional(),
        chapter_id: z.string().uuid().nullable().optional(),
        practice_published: z.boolean().optional(),
        difficulty_label: z.enum(['unclassified', 'easy', 'medium', 'hard']).optional(),
        approval_status: z.enum(['pending_review', 'approved', 'rejected']).optional(),
        correct_option_label: z.enum(['A', 'B', 'C', 'D']).nullable().optional(),
        is_flagged: z.boolean().optional(),
        flag_reason: z.string().max(500).nullable().optional(),
        options: z
          .array(
            z.object({
              label: z.enum(['A', 'B', 'C', 'D']),
              text: z.string().min(1).max(1500),
            })
          )
          .length(4)
          .optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please check edited question fields.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const fkCols = await getQuestionFkColumns(pool);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const exists = await client.query(
          `SELECT id, ${qCols.textCol} AS stem, question_type, explanation, correct_option_label, correct_answer_text,
                  exam_name, exam_category, subject_name, chapter_name, chapter_number, standard, is_ai_generated,
                  ${fkCols.hasCourseId ? 'course_id,' : 'NULL::uuid AS course_id,'}
                  ${fkCols.hasSubjectId ? 'subject_id,' : 'NULL::uuid AS subject_id,'}
                  ${fkCols.hasChapterId ? 'chapter_id,' : 'NULL::uuid AS chapter_id,'}
                  approval_status
           FROM questions WHERE id = $1`,
          [req.params.id]
        );
        const curRow = exists.rows[0];
        if (!curRow) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Question not found.' });
          return;
        }

        // Validate effective merged question before allowing approval/publication
        if (d.approval_status === 'approved' || d.practice_published === true) {
          const [optsCurRes, assetsCurRes] = await Promise.all([
            client.query(`SELECT option_label AS label, option_text AS text FROM question_options WHERE question_id = $1`, [req.params.id]),
            client.query(`SELECT count(*)::int AS c FROM public.question_assets WHERE question_id = $1`, [req.params.id]).catch(() => ({ rows: [{ c: 0 }] })),
          ]);
          const effectiveOptions = d.options ? d.options : optsCurRes.rows;
          const effectiveCorrectLabel =
            d.correct_option_label !== undefined ? d.correct_option_label : curRow.correct_option_label;
          const qc = validateQuestionQuality({
            stem: d.stem ?? curRow.stem ?? '',
            question_type: curRow.question_type || 'single_mcq',
            subject_name: d.subject_name ?? curRow.subject_name ?? '',
            chapter_name: d.chapter_name ?? curRow.chapter_name ?? '',
            options: effectiveOptions.map((o: { label: string; text: string }) => ({
              label: o.label,
              text: o.text,
              is_correct: effectiveCorrectLabel === o.label,
            })),
            correct_option_label: effectiveCorrectLabel,
            correct_answer_text: curRow.correct_answer_text,
            explanation: d.explanation !== undefined ? d.explanation : curRow.explanation,
            asset_count: Number(assetsCurRes.rows[0]?.c || 0),
            is_ai_generated: Boolean(curRow.is_ai_generated),
            manually_verified: true,
          });
          if (!qc.ok) {
            await client.query('ROLLBACK');
            res.status(400).json({
              error: `Question cannot be approved yet: ${qc.issues.join(' ')}`,
              issues: qc.issues,
              warnings: qc.warnings,
            });
            return;
          }
        }

        const sets: string[] = [];
        const vals: unknown[] = [];
        const addSet = (col: string, val: unknown) => {
          vals.push(val);
          sets.push(`${col} = $${vals.length}`);
        };
        if (d.stem !== undefined) addSet(qCols.textCol, d.stem.trim());
        if (d.topic !== undefined) addSet('topic', d.topic ? d.topic.trim() : null);
        if (d.explanation !== undefined) addSet('explanation', d.explanation.trim());
        if (d.exam_name !== undefined) {
          addSet('exam_name', d.exam_name.trim());
          addSet('exam_category', d.exam_name.trim());
        }
        if (d.subject_name !== undefined) addSet('subject_name', d.subject_name.trim());
        if (d.chapter_name !== undefined) addSet('chapter_name', d.chapter_name.trim());
        if (d.chapter_number !== undefined) addSet('chapter_number', d.chapter_number);
        if (d.difficulty_label !== undefined) {
          addSet('difficulty_label', d.difficulty_label);
          addSet('difficulty', difficultyLabelToEnum(d.difficulty_label));
        }

        const hierarchyTouched =
          d.exam_name !== undefined ||
          d.subject_name !== undefined ||
          d.chapter_name !== undefined ||
          d.chapter_number !== undefined ||
          d.course_id !== undefined ||
          d.subject_id !== undefined ||
          d.chapter_id !== undefined ||
          !curRow.chapter_id;

        if (hierarchyTouched) {
          const resolved = await resolveAndEnsureChapterHierarchy(client, {
            examName: d.exam_name ?? curRow.exam_name ?? curRow.exam_category ?? 'General',
            subjectName: d.subject_name ?? curRow.subject_name ?? 'General',
            chapterName: d.chapter_name ?? curRow.chapter_name ?? 'General',
            chapterNumber: d.chapter_number !== undefined ? d.chapter_number : curRow.chapter_number,
            standard: curRow.standard ?? null,
            courseId: d.course_id ?? null,
            subjectId: d.subject_id ?? null,
            chapterId: d.chapter_id ?? null,
          });
          if (fkCols.hasCourseId) addSet('course_id', resolved.courseId);
          if (fkCols.hasSubjectId) addSet('subject_id', resolved.subjectId);
          if (fkCols.hasChapterId) addSet('chapter_id', resolved.chapterId);
        }

        if (d.approval_status !== undefined) {
          addSet('approval_status', d.approval_status);
          addSet('reviewed_by_account_id', req.user!.id);
          sets.push(`reviewed_at = now()`);
          if (qCols.hasQuestionIsPublished) {
            addSet('is_published', d.approval_status === 'approved');
          }
          if (d.approval_status === 'approved') {
            if (d.practice_published === undefined) {
              sets.push(`practice_published = true`, `practice_published_at = COALESCE(practice_published_at, now())`);
            }
          } else if (d.practice_published === undefined) {
            sets.push(`practice_published = false`);
          }
        }
        if (d.practice_published !== undefined) {
          addSet('practice_published', d.practice_published);
          if (d.practice_published) {
            sets.push(`practice_published_at = COALESCE(practice_published_at, now())`);
          } else {
            sets.push(`practice_published_at = NULL`);
          }
        }
        if (d.correct_option_label !== undefined) addSet('correct_option_label', d.correct_option_label);
        if (d.is_flagged !== undefined) addSet('is_flagged', d.is_flagged);
        if (d.flag_reason !== undefined) addSet('flag_reason', d.flag_reason);

        if (sets.length > 0) {
          vals.push(req.params.id);
          await client.query(`UPDATE questions SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
        }

        if (d.options) {
          for (const opt of d.options) {
            const upd = await client.query(
              `UPDATE question_options SET option_text = $1 WHERE question_id = $2 AND option_label = $3`,
              [opt.text.trim(), req.params.id, opt.label]
            );
            if (upd.rowCount === 0) {
              const ord = ['A', 'B', 'C', 'D'].indexOf(opt.label) + 1;
              await client.query(
                `INSERT INTO question_options (question_id, option_label, option_text, ${qCols.orderCol}) VALUES ($1,$2,$3,$4)`,
                [req.params.id, opt.label, opt.text.trim(), ord]
              );
            }
          }
        }

        const effectiveCorrect =
          d.correct_option_label !== undefined ? d.correct_option_label : exists.rows[0].correct_option_label;
        if (d.correct_option_label !== undefined) {
          await client.query(`DELETE FROM answer_keys WHERE question_id = $1`, [req.params.id]);
          if (effectiveCorrect) {
            const optRow = await client.query(
              `SELECT id FROM question_options WHERE question_id = $1 AND option_label = $2 LIMIT 1`,
              [req.params.id, effectiveCorrect]
            );
            if (optRow.rows[0]) {
              await client.query(
                `INSERT INTO answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
                [req.params.id, optRow.rows[0].id]
              );
            }
          }
        }

        await client.query('COMMIT');
        res.json({ ok: true, id: req.params.id });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // 9. Bulk Approve / Reject selected IDs or entire chapter / source PDF
  apiApp.post(
    '/api/question-bank/questions/bulk-status',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        status: z.enum(['approved', 'rejected', 'pending_review']),
        questionIds: z.array(z.string().uuid()).optional(),
        sourcePdfId: z.string().uuid().optional(),
        exam: z.string().optional(),
        subject: z.string().optional(),
        standard: z.string().optional(),
        chapter: z.string().optional(),
        skipFlagged: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid bulk update request.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const conds: string[] = ['source_bank_question_id IS NULL', 'source_pdf_id IS NOT NULL'];
      const params: unknown[] = [d.status, req.user!.id];

      if (d.questionIds && d.questionIds.length > 0) {
        params.push(d.questionIds);
        conds.push(`id = ANY($${params.length}::uuid[])`);
      } else if (d.sourcePdfId || d.chapter || d.subject) {
        if (d.sourcePdfId) {
          params.push(d.sourcePdfId);
          conds.push(`source_pdf_id = $${params.length}`);
        }
        if (d.exam && d.exam !== 'all') {
          params.push(d.exam);
          conds.push(`exam_name = $${params.length}`);
        }
        if (d.subject && d.subject !== 'all') {
          params.push(d.subject);
          conds.push(`subject_name = $${params.length}`);
        }
        if (d.standard && d.standard !== 'all') {
          params.push(d.standard);
          conds.push(`standard = $${params.length}`);
        }
        if (d.chapter && d.chapter !== 'all') {
          params.push(d.chapter);
          conds.push(`chapter_name = $${params.length}`);
        }
      } else {
        res.status(400).json({ error: 'Select questions, a chapter, or a source PDF to update.' });
        return;
      }

      if (d.status === 'approved') {
        // Never allow bulk-publishing flagged or missing-answer-key questions
        conds.push(`COALESCE(is_flagged, false) = false AND NULLIF(TRIM(COALESCE(correct_option_label, correct_answer_text, '')), '') IS NOT NULL`);
      }

      await ensureExamsTestsSchema(pool);
      const pubCol = qCols.hasQuestionIsPublished ? `, is_published = ($1 = 'approved')` : '';
      const practiceCol =
        d.status === 'approved'
          ? `, practice_published = true, practice_published_at = COALESCE(practice_published_at, now())`
          : '';
      const upd = await pool.query(
        `UPDATE questions
         SET approval_status = $1, reviewed_by_account_id = $2, reviewed_at = now()${pubCol}${practiceCol}
         WHERE ${conds.join(' AND ')}`,
        params
      );
      if (d.status === 'approved') {
        await syncQuestionBankChapterLinks(pool).catch(() => {});
      }
      res.json({ ok: true, updated_count: upd.rowCount || 0 });
    })
  );

  // 10. Create Chapter-Wise Practice / Mock / Scheduled Quiz ONLY from APPROVED Question Bank items
  apiApp.post(
    '/api/question-bank/create-chapter-quiz',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        title: z.string().min(2).max(180),
        examName: z.string().min(1).max(80).default('MHT-CET'),
        subjectName: z.string().min(1).max(80).default('Physics'),
        standard: z.string().max(20).optional().default('12'),
        chapters: z.array(z.string().min(1)).default([]),
        difficulty: z.enum(['all', 'unclassified', 'easy', 'medium', 'hard']).default('all'),
        questionCount: z.coerce.number().int().min(1).max(200).default(20),
        durationMinutes: z.coerce.number().int().min(1).max(300).default(30),
        marksPerCorrect: z.coerce.number().min(0.25).max(20).default(1),
        negativeMarking: z.boolean().default(false),
        negativeMarks: z.coerce.number().min(0).max(10).default(0),
        mode: z.enum(['practice', 'assessment']).default('practice'),
        publishImmediately: z.boolean().default(true),
        instituteIds: z.array(z.string().uuid()).default([]),
        courseId: z.string().uuid().optional().nullable(),
        subjectId: z.string().uuid().optional().nullable(),
        batchIds: z.array(z.string().uuid()).default([]),
        startsAt: z.string().optional().nullable(),
        endsAt: z.string().optional().nullable(),
        resultsReleaseMode: z.enum(['immediately', 'after_end_time']).default('after_end_time'),
        maxAttempts: z.coerce.number().int().min(1).max(20).default(1),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please check quiz title, chapters, and scoring settings.' });
        return;
      }
      const d = parsed.data;
      const targetInstIds =
        d.instituteIds.length > 0
          ? d.instituteIds
          : req.user!.institute_ids?.filter(isValidUuid) || [];

      for (const instId of targetInstIds) {
        if (!canAccessInstitute(req.user!, instId)) {
          res.status(403).json({ error: 'Unauthorized institute assignment.' });
          return;
        }
      }

      const pool = requirePool();
      await ensureQuestionBankImportSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      // Select ONLY APPROVED Question Bank questions
      const conds: string[] = [
        `source_bank_question_id IS NULL`,
        `source_pdf_id IS NOT NULL`,
        `approval_status = 'approved'`,
        `correct_option_label IS NOT NULL`,
      ];
      const params: unknown[] = [];
      params.push(d.examName);
      conds.push(`exam_name = $${params.length}`);
      if (d.subjectName && d.subjectName !== 'all') {
        params.push(d.subjectName);
        conds.push(`subject_name = $${params.length}`);
      }
      if (d.standard && d.standard !== 'all') {
        params.push(d.standard);
        conds.push(`standard = $${params.length}`);
      }
      if (d.chapters.length > 0) {
        params.push(d.chapters);
        conds.push(`chapter_name = ANY($${params.length}::text[])`);
      }
      if (d.difficulty !== 'all') {
        params.push(d.difficulty);
        conds.push(`difficulty_label = $${params.length}`);
      }

      const poolRows = await pool.query(
        `SELECT id, ${qCols.textCol} AS stem, question_type, difficulty, difficulty_label,
                explanation, topic, exam_name, subject_name, standard, chapter_name, chapter_number,
                correct_option_label, original_question_number, source_pdf_id
         FROM questions
         WHERE ${conds.join(' AND ')}`,
        params
      );

      if (poolRows.rows.length === 0) {
        res.status(409).json({
          error: 'No approved questions match the selected exam, subject, standard, and chapters yet. Approve questions in Question Bank first.',
        });
        return;
      }

      const picked = shuffleArray(poolRows.rows).slice(0, d.questionCount);
      const pickedIds = picked.map((r) => String(r.id));

      const [optsRes, keysRes] = await Promise.all([
        pool.query(
          `SELECT id, question_id, option_label, option_text, ${qCols.orderCol} AS ord
           FROM question_options WHERE question_id = ANY($1::uuid[])
           ORDER BY ${qCols.orderCol} ASC`,
          [pickedIds]
        ),
        pool.query(`SELECT question_id, option_id FROM answer_keys WHERE question_id = ANY($1::uuid[])`, [pickedIds]),
      ]);
      const optsByQ = new Map<string, typeof optsRes.rows>();
      for (const o of optsRes.rows) {
        const list = optsByQ.get(String(o.question_id)) || [];
        list.push(o);
        optsByQ.set(String(o.question_id), list);
      }
      const keyOptByQ = new Map<string, Set<string>>();
      for (const k of keysRes.rows) {
        const set = keyOptByQ.get(String(k.question_id)) || new Set<string>();
        set.add(String(k.option_id));
        keyOptByQ.set(String(k.question_id), set);
      }

      const totalMarks = Math.round(picked.length * d.marksPerCorrect * 100) / 100;
      const showAnswersImmediate = d.mode === 'practice' || d.resultsReleaseMode === 'immediately';
      const status = d.publishImmediately ? 'published' : 'draft';
      const descCol = qCols.hasQuizDescription ? 'description' : 'instructions';

      // Resolve authoritative subject_id & course_id from public.subjects so quizzes.subject_id is never NULL
      let candidateSubjectId = d.subjectId || '';
      if (!candidateSubjectId) {
        const lookupRes = await pool.query(
          `SELECT id FROM public.subjects
           WHERE lower(name) = lower($1) AND COALESCE(is_active, true) = true
           ORDER BY ($2::uuid IS NOT NULL AND course_id = $2::uuid) DESC, sort_order ASC
           LIMIT 1`,
          [d.subjectName, d.courseId || null]
        );
        candidateSubjectId = lookupRes.rows[0]?.id ? String(lookupRes.rows[0].id) : '';
      }
      if (!candidateSubjectId) {
        res.status(400).json({ error: SUBJECT_INVALID_MSG });
        return;
      }
      const resolvedSubj = await resolveValidSubjectAndCourse(pool, candidateSubjectId, d.courseId || undefined);
      if (resolvedSubj.ok === false) {
        res.status(resolvedSubj.status).json({ error: resolvedSubj.error });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const qzCols = [
          'title',
          descCol,
          'course_id',
          'subject_id',
          'exam_category',
          'exam_name',
          'subject_name',
          'standard',
          'selected_chapters_json',
          'target_class',
          'chapter_name',
          'difficulty',
          'duration_minutes',
          'is_timed',
          'marks_per_correct',
          'negative_marking',
          'negative_marks_per_wrong',
          'unanswered_marks',
          'mode',
          'max_attempts',
          'randomize_questions',
          'randomize_options',
          'show_answers_after_submit',
          'show_explanations_after_submit',
          'results_release_mode',
          'starts_at',
          'ends_at',
          'status',
          'created_by_account_id',
        ];
        const qzVals: unknown[] = [
          d.title.trim(),
          `Built from ${picked.length} approved Question Bank MCQs (${resolvedSubj.subjectName}${d.chapters.length ? ` · ${d.chapters.length} chapter${d.chapters.length === 1 ? '' : 's'}` : ' · Full Subject'}).`,
          resolvedSubj.courseId,
          resolvedSubj.subjectId,
          d.examName,
          d.examName,
          resolvedSubj.subjectName,
          d.standard || null,
          JSON.stringify(d.chapters),
          d.standard ? `Class ${d.standard}` : null,
          d.chapters.length === 1 ? d.chapters[0] : d.chapters.length > 1 ? `${d.chapters.length} Chapters` : 'Full Subject',
          d.difficulty === 'easy' || d.difficulty === 'medium' || d.difficulty === 'hard' ? d.difficulty : 'mixed',
          d.durationMinutes,
          true,
          d.marksPerCorrect,
          d.negativeMarking,
          d.negativeMarking ? d.negativeMarks : 0,
          0,
          d.mode,
          d.mode === 'practice' ? Math.max(d.maxAttempts, 5) : d.maxAttempts,
          true,
          false,
          showAnswersImmediate,
          showAnswersImmediate,
          d.mode === 'practice' ? 'immediately' : d.resultsReleaseMode,
          d.startsAt || null,
          d.endsAt || null,
          status,
          req.user!.id,
        ];
        if (qCols.hasQuizTotalQuestions) {
          qzCols.push('total_questions');
          qzVals.push(picked.length);
        }
        if (qCols.hasQuizTotalMarks) {
          qzCols.push('total_marks');
          qzVals.push(totalMarks);
        }
        if (qCols.hasQuizMaxMarks) {
          qzCols.push('max_marks');
          qzVals.push(totalMarks);
        }
        if (qCols.hasQuizMarksPerQuestion) {
          qzCols.push('marks_per_question');
          qzVals.push(d.marksPerCorrect);
        }
        if (qCols.hasQuizIsPublished) {
          qzCols.push('is_published');
          qzVals.push(status === 'published');
        }
        const ph = qzVals.map((_, i) => `$${i + 1}`).join(',');
        const qzIns = await client.query(
          `INSERT INTO quizzes (${qzCols.join(',')}) VALUES (${ph}) RETURNING id`,
          qzVals
        );
        const quizId = String(qzIns.rows[0].id);

        for (const instId of targetInstIds) {
          await client.query(
            `INSERT INTO quiz_institutes (quiz_id, institute_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
            [quizId, instId]
          );
          if (d.batchIds.length > 0) {
            for (const bId of d.batchIds) {
              await client.query(
                `INSERT INTO quiz_assignments (quiz_id, institute_id, course_id, batch_id, target_class, available_from, deadline_at, assigned_by_account_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
                [quizId, instId, d.courseId || null, bId, d.standard ? `Class ${d.standard}` : null, d.startsAt || null, d.endsAt || null, req.user!.id]
              );
            }
          } else {
            await client.query(
              `INSERT INTO quiz_assignments (quiz_id, institute_id, course_id, target_class, available_from, deadline_at, assigned_by_account_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
              [quizId, instId, d.courseId || null, d.standard ? `Class ${d.standard}` : null, d.startsAt || null, d.endsAt || null, req.user!.id]
            );
          }
        }

        // Clone approved bank questions into this quiz (import_fingerprint left NULL so bank counts stay exact)
        for (let i = 0; i < picked.length; i++) {
          const srcQ = picked[i];
          const cols = [
            'quiz_id',
            qCols.textCol,
            'question_type',
            'difficulty',
            'difficulty_label',
            'explanation',
            'marks',
            'source_method',
            'approval_status',
            'exam_name',
            'subject_name',
            'standard',
            'chapter_name',
            'chapter_number',
            'source_pdf_id',
            'source_bank_question_id',
            'original_question_number',
            'correct_option_label',
            'topic',
            'language',
            'is_ai_generated',
            'created_by_account_id',
          ];
          const vals: unknown[] = [
            quizId,
            srcQ.stem,
            srcQ.question_type || 'single_mcq',
            srcQ.difficulty || 'medium',
            srcQ.difficulty_label || 'unclassified',
            srcQ.explanation || '',
            d.marksPerCorrect,
            'imported',
            'approved',
            srcQ.exam_name,
            srcQ.subject_name,
            srcQ.standard,
            srcQ.chapter_name,
            srcQ.chapter_number,
            srcQ.source_pdf_id,
            srcQ.id,
            srcQ.original_question_number,
            srcQ.correct_option_label,
            srcQ.topic || srcQ.chapter_name,
            'English',
            false,
            req.user!.id,
          ];
          if (qCols.hasQuestionNumber) {
            cols.push('question_number');
            vals.push(i + 1);
          }
          if (qCols.hasQuestionIsPublished) {
            cols.push('is_published');
            vals.push(status === 'published');
          }
          const qPh = vals.map((_, idx) => `$${idx + 1}`).join(',');
          const qIns = await client.query(
            `INSERT INTO questions (${cols.join(',')}) VALUES (${qPh}) RETURNING id`,
            vals
          );
          const newQid = String(qIns.rows[0].id);

          const srcOpts = optsByQ.get(String(srcQ.id)) || [];
          const srcKeys = keyOptByQ.get(String(srcQ.id)) || new Set<string>();
          for (const opt of srcOpts) {
            const oIns = await client.query(
              `INSERT INTO question_options (question_id, option_label, option_text, ${qCols.orderCol})
               VALUES ($1,$2,$3,$4) RETURNING id`,
              [newQid, opt.option_label, opt.option_text, opt.ord]
            );
            if (srcKeys.has(String(opt.id))) {
              await client.query(
                `INSERT INTO answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
                [newQid, oIns.rows[0].id]
              );
            }
          }
        }

        await client.query('COMMIT');
        res.status(201).json({
          quiz_id: quizId,
          title: d.title.trim(),
          status,
          question_count: picked.length,
          available_pool_count: poolRows.rows.length,
          total_marks: totalMarks,
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        const pgErr = err as { code?: string; column?: string; constraint?: string; message?: string };
        console.error('[EduVista QuestionBank] Failed to create chapter quiz:', {
          code: pgErr?.code,
          column: pgErr?.column,
          constraint: pgErr?.constraint,
          message: pgErr?.message,
        });
        const mapped = mapQuizPgError(err);
        if (mapped) {
          res.status(mapped.status).json({ error: mapped.error });
          return;
        }
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // 11. Real chapter-wise performance & accuracy from submitted quiz_results
  apiApp.get(
    '/api/exams/:quizId/chapter-performance',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid examination ID.' });
        return;
      }
      const pool = requirePool();
      const user = req.user!;
      const instId = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      if (instId) {
        if (!isValidUuid(instId)) {
          res.status(400).json({ error: 'Invalid institute ID.' });
          return;
        }
        if (!canAccessInstitute(user, instId)) {
          res.status(403).json({ error: 'Unauthorized institute filter.' });
          return;
        }
      }

      // Students only see their own chapter breakdown unless teacher/owner/superadmin
      const conds: string[] = ['quiz_id = $1'];
      const params: unknown[] = [req.params.quizId];
      if (instId) {
        params.push(instId);
        conds.push(`institute_id = $${params.length}`);
      }
      if (user.role === 'student' && user.student_id) {
        params.push(user.student_id);
        conds.push(`student_id = $${params.length}`);
      }

      const rows = await pool.query(
        `SELECT question_breakdown_json FROM quiz_results WHERE ${conds.join(' AND ')}`,
        params
      );

      const chapterAgg = new Map<string, { chapter: string; total: number; correct: number; incorrect: number; unanswered: number }>();
      for (const r of rows.rows) {
        const list = Array.isArray(r.question_breakdown_json) ? r.question_breakdown_json : [];
        for (const item of list) {
          const chName = String(item?.chapter_name || item?.topic || 'General');
          const cur = chapterAgg.get(chName) || { chapter: chName, total: 0, correct: 0, incorrect: 0, unanswered: 0 };
          cur.total++;
          if (item?.status === 'correct' || item?.is_correct) cur.correct++;
          else if (item?.status === 'incorrect') cur.incorrect++;
          else cur.unanswered++;
          chapterAgg.set(chName, cur);
        }
      }

      const items = Array.from(chapterAgg.values())
        .map((c) => ({
          ...c,
          accuracy: c.total > 0 ? Math.round((c.correct / c.total) * 1000) / 10 : 0,
        }))
        .sort((a, b) => a.chapter.localeCompare(b.chapter));

      res.json({
        scope: user.role === 'student' ? 'personal' : 'cohort',
        submissions_counted: rows.rows.length,
        items,
      });
    })
  );

  // -------------------------------------------------------------------------
  // MHT-CET 2026 PCB Question Bank & Chapterwise Dataset Export / Summary
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/question-bank/mhtcet-pcb/summary',
    requireAuth,
    asyncHandler(async (req, res) => {
      const jsonPath = path.resolve(process.cwd(), 'public/assets/mhtcet_pcb_chapterwise_questions.json');
      if (fs.existsSync(jsonPath)) {
        const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        res.json({
          success: true,
          total_questions: raw.total_questions,
          papers: raw.papers,
          subjects: raw.subjects,
          download_url: '/assets/mhtcet_pcb_chapterwise_questions.json',
        });
        return;
      }
      res.status(404).json({ error: 'MHT-CET PCB dataset not found.' });
    })
  );

  apiApp.get(
    '/api/question-bank/mhtcet-pcb/export',
    requireAuth,
    asyncHandler(async (req, res) => {
      const jsonPath = path.resolve(process.cwd(), 'public/assets/mhtcet_pcb_chapterwise_questions.json');
      if (fs.existsSync(jsonPath)) {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', 'attachment; filename="mhtcet_pcb_chapterwise_questions.json"');
        fs.createReadStream(jsonPath).pipe(res);
        return;
      }
      res.status(404).json({ error: 'MHT-CET PCB dataset not found.' });
    })
  );

  // -------------------------------------------------------------------------
  // Question Bank Quality Dashboard (Owner / Superadmin only)
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/question-bank/quality-summary',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const fkCols = await getQuestionFkColumns(pool);

      const user = req.user!;
      const instituteId =
        typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' && isValidUuid(req.query.instituteId)
          ? req.query.instituteId
          : null;
      if (instituteId && !canAccessInstitute(user, instituteId)) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }
      const examType =
        typeof req.query.examType === 'string' && req.query.examType !== 'all' ? req.query.examType.trim() : null;
      const subjectId =
        typeof req.query.subjectId === 'string' && req.query.subjectId !== 'all' && isValidUuid(req.query.subjectId)
          ? req.query.subjectId
          : null;
      const chapterId =
        typeof req.query.chapterId === 'string' && req.query.chapterId !== 'all' && isValidUuid(req.query.chapterId)
          ? req.query.chapterId
          : null;
      const verificationStatus =
        typeof req.query.verificationStatus === 'string' && req.query.verificationStatus !== 'all'
          ? req.query.verificationStatus.trim()
          : null;
      const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || '60'), 10) || 60, 10), 200);
      const offset = Math.max(Number.parseInt(String(req.query.offset || '0'), 10) || 0, 0);

      const conds: string[] = ['q.source_bank_question_id IS NULL'];
      const params: unknown[] = [];

      if (instituteId) {
        params.push(instituteId);
        // Scope to questions used in exams/quizzes belonging to this institute OR global bank questions
        conds.push(
          `(q.quiz_id IS NULL OR EXISTS (SELECT 1 FROM public.quizzes qz WHERE qz.id = q.quiz_id AND (qz.institute_id = $${params.length} OR qz.institute_id IS NULL)))`
        );
      } else if (user.role !== 'superadmin' && user.institute_ids.length > 0) {
        params.push(user.institute_ids);
        conds.push(
          `(q.quiz_id IS NULL OR EXISTS (SELECT 1 FROM public.quizzes qz WHERE qz.id = q.quiz_id AND (qz.institute_id = ANY($${params.length}::uuid[]) OR qz.institute_id IS NULL)))`
        );
      }

      if (examType) {
        params.push(examType);
        conds.push(`COALESCE(NULLIF(TRIM(q.exam_name), ''), NULLIF(TRIM(q.exam_category), '')) = $${params.length}`);
      }
      if (subjectId && fkCols.hasSubjectId) {
        params.push(subjectId);
        conds.push(`q.subject_id = $${params.length}`);
      }
      if (chapterId && fkCols.hasChapterId) {
        params.push(chapterId);
        conds.push(`q.chapter_id = $${params.length}`);
      }
      const baseWhere = conds.join(' AND ');

      const [institutesRes, examsRes, subjectsRes, chaptersRes, metricsRes, dupRes] = await Promise.all([
        user.role === 'superadmin'
          ? pool.query(`SELECT id, name FROM public.institutes ORDER BY name ASC`)
          : pool.query(`SELECT id, name FROM public.institutes WHERE id = ANY($1::uuid[]) ORDER BY name ASC`, [
              user.institute_ids,
            ]),
        pool.query(
          `SELECT DISTINCT COALESCE(NULLIF(TRIM(exam_name), ''), NULLIF(TRIM(exam_category), '')) AS exam_type
           FROM public.questions
           WHERE source_bank_question_id IS NULL
             AND COALESCE(NULLIF(TRIM(exam_name), ''), NULLIF(TRIM(exam_category), '')) IS NOT NULL
           ORDER BY exam_type ASC`
        ),
        pool.query(
          `SELECT id, name FROM public.subjects ORDER BY name ASC`
        ),
        fkCols.hasSubjectId && subjectId
          ? pool.query(`SELECT id, name, subject_id FROM public.chapters WHERE subject_id = $1 ORDER BY name ASC`, [subjectId])
          : pool.query(`SELECT id, name, subject_id FROM public.chapters ORDER BY name ASC LIMIT 500`),
        pool.query(
          `SELECT
             COUNT(*)::int AS total_imported,
             COUNT(*) FILTER (WHERE NULLIF(TRIM(COALESCE(q.${qCols.textCol}, '')), '') IS NOT NULL AND length(TRIM(COALESCE(q.${qCols.textCol}, ''))) >= 8)::int AS successfully_extracted,
             COUNT(*) FILTER (WHERE q.approval_status = 'approved' AND COALESCE(q.is_flagged, false) = false AND NULLIF(TRIM(COALESCE(q.correct_option_label, q.correct_answer_text, '')), '') IS NOT NULL)::int AS verified,
             COUNT(*) FILTER (WHERE q.approval_status = 'pending_review' OR COALESCE(q.is_flagged, false) = true)::int AS requiring_review,
             COUNT(*) FILTER (WHERE NULLIF(TRIM(COALESCE(q.correct_option_label, q.correct_answer_text, '')), '') IS NULL AND NOT EXISTS (SELECT 1 FROM public.answer_keys ak WHERE ak.question_id = q.id))::int AS missing_answers,
             COUNT(*) FILTER (WHERE length(TRIM(COALESCE(q.explanation, ''))) < 18)::int AS missing_explanations,
             COUNT(*) FILTER (
               WHERE q.${qCols.textCol} ~* '\\m(fig\\.?|figure|diagram|graph|circuit|shown below|shown above|as shown|given image|following image|given diagram|given graph|following figure|ray diagram)\\M'
                 AND NOT EXISTS (SELECT 1 FROM public.question_assets qa WHERE qa.question_id = q.id)
             )::int AS diagram_errors,
             COUNT(*) FILTER (WHERE q.approval_status = 'approved' AND COALESCE(q.practice_published, false) = true)::int AS published
           FROM public.questions q
           WHERE ${baseWhere}`,
          params
        ),
        pool.query(
          `SELECT COALESCE(SUM(cnt - 1), 0)::int AS duplicate_count
           FROM (
             SELECT lower(regexp_replace(TRIM(COALESCE(q.${qCols.textCol}, '')), '\\s+', ' ', 'g')) AS norm_stem,
                    COUNT(*)::int AS cnt
             FROM public.questions q
             WHERE ${baseWhere}
               AND length(TRIM(COALESCE(q.${qCols.textCol}, ''))) >= 8
             GROUP BY norm_stem
             HAVING COUNT(*) > 1
           ) d`,
          params
        ),
      ]);

      const m = metricsRes.rows[0] || {};
      const metrics = {
        total_imported: Number(m.total_imported || 0),
        successfully_extracted: Number(m.successfully_extracted || 0),
        verified: Number(m.verified || 0),
        requiring_review: Number(m.requiring_review || 0),
        missing_answers: Number(m.missing_answers || 0),
        missing_explanations: Number(m.missing_explanations || 0),
        duplicates: Number(dupRes.rows[0]?.duplicate_count || 0),
        diagram_errors: Number(m.diagram_errors || 0),
        published: Number(m.published || 0),
      };

      const itemConds = [...conds];
      const itemParams = [...params];
      if (verificationStatus === 'verified') {
        itemConds.push(`q.approval_status = 'approved' AND COALESCE(q.is_flagged, false) = false`);
      } else if (verificationStatus === 'requiring_review') {
        itemConds.push(`(q.approval_status = 'pending_review' OR COALESCE(q.is_flagged, false) = true)`);
      } else if (verificationStatus === 'missing_answers') {
        itemConds.push(`NULLIF(TRIM(COALESCE(q.correct_option_label, q.correct_answer_text, '')), '') IS NULL AND NOT EXISTS (SELECT 1 FROM public.answer_keys ak WHERE ak.question_id = q.id)`);
      } else if (verificationStatus === 'missing_explanations') {
        itemConds.push(`length(TRIM(COALESCE(q.explanation, ''))) < 18`);
      } else if (verificationStatus === 'diagram_errors') {
        itemConds.push(`q.${qCols.textCol} ~* '\\m(fig\\.?|figure|diagram|graph|circuit|shown below|shown above|as shown|given image|following image|given diagram|given graph|following figure|ray diagram)\\M' AND NOT EXISTS (SELECT 1 FROM public.question_assets qa WHERE qa.question_id = q.id)`);
      } else if (verificationStatus === 'published') {
        itemConds.push(`q.approval_status = 'approved' AND COALESCE(q.practice_published, false) = true`);
      } else if (verificationStatus === 'rejected') {
        itemConds.push(`q.approval_status = 'rejected'`);
      }

      itemParams.push(limit, offset);
      const listRes = await pool.query(
        `SELECT q.id, q.${qCols.textCol} AS stem, q.question_type,
                COALESCE(NULLIF(TRIM(q.exam_name), ''), q.exam_category) AS exam_name,
                q.subject_name, q.chapter_name, q.approval_status,
                COALESCE(q.practice_published, false) AS practice_published,
                COALESCE(q.is_flagged, false) AS is_flagged, q.flag_reason,
                q.correct_option_label, q.correct_answer_text, q.explanation,
                COALESCE(q.is_ai_generated, false) AS is_ai_generated,
                (SELECT count(*)::int FROM public.question_assets qa WHERE qa.question_id = q.id) AS asset_count
         FROM public.questions q
         WHERE ${itemConds.join(' AND ')}
         ORDER BY COALESCE(q.is_flagged, false) DESC,
                  (CASE WHEN q.approval_status = 'pending_review' THEN 0 WHEN q.approval_status = 'rejected' THEN 1 ELSE 2 END) ASC,
                  q.created_at DESC
         LIMIT $${itemParams.length - 1} OFFSET $${itemParams.length}`,
        itemParams
      );

      const qIds = listRes.rows.map((r) => String(r.id));
      const optsByQ = new Map<string, Array<{ label: string; text: string }>>();
      if (qIds.length > 0) {
        const optsRes = await pool.query(
          `SELECT question_id, option_label, option_text FROM public.question_options WHERE question_id = ANY($1::uuid[])`,
          [qIds]
        );
        for (const o of optsRes.rows) {
          const arr = optsByQ.get(String(o.question_id)) || [];
          arr.push({ label: String(o.option_label || ''), text: String(o.option_text || '') });
          optsByQ.set(String(o.question_id), arr);
        }
      }

      const items = listRes.rows.map((r) => {
        const opts = optsByQ.get(String(r.id)) || [];
        const qc = validateQuestionQuality({
          stem: String(r.stem || ''),
          question_type: r.question_type,
          subject_name: r.subject_name,
          chapter_name: r.chapter_name,
          options: opts.map((o) => ({ label: o.label, text: o.text, is_correct: r.correct_option_label === o.label })),
          correct_option_label: r.correct_option_label,
          correct_answer_text: r.correct_answer_text,
          explanation: r.explanation,
          asset_count: Number(r.asset_count || 0),
          is_ai_generated: Boolean(r.is_ai_generated),
          manually_verified: r.approval_status === 'approved',
        });
        return {
          id: r.id,
          stem: r.stem,
          exam_name: r.exam_name,
          subject_name: r.subject_name,
          chapter_name: r.chapter_name,
          approval_status: r.approval_status,
          practice_published: r.practice_published,
          is_flagged: r.is_flagged,
          flag_reason: r.flag_reason,
          quality_score: qc.score,
          quality_status: qc.status,
          issues: qc.issues,
          warnings: qc.warnings,
          missing_answer: qc.missing_answer,
          missing_explanation: qc.missing_explanation,
          diagram_error: qc.diagram_error,
          asset_count: Number(r.asset_count || 0),
        };
      });

      res.json({
        metrics,
        facets: {
          institutes: institutesRes.rows,
          exams: examsRes.rows.map((r) => String(r.exam_type)),
          subjects: subjectsRes.rows,
          chapters: chaptersRes.rows,
        },
        items,
      });
    })
  );
}
