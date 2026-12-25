import crypto from 'crypto';
import type { Express, RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AppRole, AuthUser } from '../src/types/erp.js';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { syncQuestionBankChapterLinks } from './chapter-link.js';
import { getQuizSchemaInfo } from './quiz-schema.js';
import { ensureMhtCet2026PcmBankImported } from './mhtcet-pcm-2026-importer.js';
import { ensureMhtCet2026PcbBankImported } from './mhtcet-pcb-2026-importer.js';

export interface ChapterwisePracticeDeps {
  requirePool: () => Pool;
  requireAuth: RequestHandler;
  requireRole: (...roles: AppRole[]) => RequestHandler;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (value: string) => boolean;
  asyncHandler: (fn: (req: any, res: any) => Promise<void>) => RequestHandler;
  writeAudit?: (pool: Pool, req: any, action: string, entity: string, entityId: string | null, details?: Record<string, unknown>) => Promise<void>;
}

interface StudentScope {
  studentId: string;
  instituteId: string | null;
  courseId: string | null;
  batchId: string | null;
  classStandard: string | null;
  examPreferences: string[];
}

interface VisibilityRuleRow {
  id: string;
  institute_id: string | null;
  exam_name: string;
  subject_name: string | null;
  course_id: string | null;
  class_standard: string | null;
  batch_id: string | null;
  is_enabled: boolean;
  default_duration_minutes: number | null;
  negative_marking_enabled: boolean;
  negative_marks_per_wrong: string | number | null;
  show_pass_fail: boolean;
  passing_percentage: string | number | null;
}

const PRACTICE_ALLOWED_TYPES = [
  'single_mcq',
  'multi_mcq',
  'true_false',
  'assertion_reason',
  'numerical',
  'fill_blank',
  'mcq',
];

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function norm(val: unknown): string {
  return String(val ?? '').trim().toLowerCase();
}

function pickDifficulty(row: Record<string, unknown>): 'easy' | 'medium' | 'hard' {
  const d = norm(row.difficulty || row.difficulty_label || 'medium');
  if (d === 'easy' || d === 'hard') return d;
  return 'medium';
}

interface QuestionRelCols {
  hasSubjectId: boolean;
  hasChapterId: boolean;
}

let cachedRelCols: QuestionRelCols | null = null;

async function getQuestionRelationCols(pool: Pool): Promise<QuestionRelCols> {
  if (cachedRelCols) return cachedRelCols;
  const res = await pool.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'questions'
       AND column_name IN ('subject_id', 'chapter_id')`
  );
  const cols = new Set(res.rows.map((r) => String(r.column_name)));
  cachedRelCols = {
    hasSubjectId: cols.has('subject_id'),
    hasChapterId: cols.has('chapter_id'),
  };
  return cachedRelCols;
}

async function resolveStudentScope(pool: Pool, user: AuthUser): Promise<StudentScope | null> {
  if (user.role === 'teacher') {
    const instId = user.institute_ids?.[0] || null;
    if (!instId) return null;
    return {
      studentId: String(user.id),
      instituteId: String(instId),
      courseId: null,
      batchId: null,
      classStandard: null,
      examPreferences: [],
    };
  }
  const studentId = user.student_id;
  if (!studentId) return null;
  const r = await pool.query(
    `SELECT s.id, s.institute_id, e.course_id, e.batch_id, s.class_standard, s.exam_preferences, s.custom_exam_preferences
     FROM public.students s
     LEFT JOIN LATERAL (
       SELECT course_id, batch_id
       FROM public.enrollments
       WHERE student_id = s.id
       ORDER BY (status = 'active') DESC, enrolled_at DESC
       LIMIT 1
     ) e ON true
     WHERE s.id = $1 LIMIT 1`,
    [studentId]
  );
  const s = r.rows[0];
  if (!s) return null;
  const prefs = [
    ...(Array.isArray(s.exam_preferences) ? s.exam_preferences : []),
    ...(Array.isArray(s.custom_exam_preferences) ? s.custom_exam_preferences : []),
  ]
    .map((x) => String(x || '').trim())
    .filter(Boolean);
  return {
    studentId: String(s.id),
    instituteId: s.institute_id ? String(s.institute_id) : user.institute_ids[0] || null,
    courseId: s.course_id ? String(s.course_id) : null,
    batchId: s.batch_id ? String(s.batch_id) : null,
    classStandard: s.class_standard ? String(s.class_standard).trim() : null,
    examPreferences: prefs,
  };
}

function getPracticeParticipantId(user: AuthUser): string | null {
  if (user.role === 'teacher') return user.id || null;
  return user.student_id || null;
}

function isQuestionVisibleToStudent(q: Record<string, any>, scope: StudentScope): boolean {
  const instIds: string[] = Array.isArray(q.practice_institute_ids) ? q.practice_institute_ids.map(String) : [];
  if (instIds.length > 0 && (!scope.instituteId || !instIds.includes(scope.instituteId))) return false;

  const courseIds: string[] = Array.isArray(q.practice_course_ids) ? q.practice_course_ids.map(String) : [];
  if (courseIds.length > 0 && (!scope.courseId || !courseIds.includes(scope.courseId))) return false;

  const batchIds: string[] = Array.isArray(q.practice_batch_ids) ? q.practice_batch_ids.map(String) : [];
  if (batchIds.length > 0 && (!scope.batchId || !batchIds.includes(scope.batchId))) return false;

  const classes: string[] = Array.isArray(q.practice_class_standards)
    ? q.practice_class_standards.map((c: unknown) => norm(c)).filter(Boolean)
    : [];
  if (classes.length > 0 && (!scope.classStandard || !classes.includes(norm(scope.classStandard)))) return false;

  return true;
}

function findBestMatchingRule(
  rules: VisibilityRuleRow[],
  examName: string,
  subjectName: string,
  scope: StudentScope
): VisibilityRuleRow | null {
  const eNorm = norm(examName);
  const sNorm = norm(subjectName);
  let best: VisibilityRuleRow | null = null;
  let bestScore = -1;

  for (const r of rules) {
    if (norm(r.exam_name) !== eNorm) continue;
    if (r.subject_name && norm(r.subject_name) !== sNorm) continue;
    if (r.institute_id && (!scope.instituteId || String(r.institute_id) !== scope.instituteId)) continue;
    if (r.course_id && (!scope.courseId || String(r.course_id) !== scope.courseId)) continue;
    if (r.batch_id && (!scope.batchId || String(r.batch_id) !== scope.batchId)) continue;
    if (r.class_standard && (!scope.classStandard || norm(r.class_standard) !== norm(scope.classStandard))) continue;

    let specificity = 1;
    if (r.subject_name) specificity += 2;
    if (r.institute_id) specificity += 4;
    if (r.course_id) specificity += 8;
    if (r.class_standard) specificity += 16;
    if (r.batch_id) specificity += 32;
    if (specificity > bestScore) {
      bestScore = specificity;
      best = r;
    }
  }
  return best;
}

function derivePolicy(rule: VisibilityRuleRow | null) {
  const duration = rule?.default_duration_minutes && Number(rule.default_duration_minutes) > 0
    ? Number(rule.default_duration_minutes)
    : null;
  const negEnabled = Boolean(rule?.negative_marking_enabled);
  const negMarks = negEnabled ? Math.max(0, Number(rule?.negative_marks_per_wrong || 0)) : 0;
  const showPassFail = Boolean(rule?.show_pass_fail);
  const passingPct = showPassFail && rule?.passing_percentage != null ? Number(rule.passing_percentage) : null;
  return {
    is_enabled: rule ? Boolean(rule.is_enabled) : true,
    duration_minutes: duration,
    is_timed: duration !== null,
    negative_marking_enabled: negEnabled,
    negative_marks_per_wrong: negMarks,
    show_pass_fail: showPassFail,
    passing_percentage: passingPct,
  };
}

function effectiveExamName(row: Record<string, unknown>): string {
  const raw = String(row.exam_name || row.exam_category || '').trim();
  return raw || 'General';
}

function effectiveSubjectName(row: Record<string, unknown>): string {
  const raw = String(row.joined_subject_name || row.subject_name || '').trim();
  return raw || 'General';
}

function effectiveChapterName(row: Record<string, unknown>): string {
  const raw = String(row.joined_chapter_name || row.chapter_name || '').trim();
  return raw || 'General';
}

function opaqueKey(prefix: 'exam' | 'subj' | 'chap', seed: string): string {
  const digest = crypto.createHash('sha256').update(`${prefix}:${seed}`).digest('hex').slice(0, 16);
  return `qb_${prefix}_${digest}`;
}

interface FilterDifficultyCounts {
  mixed: number;
  easy: number;
  medium: number;
  hard: number;
}

interface CatalogChapterBucket {
  exam_id: string;
  exam_uuid: string | null;
  exam_name: string;
  subject_id: string;
  subject_uuid: string | null;
  subject_name: string;
  chapter_id: string;
  chapter_uuid: string | null;
  chapter_name: string;
  chapter_number: number | null;
  available_count: number;
  easy_count: number;
  medium_count: number;
  hard_count: number;
  attempted_count: number;
  unanswered_count: number;
  filter_counts: {
    all: FilterDifficultyCounts;
    unanswered: FilterDifficultyCounts;
  };
  attempts_count: number;
  best_score_pct: number | null;
  policy: ReturnType<typeof derivePolicy>;
  questionRows: Array<Record<string, any>>;
}

interface CatalogSubjectBucket {
  exam_id: string;
  exam_name: string;
  subject_id: string;
  subject_uuid: string | null;
  subject_name: string;
  total_questions: number;
  chapters: Map<string, CatalogChapterBucket>;
}

interface CatalogExamBucket {
  exam_id: string;
  exam_uuid: string | null;
  exam_name: string;
  total_questions: number;
  subjects: Map<string, CatalogSubjectBucket>;
}

async function loadStudentPracticeCatalogData(
  pool: Pool,
  scope: StudentScope,
  textCol: 'question_text' | 'stem' = 'stem'
) {
  const rel = await getQuestionRelationCols(pool);
  const subjSelect = rel.hasSubjectId ? 'q.subject_id' : 'NULL::uuid AS subject_id';
  const chapSelect = rel.hasChapterId ? 'q.chapter_id' : 'NULL::uuid AS chapter_id';
  const joinedSubjSelect = rel.hasSubjectId ? 's.name AS joined_subject_name, s.course_id AS joined_course_id' : 'NULL::text AS joined_subject_name, NULL::uuid AS joined_course_id';
  const joinedChapSelect = rel.hasChapterId ? 'c.name AS joined_chapter_name, c.subject_id AS joined_chapter_subject_id' : 'NULL::text AS joined_chapter_name, NULL::uuid AS joined_chapter_subject_id';
  const joinedChapNumSelect = rel.hasChapterId ? 'c.chapter_number AS joined_chapter_number' : 'NULL::int AS joined_chapter_number';
  const subjJoin = rel.hasSubjectId ? 'LEFT JOIN public.subjects s ON s.id = q.subject_id' : '';
  const chapJoin = rel.hasChapterId ? 'LEFT JOIN public.chapters c ON c.id = q.chapter_id' : '';

  const [questionsRes, rulesRes, histRes, bestRes, coursesRes, subjectsRes, chaptersRes] = await Promise.all([
    pool.query(
      `SELECT q.id, q.${textCol} AS stem, q.exam_name, q.exam_category, ${subjSelect}, q.subject_name,
              ${chapSelect}, q.chapter_name, q.chapter_number, q.difficulty, q.difficulty_label,
              q.marks, q.negative_marks, q.has_diagram, q.question_type, q.institute_id,
              q.practice_institute_ids, q.practice_course_ids,
              q.practice_batch_ids, q.practice_class_standards,
              ${joinedSubjSelect},
              ${joinedChapSelect},
              ${joinedChapNumSelect}
       FROM public.questions q
       ${subjJoin}
       ${chapJoin}
       WHERE q.source_bank_question_id IS NULL
         AND COALESCE(q.is_archived, false) = false
         AND q.approval_status = 'approved'
         AND COALESCE(q.practice_published, false) = true
         AND COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($1::text[])`,
      [PRACTICE_ALLOWED_TYPES]
    ),
    pool.query(`SELECT * FROM public.practice_visibility_rules`),
    pool.query(
      `SELECT question_id, attempt_count, correct_count, last_is_correct
       FROM public.student_practice_question_history
       WHERE student_id = $1`,
      [scope.studentId]
    ),
    pool.query(
      `SELECT exam_name, subject_name, chapter_name,
              count(*)::int AS attempts_count,
              max(percentage)::numeric AS best_score_pct,
              max(accuracy)::numeric AS best_accuracy_pct
       FROM public.student_practice_attempts
       WHERE student_id = $1 AND status = 'submitted'
       GROUP BY exam_name, subject_name, chapter_name`,
      [scope.studentId]
    ),
    pool.query(`SELECT id, code, name, exam_target FROM public.courses WHERE COALESCE(is_active, true) = true`).catch(() => ({ rows: [] })),
    pool.query(`SELECT id, course_id, name FROM public.subjects WHERE COALESCE(is_active, true) = true`).catch(() => ({ rows: [] })),
    pool.query(`SELECT id, subject_id, name, chapter_number FROM public.chapters`).catch(() => ({ rows: [] })),
  ]);

  const rules = rulesRes.rows as VisibilityRuleRow[];
  const attemptedSet = new Set(histRes.rows.map((r) => String(r.question_id)));
  const bestMap = new Map<string, { attempts_count: number; best_score_pct: number; best_accuracy_pct: number }>();
  for (const b of bestRes.rows) {
    const key = `${norm(b.exam_name)}||${norm(b.subject_name)}||${norm(b.chapter_name)}`;
    bestMap.set(key, {
      attempts_count: Number(b.attempts_count || 0),
      best_score_pct: Number(b.best_score_pct || 0),
      best_accuracy_pct: Number(b.best_accuracy_pct || 0),
    });
  }

  // Index courses, subjects, and chapters for authoritative UUID resolution when available
  const coursesList = coursesRes.rows as Array<Record<string, any>>;

  const resolveCourseUuids = (examName: string): string[] => {
    const eNorm = norm(examName);
    if (!eNorm) return [];
    const exact = coursesList
      .filter((c) => norm(c.code) === eNorm || norm(c.name) === eNorm || norm(c.exam_target) === eNorm)
      .map((c) => String(c.id));
    if (exact.length > 0) return exact;
    return coursesList
      .filter((c) => norm(c.exam_target).includes(eNorm) || norm(c.name).includes(eNorm))
      .map((c) => String(c.id));
  };

  const subjectById = new Map<string, Record<string, any>>();
  const subjectsByName = new Map<string, Array<Record<string, any>>>();
  for (const s of subjectsRes.rows as Array<Record<string, any>>) {
    subjectById.set(String(s.id), s);
    const list = subjectsByName.get(norm(s.name)) || [];
    list.push(s);
    subjectsByName.set(norm(s.name), list);
  }

  const chapterById = new Map<string, Record<string, any>>();
  const chaptersByName = new Map<string, Array<Record<string, any>>>();
  for (const ch of chaptersRes.rows as Array<Record<string, any>>) {
    chapterById.set(String(ch.id), ch);
    const list = chaptersByName.get(norm(ch.name)) || [];
    list.push(ch);
    chaptersByName.set(norm(ch.name), list);
  }

  const resolveSubjectUuid = (
    q: Record<string, any>,
    subjectName: string,
    matchingCourseIds: string[]
  ): string | null => {
    if (q.subject_id && subjectById.has(String(q.subject_id))) return String(q.subject_id);
    if (q.joined_chapter_subject_id && subjectById.has(String(q.joined_chapter_subject_id))) {
      return String(q.joined_chapter_subject_id);
    }
    const candidates = subjectsByName.get(norm(subjectName)) || [];
    if (candidates.length === 0) return null;
    if (matchingCourseIds.length > 0) {
      const courseMatch = candidates.find((c) => c.course_id && matchingCourseIds.includes(String(c.course_id)));
      return courseMatch ? String(courseMatch.id) : null;
    }
    return candidates.length === 1 ? String(candidates[0].id) : null;
  };

  const resolveChapterRow = (
    q: Record<string, any>,
    chapterName: string,
    subjectUuid: string | null,
    subjectName: string,
    matchingCourseIds: string[]
  ): Record<string, any> | null => {
    if (q.chapter_id && chapterById.has(String(q.chapter_id))) return chapterById.get(String(q.chapter_id))!;
    const candidates = chaptersByName.get(norm(chapterName)) || [];
    if (candidates.length === 0) return null;
    if (subjectUuid) {
      const exactSubj = candidates.find((c) => c.subject_id && String(c.subject_id) === subjectUuid);
      return exactSubj || null;
    }
    if (matchingCourseIds.length === 0) {
      const subjNameNorm = norm(subjectName);
      const bySubjName = candidates.filter((c) => {
        const sub = c.subject_id ? subjectById.get(String(c.subject_id)) : null;
        return sub && norm(sub.name) === subjNameNorm;
      });
      return bySubjName.length === 1 ? bySubjName[0] : null;
    }
    return null;
  };

  const examMap = new Map<string, CatalogExamBucket>();
  const seenQuestionIds = new Set<string>();
  const claimedChapterIds = new Map<string, string>();

  for (const q of questionsRes.rows) {
    const qid = String(q.id);
    if (seenQuestionIds.has(qid)) continue;
    seenQuestionIds.add(qid);

    if (!isQuestionVisibleToStudent(q, scope)) continue;
    const examName = effectiveExamName(q);
    const subjectName = effectiveSubjectName(q);
    const chapterName = effectiveChapterName(q);

    const matchedRule = findBestMatchingRule(rules, examName, subjectName, scope);
    const policy = derivePolicy(matchedRule);
    if (!policy.is_enabled) continue;

    const matchingCourseIds = resolveCourseUuids(examName);
    const subjectUuid = resolveSubjectUuid(q, subjectName, matchingCourseIds);
    const chapterRow = resolveChapterRow(q, chapterName, subjectUuid, subjectName, matchingCourseIds);
    const chapterUuid = chapterRow ? String(chapterRow.id) : q.chapter_id ? String(q.chapter_id) : null;
    const resolvedSubjUuid =
      subjectUuid || (chapterRow?.subject_id ? String(chapterRow.subject_id) : null);
    const resolvedExamUuid =
      (q.joined_course_id ? String(q.joined_course_id) : null) ||
      (resolvedSubjUuid && subjectById.get(resolvedSubjUuid)?.course_id
        ? String(subjectById.get(resolvedSubjUuid)!.course_id)
        : null) ||
      matchingCourseIds[0] ||
      null;

    const bucketSignature = `${norm(examName)}||${norm(subjectName)}||${norm(chapterName)}`;
    let chapterId = chapterUuid || opaqueKey('chap', bucketSignature);
    const existingSig = claimedChapterIds.get(chapterId);
    if (existingSig && existingSig !== bucketSignature) {
      chapterId = opaqueKey('chap', bucketSignature);
    } else {
      claimedChapterIds.set(chapterId, bucketSignature);
    }

    const examId = opaqueKey('exam', norm(examName));
    const subjectId = resolvedSubjUuid || opaqueKey('subj', `${norm(examName)}||${norm(subjectName)}`);

    let examBucket = examMap.get(norm(examName));
    if (!examBucket) {
      examBucket = {
        exam_id: examId,
        exam_uuid: resolvedExamUuid,
        exam_name: examName,
        total_questions: 0,
        subjects: new Map(),
      };
      examMap.set(norm(examName), examBucket);
    }
    examBucket.total_questions++;

    let subjBucket = examBucket.subjects.get(norm(subjectName));
    if (!subjBucket) {
      subjBucket = {
        exam_id: examBucket.exam_id,
        exam_name: examBucket.exam_name,
        subject_id: subjectId,
        subject_uuid: resolvedSubjUuid,
        subject_name: subjectName,
        total_questions: 0,
        chapters: new Map(),
      };
      examBucket.subjects.set(norm(subjectName), subjBucket);
    }
    subjBucket.total_questions++;

    const chKey = norm(chapterName);
    let chBucket = subjBucket.chapters.get(chKey);
    if (!chBucket) {
      const histStats = bestMap.get(`${norm(examName)}||${norm(subjectName)}||${chKey}`);
      chBucket = {
        exam_id: examBucket.exam_id,
        exam_uuid: examBucket.exam_uuid,
        exam_name: examBucket.exam_name,
        subject_id: subjBucket.subject_id,
        subject_uuid: subjBucket.subject_uuid,
        subject_name: subjBucket.subject_name,
        chapter_id: chapterId,
        chapter_uuid: chapterUuid,
        chapter_name: chapterName,
        chapter_number:
          q.joined_chapter_number != null
            ? Number(q.joined_chapter_number)
            : chapterRow?.chapter_number != null
            ? Number(chapterRow.chapter_number)
            : q.chapter_number != null
            ? Number(q.chapter_number)
            : null,
        available_count: 0,
        easy_count: 0,
        medium_count: 0,
        hard_count: 0,
        attempted_count: 0,
        unanswered_count: 0,
        filter_counts: {
          all: { mixed: 0, easy: 0, medium: 0, hard: 0 },
          unanswered: { mixed: 0, easy: 0, medium: 0, hard: 0 },
        },
        attempts_count: histStats?.attempts_count || 0,
        best_score_pct: histStats ? histStats.best_score_pct : null,
        policy,
        questionRows: [],
      };
      subjBucket.chapters.set(chKey, chBucket);
    }

    chBucket.questionRows.push(q);
    chBucket.available_count++;
    chBucket.filter_counts.all.mixed++;

    const diff = pickDifficulty(q);
    if (diff === 'easy') {
      chBucket.easy_count++;
      chBucket.filter_counts.all.easy++;
    } else if (diff === 'hard') {
      chBucket.hard_count++;
      chBucket.filter_counts.all.hard++;
    } else {
      chBucket.medium_count++;
      chBucket.filter_counts.all.medium++;
    }

    if (attemptedSet.has(qid)) {
      chBucket.attempted_count++;
    } else {
      chBucket.unanswered_count++;
      chBucket.filter_counts.unanswered.mixed++;
      chBucket.filter_counts.unanswered[diff]++;
    }
  }

  return { examMap, attemptedSet, rules };
}

interface AnswerEntry {
  selected_option_ids: string[];
  text_answer: string | null;
  is_marked_for_review: boolean;
}

function normalizeAnswersMap(raw: unknown): Record<string, AnswerEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, AnswerEntry> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const obj = v as Record<string, unknown>;
    out[k] = {
      selected_option_ids: Array.isArray(obj.selected_option_ids)
        ? obj.selected_option_ids.map(String)
        : [],
      text_answer: typeof obj.text_answer === 'string' ? obj.text_answer.slice(0, 1000) : null,
      is_marked_for_review: Boolean(obj.is_marked_for_review),
    };
  }
  return out;
}

export function registerChapterwisePracticeRoutes(apiApp: Express, deps: ChapterwisePracticeDeps): void {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler } = deps;

  // -------------------------------------------------------------------------
  // 1. STUDENT CATALOG: Exam Type -> Subject -> Chapter (ZERO empty/fake rows)
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/practice/catalog',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      await ensureMhtCet2026PcmBankImported(pool).catch(() => {});
      await ensureMhtCet2026PcbBankImported(pool).catch(() => {});
      const scope = await resolveStudentScope(pool, req.user!);
      if (!scope) {
        res.status(400).json({ error: 'Only assigned student or teacher accounts can access Chapterwise Practice.' });
        return;
      }

      const qCols = await getQuizSchemaInfo(pool);
      const { examMap } = await loadStudentPracticeCatalogData(pool, scope, qCols.textCol);

      const exams = Array.from(examMap.values())
        .sort((a, b) => a.exam_name.localeCompare(b.exam_name))
        .map((e) => ({
          exam_id: e.exam_id,
          exam_uuid: e.exam_uuid,
          exam_name: e.exam_name,
          total_questions: e.total_questions,
          subjects: Array.from(e.subjects.values())
            .sort((a, b) => a.subject_name.localeCompare(b.subject_name))
            .map((s) => ({
              exam_id: s.exam_id,
              exam_name: s.exam_name,
              subject_id: s.subject_id,
              subject_uuid: s.subject_uuid,
              subject_name: s.subject_name,
              total_questions: s.total_questions,
              chapters: Array.from(s.chapters.values())
                .sort((a, b) => {
                  if (a.chapter_number != null && b.chapter_number != null) {
                    return a.chapter_number - b.chapter_number;
                  }
                  return a.chapter_name.localeCompare(b.chapter_name);
                })
                .map(({ questionRows: _rows, ...rest }) => rest),
            })),
        }));

      let unpublishedAvailableCount = 0;
      if (exams.length === 0) {
        const unpubRes = await pool.query(
          `SELECT count(*)::int AS cnt
           FROM public.questions q
           WHERE q.source_bank_question_id IS NULL
             AND COALESCE(q.is_archived, false) = false
             AND q.approval_status = 'approved'
             AND COALESCE(q.practice_published, false) = false
             AND COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($1::text[])`,
          [PRACTICE_ALLOWED_TYPES]
        );
        unpublishedAvailableCount = Number(unpubRes.rows[0]?.cnt || 0);
      }

      res.json({
        exams,
        total_available_questions: exams.reduce((acc, e) => acc + e.total_questions, 0),
        unpublished_available_count: unpublishedAvailableCount,
        student_class_standard: scope.classStandard,
        exam_preferences: scope.examPreferences,
      });
    })
  );

  // -------------------------------------------------------------------------
  // 2. START CHAPTERWISE PRACTICE QUIZ (NO answer keys exposed!)
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/practice/start',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      const rawBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const reqChapterId = typeof rawBody.chapter_id === 'string' ? rawBody.chapter_id.trim() : '';

      if (!reqChapterId) {
        res.status(400).json({ error: 'Selected chapter ID is required to start practice.' });
        return;
      }

      const isOpaqueChapKey = /^qb_chap_[0-9a-f]{16}$/i.test(reqChapterId);
      if (!isValidUuid(reqChapterId) && !isOpaqueChapKey) {
        res.status(400).json({ error: 'Invalid chapter identifier.' });
        return;
      }

      // Server-enforced defaults: always all eligible published questions at mixed difficulty.
      // Never trust exam_name, subject_name, question_count, or access flags from the browser.
      const practiceMode: 'all' = 'all';
      const difficulty: 'mixed' = 'mixed';

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);
      const scope = await resolveStudentScope(pool, req.user!);
      if (!scope) {
        res.status(400).json({ error: 'Only assigned student or teacher accounts can start practice quizzes.' });
        return;
      }

      const { examMap, rules } = await loadStudentPracticeCatalogData(pool, scope, qCols.textCol);

      // Resolve chapter from the student's verified catalog using chapter_id only.
      // Subject and exam are derived from the verified chapter/database hierarchy.
      let matchedExam: CatalogExamBucket | null = null;
      let matchedSubject: CatalogSubjectBucket | null = null;
      let matchedChapter: CatalogChapterBucket | null = null;

      for (const ex of examMap.values()) {
        for (const sub of ex.subjects.values()) {
          for (const ch of sub.chapters.values()) {
            if (ch.chapter_id === reqChapterId || ch.chapter_uuid === reqChapterId) {
              matchedExam = ex;
              matchedSubject = sub;
              matchedChapter = ch;
              break;
            }
          }
          if (matchedChapter) break;
        }
        if (matchedChapter) break;
      }

      if (!matchedChapter || !matchedSubject || !matchedExam) {
        const rel = await getQuestionRelationCols(pool);
        if (isValidUuid(reqChapterId)) {
          const chMetaRes = await pool.query(
            `SELECT c.id, c.name AS chapter_name, c.subject_id,
                    s.name AS subject_name, s.course_id,
                    COALESCE(NULLIF(trim(cr.exam_target), ''), NULLIF(trim(cr.name), ''), 'General') AS exam_name
             FROM public.chapters c
             LEFT JOIN public.subjects s ON s.id = c.subject_id
             LEFT JOIN public.courses cr ON cr.id = s.course_id
             WHERE c.id = $1
             LIMIT 1`,
            [reqChapterId]
          );
          const chMeta = chMetaRes.rows[0];
          if (chMeta) {
            const rule = findBestMatchingRule(rules, String(chMeta.exam_name || 'General'), String(chMeta.subject_name || 'General'), scope);
            if (rule && !rule.is_enabled) {
              res.status(403).json({
                error: 'Practice for this exam/subject is currently disabled by your institute.',
              });
              return;
            }
            const chapCond = rel.hasChapterId
              ? `(q.chapter_id = $1 OR lower(trim(COALESCE(q.chapter_name, ''))) = lower(trim($2)))`
              : `lower(trim(COALESCE(q.chapter_name, ''))) = lower(trim($2))`;
            const pubCheck = await pool.query(
              `SELECT count(*)::int AS cnt
               FROM public.questions q
               WHERE q.source_bank_question_id IS NULL
                 AND COALESCE(q.is_archived, false) = false
                 AND q.approval_status = 'approved'
                 AND COALESCE(q.practice_published, false) = true
                 AND COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($3::text[])
                 AND ${chapCond}`,
              [reqChapterId, String(chMeta.chapter_name || ''), PRACTICE_ALLOWED_TYPES]
            );
            if (Number(pubCheck.rows[0]?.cnt || 0) > 0) {
              res.status(403).json({
                error: 'You do not have access to practice questions in this chapter for your current institute, course, or batch.',
              });
              return;
            }
            res.status(409).json({
              error: `No eligible published questions are available in "${chMeta.chapter_name}" yet.`,
              available_count: 0,
            });
            return;
          }
          if (rel.hasChapterId) {
            const qDirect = await pool.query(
              `SELECT q.id, q.exam_name, q.exam_category, q.subject_name, q.chapter_name,
                      q.practice_institute_ids, q.practice_course_ids, q.practice_batch_ids, q.practice_class_standards,
                      q.approval_status, q.practice_published, q.is_archived
               FROM public.questions q
               WHERE q.chapter_id = $1
                 AND q.source_bank_question_id IS NULL
               LIMIT 25`,
              [reqChapterId]
            );
            if (qDirect.rows.length > 0) {
              const hasPublished = qDirect.rows.some(
                (r) => !r.is_archived && r.approval_status === 'approved' && Boolean(r.practice_published)
              );
              if (hasPublished) {
                res.status(403).json({
                  error: 'You do not have access to practice questions in this chapter for your current institute, course, or batch.',
                });
                return;
              }
              res.status(409).json({
                error: 'No eligible published questions are available in this chapter yet.',
                available_count: 0,
              });
              return;
            }
          }
          res.status(404).json({
            error: 'Selected chapter was not found.',
            available_count: 0,
          });
          return;
        }

        // Opaque chapter key (qb_chap_*) not found in student's visible catalog: check if published questions exist but are access-restricted
        const subjSelect = rel.hasSubjectId ? 's.name AS joined_subject_name' : 'NULL::text AS joined_subject_name';
        const chapSelect = rel.hasChapterId ? 'c.name AS joined_chapter_name' : 'NULL::text AS joined_chapter_name';
        const subjJoin = rel.hasSubjectId ? 'LEFT JOIN public.subjects s ON s.id = q.subject_id' : '';
        const chapJoin = rel.hasChapterId ? 'LEFT JOIN public.chapters c ON c.id = q.chapter_id' : '';
        const pubAll = await pool.query(
          `SELECT q.exam_name, q.exam_category, q.subject_name, q.chapter_name, ${subjSelect}, ${chapSelect}
           FROM public.questions q
           ${subjJoin}
           ${chapJoin}
           WHERE q.source_bank_question_id IS NULL
             AND COALESCE(q.is_archived, false) = false
             AND q.approval_status = 'approved'
             AND COALESCE(q.practice_published, false) = true
             AND COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($1::text[])`,
          [PRACTICE_ALLOWED_TYPES]
        );
        const hiddenMatch = pubAll.rows.some((row) => {
          const sig = `${norm(effectiveExamName(row))}||${norm(effectiveSubjectName(row))}||${norm(effectiveChapterName(row))}`;
          return opaqueKey('chap', sig) === reqChapterId;
        });
        if (hiddenMatch) {
          res.status(403).json({
            error: 'You do not have access to practice questions in this chapter for your current institute, course, or batch.',
          });
          return;
        }

        res.status(404).json({
          error: 'No eligible published questions are available for this chapter.',
          available_count: 0,
        });
        return;
      }

      const policy = matchedChapter.policy;
      if (!policy.is_enabled) {
        res.status(403).json({ error: 'Practice for this exam/subject is currently disabled by your institute.' });
        return;
      }

      // Deduplicate defensively by ID and include ALL eligible published questions for this chapter
      const seen = new Set<string>();
      const uniqueRows = matchedChapter.questionRows.filter((q) => {
        const id = String(q.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });

      if (uniqueRows.length === 0) {
        res.status(409).json({
          error: `No eligible published questions are available in "${matchedChapter.chapter_name}" yet.`,
          available_count: 0,
        });
        return;
      }

      const selected = shuffleArray(uniqueRows);
      const qIds = selected.map((q) => String(q.id));

      const [optsRes, assetsRes] = await Promise.all([
        pool.query(
          `SELECT id, question_id, option_label AS label, option_text AS text
           FROM public.question_options
           WHERE question_id = ANY($1::uuid[])
           ORDER BY "${qCols.orderCol}" ASC`,
          [qIds]
        ),
        pool.query(
          `SELECT id, question_id, option_id, caption, asset_type
           FROM public.question_assets
           WHERE question_id = ANY($1::uuid[])
           ORDER BY display_order ASC, created_at ASC`,
          [qIds]
        ),
      ]);

      const assetsByQ = new Map<string, Array<{ id: string; url: string; caption: string | null; asset_type: string }>>();
      const assetsByOpt = new Map<string, Array<{ id: string; url: string; caption: string | null }>>();
      for (const a of assetsRes.rows) {
        const item = {
          id: String(a.id),
          url: `/api/question-bank/assets/${a.id}`,
          caption: a.caption || null,
          asset_type: String(a.asset_type || 'diagram'),
        };
        if (a.option_id) {
          const list = assetsByOpt.get(String(a.option_id)) || [];
          list.push(item);
          assetsByOpt.set(String(a.option_id), list);
        } else {
          const list = assetsByQ.get(String(a.question_id)) || [];
          list.push(item);
          assetsByQ.set(String(a.question_id), list);
        }
      }

      const optsByQ = new Map<string, Array<{ id: string; label: string; text: string; assets: Array<{ id: string; url: string; caption: string | null }> }>>();
      const optionOrders: Record<string, string[]> = {};
      for (const o of optsRes.rows) {
        const qid = String(o.question_id);
        const list = optsByQ.get(qid) || [];
        list.push({
          id: String(o.id),
          label: String(o.label),
          text: String(o.text),
          assets: assetsByOpt.get(String(o.id)) || [],
        });
        optsByQ.set(qid, list);
      }
      for (const qid of qIds) {
        optionOrders[qid] = (optsByQ.get(qid) || []).map((o) => o.id);
      }

      const totalMarks = Math.round(
        selected.reduce((sum, q) => sum + Number(q.marks || 1), 0) * 100
      ) / 100;
      const startedAt = new Date();
      const deadlineAt = policy.is_timed && policy.duration_minutes
        ? new Date(startedAt.getTime() + policy.duration_minutes * 60 * 1000)
        : null;

      const ins = await pool.query(
        `INSERT INTO public.student_practice_attempts (
           student_id, institute_id, exam_name, subject_name, subject_id, chapter_name, chapter_id,
           difficulty, practice_mode, question_ids_json, option_orders_json, answers_json,
           total_questions, total_marks, is_timed, duration_minutes,
           negative_marking_enabled, negative_marks_per_wrong, show_pass_fail, passing_percentage,
           status, started_at, server_deadline_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,'{}'::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,'in_progress',$20,$21)
         RETURNING id, started_at, server_deadline_at`,
        [
          scope.studentId,
          scope.instituteId,
          matchedExam.exam_name,
          matchedSubject.subject_name,
          matchedChapter.subject_uuid && isValidUuid(matchedChapter.subject_uuid) ? matchedChapter.subject_uuid : null,
          matchedChapter.chapter_name,
          matchedChapter.chapter_uuid && isValidUuid(matchedChapter.chapter_uuid) ? matchedChapter.chapter_uuid : null,
          difficulty,
          practiceMode,
          JSON.stringify(qIds),
          JSON.stringify(optionOrders),
          selected.length,
          totalMarks,
          policy.is_timed,
          policy.duration_minutes,
          policy.negative_marking_enabled,
          policy.negative_marks_per_wrong,
          policy.show_pass_fail,
          policy.passing_percentage,
          startedAt,
          deadlineAt,
        ]
      );

      res.status(201).json({
        attempt_id: ins.rows[0].id,
        exam_id: matchedExam.exam_id,
        exam_name: matchedExam.exam_name,
        subject_id: matchedSubject.subject_id,
        subject_name: matchedSubject.subject_name,
        chapter_id: matchedChapter.chapter_id,
        chapter_name: matchedChapter.chapter_name,
        difficulty,
        practice_mode: practiceMode,
        total_questions: selected.length,
        available_count: uniqueRows.length,
        total_marks: totalMarks,
        is_timed: policy.is_timed,
        duration_minutes: policy.duration_minutes,
        negative_marking_enabled: policy.negative_marking_enabled,
        negative_marks_per_wrong: policy.negative_marks_per_wrong,
        show_pass_fail: policy.show_pass_fail,
        started_at: new Date(ins.rows[0].started_at).toISOString(),
        server_deadline_at: ins.rows[0].server_deadline_at ? new Date(ins.rows[0].server_deadline_at).toISOString() : null,
        questions: selected.map((q) => ({
          id: String(q.id),
          stem: String(q.stem),
          question_type: String(q.question_type || 'single_mcq'),
          difficulty: pickDifficulty(q),
          marks: Number(q.marks || 1),
          has_diagram: Boolean(q.has_diagram || (assetsByQ.get(String(q.id)) || []).length > 0),
          assets: assetsByQ.get(String(q.id)) || [],
          options: optsByQ.get(String(q.id)) || [],
        })),
        saved_answers: {},
      });
    })
  );

  // -------------------------------------------------------------------------
  // 3. RECONNECT / RESUME IN-PROGRESS PRACTICE ATTEMPT (NO answer keys!)
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/practice/attempts/:attemptId',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid practice attempt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const attRes = await pool.query(`SELECT * FROM public.student_practice_attempts WHERE id = $1`, [req.params.attemptId]);
      const att = attRes.rows[0];
      if (!att) {
        res.status(404).json({ error: 'Practice attempt not found.' });
        return;
      }
      if (String(att.student_id) !== String(getPracticeParticipantId(req.user!))) {
        res.status(403).json({ error: 'Unauthorized attempt access.' });
        return;
      }
      if (att.status !== 'in_progress') {
        res.status(409).json({ error: 'This practice attempt has already been submitted.', already_submitted: true });
        return;
      }

      const qIds: string[] = Array.isArray(att.question_ids_json) ? att.question_ids_json.map(String) : [];
      const [qsRes, optsRes, assetsRes] = await Promise.all([
        pool.query(
          `SELECT id, ${qCols.textCol} AS stem, question_type, difficulty, difficulty_label, marks, has_diagram
           FROM public.questions WHERE id = ANY($1::uuid[])`,
          [qIds]
        ),
        pool.query(
          `SELECT id, question_id, option_label AS label, option_text AS text
           FROM public.question_options WHERE question_id = ANY($1::uuid[])
           ORDER BY "${qCols.orderCol}" ASC`,
          [qIds]
        ),
        pool.query(
          `SELECT id, question_id, option_id, caption, asset_type
           FROM public.question_assets WHERE question_id = ANY($1::uuid[])
           ORDER BY display_order ASC, created_at ASC`,
          [qIds]
        ),
      ]);

      const qMap = new Map(qsRes.rows.map((q) => [String(q.id), q]));
      const assetsByQ = new Map<string, Array<{ id: string; url: string; caption: string | null; asset_type: string }>>();
      const assetsByOpt = new Map<string, Array<{ id: string; url: string; caption: string | null }>>();
      for (const a of assetsRes.rows) {
        const item = { id: String(a.id), url: `/api/question-bank/assets/${a.id}`, caption: a.caption || null, asset_type: String(a.asset_type || 'diagram') };
        if (a.option_id) {
          const list = assetsByOpt.get(String(a.option_id)) || [];
          list.push(item);
          assetsByOpt.set(String(a.option_id), list);
        } else {
          const list = assetsByQ.get(String(a.question_id)) || [];
          list.push(item);
          assetsByQ.set(String(a.question_id), list);
        }
      }

      const optsByQ = new Map<string, Array<{ id: string; label: string; text: string; assets: Array<{ id: string; url: string; caption: string | null }> }>>();
      for (const o of optsRes.rows) {
        const qid = String(o.question_id);
        const list = optsByQ.get(qid) || [];
        list.push({ id: String(o.id), label: String(o.label), text: String(o.text), assets: assetsByOpt.get(String(o.id)) || [] });
        optsByQ.set(qid, list);
      }

      const optOrders = (att.option_orders_json || {}) as Record<string, string[]>;
      const questions = qIds
        .map((id) => qMap.get(id))
        .filter(Boolean)
        .map((q) => {
          const base = optsByQ.get(String(q.id)) || [];
          const ord = optOrders[String(q.id)];
          const sorted = ord ? ord.map((oid) => base.find((o) => o.id === oid)).filter(Boolean) : base;
          return {
            id: String(q.id),
            stem: String(q.stem),
            question_type: String(q.question_type || 'single_mcq'),
            difficulty: pickDifficulty(q),
            marks: Number(q.marks || 1),
            has_diagram: Boolean(q.has_diagram || (assetsByQ.get(String(q.id)) || []).length > 0),
            assets: assetsByQ.get(String(q.id)) || [],
            options: sorted,
          };
        });

      res.json({
        attempt_id: att.id,
        exam_name: att.exam_name,
        subject_name: att.subject_name,
        chapter_name: att.chapter_name,
        difficulty: att.difficulty,
        practice_mode: att.practice_mode,
        total_questions: questions.length,
        total_marks: Number(att.total_marks || 0),
        is_timed: Boolean(att.is_timed),
        duration_minutes: att.duration_minutes != null ? Number(att.duration_minutes) : null,
        negative_marking_enabled: Boolean(att.negative_marking_enabled),
        negative_marks_per_wrong: Number(att.negative_marks_per_wrong || 0),
        show_pass_fail: Boolean(att.show_pass_fail),
        started_at: new Date(att.started_at).toISOString(),
        server_deadline_at: att.server_deadline_at ? new Date(att.server_deadline_at).toISOString() : null,
        questions,
        saved_answers: normalizeAnswersMap(att.answers_json),
      });
    })
  );

  // -------------------------------------------------------------------------
  // 4. AUTOSAVE PRACTICE ANSWER
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/practice/attempts/:attemptId/answer',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid practice attempt ID.' });
        return;
      }
      const { question_id, selected_option_ids, text_answer, is_marked_for_review } = req.body || {};
      if (!isValidUuid(String(question_id || ''))) {
        res.status(400).json({ error: 'Invalid question ID.' });
        return;
      }

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const attRes = await client.query(
          `SELECT id, student_id, status, question_ids_json, answers_json FROM public.student_practice_attempts WHERE id = $1 FOR UPDATE`,
          [req.params.attemptId]
        );
        const att = attRes.rows[0];
        if (!att) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Practice attempt not found.' });
          return;
        }
        if (String(att.student_id) !== String(getPracticeParticipantId(req.user!))) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'Unauthorized attempt access.' });
          return;
        }
        if (att.status !== 'in_progress') {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'This practice attempt has already been submitted.' });
          return;
        }

        const qSet = new Set<string>(Array.isArray(att.question_ids_json) ? att.question_ids_json.map(String) : []);
        if (!qSet.has(String(question_id))) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'Question does not belong to this practice quiz.' });
          return;
        }

        const map = normalizeAnswersMap(att.answers_json);
        map[String(question_id)] = {
          selected_option_ids: Array.isArray(selected_option_ids) ? selected_option_ids.map(String).filter(isValidUuid) : [],
          text_answer: typeof text_answer === 'string' ? text_answer.slice(0, 1000) : null,
          is_marked_for_review: Boolean(is_marked_for_review),
        };
        const answeredCount = Object.values(map).filter(
          (a) => a.selected_option_ids.length > 0 || Boolean((a.text_answer || '').trim())
        ).length;

        await client.query(
          `UPDATE public.student_practice_attempts
           SET answers_json = $1::jsonb, answered_count = $2, last_activity_at = now()
           WHERE id = $3`,
          [JSON.stringify(map), answeredCount, att.id]
        );
        await client.query('COMMIT');
        res.json({ saved: true, answered_count: answeredCount });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  // Shared helper to build review payload for a submitted attempt
  async function buildReviewPayload(poolOrClient: Pool | any, att: Record<string, any>) {
    const qCols = await getQuizSchemaInfo(requirePool());
    const qIds: string[] = Array.isArray(att.question_ids_json) ? att.question_ids_json.map(String) : [];
    if (qIds.length === 0) return [];

    const [qsRes, optsRes, keysRes, assetsRes] = await Promise.all([
      poolOrClient.query(
        `SELECT id, ${qCols.textCol} AS stem, question_type, difficulty, difficulty_label, marks, explanation, correct_answer_text, has_diagram
         FROM public.questions WHERE id = ANY($1::uuid[])`,
        [qIds]
      ),
      poolOrClient.query(
        `SELECT id, question_id, option_label AS label, option_text AS text
         FROM public.question_options WHERE question_id = ANY($1::uuid[])
         ORDER BY "${qCols.orderCol}" ASC`,
        [qIds]
      ),
      poolOrClient.query(`SELECT question_id, option_id FROM public.answer_keys WHERE question_id = ANY($1::uuid[])`, [qIds]),
      poolOrClient.query(
        `SELECT id, question_id, option_id, caption, asset_type
         FROM public.question_assets WHERE question_id = ANY($1::uuid[])
         ORDER BY display_order ASC, created_at ASC`,
        [qIds]
      ),
    ]);

    const qMap = new Map<string, any>(qsRes.rows.map((q: any) => [String(q.id), q]));
    const keysByQ = new Map<string, string[]>();
    for (const k of keysRes.rows) {
      const list = keysByQ.get(String(k.question_id)) || [];
      list.push(String(k.option_id));
      keysByQ.set(String(k.question_id), list);
    }
    const assetsByQ = new Map<string, any[]>();
    const assetsByOpt = new Map<string, any[]>();
    for (const a of assetsRes.rows) {
      const item = { id: String(a.id), url: `/api/question-bank/assets/${a.id}`, caption: a.caption || null };
      if (a.option_id) {
        const list = assetsByOpt.get(String(a.option_id)) || [];
        list.push(item);
        assetsByOpt.set(String(a.option_id), list);
      } else {
        const list = assetsByQ.get(String(a.question_id)) || [];
        list.push(item);
        assetsByQ.set(String(a.question_id), list);
      }
    }
    const optsByQ = new Map<string, any[]>();
    const optsById = new Map<string, any>();
    for (const o of optsRes.rows) {
      const item = {
        id: String(o.id),
        label: String(o.label),
        text: String(o.text),
        assets: assetsByOpt.get(String(o.id)) || [],
      };
      optsById.set(item.id, item);
      const list = optsByQ.get(String(o.question_id)) || [];
      list.push(item);
      optsByQ.set(String(o.question_id), list);
    }

    const ansMap = normalizeAnswersMap(att.answers_json);
    const negEnabled = Boolean(att.negative_marking_enabled);
    const negMarks = negEnabled ? Number(att.negative_marks_per_wrong || 0) : 0;

    return qIds
      .map((qid) => qMap.get(qid))
      .filter(Boolean)
      .map((q) => {
        const qid = String(q.id);
        const qType = String(q.question_type || 'single_mcq');
        const qMarks = Number(q.marks || 1);
        const entry = ansMap[qid];
        const selIds = entry?.selected_option_ids || [];
        const txtAns = (entry?.text_answer || '').trim();
        const correctIds = (keysByQ.get(qid) || []).sort();

        let status: 'correct' | 'incorrect' | 'unanswered' = 'unanswered';
        let marksAwarded = 0;

        if (qType === 'fill_blank' || qType === 'numerical') {
          if (!txtAns) {
            status = 'unanswered';
          } else {
            const expected = String(q.correct_answer_text || '').trim().toLowerCase();
            const nUser = txtAns.toLowerCase().replace(/\s+/g, '');
            const nExp = expected.replace(/\s+/g, '');
            const fUser = Number.parseFloat(nUser);
            const fExp = Number.parseFloat(nExp);
            const match =
              (nExp && nUser === nExp) ||
              (qType === 'numerical' && Number.isFinite(fUser) && Number.isFinite(fExp) && Math.abs(fUser - fExp) <= 0.01);
            status = match ? 'correct' : 'incorrect';
            marksAwarded = match ? qMarks : -negMarks;
          }
        } else if (selIds.length === 0) {
          status = 'unanswered';
        } else {
          const sortedSel = [...new Set(selIds)].sort();
          const match =
            correctIds.length > 0 &&
            sortedSel.length === correctIds.length &&
            sortedSel.every((v, i) => v === correctIds[i]);
          status = match ? 'correct' : 'incorrect';
          marksAwarded = match ? qMarks : -negMarks;
        }

        const correctText =
          qType === 'fill_blank' || qType === 'numerical'
            ? String(q.correct_answer_text || '')
            : correctIds
                .map((oid) => optsById.get(oid))
                .filter(Boolean)
                .map((o) => `${o.label}. ${o.text}`)
                .join(', ');

        const selectedText =
          qType === 'fill_blank' || qType === 'numerical'
            ? txtAns
            : selIds
                .map((oid) => optsById.get(oid))
                .filter(Boolean)
                .map((o) => `${o.label}. ${o.text}`)
                .join(', ');

        return {
          question_id: qid,
          stem: String(q.stem),
          question_type: qType,
          difficulty: pickDifficulty(q),
          marks: qMarks,
          marks_awarded: Math.round(marksAwarded * 100) / 100,
          status,
          selected_option_ids: selIds,
          correct_option_ids: correctIds,
          selected_text: selectedText,
          correct_text: correctText,
          explanation: String(q.explanation || ''),
          assets: assetsByQ.get(qid) || [],
          options: optsByQ.get(qid) || [],
        };
      });
  }

  // -------------------------------------------------------------------------
  // 5. SUBMIT PRACTICE QUIZ (Transactional, idempotent, server-side scoring)
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/practice/attempts/:attemptId/submit',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid practice attempt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const attRes = await client.query(
          `SELECT * FROM public.student_practice_attempts WHERE id = $1 FOR UPDATE`,
          [req.params.attemptId]
        );
        const att = attRes.rows[0];
        if (!att) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Practice attempt not found.' });
          return;
        }
        if (String(att.student_id) !== String(getPracticeParticipantId(req.user!))) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'Unauthorized attempt access.' });
          return;
        }

        // Duplicate-submission protection: return existing evaluated result + review
        if (att.status === 'submitted') {
          const review = await buildReviewPayload(client, att);
          await client.query('COMMIT');
          res.json({
            duplicate_prevented: true,
            result: {
              attempt_id: att.id,
              exam_name: att.exam_name,
              subject_name: att.subject_name,
              chapter_name: att.chapter_name,
              difficulty: att.difficulty,
              total_questions: Number(att.total_questions),
              answered_count: Number(att.answered_count),
              correct_count: Number(att.correct_count),
              incorrect_count: Number(att.incorrect_count),
              unanswered_count: Number(att.unanswered_count),
              marks_obtained: Number(att.marks_obtained),
              total_marks: Number(att.total_marks),
              percentage: Number(att.percentage),
              accuracy: Number(att.accuracy),
              time_taken_seconds: Number(att.time_taken_seconds),
              is_timed: Boolean(att.is_timed),
              negative_marking_enabled: Boolean(att.negative_marking_enabled),
              negative_marks_per_wrong: Number(att.negative_marks_per_wrong || 0),
              show_pass_fail: Boolean(att.show_pass_fail),
              passing_percentage: att.passing_percentage != null ? Number(att.passing_percentage) : null,
              passed: att.passed,
              submitted_at: att.submitted_at,
            },
            review,
          });
          return;
        }

        // Atomically merge any pending/offline answers sent on submit
        const qSet = new Set<string>(Array.isArray(att.question_ids_json) ? att.question_ids_json.map(String) : []);
        const ansMap = normalizeAnswersMap(att.answers_json);
        const pending = Array.isArray(req.body?.pending_answers) ? req.body.pending_answers.slice(0, 200) : [];
        for (const p of pending) {
          if (!p || typeof p !== 'object') continue;
          const qid = String(p.question_id || '');
          if (!qSet.has(qid)) continue;
          ansMap[qid] = {
            selected_option_ids: Array.isArray(p.selected_option_ids) ? p.selected_option_ids.map(String).filter(isValidUuid) : [],
            text_answer: typeof p.text_answer === 'string' ? p.text_answer.slice(0, 1000) : null,
            is_marked_for_review: Boolean(p.is_marked_for_review),
          };
        }

        const evalAtt = { ...att, answers_json: ansMap };
        const review = await buildReviewPayload(client, evalAtt);

        let correctCount = 0;
        let incorrectCount = 0;
        let unansweredCount = 0;
        let marksObtained = 0;
        let totalMarks = 0;

        for (const item of review) {
          totalMarks += item.marks;
          marksObtained += item.marks_awarded;
          if (item.status === 'correct') correctCount++;
          else if (item.status === 'incorrect') incorrectCount++;
          else unansweredCount++;
        }

        marksObtained = Math.round(marksObtained * 100) / 100;
        totalMarks = Math.round(totalMarks * 100) / 100;
        const answeredCount = correctCount + incorrectCount;
        const percentage = totalMarks > 0 ? Math.round((marksObtained / totalMarks) * 10000) / 100 : 0;
        const accuracy = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 10000) / 100 : 0;

        const elapsedSec = Math.max(1, Math.round((Date.now() - new Date(att.started_at).getTime()) / 1000));
        const timeTaken =
          att.is_timed && att.duration_minutes ? Math.min(Number(att.duration_minutes) * 60, elapsedSec) : elapsedSec;
        const showPassFail = Boolean(att.show_pass_fail);
        const passingPct = showPassFail && att.passing_percentage != null ? Number(att.passing_percentage) : null;
        const passed = showPassFail && passingPct !== null ? percentage >= passingPct : null;

        await client.query(
          `UPDATE public.student_practice_attempts
           SET answers_json = $1::jsonb,
               answered_count = $2,
               correct_count = $3,
               incorrect_count = $4,
               unanswered_count = $5,
               marks_obtained = $6,
               total_marks = $7,
               percentage = $8,
               accuracy = $9,
               passed = $10,
               time_taken_seconds = $11,
               status = 'submitted',
               submitted_at = now(),
               last_activity_at = now()
           WHERE id = $12`,
          [
            JSON.stringify(ansMap),
            answeredCount,
            correctCount,
            incorrectCount,
            unansweredCount,
            marksObtained,
            totalMarks,
            percentage,
            accuracy,
            passed,
            timeTaken,
            att.id,
          ]
        );

        // Update per-question history for answered questions only
        for (const item of review) {
          if (item.status === 'unanswered') continue;
          await client.query(
            `INSERT INTO public.student_practice_question_history (
               student_id, question_id, attempt_count, correct_count, last_is_correct, last_attempt_id, last_attempted_at
             ) VALUES ($1,$2,1,$3,$4,$5,now())
             ON CONFLICT (student_id, question_id)
             DO UPDATE SET
               attempt_count = student_practice_question_history.attempt_count + 1,
               correct_count = student_practice_question_history.correct_count + excluded.correct_count,
               last_is_correct = excluded.last_is_correct,
               last_attempt_id = excluded.last_attempt_id,
               last_attempted_at = now()`,
            [att.student_id, item.question_id, item.status === 'correct' ? 1 : 0, item.status === 'correct', att.id]
          );
        }

        await client.query('COMMIT');
        res.json({
          result: {
            attempt_id: att.id,
            exam_name: att.exam_name,
            subject_name: att.subject_name,
            chapter_name: att.chapter_name,
            difficulty: att.difficulty,
            total_questions: review.length,
            answered_count: answeredCount,
            correct_count: correctCount,
            incorrect_count: incorrectCount,
            unanswered_count: unansweredCount,
            marks_obtained: marksObtained,
            total_marks: totalMarks,
            percentage,
            accuracy,
            time_taken_seconds: timeTaken,
            is_timed: Boolean(att.is_timed),
            negative_marking_enabled: Boolean(att.negative_marking_enabled),
            negative_marks_per_wrong: Number(att.negative_marks_per_wrong || 0),
            show_pass_fail: showPassFail,
            passing_percentage: passingPct,
            passed,
            submitted_at: new Date().toISOString(),
          },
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
  // 6. STUDENT PRACTICE HISTORY & SUBMITTED ATTEMPT REVIEW
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/practice/history',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const studentId = getPracticeParticipantId(req.user!);
      if (!studentId) {
        res.status(400).json({ error: 'Student or teacher account required.' });
        return;
      }

      const [histRes, bestRes] = await Promise.all([
        pool.query(
          `SELECT id, exam_name, subject_name, subject_id, chapter_name, chapter_id, difficulty, practice_mode,
                  total_questions, answered_count, correct_count, incorrect_count, unanswered_count,
                  marks_obtained, total_marks, percentage, accuracy, time_taken_seconds,
                  is_timed, show_pass_fail, passed, status, started_at, submitted_at
           FROM public.student_practice_attempts
           WHERE student_id = $1 AND status = 'submitted'
           ORDER BY submitted_at DESC
           LIMIT 150`,
          [studentId]
        ),
        pool.query(
          `SELECT exam_name, subject_name, chapter_name, max(percentage)::numeric AS best_pct
           FROM public.student_practice_attempts
           WHERE student_id = $1 AND status = 'submitted'
           GROUP BY exam_name, subject_name, chapter_name`,
          [studentId]
        ),
      ]);

      const bestMap = new Map<string, number>();
      for (const b of bestRes.rows) {
        bestMap.set(`${norm(b.exam_name)}||${norm(b.subject_name)}||${norm(b.chapter_name)}`, Number(b.best_pct || 0));
      }

      res.json({
        items: histRes.rows.map((r) => ({
          id: r.id,
          exam_name: r.exam_name,
          subject_name: r.subject_name,
          subject_id: r.subject_id || null,
          chapter_name: r.chapter_name,
          chapter_id: r.chapter_id || null,
          difficulty: r.difficulty,
          practice_mode: r.practice_mode,
          total_questions: Number(r.total_questions),
          answered_count: Number(r.answered_count),
          correct_count: Number(r.correct_count),
          incorrect_count: Number(r.incorrect_count),
          unanswered_count: Number(r.unanswered_count),
          marks_obtained: Number(r.marks_obtained),
          total_marks: Number(r.total_marks),
          percentage: Number(r.percentage),
          accuracy: Number(r.accuracy),
          time_taken_seconds: Number(r.time_taken_seconds),
          is_timed: Boolean(r.is_timed),
          show_pass_fail: Boolean(r.show_pass_fail),
          passed: r.passed,
          best_score_pct: bestMap.get(`${norm(r.exam_name)}||${norm(r.subject_name)}||${norm(r.chapter_name)}`) ?? Number(r.percentage),
          submitted_at: r.submitted_at,
        })),
      });
    })
  );

  apiApp.get(
    '/api/practice/attempts/:attemptId/review',
    requireAuth,
    requireRole('student', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid practice attempt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const attRes = await pool.query(`SELECT * FROM public.student_practice_attempts WHERE id = $1`, [req.params.attemptId]);
      const att = attRes.rows[0];
      if (!att) {
        res.status(404).json({ error: 'Practice attempt not found.' });
        return;
      }
      if (String(att.student_id) !== String(getPracticeParticipantId(req.user!))) {
        res.status(403).json({ error: 'Unauthorized attempt access.' });
        return;
      }
      if (att.status !== 'submitted') {
        res.status(403).json({ error: 'Answer review is locked until the quiz is submitted.' });
        return;
      }

      const review = await buildReviewPayload(pool, att);
      res.json({
        result: {
          attempt_id: att.id,
          exam_name: att.exam_name,
          subject_name: att.subject_name,
          chapter_name: att.chapter_name,
          difficulty: att.difficulty,
          total_questions: Number(att.total_questions),
          answered_count: Number(att.answered_count),
          correct_count: Number(att.correct_count),
          incorrect_count: Number(att.incorrect_count),
          unanswered_count: Number(att.unanswered_count),
          marks_obtained: Number(att.marks_obtained),
          total_marks: Number(att.total_marks),
          percentage: Number(att.percentage),
          accuracy: Number(att.accuracy),
          time_taken_seconds: Number(att.time_taken_seconds),
          is_timed: Boolean(att.is_timed),
          negative_marking_enabled: Boolean(att.negative_marking_enabled),
          negative_marks_per_wrong: Number(att.negative_marks_per_wrong || 0),
          show_pass_fail: Boolean(att.show_pass_fail),
          passing_percentage: att.passing_percentage != null ? Number(att.passing_percentage) : null,
          passed: att.passed,
          submitted_at: att.submitted_at,
        },
        review,
      });
    })
  );

  // -------------------------------------------------------------------------
  // 7. CLASS OWNER / TEACHER PRACTICE CONTROLS & PERFORMANCE REPORTS
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/practice/admin/overview',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const rel = await getQuestionRelationCols(pool);
      const subjJoin = rel.hasSubjectId ? 'LEFT JOIN public.subjects s ON s.id = q.subject_id' : '';
      const chapJoin = rel.hasChapterId ? 'LEFT JOIN public.chapters c ON c.id = q.chapter_id' : '';
      const subjNameExpr = rel.hasSubjectId
        ? `COALESCE(NULLIF(trim(s.name), ''), NULLIF(trim(q.subject_name), ''), 'General')`
        : `COALESCE(NULLIF(trim(q.subject_name), ''), 'General')`;
      const chapNameExpr = rel.hasChapterId
        ? `COALESCE(NULLIF(trim(c.name), ''), NULLIF(trim(q.chapter_name), ''), 'General')`
        : `COALESCE(NULLIF(trim(q.chapter_name), ''), 'General')`;

      const [chaptersRes, rulesRes, recentRes, statsRes] = await Promise.all([
        pool.query(
          `SELECT
             COALESCE(NULLIF(trim(q.exam_name), ''), NULLIF(trim(q.exam_category), ''), 'General') AS exam_name,
             ${subjNameExpr} AS subject_name,
             ${chapNameExpr} AS chapter_name,
             count(*)::int AS total_questions,
             count(*) FILTER (WHERE q.approval_status = 'approved')::int AS approved_questions,
             count(*) FILTER (WHERE q.approval_status = 'approved' AND COALESCE(q.practice_published, false) = true)::int AS published_questions
           FROM public.questions q
           ${subjJoin}
           ${chapJoin}
           WHERE q.source_bank_question_id IS NULL
             AND COALESCE(q.is_archived, false) = false
             AND COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($1::text[])
           GROUP BY 1, 2, 3
           ORDER BY 1, 2, 3`,
          [PRACTICE_ALLOWED_TYPES]
        ),
        pool.query(
          `SELECT r.*, i.name AS institute_name, c.name AS course_name, b.name AS batch_name
           FROM public.practice_visibility_rules r
           LEFT JOIN public.institutes i ON i.id = r.institute_id
           LEFT JOIN public.courses c ON c.id = r.course_id
           LEFT JOIN public.batches b ON b.id = r.batch_id
           ORDER BY r.exam_name, r.subject_name NULLS FIRST, r.updated_at DESC`
        ),
        pool.query(
          `SELECT a.id, a.exam_name, a.subject_name, a.chapter_name, a.difficulty,
                  a.total_questions, a.correct_count, a.incorrect_count, a.unanswered_count,
                  a.marks_obtained, a.total_marks, a.percentage, a.accuracy, a.time_taken_seconds,
                  a.submitted_at, a.institute_id,
                  s.full_name AS student_name, s.admission_number,
                  i.name AS institute_name
           FROM public.student_practice_attempts a
           LEFT JOIN public.students s ON s.id = a.student_id
           LEFT JOIN public.institutes i ON i.id = a.institute_id
           WHERE a.status = 'submitted'
             ${req.user!.role !== 'superadmin' && req.user!.institute_ids.length > 0 ? 'AND (a.institute_id IS NULL OR a.institute_id = ANY($1::uuid[]))' : ''}
           ORDER BY a.submitted_at DESC
           LIMIT 100`,
          req.user!.role !== 'superadmin' && req.user!.institute_ids.length > 0 ? [req.user!.institute_ids] : []
        ),
        pool.query(
          `SELECT
             count(*)::int AS total_attempts,
             count(DISTINCT student_id)::int AS active_students,
             COALESCE(round(avg(percentage)::numeric, 1), 0) AS avg_percentage,
             COALESCE(round(avg(accuracy)::numeric, 1), 0) AS avg_accuracy
           FROM public.student_practice_attempts
           WHERE status = 'submitted'
             ${req.user!.role !== 'superadmin' && req.user!.institute_ids.length > 0 ? 'AND (institute_id IS NULL OR institute_id = ANY($1::uuid[]))' : ''}`,
          req.user!.role !== 'superadmin' && req.user!.institute_ids.length > 0 ? [req.user!.institute_ids] : []
        ),
      ]);

      res.json({
        stats: statsRes.rows[0] || { total_attempts: 0, active_students: 0, avg_percentage: 0, avg_accuracy: 0 },
        chapters: chaptersRes.rows,
        rules: rulesRes.rows,
        recent_attempts: recentRes.rows.map((r) => ({
          ...r,
          marks_obtained: Number(r.marks_obtained),
          total_marks: Number(r.total_marks),
          percentage: Number(r.percentage),
          accuracy: Number(r.accuracy),
        })),
      });
    })
  );

  apiApp.post(
    '/api/practice/admin/chapters/publish',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        exam_name: z.string().min(1).max(120),
        subject_name: z.string().min(1).max(120),
        chapter_name: z.string().min(1).max(180),
        publish: z.boolean(),
        approve_pending: z.boolean().optional().default(false),
        institute_ids: z.array(z.string().uuid()).optional(),
        course_ids: z.array(z.string().uuid()).optional(),
        batch_ids: z.array(z.string().uuid()).optional(),
        class_standards: z.array(z.string().max(40)).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide valid exam, subject, chapter, and publish action.' });
        return;
      }
      const d = parsed.data;
      if (d.institute_ids && d.institute_ids.some((id) => !canAccessInstitute(req.user!, id))) {
        res.status(403).json({ error: 'Unauthorized institute visibility scope.' });
        return;
      }

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const sets: string[] = [
        `practice_published = $4`,
        `practice_published_at = CASE WHEN $4 THEN now() ELSE NULL END`,
        `updated_at = now()`,
      ];
      const params: unknown[] = [d.exam_name, d.subject_name, d.chapter_name, d.publish];
      if (d.approve_pending && d.publish) {
        sets.push(`approval_status = 'approved'`, `verification_status = 'verified'`);
      }
      if (d.institute_ids !== undefined) {
        params.push(d.institute_ids);
        sets.push(`practice_institute_ids = $${params.length}::uuid[]`);
      }
      if (d.course_ids !== undefined) {
        params.push(d.course_ids);
        sets.push(`practice_course_ids = $${params.length}::uuid[]`);
      }
      if (d.batch_ids !== undefined) {
        params.push(d.batch_ids);
        sets.push(`practice_batch_ids = $${params.length}::uuid[]`);
      }
      if (d.class_standards !== undefined) {
        params.push(d.class_standards);
        sets.push(`practice_class_standards = $${params.length}::text[]`);
      }

      const rel = await getQuestionRelationCols(pool);
      const subjWhereExpr = rel.hasSubjectId
        ? `COALESCE(NULLIF((SELECT s.name FROM public.subjects s WHERE s.id = q.subject_id), ''), NULLIF(q.subject_name, ''), 'General')`
        : `COALESCE(NULLIF(q.subject_name, ''), 'General')`;
      const chapWhereExpr = rel.hasChapterId
        ? `COALESCE(NULLIF((SELECT c.name FROM public.chapters c WHERE c.id = q.chapter_id), ''), NULLIF(q.chapter_name, ''), 'General')`
        : `COALESCE(NULLIF(q.chapter_name, ''), 'General')`;

      const approvalCond = d.approve_pending && d.publish ? `q.approval_status IN ('approved','pending_review','draft')` : `q.approval_status = 'approved'`;
      params.push(PRACTICE_ALLOWED_TYPES);
      const upd = await pool.query(
        `UPDATE public.questions q
         SET ${sets.join(', ')}
         WHERE q.source_bank_question_id IS NULL
           AND COALESCE(q.is_archived, false) = false
           AND ${approvalCond}
           AND COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($${params.length}::text[])
           AND lower(trim(COALESCE(NULLIF(q.exam_name, ''), NULLIF(q.exam_category, ''), 'General'))) = lower(trim($1))
           AND lower(trim(${subjWhereExpr})) = lower(trim($2))
           AND lower(trim(${chapWhereExpr})) = lower(trim($3))`,
        params
      );

      if (d.publish && (upd.rowCount || 0) > 0) {
        await syncQuestionBankChapterLinks(pool).catch(() => {});
      }

      if (deps.writeAudit) {
        await deps.writeAudit(pool, req, d.publish ? 'practice_chapter_published' : 'practice_chapter_unpublished', 'questions', null, {
          exam_name: d.exam_name,
          subject_name: d.subject_name,
          chapter_name: d.chapter_name,
          updated: upd.rowCount || 0,
        });
      }

      res.json({ ok: true, updated: upd.rowCount || 0 });
    })
  );

  apiApp.post(
    '/api/practice/admin/publish-all',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        approve_pending: z.boolean().optional().default(false),
        institute_ids: z.array(z.string().uuid()).optional(),
        course_ids: z.array(z.string().uuid()).optional(),
        batch_ids: z.array(z.string().uuid()).optional(),
        class_standards: z.array(z.string().max(40)).optional(),
      });
      const parsed = schema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid publish scope settings.' });
        return;
      }
      const d = parsed.data;
      if (d.institute_ids && d.institute_ids.some((id) => !canAccessInstitute(req.user!, id))) {
        res.status(403).json({ error: 'Unauthorized institute visibility scope.' });
        return;
      }

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const sets: string[] = [
        `practice_published = true`,
        `practice_published_at = COALESCE(practice_published_at, now())`,
        `updated_at = now()`,
      ];
      const params: unknown[] = [PRACTICE_ALLOWED_TYPES];
      const conds: string[] = [
        `q.source_bank_question_id IS NULL`,
        `COALESCE(q.is_archived, false) = false`,
        `COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($1::text[])`,
        d.approve_pending ? `q.approval_status IN ('approved','pending_review','draft')` : `q.approval_status = 'approved'`,
      ];

      if (d.approve_pending) {
        sets.push(
          `approval_status = 'approved'`,
          `verification_status = 'verified'`
        );
      }
      if (req.user!.role !== 'superadmin' && req.user!.institute_ids.length > 0) {
        params.push(req.user!.institute_ids);
        conds.push(`(q.institute_id IS NULL OR q.institute_id = ANY($${params.length}::uuid[]))`);
      }
      if (d.institute_ids !== undefined) {
        params.push(d.institute_ids);
        sets.push(`practice_institute_ids = $${params.length}::uuid[]`);
      }
      if (d.course_ids !== undefined) {
        params.push(d.course_ids);
        sets.push(`practice_course_ids = $${params.length}::uuid[]`);
      }
      if (d.batch_ids !== undefined) {
        params.push(d.batch_ids);
        sets.push(`practice_batch_ids = $${params.length}::uuid[]`);
      }
      if (d.class_standards !== undefined) {
        params.push(d.class_standards);
        sets.push(`practice_class_standards = $${params.length}::text[]`);
      }

      const upd = await pool.query(
        `UPDATE public.questions q SET ${sets.join(', ')} WHERE ${conds.join(' AND ')}`,
        params
      );

      if ((upd.rowCount || 0) > 0) {
        await syncQuestionBankChapterLinks(pool).catch(() => {});
      }

      if (deps.writeAudit) {
        await deps.writeAudit(pool, req, 'practice_publish_all', 'questions', null, {
          updated: upd.rowCount || 0,
          approve_pending: d.approve_pending,
        });
      }

      res.json({ ok: true, updated: upd.rowCount || 0 });
    })
  );

  apiApp.post(
    '/api/practice/admin/visibility',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        id: z.string().uuid().optional(),
        institute_id: z.string().uuid().nullable().optional(),
        exam_name: z.string().min(1).max(120),
        subject_name: z.string().max(120).nullable().optional(),
        course_id: z.string().uuid().nullable().optional(),
        class_standard: z.string().max(40).nullable().optional(),
        batch_id: z.string().uuid().nullable().optional(),
        is_enabled: z.boolean().default(true),
        default_duration_minutes: z.coerce.number().int().min(1).max(300).nullable().optional(),
        negative_marking_enabled: z.boolean().default(false),
        negative_marks_per_wrong: z.coerce.number().min(0).max(20).default(0),
        show_pass_fail: z.boolean().default(false),
        passing_percentage: z.coerce.number().min(0).max(100).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid visibility rule settings.' });
        return;
      }
      const d = parsed.data;
      if (d.institute_id && !canAccessInstitute(req.user!, d.institute_id)) {
        res.status(403).json({ error: 'Unauthorized institute scope.' });
        return;
      }

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      if (d.id) {
        const upd = await pool.query(
          `UPDATE public.practice_visibility_rules
           SET institute_id = $1, exam_name = $2, subject_name = $3, course_id = $4,
               class_standard = $5, batch_id = $6, is_enabled = $7,
               default_duration_minutes = $8, negative_marking_enabled = $9,
               negative_marks_per_wrong = $10, show_pass_fail = $11, passing_percentage = $12,
               updated_by_account_id = $13, updated_at = now()
           WHERE id = $14
           RETURNING *`,
          [
            d.institute_id || null,
            d.exam_name.trim(),
            d.subject_name?.trim() || null,
            d.course_id || null,
            d.class_standard?.trim() || null,
            d.batch_id || null,
            d.is_enabled,
            d.default_duration_minutes ?? null,
            d.negative_marking_enabled,
            d.negative_marking_enabled ? d.negative_marks_per_wrong : 0,
            d.show_pass_fail,
            d.show_pass_fail ? d.passing_percentage ?? 40 : null,
            req.user!.id,
            d.id,
          ]
        );
        res.json({ rule: upd.rows[0] });
        return;
      }

      const ins = await pool.query(
        `INSERT INTO public.practice_visibility_rules (
           institute_id, exam_name, subject_name, course_id, class_standard, batch_id,
           is_enabled, default_duration_minutes, negative_marking_enabled,
           negative_marks_per_wrong, show_pass_fail, passing_percentage, updated_by_account_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING *`,
        [
          d.institute_id || null,
          d.exam_name.trim(),
          d.subject_name?.trim() || null,
          d.course_id || null,
          d.class_standard?.trim() || null,
          d.batch_id || null,
          d.is_enabled,
          d.default_duration_minutes ?? null,
          d.negative_marking_enabled,
          d.negative_marking_enabled ? d.negative_marks_per_wrong : 0,
          d.show_pass_fail,
          d.show_pass_fail ? d.passing_percentage ?? 40 : null,
          req.user!.id,
        ]
      );
      res.status(201).json({ rule: ins.rows[0] });
    })
  );

  apiApp.delete(
    '/api/practice/admin/visibility/:id',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid rule ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      await pool.query(`DELETE FROM public.practice_visibility_rules WHERE id = $1`, [req.params.id]);
      res.json({ ok: true });
    })
  );
}
