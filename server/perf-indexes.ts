import type { Pool } from 'pg';
import { sanitizePgError } from './pg.js';

let indexesPromise: Promise<void> | null = null;

/**
 * Idempotent performance indexes targeting the most frequently filtered and joined
 * ERP columns. Strictly additive — never modifies data or drops constraints.
 */
export function ensurePerformanceIndexes(pool: Pool): Promise<void> {
  if (!indexesPromise) {
    indexesPromise = runIndexes(pool).catch((err) => {
      console.warn('[EduVista Perf] Index bootstrap skipped:', JSON.stringify({ message: sanitizePgError(err) }));
      indexesPromise = null;
    });
  }
  return indexesPromise;
}

async function runIndexes(pool: Pool): Promise<void> {
  const statements = [
    `CREATE INDEX IF NOT EXISTS idx_app_sessions_token_hash ON public.app_sessions(token_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_app_sessions_account_id ON public.app_sessions(account_id)`,
    `CREATE INDEX IF NOT EXISTS idx_app_accounts_student_id ON public.app_accounts(student_id) WHERE student_id IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_students_inst_status_created ON public.students(institute_id, status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_students_inst_hidden_created ON public.students(institute_id, is_hidden, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_enrollments_student_status ON public.enrollments(student_id, status, enrolled_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_enrollments_batch_status ON public.enrollments(batch_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_enrollments_course_inst ON public.enrollments(course_id, institute_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_guardians_student_primary ON public.guardians(student_id, is_primary)`,
    `CREATE INDEX IF NOT EXISTS idx_admissions_student_date ON public.admissions(student_id, admission_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_teacher_assignments_inst_active ON public.teacher_assignments(institute_id, is_active, teacher_id)`,
    `CREATE INDEX IF NOT EXISTS idx_att_sessions_inst_date ON public.attendance_sessions(institute_id, session_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_att_records_session_student ON public.attendance_records(session_id, student_id)`,
    `CREATE INDEX IF NOT EXISTS idx_att_records_inst_status ON public.attendance_records(institute_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_fee_accounts_inst_created ON public.student_fee_accounts(institute_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_fee_accounts_student ON public.student_fee_accounts(student_id)`,
    `CREATE INDEX IF NOT EXISTS idx_fee_tx_inst_date ON public.fee_transactions(institute_id, payment_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_fee_tx_student_created ON public.fee_transactions(student_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_receipts_tx_id ON public.receipts(transaction_id)`,
    `CREATE INDEX IF NOT EXISTS idx_staff_pay_inst_period ON public.staff_payment_records(institute_id, period_label DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_staff_pay_teacher_period ON public.staff_payment_records(teacher_id, period_label DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_mat_vis_inst_mat ON public.material_visibility(institute_id, material_id)`,
    `CREATE INDEX IF NOT EXISTS idx_mat_vis_mat_inst ON public.material_visibility(material_id, institute_id)`,
    `CREATE INDEX IF NOT EXISTS idx_study_mat_subj_created ON public.study_materials(subject_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_study_mat_course_subj ON public.study_materials(course_id, subject_id, chapter_id)`,
    `CREATE INDEX IF NOT EXISTS idx_storage_logs_event_created ON public.storage_usage_logs(event_type, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_quizzes_pub_status ON public.quizzes(is_published, status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_students_active_visible ON public.students(institute_id, status, is_hidden)`,
    `CREATE INDEX IF NOT EXISTS idx_fee_installments_acc_status ON public.fee_installments(fee_account_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_questions_chapter_practice ON public.questions(chapter_id, approval_status, practice_published) WHERE source_bank_question_id IS NULL AND COALESCE(is_archived, false) = false`,
    `CREATE INDEX IF NOT EXISTS idx_questions_practice_pub ON public.questions(approval_status, practice_published) WHERE source_bank_question_id IS NULL`,
    `CREATE INDEX IF NOT EXISTS idx_question_options_qid ON public.question_options(question_id)`,
    `CREATE INDEX IF NOT EXISTS idx_answer_keys_qid ON public.answer_keys(question_id)`,
    `CREATE INDEX IF NOT EXISTS idx_question_assets_qid ON public.question_assets(question_id)`,
    `CREATE INDEX IF NOT EXISTS idx_exam_questions_qid ON public.exam_questions(question_id)`,
    `CREATE INDEX IF NOT EXISTS idx_spa_student_status ON public.student_practice_attempts(student_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_spqh_student ON public.student_practice_question_history(student_id)`,
  ];

  // Run sequentially to avoid saturating direct connection pool during boot
  for (const sql of statements) {
    await pool.query(sql).catch(() => {});
  }
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const serverCache = new Map<string, CacheEntry<unknown>>();
const MAX_CACHE_ENTRIES = 250;

export function getServerCache<T>(key: string): T | null {
  const entry = serverCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    serverCache.delete(key);
    return null;
  }
  return entry.value as T;
}

export function setServerCache<T>(key: string, value: T, ttlMs: number): void {
  if (serverCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = serverCache.keys().next().value;
    if (oldestKey) serverCache.delete(oldestKey);
  }
  serverCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function invalidateServerCache(prefix?: string): void {
  if (!prefix) {
    serverCache.clear();
    return;
  }
  for (const key of serverCache.keys()) {
    if (key.startsWith(prefix)) serverCache.delete(key);
  }
}
