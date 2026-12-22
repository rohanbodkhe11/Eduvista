import type { Pool } from 'pg';

export const STANDARD_COURSES = [
  {
    code: 'MHT-CET-HSC',
    name: 'MHT-CET (PCMB) + HSC',
    exam_target: 'MHT-CET & HSC Board',
    description:
      'Integrated Maharashtra HSC Class 11–12 Board and MHT-CET preparation covering Physics, Chemistry, Mathematics, and Biology with weekly MCQ tests and board answer-writing practice.',
    default_fee: 45000,
    subjects: [
      { code: 'PHY', name: 'Physics' },
      { code: 'CHE', name: 'Chemistry' },
      { code: 'MAT', name: 'Mathematics' },
      { code: 'BIO', name: 'Biology' },
    ],
  },
  {
    code: 'NEET',
    name: 'NEET',
    exam_target: 'NEET UG Medical',
    description:
      'Dedicated medical entrance coaching focused on NCERT-aligned Physics, Chemistry, and Biology with daily practice sheets, assertion-reason drills, and full-length mock tests.',
    default_fee: 65000,
    subjects: [
      { code: 'PHY', name: 'Physics' },
      { code: 'CHE', name: 'Chemistry' },
      { code: 'BIO', name: 'Biology' },
    ],
  },
  {
    code: 'JEE',
    name: 'JEE',
    exam_target: 'JEE Main & Advanced',
    description:
      'Rigorous engineering entrance track covering Physics, Chemistry, and Mathematics with numerical-value problem sets, concept mastery lectures, and CBT-style mock exams.',
    default_fee: 70000,
    subjects: [
      { code: 'PHY', name: 'Physics' },
      { code: 'CHE', name: 'Chemistry' },
      { code: 'MAT', name: 'Mathematics' },
    ],
  },
  {
    code: 'MHT-CET-HSC-NEET',
    name: 'MHT-CET (PCMB) + HSC + NEET',
    exam_target: 'MHT-CET, HSC & NEET',
    description:
      'Comprehensive triple-track program integrating Maharashtra HSC Boards, MHT-CET (PCMB), and NEET UG preparation under one unified schedule and assessment calendar.',
    default_fee: 78000,
    subjects: [
      { code: 'PHY', name: 'Physics' },
      { code: 'CHE', name: 'Chemistry' },
      { code: 'MAT', name: 'Mathematics' },
      { code: 'BIO', name: 'Biology' },
    ],
  },
  {
    code: 'MHT-CET-HSC-JEE',
    name: 'MHT-CET (PCMB) + HSC + JEE',
    exam_target: 'MHT-CET, HSC & JEE',
    description:
      'Comprehensive triple-track program integrating Maharashtra HSC Boards, MHT-CET (PCMB), and JEE Main/Advanced preparation with synchronized tests and faculty mentoring.',
    default_fee: 82000,
    subjects: [
      { code: 'PHY', name: 'Physics' },
      { code: 'CHE', name: 'Chemistry' },
      { code: 'MAT', name: 'Mathematics' },
      { code: 'BIO', name: 'Biology' },
    ],
  },
] as const;

export async function ensureStandardCourses(
  pool: Pool,
  options: { onlyIfEmpty?: boolean } = {}
): Promise<{ created: number; subjectsCreated: number }> {
  if (options.onlyIfEmpty) {
    const cntRes = await pool.query('SELECT count(*)::int AS cnt FROM courses');
    if ((cntRes.rows[0]?.cnt ?? 0) > 0) {
      return { created: 0, subjectsCreated: 0 };
    }
  }

  let created = 0;
  let subjectsCreated = 0;

  for (const c of STANDARD_COURSES) {
    const existing = await pool.query('SELECT id FROM courses WHERE upper(code) = upper($1) LIMIT 1', [c.code]);
    let courseId: string;
    if (existing.rows[0]?.id) {
      courseId = existing.rows[0].id;
    } else {
      const ins = await pool.query(
        `INSERT INTO courses (code, name, exam_target, description, default_fee, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        [c.code, c.name, c.exam_target, c.description, c.default_fee]
      );
      courseId = ins.rows[0].id;
      created++;
    }

    const subCnt = await pool.query('SELECT count(*)::int AS cnt FROM subjects WHERE course_id = $1', [courseId]);
    if ((subCnt.rows[0]?.cnt ?? 0) === 0) {
      for (let i = 0; i < c.subjects.length; i++) {
        const s = c.subjects[i];
        await pool.query(
          `INSERT INTO subjects (course_id, code, name, sort_order, is_active)
           VALUES ($1, $2, $3, $4, true)`,
          [courseId, s.code, s.name, i + 1]
        );
        subjectsCreated++;
      }
    }
  }

  return { created, subjectsCreated };
}
