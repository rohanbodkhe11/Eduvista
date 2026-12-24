import type { Express, RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AppRole, AuthUser } from '../src/types/erp.js';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { syncQuestionBankChapterLinks } from './chapter-link.js';
import { getQuizSchemaInfo } from './quiz-schema.js';

export interface BulkPublishDeps {
  requirePool: () => Pool;
  requireAuth: RequestHandler;
  requireRole: (...roles: AppRole[]) => RequestHandler;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (value: string) => boolean;
  asyncHandler: (fn: (req: any, res: any) => Promise<void>) => RequestHandler;
  writeAudit?: (pool: Pool, req: any, action: string, entity: string, entityId: string | null, details?: Record<string, unknown>) => Promise<void>;
}

const ALLOWED_PRACTICE_TYPES = new Set([
  'single_mcq',
  'multi_mcq',
  'true_false',
  'assertion_reason',
  'numerical',
  'fill_blank',
  'mcq',
]);

const OPTION_BASED_TYPES = new Set(['single_mcq', 'multi_mcq', 'true_false', 'assertion_reason', 'mcq']);
const SINGLE_ANSWER_TYPES = new Set(['single_mcq', 'true_false', 'assertion_reason', 'mcq']);
const TEXT_ANSWER_TYPES = new Set(['numerical', 'fill_blank']);

interface QuestionSchemaFlags {
  hasSubjectId: boolean;
  hasChapterId: boolean;
  hasCourseId: boolean;
}

let cachedFlags: QuestionSchemaFlags | null = null;

async function getQuestionSchemaFlags(pool: Pool): Promise<QuestionSchemaFlags> {
  if (cachedFlags) return cachedFlags;
  const res = await pool.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'questions'
       AND column_name IN ('subject_id', 'chapter_id', 'course_id')`
  );
  const cols = new Set(res.rows.map((r) => String(r.column_name)));
  cachedFlags = {
    hasSubjectId: cols.has('subject_id'),
    hasChapterId: cols.has('chapter_id'),
    hasCourseId: cols.has('course_id'),
  };
  return cachedFlags;
}

function norm(v: unknown): string {
  return String(v ?? '').trim().toLowerCase();
}

function normStem(v: unknown): string {
  return String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function pickDiff(row: Record<string, unknown>): 'easy' | 'medium' | 'hard' {
  const d = norm(row.difficulty || row.difficulty_label || 'medium');
  if (d === 'easy' || d === 'hard') return d;
  return 'medium';
}

interface ValidationOutcome {
  valid: boolean;
  reasons: string[];
  category: 'answer_or_options' | 'classification' | 'diagram' | 'duplicate' | 'approval' | 'type' | 'valid';
  examName: string;
  subjectName: string;
  chapterName: string;
  effectiveType: string;
  stemPreview: string;
  duplicateFingerprint: string;
}

interface LoadedQuestionRow {
  id: string;
  question_code: string | null;
  stem: string | null;
  question_type: string | null;
  difficulty: string | null;
  difficulty_label: string | null;
  marks: number | string | null;
  explanation: string | null;
  correct_answer_text: string | null;
  correct_option_label: string | null;
  exam_name: string | null;
  exam_category: string | null;
  subject_id: string | null;
  subject_name: string | null;
  joined_subject_name: string | null;
  joined_subject_course_id: string | null;
  chapter_id: string | null;
  chapter_name: string | null;
  joined_chapter_name: string | null;
  joined_chapter_number: number | null;
  course_id: string | null;
  topic: string | null;
  approval_status: string | null;
  is_flagged: boolean | null;
  flag_reason: string | null;
  has_diagram: boolean | null;
  diagram_count: number | null;
  practice_published: boolean | null;
  practice_institute_ids: string[] | null;
  practice_course_ids: string[] | null;
  practice_batch_ids: string[] | null;
  practice_class_standards: string[] | null;
  institute_id: string | null;
  original_question_number: number | null;
  created_at: string;
}

interface OptionAgg {
  id: string;
  label: string;
  text: string;
  hasAsset: boolean;
}

interface AssetCheck {
  id: string;
  option_id: string | null;
  accessible: boolean;
}

async function fetchHydratedQuestions(
  db: Pool | PoolClient,
  qColsTextCol: 'question_text' | 'stem',
  qColsOrderCol: 'option_order' | 'sort_order',
  flags: QuestionSchemaFlags,
  questionIds?: string[]
): Promise<{
  rows: LoadedQuestionRow[];
  optionsByQ: Map<string, OptionAgg[]>;
  answerKeyOptIdsByQ: Map<string, string[]>;
  assetsByQ: Map<string, AssetCheck[]>;
  existingCourseIds: Set<string>;
}> {
  const subjSelect = flags.hasSubjectId ? 'q.subject_id' : 'NULL::uuid AS subject_id';
  const chapSelect = flags.hasChapterId ? 'q.chapter_id' : 'NULL::uuid AS chapter_id';
  const courseSelect = flags.hasCourseId ? 'q.course_id' : 'NULL::uuid AS course_id';
  const joinedSubjName = flags.hasSubjectId ? 's.name AS joined_subject_name' : 'NULL::text AS joined_subject_name';
  const joinedSubjCourse = flags.hasSubjectId ? 's.course_id AS joined_subject_course_id' : 'NULL::uuid AS joined_subject_course_id';
  const joinedChapName = flags.hasChapterId ? 'c.name AS joined_chapter_name' : 'NULL::text AS joined_chapter_name';
  const joinedChapNum = flags.hasChapterId ? 'c.chapter_number AS joined_chapter_number' : 'NULL::int AS joined_chapter_number';
  const subjJoin = flags.hasSubjectId ? 'LEFT JOIN public.subjects s ON s.id = q.subject_id' : '';
  const chapJoin = flags.hasChapterId ? 'LEFT JOIN public.chapters c ON c.id = q.chapter_id' : '';

  const whereParts = [
    `q.source_bank_question_id IS NULL`,
    `COALESCE(q.is_archived, false) = false`,
  ];
  const params: unknown[] = [];
  if (questionIds && questionIds.length > 0) {
    params.push(questionIds);
    whereParts.push(`q.id = ANY($1::uuid[])`);
  }

  const qRes = await db.query(
    `SELECT q.id, q.question_code, q.${qColsTextCol} AS stem, q.question_type::text AS question_type,
            q.difficulty::text AS difficulty, q.difficulty_label, q.marks, q.explanation,
            q.correct_answer_text, q.correct_option_label,
            q.exam_name, q.exam_category,
            ${subjSelect}, q.subject_name, ${joinedSubjName}, ${joinedSubjCourse},
            ${chapSelect}, q.chapter_name, ${joinedChapName}, ${joinedChapNum},
            ${courseSelect}, q.topic, q.approval_status, q.is_flagged, q.flag_reason,
            q.has_diagram, q.diagram_count, COALESCE(q.practice_published, false) AS practice_published,
            q.practice_institute_ids, q.practice_course_ids, q.practice_batch_ids, q.practice_class_standards,
            q.institute_id, q.original_question_number, q.created_at
     FROM public.questions q
     ${subjJoin}
     ${chapJoin}
     WHERE ${whereParts.join(' AND ')}
     ORDER BY COALESCE(NULLIF(trim(q.exam_name), ''), NULLIF(trim(q.exam_category), ''), 'ZZZ'),
              COALESCE(NULLIF(trim(${flags.hasSubjectId ? 's.name' : 'NULL'}), ''), NULLIF(trim(q.subject_name), ''), 'ZZZ'),
              COALESCE(${flags.hasChapterId ? 'c.chapter_number' : 'NULL'}, 999999),
              COALESCE(NULLIF(trim(${flags.hasChapterId ? 'c.name' : 'NULL'}), ''), NULLIF(trim(q.chapter_name), ''), 'ZZZ'),
              COALESCE(q.original_question_number, 999999),
              q.id ASC`,
    params
  );

  const rows = qRes.rows as LoadedQuestionRow[];
  const ids = rows.map((r) => String(r.id));

  const optionsByQ = new Map<string, OptionAgg[]>();
  const answerKeyOptIdsByQ = new Map<string, string[]>();
  const assetsByQ = new Map<string, AssetCheck[]>();
  const existingCourseIds = new Set<string>();

  if (ids.length === 0) {
    return { rows, optionsByQ, answerKeyOptIdsByQ, assetsByQ, existingCourseIds };
  }

  const [optsRes, keysRes, assetsRes, coursesRes] = await Promise.all([
    db.query(
      `SELECT qo.id, qo.question_id, qo.option_label AS label, qo.option_text AS text
       FROM public.question_options qo
       WHERE qo.question_id = ANY($1::uuid[])
       ORDER BY qo."${qColsOrderCol}" ASC`,
      [ids]
    ),
    db.query(
      `SELECT question_id, option_id
       FROM public.answer_keys
       WHERE question_id = ANY($1::uuid[])`,
      [ids]
    ),
    db.query(
      `SELECT qa.id, qa.question_id, qa.option_id,
              (
                (qa.storage_bucket IS NOT NULL AND length(trim(qa.storage_bucket)) > 0 AND qa.storage_path IS NOT NULL AND length(trim(qa.storage_path)) > 0)
                OR EXISTS (
                  SELECT 1 FROM public.question_asset_blobs qab
                  WHERE qab.asset_id = qa.id AND octet_length(qab.content_bytea) > 0
                )
              ) AS accessible
       FROM public.question_assets qa
       WHERE qa.question_id = ANY($1::uuid[])`,
      [ids]
    ),
    db.query(`SELECT id FROM public.courses`),
  ]);

  for (const c of coursesRes.rows) {
    existingCourseIds.add(String(c.id));
  }

  const accessibleOptAssets = new Set<string>();
  for (const a of assetsRes.rows) {
    const qid = String(a.question_id);
    const list = assetsByQ.get(qid) || [];
    const accessible = Boolean(a.accessible);
    list.push({
      id: String(a.id),
      option_id: a.option_id ? String(a.option_id) : null,
      accessible,
    });
    assetsByQ.set(qid, list);
    if (a.option_id && accessible) {
      accessibleOptAssets.add(String(a.option_id));
    }
  }

  for (const o of optsRes.rows) {
    const qid = String(o.question_id);
    const list = optionsByQ.get(qid) || [];
    list.push({
      id: String(o.id),
      label: String(o.label ?? '').trim().toUpperCase(),
      text: String(o.text ?? '').trim(),
      hasAsset: accessibleOptAssets.has(String(o.id)),
    });
    optionsByQ.set(qid, list);
  }

  for (const k of keysRes.rows) {
    const qid = String(k.question_id);
    const list = answerKeyOptIdsByQ.get(qid) || [];
    list.push(String(k.option_id));
    answerKeyOptIdsByQ.set(qid, list);
  }

  return { rows, optionsByQ, answerKeyOptIdsByQ, assetsByQ, existingCourseIds };
}

function validateQuestionRow(
  q: LoadedQuestionRow,
  opts: OptionAgg[],
  answerKeyOptIds: string[],
  assets: AssetCheck[],
  existingCourseIds: Set<string>,
  optsConfig: {
    approvePending: boolean;
    targetCourseIds?: string[];
    seenFingerprints?: Map<string, string>;
    publishedFingerprints?: Map<string, string>;
  }
): ValidationOutcome {
  const reasons: string[] = [];
  let category: ValidationOutcome['category'] = 'valid';

  const setCat = (c: ValidationOutcome['category']) => {
    if (category === 'valid') category = c;
  };

  const stemRaw = String(q.stem || '').trim();
  const stemPreview = stemRaw.length > 140 ? `${stemRaw.slice(0, 140)}…` : stemRaw;
  const examName = String(q.exam_name || q.exam_category || '').trim();
  const subjectName = String(q.joined_subject_name || q.subject_name || '').trim();
  const chapterName = String(q.joined_chapter_name || q.chapter_name || '').trim();
  const effectiveType = norm(q.question_type || 'single_mcq') || 'single_mcq';

  // 1. Question text check
  if (!stemRaw) {
    reasons.push('Question text is empty.');
    setCat('classification');
  }

  // 2. Exam, Subject, Chapter classification check
  if (!examName || norm(examName) === 'unclassified') {
    reasons.push('Exam type is not assigned.');
    setCat('classification');
  }
  if (!subjectName || norm(subjectName) === 'unclassified') {
    reasons.push('Subject is not assigned.');
    setCat('classification');
  }
  if (!chapterName || norm(chapterName) === 'unclassified') {
    reasons.push('Chapter is not assigned.');
    setCat('classification');
  }

  // 3. Question type schema compatibility check
  if (!ALLOWED_PRACTICE_TYPES.has(effectiveType)) {
    reasons.push(`Question type "${q.question_type || 'unknown'}" is not supported for Chapterwise MCQ Practice.`);
    setCat('type');
  }

  // 4. Required options check
  if (OPTION_BASED_TYPES.has(effectiveType)) {
    if (opts.length < 2) {
      reasons.push(`At least 2 options are required (found ${opts.length}).`);
      setCat('answer_or_options');
    } else {
      const emptyOpts = opts.filter((o) => !o.text && !o.hasAsset);
      if (emptyOpts.length > 0) {
        reasons.push(`Option(s) ${emptyOpts.map((o) => o.label || '?').join(', ')} have empty text and no diagram.`);
        setCat('answer_or_options');
      }
      const labels = opts.map((o) => o.label).filter(Boolean);
      if (new Set(labels).size !== labels.length) {
        reasons.push('Duplicate option labels detected.');
        setCat('answer_or_options');
      }
    }

    // 5. Correct answer check (must match an available option ID in answer_keys)
    const validOptIds = new Set(opts.map((o) => o.id));
    const matchedKeys = answerKeyOptIds.filter((oid) => validOptIds.has(oid));
    if (matchedKeys.length === 0) {
      if (q.correct_option_label) {
        reasons.push(
          `Missing answer_keys link for option "${q.correct_option_label}" — open Question Bank edit and save the correct option.`
        );
      } else {
        reasons.push('Correct answer is missing or does not match any available option.');
      }
      setCat('answer_or_options');
    } else if (SINGLE_ANSWER_TYPES.has(effectiveType) && matchedKeys.length > 1) {
      reasons.push('Single-choice MCQ has multiple correct answer keys.');
      setCat('answer_or_options');
    }
  } else if (TEXT_ANSWER_TYPES.has(effectiveType)) {
    if (!String(q.correct_answer_text || '').trim()) {
      reasons.push('Correct numerical / fill-in-the-blank answer text is missing.');
      setCat('answer_or_options');
    }
  }

  // 6. Diagram / image accessibility check
  const brokenAssets = assets.filter((a) => !a.accessible);
  if (brokenAssets.length > 0) {
    reasons.push(`${brokenAssets.length} attached diagram asset(s) have missing or inaccessible image data.`);
    setCat('diagram');
  }
  if ((q.has_diagram || Number(q.diagram_count || 0) > 0) && assets.length === 0) {
    reasons.push('Question is marked as containing a diagram, but no diagram asset is attached.');
    setCat('diagram');
  }

  // 7. Course / exam consistency check
  const linkedCourseId = q.course_id || q.joined_subject_course_id || null;
  if (linkedCourseId && existingCourseIds.size > 0 && !existingCourseIds.has(String(linkedCourseId))) {
    reasons.push('Question references a course that no longer exists.');
    setCat('classification');
  }
  if (
    optsConfig.targetCourseIds &&
    optsConfig.targetCourseIds.length > 0 &&
    linkedCourseId &&
    !optsConfig.targetCourseIds.includes(String(linkedCourseId))
  ) {
    reasons.push('Question belongs to a different course than the selected publishing target.');
    setCat('classification');
  }

  // 8. Approval / flagged status check
  const status = norm(q.approval_status || 'pending_review');
  if (status === 'rejected') {
    reasons.push('Question status is Rejected.');
    setCat('approval');
  } else if (q.is_flagged) {
    reasons.push(q.flag_reason ? `Flagged for review: ${q.flag_reason}` : 'Question is flagged for review.');
    setCat('approval');
  } else if (status !== 'approved' && !optsConfig.approvePending) {
    reasons.push(`Question is "${status.replace('_', ' ')}" and auto-approve is disabled.`);
    setCat('approval');
  }

  // 9. Duplicate check within same exam + subject + chapter
  const dupKey = `${norm(examName)}||${norm(subjectName)}||${norm(chapterName)}||${normStem(stemRaw)}`;
  if (stemRaw && examName && subjectName && chapterName) {
    const pubOwner = optsConfig.publishedFingerprints?.get(dupKey);
    if (pubOwner && pubOwner !== String(q.id)) {
      reasons.push('Duplicate question with identical text is already published in this chapter.');
      setCat('duplicate');
    } else if (optsConfig.seenFingerprints) {
      const firstId = optsConfig.seenFingerprints.get(dupKey);
      if (firstId && firstId !== String(q.id)) {
        reasons.push('Duplicate question with identical text exists in this chapter.');
        setCat('duplicate');
      } else if (!firstId && reasons.length === 0) {
        optsConfig.seenFingerprints.set(dupKey, String(q.id));
      }
    }
  }

  return {
    valid: reasons.length === 0,
    reasons,
    category,
    examName: examName || 'Unclassified',
    subjectName: subjectName || 'Unclassified',
    chapterName: chapterName || 'Unclassified',
    effectiveType,
    stemPreview,
    duplicateFingerprint: dupKey,
  };
}

function serializeJob(row: Record<string, any>) {
  const total = Number(row.total_questions || 0);
  const processed = Number(row.processed_count || 0);
  return {
    id: String(row.id),
    mode: String(row.mode),
    status: String(row.status),
    scope: row.scope_json || {},
    total_questions: total,
    cursor_index: Number(row.cursor_index || 0),
    processed_count: processed,
    published_count: Number(row.published_count || 0),
    skipped_count: Number(row.skipped_count || 0),
    failed_count: Number(row.failed_count || 0),
    remaining_count: Math.max(0, total - processed),
    current_exam: row.current_exam || null,
    current_subject: row.current_subject || null,
    current_chapter: row.current_chapter || null,
    failed_items: Array.isArray(row.failed_items_json) ? row.failed_items_json : [],
    error_message: row.error_message || null,
    started_at: row.started_at,
    completed_at: row.completed_at,
    updated_at: row.updated_at,
    created_at: row.created_at,
  };
}

function arraysEqual(a: unknown, b: string[]): boolean {
  const arrA = Array.isArray(a) ? a.map(String).sort() : [];
  const arrB = [...b].map(String).sort();
  if (arrA.length !== arrB.length) return false;
  return arrA.every((v, idx) => v === arrB[idx]);
}

export function registerBulkPublishRoutes(apiApp: Express, deps: BulkPublishDeps): void {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler } = deps;

  const canManageJob = (user: AuthUser, job: Record<string, any>): boolean => {
    if (user.role === 'superadmin') return true;
    if (String(job.created_by_account_id) === String(user.id)) return true;
    if (user.role === 'owner') {
      return !job.institute_id || canAccessInstitute(user, String(job.institute_id));
    }
    return false;
  };

  // -------------------------------------------------------------------------
  // 1. CLASSIFICATION SUMMARY + FULL VALIDATION REPORT + LATEST JOB RESUME
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/practice/bulk-publish/classification',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const flags = await getQuestionSchemaFlags(pool);

      const approvePending = String(req.query.approvePending ?? 'true') !== 'false';
      const targetCourseIds =
        typeof req.query.courseId === 'string' && isValidUuid(req.query.courseId) ? [req.query.courseId] : undefined;

      const { rows, optionsByQ, answerKeyOptIdsByQ, assetsByQ, existingCourseIds } = await fetchHydratedQuestions(
        pool,
        qCols.textCol,
        qCols.orderCol,
        flags
      );

      // Build existing published fingerprints first so duplicates against live questions are flagged accurately
      const publishedFingerprints = new Map<string, string>();
      for (const r of rows) {
        if (!r.practice_published) continue;
        const eName = String(r.exam_name || r.exam_category || '').trim();
        const sName = String(r.joined_subject_name || r.subject_name || '').trim();
        const cName = String(r.joined_chapter_name || r.chapter_name || '').trim();
        const stemN = normStem(r.stem);
        if (eName && sName && cName && stemN) {
          const fp = `${norm(eName)}||${norm(sName)}||${norm(cName)}||${stemN}`;
          if (!publishedFingerprints.has(fp)) publishedFingerprints.set(fp, String(r.id));
        }
      }

      const seenFingerprints = new Map<string, string>();
      const subjectSet = new Set<string>();
      const chapterSet = new Set<string>();
      let alreadyPublished = 0;
      let unpublishedReady = 0;
      let requiringCorrection = 0;
      let missingAnswersOrInvalidOptions = 0;

      interface ChapterBucket {
        chapter_key: string;
        exam_name: string;
        subject_name: string;
        chapter_name: string;
        chapter_number: number | null;
        topics: string[];
        easy_count: number;
        medium_count: number;
        hard_count: number;
        total_questions: number;
        published_count: number;
        unpublished_ready_count: number;
        invalid_count: number;
      }

      interface SubjectBucket {
        subject_key: string;
        exam_name: string;
        subject_name: string;
        subject_id: string | null;
        total_questions: number;
        published_count: number;
        unpublished_ready_count: number;
        invalid_count: number;
        chapters: Map<string, ChapterBucket>;
      }

      interface ExamBucket {
        exam_name: string;
        total_questions: number;
        published_count: number;
        unpublished_ready_count: number;
        invalid_count: number;
        subjects: Map<string, SubjectBucket>;
      }

      const examMap = new Map<string, ExamBucket>();
      const validationIssues: Array<{
        question_id: string;
        question_code: string | null;
        exam_name: string;
        subject_name: string;
        chapter_name: string;
        stem_preview: string;
        reasons: string[];
        category: ValidationOutcome['category'];
      }> = [];

      for (const q of rows) {
        const qid = String(q.id);
        const outcome = validateQuestionRow(
          q,
          optionsByQ.get(qid) || [],
          answerKeyOptIdsByQ.get(qid) || [],
          assetsByQ.get(qid) || [],
          existingCourseIds,
          { approvePending, targetCourseIds, seenFingerprints, publishedFingerprints }
        );

        const isPub = Boolean(q.practice_published);
        if (isPub) alreadyPublished++;
        if (outcome.valid) {
          if (!isPub) unpublishedReady++;
        } else {
          requiringCorrection++;
          if (outcome.category === 'answer_or_options') {
            missingAnswersOrInvalidOptions++;
          }
          validationIssues.push({
            question_id: qid,
            question_code: q.question_code || null,
            exam_name: outcome.examName,
            subject_name: outcome.subjectName,
            chapter_name: outcome.chapterName,
            stem_preview: outcome.stemPreview || '(Empty question text)',
            reasons: outcome.reasons,
            category: outcome.category,
          });
        }

        const eKey = norm(outcome.examName);
        let eBucket = examMap.get(eKey);
        if (!eBucket) {
          eBucket = {
            exam_name: outcome.examName,
            total_questions: 0,
            published_count: 0,
            unpublished_ready_count: 0,
            invalid_count: 0,
            subjects: new Map(),
          };
          examMap.set(eKey, eBucket);
        }
        eBucket.total_questions++;
        if (isPub) eBucket.published_count++;
        else if (outcome.valid) eBucket.unpublished_ready_count++;
        if (!outcome.valid) eBucket.invalid_count++;

        const sKey = `${eKey}||${norm(outcome.subjectName)}`;
        subjectSet.add(sKey);
        let sBucket = eBucket.subjects.get(norm(outcome.subjectName));
        if (!sBucket) {
          sBucket = {
            subject_key: `${outcome.examName}||${outcome.subjectName}`,
            exam_name: outcome.examName,
            subject_name: outcome.subjectName,
            subject_id: q.subject_id ? String(q.subject_id) : null,
            total_questions: 0,
            published_count: 0,
            unpublished_ready_count: 0,
            invalid_count: 0,
            chapters: new Map(),
          };
          eBucket.subjects.set(norm(outcome.subjectName), sBucket);
        }
        sBucket.total_questions++;
        if (isPub) sBucket.published_count++;
        else if (outcome.valid) sBucket.unpublished_ready_count++;
        if (!outcome.valid) sBucket.invalid_count++;

        const cNorm = norm(outcome.chapterName);
        chapterSet.add(`${sKey}||${cNorm}`);
        let cBucket = sBucket.chapters.get(cNorm);
        if (!cBucket) {
          cBucket = {
            chapter_key: `${outcome.examName}||${outcome.subjectName}||${outcome.chapterName}`,
            exam_name: outcome.examName,
            subject_name: outcome.subjectName,
            chapter_name: outcome.chapterName,
            chapter_number: q.joined_chapter_number != null ? Number(q.joined_chapter_number) : null,
            topics: [],
            easy_count: 0,
            medium_count: 0,
            hard_count: 0,
            total_questions: 0,
            published_count: 0,
            unpublished_ready_count: 0,
            invalid_count: 0,
          };
          sBucket.chapters.set(cNorm, cBucket);
        }
        cBucket.total_questions++;
        if (isPub) cBucket.published_count++;
        else if (outcome.valid) cBucket.unpublished_ready_count++;
        if (!outcome.valid) cBucket.invalid_count++;

        const d = pickDiff(q as unknown as Record<string, unknown>);
        if (d === 'easy') cBucket.easy_count++;
        else if (d === 'hard') cBucket.hard_count++;
        else cBucket.medium_count++;

        const topic = String(q.topic || '').trim();
        if (topic && cBucket.topics.length < 12 && !cBucket.topics.includes(topic)) {
          cBucket.topics.push(topic);
        }
      }

      const exams = Array.from(examMap.values())
        .sort((a, b) => a.exam_name.localeCompare(b.exam_name))
        .map((e) => ({
          exam_name: e.exam_name,
          total_questions: e.total_questions,
          published_count: e.published_count,
          unpublished_ready_count: e.unpublished_ready_count,
          invalid_count: e.invalid_count,
          subjects: Array.from(e.subjects.values())
            .sort((a, b) => a.subject_name.localeCompare(b.subject_name))
            .map((s) => ({
              subject_key: s.subject_key,
              exam_name: s.exam_name,
              subject_name: s.subject_name,
              subject_id: s.subject_id,
              total_questions: s.total_questions,
              published_count: s.published_count,
              unpublished_ready_count: s.unpublished_ready_count,
              invalid_count: s.invalid_count,
              chapters: Array.from(s.chapters.values()).sort((a, b) => {
                if (a.chapter_number != null && b.chapter_number != null) {
                  return a.chapter_number - b.chapter_number;
                }
                return a.chapter_name.localeCompare(b.chapter_name);
              }),
            })),
        }));

      // Fetch latest resumable job for this user (or institute)
      const latestJobRes = await pool.query(
        `SELECT * FROM public.practice_publish_jobs
         WHERE created_by_account_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [req.user!.id]
      );

      res.json({
        summary: {
          total_mcqs: rows.length,
          total_exams: exams.length,
          total_subjects: subjectSet.size,
          total_chapters: chapterSet.size,
          already_published: alreadyPublished,
          unpublished_ready: unpublishedReady,
          requiring_correction: requiringCorrection,
          missing_answers_or_invalid_options: missingAnswersOrInvalidOptions,
        },
        exams,
        validation_issues: validationIssues.slice(0, 300),
        total_validation_issues: validationIssues.length,
        latest_job: latestJobRes.rows[0] ? serializeJob(latestJobRes.rows[0]) : null,
      });
    })
  );

  // -------------------------------------------------------------------------
  // 2. PREVIEW QUESTIONS BEFORE PUBLISHING
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/practice/bulk-publish/preview',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        mode: z.enum(['all_chapters', 'selected_chapters', 'selected_subjects', 'only_unpublished']).default('all_chapters'),
        selected_chapters: z
          .array(z.object({ exam_name: z.string(), subject_name: z.string(), chapter_name: z.string() }))
          .default([]),
        selected_subjects: z.array(z.object({ exam_name: z.string(), subject_name: z.string() })).default([]),
        approve_pending: z.boolean().default(true),
        course_ids: z.array(z.string().uuid()).default([]),
        limit: z.coerce.number().int().min(1).max(100).default(40),
        offset: z.coerce.number().int().min(0).default(0),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid preview filter parameters.' });
        return;
      }

      const d = parsed.data;
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const flags = await getQuestionSchemaFlags(pool);

      const { rows, optionsByQ, answerKeyOptIdsByQ, assetsByQ, existingCourseIds } = await fetchHydratedQuestions(
        pool,
        qCols.textCol,
        qCols.orderCol,
        flags
      );

      const publishedFingerprints = new Map<string, string>();
      for (const r of rows) {
        if (!r.practice_published) continue;
        const fp = `${norm(r.exam_name || r.exam_category)}||${norm(r.joined_subject_name || r.subject_name)}||${norm(
          r.joined_chapter_name || r.chapter_name
        )}||${normStem(r.stem)}`;
        if (!publishedFingerprints.has(fp)) publishedFingerprints.set(fp, String(r.id));
      }

      const chapterKeySet = new Set(
        d.selected_chapters.map((c) => `${norm(c.exam_name)}||${norm(c.subject_name)}||${norm(c.chapter_name)}`)
      );
      const subjectKeySet = new Set(d.selected_subjects.map((s) => `${norm(s.exam_name)}||${norm(s.subject_name)}`));
      const seenFingerprints = new Map<string, string>();

      const matched: Array<Record<string, unknown>> = [];
      for (const q of rows) {
        const qid = String(q.id);
        const outcome = validateQuestionRow(
          q,
          optionsByQ.get(qid) || [],
          answerKeyOptIdsByQ.get(qid) || [],
          assetsByQ.get(qid) || [],
          existingCourseIds,
          {
            approvePending: d.approve_pending,
            targetCourseIds: d.course_ids.length > 0 ? d.course_ids : undefined,
            seenFingerprints,
            publishedFingerprints,
          }
        );

        if (d.mode === 'only_unpublished' && q.practice_published) continue;
        if (d.mode === 'selected_chapters') {
          const ck = `${norm(outcome.examName)}||${norm(outcome.subjectName)}||${norm(outcome.chapterName)}`;
          if (!chapterKeySet.has(ck)) continue;
        }
        if (d.mode === 'selected_subjects') {
          const sk = `${norm(outcome.examName)}||${norm(outcome.subjectName)}`;
          if (!subjectKeySet.has(sk)) continue;
        }

        const answerSet = new Set(answerKeyOptIdsByQ.get(qid) || []);
        matched.push({
          id: qid,
          question_code: q.question_code,
          stem: q.stem || '',
          question_type: outcome.effectiveType,
          difficulty: pickDiff(q as unknown as Record<string, unknown>),
          exam_name: outcome.examName,
          subject_name: outcome.subjectName,
          chapter_name: outcome.chapterName,
          topic: q.topic,
          approval_status: q.approval_status,
          practice_published: Boolean(q.practice_published),
          valid: outcome.valid,
          validation_reasons: outcome.reasons,
          options: (optionsByQ.get(qid) || []).map((o) => ({
            id: o.id,
            label: o.label,
            text: o.text,
            is_correct: answerSet.has(o.id),
          })),
          correct_answer_text: q.correct_answer_text,
          assets: (assetsByQ.get(qid) || [])
            .filter((a) => !a.option_id)
            .map((a) => ({ id: a.id, url: `/api/question-bank/assets/${a.id}`, accessible: a.accessible })),
        });
      }

      const slice = matched.slice(d.offset, d.offset + d.limit);
      res.json({
        total: matched.length,
        valid_count: matched.filter((m) => m.valid).length,
        invalid_count: matched.filter((m) => !m.valid).length,
        items: slice,
      });
    })
  );

  // -------------------------------------------------------------------------
  // 3. CREATE DURABLE RESUMABLE BULK-PUBLISHING JOB
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/practice/bulk-publish/jobs',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        mode: z.enum(['all_chapters', 'selected_chapters', 'selected_subjects', 'only_unpublished']),
        selected_chapters: z
          .array(z.object({ exam_name: z.string().min(1), subject_name: z.string().min(1), chapter_name: z.string().min(1) }))
          .default([]),
        selected_subjects: z.array(z.object({ exam_name: z.string().min(1), subject_name: z.string().min(1) })).default([]),
        approve_pending: z.boolean().default(true),
        skip_already_published: z.boolean().default(true),
        institute_ids: z.array(z.string().uuid()).default([]),
        course_ids: z.array(z.string().uuid()).default([]),
        batch_ids: z.array(z.string().uuid()).default([]),
        class_standards: z.array(z.string().max(40)).default([]),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid bulk publishing job configuration.' });
        return;
      }

      const d = parsed.data;
      if (d.institute_ids.some((id) => !canAccessInstitute(req.user!, id))) {
        res.status(403).json({ error: 'Unauthorized institute visibility scope.' });
        return;
      }
      if (d.mode === 'selected_chapters' && d.selected_chapters.length === 0) {
        res.status(400).json({ error: 'Select at least one chapter to publish.' });
        return;
      }
      if (d.mode === 'selected_subjects' && d.selected_subjects.length === 0) {
        res.status(400).json({ error: 'Select at least one subject to publish.' });
        return;
      }

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const flags = await getQuestionSchemaFlags(pool);

      const { rows } = await fetchHydratedQuestions(pool, qCols.textCol, qCols.orderCol, flags);
      const chapterKeySet = new Set(
        d.selected_chapters.map((c) => `${norm(c.exam_name)}||${norm(c.subject_name)}||${norm(c.chapter_name)}`)
      );
      const subjectKeySet = new Set(d.selected_subjects.map((s) => `${norm(s.exam_name)}||${norm(s.subject_name)}`));

      const targetIds: string[] = [];
      for (const q of rows) {
        const examName = String(q.exam_name || q.exam_category || '').trim() || 'Unclassified';
        const subjectName = String(q.joined_subject_name || q.subject_name || '').trim() || 'Unclassified';
        const chapterName = String(q.joined_chapter_name || q.chapter_name || '').trim() || 'Unclassified';

        if (d.mode === 'only_unpublished' && q.practice_published) continue;
        if (d.mode === 'selected_chapters') {
          if (!chapterKeySet.has(`${norm(examName)}||${norm(subjectName)}||${norm(chapterName)}`)) continue;
        }
        if (d.mode === 'selected_subjects') {
          if (!subjectKeySet.has(`${norm(examName)}||${norm(subjectName)}`)) continue;
        }
        targetIds.push(String(q.id));
      }

      if (targetIds.length === 0) {
        res.status(409).json({
          error:
            d.mode === 'only_unpublished'
              ? 'All matching Question Bank questions are already published for Chapterwise Practice.'
              : 'No matching questions found for the selected chapters/subjects.',
        });
        return;
      }

      const ins = await pool.query(
        `INSERT INTO public.practice_publish_jobs (
           created_by_account_id, institute_id, mode, scope_json, status,
           total_questions, cursor_index, processed_count, published_count, skipped_count, failed_count,
           target_question_ids_json
         ) VALUES ($1,$2,$3,$4::jsonb,'pending',$5,0,0,0,0,0,$6::jsonb)
         RETURNING *`,
        [
          req.user!.id,
          req.user!.institute_ids[0] || null,
          d.mode,
          JSON.stringify({
            selected_chapters: d.selected_chapters,
            selected_subjects: d.selected_subjects,
            approve_pending: d.approve_pending,
            skip_already_published: d.mode === 'only_unpublished' ? true : d.skip_already_published,
            institute_ids: d.institute_ids,
            course_ids: d.course_ids,
            batch_ids: d.batch_ids,
            class_standards: d.class_standards,
          }),
          targetIds.length,
          JSON.stringify(targetIds),
        ]
      );

      res.status(201).json({ job: serializeJob(ins.rows[0]) });
    })
  );

  // -------------------------------------------------------------------------
  // 4. LIST / GET JOB STATUS (for browser refresh / reconnect resume)
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/practice/bulk-publish/jobs/:jobId',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.jobId)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const r = await pool.query(`SELECT * FROM public.practice_publish_jobs WHERE id = $1`, [req.params.jobId]);
      const job = r.rows[0];
      if (!job) {
        res.status(404).json({ error: 'Publishing job not found.' });
        return;
      }
      if (!canManageJob(req.user!, job)) {
        res.status(403).json({ error: 'Unauthorized job access.' });
        return;
      }
      res.json({ job: serializeJob(job) });
    })
  );

  // -------------------------------------------------------------------------
  // 5. PROCESS NEXT BATCH TRANSACTIONALLY & IDEMPOTENTLY (Safe under refresh / concurrency)
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/practice/bulk-publish/jobs/:jobId/step',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.jobId)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const batchSize = Math.min(100, Math.max(10, Number(req.body?.batch_size || 50)));
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const flags = await getQuestionSchemaFlags(pool);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const jobRes = await client.query(
          `SELECT * FROM public.practice_publish_jobs WHERE id = $1 FOR UPDATE`,
          [req.params.jobId]
        );
        const job = jobRes.rows[0];
        if (!job) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Publishing job not found.' });
          return;
        }
        if (!canManageJob(req.user!, job)) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'Unauthorized job access.' });
          return;
        }

        if (job.status === 'completed' || job.status === 'completed_with_errors') {
          await client.query('COMMIT');
          res.json({ job: serializeJob(job), done: true });
          return;
        }

        if (job.status === 'paused' && req.body?.resume !== true) {
          await client.query('COMMIT');
          res.json({ job: serializeJob(job), done: false });
          return;
        }

        const targetIds: string[] = Array.isArray(job.target_question_ids_json)
          ? job.target_question_ids_json.map(String)
          : [];
        const cursor = Number(job.cursor_index || 0);
        const sliceIds = targetIds.slice(cursor, cursor + batchSize);

        const publishedSet = new Set<string>(
          Array.isArray(job.published_ids_json) ? job.published_ids_json.map(String) : []
        );
        const skippedSet = new Set<string>(
          Array.isArray(job.skipped_ids_json) ? job.skipped_ids_json.map(String) : []
        );
        const failedItems: Array<Record<string, unknown>> = Array.isArray(job.failed_items_json)
          ? [...job.failed_items_json]
          : [];
        const failedIdSet = new Set<string>(failedItems.map((f) => String(f.question_id)));

        if (sliceIds.length === 0) {
          const finalStatus = failedItems.length > 0 ? 'completed_with_errors' : 'completed';
          const finRes = await client.query(
            `UPDATE public.practice_publish_jobs
             SET status = $1, completed_at = COALESCE(completed_at, now()), updated_at = now()
             WHERE id = $2
             RETURNING *`,
            [finalStatus, job.id]
          );
          await client.query('COMMIT');
          res.json({ job: serializeJob(finRes.rows[0]), done: true });
          return;
        }

        const scope = (job.scope_json || {}) as {
          approve_pending?: boolean;
          skip_already_published?: boolean;
          institute_ids?: string[];
          course_ids?: string[];
          batch_ids?: string[];
          class_standards?: string[];
        };
        const approvePending = scope.approve_pending !== false;
        const skipAlreadyPublished = scope.skip_already_published !== false;
        const targetInsts = Array.isArray(scope.institute_ids) ? scope.institute_ids : [];
        const targetCourses = Array.isArray(scope.course_ids) ? scope.course_ids : [];
        const targetBatches = Array.isArray(scope.batch_ids) ? scope.batch_ids : [];
        const targetClasses = Array.isArray(scope.class_standards) ? scope.class_standards : [];

        // Lock target rows in sorted UUID order to stay completely deadlock-free under concurrent publishers
        const sortedSlice = [...sliceIds].sort();
        await client.query(`SELECT id FROM public.questions WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`, [
          sortedSlice,
        ]);

        const { rows, optionsByQ, answerKeyOptIdsByQ, assetsByQ, existingCourseIds } = await fetchHydratedQuestions(
          client,
          qCols.textCol,
          qCols.orderCol,
          flags,
          sliceIds
        );
        const rowMap = new Map(rows.map((r) => [String(r.id), r]));

        // Fetch existing published fingerprints in the same exam/subjects to block duplicates
        const pubFpRes = await client.query(
          `SELECT q.id, q.${qCols.textCol} AS stem, q.exam_name, q.exam_category,
                  ${flags.hasSubjectId ? 's.name AS joined_subject_name' : 'NULL::text AS joined_subject_name'},
                  q.subject_name,
                  ${flags.hasChapterId ? 'c.name AS joined_chapter_name' : 'NULL::text AS joined_chapter_name'},
                  q.chapter_name
           FROM public.questions q
           ${flags.hasSubjectId ? 'LEFT JOIN public.subjects s ON s.id = q.subject_id' : ''}
           ${flags.hasChapterId ? 'LEFT JOIN public.chapters c ON c.id = q.chapter_id' : ''}
           WHERE q.source_bank_question_id IS NULL
             AND COALESCE(q.is_archived, false) = false
             AND COALESCE(q.practice_published, false) = true`
        );
        const publishedFingerprints = new Map<string, string>();
        for (const r of pubFpRes.rows) {
          const fp = `${norm(r.exam_name || r.exam_category)}||${norm(r.joined_subject_name || r.subject_name)}||${norm(
            r.joined_chapter_name || r.chapter_name
          )}||${normStem(r.stem)}`;
          if (!publishedFingerprints.has(fp)) publishedFingerprints.set(fp, String(r.id));
        }

        const seenInBatch = new Map<string, string>();
        const idsToPublish: string[] = [];
        let lastExam: string | null = job.current_exam || null;
        let lastSubject: string | null = job.current_subject || null;
        let lastChapter: string | null = job.current_chapter || null;

        for (const qid of sliceIds) {
          if (publishedSet.has(qid) || skippedSet.has(qid)) continue;

          const q = rowMap.get(qid);
          if (!q) {
            if (!failedIdSet.has(qid)) {
              failedIdSet.add(qid);
              failedItems.push({
                question_id: qid,
                question_code: null,
                exam_name: 'Unknown',
                subject_name: 'Unknown',
                chapter_name: 'Unknown',
                stem_preview: '(Question archived or deleted)',
                reasons: ['Question was archived or deleted before publishing completed.'],
              });
            }
            continue;
          }

          const outcome = validateQuestionRow(
            q,
            optionsByQ.get(qid) || [],
            answerKeyOptIdsByQ.get(qid) || [],
            assetsByQ.get(qid) || [],
            existingCourseIds,
            {
              approvePending,
              targetCourseIds: targetCourses.length > 0 ? targetCourses : undefined,
              seenFingerprints: seenInBatch,
              publishedFingerprints,
            }
          );
          lastExam = outcome.examName;
          lastSubject = outcome.subjectName;
          lastChapter = outcome.chapterName;

          if (!outcome.valid) {
            if (!failedIdSet.has(qid)) {
              failedIdSet.add(qid);
              failedItems.push({
                question_id: qid,
                question_code: q.question_code || null,
                exam_name: outcome.examName,
                subject_name: outcome.subjectName,
                chapter_name: outcome.chapterName,
                stem_preview: outcome.stemPreview || '(Empty question text)',
                reasons: outcome.reasons,
              });
            }
            continue;
          }

          const sameScope =
            arraysEqual(q.practice_institute_ids, targetInsts) &&
            arraysEqual(q.practice_course_ids, targetCourses) &&
            arraysEqual(q.practice_batch_ids, targetBatches) &&
            arraysEqual(q.practice_class_standards, targetClasses);

          if (q.practice_published && (skipAlreadyPublished || sameScope)) {
            skippedSet.add(qid);
            continue;
          }

          idsToPublish.push(qid);
          publishedFingerprints.set(outcome.duplicateFingerprint, qid);
        }

        if (idsToPublish.length > 0) {
          await client.query(
            `UPDATE public.questions
             SET practice_published = true,
                 practice_published_at = COALESCE(practice_published_at, now()),
                 approval_status = CASE WHEN $2::boolean AND approval_status IN ('draft','pending_review') THEN 'approved' ELSE approval_status END,
                 verification_status = CASE WHEN $2::boolean AND verification_status IN ('draft','pending_review') THEN 'verified' ELSE verification_status END,
                 reviewed_by_account_id = CASE WHEN $2::boolean AND reviewed_by_account_id IS NULL THEN $3::uuid ELSE reviewed_by_account_id END,
                 reviewed_at = CASE WHEN $2::boolean AND reviewed_at IS NULL THEN now() ELSE reviewed_at END,
                 practice_institute_ids = $4::uuid[],
                 practice_course_ids = $5::uuid[],
                 practice_batch_ids = $6::uuid[],
                 practice_class_standards = $7::text[],
                 updated_at = now()
             WHERE id = ANY($1::uuid[])`,
            [
              idsToPublish,
              approvePending,
              req.user!.id,
              targetInsts,
              targetCourses,
              targetBatches,
              targetClasses,
            ]
          );
          for (const pid of idsToPublish) {
            publishedSet.add(pid);
          }
        }

        const nextCursor = Math.min(targetIds.length, cursor + sliceIds.length);
        const processedCount = Math.min(targetIds.length, publishedSet.size + skippedSet.size + failedItems.length);
        const isDone = nextCursor >= targetIds.length;
        const nextStatus = isDone
          ? failedItems.length > 0
            ? 'completed_with_errors'
            : 'completed'
          : 'running';

        const updRes = await client.query(
          `UPDATE public.practice_publish_jobs
           SET status = $1,
               cursor_index = $2,
               processed_count = $3,
               published_count = $4,
               skipped_count = $5,
               failed_count = $6,
               current_exam = $7,
               current_subject = $8,
               current_chapter = $9,
               published_ids_json = $10::jsonb,
               skipped_ids_json = $11::jsonb,
               failed_items_json = $12::jsonb,
               started_at = COALESCE(started_at, now()),
               completed_at = CASE WHEN $13::boolean THEN now() ELSE completed_at END,
               updated_at = now()
           WHERE id = $14
           RETURNING *`,
          [
            nextStatus,
            nextCursor,
            processedCount,
            publishedSet.size,
            skippedSet.size,
            failedItems.length,
            lastExam,
            lastSubject,
            lastChapter,
            JSON.stringify(Array.from(publishedSet)),
            JSON.stringify(Array.from(skippedSet)),
            JSON.stringify(failedItems),
            isDone,
            job.id,
          ]
        );

        await client.query('COMMIT');

        if (idsToPublish.length > 0 || isDone) {
          await syncQuestionBankChapterLinks(pool).catch(() => {});
        }

        if (isDone && deps.writeAudit) {
          await deps.writeAudit(pool, req, 'practice_bulk_publish_job_finished', 'practice_publish_jobs', String(job.id), {
            mode: job.mode,
            total: targetIds.length,
            published: publishedSet.size,
            skipped: skippedSet.size,
            failed: failedItems.length,
          });
        }

        res.json({ job: serializeJob(updRes.rows[0]), done: isDone });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // -------------------------------------------------------------------------
  // 6. PAUSE JOB SAFELY
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/practice/bulk-publish/jobs/:jobId/pause',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.jobId)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const existing = await pool.query(`SELECT * FROM public.practice_publish_jobs WHERE id = $1`, [req.params.jobId]);
      const jobRow = existing.rows[0];
      if (!jobRow) {
        res.status(404).json({ error: 'Publishing job not found.' });
        return;
      }
      if (!canManageJob(req.user!, jobRow)) {
        res.status(403).json({ error: 'Unauthorized job access.' });
        return;
      }
      const upd = await pool.query(
        `UPDATE public.practice_publish_jobs
         SET status = CASE WHEN status IN ('pending','running') THEN 'paused' ELSE status END,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [req.params.jobId]
      );
      res.json({ job: serializeJob(upd.rows[0]) });
    })
  );

  // -------------------------------------------------------------------------
  // 7. RETRY ONLY FAILED RECORDS (never republishes already-published records)
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/practice/bulk-publish/jobs/:jobId/retry-failed',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.jobId)) {
        res.status(400).json({ error: 'Invalid job ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const prevRes = await pool.query(`SELECT * FROM public.practice_publish_jobs WHERE id = $1`, [req.params.jobId]);
      const prev = prevRes.rows[0];
      if (!prev) {
        res.status(404).json({ error: 'Original publishing job not found.' });
        return;
      }
      if (!canManageJob(req.user!, prev)) {
        res.status(403).json({ error: 'Unauthorized job access.' });
        return;
      }

      const failedItems: Array<{ question_id?: string }> = Array.isArray(prev.failed_items_json)
        ? prev.failed_items_json
        : [];
      const failedIds = Array.from(
        new Set(failedItems.map((f) => String(f.question_id || '')).filter((id) => isValidUuid(id)))
      );
      if (failedIds.length === 0) {
        res.status(409).json({ error: 'There are no failed questions to retry on this job.' });
        return;
      }

      const ins = await pool.query(
        `INSERT INTO public.practice_publish_jobs (
           created_by_account_id, institute_id, mode, scope_json, status,
           total_questions, cursor_index, processed_count, published_count, skipped_count, failed_count,
           target_question_ids_json
         ) VALUES ($1,$2,'retry_failed',$3::jsonb,'pending',$4,0,0,0,0,0,$5::jsonb)
         RETURNING *`,
        [
          req.user!.id,
          prev.institute_id || req.user!.institute_ids[0] || null,
          JSON.stringify({ ...(prev.scope_json || {}), retried_from_job_id: prev.id }),
          failedIds.length,
          JSON.stringify(failedIds),
        ]
      );

      res.status(201).json({ job: serializeJob(ins.rows[0]) });
    })
  );
}
