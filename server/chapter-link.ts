import crypto from 'crypto';
import type { Pool, PoolClient } from 'pg';

export interface ResolvedChapterHierarchy {
  courseId: string;
  subjectId: string;
  chapterId: string;
  examName: string;
  subjectName: string;
  chapterName: string;
  chapterNumber: number;
}

export interface ChapterHierarchyInput {
  examName?: string | null;
  subjectName?: string | null;
  chapterName?: string | null;
  chapterNumber?: number | null;
  standard?: string | null;
  courseId?: string | null;
  subjectId?: string | null;
  chapterId?: string | null;
}

type DbLike = Pool | PoolClient;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(val: unknown): val is string {
  return typeof val === 'string' && UUID_RE.test(val.trim());
}

function cleanLabel(val: unknown, fallback: string): string {
  const s = String(val ?? '').replace(/\s+/g, ' ').trim();
  return s || fallback;
}

function normKey(val: unknown): string {
  return String(val ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeClassLevel(standard: unknown): string | null {
  const raw = String(standard ?? '').trim();
  if (!raw) return null;
  if (raw === '11' || /class\s*11/i.test(raw)) return 'Class 11';
  if (raw === '12' || /class\s*12/i.test(raw)) return 'Class 12';
  return raw;
}

interface QuestionFkColumns {
  hasCourseId: boolean;
  hasSubjectId: boolean;
  hasChapterId: boolean;
  hasExamCategory: boolean;
}

let cachedFkCols: QuestionFkColumns | null = null;
let syncInFlight: Promise<number> | null = null;
let lastSyncCompletedAt = 0;
const SYNC_TTL_MS = 5 * 60 * 1000;

export function invalidateChapterLinkSync(): void {
  lastSyncCompletedAt = 0;
}

export async function getQuestionFkColumns(db: DbLike): Promise<QuestionFkColumns> {
  if (cachedFkCols) return cachedFkCols;
  const res = await db.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'questions'
       AND column_name IN ('course_id', 'subject_id', 'chapter_id', 'exam_category')`
  );
  const cols = new Set(res.rows.map((r) => String(r.column_name)));
  cachedFkCols = {
    hasCourseId: cols.has('course_id'),
    hasSubjectId: cols.has('subject_id'),
    hasChapterId: cols.has('chapter_id'),
    hasExamCategory: cols.has('exam_category'),
  };
  return cachedFkCols;
}

export function clearChapterLinkCache(): void {
  cachedFkCols = null;
}

async function resolveOrCreateCourse(db: DbLike, examName: string, preferredCourseId?: string | null): Promise<{ id: string; examName: string }> {
  const eClean = cleanLabel(examName, 'General');
  const eNorm = normKey(eClean);

  if (isUuid(preferredCourseId)) {
    const byId = await db.query(
      `SELECT id, code, name, exam_target FROM public.courses WHERE id = $1 LIMIT 1`,
      [preferredCourseId.trim()]
    );
    const row = byId.rows[0];
    if (row) {
      const rowExam = normKey(row.exam_target || row.code || row.name);
      if (rowExam === eNorm || normKey(row.code) === eNorm || normKey(row.name) === eNorm) {
        return { id: String(row.id), examName: eClean };
      }
    }
  }

  // Exact case-insensitive match on code, exam_target, or name (preferring exact code match, then active course)
  const exact = await db.query(
    `SELECT id, code, name, exam_target
     FROM public.courses
     WHERE lower(trim(code)) = $1
        OR lower(trim(COALESCE(exam_target, ''))) = $1
        OR lower(trim(name)) = $1
     ORDER BY (lower(trim(code)) = $1) DESC,
              (lower(trim(COALESCE(exam_target, ''))) = $1) DESC,
              COALESCE(is_active, true) DESC,
              created_at ASC
     LIMIT 1`,
    [eNorm]
  );
  if (exact.rows[0]) {
    return { id: String(exact.rows[0].id), examName: eClean };
  }

  // Common alias match (e.g. "JEE" -> "JEE-MAIN")
  if (eNorm === 'jee' || eNorm === 'jee main') {
    const jee = await db.query(
      `SELECT id FROM public.courses WHERE upper(code) IN ('JEE-MAIN', 'JEE') ORDER BY created_at ASC LIMIT 1`
    );
    if (jee.rows[0]) return { id: String(jee.rows[0].id), examName: eClean };
  }

  // Deterministic safe unique code for any custom exam category added by teachers
  const slug = eClean
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18);
  const hash = crypto.createHash('sha256').update(eNorm).digest('hex').slice(0, 6).toUpperCase();
  const code = slug ? `EX-${slug}-${hash}` : `EX-${hash}`;

  const ins = await db.query(
    `INSERT INTO public.courses (code, name, exam_target, description, default_fee, is_active)
     VALUES ($1, $2, $3, $4, 0, true)
     ON CONFLICT (code) DO UPDATE SET is_active = true, updated_at = now()
     RETURNING id`,
    [code, eClean, eClean, `Question Bank course classification for ${eClean}`]
  );
  return { id: String(ins.rows[0].id), examName: eClean };
}

async function resolveOrCreateSubject(
  db: DbLike,
  courseId: string,
  subjectName: string,
  preferredSubjectId?: string | null
): Promise<{ id: string; subjectName: string }> {
  const sClean = cleanLabel(subjectName, 'General');
  const sNorm = normKey(sClean);

  if (isUuid(preferredSubjectId)) {
    const byId = await db.query(
      `SELECT id, course_id, name FROM public.subjects WHERE id = $1 LIMIT 1`,
      [preferredSubjectId.trim()]
    );
    const row = byId.rows[0];
    if (row && String(row.course_id || '') === courseId && normKey(row.name) === sNorm) {
      return { id: String(row.id), subjectName: String(row.name) };
    }
  }

  const existing = await db.query(
    `SELECT id, name
     FROM public.subjects
     WHERE course_id = $1 AND lower(trim(name)) = $2
     ORDER BY COALESCE(is_active, true) DESC, sort_order ASC, created_at ASC
     LIMIT 1`,
    [courseId, sNorm]
  );
  if (existing.rows[0]) {
    return { id: String(existing.rows[0].id), subjectName: String(existing.rows[0].name) };
  }

  // Deterministic unique subject code (subjects.code has global UNIQUE constraint)
  const slug = sClean
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 8);
  const hash = crypto.createHash('sha256').update(`${courseId}:${sNorm}`).digest('hex').slice(0, 8).toUpperCase();
  const code = `QB-${slug || 'SUB'}-${hash}`;

  const ins = await db.query(
    `INSERT INTO public.subjects (course_id, code, name, sort_order, is_active)
     VALUES ($1, $2, $3, 99, true)
     ON CONFLICT (code) DO UPDATE SET course_id = EXCLUDED.course_id, is_active = true
     RETURNING id, name`,
    [courseId, code, sClean]
  );
  return { id: String(ins.rows[0].id), subjectName: String(ins.rows[0].name) };
}

async function resolveOrCreateChapter(
  db: DbLike,
  subjectId: string,
  chapterName: string,
  preferredChapterNumber?: number | null,
  standard?: string | null,
  preferredChapterId?: string | null
): Promise<{ id: string; chapterName: string; chapterNumber: number }> {
  const cClean = cleanLabel(chapterName, 'General');
  const cNorm = normKey(cClean);

  if (isUuid(preferredChapterId)) {
    const byId = await db.query(
      `SELECT id, subject_id, name, chapter_number FROM public.chapters WHERE id = $1 LIMIT 1`,
      [preferredChapterId.trim()]
    );
    const row = byId.rows[0];
    if (row && String(row.subject_id) === subjectId && normKey(row.name) === cNorm) {
      return {
        id: String(row.id),
        chapterName: String(row.name),
        chapterNumber: Number(row.chapter_number || 1),
      };
    }
  }

  const existing = await db.query(
    `SELECT id, name, chapter_number
     FROM public.chapters
     WHERE subject_id = $1 AND lower(trim(name)) = $2
     ORDER BY chapter_number ASC, created_at ASC
     LIMIT 1`,
    [subjectId, cNorm]
  );
  if (existing.rows[0]) {
    return {
      id: String(existing.rows[0].id),
      chapterName: String(existing.rows[0].name),
      chapterNumber: Number(existing.rows[0].chapter_number || 1),
    };
  }

  const classLevel = normalizeClassLevel(standard);
  const reqNum =
    typeof preferredChapterNumber === 'number' && Number.isInteger(preferredChapterNumber) && preferredChapterNumber > 0
      ? preferredChapterNumber
      : null;

  // Respect UNIQUE (subject_id, chapter_number) safely with retry on race
  for (let attempt = 0; attempt < 4; attempt++) {
    const numsRes = await db.query(
      `SELECT chapter_number FROM public.chapters WHERE subject_id = $1 ORDER BY chapter_number ASC`,
      [subjectId]
    );
    const usedNums = new Set(numsRes.rows.map((r) => Number(r.chapter_number)));
    const maxNum = numsRes.rows.reduce((m, r) => Math.max(m, Number(r.chapter_number || 0)), 0);
    const candidateNum = reqNum && !usedNums.has(reqNum) && attempt === 0 ? reqNum : maxNum + 1 + attempt;

    try {
      const ins = await db.query(
        `INSERT INTO public.chapters (subject_id, chapter_number, name, class_level)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, chapter_number`,
        [subjectId, candidateNum, cClean, classLevel]
      );
      return {
        id: String(ins.rows[0].id),
        chapterName: String(ins.rows[0].name),
        chapterNumber: Number(ins.rows[0].chapter_number),
      };
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === '23505') {
        const recheck = await db.query(
          `SELECT id, name, chapter_number FROM public.chapters WHERE subject_id = $1 AND lower(trim(name)) = $2 LIMIT 1`,
          [subjectId, cNorm]
        );
        if (recheck.rows[0]) {
          return {
            id: String(recheck.rows[0].id),
            chapterName: String(recheck.rows[0].name),
            chapterNumber: Number(recheck.rows[0].chapter_number || 1),
          };
        }
        continue;
      }
      throw err;
    }
  }

  throw new Error(`Unable to allocate chapter record for "${cClean}".`);
}

/**
 * Resolves (and safely creates if missing) authoritative course_id, subject_id, chapter_id
 * records in public.courses -> public.subjects -> public.chapters for a Question Bank item.
 */
export async function resolveAndEnsureChapterHierarchy(
  db: DbLike,
  input: ChapterHierarchyInput
): Promise<ResolvedChapterHierarchy> {
  // Fast path: if explicit chapterId is passed and caller did not specify a conflicting chapter/subject/exam name
  if (isUuid(input.chapterId)) {
    const rowRes = await db.query(
      `SELECT c.id AS chapter_id, c.name AS chapter_name, c.chapter_number,
              s.id AS subject_id, s.name AS subject_name,
              cr.id AS course_id, COALESCE(NULLIF(trim(cr.exam_target), ''), NULLIF(trim(cr.code), ''), NULLIF(trim(cr.name), ''), 'General') AS exam_name
       FROM public.chapters c
       JOIN public.subjects s ON s.id = c.subject_id
       JOIN public.courses cr ON cr.id = s.course_id
       WHERE c.id = $1
       LIMIT 1`,
      [input.chapterId.trim()]
    );
    const row = rowRes.rows[0];
    if (row) {
      const sameChapter = !input.chapterName || normKey(input.chapterName) === normKey(row.chapter_name);
      const sameSubject = !input.subjectName || normKey(input.subjectName) === normKey(row.subject_name);
      const sameExam = !input.examName || normKey(input.examName) === normKey(row.exam_name);
      if (sameChapter && sameSubject && sameExam) {
        return {
          courseId: String(row.course_id),
          subjectId: String(row.subject_id),
          chapterId: String(row.chapter_id),
          examName: String(input.examName || row.exam_name),
          subjectName: String(row.subject_name),
          chapterName: String(row.chapter_name),
          chapterNumber: Number(row.chapter_number || 1),
        };
      }
    }
  }

  const course = await resolveOrCreateCourse(db, cleanLabel(input.examName, 'General'), input.courseId);
  const subject = await resolveOrCreateSubject(db, course.id, cleanLabel(input.subjectName, 'General'), input.subjectId);
  const chapter = await resolveOrCreateChapter(
    db,
    subject.id,
    cleanLabel(input.chapterName, 'General'),
    input.chapterNumber,
    input.standard,
    input.chapterId
  );

  return {
    courseId: course.id,
    subjectId: subject.id,
    chapterId: chapter.id,
    examName: course.examName,
    subjectName: subject.subjectName,
    chapterName: chapter.chapterName,
    chapterNumber: chapter.chapterNumber,
  };
}

/**
 * Ensures all Question Bank questions (source_bank_question_id IS NULL) are linked via
 * real foreign keys (questions.chapter_id -> chapters.id -> subjects.id -> courses.id).
 * Fast no-op (~1ms) once all existing rows are linked.
 */
export async function syncQuestionBankChapterLinks(pool: Pool, force = false): Promise<number> {
  if (syncInFlight && !force) return syncInFlight;

  const run = async (): Promise<number> => {
    const fkCols = await getQuestionFkColumns(pool);
    if (!fkCols.hasChapterId) return 0;

    const missingPredParts = ['chapter_id IS NULL'];
    if (fkCols.hasSubjectId) missingPredParts.push('subject_id IS NULL');
    if (fkCols.hasCourseId) missingPredParts.push('course_id IS NULL');
    const missingPred = missingPredParts.join(' OR ');

    // Fast path within TTL: still run a ~1ms check for any unlinked row so newly imported/edited questions are never skipped
    if (!force && lastSyncCompletedAt > 0 && Date.now() - lastSyncCompletedAt < SYNC_TTL_MS) {
      const checkRes = await pool
        .query(
          `SELECT 1 FROM public.questions
           WHERE source_bank_question_id IS NULL
             AND (${missingPred})
           LIMIT 1`
        )
        .catch(() => ({ rows: [] as unknown[] }));
      if (checkRes.rows.length === 0) return 0;
    }

    // 1. Repair any rows that already have chapter_id set so existing subject_id / course_id columns align with it
    if (fkCols.hasSubjectId || fkCols.hasCourseId) {
      const setAlign: string[] = [];
      const diffAlign: string[] = [];
      if (fkCols.hasSubjectId) {
        setAlign.push('subject_id = c.subject_id');
        diffAlign.push('q.subject_id IS DISTINCT FROM c.subject_id');
      }
      if (fkCols.hasCourseId) {
        setAlign.push('course_id = COALESCE(s.course_id, q.course_id)');
        diffAlign.push('(s.course_id IS NOT NULL AND q.course_id IS DISTINCT FROM s.course_id)');
      }
      await pool
        .query(
          `UPDATE public.questions q
           SET ${setAlign.join(', ')}
           FROM public.chapters c
           JOIN public.subjects s ON s.id = c.subject_id
           WHERE q.chapter_id = c.id
             AND q.source_bank_question_id IS NULL
             AND (${diffAlign.join(' OR ')})`
        )
        .catch((err) => {
          console.warn('[chapter-link] align warning:', err instanceof Error ? err.message : String(err));
        });
    }

    const examExpr = fkCols.hasExamCategory
      ? `COALESCE(NULLIF(trim(exam_name), ''), NULLIF(trim(exam_category), ''), 'General')`
      : `COALESCE(NULLIF(trim(exam_name), ''), 'General')`;

    // 2. Find distinct Question Bank taxonomy groups missing chapter_id (or optional subject_id / course_id)
    const missingGroups = await pool.query(
      `SELECT
         ${examExpr} AS eff_exam,
         COALESCE(NULLIF(trim(subject_name), ''), 'General') AS eff_subject,
         COALESCE(NULLIF(trim(chapter_name), ''), 'General') AS eff_chapter,
         MIN(chapter_number) FILTER (WHERE chapter_number IS NOT NULL AND chapter_number > 0) AS chap_num,
         MIN(NULLIF(trim(standard), '')) AS std_val,
         COUNT(*)::int AS cnt
       FROM public.questions
       WHERE source_bank_question_id IS NULL
         AND (${missingPred})
       GROUP BY 1, 2, 3`
    );

    if (missingGroups.rows.length === 0) return 0;

    let totalUpdated = 0;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const g of missingGroups.rows) {
        const examName = String(g.eff_exam || 'General');
        const subjectName = String(g.eff_subject || 'General');
        const chapterName = String(g.eff_chapter || 'General');
        const chapNum = g.chap_num != null ? Number(g.chap_num) : null;
        const stdVal = g.std_val ? String(g.std_val) : null;

        const resolved = await resolveAndEnsureChapterHierarchy(client, {
          examName,
          subjectName,
          chapterName,
          chapterNumber: chapNum,
          standard: stdVal,
        });

        const setParts: string[] = [];
        const params: unknown[] = [];
        if (fkCols.hasCourseId) {
          params.push(resolved.courseId);
          setParts.push(`course_id = $${params.length}`);
        }
        if (fkCols.hasSubjectId) {
          params.push(resolved.subjectId);
          setParts.push(`subject_id = $${params.length}`);
        }
        params.push(resolved.chapterId);
        setParts.push(`chapter_id = $${params.length}`);
        params.push(resolved.examName);
        setParts.push(`exam_name = COALESCE(NULLIF(trim(exam_name), ''), $${params.length})`);
        params.push(resolved.subjectName);
        setParts.push(`subject_name = COALESCE(NULLIF(trim(subject_name), ''), $${params.length})`);
        params.push(resolved.chapterName);
        setParts.push(`chapter_name = COALESCE(NULLIF(trim(chapter_name), ''), $${params.length})`);

        params.push(examName);
        const pExam = params.length;
        params.push(subjectName);
        const pSubj = params.length;
        params.push(chapterName);
        const pChap = params.length;

        const updSql = `UPDATE public.questions
           SET ${setParts.join(', ')}
           WHERE source_bank_question_id IS NULL
             AND (${missingPred})
             AND lower(${examExpr}) = lower($${pExam})
             AND lower(COALESCE(NULLIF(trim(subject_name), ''), 'General')) = lower($${pSubj})
             AND lower(COALESCE(NULLIF(trim(chapter_name), ''), 'General')) = lower($${pChap})`;

        const upd = await client.query(updSql, params);
        totalUpdated += upd.rowCount || 0;
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    return totalUpdated;
  };

  syncInFlight = run()
    .then((res) => {
      lastSyncCompletedAt = Date.now();
      return res;
    })
    .finally(() => {
      syncInFlight = null;
    });
  return syncInFlight;
}
