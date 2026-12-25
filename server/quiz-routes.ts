import crypto from 'crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import multer from 'multer';
import { extractText, getDocumentProxy } from 'unpdf';
import { z } from 'zod';
import { ensureQuestionBankImportSchema, ensureQuizEngineSchema, getQuizSchemaInfo, type QuestionSchemaInfo } from './quiz-schema.js';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { ensureAiAuditSchema } from './ai-audit-schema.js';
import { extractSecurityPolicy, isStudentEligibleForQuiz, logExamActivityServer } from './exam-security-routes.js';
import {
  computeQuestionFingerprint,
  extractQuizQuestionsDirectlyWithGemini,
  extractScannedPdfWithGemini,
  generateQuizBatch,
  isGeminiConfigured,
  type QuizDifficulty,
  type QuizLanguage,
  type QuizQuestionType,
} from './gemini.js';
import { uploadPdfToSupabaseStorage } from './storage.js';
import { logAuditPg } from './db-service.js';
import { sanitizePgError } from './pg.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

interface BatchRecord {
  index: number;
  count: number;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
  attempts: number;
  saved_count: number;
  error?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface QuizRoutesDeps {
  requirePool: () => Pool;
  requireAuth: (req: AuthedRequest, res: Response, next: NextFunction) => void;
  requireRole: (...allowed: AppRole[]) => (req: AuthedRequest, res: Response, next: NextFunction) => void;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (val: unknown) => val is string;
  asyncHandler: (fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>) => (req: AuthedRequest, res: Response, next: NextFunction) => void;
}

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const BATCH_SIZE = 10;

function detectQuizUploadMime(buffer: Buffer): 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (!buffer || buffer.length < 8) return null;
  if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46 && buffer[4] === 0x2d) {
    return 'application/pdf';
  }
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function hasUsableExtractedText(pages: Array<{ page: number; text: string }>, totalPages: number): boolean {
  const joined = pages.map((p) => p.text).join(' ').trim();
  if (joined.length < Math.max(40, totalPages * 25)) return false;
  const words = joined.split(/\s+/).filter((w) => /[a-zA-Z0-9\u0900-\u097F]/.test(w));
  return words.length >= Math.max(10, totalPages * 5);
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  // Prevent CSV formula injection in Excel/Sheets
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function shuffleArray<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function normalizeQuizTextCol(info: QuestionSchemaInfo): string {
  return info.hasQuizDescription ? 'description' : info.hasQuizInstructions ? 'instructions' : 'title';
}

async function recalcQuizTotalMarks(client: PoolClient | Pool, quizId: string) {
  await client.query(
    `UPDATE quizzes
     SET total_marks = COALESCE((SELECT SUM(marks) FROM questions WHERE quiz_id = $1), 0),
         updated_at = now()
     WHERE id = $1`,
    [quizId]
  );
}

async function insertGeneratedQuestion(
  client: PoolClient,
  qCols: QuestionSchemaInfo,
  params: {
    quizId: string | null;
    subjectId: string | null;
    chapterId: string | null;
    topic: string | null;
    language: string;
    jobId: string | null;
    batchIndex: number | null;
    questionNumber: number;
    sourceMethod: string;
    createdByAccountId: string | null;
    isAiGenerated: boolean;
    stem: string;
    questionType: string;
    difficulty: 'easy' | 'medium' | 'hard';
    explanation: string;
    marks: number;
    negativeMarks: number;
    correctAnswerText?: string;
    approvalStatus: 'pending_review' | 'approved' | 'draft';
    options: Array<{ label: string; text: string; is_correct: boolean }>;
    fingerprintHash: string;
  }
) {
  const explanationToSave = params.explanation || '';
  const isTextCol = qCols.textCol === 'question_text';

  const cols: string[] = [
    isTextCol ? 'question_text' : 'stem',
    'explanation',
    'marks',
    'question_type',
    'difficulty',
    'source_method',
    'approval_status',
    'quiz_id',
    'subject_id',
    'chapter_id',
    'topic',
    'language',
    'correct_answer_text',
    'generation_job_id',
    'generation_batch_index',
    'fingerprint_hash',
    'created_by_account_id',
    'is_ai_generated',
  ];
  const values: unknown[] = [
    params.stem,
    explanationToSave,
    params.marks,
    params.questionType,
    params.difficulty,
    params.sourceMethod,
    params.approvalStatus,
    params.quizId,
    params.subjectId,
    params.chapterId,
    params.topic,
    params.language,
    params.correctAnswerText ?? null,
    params.jobId,
    params.batchIndex,
    params.fingerprintHash,
    params.createdByAccountId,
    params.isAiGenerated,
  ];

  if (qCols.hasQuestionNumber) {
    cols.push('question_number');
    values.push(params.questionNumber);
  }
  if (qCols.hasQuestionNegativeMarks) {
    cols.push('negative_marks');
    values.push(params.negativeMarks);
  }
  if (qCols.hasQuestionIsPublished) {
    cols.push('is_published');
    values.push(params.approvalStatus === 'approved');
  }

  const placeholders = cols.map((_, idx) => {
    const col = cols[idx];
    if (col === 'difficulty') return `$${idx + 1}::difficulty_level`;
    return `$${idx + 1}`;
  });

  const qRes = await client.query(
    `INSERT INTO questions (${cols.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
    values
  );
  const qRow = qRes.rows[0];
  const opts = [];
  for (let oi = 0; oi < params.options.length; oi++) {
    const o = params.options[oi];
    const oRes = await client.query(
      `INSERT INTO question_options (question_id, option_label, option_text, "${qCols.orderCol}")
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (question_id, option_label) DO UPDATE SET option_text = excluded.option_text
       RETURNING id, option_label, option_text`,
      [qRow.id, o.label, o.text, oi + 1]
    );
    const oRow = oRes.rows[0];
    if (o.is_correct) {
      await client.query(
        'INSERT INTO answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [qRow.id, oRow.id]
      );
    }
    opts.push({ id: oRow.id, label: oRow.option_label, text: oRow.option_text, is_correct: Boolean(o.is_correct) });
  }
  return { row: qRow, options: opts };
}

function mapJobRow(row: Record<string, unknown>) {
  const batches: BatchRecord[] = Array.isArray(row.batches_json) ? (row.batches_json as BatchRecord[]) : [];
  return {
    id: String(row.id),
    quiz_id: row.quiz_id ? String(row.quiz_id) : null,
    title: String(row.title || row.topic_prompt || 'AI Generated Quiz'),
    source_method: String(row.source_method || 'topic'),
    exam_category: String(row.exam_category || 'MHT-CET'),
    course_id: row.course_id ? String(row.course_id) : null,
    subject_id: row.subject_id ? String(row.subject_id) : null,
    chapter_id: row.chapter_id ? String(row.chapter_id) : null,
    topic: row.topic_prompt ? String(row.topic_prompt) : '',
    subtopic: row.subtopic ? String(row.subtopic) : '',
    target_class: row.target_class ? String(row.target_class) : '',
    language: String(row.language || 'English'),
    difficulty: String(row.difficulty || 'mixed'),
    question_type: String(row.question_type || 'single_mcq'),
    requested_count: Number(row.requested_count || 0),
    generated_count: Number(row.generated_count || 0),
    marks_per_correct: Number(row.marks_per_correct || 1),
    negative_marking: Boolean(row.negative_marking),
    negative_marks: Number(row.negative_marks || 0),
    unanswered_marks: Number(row.unanswered_marks || 0),
    is_timed: row.is_timed !== false,
    duration_minutes: Number(row.duration_minutes || 30),
    status: String(row.status || 'queued'),
    progress_percent: Number(row.progress_percent || 0),
    batch_size: Number(row.batch_size || BATCH_SIZE),
    total_batches: Number(row.total_batches || batches.length || 1),
    completed_batches: Number(row.completed_batches || 0),
    failed_batches: Number(row.failed_batches || 0),
    batches,
    insufficient_content: Boolean(row.insufficient_content),
    warnings: Array.isArray(row.warnings_json) ? row.warnings_json : [],
    model_name: row.model_name ? String(row.model_name) : null,
    last_error: row.last_error ? String(row.last_error) : row.error_message ? String(row.error_message) : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at,
  };
}

function canAccessJob(user: AuthUser, job: Record<string, unknown>): boolean {
  if (user.role === 'superadmin') return true;
  if (job.created_by_account_id && String(job.created_by_account_id) === user.id) return true;
  if (job.institute_id && user.institute_ids.includes(String(job.institute_id))) {
    return user.role === 'owner' || user.role === 'teacher';
  }
  return false;
}

function canAccessQuiz(user: AuthUser, quiz: Record<string, unknown>, assignedInstIds: string[]): boolean {
  if (user.role === 'superadmin') return true;
  if (quiz.created_by_account_id && String(quiz.created_by_account_id) === user.id) return true;
  if (assignedInstIds.length === 0) return user.role === 'owner' || user.role === 'teacher';
  return assignedInstIds.some((id) => user.institute_ids.includes(id));
}

async function processSingleBatchInternal(
  pool: Pool,
  jobId: string,
  targetBatchIndex?: number
): Promise<{ job: ReturnType<typeof mapJobRow>; processed: boolean; batchIndex?: number }> {
  await ensureQuizEngineSchema(pool);
  const qCols = await getQuizSchemaInfo(pool);

  const client = await pool.connect();
  let jobRow: Record<string, unknown> | null = null;
  let claimedBatch: BatchRecord | null = null;
  let batches: BatchRecord[] = [];
  let existingStems: string[] = [];
  let existingHashes = new Set<string>();
  let subjectName = 'General Science';
  let courseName = '';
  let chapterName = '';
  let sourceText = '';

  try {
    await client.query('BEGIN');
    const lockRes = await client.query('SELECT * FROM quiz_generation_jobs WHERE id = $1 FOR UPDATE', [jobId]);
    if (!lockRes.rows[0]) {
      await client.query('ROLLBACK');
      throw Object.assign(new Error('Generation job not found.'), { status: 404 });
    }
    jobRow = lockRes.rows[0] as Record<string, unknown>;
    batches = Array.isArray(jobRow.batches_json) ? [...(jobRow.batches_json as BatchRecord[])] : [];

    // Reclaim stale 'processing' batches older than 90 seconds (serverless crash recovery)
    const nowMs = Date.now();
    for (const b of batches) {
      if (b.status === 'processing' && b.started_at && nowMs - new Date(b.started_at).getTime() > 90_000) {
        b.status = 'pending';
      }
    }

    if (typeof targetBatchIndex === 'number') {
      const target = batches.find((b) => b.index === targetBatchIndex);
      if (target && (target.status === 'pending' || target.status === 'failed')) {
        claimedBatch = target;
      }
    } else {
      claimedBatch = batches.find((b) => b.status === 'pending') || null;
    }

    if (!claimedBatch) {
      await client.query('COMMIT');
      return { job: mapJobRow(jobRow), processed: false };
    }

    claimedBatch.status = 'processing';
    claimedBatch.attempts = (claimedBatch.attempts || 0) + 1;
    claimedBatch.started_at = new Date().toISOString();
    claimedBatch.error = null;

    await client.query(
      `UPDATE quiz_generation_jobs
       SET status = 'processing',
           batches_json = $1::jsonb,
           started_at = coalesce(started_at, now()),
           updated_at = now()
       WHERE id = $2`,
      [JSON.stringify(batches), jobId]
    );

    const [stemRes, subRes, crsRes, chRes] = await Promise.all([
      client.query(
        `SELECT ${qCols.textCol} AS stem, fingerprint_hash, generation_batch_index
         FROM questions
         WHERE generation_job_id = $1
         ORDER BY created_at ASC`,
        [jobId]
      ),
      jobRow.subject_id ? client.query('SELECT name FROM subjects WHERE id = $1', [jobRow.subject_id]) : Promise.resolve({ rows: [] }),
      jobRow.course_id ? client.query('SELECT name FROM courses WHERE id = $1', [jobRow.course_id]) : Promise.resolve({ rows: [] }),
      jobRow.chapter_id ? client.query('SELECT name FROM chapters WHERE id = $1', [jobRow.chapter_id]) : Promise.resolve({ rows: [] }),
    ]);

    // Check if this batch was already fully saved before a previous crash (idempotency!)
    const alreadySavedInBatch = stemRes.rows.filter((r) => Number(r.generation_batch_index) === claimedBatch!.index);
    if (alreadySavedInBatch.length >= claimedBatch.count) {
      claimedBatch.status = 'completed';
      claimedBatch.saved_count = alreadySavedInBatch.length;
      claimedBatch.finished_at = new Date().toISOString();
      const completed = batches.filter((b) => b.status === 'completed').length;
      const failed = batches.filter((b) => b.status === 'failed').length;
      const totalSaved = stemRes.rows.length;
      const progress = Math.min(100, Math.round((completed / Math.max(1, batches.length)) * 100));
      const allDone = completed + failed >= batches.length;
      const nextStatus = allDone ? (failed === 0 ? 'review_required' : totalSaved > 0 ? 'partial' : 'failed') : 'processing';
      const upd = await client.query(
        `UPDATE quiz_generation_jobs
         SET batches_json = $1::jsonb, completed_batches = $2, failed_batches = $3,
             generated_count = $4, progress_percent = $5, status = $6,
             completed_at = case when $7 then now() else completed_at end,
             updated_at = now()
         WHERE id = $8 RETURNING *`,
        [JSON.stringify(batches), completed, failed, totalSaved, progress, nextStatus, allDone, jobId]
      );
      await client.query('COMMIT');
      return { job: mapJobRow(upd.rows[0]), processed: true, batchIndex: claimedBatch.index };
    }

    existingStems = stemRes.rows.map((r) => String(r.stem || '')).filter(Boolean);
    existingHashes = new Set(stemRes.rows.map((r) => String(r.fingerprint_hash || '')).filter(Boolean));
    subjectName = subRes.rows[0]?.name || 'General Science';
    courseName = crsRes.rows[0]?.name || '';
    chapterName = chRes.rows[0]?.name || '';
    sourceText = String(jobRow.source_text || '');

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Call Gemini AI OUTSIDE database transaction/lock so pool stays free
  let aiResult: Awaited<ReturnType<typeof generateQuizBatch>> | null = null;
  let batchErrMsg: string | null = null;
  try {
    aiResult = await generateQuizBatch({
      sourceMethod: (jobRow!.source_method as 'pdf' | 'text' | 'topic') || 'topic',
      examCategory: String(jobRow!.exam_category || 'MHT-CET'),
      courseName: courseName || undefined,
      subjectName,
      chapterName: chapterName || undefined,
      topic: jobRow!.topic_prompt ? String(jobRow!.topic_prompt) : undefined,
      subtopic: jobRow!.subtopic ? String(jobRow!.subtopic) : undefined,
      targetClass: jobRow!.target_class ? String(jobRow!.target_class) : undefined,
      language: (String(jobRow!.language || 'English') as QuizLanguage),
      customInstructions: jobRow!.custom_instructions ? String(jobRow!.custom_instructions) : undefined,
      sourceText: sourceText || undefined,
      batchIndex: claimedBatch.index,
      totalBatches: batches.length,
      count: claimedBatch.count,
      difficulty: (String(jobRow!.difficulty || 'mixed') as QuizDifficulty),
      questionType: (String(jobRow!.question_type || 'single_mcq') as QuizQuestionType),
      marksPerQuestion: Number(jobRow!.marks_per_correct || 1),
      existingStems,
    });
  } catch (err) {
    batchErrMsg = sanitizePgError(err);
  }

  // Persist batch outcome atomically
  const saveClient = await pool.connect();
  try {
    await saveClient.query('BEGIN');
    const latestRes = await saveClient.query('SELECT * FROM quiz_generation_jobs WHERE id = $1 FOR UPDATE', [jobId]);
    const latestJob = latestRes.rows[0] as Record<string, unknown>;
    const latestBatches: BatchRecord[] = Array.isArray(latestJob.batches_json) ? [...(latestJob.batches_json as BatchRecord[])] : [];
    const target = latestBatches.find((b) => b.index === claimedBatch!.index);

    const warnings: string[] = Array.isArray(latestJob.warnings_json) ? [...(latestJob.warnings_json as string[])] : [];
    let insufficient = Boolean(latestJob.insufficient_content);

    const countBeforeRes = await saveClient.query(
      'SELECT count(*)::int AS cnt FROM questions WHERE generation_job_id = $1',
      [jobId]
    );
    let nextQNum = Number(countBeforeRes.rows[0]?.cnt || 0) + 1;
    let savedInThisBatch = 0;

    if (aiResult) {
      if (aiResult.insufficientContent) {
        insufficient = true;
        if (aiResult.insufficientReason && !warnings.includes(aiResult.insufficientReason)) {
          warnings.push(aiResult.insufficientReason);
        }
      }

      for (const q of aiResult.questions) {
        if (existingHashes.has(q.fingerprint_hash)) continue;
        existingHashes.add(q.fingerprint_hash);

        await insertGeneratedQuestion(saveClient, qCols, {
          quizId: latestJob.quiz_id ? String(latestJob.quiz_id) : null,
          subjectId: latestJob.subject_id ? String(latestJob.subject_id) : null,
          chapterId: latestJob.chapter_id ? String(latestJob.chapter_id) : null,
          topic: latestJob.topic_prompt ? String(latestJob.topic_prompt) : null,
          language: String(latestJob.language || 'English'),
          jobId,
          batchIndex: claimedBatch.index,
          questionNumber: nextQNum++,
          sourceMethod: `ai_${String(latestJob.source_method || 'topic')}`,
          createdByAccountId: latestJob.created_by_account_id ? String(latestJob.created_by_account_id) : null,
          isAiGenerated: true,
          stem: q.stem,
          questionType: q.question_type,
          difficulty: q.difficulty,
          explanation: q.explanation,
          marks: Number(q.marks || latestJob.marks_per_correct || 1),
          negativeMarks: latestJob.negative_marking ? Number(latestJob.negative_marks || 0) : 0,
          correctAnswerText: q.correct_answer_text,
          approvalStatus: 'pending_review',
          options: q.options,
          fingerprintHash: q.fingerprint_hash,
        });
        savedInThisBatch++;
      }

      if (latestJob.quiz_id) {
        await recalcQuizTotalMarks(saveClient, String(latestJob.quiz_id));
      }

      if (target) {
        target.status = 'completed';
        target.saved_count = savedInThisBatch;
        target.error = aiResult.insufficientContent
          ? aiResult.insufficientReason || 'Supplied content had limited material for this batch.'
          : null;
        target.finished_at = new Date().toISOString();
      }

      await saveClient.query(
        `INSERT INTO ai_usage_logs (provider, model_name, operation, status)
         VALUES ('gemini', $1, 'quiz_batch_generation', 'success')`,
        [aiResult.model]
      ).catch(() => {});
    } else {
      if (target) {
        target.status = 'failed';
        target.error = batchErrMsg || 'Batch generation failed.';
        target.finished_at = new Date().toISOString();
      }
      await saveClient.query(
        `INSERT INTO ai_usage_logs (provider, model_name, operation, status, error_text)
         VALUES ('gemini', 'gemini-helium', 'quiz_batch_generation', 'error', $1)`,
        [batchErrMsg || 'Batch failed']
      ).catch(() => {});
    }

    const totalSavedRes = await saveClient.query(
      'SELECT count(*)::int AS cnt FROM questions WHERE generation_job_id = $1',
      [jobId]
    );
    const totalSaved = Number(totalSavedRes.rows[0]?.cnt || 0);
    const completedCount = latestBatches.filter((b) => b.status === 'completed').length;
    const failedCount = latestBatches.filter((b) => b.status === 'failed').length;
    const pendingOrActive = latestBatches.filter((b) => b.status === 'pending' || b.status === 'processing').length;
    const cancelledCount = latestBatches.filter((b) => b.status === 'cancelled').length;

    const progress = Math.min(
      100,
      Math.round(((completedCount + failedCount + cancelledCount) / Math.max(1, latestBatches.length)) * 100)
    );

    let nextStatus = 'processing';
    let isDone = false;
    if (pendingOrActive === 0) {
      isDone = true;
      if (cancelledCount > 0 && completedCount === 0) nextStatus = 'cancelled';
      else if (failedCount === 0 && totalSaved > 0) nextStatus = 'review_required';
      else if (failedCount > 0 && totalSaved > 0) nextStatus = 'partial';
      else nextStatus = 'failed';
    }

    const updatedJob = await saveClient.query(
      `UPDATE quiz_generation_jobs
       SET batches_json = $1::jsonb,
           completed_batches = $2,
           failed_batches = $3,
           generated_count = $4,
           progress_percent = $5,
           status = $6,
           model_name = coalesce($7, model_name),
           insufficient_content = $8,
           warnings_json = $9::jsonb,
           last_error = $10,
           error_message = $10,
           completed_at = case when $11 then now() else completed_at end,
           updated_at = now()
       WHERE id = $12
       RETURNING *`,
      [
        JSON.stringify(latestBatches),
        completedCount,
        failedCount,
        totalSaved,
        progress,
        nextStatus,
        aiResult?.model || null,
        insufficient,
        JSON.stringify(warnings),
        aiResult ? null : batchErrMsg,
        isDone,
        jobId,
      ]
    );

    await saveClient.query('COMMIT');
    return { job: mapJobRow(updatedJob.rows[0]), processed: true, batchIndex: claimedBatch.index };
  } catch (err) {
    await saveClient.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    saveClient.release();
  }
}

export function registerQuizRoutes(apiApp: Express, deps: QuizRoutesDeps) {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler } = deps;

  const canManageQuiz = async (pool: Pool, user: AuthUser, quizId: string): Promise<boolean> => {
    if (user.role === 'superadmin') return true;
    const quizRes = await pool.query('SELECT * FROM quizzes WHERE id = $1', [quizId]);
    const quiz = quizRes.rows[0];
    if (!quiz) return false;
    if (quiz.created_by && String(quiz.created_by) === user.id) return true;
    if (quiz.institute_id && canAccessInstitute(user, String(quiz.institute_id))) return true;
    const instRes = await pool.query('SELECT institute_id FROM quiz_institutes WHERE quiz_id = $1', [quizId]);
    return instRes.rows.some((r) => canAccessInstitute(user, String(r.institute_id)));
  };

  // -------------------------------------------------------------------------
  // 1. FAST PDF / IMAGE UPLOAD, CACHE REUSE, QUIZ-FOCUSED OCR & EXTRACTION
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/quiz-generator/extract-pdf',
    requireAuth,
    requireRole('superadmin', 'owner'),
    pdfUpload.single('file'),
    asyncHandler(async (req, res) => {
      if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
        res.status(400).json({ error: 'Please select a PDF or image file (max 15 MB).' });
        return;
      }
      const verifiedMime = detectQuizUploadMime(req.file.buffer);
      if (!verifiedMime) {
        res.status(400).json({ error: 'Only valid PDF, PNG, JPG, or WEBP files are supported.' });
        return;
      }
      const isImage = verifiedMime.startsWith('image/');

      const pool = requirePool();
      await ensureQuizEngineSchema(pool);

      const contentHash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');

      // Reuse previously extracted file instantaneously without re-extracting!
      const existing = await pool.query(
        'SELECT * FROM quiz_extracted_documents WHERE content_hash = $1 LIMIT 1',
        [contentHash]
      );
      if (existing.rows[0]) {
        const doc = existing.rows[0];
        res.json({
          document_id: doc.id,
          content_hash: doc.content_hash,
          filename: doc.filename,
          total_pages: Number(doc.total_pages || 1),
          pages: Array.isArray(doc.pages_json) ? doc.pages_json : [],
          is_scanned: Boolean(doc.is_scanned),
          ocr_used: Boolean(doc.ocr_used),
          reused_cache: true,
          storage_bucket: doc.storage_bucket,
          storage_path: doc.storage_path,
          storage_uploaded: Boolean(doc.storage_path),
        });
        return;
      }

      let pages: Array<{ page: number; text: string }> = [];
      let totalPages = 1;
      let isScanned = isImage;
      let ocrUsed = false;

      if (!isImage) {
        // Extract readable text page-by-page using unpdf (instant for digital PDFs!)
        let rawPages: string[] = [];
        try {
          const pdf = await getDocumentProxy(new Uint8Array(req.file.buffer));
          const extracted = await extractText(pdf, { mergePages: false });
          totalPages = extracted.totalPages || 1;
          rawPages = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text || '')];
        } catch (err) {
          res.status(400).json({
            error: `Could not read this PDF file: ${sanitizePgError(err)}`,
          });
          return;
        }
        pages = rawPages.map((text, idx) => ({
          page: idx + 1,
          text: text.replace(/\s+\n/g, '\n').trim(),
        }));
        isScanned = !hasUsableExtractedText(pages, totalPages);
      }

      // Fast Gemini OCR for scanned PDFs or quiz images
      if (isScanned && isGeminiConfigured() && req.file.buffer.length <= 10 * 1024 * 1024) {
        try {
          const ocrText = await extractScannedPdfWithGemini(
            req.file.buffer.toString('base64'),
            Math.min(totalPages, 12),
            verifiedMime
          );
          if (ocrText.length >= 20) {
            ocrUsed = true;
            const chunks = ocrText.split(/\[Page\s+(\d+)\]/i);
            const parsedOcr: Array<{ page: number; text: string }> = [];
            if (chunks.length >= 3) {
              for (let i = 1; i < chunks.length; i += 2) {
                parsedOcr.push({ page: Number(chunks[i]) || parsedOcr.length + 1, text: (chunks[i + 1] || '').trim() });
              }
            } else {
              parsedOcr.push({ page: 1, text: ocrText });
            }
            if (parsedOcr.length > 0) pages = parsedOcr;
          }
        } catch {
          // Return partial/empty state gracefully
        }
      }

      const primaryInst = req.user!.institute_ids[0] || null;
      const ins = await pool.query(
        `INSERT INTO quiz_extracted_documents
           (content_hash, filename, storage_bucket, storage_path, size_bytes, total_pages, pages_json, is_scanned, ocr_used, uploaded_by_account_id, institute_id)
         VALUES ($1,$2,NULL,NULL,$3,$4,$5::jsonb,$6,$7,$8,$9)
         RETURNING *`,
        [
          contentHash,
          req.file.originalname,
          req.file.size,
          totalPages,
          JSON.stringify(pages),
          isScanned,
          ocrUsed,
          req.user!.id,
          isValidUuid(primaryInst) ? primaryInst : null,
        ]
      );
      const doc = ins.rows[0];

      // Respond immediately without blocking on optional remote Storage upload!
      res.json({
        document_id: doc.id,
        content_hash: doc.content_hash,
        filename: doc.filename,
        total_pages: Number(doc.total_pages || totalPages),
        pages,
        is_scanned: isScanned,
        ocr_used: ocrUsed,
        reused_cache: false,
        storage_bucket: null,
        storage_path: null,
        storage_uploaded: false,
      });

      // Fire-and-forget Storage archiving when credentials exist
      if (!isImage && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
        const bufferCopy = req.file.buffer;
        const originalName = req.file.originalname;
        const fileSize = req.file.size;
        void uploadPdfToSupabaseStorage({ contentHash, filename: originalName, buffer: bufferCopy })
          .then(async (storageRes) => {
            if (!storageRes.uploaded || !storageRes.path) return;
            await pool.query(
              'UPDATE quiz_extracted_documents SET storage_bucket = $1, storage_path = $2 WHERE id = $3',
              [storageRes.bucket, storageRes.path, doc.id]
            );
            await pool
              .query(
                `INSERT INTO file_metadata (institute_id, storage_bucket, storage_path, original_filename, mime_type, size_bytes, checksum_sha256, is_public)
                 VALUES ($1,$2,$3,$4,'application/pdf',$5,$6,false)
                 ON CONFLICT (storage_bucket, storage_path) DO NOTHING`,
                [isValidUuid(primaryInst) ? primaryInst : null, storageRes.bucket, storageRes.path, originalName, fileSize, contentHash]
              )
              .catch(() => {});
          })
          .catch(() => {});
      }
    })
  );

  // Direct one-step Quiz Extraction (PDF / Image / Pasted Text → Draft Quiz ready to review!)
  apiApp.post(
    '/api/quiz-generator/extract-questions',
    requireAuth,
    requireRole('superadmin', 'owner'),
    pdfUpload.single('file'),
    asyncHandler(async (req, res) => {
      if (!isGeminiConfigured()) {
        res.status(503).json({
          error: 'GEMINI_API_KEY is not configured in server environment variables.',
        });
        return;
      }

      const pool = requirePool();
      await ensureQuizEngineSchema(pool);

      const file = req.file;
      const bodySourceText = typeof req.body?.sourceText === 'string' ? req.body.sourceText.trim() : '';
      let verifiedMime: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp' | null = null;
      let textForExtraction = bodySourceText;
      let fileBase64ForAi: string | undefined;

      if (file && file.buffer && file.buffer.length > 0) {
        verifiedMime = detectQuizUploadMime(file.buffer);
        if (!verifiedMime) {
          res.status(400).json({ error: 'Only valid PDF, PNG, JPG, or WEBP files are supported.' });
          return;
        }
        if (verifiedMime === 'application/pdf') {
          try {
            const pdf = await getDocumentProxy(new Uint8Array(file.buffer));
            const extracted = await extractText(pdf, { mergePages: false });
            const rawPages = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text || '')];
            const pages = rawPages.map((t, i) => ({ page: i + 1, text: t.replace(/\s+\n/g, '\n').trim() }));
            if (hasUsableExtractedText(pages, extracted.totalPages || 1)) {
              textForExtraction = pages.map((p) => `[Page ${p.page}]\n${p.text}`).join('\n\n');
            } else {
              // Scanned / image PDF — send directly to Gemini in ONE fast call!
              fileBase64ForAi = file.buffer.toString('base64');
            }
          } catch {
            fileBase64ForAi = file.buffer.toString('base64');
          }
        } else {
          // Image file — send directly to Gemini in ONE fast call!
          fileBase64ForAi = file.buffer.toString('base64');
        }
      }

      if (!textForExtraction && !fileBase64ForAi) {
        res.status(400).json({ error: 'Upload a PDF/image or paste quiz text to extract questions.' });
        return;
      }

      const rawTitle = String(req.body?.title || '').trim();
      const title =
        rawTitle ||
        (file?.originalname
          ? `${file.originalname.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 60)} Quiz`
          : 'Extracted Quiz');
      const examCategory = String(req.body?.examCategory || 'MHT-CET');
      const language = (['English', 'Marathi', 'Hindi'].includes(String(req.body?.language))
        ? String(req.body.language)
        : 'English') as QuizLanguage;
      const targetClass = typeof req.body?.targetClass === 'string' ? req.body.targetClass.trim() : null;
      const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : null;
      const courseId = isValidUuid(req.body?.courseId) ? String(req.body.courseId) : null;
      const subjectId = isValidUuid(req.body?.subjectId) ? String(req.body.subjectId) : null;
      const chapterId = isValidUuid(req.body?.chapterId) ? String(req.body.chapterId) : null;
      const instituteId = isValidUuid(req.body?.instituteId)
        ? String(req.body.instituteId)
        : req.user!.institute_ids[0] || null;
      if (instituteId && isValidUuid(instituteId) && !canAccessInstitute(req.user!, instituteId)) {
        res.status(403).json({ error: 'Unauthorized institute selection.' });
        return;
      }

      const marksPerCorrect = Math.max(0.25, Math.min(20, Number(req.body?.marksPerCorrect) || 1));
      const negativeMarking = req.body?.negativeMarking === 'true' || req.body?.negativeMarking === true;
      const negativeMarks = negativeMarking ? Math.max(0, Math.min(10, Number(req.body?.negativeMarks) || 0)) : 0;
      const unansweredMarks = Math.max(-5, Math.min(5, Number(req.body?.unansweredMarks) || 0));
      const isTimed = req.body?.isTimed !== 'false' && req.body?.isTimed !== false;
      const durationMinutes = Math.max(1, Math.min(360, Number(req.body?.durationMinutes) || 30));

      const extraction = await extractQuizQuestionsDirectlyWithGemini({
        sourceText: textForExtraction || undefined,
        fileBase64: fileBase64ForAi,
        mimeType: fileBase64ForAi && verifiedMime ? verifiedMime : undefined,
        language,
        defaultMarks: marksPerCorrect,
        maxQuestions: 40,
      });

      const qCols = await getQuizSchemaInfo(pool);
      const descCol = normalizeQuizTextCol(qCols);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const quizCols: string[] = [
          'title',
          descCol === 'description' ? 'description' : 'instructions',
          'course_id',
          'subject_id',
          'exam_category',
          'target_class',
          'topic',
          'language',
          'difficulty',
          'duration_minutes',
          'is_timed',
          'total_marks',
          'marks_per_correct',
          'negative_marking',
          'negative_marks_per_wrong',
          'unanswered_marks',
          'status',
          'created_by_account_id',
        ];
        const quizVals: unknown[] = [
          title.slice(0, 180),
          `Extracted directly from ${file?.originalname || 'uploaded quiz content'}. Review answer keys before publishing.`,
          courseId,
          subjectId,
          examCategory,
          targetClass,
          topic,
          language,
          'mixed',
          durationMinutes,
          isTimed,
          extraction.questions.reduce((s, q) => s + q.marks, 0),
          marksPerCorrect,
          negativeMarking,
          negativeMarks,
          unansweredMarks,
          'draft',
          req.user!.id,
        ];
        if (qCols.hasQuizIsPublished) {
          quizCols.push('is_published');
          quizVals.push(false);
        }
        const ph = quizVals.map((_, i) => `$${i + 1}`).join(',');
        const qIns = await client.query(
          `INSERT INTO quizzes (${quizCols.join(',')}) VALUES (${ph}) RETURNING id`,
          quizVals
        );
        const quizId = String(qIns.rows[0].id);

        if (instituteId && isValidUuid(instituteId)) {
          await client.query(
            `INSERT INTO quiz_institutes (quiz_id, institute_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
            [quizId, instituteId]
          );
        }

        const seen = new Set<string>();
        let qNum = 1;
        for (const q of extraction.questions) {
          if (seen.has(q.fingerprint_hash)) continue;
          seen.add(q.fingerprint_hash);
          await insertGeneratedQuestion(client, qCols, {
            quizId,
            subjectId,
            chapterId,
            topic,
            language,
            jobId: null,
            batchIndex: 0,
            questionNumber: qNum++,
            sourceMethod: 'ai_pdf',
            createdByAccountId: req.user!.id,
            isAiGenerated: true,
            stem: q.stem,
            questionType: q.question_type,
            difficulty: q.difficulty,
            explanation: q.explanation,
            marks: q.marks,
            negativeMarks,
            correctAnswerText: q.correct_answer_text,
            approvalStatus: 'pending_review',
            options: q.options,
            fingerprintHash: q.fingerprint_hash,
          });
        }
        await recalcQuizTotalMarks(client, quizId);
        await client.query('COMMIT');

        await logAuditPg(pool, req.user, 'QUIZ_EXTRACTED_DIRECT', 'quizzes', quizId, instituteId, {
          title,
          extracted_count: qNum - 1,
          source: file?.originalname || 'text',
        });

        res.status(201).json({
          quiz_id: quizId,
          title,
          extracted_count: qNum - 1,
          model: extraction.model,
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
    '/api/quiz-generator/documents',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const rows = req.user!.role === 'superadmin'
        ? await pool.query(
            `SELECT id, content_hash, filename, total_pages, is_scanned, ocr_used, size_bytes, storage_path, created_at
             FROM quiz_extracted_documents ORDER BY created_at DESC LIMIT 30`
          )
        : await pool.query(
            `SELECT id, content_hash, filename, total_pages, is_scanned, ocr_used, size_bytes, storage_path, created_at
             FROM quiz_extracted_documents
             WHERE uploaded_by_account_id = $1 OR institute_id = ANY($2::uuid[]) OR institute_id IS NULL
             ORDER BY created_at DESC LIMIT 30`,
            [req.user!.id, req.user!.institute_ids]
          );
      res.json({ items: rows.rows });
    })
  );

  apiApp.get(
    '/api/quiz-generator/documents/:id',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid document ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const r = await pool.query('SELECT * FROM quiz_extracted_documents WHERE id = $1', [req.params.id]);
      if (!r.rows[0]) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      const doc = r.rows[0];
      res.json({
        document_id: doc.id,
        filename: doc.filename,
        total_pages: Number(doc.total_pages || 1),
        pages: Array.isArray(doc.pages_json) ? doc.pages_json : [],
        is_scanned: Boolean(doc.is_scanned),
        ocr_used: Boolean(doc.ocr_used),
        reused_cache: true,
        storage_uploaded: Boolean(doc.storage_path),
      });
    })
  );

  // -------------------------------------------------------------------------
  // 2. DURABLE ASYNCHRONOUS JOB CREATION — RETURNS HTTP 202 ACCEPTED (<150ms)
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/quiz-generator/jobs',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);

      if (!isGeminiConfigured()) {
        res.status(503).json({
          error: 'GEMINI_API_KEY is not configured in server environment variables. Add it in Settings → Secrets or Vercel Environment Variables.',
        });
        return;
      }

      const schema = z.object({
        idempotencyKey: z.string().min(6).max(120).optional(),
        sourceMethod: z.enum(['pdf', 'text', 'topic']).default('topic'),
        examCategory: z
          .enum([
            'MHT-CET',
            'JEE Main',
            'JEE Advanced',
            'NEET UG',
            'Maharashtra HSC Board',
            'General Practice',
            'Custom Quiz',
          ])
          .default('MHT-CET'),
        title: z.string().min(2).max(180),
        courseId: z.string().optional().nullable(),
        subjectId: z.string().optional().nullable(),
        chapterId: z.string().optional().nullable(),
        instituteId: z.string().optional().nullable(),
        topic: z.string().max(400).optional().default(''),
        subtopic: z.string().max(400).optional().default(''),
        targetClass: z.string().max(80).optional().default(''),
        customInstructions: z.string().max(1500).optional().default(''),
        language: z.enum(['English', 'Marathi', 'Hindi']).default('English'),
        difficulty: z.enum(['easy', 'medium', 'hard', 'mixed']).default('mixed'),
        questionType: z
          .enum(['single_mcq', 'multi_mcq', 'true_false', 'fill_blank', 'assertion_reason', 'numerical', 'descriptive'])
          .default('single_mcq'),
        count: z.coerce.number().int().min(1).max(100).default(10),
        marksPerCorrect: z.coerce.number().min(0.25).max(20).default(1),
        negativeMarking: z.boolean().default(false),
        negativeMarks: z.coerce.number().min(0).max(10).default(0),
        unansweredMarks: z.coerce.number().min(-5).max(5).default(0),
        isTimed: z.boolean().default(true),
        durationMinutes: z.coerce.number().int().min(1).max(360).default(30),
        availableFrom: z.string().optional().nullable(),
        availableUntil: z.string().optional().nullable(),
        sourceDocumentId: z.string().optional().nullable(),
        selectedPages: z.string().max(200).optional().nullable(),
        sourceText: z.string().max(80000).optional().default(''),
      });

      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please check your quiz settings (title required, 1–100 questions).' });
        return;
      }
      const d = parsed.data;

      const validCourseId = isValidUuid(d.courseId) ? d.courseId : null;
      const validSubjectId = isValidUuid(d.subjectId) ? d.subjectId : null;
      const validChapterId = isValidUuid(d.chapterId) ? d.chapterId : null;
      const validDocId = isValidUuid(d.sourceDocumentId) ? d.sourceDocumentId : null;
      const rawInstId = isValidUuid(d.instituteId) ? d.instituteId : req.user!.institute_ids[0] || null;
      const validInstId = isValidUuid(rawInstId) ? rawInstId : null;

      if (validInstId && !canAccessInstitute(req.user!, validInstId)) {
        res.status(403).json({ error: 'Unauthorized institute selection.' });
        return;
      }

      // Check idempotency key to prevent duplicate jobs on double-click / retries
      const idemKey =
        d.idempotencyKey ||
        crypto
          .createHash('sha256')
          .update(`${req.user!.id}:${d.title.trim()}:${d.count}:${d.sourceMethod}:${d.topic.trim()}:${Math.floor(Date.now() / 15000)}`)
          .digest('hex')
          .slice(0, 32);

      const dupRes = await pool.query('SELECT * FROM quiz_generation_jobs WHERE idempotency_key = $1 LIMIT 1', [idemKey]);
      if (dupRes.rows[0]) {
        const mapped = mapJobRow(dupRes.rows[0]);
        res.status(202).json({ accepted: true, deduplicated: true, job: mapped });
        return;
      }

      // Resolve source text (preferring selected PDF cache when provided)
      let finalSourceText = d.sourceText.trim();
      let sourceDocHash: string | null = null;
      if (d.sourceMethod === 'pdf' && validDocId) {
        const docRes = await pool.query('SELECT content_hash, pages_json FROM quiz_extracted_documents WHERE id = $1', [validDocId]);
        if (docRes.rows[0]) {
          sourceDocHash = String(docRes.rows[0].content_hash);
          if (!finalSourceText && Array.isArray(docRes.rows[0].pages_json)) {
            finalSourceText = (docRes.rows[0].pages_json as Array<{ page: number; text: string }>)
              .map((p) => `[Page ${p.page}]\n${p.text}`)
              .join('\n\n');
          }
        }
      }

      if (d.sourceMethod === 'topic' && !d.topic.trim() && !validSubjectId && !validChapterId) {
        res.status(400).json({ error: 'Enter a topic or select a subject/chapter to generate questions.' });
        return;
      }
      if (d.sourceMethod === 'text' && finalSourceText.length < 30) {
        res.status(400).json({ error: 'Paste at least 30 characters of study material so questions stay grounded in your notes.' });
        return;
      }
      if (d.sourceMethod === 'pdf' && finalSourceText.length < 30) {
        res.status(400).json({ error: 'Upload a readable PDF (or one with OCR text extracted) before generating.' });
        return;
      }

      // Build controlled small batches (5 questions each) so every step finishes fast on Vercel!
      const batchSize = d.count <= 5 ? d.count : BATCH_SIZE;
      const batches: BatchRecord[] = [];
      let remaining = d.count;
      let idx = 0;
      while (remaining > 0) {
        const c = Math.min(batchSize, remaining);
        batches.push({ index: idx++, count: c, status: 'pending', attempts: 0, saved_count: 0 });
        remaining -= c;
      }

      const qCols = await getQuizSchemaInfo(pool);
      const descCol = normalizeQuizTextCol(qCols);
      const maxMarks = Math.round(d.count * d.marksPerCorrect * 100) / 100;

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Create parent draft quiz immediately so generated questions attach directly
        const quizCols: string[] = [
          'title',
          descCol === 'description' ? 'description' : 'instructions',
          'course_id',
          'subject_id',
          'exam_category',
          'target_class',
          'topic',
          'language',
          'difficulty',
          'duration_minutes',
          'is_timed',
          'total_marks',
          'marks_per_correct',
          'negative_marking',
          'negative_marks_per_wrong',
          'unanswered_marks',
          'status',
          'created_by_account_id',
        ];
        const quizVals: unknown[] = [
          d.title.trim(),
          d.customInstructions.trim() || `Read each question carefully. ${d.isTimed ? `Duration: ${d.durationMinutes} minutes.` : 'Untimed practice quiz.'}`,
          validCourseId,
          validSubjectId,
          d.examCategory,
          d.targetClass.trim() || null,
          d.topic.trim() || null,
          d.language,
          d.difficulty,
          d.durationMinutes,
          d.isTimed,
          maxMarks,
          d.marksPerCorrect,
          d.negativeMarking,
          d.negativeMarking ? d.negativeMarks : 0,
          d.unansweredMarks,
          'draft',
          req.user!.id,
        ];
        if (qCols.hasQuizIsPublished) {
          quizCols.push('is_published');
          quizVals.push(false);
        }
        const quizPh = quizCols.map((col, i) => (col === 'difficulty' ? `$${i + 1}::difficulty_level` : `$${i + 1}`));
        const quizRes = await client.query(
          `INSERT INTO quizzes (${quizCols.join(', ')}) VALUES (${quizPh.join(', ')}) RETURNING id`,
          quizVals
        );
        const quizId = String(quizRes.rows[0].id);

        if (validInstId) {
          await client.query(
            'INSERT INTO quiz_institutes (quiz_id, institute_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
            [quizId, validInstId]
          );
        }

        const jobIns = await client.query(
          `INSERT INTO quiz_generation_jobs (
             quiz_id, idempotency_key, created_by_account_id, institute_id, title,
             source_method, exam_category, course_id, subject_id, chapter_id,
             topic_prompt, subtopic, target_class, language, custom_instructions,
             difficulty, question_type, requested_count, generated_count,
             marks_per_correct, negative_marking, negative_marks, unanswered_marks,
             is_timed, duration_minutes, available_from, available_until,
             source_document_id, source_document_hash, source_text, selected_pages,
             batch_size, total_batches, completed_batches, failed_batches, progress_percent,
             batches_json, status, provider
           ) VALUES (
             $1,$2,$3,$4,$5,
             $6,$7,$8,$9,$10,
             $11,$12,$13,$14,$15,
             $16::difficulty_level,$17,$18,0,
             $19,$20,$21,$22,
             $23,$24,$25,$26,
             $27,$28,$29,$30,
             $31,$32,0,0,0,
             $33::jsonb,'queued','gemini'
           ) RETURNING *`,
          [
            quizId,
            idemKey,
            req.user!.id,
            validInstId,
            d.title.trim(),
            d.sourceMethod,
            d.examCategory,
            validCourseId,
            validSubjectId,
            validChapterId,
            d.topic.trim() || null,
            d.subtopic.trim() || null,
            d.targetClass.trim() || null,
            d.language,
            d.customInstructions.trim() || null,
            d.difficulty,
            d.questionType,
            d.count,
            d.marksPerCorrect,
            d.negativeMarking,
            d.negativeMarking ? d.negativeMarks : 0,
            d.unansweredMarks,
            d.isTimed,
            d.durationMinutes,
            d.availableFrom || null,
            d.availableUntil || null,
            validDocId,
            sourceDocHash,
            finalSourceText ? finalSourceText.slice(0, 60000) : null,
            d.selectedPages || null,
            batchSize,
            batches.length,
            JSON.stringify(batches),
          ]
        );
        const jobRow = jobIns.rows[0];
        await client.query('UPDATE quizzes SET generation_job_id = $1 WHERE id = $2', [jobRow.id, quizId]);
        await client.query('COMMIT');

        await logAuditPg(pool, req.user, 'QUIZ_JOB_QUEUED', 'quiz_generation_jobs', jobRow.id, validInstId, {
          title: d.title.trim(),
          count: d.count,
          batches: batches.length,
          exam_category: d.examCategory,
        });

        res.status(202).json({
          accepted: true,
          job: mapJobRow(jobRow),
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // List generation jobs (with refresh recovery!)
  apiApp.get(
    '/api/quiz-generator/jobs',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const rows = req.user!.role === 'superadmin'
        ? await pool.query('SELECT * FROM quiz_generation_jobs ORDER BY created_at DESC LIMIT 40')
        : await pool.query(
            `SELECT * FROM quiz_generation_jobs
             WHERE created_by_account_id = $1 OR institute_id = ANY($2::uuid[])
             ORDER BY created_at DESC LIMIT 40`,
            [req.user!.id, req.user!.institute_ids]
          );
      res.json({ items: rows.rows.map(mapJobRow) });
    })
  );

  apiApp.get(
    '/api/quiz-generator/jobs/:jobId',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.jobId)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const r = await pool.query('SELECT * FROM quiz_generation_jobs WHERE id = $1', [req.params.jobId]);
      if (!r.rows[0]) {
        res.status(404).json({ error: 'Generation job not found.' });
        return;
      }
      if (!canAccessJob(req.user!, r.rows[0])) {
        res.status(403).json({ error: 'Unauthorized job access.' });
        return;
      }
      res.json({ job: mapJobRow(r.rows[0]) });
    })
  );

  // Process ONE controlled batch safely (returns fast, eliminates 504 timeout!)
  apiApp.post(
    '/api/quiz-generator/jobs/:jobId/process-batch',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.jobId)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const check = await pool.query('SELECT * FROM quiz_generation_jobs WHERE id = $1', [req.params.jobId]);
      if (!check.rows[0]) {
        res.status(404).json({ error: 'Generation job not found.' });
        return;
      }
      if (!canAccessJob(req.user!, check.rows[0])) {
        res.status(403).json({ error: 'Unauthorized job access.' });
        return;
      }
      const batchIndex =
        typeof req.body?.batchIndex === 'number' && Number.isInteger(req.body.batchIndex)
          ? req.body.batchIndex
          : undefined;

      const out = await processSingleBatchInternal(pool, req.params.jobId, batchIndex);
      res.json(out);
    })
  );

  // Retry ONLY failed batches without touching already-saved questions
  apiApp.post(
    '/api/quiz-generator/jobs/:jobId/retry-failed',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.jobId)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const r = await pool.query('SELECT * FROM quiz_generation_jobs WHERE id = $1', [req.params.jobId]);
      if (!r.rows[0]) {
        res.status(404).json({ error: 'Generation job not found.' });
        return;
      }
      if (!canAccessJob(req.user!, r.rows[0])) {
        res.status(403).json({ error: 'Unauthorized job access.' });
        return;
      }
      const batches: BatchRecord[] = Array.isArray(r.rows[0].batches_json) ? [...r.rows[0].batches_json] : [];
      let resetCount = 0;
      for (const b of batches) {
        if (b.status === 'failed') {
          b.status = 'pending';
          b.error = null;
          resetCount++;
        }
      }
      if (resetCount === 0) {
        res.json({ job: mapJobRow(r.rows[0]), reset: 0 });
        return;
      }
      const upd = await pool.query(
        `UPDATE quiz_generation_jobs
         SET batches_json = $1::jsonb, failed_batches = 0, status = 'queued', last_error = null, updated_at = now()
         WHERE id = $2 RETURNING *`,
        [JSON.stringify(batches), req.params.jobId]
      );
      res.json({ job: mapJobRow(upd.rows[0]), reset: resetCount });
    })
  );

  apiApp.post(
    '/api/quiz-generator/jobs/:jobId/cancel',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.jobId)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const r = await pool.query('SELECT * FROM quiz_generation_jobs WHERE id = $1', [req.params.jobId]);
      if (!r.rows[0]) {
        res.status(404).json({ error: 'Generation job not found.' });
        return;
      }
      if (!canAccessJob(req.user!, r.rows[0])) {
        res.status(403).json({ error: 'Unauthorized job access.' });
        return;
      }
      const batches: BatchRecord[] = Array.isArray(r.rows[0].batches_json) ? [...r.rows[0].batches_json] : [];
      for (const b of batches) {
        if (b.status === 'pending') b.status = 'cancelled';
      }
      const savedCount = Number(r.rows[0].generated_count || 0);
      const nextStatus = savedCount > 0 ? 'partial' : 'cancelled';
      const upd = await pool.query(
        `UPDATE quiz_generation_jobs
         SET batches_json = $1::jsonb, status = $2, completed_at = now(), updated_at = now()
         WHERE id = $3 RETURNING *`,
        [JSON.stringify(batches), nextStatus, req.params.jobId]
      );
      res.json({ job: mapJobRow(upd.rows[0]) });
    })
  );

  // External Cron / Worker tick endpoint (Vercel Cron or queue consumer compatible)
  apiApp.post(
    '/api/quiz-generator/worker/tick',
    asyncHandler(async (req, res) => {
      const cronSecret = process.env.CRON_SECRET?.trim();
      const authHeader = req.headers.authorization || '';
      const hasValidCron = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);
      if (!hasValidCron) {
        res.status(401).json({ error: 'Unauthorized worker trigger.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const nextJob = await pool.query(
        `SELECT id FROM quiz_generation_jobs
         WHERE status IN ('queued', 'processing')
         ORDER BY created_at ASC LIMIT 1`
      );
      if (!nextJob.rows[0]) {
        res.json({ processed: false, message: 'No pending quiz jobs.' });
        return;
      }
      const out = await processSingleBatchInternal(pool, String(nextJob.rows[0].id));
      res.json(out);
    })
  );

  // -------------------------------------------------------------------------
  // 3. QUIZ MANAGEMENT, REVIEW EDITOR, MANUAL ADD & AI REGENERATION
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/quiz-generator/quizzes',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const tab = String(req.query.tab || 'all');
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

      if (instFilter) {
        if (!isValidUuid(instFilter) || !canAccessInstitute(req.user!, instFilter)) {
          res.status(403).json({ error: 'Unauthorized institute filter.' });
          return;
        }
      }

      const params: unknown[] = [];
      const clauses: string[] = [];

      if (req.user!.role !== 'superadmin') {
        params.push(req.user!.id, req.user!.institute_ids);
        clauses.push(`(q.created_by_account_id = $${params.length - 1} OR EXISTS (SELECT 1 FROM quiz_institutes qi WHERE qi.quiz_id = q.id AND qi.institute_id = ANY($${params.length}::uuid[])) OR NOT EXISTS (SELECT 1 FROM quiz_institutes qi WHERE qi.quiz_id = q.id))`);
      }
      if (instFilter) {
        params.push(instFilter);
        clauses.push(`EXISTS (SELECT 1 FROM quiz_institutes qi WHERE qi.quiz_id = q.id AND qi.institute_id = $${params.length})`);
      }
      if (tab === 'my') {
        params.push(req.user!.id);
        clauses.push(`q.created_by_account_id = $${params.length}`);
      } else if (tab === 'draft') {
        clauses.push(`coalesce(q.status, 'draft') IN ('draft', 'scheduled') AND coalesce(q.is_published, false) = false`);
      } else if (tab === 'published') {
        clauses.push(`(coalesce(q.status, '') = 'published' OR coalesce(q.is_published, false) = true)`);
      } else if (tab === 'completed') {
        clauses.push(`(coalesce(q.status, '') IN ('closed', 'completed') OR EXISTS (SELECT 1 FROM quiz_results qr WHERE qr.quiz_id = q.id))`);
      }
      if (search) {
        params.push(`%${search}%`);
        clauses.push(`(lower(q.title) LIKE $${params.length} OR lower(coalesce(q.topic,'')) LIKE $${params.length} OR lower(coalesce(q.exam_category,'')) LIKE $${params.length})`);
      }

      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = await pool.query(
        `SELECT q.*,
                s.name AS subject_name,
                c.name AS course_name,
                (SELECT count(*)::int FROM questions qs WHERE qs.quiz_id = q.id) AS total_questions,
                (SELECT count(*)::int FROM questions qs WHERE qs.quiz_id = q.id AND qs.approval_status = 'approved') AS approved_questions,
                (SELECT count(*)::int FROM quiz_results qr WHERE qr.quiz_id = q.id) AS attempt_count,
                coalesce((SELECT round(avg(qr.percentage), 1) FROM quiz_results qr WHERE qr.quiz_id = q.id), 0) AS avg_percentage,
                coalesce((SELECT array_agg(qi.institute_id) FROM quiz_institutes qi WHERE qi.quiz_id = q.id), '{}') AS institute_ids
         FROM quizzes q
         LEFT JOIN subjects s ON s.id = q.subject_id
         LEFT JOIN courses c ON c.id = q.course_id
         ${whereSql}
         ORDER BY q.created_at DESC
         LIMIT 100`,
        params
      );

      res.json({
        items: rows.rows.map((q) => ({
          id: q.id,
          title: q.title,
          instructions: q.description || q.instructions || '',
          exam_category: q.exam_category || 'General Practice',
          course_id: q.course_id || '',
          course_name: q.course_name || '',
          subject_id: q.subject_id || '',
          subject_name: q.subject_name || '',
          target_class: q.target_class || '',
          topic: q.topic || '',
          language: q.language || 'English',
          difficulty: q.difficulty || 'mixed',
          mode: q.mode || 'assessment',
          is_timed: q.is_timed !== false,
          duration_minutes: Number(q.duration_minutes || 30),
          total_questions: Number(q.total_questions || 0),
          approved_questions: Number(q.approved_questions || 0),
          attempt_count: Number(q.attempt_count || 0),
          avg_percentage: Number(q.avg_percentage || 0),
          marks_per_correct: Number(q.marks_per_correct || 1),
          negative_marking: Boolean(q.negative_marking),
          negative_marks_per_wrong: Number(q.negative_marks_per_wrong || 0),
          unanswered_marks: Number(q.unanswered_marks || 0),
          max_marks: Number(q.total_marks || 0),
          max_attempts: Number(q.max_attempts || 1),
          randomize_questions: Boolean(q.randomize_questions),
          randomize_options: Boolean(q.randomize_options),
          show_answers_after_submit: q.show_answers_after_submit !== false,
          show_explanations_after_submit: q.show_explanations_after_submit !== false,
          show_leaderboard: q.show_leaderboard !== false,
          anonymize_leaderboard: Boolean(q.anonymize_leaderboard),
          starts_at: q.starts_at,
          ends_at: q.ends_at,
          status: q.is_published && q.status !== 'closed' && q.status !== 'completed' ? 'published' : q.status || 'draft',
          institute_ids: Array.isArray(q.institute_ids) ? q.institute_ids : [],
          generation_job_id: q.generation_job_id || null,
          created_at: q.created_at,
        })),
      });
    })
  );

  apiApp.get(
    '/api/quiz-generator/quizzes/:quizId',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid quiz ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const quizRes = await pool.query('SELECT * FROM quizzes WHERE id = $1', [req.params.quizId]);
      if (!quizRes.rows[0]) {
        res.status(404).json({ error: 'Quiz not found.' });
        return;
      }
      const quiz = quizRes.rows[0];
      if (!(await canManageQuiz(pool, req.user!, quiz.id))) {
        res.status(403).json({ error: 'You do not have access to this quiz.' });
        return;
      }
      const [instRes, assignRes, qsRes] = await Promise.all([
        pool.query('SELECT institute_id FROM quiz_institutes WHERE quiz_id = $1', [quiz.id]),
        pool.query('SELECT * FROM quiz_assignments WHERE quiz_id = $1 ORDER BY created_at DESC', [quiz.id]),
        pool.query(
          `SELECT q.*,
                  coalesce(
                    (SELECT json_agg(json_build_object(
                       'id', o.id,
                       'label', o.option_label,
                       'text', o.option_text,
                       'is_correct', exists(SELECT 1 FROM answer_keys ak WHERE ak.question_id = o.question_id AND ak.option_id = o.id)
                     ) ORDER BY o."${qCols.orderCol}")
                     FROM question_options o WHERE o.question_id = q.id),
                    '[]'::json
                  ) AS options_json
           FROM questions q
           WHERE q.quiz_id = $1
           ORDER BY ${qCols.hasQuestionNumber ? 'q.question_number ASC,' : ''} q.created_at ASC`,
          [quiz.id]
        ),
      ]);

      const instIds = instRes.rows.map((r) => String(r.institute_id));
      if (!canAccessQuiz(req.user!, quiz, instIds)) {
        res.status(403).json({ error: 'Unauthorized quiz access.' });
        return;
      }

      res.json({
        quiz: {
          ...quiz,
          instructions: quiz.description || quiz.instructions || '',
          max_marks: Number(quiz.total_marks || 0),
          marks_per_correct: Number(quiz.marks_per_correct || 1),
          negative_marks_per_wrong: Number(quiz.negative_marks_per_wrong || 0),
          unanswered_marks: Number(quiz.unanswered_marks || 0),
          institute_ids: instIds,
          assignments: assignRes.rows,
        },
        questions: qsRes.rows.map((q) => ({
          id: q.id,
          quiz_id: q.quiz_id,
          subject_id: q.subject_id || '',
          chapter_id: q.chapter_id,
          topic: q.topic || '',
          language: q.language || 'English',
          question_type: q.question_type || 'single_mcq',
          difficulty: q.difficulty || 'medium',
          stem: q[qCols.textCol] || q.question_text || q.stem || '',
          options: Array.isArray(q.options_json) ? q.options_json : [],
          correct_answer_text: q.correct_answer_text || '',
          explanation: q.explanation || '',
          marks: Number(q.marks || 1),
          negative_marks: Number(q.negative_marks || 0),
          source_method: q.source_method || 'manual',
          is_ai_generated: Boolean(q.is_ai_generated),
          approval_status: q.approval_status || 'pending_review',
          created_at: q.created_at,
        })),
      });
    })
  );

  // Add manually written question to quiz
  apiApp.post(
    '/api/quiz-generator/quizzes/:quizId/questions',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid quiz ID.' });
        return;
      }
      const pool = requirePool();
      if (!(await canManageQuiz(pool, req.user!, req.params.quizId))) {
        res.status(403).json({ error: 'You do not have permission to modify this quiz.' });
        return;
      }
      await ensureQuizEngineSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const schema = z.object({
        stem: z.string().min(4).max(3000),
        question_type: z
          .enum(['single_mcq', 'multi_mcq', 'true_false', 'fill_blank', 'assertion_reason', 'numerical', 'descriptive'])
          .default('single_mcq'),
        difficulty: z.enum(['easy', 'medium', 'hard']).default('medium'),
        marks: z.coerce.number().min(0.25).max(50).default(1),
        explanation: z.string().max(3000).optional().default(''),
        correct_answer_text: z.string().max(1000).optional(),
        options: z
          .array(
            z.object({
              label: z.string().min(1).max(4),
              text: z.string().min(1).max(1000),
              is_correct: z.boolean(),
            })
          )
          .optional()
          .default([]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid question statement, marks, and answer.' });
        return;
      }
      const d = parsed.data;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const qzRes = await client.query('SELECT * FROM quizzes WHERE id = $1', [req.params.quizId]);
        if (!qzRes.rows[0]) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Quiz not found.' });
          return;
        }
        const quiz = qzRes.rows[0];
        const cntRes = await client.query('SELECT count(*)::int AS c FROM questions WHERE quiz_id = $1', [quiz.id]);
        const inserted = await insertGeneratedQuestion(client, qCols, {
          quizId: quiz.id,
          subjectId: quiz.subject_id || null,
          chapterId: null,
          topic: quiz.topic || null,
          language: quiz.language || 'English',
          jobId: null,
          batchIndex: null,
          questionNumber: Number(cntRes.rows[0]?.c || 0) + 1,
          sourceMethod: 'manual',
          createdByAccountId: req.user!.id,
          isAiGenerated: false,
          stem: d.stem.trim(),
          questionType: d.question_type,
          difficulty: d.difficulty,
          explanation: d.explanation.trim(),
          marks: d.marks,
          negativeMarks: quiz.negative_marking ? Number(quiz.negative_marks_per_wrong || 0) : 0,
          correctAnswerText: d.correct_answer_text?.trim(),
          approvalStatus: 'approved',
          options: d.options,
          fingerprintHash: computeQuestionFingerprint(d.stem),
        });
        await recalcQuizTotalMarks(client, quiz.id);
        await client.query('COMMIT');
        res.status(201).json({
          item: {
            id: inserted.row.id,
            stem: d.stem.trim(),
            question_type: d.question_type,
            difficulty: d.difficulty,
            marks: d.marks,
            explanation: d.explanation.trim(),
            correct_answer_text: d.correct_answer_text?.trim() || '',
            options: inserted.options,
            approval_status: 'approved',
            source_method: 'manual',
          },
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // Full edit of a question (stem, options, correct answers, explanation, marks, difficulty, status)
  apiApp.patch(
    '/api/quiz-generator/questions/:id',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const schema = z.object({
        stem: z.string().min(4).max(3000).optional(),
        explanation: z.string().max(4000).optional(),
        correct_answer_text: z.string().max(1000).optional(),
        difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
        marks: z.coerce.number().min(0.25).max(50).optional(),
        approval_status: z.enum(['draft', 'pending_review', 'approved', 'rejected']).optional(),
        options: z
          .array(
            z.object({
              id: z.string().optional(),
              label: z.string().min(1).max(4),
              text: z.string().min(1).max(1000),
              is_correct: z.boolean(),
            })
          )
          .optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid question update payload.' });
        return;
      }
      const d = parsed.data;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const oldRes = await client.query('SELECT * FROM questions WHERE id = $1', [req.params.id]);
        if (!oldRes.rows[0]) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Question not found.' });
          return;
        }
        const quizId = oldRes.rows[0].quiz_id ? String(oldRes.rows[0].quiz_id) : null;
        if (quizId && !(await canManageQuiz(pool, req.user!, quizId))) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'You do not have permission to edit this question.' });
          return;
        }
        if (!quizId && req.user!.role !== 'superadmin' && String(oldRes.rows[0].created_by || '') !== req.user!.id) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'You do not have permission to edit this question.' });
          return;
        }

        const sets: string[] = [];
        const vals: unknown[] = [];
        const push = (col: string, val: unknown, cast = '') => {
          vals.push(val);
          sets.push(`${col} = $${vals.length}${cast}`);
        };
        if (d.stem !== undefined) {
          push(qCols.textCol, d.stem.trim());
          push('fingerprint_hash', computeQuestionFingerprint(d.stem));
        }
        if (d.explanation !== undefined) push('explanation', d.explanation.trim());
        if (d.correct_answer_text !== undefined) push('correct_answer_text', d.correct_answer_text.trim());
        if (d.difficulty !== undefined) push('difficulty', d.difficulty, '::difficulty_level');
        if (d.marks !== undefined) push('marks', d.marks);
        if (d.approval_status !== undefined) {
          push('approval_status', d.approval_status);
          if (qCols.hasQuestionIsPublished) push('is_published', d.approval_status === 'approved');
        }
        if (sets.length > 0) {
          vals.push(req.params.id);
          await client.query(`UPDATE questions SET ${sets.join(', ')}, updated_at = now() WHERE id = $${vals.length}`, vals);
        }

        if (d.options && d.options.length > 0) {
          await client.query('DELETE FROM answer_keys WHERE question_id = $1', [req.params.id]);
          await client.query('DELETE FROM question_options WHERE question_id = $1', [req.params.id]);
          for (let i = 0; i < d.options.length; i++) {
            const o = d.options[i];
            const oRes = await client.query(
              `INSERT INTO question_options (question_id, option_label, option_text, "${qCols.orderCol}")
               VALUES ($1,$2,$3,$4) RETURNING id`,
              [req.params.id, o.label.toUpperCase(), o.text.trim(), i + 1]
            );
            if (o.is_correct) {
              await client.query(
                'INSERT INTO answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
                [req.params.id, oRes.rows[0].id]
              );
            }
          }
        }

        if (quizId) await recalcQuizTotalMarks(client, quizId);
        await client.query('COMMIT');
        res.json({ ok: true });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // Regenerate a single question with Gemini AI
  apiApp.post(
    '/api/quiz-generator/questions/:id/regenerate',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      if (!isGeminiConfigured()) {
        res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const qRes = await pool.query('SELECT * FROM questions WHERE id = $1', [req.params.id]);
      if (!qRes.rows[0]) {
        res.status(404).json({ error: 'Question not found.' });
        return;
      }
      const oldQ = qRes.rows[0];
      if (oldQ.quiz_id) {
        if (!(await canManageQuiz(pool, req.user!, String(oldQ.quiz_id)))) {
          res.status(403).json({ error: 'You do not have permission to regenerate this question.' });
          return;
        }
      } else if (req.user!.role !== 'superadmin' && String(oldQ.created_by || '') !== req.user!.id) {
        res.status(403).json({ error: 'You do not have permission to regenerate this question.' });
        return;
      }
      const quizRes = oldQ.quiz_id ? await pool.query('SELECT * FROM quizzes WHERE id = $1', [oldQ.quiz_id]) : { rows: [] };
      const quiz = quizRes.rows[0] || {};
      const otherStemsRes = oldQ.quiz_id
        ? await pool.query(`SELECT ${qCols.textCol} AS stem FROM questions WHERE quiz_id = $1`, [oldQ.quiz_id])
        : { rows: [] };

      const out = await generateQuizBatch({
        sourceMethod: 'topic',
        examCategory: String(quiz.exam_category || 'MHT-CET'),
        subjectName: 'Science',
        topic: String(oldQ.topic || quiz.topic || quiz.title || 'General Concepts'),
        targetClass: String(quiz.target_class || ''),
        language: (String(oldQ.language || quiz.language || 'English') as QuizLanguage),
        customInstructions: req.body?.instructions ? String(req.body.instructions) : 'Generate a fresh, distinctly worded replacement question.',
        batchIndex: 0,
        totalBatches: 1,
        count: 1,
        difficulty: (String(oldQ.difficulty || 'medium') as QuizDifficulty),
        questionType: (String(oldQ.question_type || 'single_mcq') as QuizQuestionType),
        marksPerQuestion: Number(oldQ.marks || 1),
        existingStems: otherStemsRes.rows.map((r) => String(r.stem || '')),
      });

      const replacement = out.questions[0];
      if (!replacement) {
        res.status(500).json({ error: 'Could not generate a replacement question. Please try again.' });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE questions
           SET ${qCols.textCol} = $1,
               explanation = $2,
               correct_answer_text = $3,
               fingerprint_hash = $4,
               approval_status = 'pending_review',
               updated_at = now()
           WHERE id = $5`,
          [replacement.stem, replacement.explanation, replacement.correct_answer_text ?? null, replacement.fingerprint_hash, req.params.id]
        );
        await client.query('DELETE FROM answer_keys WHERE question_id = $1', [req.params.id]);
        await client.query('DELETE FROM question_options WHERE question_id = $1', [req.params.id]);
        const newOpts = [];
        for (let i = 0; i < replacement.options.length; i++) {
          const o = replacement.options[i];
          const oRes = await client.query(
            `INSERT INTO question_options (question_id, option_label, option_text, "${qCols.orderCol}")
             VALUES ($1,$2,$3,$4) RETURNING id, option_label, option_text`,
            [req.params.id, o.label, o.text, i + 1]
          );
          if (o.is_correct) {
            await client.query(
              'INSERT INTO answer_keys (question_id, option_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
              [req.params.id, oRes.rows[0].id]
            );
          }
          newOpts.push({ id: oRes.rows[0].id, label: oRes.rows[0].option_label, text: oRes.rows[0].option_text, is_correct: Boolean(o.is_correct) });
        }
        await client.query('COMMIT');
        res.json({
          item: {
            id: req.params.id,
            stem: replacement.stem,
            explanation: replacement.explanation,
            correct_answer_text: replacement.correct_answer_text || '',
            difficulty: replacement.difficulty,
            question_type: replacement.question_type,
            marks: Number(oldQ.marks || replacement.marks),
            approval_status: 'pending_review',
            options: newOpts,
          },
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // Approve all draft questions in a quiz
  apiApp.post(
    '/api/quiz-generator/quizzes/:quizId/approve-all',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid quiz ID.' });
        return;
      }
      const pool = requirePool();
      if (!(await canManageQuiz(pool, req.user!, req.params.quizId))) {
        res.status(403).json({ error: 'You do not have permission to approve questions for this quiz.' });
        return;
      }
      await ensureQuizEngineSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const upd = await pool.query(
        qCols.hasQuestionIsPublished
          ? `UPDATE questions SET approval_status = 'approved', is_published = true WHERE quiz_id = $1 AND approval_status != 'rejected' RETURNING id`
          : `UPDATE questions SET approval_status = 'approved' WHERE quiz_id = $1 AND approval_status != 'rejected' RETURNING id`,
        [req.params.quizId]
      );
      res.json({ approved_count: upd.rowCount || 0 });
    })
  );

  // Publish & assign quiz with full controls
  apiApp.post(
    '/api/quiz-generator/quizzes/:quizId/publish',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid quiz ID.' });
        return;
      }
      const pool = requirePool();
      if (!(await canManageQuiz(pool, req.user!, req.params.quizId))) {
        res.status(403).json({ error: 'You do not have permission to publish this quiz.' });
        return;
      }
      await ensureQuizEngineSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const schema = z.object({
        title: z.string().min(2).max(180).optional(),
        instructions: z.string().max(2000).optional(),
        institute_ids: z.array(z.string().uuid()).min(1),
        course_id: z.string().uuid().optional().nullable(),
        batch_ids: z.array(z.string().uuid()).optional().default([]),
        target_class: z.string().max(80).optional().nullable(),
        starts_at: z.string().optional().nullable(),
        ends_at: z.string().optional().nullable(),
        is_timed: z.boolean().default(true),
        duration_minutes: z.coerce.number().int().min(1).max(360).default(30),
        max_attempts: z.coerce.number().int().min(1).max(20).default(1),
        randomize_questions: z.boolean().default(false),
        randomize_options: z.boolean().default(false),
        mode: z.enum(['assessment', 'practice']).default('assessment'),
        show_answers_after_submit: z.boolean().default(true),
        show_explanations_after_submit: z.boolean().default(true),
        show_leaderboard: z.boolean().default(true),
        anonymize_leaderboard: z.boolean().default(false),
        negative_marking: z.boolean().default(false),
        negative_marks_per_wrong: z.coerce.number().min(0).max(10).default(0),
        unanswered_marks: z.coerce.number().min(-5).max(5).default(0),
        status: z.enum(['draft', 'scheduled', 'published']).default('published'),
        approve_reviewed_automatically: z.boolean().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Select at least one target institute and valid publishing settings.' });
        return;
      }
      const d = parsed.data;
      if (d.institute_ids.some((id) => !canAccessInstitute(req.user!, id))) {
        res.status(403).json({ error: 'Unauthorized institute target.' });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const qCountRes = await client.query(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE approval_status = 'approved')::int AS approved
           FROM questions WHERE quiz_id = $1 AND approval_status != 'rejected'`,
          [req.params.quizId]
        );
        const total = Number(qCountRes.rows[0]?.total || 0);
        const approved = Number(qCountRes.rows[0]?.approved || 0);
        if (total === 0) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'Add or generate at least one question before publishing.' });
          return;
        }
        if (d.status !== 'draft' && approved === 0) {
          if (d.approve_reviewed_automatically) {
            await client.query(
              qCols.hasQuestionIsPublished
                ? `UPDATE questions SET approval_status = 'approved', is_published = true WHERE quiz_id = $1 AND approval_status != 'rejected'`
                : `UPDATE questions SET approval_status = 'approved' WHERE quiz_id = $1 AND approval_status != 'rejected'`,
              [req.params.quizId]
            );
          } else {
            await client.query('ROLLBACK');
            res.status(400).json({ error: 'Please review and approve at least one question before publishing.' });
            return;
          }
        }

        const descCol = normalizeQuizTextCol(qCols);
        const isPub = d.status === 'published';
        await client.query(
          `UPDATE quizzes
           SET title = coalesce($1, title),
               ${descCol === 'description' ? 'description' : 'instructions'} = coalesce($2, ${descCol === 'description' ? 'description' : 'instructions'}),
               course_id = coalesce($3, course_id),
               target_class = $4,
               starts_at = $5,
               ends_at = $6,
               is_timed = $7,
               duration_minutes = $8,
               max_attempts = $9,
               allow_multiple_attempts = ($9 > 1),
               randomize_questions = $10,
               randomize_options = $11,
               mode = $12,
               show_answers_after_submit = $13,
               show_explanations_after_submit = $14,
               show_leaderboard = $15,
               anonymize_leaderboard = $16,
               negative_marking = $17,
               negative_marks_per_wrong = $18,
               unanswered_marks = $19,
               status = $20,
               ${qCols.hasQuizIsPublished ? 'is_published = $21,' : ''}
               updated_at = now()
           WHERE id = $${qCols.hasQuizIsPublished ? 22 : 21}`,
          qCols.hasQuizIsPublished
            ? [
                d.title?.trim() || null,
                d.instructions?.trim() || null,
                d.course_id || null,
                d.target_class || null,
                d.starts_at || null,
                d.ends_at || null,
                d.is_timed,
                d.duration_minutes,
                d.max_attempts,
                d.randomize_questions,
                d.randomize_options,
                d.mode,
                d.show_answers_after_submit,
                d.show_explanations_after_submit,
                d.show_leaderboard,
                d.anonymize_leaderboard,
                d.negative_marking,
                d.negative_marking ? d.negative_marks_per_wrong : 0,
                d.unanswered_marks,
                d.status,
                isPub,
                req.params.quizId,
              ]
            : [
                d.title?.trim() || null,
                d.instructions?.trim() || null,
                d.course_id || null,
                d.target_class || null,
                d.starts_at || null,
                d.ends_at || null,
                d.is_timed,
                d.duration_minutes,
                d.max_attempts,
                d.randomize_questions,
                d.randomize_options,
                d.mode,
                d.show_answers_after_submit,
                d.show_explanations_after_submit,
                d.show_leaderboard,
                d.anonymize_leaderboard,
                d.negative_marking,
                d.negative_marking ? d.negative_marks_per_wrong : 0,
                d.unanswered_marks,
                d.status,
                req.params.quizId,
              ]
        );

        await recalcQuizTotalMarks(client, req.params.quizId);

        // Sync quiz_institutes, quiz_batches, and quiz_assignments
        await client.query('DELETE FROM quiz_institutes WHERE quiz_id = $1', [req.params.quizId]);
        await client.query('DELETE FROM quiz_batches WHERE quiz_id = $1', [req.params.quizId]);
        await client.query('DELETE FROM quiz_assignments WHERE quiz_id = $1', [req.params.quizId]);

        for (const instId of d.institute_ids) {
          await client.query('INSERT INTO quiz_institutes (quiz_id, institute_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [
            req.params.quizId,
            instId,
          ]);
          if (d.batch_ids.length === 0) {
            await client.query(
              `INSERT INTO quiz_assignments (quiz_id, institute_id, course_id, target_class, available_from, deadline_at, assigned_by_account_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7)`,
              [req.params.quizId, instId, d.course_id || null, d.target_class || null, d.starts_at || null, d.ends_at || null, req.user!.id]
            );
          }
        }
        for (const batchId of d.batch_ids) {
          await client.query('INSERT INTO quiz_batches (quiz_id, batch_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [
            req.params.quizId,
            batchId,
          ]);
          const bRes = await client.query('SELECT institute_id, course_id FROM batches WHERE id = $1', [batchId]);
          if (bRes.rows[0]) {
            await client.query(
              `INSERT INTO quiz_assignments (quiz_id, institute_id, course_id, batch_id, target_class, available_from, deadline_at, assigned_by_account_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
               ON CONFLICT DO NOTHING`,
              [
                req.params.quizId,
                bRes.rows[0].institute_id,
                bRes.rows[0].course_id || d.course_id || null,
                batchId,
                d.target_class || null,
                d.starts_at || null,
                d.ends_at || null,
                req.user!.id,
              ]
            );
          }
        }

        await client.query('COMMIT');
        await logAuditPg(pool, req.user, 'QUIZ_PUBLISHED', 'quizzes', req.params.quizId, d.institute_ids[0], {
          status: d.status,
          mode: d.mode,
          institutes: d.institute_ids.length,
        });
        res.json({ ok: true, status: d.status });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  apiApp.delete(
    '/api/quiz-generator/quizzes/:quizId',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid quiz ID.' });
        return;
      }
      const pool = requirePool();
      if (!(await canManageQuiz(pool, req.user!, req.params.quizId))) {
        res.status(403).json({ error: 'You do not have permission to delete this quiz.' });
        return;
      }
      const attCheck = await pool.query('SELECT count(*)::int AS c FROM quiz_attempts WHERE quiz_id = $1', [req.params.quizId]);
      if (Number(attCheck.rows[0]?.c || 0) > 0) {
        await pool.query(`UPDATE quizzes SET status = 'closed', is_published = false WHERE id = $1`, [req.params.quizId]);
        res.json({ ok: true, closed: true, message: 'Quiz has student attempts, so it was closed instead of deleted to preserve records.' });
        return;
      }
      await pool.query('DELETE FROM questions WHERE quiz_id = $1', [req.params.quizId]);
      await pool.query('DELETE FROM quizzes WHERE id = $1', [req.params.quizId]);
      res.json({ ok: true, deleted: true });
    })
  );

  // -------------------------------------------------------------------------
  // 4. AUTHORITATIVE STUDENT EXAM ENGINE (Reconnect, Randomize, Scoring)
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/exams/:quizId/start',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid examination ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const quizRes = await pool.query('SELECT * FROM quizzes WHERE id = $1', [req.params.quizId]);
      const quiz = quizRes.rows[0];
      if (!quiz) {
        res.status(404).json({ error: 'Quiz not found.' });
        return;
      }
      if (!quiz.is_published && quiz.status !== 'published' && quiz.status !== 'live') {
        res.status(403).json({ error: 'This quiz is not currently published.' });
        return;
      }
      const now = Date.now();
      if (quiz.starts_at && new Date(quiz.starts_at).getTime() > now) {
        res.status(403).json({ error: 'This quiz is not yet open.' });
        return;
      }
      if (quiz.ends_at && new Date(quiz.ends_at).getTime() < now) {
        res.status(403).json({ error: 'The deadline for this quiz has passed.' });
        return;
      }

      const studentId = req.user!.student_id;
      const studentInstId = req.user!.institute_ids[0];
      if (!studentId || !studentInstId) {
        res.status(400).json({ error: 'Only enrolled student accounts can start a quiz attempt.' });
        return;
      }
      const eligibility = await isStudentEligibleForQuiz(pool, String(quiz.id), String(studentId), String(studentInstId));
      if (!eligibility.ok) {
        res.status(403).json({ error: eligibility.error });
        return;
      }

      const policy = extractSecurityPolicy(quiz);
      const rulesAccepted = req.body?.rules_accepted === true;

      // Check existing in-progress attempt first (seamless reconnection!)
      const activeRes = await pool.query(
        `SELECT * FROM quiz_attempts
         WHERE quiz_id = $1 AND student_id = $2 AND status = 'in_progress'
         ORDER BY started_at DESC LIMIT 1`,
        [quiz.id, studentId]
      );
      let attempt = activeRes.rows[0] || null;
      const isUntimed = quiz.is_timed === false;

      if (!attempt && policy.strict_mode && !rulesAccepted) {
        res.status(400).json({ error: 'You must read and agree to all examination rules before starting.' });
        return;
      }

      if (!attempt) {
        const doneCountRes = await pool.query(
          `SELECT count(*)::int AS c FROM quiz_attempts
           WHERE quiz_id = $1 AND student_id = $2 AND status IN ('submitted', 'evaluated', 'expired')`,
          [quiz.id, studentId]
        );
        const maxAttempts = Math.max(1, Number(quiz.max_attempts || (quiz.allow_multiple_attempts ? 5 : 1)));
        if (Number(doneCountRes.rows[0]?.c || 0) >= maxAttempts) {
          res.status(403).json({ error: `You have reached the maximum allowed attempts (${maxAttempts}) for this quiz.` });
          return;
        }
      }

      // Resolve linked Central Question Bank questions via exam_questions FIRST (zero duplication!)
      const refQRes = await pool.query(
        `SELECT q.id, q.${qCols.textCol} AS stem, q.question_type,
                COALESCE(eq.marks_override, q.marks) AS marks, q.difficulty, q.has_diagram
         FROM public.exam_questions eq
         JOIN public.questions q ON q.id = eq.question_id
         WHERE eq.exam_id = $1 AND q.approval_status != 'rejected'
         ORDER BY eq.question_order ASC`,
        [quiz.id]
      );
      const qRes =
        refQRes.rows.length > 0
          ? refQRes
          : await pool.query(
              `SELECT id, ${qCols.textCol} AS stem, question_type, marks, difficulty, COALESCE(has_diagram, false) AS has_diagram
               FROM questions
               WHERE quiz_id = $1 AND approval_status != 'rejected'
               ORDER BY ${qCols.hasQuestionNumber ? 'question_number ASC,' : ''} created_at ASC`,
              [quiz.id]
            );
      if (qRes.rows.length === 0) {
        res.status(400).json({ error: 'This quiz has no active questions yet.' });
        return;
      }

      const qIds = qRes.rows.map((q) => q.id);
      const [optsRes, assetsRes] = await Promise.all([
        pool.query(
          `SELECT id, question_id, option_label AS label, option_text AS text
           FROM question_options
           WHERE question_id = ANY($1::uuid[])
           ORDER BY "${qCols.orderCol}" ASC`,
          [qIds]
        ),
        pool.query(
          `SELECT id, question_id, option_id, caption, asset_type, original_filename
           FROM public.question_assets
           WHERE question_id = ANY($1::uuid[])
           ORDER BY display_order ASC, created_at ASC`,
          [qIds]
        ),
      ]);

      const assetsByQ = new Map<string, Array<{ id: string; url: string; caption?: string | null; asset_type: string }>>();
      const assetsByOpt = new Map<string, Array<{ id: string; url: string; caption?: string | null }>>();
      for (const a of assetsRes.rows) {
        const entry = {
          id: String(a.id),
          url: `/api/question-bank/assets/${a.id}`,
          caption: a.caption || null,
          asset_type: String(a.asset_type || 'diagram'),
        };
        if (a.option_id) {
          const list = assetsByOpt.get(String(a.option_id)) || [];
          list.push(entry);
          assetsByOpt.set(String(a.option_id), list);
        } else {
          const list = assetsByQ.get(String(a.question_id)) || [];
          list.push(entry);
          assetsByQ.set(String(a.question_id), list);
        }
      }

      const optsByQ = new Map<string, Array<{ id: string; label: string; text: string; assets: Array<{ id: string; url: string; caption?: string | null }> }>>();
      for (const o of optsRes.rows) {
        const list = optsByQ.get(o.question_id) || [];
        list.push({ id: o.id, label: o.label, text: o.text, assets: assetsByOpt.get(String(o.id)) || [] });
        optsByQ.set(o.question_id, list);
      }

      if (!attempt) {
        const startedAt = new Date();
        const deadline = isUntimed
          ? new Date(startedAt.getTime() + 7 * 24 * 60 * 60 * 1000)
          : new Date(startedAt.getTime() + Number(quiz.duration_minutes || 30) * 60 * 1000);

        const qOrder = quiz.randomize_questions
          ? shuffleArray(qRes.rows.map((q) => String(q.id)))
          : qRes.rows.map((q) => String(q.id));
        const optOrders: Record<string, string[]> = {};
        for (const q of qRes.rows) {
          const base = (optsByQ.get(q.id) || []).map((o) => String(o.id));
          optOrders[q.id] = quiz.randomize_options ? shuffleArray(base) : base;
        }

        const ins = await pool.query(
          `INSERT INTO quiz_attempts (
             quiz_id, student_id, institute_id, started_at, server_deadline_at, status,
             question_order_json, option_orders_json, mode, is_untimed, rules_accepted_at, violation_count, submission_reason
           )
           VALUES ($1,$2,$3,$4,$5,'in_progress',$6::jsonb,$7::jsonb,$8,$9,$10,0,'manual')
           RETURNING *`,
          [
            quiz.id,
            studentId,
            studentInstId,
            startedAt,
            deadline,
            JSON.stringify(qOrder),
            JSON.stringify(optOrders),
            quiz.mode || 'assessment',
            isUntimed,
            rulesAccepted ? startedAt : null,
          ]
        );
        attempt = ins.rows[0];
        await logExamActivityServer(pool, {
          quiz_id: String(quiz.id),
          attempt_id: String(attempt.id),
          student_id: String(studentId),
          institute_id: String(studentInstId),
          event_type: 'exam_started',
          violation_count: 0,
          metadata: { strict_mode: policy.strict_mode, require_fullscreen: policy.require_fullscreen },
        });
      } else {
        if (rulesAccepted && !attempt.rules_accepted_at) {
          await pool.query('UPDATE quiz_attempts SET rules_accepted_at = now() WHERE id = $1', [attempt.id]).catch(() => {});
        }
        await logExamActivityServer(pool, {
          quiz_id: String(quiz.id),
          attempt_id: String(attempt.id),
          student_id: String(studentId),
          institute_id: String(studentInstId),
          event_type: 'exam_resumed',
          violation_count: Number(attempt.violation_count || 0),
        });
      }

      const stuInfoRes = await pool.query(
        'SELECT full_name, admission_number, student_code FROM public.students WHERE id = $1 LIMIT 1',
        [studentId]
      );
      const stuInfo = stuInfoRes.rows[0];

      // Restore saved answers on reconnect
      const savedAnsRes = await pool.query(
        'SELECT question_id, selected_option_ids, text_answer, is_marked_for_review FROM quiz_answers WHERE attempt_id = $1',
        [attempt.id]
      );
      const savedAnswers: Record<string, string[]> = {};
      const savedTextAnswers: Record<string, string> = {};
      const savedMarked: Record<string, boolean> = {};
      for (const a of savedAnsRes.rows) {
        savedAnswers[a.question_id] = Array.isArray(a.selected_option_ids) ? a.selected_option_ids : [];
        if (a.text_answer) savedTextAnswers[a.question_id] = String(a.text_answer);
        savedMarked[a.question_id] = Boolean(a.is_marked_for_review);
      }

      const qOrder: string[] = Array.isArray(attempt.question_order_json)
        ? attempt.question_order_json
        : qRes.rows.map((q) => String(q.id));
      const optOrders: Record<string, string[]> = attempt.option_orders_json || {};
      const qMap = new Map(qRes.rows.map((q) => [String(q.id), q]));

      const orderedQuestions = qOrder
        .map((qid) => qMap.get(qid))
        .filter(Boolean)
        .map((q) => {
          const baseOpts = optsByQ.get(q.id) || [];
          const ord = optOrders[q.id];
          const sortedOpts = ord
            ? ord.map((oid) => baseOpts.find((o) => o.id === oid)).filter(Boolean)
            : baseOpts;
          return {
            id: q.id,
            stem: q.stem,
            question_type: q.question_type || 'single_mcq',
            difficulty: q.difficulty || 'medium',
            marks: Number(q.marks || 1),
            has_diagram: Boolean(q.has_diagram || (assetsByQ.get(String(q.id)) || []).length > 0),
            assets: assetsByQ.get(String(q.id)) || [],
            options: sortedOpts,
          };
        });

      res.json({
        attempt_id: attempt.id,
        reconnected: activeRes.rows.length > 0,
        quiz: {
          id: quiz.id,
          title: quiz.title,
          instructions: quiz.description || quiz.instructions || '',
          exam_category: quiz.exam_category || 'General Practice',
          mode: quiz.mode || 'assessment',
          is_timed: !isUntimed,
          duration_minutes: Number(quiz.duration_minutes || 30),
          max_marks: Number(quiz.total_marks || 0),
          negative_marking: Boolean(quiz.negative_marking),
          negative_marks_per_wrong: Number(quiz.negative_marks_per_wrong || 0),
          unanswered_marks: Number(quiz.unanswered_marks || 0),
        },
        server_now: new Date().toISOString(),
        server_deadline_at: new Date(attempt.server_deadline_at).toISOString(),
        security: policy,
        violation_count: Number(attempt.violation_count || 0),
        student_identifier: {
          name: stuInfo?.full_name || req.user!.full_name,
          code: stuInfo?.admission_number || stuInfo?.student_code || String(studentId).slice(0, 8).toUpperCase(),
        },
        questions: orderedQuestions,
        saved_answers: savedAnswers,
        saved_text_answers: savedTextAnswers,
        saved_marked: savedMarked,
      });
    })
  );

  apiApp.post(
    '/api/exams/attempts/:attemptId/answer',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid attempt ID.' });
        return;
      }
      const pool = requirePool();
      const attRes = await pool.query(
        'SELECT student_id, status, server_deadline_at, is_untimed FROM quiz_attempts WHERE id = $1',
        [req.params.attemptId]
      );
      if (!attRes.rows[0]) {
        res.status(404).json({ error: 'Attempt not found.' });
        return;
      }
      if (attRes.rows[0].student_id !== req.user!.student_id) {
        res.status(403).json({ error: 'Unauthorized attempt access.' });
        return;
      }
      if (attRes.rows[0].status !== 'in_progress') {
        res.status(400).json({ error: 'Attempt has already been submitted.' });
        return;
      }
      if (!attRes.rows[0].is_untimed && new Date(attRes.rows[0].server_deadline_at).getTime() + 15_000 < Date.now()) {
        res.status(400).json({ error: 'Time expired. Please submit your quiz.' });
        return;
      }
      const { question_id, selected_option_ids, text_answer, is_marked_for_review } = req.body;
      if (!isValidUuid(question_id)) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }
      await pool.query(
        `INSERT INTO quiz_answers (attempt_id, question_id, selected_option_ids, text_answer, is_marked_for_review, saved_at)
         VALUES ($1,$2,$3::uuid[],$4,$5,now())
         ON CONFLICT (attempt_id, question_id)
         DO UPDATE SET
           selected_option_ids = excluded.selected_option_ids,
           text_answer = excluded.text_answer,
           is_marked_for_review = excluded.is_marked_for_review,
           saved_at = now()`,
        [
          req.params.attemptId,
          question_id,
          Array.isArray(selected_option_ids) ? selected_option_ids.filter(isValidUuid) : [],
          typeof text_answer === 'string' ? text_answer.slice(0, 1000) : null,
          Boolean(is_marked_for_review),
        ]
      );
      await pool.query('UPDATE quiz_attempts SET last_activity_at = now() WHERE id = $1', [req.params.attemptId]).catch(() => {});
      res.json({ saved: true });
    })
  );

  // Transactional server-authoritative scoring with full formula support
  apiApp.post(
    '/api/exams/attempts/:attemptId/submit',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid attempt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureAiAuditSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const attRes = await client.query('SELECT * FROM quiz_attempts WHERE id = $1 FOR UPDATE', [req.params.attemptId]);
        const att = attRes.rows[0];
        if (!att) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Attempt not found.' });
          return;
        }
        if (att.student_id !== req.user!.student_id) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'Unauthorized attempt access.' });
          return;
        }

        // Prevent duplicate result submission — return existing evaluated result idempotently
        if (att.status === 'submitted' || att.status === 'evaluated') {
          const existingResult = await client.query('SELECT * FROM quiz_results WHERE attempt_id = $1', [att.id]);
          await client.query('COMMIT');
          res.json({ result: existingResult.rows[0], review: [], duplicate_prevented: true });
          return;
        }

        const quizRes = await client.query('SELECT * FROM quizzes WHERE id = $1', [att.quiz_id]);
        const quiz = quizRes.rows[0];

        // Atomically flush any pending offline/unsaved student answers BEFORE scoring
        // so zero responses are ever lost during auto-submit or connection drops.
        const pendingAnswers = Array.isArray(req.body?.pending_answers) ? req.body.pending_answers.slice(0, 300) : [];
        for (const pa of pendingAnswers) {
          if (!pa || typeof pa !== 'object' || !isValidUuid(String(pa.question_id || ''))) continue;
          const selIds = Array.isArray(pa.selected_option_ids)
            ? pa.selected_option_ids.map(String).filter(isValidUuid)
            : [];
          const txtAns = typeof pa.text_answer === 'string' ? pa.text_answer.slice(0, 1000) : null;
          await client.query(
            `INSERT INTO quiz_answers (attempt_id, question_id, selected_option_ids, text_answer, is_marked_for_review, saved_at)
             VALUES ($1,$2,$3::uuid[],$4,$5,now())
             ON CONFLICT (attempt_id, question_id)
             DO UPDATE SET
               selected_option_ids = excluded.selected_option_ids,
               text_answer = excluded.text_answer,
               is_marked_for_review = excluded.is_marked_for_review,
               saved_at = now()`,
            [att.id, String(pa.question_id), selIds, txtAns, Boolean(pa.is_marked_for_review)]
          );
        }
        // Load referenced Central Question Bank items via exam_questions FIRST (zero duplication!)
        const refQsRes = await client.query(
          `SELECT q.id, q.${qCols.textCol} AS stem, q.question_type,
                  COALESCE(eq.marks_override, q.marks) AS marks,
                  eq.negative_marks_override,
                  q.explanation, q.detailed_solution, q.formula_used, q.concept_tested, q.diagram_explanation,
                  q.correct_answer_text, q.topic, q.chapter_name,
                  qa.selected_option_ids, qa.text_answer
           FROM public.exam_questions eq
           JOIN public.questions q ON q.id = eq.question_id
           LEFT JOIN quiz_answers qa ON qa.attempt_id = $1 AND qa.question_id = q.id
           WHERE eq.exam_id = $2 AND q.approval_status != 'rejected'
           ORDER BY eq.question_order ASC`,
          [att.id, quiz.id]
        );
        const qsRes =
          refQsRes.rows.length > 0
            ? refQsRes
            : await client.query(
                `SELECT q.id, q.${qCols.textCol} AS stem, q.question_type, q.marks,
                        NULL::numeric AS negative_marks_override,
                        q.explanation, q.detailed_solution, q.formula_used, q.concept_tested, q.diagram_explanation,
                        q.correct_answer_text, q.topic, q.chapter_name,
                        qa.selected_option_ids, qa.text_answer
                 FROM questions q
                 LEFT JOIN quiz_answers qa ON qa.attempt_id = $1 AND qa.question_id = q.id
                 WHERE q.quiz_id = $2 AND q.approval_status != 'rejected'
                 ORDER BY ${qCols.hasQuestionNumber ? 'q.question_number ASC,' : ''} q.created_at ASC`,
                [att.id, quiz.id]
              );

        const qIds = qsRes.rows.map((q) => q.id);
        const [keysRes, optsRes, assetsRes] = await Promise.all([
          client.query('SELECT question_id, option_id FROM answer_keys WHERE question_id = ANY($1::uuid[])', [qIds]),
          client.query(
            `SELECT id, question_id, option_label, option_text
             FROM question_options
             WHERE question_id = ANY($1::uuid[])
             ORDER BY "${qCols.orderCol}" ASC, option_label ASC`,
            [qIds]
          ),
          client.query(
            `SELECT id, question_id, option_id, caption, asset_type
             FROM public.question_assets
             WHERE question_id = ANY($1::uuid[])
             ORDER BY display_order ASC, created_at ASC`,
            [qIds]
          ).catch(() => ({ rows: [] })),
        ]);

        const assetsByQ = new Map<string, Array<{ id: string; url: string; caption?: string | null; asset_type: string }>>();
        const assetsByOpt = new Map<string, Array<{ id: string; url: string; caption?: string | null }>>();
        for (const a of assetsRes.rows) {
          const entry = {
            id: String(a.id),
            url: `/api/question-bank/assets/${a.id}`,
            caption: a.caption || null,
            asset_type: String(a.asset_type || 'diagram'),
          };
          if (a.option_id) {
            const list = assetsByOpt.get(String(a.option_id)) || [];
            list.push(entry);
            assetsByOpt.set(String(a.option_id), list);
          } else {
            const list = assetsByQ.get(String(a.question_id)) || [];
            list.push(entry);
            assetsByQ.set(String(a.question_id), list);
          }
        }

        const keysByQ = new Map<string, string[]>();
        for (const k of keysRes.rows) {
          const list = keysByQ.get(k.question_id) || [];
          list.push(String(k.option_id));
          keysByQ.set(k.question_id, list);
        }
        const optsById = new Map(optsRes.rows.map((o) => [String(o.id), o]));
        const optsByQ = new Map<
          string,
          Array<{ id: string; label: string; text: string; assets: Array<{ id: string; url: string; caption?: string | null }> }>
        >();
        for (const o of optsRes.rows) {
          const list = optsByQ.get(String(o.question_id)) || [];
          list.push({
            id: String(o.id),
            label: String(o.option_label || ''),
            text: String(o.option_text || ''),
            assets: assetsByOpt.get(String(o.id)) || [],
          });
          optsByQ.set(String(o.question_id), list);
        }

        const negEnabled = Boolean(quiz.negative_marking);
        const negMarks = negEnabled ? Number(quiz.negative_marks_per_wrong || 0) : 0;
        const unansweredMarks = Number(quiz.unanswered_marks || 0);

        let correctCount = 0;
        let incorrectCount = 0;
        let unansweredCount = 0;
        let marksObtained = 0;
        let maxMarks = 0;
        const breakdown: Array<Record<string, unknown>> = [];

        for (const q of qsRes.rows) {
          const qMarks = Number(q.marks || quiz.marks_per_correct || 1);
          const qNeg = q.negative_marks_override != null ? Number(q.negative_marks_override) : negMarks;
          maxMarks += qMarks;
          const qType = String(q.question_type || 'single_mcq');
          const selIds: string[] = Array.isArray(q.selected_option_ids) ? q.selected_option_ids.map(String) : [];
          const txtAns = typeof q.text_answer === 'string' ? q.text_answer.trim() : '';
          const correctIds = (keysByQ.get(q.id) || []).sort();

          let status: 'correct' | 'incorrect' | 'unanswered' = 'unanswered';
          let awarded = 0;

          if (qType === 'fill_blank' || qType === 'numerical') {
            if (!txtAns) {
              status = 'unanswered';
              awarded = unansweredMarks;
              unansweredCount++;
            } else {
              const expected = String(q.correct_answer_text || '').trim().toLowerCase();
              const normUser = txtAns.toLowerCase().replace(/\s+/g, '');
              const normExp = expected.replace(/\s+/g, '');
              const numUser = Number.parseFloat(normUser);
              const numExp = Number.parseFloat(normExp);
              const match =
                (normExp && normUser === normExp) ||
                (qType === 'numerical' && Number.isFinite(numUser) && Number.isFinite(numExp) && Math.abs(numUser - numExp) <= 0.01);
              if (match) {
                status = 'correct';
                awarded = qMarks;
                correctCount++;
              } else {
                status = 'incorrect';
                awarded = -qNeg;
                incorrectCount++;
              }
            }
          } else {
            if (selIds.length === 0) {
              status = 'unanswered';
              awarded = unansweredMarks;
              unansweredCount++;
            } else {
              const sortedSel = [...new Set(selIds)].sort();
              const isMatch =
                correctIds.length > 0 &&
                sortedSel.length === correctIds.length &&
                sortedSel.every((v, i) => v === correctIds[i]);
              if (isMatch) {
                status = 'correct';
                awarded = qMarks;
                correctCount++;
              } else {
                status = 'incorrect';
                awarded = -qNeg;
                incorrectCount++;
              }
            }
          }

          marksObtained += awarded;
          const correctLabels = correctIds
            .map((oid) => optsById.get(oid))
            .filter(Boolean)
            .map((o) => `${o.option_label}. ${o.option_text}`);
          const selectedLabels = selIds
            .map((oid) => optsById.get(oid))
            .filter(Boolean)
            .map((o) => `${o.option_label}. ${o.option_text}`);

          breakdown.push({
            question_id: q.id,
            stem: q.stem,
            topic: q.topic || quiz.topic || 'General',
            chapter_name: q.chapter_name || quiz.chapter_name || q.topic || 'General',
            question_type: qType,
            status,
            is_correct: status === 'correct',
            marks_awarded: Math.round(awarded * 100) / 100,
            max_marks: qMarks,
            selected: qType === 'fill_blank' || qType === 'numerical' ? txtAns : selectedLabels.join(', '),
            correct_answer: qType === 'fill_blank' || qType === 'numerical' ? String(q.correct_answer_text || '') : correctLabels.join(', '),
            selected_option_ids: selIds,
            correct_option_ids: correctIds,
            options: optsByQ.get(String(q.id)) || [],
            assets: assetsByQ.get(String(q.id)) || [],
            explanation: String(q.explanation || ''),
            detailed_solution: String(q.detailed_solution || ''),
            formula_used: String(q.formula_used || ''),
            concept_tested: String(q.concept_tested || ''),
            diagram_explanation: String(q.diagram_explanation || ''),
          });
        }

        marksObtained = Math.round(marksObtained * 100) / 100;
        maxMarks = Math.round(maxMarks * 100) / 100;
        const pct = maxMarks > 0 ? Math.round((marksObtained / maxMarks) * 10000) / 100 : 0;
        const elapsedSec = Math.max(1, Math.round((Date.now() - new Date(att.started_at).getTime()) / 1000));
        const timeTaken = att.is_untimed
          ? elapsedSec
          : Math.min(Number(quiz.duration_minutes || 30) * 60, elapsedSec);
        const timerExpired = !att.is_untimed && Date.now() > new Date(att.server_deadline_at).getTime();
        const policy = extractSecurityPolicy(quiz);
        const currentViolations = Number(att.violation_count || 0);
        const requestedReason = typeof req.body?.submission_reason === 'string' ? req.body.submission_reason : 'manual';

        // Server-authoritative submission reason (never blindly trust client reason)
        let submissionReason: 'manual' | 'timer_expired' | 'rule_violation_limit' = 'manual';
        let autoSub = false;
        if (
          requestedReason === 'rule_violation_limit' &&
          policy.strict_mode &&
          policy.auto_submit_on_max_warnings &&
          currentViolations >= policy.max_tab_warnings
        ) {
          submissionReason = 'rule_violation_limit';
          autoSub = true;
        } else if (timerExpired) {
          submissionReason = 'timer_expired';
          autoSub = true;
        } else if (
          policy.strict_mode &&
          policy.auto_submit_on_max_warnings &&
          currentViolations >= policy.max_tab_warnings
        ) {
          submissionReason = 'rule_violation_limit';
          autoSub = true;
        }

        await client.query(
          `UPDATE quiz_attempts
           SET status = 'evaluated', submitted_at = now(), auto_submitted = $1, submission_reason = $2,
               time_taken_seconds = $3, last_activity_at = now()
           WHERE id = $4`,
          [autoSub, submissionReason, timeTaken, att.id]
        );

        await logExamActivityServer(client, {
          quiz_id: String(quiz.id),
          attempt_id: String(att.id),
          student_id: String(att.student_id),
          institute_id: att.institute_id ? String(att.institute_id) : null,
          event_type: autoSub ? 'exam_auto_submitted' : 'exam_completed',
          violation_count: currentViolations,
          submission_reason: submissionReason,
          metadata: { saved_pending_count: pendingAnswers.length },
        });

        const resIns = await client.query(
          `INSERT INTO quiz_results (
             attempt_id, quiz_id, student_id, institute_id,
             marks_obtained, max_marks, percentage,
             correct_count, incorrect_count, unanswered_count,
             time_taken_seconds, question_breakdown_json
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
           RETURNING *`,
          [
            att.id,
            quiz.id,
            att.student_id,
            att.institute_id,
            marksObtained,
            maxMarks,
            pct,
            correctCount,
            incorrectCount,
            unansweredCount,
            timeTaken,
            JSON.stringify(breakdown),
          ]
        );

        await client.query('COMMIT');

        const endsAtMs = quiz.ends_at ? new Date(quiz.ends_at).getTime() : null;
        const releaseMode = String(quiz.results_release_mode || 'after_end_time');
        const resultsReleased =
          quiz.mode === 'practice' ||
          releaseMode === 'immediately' ||
          !endsAtMs ||
          Date.now() >= endsAtMs;
        const showAns = resultsReleased && quiz.show_answers_after_submit !== false;
        const showExp = resultsReleased && quiz.show_explanations_after_submit !== false;
        const review =
          showAns || showExp
            ? breakdown.map((b) => ({
                question_id: b.question_id,
                stem: b.stem,
                chapter_name: b.chapter_name,
                question_type: b.question_type,
                status: b.status,
                is_correct: b.is_correct,
                marks_awarded: b.marks_awarded,
                max_marks: b.max_marks,
                selected: b.selected,
                selected_option_ids: b.selected_option_ids,
                options: b.options,
                assets: b.assets,
                correct_option_ids: showAns ? b.correct_option_ids : undefined,
                correct_answer: showAns ? b.correct_answer : undefined,
                explanation: showExp ? b.explanation : undefined,
                detailed_solution: showExp ? b.detailed_solution : undefined,
                formula_used: showExp ? b.formula_used : undefined,
                concept_tested: showExp ? b.concept_tested : undefined,
                diagram_explanation: showExp ? b.diagram_explanation : undefined,
              }))
            : [];

        res.json({
          result: {
            ...resIns.rows[0],
            marks_obtained: Number(resIns.rows[0].marks_obtained),
            max_marks: Number(resIns.rows[0].max_marks),
            percentage: Number(resIns.rows[0].percentage),
          },
          scoring_policy: {
            negative_marking: negEnabled,
            negative_marks_per_wrong: negMarks,
            unanswered_marks: unansweredMarks,
          },
          results_released: resultsReleased,
          release_after: !resultsReleased && quiz.ends_at ? new Date(quiz.ends_at).toISOString() : null,
          auto_submitted: autoSub,
          submission_reason: submissionReason,
          violation_count: currentViolations,
          review,
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // -------------------------------------------------------------------------
  // 5. QUIZ ANALYTICS & CSV REPORT EXPORT (Real PostgreSQL Aggregations)
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/quiz-generator/analytics/overview',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      if (instFilter && (!isValidUuid(instFilter) || !canAccessInstitute(req.user!, instFilter))) {
        res.status(403).json({ error: 'Unauthorized institute filter.' });
        return;
      }

      const instClause = instFilter
        ? `WHERE r.institute_id = $1`
        : req.user!.role === 'superadmin'
        ? ''
        : `WHERE r.institute_id = ANY($1::uuid[])`;
      const instParams: unknown[] = instFilter ? [instFilter] : req.user!.role === 'superadmin' ? [] : [req.user!.institute_ids];

      const quizJoinFilter = instFilter
        ? 'AND r.institute_id = $1'
        : req.user!.role === 'superadmin'
        ? ''
        : 'AND r.institute_id = ANY($1::uuid[])';

      const [summaryRes, byInstRes, byQuizRes] = await Promise.all([
        pool.query(
          `SELECT count(*)::int AS total_attempts,
                  coalesce(round(avg(r.percentage), 2), 0) AS avg_percentage,
                  coalesce(max(r.percentage), 0) AS highest_percentage,
                  coalesce(min(r.percentage), 0) AS lowest_percentage,
                  count(DISTINCT r.quiz_id)::int AS attempted_quizzes
           FROM quiz_results r ${instClause}`,
          instParams
        ),
        pool.query(
          `SELECT i.name AS institute_name,
                  count(*)::int AS attempts,
                  round(avg(r.percentage), 1) AS avg_percentage
           FROM quiz_results r
           JOIN institutes i ON i.id = r.institute_id
           ${instClause}
           GROUP BY i.name ORDER BY avg_percentage DESC`,
          instParams
        ),
        pool.query(
          `SELECT q.id AS quiz_id, q.title, q.exam_category,
                  count(r.id)::int AS attempts,
                  coalesce(round(avg(r.percentage), 1), 0) AS avg_percentage,
                  coalesce(max(r.percentage), 0) AS highest_percentage,
                  coalesce(min(r.percentage), 0) AS lowest_percentage
           FROM quizzes q
           LEFT JOIN quiz_results r ON r.quiz_id = q.id ${quizJoinFilter}
           GROUP BY q.id, q.title, q.exam_category
           ORDER BY attempts DESC, q.created_at DESC LIMIT 20`,
          instParams
        ),
      ]);

      res.json({
        summary: {
          total_attempts: Number(summaryRes.rows[0]?.total_attempts || 0),
          avg_percentage: Number(summaryRes.rows[0]?.avg_percentage || 0),
          highest_percentage: Number(summaryRes.rows[0]?.highest_percentage || 0),
          lowest_percentage: Number(summaryRes.rows[0]?.lowest_percentage || 0),
          attempted_quizzes: Number(summaryRes.rows[0]?.attempted_quizzes || 0),
        },
        institute_performance: byInstRes.rows.map((r) => ({
          institute_name: String(r.institute_name),
          attempts: Number(r.attempts),
          avg_percentage: Number(r.avg_percentage),
        })),
        quiz_performance: byQuizRes.rows.map((r) => ({
          quiz_id: String(r.quiz_id),
          title: String(r.title),
          exam_category: String(r.exam_category || 'General Practice'),
          attempts: Number(r.attempts),
          avg_percentage: Number(r.avg_percentage),
          highest_percentage: Number(r.highest_percentage),
          lowest_percentage: Number(r.lowest_percentage),
        })),
      });
    })
  );

  apiApp.get(
    '/api/quiz-generator/quizzes/:quizId/analytics',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid quiz ID.' });
        return;
      }
      const pool = requirePool();
      await ensureQuizEngineSchema(pool);

      const [quizRes, attCountRes, resultsRes] = await Promise.all([
        pool.query('SELECT id, title, exam_category, total_marks, duration_minutes, topic FROM quizzes WHERE id = $1', [req.params.quizId]),
        pool.query('SELECT count(*)::int AS started FROM quiz_attempts WHERE quiz_id = $1', [req.params.quizId]),
        pool.query(
          `SELECT r.*, s.full_name AS student_name, s.admission_number, i.name AS institute_name
           FROM quiz_results r
           JOIN students s ON s.id = r.student_id
           JOIN institutes i ON i.id = r.institute_id
           WHERE r.quiz_id = $1
           ORDER BY r.marks_obtained DESC, r.time_taken_seconds ASC`,
          [req.params.quizId]
        ),
      ]);
      if (!quizRes.rows[0]) {
        res.status(404).json({ error: 'Quiz not found.' });
        return;
      }
      if (!(await canManageQuiz(pool, req.user!, req.params.quizId))) {
        res.status(403).json({ error: 'You do not have access to this quiz analytics.' });
        return;
      }

      const started = Number(attCountRes.rows[0]?.started || 0);
      const rows = resultsRes.rows.filter((r) => req.user!.role === 'superadmin' || canAccessInstitute(req.user!, String(r.institute_id)));
      const totalAttempts = rows.length;
      const scores = rows.map((r) => Number(r.marks_obtained || 0));
      const pcts = rows.map((r) => Number(r.percentage || 0));

      const qAcc = new Map<string, { question_id: string; stem: string; topic: string; correct: number; total: number }>();
      const topicAcc = new Map<string, { topic: string; correct: number; total: number }>();
      const instAcc = new Map<string, { institute_name: string; attempts: number; sumPct: number }>();

      for (const r of rows) {
        const instKey = String(r.institute_name);
        const ia = instAcc.get(instKey) || { institute_name: instKey, attempts: 0, sumPct: 0 };
        ia.attempts++;
        ia.sumPct += Number(r.percentage || 0);
        instAcc.set(instKey, ia);

        const bd = Array.isArray(r.question_breakdown_json) ? r.question_breakdown_json : [];
        for (const item of bd) {
          const qid = String(item.question_id || '');
          if (!qid) continue;
          const qa = qAcc.get(qid) || { question_id: qid, stem: String(item.stem || ''), topic: String(item.topic || 'General'), correct: 0, total: 0 };
          qa.total++;
          if (item.is_correct) qa.correct++;
          qAcc.set(qid, qa);

          const tp = String(item.topic || 'General');
          const ta = topicAcc.get(tp) || { topic: tp, correct: 0, total: 0 };
          ta.total++;
          if (item.is_correct) ta.correct++;
          topicAcc.set(tp, ta);
        }
      }

      res.json({
        quiz: quizRes.rows[0],
        summary: {
          total_attempts: totalAttempts,
          started_attempts: started,
          completion_rate: started > 0 ? Math.round((totalAttempts / started) * 100) : 0,
          avg_score: totalAttempts ? Math.round((scores.reduce((a, b) => a + b, 0) / totalAttempts) * 100) / 100 : 0,
          avg_percentage: totalAttempts ? Math.round((pcts.reduce((a, b) => a + b, 0) / totalAttempts) * 100) / 100 : 0,
          highest_score: totalAttempts ? Math.max(...scores) : 0,
          lowest_score: totalAttempts ? Math.min(...scores) : 0,
        },
        question_accuracy: Array.from(qAcc.values()).map((q) => ({
          ...q,
          accuracy: q.total > 0 ? Math.round((q.correct / q.total) * 100) : 0,
        })),
        topic_performance: Array.from(topicAcc.values()).map((t) => ({
          ...t,
          accuracy: t.total > 0 ? Math.round((t.correct / t.total) * 100) : 0,
        })),
        institute_performance: Array.from(instAcc.values()).map((i) => ({
          institute_name: i.institute_name,
          attempts: i.attempts,
          avg_percentage: i.attempts > 0 ? Math.round((i.sumPct / i.attempts) * 10) / 10 : 0,
        })),
        student_results: rows.map((r, idx) => ({
          rank: idx + 1,
          student_name: String(r.student_name),
          admission_number: String(r.admission_number || ''),
          institute_name: String(r.institute_name),
          marks_obtained: Number(r.marks_obtained),
          max_marks: Number(r.max_marks),
          percentage: Number(r.percentage),
          correct_count: Number(r.correct_count),
          incorrect_count: Number(r.incorrect_count),
          unanswered_count: Number(r.unanswered_count),
          time_taken_seconds: Number(r.time_taken_seconds),
          evaluated_at: r.evaluated_at,
        })),
      });
    })
  );

  apiApp.get(
    '/api/quiz-generator/quizzes/:quizId/export-csv',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid quiz ID.' });
        return;
      }
      const pool = requirePool();
      if (!(await canManageQuiz(pool, req.user!, req.params.quizId))) {
        res.status(403).json({ error: 'You do not have permission to export results for this quiz.' });
        return;
      }
      const rows = await pool.query(
        `SELECT r.institute_id, s.full_name, s.admission_number, i.name AS institute_name,
                r.marks_obtained, r.max_marks, r.percentage,
                r.correct_count, r.incorrect_count, r.unanswered_count,
                r.time_taken_seconds, r.evaluated_at
         FROM quiz_results r
         JOIN students s ON s.id = r.student_id
         JOIN institutes i ON i.id = r.institute_id
         WHERE r.quiz_id = $1
         ORDER BY r.marks_obtained DESC, r.time_taken_seconds ASC`,
        [req.params.quizId]
      );
      const filtered = rows.rows.filter(
        (r) => req.user!.role === 'superadmin' || canAccessInstitute(req.user!, String(r.institute_id))
      );
      const header = ['Rank', 'Student', 'Admission No', 'Institute', 'Marks Obtained', 'Max Marks', 'Percentage', 'Correct', 'Incorrect', 'Unanswered', 'Time (s)', 'Evaluated At']
        .map(csvCell)
        .join(',');
      const lines = filtered.map((r, i) =>
        [
          i + 1,
          r.full_name,
          r.admission_number,
          r.institute_name,
          r.marks_obtained,
          r.max_marks,
          r.percentage,
          r.correct_count,
          r.incorrect_count,
          r.unanswered_count,
          r.time_taken_seconds,
          new Date(r.evaluated_at).toISOString(),
        ]
          .map(csvCell)
          .join(',')
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="eduvista-quiz-results-${req.params.quizId.slice(0, 8)}.csv"`);
      res.send([header, ...lines].join('\n'));
    })
  );
}
