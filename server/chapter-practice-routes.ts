import type { Express, RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AppRole, AuthUser } from '../src/types/erp.js';
import { ensureExamsTestsSchema } from './exams-schema.js';
import { getQuizSchemaInfo } from './quiz-schema.js';
import { getQuestionFkColumns, syncQuestionBankChapterLinks } from './chapter-link.js';
import { ensureMhtCet2026PcmBankImported } from './mhtcet-pcm-2026-importer.js';
import { ensureMhtCet2026PcbBankImported } from './mhtcet-pcb-2026-importer.js';
import { getServerCache, setServerCache } from './perf-indexes.js';

export interface ChapterPracticeDeps {
  requirePool: () => Pool;
  requireAuth: RequestHandler;
  requireRole: (...roles: AppRole[]) => RequestHandler;
  isValidUuid: (value: string) => boolean;
  asyncHandler: (fn: (req: any, res: any) => Promise<void>) => RequestHandler;
  writeAudit?: (
    pool: Pool,
    req: any,
    action: string,
    entity: string,
    entityId: string | null,
    details?: Record<string, unknown>
  ) => Promise<void>;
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

interface AnswerEntry {
  selected_option_ids: string[];
  text_answer: string | null;
  is_marked_for_review: boolean;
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

function norm(val: unknown): string {
  return String(val ?? '').trim().toLowerCase();
}

function pickDifficulty(row: Record<string, unknown>): 'easy' | 'medium' | 'hard' {
  const d = norm(row.difficulty || row.difficulty_label || 'medium');
  if (d === 'easy' || d === 'hard') return d;
  return 'medium';
}

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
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

async function resolveStudentScope(pool: Pool, user: AuthUser): Promise<StudentScope | null> {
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
     WHERE s.id = $1
     LIMIT 1`,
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
  const duration =
    rule?.default_duration_minutes && Number(rule.default_duration_minutes) > 0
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

export function registerChapterPracticeRoutes(apiApp: Express, deps: ChapterPracticeDeps): void {
  const { requirePool, requireAuth, requireRole, isValidUuid, asyncHandler } = deps;

  async function buildReviewPayload(db: Pool | PoolClient, att: Record<string, any>) {
    const qCols = await getQuizSchemaInfo(requirePool());
    const qIds: string[] = Array.isArray(att.question_ids_json) ? att.question_ids_json.map(String) : [];
    if (qIds.length === 0) return [];

    const [qsRes, optsRes, keysRes, assetsRes] = await Promise.all([
      db.query(
        `SELECT id, ${qCols.textCol} AS stem, question_type, difficulty, difficulty_label, marks, explanation, correct_answer_text, has_diagram
         FROM public.questions
         WHERE id = ANY($1::uuid[])`,
        [qIds]
      ),
      db.query(
        `SELECT id, question_id, option_label AS label, option_text AS text
         FROM public.question_options
         WHERE question_id = ANY($1::uuid[])
         ORDER BY "${qCols.orderCol}" ASC`,
        [qIds]
      ),
      db.query(
        `SELECT question_id, option_id
         FROM public.answer_keys
         WHERE question_id = ANY($1::uuid[])`,
        [qIds]
      ),
      db.query(
        `SELECT id, question_id, option_id, caption, asset_type
         FROM public.question_assets
         WHERE question_id = ANY($1::uuid[])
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
        const validQOptIds = new Set((optsByQ.get(qid) || []).map((o) => o.id));
        const selIds = (entry?.selected_option_ids || []).filter((oid) => validQOptIds.has(oid));
        const txtAns = (entry?.text_answer || '').trim();
        const correctIds = [...new Set(keysByQ.get(qid) || [])].sort();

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

  function serializeResultSummary(att: Record<string, any>, overrides?: { total_questions?: number }) {
    return {
      attempt_id: String(att.id),
      chapter_id: att.chapter_id ? String(att.chapter_id) : null,
      subject_id: att.subject_id ? String(att.subject_id) : null,
      exam_name: String(att.exam_name || ''),
      subject_name: String(att.subject_name || ''),
      chapter_name: String(att.chapter_name || ''),
      difficulty: String(att.difficulty || 'mixed'),
      total_questions: overrides?.total_questions ?? Number(att.total_questions || 0),
      answered_count: Number(att.answered_count || 0),
      correct_count: Number(att.correct_count || 0),
      incorrect_count: Number(att.incorrect_count || 0),
      unanswered_count: Number(att.unanswered_count || 0),
      marks_obtained: Number(att.marks_obtained || 0),
      total_marks: Number(att.total_marks || 0),
      percentage: Number(att.percentage || 0),
      accuracy: Number(att.accuracy || 0),
      time_taken_seconds: Number(att.time_taken_seconds || 0),
      is_timed: Boolean(att.is_timed),
      negative_marking_enabled: Boolean(att.negative_marking_enabled),
      negative_marks_per_wrong: Number(att.negative_marks_per_wrong || 0),
      show_pass_fail: Boolean(att.show_pass_fail),
      passing_percentage: att.passing_percentage != null ? Number(att.passing_percentage) : null,
      passed: att.passed,
      submitted_at: att.submitted_at,
    };
  }

  // -------------------------------------------------------------------------
  // 1. STUDENT CHAPTER PRACTICE CATALOG (Exam -> Subject -> Chapter via FKs)
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/chapter-practice/catalog',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      interface BaseCatalogSnapshot {
        questions: Array<Record<string, any>>;
        rules: VisibilityRuleRow[];
      }
      const SNAPSHOT_CACHE_KEY = 'chapter_practice:base_snapshot_v1';
      let snapshot = getServerCache<BaseCatalogSnapshot>(SNAPSHOT_CACHE_KEY);
      if (!snapshot) {
        await ensureExamsTestsSchema(pool);
        await ensureMhtCet2026PcmBankImported(pool).catch(() => {});
        await ensureMhtCet2026PcbBankImported(pool).catch(() => {});
        await syncQuestionBankChapterLinks(pool).catch(() => {});
      }

      const scope = await resolveStudentScope(pool, req.user!);
      if (!scope) {
        res.status(400).json({ error: 'Student enrollment profile not found.' });
        return;
      }

      const basePromise = snapshot
        ? Promise.resolve(snapshot)
        : (async () => {
            const fkCols = await getQuestionFkColumns(pool);
            const courseSelect = fkCols.hasCourseId ? 'q.course_id' : 'NULL::uuid AS course_id';
            const subjectSelect = fkCols.hasSubjectId ? 'q.subject_id' : 'c.subject_id AS subject_id';
            const resolvedCourseExpr = fkCols.hasCourseId ? 'COALESCE(q.course_id, s.course_id)' : 's.course_id';
            const [qRes, rRes] = await Promise.all([
              pool.query(
                `SELECT q.id,
                        q.chapter_id,
                        ${subjectSelect},
                        ${courseSelect},
                        q.difficulty,
                        q.difficulty_label,
                        q.practice_institute_ids,
                        q.practice_course_ids,
                        q.practice_batch_ids,
                        q.practice_class_standards,
                        COALESCE(NULLIF(trim(q.exam_name), ''), NULLIF(trim(cr.exam_target), ''), NULLIF(trim(cr.name), ''), 'General') AS exam_name,
                        c.name AS chapter_name,
                        c.chapter_number,
                        s.id AS joined_subject_id,
                        s.name AS subject_name,
                        ${resolvedCourseExpr} AS resolved_course_id
                 FROM public.questions q
                 INNER JOIN public.chapters c ON c.id = q.chapter_id
                 INNER JOIN public.subjects s ON s.id = c.subject_id
                 LEFT JOIN public.courses cr ON cr.id = ${resolvedCourseExpr}
                 WHERE q.source_bank_question_id IS NULL
                   AND COALESCE(q.is_archived, false) = false
                   AND q.approval_status = 'approved'
                   AND COALESCE(q.practice_published, false) = true
                   AND COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($1::text[])`,
                [PRACTICE_ALLOWED_TYPES]
              ),
              pool.query(`SELECT * FROM public.practice_visibility_rules`),
            ]);
            const fresh: BaseCatalogSnapshot = {
              questions: qRes.rows,
              rules: rRes.rows as VisibilityRuleRow[],
            };
            setServerCache(SNAPSHOT_CACHE_KEY, fresh, 45_000);
            return fresh;
          })();

      const [baseSnapshot, histRes, bestRes] = await Promise.all([
        basePromise,
        pool.query(
          `SELECT question_id
           FROM public.student_practice_question_history
           WHERE student_id = $1`,
          [scope.studentId]
        ),
        pool.query(
          `SELECT chapter_id,
                  exam_name,
                  subject_name,
                  chapter_name,
                  count(*)::int AS attempts_count,
                  max(percentage)::numeric AS best_score_pct
           FROM public.student_practice_attempts
           WHERE student_id = $1 AND status = 'submitted'
           GROUP BY chapter_id, exam_name, subject_name, chapter_name`,
          [scope.studentId]
        ),
      ]);

      const questionsRes = { rows: baseSnapshot.questions };
      const rules = baseSnapshot.rules;
      const attemptedSet = new Set(histRes.rows.map((r) => String(r.question_id)));

      const bestByChapterId = new Map<string, { attempts_count: number; best_score_pct: number }>();
      const bestByName = new Map<string, { attempts_count: number; best_score_pct: number }>();
      for (const b of bestRes.rows) {
        const count = Number(b.attempts_count || 0);
        const pct = Number(b.best_score_pct || 0);
        if (b.chapter_id) {
          const cid = String(b.chapter_id);
          const prev = bestByChapterId.get(cid);
          bestByChapterId.set(cid, {
            attempts_count: (prev?.attempts_count || 0) + count,
            best_score_pct: prev ? Math.max(prev.best_score_pct, pct) : pct,
          });
        }
        const key = `${norm(b.exam_name)}||${norm(b.subject_name)}||${norm(b.chapter_name)}`;
        const prevName = bestByName.get(key);
        bestByName.set(key, {
          attempts_count: (prevName?.attempts_count || 0) + count,
          best_score_pct: prevName ? Math.max(prevName.best_score_pct, pct) : pct,
        });
      }

      interface ChapterBucket {
        exam_id: string;
        exam_name: string;
        subject_id: string;
        subject_name: string;
        chapter_id: string;
        chapter_name: string;
        chapter_number: number | null;
        available_count: number;
        easy_count: number;
        medium_count: number;
        hard_count: number;
        attempted_count: number;
        unanswered_count: number;
        attempts_count: number;
        best_score_pct: number | null;
        policy: ReturnType<typeof derivePolicy>;
      }
      interface SubjectBucket {
        exam_id: string;
        exam_name: string;
        subject_id: string;
        subject_name: string;
        total_questions: number;
        chapters: Map<string, ChapterBucket>;
      }
      interface ExamBucket {
        exam_id: string;
        exam_name: string;
        total_questions: number;
        subjects: Map<string, SubjectBucket>;
      }

      const examMap = new Map<string, ExamBucket>();
      const seenQ = new Set<string>();

      for (const q of questionsRes.rows) {
        const qid = String(q.id);
        if (seenQ.has(qid)) continue;
        seenQ.add(qid);

        if (!isQuestionVisibleToStudent(q, scope)) continue;

        const examName = String(q.exam_name || 'General').trim() || 'General';
        const subjectName = String(q.subject_name || 'General').trim() || 'General';
        const chapterName = String(q.chapter_name || 'General').trim() || 'General';
        const chapterId = String(q.chapter_id);
        const subjectId = String(q.joined_subject_id || q.subject_id);
        const examId = q.resolved_course_id ? String(q.resolved_course_id) : `exam:${norm(examName)}`;

        const rule = findBestMatchingRule(rules, examName, subjectName, scope);
        const policy = derivePolicy(rule);
        if (!policy.is_enabled) continue;

        const examKey = norm(examName);
        let examBucket = examMap.get(examKey);
        if (!examBucket) {
          examBucket = {
            exam_id: examId,
            exam_name: examName,
            total_questions: 0,
            subjects: new Map(),
          };
          examMap.set(examKey, examBucket);
        }
        examBucket.total_questions++;

        const subjKey = subjectId;
        let subjBucket = examBucket.subjects.get(subjKey);
        if (!subjBucket) {
          subjBucket = {
            exam_id: examBucket.exam_id,
            exam_name: examBucket.exam_name,
            subject_id: subjectId,
            subject_name: subjectName,
            total_questions: 0,
            chapters: new Map(),
          };
          examBucket.subjects.set(subjKey, subjBucket);
        }
        subjBucket.total_questions++;

        let chBucket = subjBucket.chapters.get(chapterId);
        if (!chBucket) {
          const hist =
            bestByChapterId.get(chapterId) ||
            bestByName.get(`${examKey}||${norm(subjectName)}||${norm(chapterName)}`);
          chBucket = {
            exam_id: examBucket.exam_id,
            exam_name: examBucket.exam_name,
            subject_id: subjBucket.subject_id,
            subject_name: subjBucket.subject_name,
            chapter_id: chapterId,
            chapter_name: chapterName,
            chapter_number: q.chapter_number != null ? Number(q.chapter_number) : null,
            available_count: 0,
            easy_count: 0,
            medium_count: 0,
            hard_count: 0,
            attempted_count: 0,
            unanswered_count: 0,
            attempts_count: hist?.attempts_count || 0,
            best_score_pct: hist ? hist.best_score_pct : null,
            policy,
          };
          subjBucket.chapters.set(chapterId, chBucket);
        }

        chBucket.available_count++;
        const diff = pickDifficulty(q);
        if (diff === 'easy') chBucket.easy_count++;
        else if (diff === 'hard') chBucket.hard_count++;
        else chBucket.medium_count++;

        if (attemptedSet.has(qid)) chBucket.attempted_count++;
        else chBucket.unanswered_count++;
      }

      const prefSet = new Set(scope.examPreferences.map((p) => norm(p)));
      const exams = Array.from(examMap.values())
        .sort((a, b) => {
          const aPref = prefSet.has(norm(a.exam_name)) ? 1 : 0;
          const bPref = prefSet.has(norm(b.exam_name)) ? 1 : 0;
          if (aPref !== bPref) return bPref - aPref;
          return a.exam_name.localeCompare(b.exam_name);
        })
        .map((ex) => ({
          exam_id: ex.exam_id,
          exam_name: ex.exam_name,
          is_preferred: prefSet.has(norm(ex.exam_name)),
          total_questions: ex.total_questions,
          subjects: Array.from(ex.subjects.values())
            .sort((a, b) => a.subject_name.localeCompare(b.subject_name))
            .map((sub) => ({
              subject_id: sub.subject_id,
              subject_name: sub.subject_name,
              total_questions: sub.total_questions,
              chapters: Array.from(sub.chapters.values()).sort((a, b) => {
                const an = a.chapter_number ?? Number.MAX_SAFE_INTEGER;
                const bn = b.chapter_number ?? Number.MAX_SAFE_INTEGER;
                if (an !== bn) return an - bn;
                return a.chapter_name.localeCompare(b.chapter_name);
              }),
            })),
        }));

      const totalPublishedQuestions = exams.reduce((sum, e) => sum + e.total_questions, 0);

      res.json({
        student_scope: {
          class_standard: scope.classStandard,
          exam_preferences: scope.examPreferences,
        },
        total_published_questions: totalPublishedQuestions,
        exams,
      });
    })
  );

  // -------------------------------------------------------------------------
  // 2. START CHAPTER PRACTICE (Requires ONLY { chapter_id })
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/chapter-practice/start',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      const parsed = z
        .object({
          chapter_id: z.string().uuid('Valid chapter_id UUID is required.'),
        })
        .safeParse(req.body || {});

      if (!parsed.success) {
        res.status(400).json({ error: 'Valid chapter_id is required to start practice.' });
        return;
      }

      const chapterId = parsed.data.chapter_id.trim();
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const scope = await resolveStudentScope(pool, req.user!);
      if (!scope) {
        res.status(400).json({ error: 'Only enrolled student accounts can start practice.' });
        return;
      }

      // Ensure any recently approved/imported questions are linked via chapter_id FK
      await ensureMhtCet2026PcmBankImported(pool).catch(() => {});
      await ensureMhtCet2026PcbBankImported(pool).catch(() => {});
      await syncQuestionBankChapterLinks(pool).catch(() => {});

      const chRes = await pool.query(
        `SELECT c.id AS chapter_id,
                c.name AS chapter_name,
                c.chapter_number,
                s.id AS subject_id,
                s.name AS subject_name,
                cr.id AS course_id,
                COALESCE(NULLIF(trim(cr.exam_target), ''), NULLIF(trim(cr.name), ''), 'General') AS course_exam_name
         FROM public.chapters c
         INNER JOIN public.subjects s ON s.id = c.subject_id
         LEFT JOIN public.courses cr ON cr.id = s.course_id
         WHERE c.id = $1
         LIMIT 1`,
        [chapterId]
      );

      const chMeta = chRes.rows[0];
      if (!chMeta) {
        res.status(404).json({ error: 'Selected chapter was not found.', available_count: 0 });
        return;
      }

      const [qRes, rulesRes] = await Promise.all([
        pool.query(
          `SELECT q.id,
                  q.${qCols.textCol} AS stem,
                  q.question_type,
                  q.difficulty,
                  q.difficulty_label,
                  q.marks,
                  q.has_diagram,
                  q.exam_name,
                  q.practice_institute_ids,
                  q.practice_course_ids,
                  q.practice_batch_ids,
                  q.practice_class_standards
           FROM public.questions q
           WHERE q.chapter_id = $1
             AND q.source_bank_question_id IS NULL
             AND COALESCE(q.is_archived, false) = false
             AND q.approval_status = 'approved'
             AND COALESCE(q.practice_published, false) = true
             AND COALESCE(NULLIF(trim(q.question_type::text), ''), 'single_mcq') = ANY($2::text[])`,
          [chapterId, PRACTICE_ALLOWED_TYPES]
        ),
        pool.query(`SELECT * FROM public.practice_visibility_rules`),
      ]);

      const rawExamName = String(
        qRes.rows.find((r) => String(r.exam_name || '').trim())?.exam_name || chMeta.course_exam_name || 'General'
      ).trim();
      const subjectName = String(chMeta.subject_name || 'General').trim();
      const chapterName = String(chMeta.chapter_name || 'General').trim();

      const rule = findBestMatchingRule(rulesRes.rows as VisibilityRuleRow[], rawExamName, subjectName, scope);
      const policy = derivePolicy(rule);
      if (!policy.is_enabled) {
        res.status(403).json({
          error: 'Practice for this exam/subject is currently disabled by your institute.',
        });
        return;
      }

      if (qRes.rows.length === 0) {
        res.status(409).json({
          error: `No published practice questions are available in "${chapterName}" yet.`,
          empty_chapter: true,
          available_count: 0,
          chapter_id: chapterId,
          chapter_name: chapterName,
        });
        return;
      }

      const visibleRows = qRes.rows.filter((q) => isQuestionVisibleToStudent(q, scope));
      if (visibleRows.length === 0) {
        res.status(403).json({
          error: 'You do not have access to practice questions in this chapter for your current institute, course, or batch.',
        });
        return;
      }

      // Deduplicate defensively and include ALL eligible published questions for this chapter
      const seen = new Set<string>();
      const uniqueRows = visibleRows.filter((q) => {
        const id = String(q.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });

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

      const optsByQ = new Map<
        string,
        Array<{ id: string; label: string; text: string; assets: Array<{ id: string; url: string; caption: string | null }> }>
      >();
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

      const totalMarks = Math.round(selected.reduce((sum, q) => sum + Number(q.marks || 1), 0) * 100) / 100;
      const startedAt = new Date();
      const deadlineAt =
        policy.is_timed && policy.duration_minutes
          ? new Date(startedAt.getTime() + policy.duration_minutes * 60 * 1000)
          : null;

      const ins = await pool.query(
        `INSERT INTO public.student_practice_attempts (
           student_id, institute_id, exam_name, subject_name, subject_id, chapter_name, chapter_id,
           difficulty, practice_mode, question_ids_json, option_orders_json, answers_json,
           total_questions, total_marks, is_timed, duration_minutes,
           negative_marking_enabled, negative_marks_per_wrong, show_pass_fail, passing_percentage,
           status, started_at, server_deadline_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'mixed','all',$8::jsonb,$9::jsonb,'{}'::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,'in_progress',$18,$19)
         RETURNING id, started_at, server_deadline_at`,
        [
          scope.studentId,
          scope.instituteId,
          rawExamName,
          subjectName,
          String(chMeta.subject_id),
          chapterName,
          chapterId,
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
        attempt_id: String(ins.rows[0].id),
        exam_id: chMeta.course_id ? String(chMeta.course_id) : null,
        exam_name: rawExamName,
        subject_id: String(chMeta.subject_id),
        subject_name: subjectName,
        chapter_id: chapterId,
        chapter_name: chapterName,
        difficulty: 'mixed',
        practice_mode: 'all',
        total_questions: selected.length,
        available_count: uniqueRows.length,
        total_marks: totalMarks,
        is_timed: policy.is_timed,
        duration_minutes: policy.duration_minutes,
        negative_marking_enabled: policy.negative_marking_enabled,
        negative_marks_per_wrong: policy.negative_marks_per_wrong,
        show_pass_fail: policy.show_pass_fail,
        started_at: new Date(ins.rows[0].started_at).toISOString(),
        server_deadline_at: ins.rows[0].server_deadline_at
          ? new Date(ins.rows[0].server_deadline_at).toISOString()
          : null,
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
  // 3. RESUME IN-PROGRESS ATTEMPT (NO answer keys or explanations exposed)
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/chapter-practice/attempts/:attemptId',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid practice attempt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const qCols = await getQuizSchemaInfo(pool);

      const attRes = await pool.query(`SELECT * FROM public.student_practice_attempts WHERE id = $1`, [
        req.params.attemptId,
      ]);
      const att = attRes.rows[0];
      if (!att) {
        res.status(404).json({ error: 'Practice attempt not found.' });
        return;
      }
      if (String(att.student_id) !== String(req.user!.student_id)) {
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
           FROM public.questions
           WHERE id = ANY($1::uuid[])`,
          [qIds]
        ),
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

      const qMap = new Map(qsRes.rows.map((q) => [String(q.id), q]));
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

      const optsByQ = new Map<
        string,
        Array<{ id: string; label: string; text: string; assets: Array<{ id: string; url: string; caption: string | null }> }>
      >();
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
        attempt_id: String(att.id),
        chapter_id: att.chapter_id ? String(att.chapter_id) : null,
        subject_id: att.subject_id ? String(att.subject_id) : null,
        exam_name: String(att.exam_name),
        subject_name: String(att.subject_name),
        chapter_name: String(att.chapter_name),
        difficulty: String(att.difficulty),
        practice_mode: String(att.practice_mode),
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
  // 4. AUTOSAVE ANSWER
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/chapter-practice/attempts/:attemptId/answer',
    requireAuth,
    requireRole('student'),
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
          `SELECT id, student_id, status, question_ids_json, answers_json
           FROM public.student_practice_attempts
           WHERE id = $1
           FOR UPDATE`,
          [req.params.attemptId]
        );
        const att = attRes.rows[0];
        if (!att) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Practice attempt not found.' });
          return;
        }
        if (String(att.student_id) !== String(req.user!.student_id)) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'Unauthorized attempt access.' });
          return;
        }
        if (att.status !== 'in_progress') {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'This practice attempt has already been submitted.' });
          return;
        }

        const qIdStr = String(question_id);
        const qSet = new Set<string>(Array.isArray(att.question_ids_json) ? att.question_ids_json.map(String) : []);
        if (!qSet.has(qIdStr)) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'Question does not belong to this practice attempt.' });
          return;
        }

        const rawOptionIds = Array.isArray(selected_option_ids)
          ? [...new Set(selected_option_ids.map(String).filter(isValidUuid))]
          : [];
        let validatedOptionIds: string[] = [];
        if (rawOptionIds.length > 0) {
          const optRes = await client.query(
            `SELECT id
             FROM public.question_options
             WHERE question_id = $1 AND id = ANY($2::uuid[])`,
            [qIdStr, rawOptionIds]
          );
          if (optRes.rows.length !== rawOptionIds.length) {
            await client.query('ROLLBACK');
            res.status(400).json({ error: 'Selected option does not belong to this question.' });
            return;
          }
          validatedOptionIds = optRes.rows.map((r) => String(r.id));
        }

        const map = normalizeAnswersMap(att.answers_json);
        map[qIdStr] = {
          selected_option_ids: validatedOptionIds,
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

  // -------------------------------------------------------------------------
  // 5. SUBMIT ATTEMPT (Server-side scoring, idempotent, saves history)
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/chapter-practice/attempts/:attemptId/submit',
    requireAuth,
    requireRole('student'),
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
          `SELECT *
           FROM public.student_practice_attempts
           WHERE id = $1
           FOR UPDATE`,
          [req.params.attemptId]
        );
        const att = attRes.rows[0];
        if (!att) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Practice attempt not found.' });
          return;
        }
        if (String(att.student_id) !== String(req.user!.student_id)) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'Unauthorized attempt access.' });
          return;
        }

        if (att.status === 'submitted') {
          const review = await buildReviewPayload(client, att);
          await client.query('COMMIT');
          res.json({
            duplicate_prevented: true,
            result: serializeResultSummary(att),
            review,
          });
          return;
        }

        const qSet = new Set<string>(Array.isArray(att.question_ids_json) ? att.question_ids_json.map(String) : []);
        const ansMap = normalizeAnswersMap(att.answers_json);
        const pending = Array.isArray(req.body?.pending_answers) ? req.body.pending_answers.slice(0, 300) : [];
        for (const p of pending) {
          if (!p || typeof p !== 'object') continue;
          const qid = String(p.question_id || '');
          if (!qSet.has(qid)) continue;
          ansMap[qid] = {
            selected_option_ids: Array.isArray(p.selected_option_ids)
              ? p.selected_option_ids.map(String).filter(isValidUuid)
              : [],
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

        const updRes = await client.query(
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
           WHERE id = $12
           RETURNING *`,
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
          result: serializeResultSummary(updRes.rows[0], { total_questions: review.length }),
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
  // 6. PRACTICE HISTORY & SUBMITTED REVIEW
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/chapter-practice/history',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const studentId = req.user!.student_id;
      if (!studentId) {
        res.status(400).json({ error: 'Student account required.' });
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
          `SELECT chapter_id, exam_name, subject_name, chapter_name, max(percentage)::numeric AS best_pct
           FROM public.student_practice_attempts
           WHERE student_id = $1 AND status = 'submitted'
           GROUP BY chapter_id, exam_name, subject_name, chapter_name`,
          [studentId]
        ),
      ]);

      const bestById = new Map<string, number>();
      const bestByName = new Map<string, number>();
      for (const b of bestRes.rows) {
        const pct = Number(b.best_pct || 0);
        if (b.chapter_id) {
          const cid = String(b.chapter_id);
          bestById.set(cid, Math.max(bestById.get(cid) ?? 0, pct));
        }
        const key = `${norm(b.exam_name)}||${norm(b.subject_name)}||${norm(b.chapter_name)}`;
        bestByName.set(key, Math.max(bestByName.get(key) ?? 0, pct));
      }

      res.json({
        items: histRes.rows.map((r) => ({
          id: String(r.id),
          exam_name: String(r.exam_name),
          subject_name: String(r.subject_name),
          subject_id: r.subject_id ? String(r.subject_id) : null,
          chapter_name: String(r.chapter_name),
          chapter_id: r.chapter_id ? String(r.chapter_id) : null,
          difficulty: String(r.difficulty),
          practice_mode: String(r.practice_mode),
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
          best_score_pct:
            (r.chapter_id ? bestById.get(String(r.chapter_id)) : undefined) ??
            bestByName.get(`${norm(r.exam_name)}||${norm(r.subject_name)}||${norm(r.chapter_name)}`) ??
            Number(r.percentage),
          submitted_at: r.submitted_at,
        })),
      });
    })
  );

  apiApp.get(
    '/api/chapter-practice/attempts/:attemptId/review',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid practice attempt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);
      const attRes = await pool.query(`SELECT * FROM public.student_practice_attempts WHERE id = $1`, [
        req.params.attemptId,
      ]);
      const att = attRes.rows[0];
      if (!att) {
        res.status(404).json({ error: 'Practice attempt not found.' });
        return;
      }
      if (String(att.student_id) !== String(req.user!.student_id)) {
        res.status(403).json({ error: 'Unauthorized attempt access.' });
        return;
      }
      if (att.status !== 'submitted') {
        res.status(403).json({ error: 'Answer review is locked until the practice quiz is submitted.' });
        return;
      }

      const review = await buildReviewPayload(pool, att);
      res.json({
        result: serializeResultSummary(att),
        review,
      });
    })
  );
}
