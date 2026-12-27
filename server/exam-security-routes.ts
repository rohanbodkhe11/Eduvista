import type { Express, RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AppRole, AuthUser } from '../src/types/erp.js';
import { ensureExamsTestsSchema } from './exams-schema.js';

export interface ExamSecurityDeps {
  requirePool: () => Pool;
  requireAuth: RequestHandler;
  requireRole: (...roles: AppRole[]) => RequestHandler;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (value: string) => boolean;
  asyncHandler: (fn: (req: any, res: any) => Promise<void>) => RequestHandler;
}

export const EXAM_EVENT_TYPES = [
  'exam_started',
  'exam_resumed',
  'fullscreen_entered',
  'fullscreen_exited',
  'fullscreen_denied',
  'tab_hidden',
  'window_blur',
  'tab_returned',
  'page_hide',
  'copy_attempt',
  'cut_attempt',
  'paste_attempt',
  'context_menu_attempt',
  'print_attempt',
  'before_print_attempt',
  'save_attempt',
  'devtools_signal',
  'display_capture_signal',
  'screenshot_detected',
  'screen_recording_detected',
  'app_backgrounded',
  'multi_window_entered',
  'back_navigation_attempt',
  'orientation_change',
  'native_security_enabled',
  'native_security_unavailable',
  'exam_auto_submitted',
  'exam_completed',
] as const;

export type ExamEventType = (typeof EXAM_EVENT_TYPES)[number];

export const EXAM_DEVICE_TYPES = [
  'desktop',
  'laptop',
  'android_browser',
  'android_native',
  'android_webview',
  'ios_safari',
  'ios_native',
  'ios_webview',
  'tablet',
  'unknown',
] as const;

export type ExamDeviceType = (typeof EXAM_DEVICE_TYPES)[number];

export const EXAM_PROTECTION_LEVELS = [
  'native_secure',
  'desktop_browser',
  'mobile_browser_limited',
  'webview_limited',
] as const;

export type ExamProtectionLevel = (typeof EXAM_PROTECTION_LEVELS)[number];

const VIOLATION_EVENT_SET = new Set<ExamEventType>([
  'tab_hidden',
  'window_blur',
  'fullscreen_exited',
  'page_hide',
  'screenshot_detected',
  'screen_recording_detected',
  'app_backgrounded',
  'multi_window_entered',
]);

// High-confidence OS/native violations that remain reliable on mobile devices
const NATIVE_RELIABLE_VIOLATIONS = new Set<ExamEventType>([
  'screenshot_detected',
  'screen_recording_detected',
  'app_backgrounded',
  'multi_window_entered',
]);

const MOBILE_BROWSER_DEVICE_SET = new Set<ExamDeviceType>([
  'android_browser',
  'android_webview',
  'ios_safari',
  'ios_webview',
  'tablet',
]);

export interface ExamSecurityPolicy {
  strict_mode: boolean;
  require_fullscreen: boolean;
  max_tab_warnings: number;
  auto_submit_on_max_warnings: boolean;
  allow_mobile_auto_submit: boolean;
  disable_copy_paste: boolean;
  disable_context_menu: boolean;
  enable_watermark: boolean;
  enable_activity_monitoring: boolean;
}

/**
 * Sensible strict defaults applied only to NEWLY created exams.
 * Existing published exams retain their stored column values (false by default).
 * allow_mobile_auto_submit defaults to FALSE so unreliable mobile browser signals
 * never automatically fail students.
 */
export const DEFAULT_NEW_EXAM_SECURITY: ExamSecurityPolicy = {
  strict_mode: true,
  require_fullscreen: true,
  max_tab_warnings: 3,
  auto_submit_on_max_warnings: true,
  allow_mobile_auto_submit: false,
  disable_copy_paste: true,
  disable_context_menu: true,
  enable_watermark: true,
  enable_activity_monitoring: true,
};

export function extractSecurityPolicy(row: Record<string, any> | null | undefined): ExamSecurityPolicy {
  const maxWarnRaw = Number(row?.max_tab_warnings ?? 3);
  const maxTabWarnings = Number.isFinite(maxWarnRaw) ? Math.min(20, Math.max(1, Math.round(maxWarnRaw))) : 3;
  return {
    strict_mode: Boolean(row?.strict_mode),
    require_fullscreen: Boolean(row?.require_fullscreen),
    max_tab_warnings: maxTabWarnings,
    auto_submit_on_max_warnings: row?.auto_submit_on_max_warnings !== false,
    allow_mobile_auto_submit: Boolean(row?.allow_mobile_auto_submit),
    disable_copy_paste: Boolean(row?.disable_copy_paste),
    disable_context_menu: Boolean(row?.disable_context_menu),
    enable_watermark: Boolean(row?.enable_watermark),
    enable_activity_monitoring: Boolean(row?.enable_activity_monitoring),
  };
}

export const examSecurityInputSchema = z.object({
  strict_mode: z.boolean().optional(),
  require_fullscreen: z.boolean().optional(),
  max_tab_warnings: z.coerce.number().int().min(1).max(20).optional(),
  auto_submit_on_max_warnings: z.boolean().optional(),
  allow_mobile_auto_submit: z.boolean().optional(),
  disable_copy_paste: z.boolean().optional(),
  disable_context_menu: z.boolean().optional(),
  enable_watermark: z.boolean().optional(),
  enable_activity_monitoring: z.boolean().optional(),
});

export function resolveNewExamSecurity(input: z.infer<typeof examSecurityInputSchema>): ExamSecurityPolicy {
  const strictMode = input.strict_mode ?? DEFAULT_NEW_EXAM_SECURITY.strict_mode;
  if (!strictMode) {
    return {
      strict_mode: false,
      require_fullscreen: false,
      max_tab_warnings: Math.min(20, Math.max(1, input.max_tab_warnings ?? 3)),
      auto_submit_on_max_warnings: input.auto_submit_on_max_warnings ?? false,
      allow_mobile_auto_submit: false,
      disable_copy_paste: input.disable_copy_paste ?? false,
      disable_context_menu: input.disable_context_menu ?? false,
      enable_watermark: input.enable_watermark ?? false,
      enable_activity_monitoring: input.enable_activity_monitoring ?? false,
    };
  }
  return {
    strict_mode: true,
    require_fullscreen: input.require_fullscreen ?? DEFAULT_NEW_EXAM_SECURITY.require_fullscreen,
    max_tab_warnings: Math.min(20, Math.max(1, input.max_tab_warnings ?? DEFAULT_NEW_EXAM_SECURITY.max_tab_warnings)),
    auto_submit_on_max_warnings: input.auto_submit_on_max_warnings ?? DEFAULT_NEW_EXAM_SECURITY.auto_submit_on_max_warnings,
    allow_mobile_auto_submit: input.allow_mobile_auto_submit ?? DEFAULT_NEW_EXAM_SECURITY.allow_mobile_auto_submit,
    disable_copy_paste: input.disable_copy_paste ?? DEFAULT_NEW_EXAM_SECURITY.disable_copy_paste,
    disable_context_menu: input.disable_context_menu ?? DEFAULT_NEW_EXAM_SECURITY.disable_context_menu,
    enable_watermark: input.enable_watermark ?? DEFAULT_NEW_EXAM_SECURITY.enable_watermark,
    enable_activity_monitoring: input.enable_activity_monitoring ?? DEFAULT_NEW_EXAM_SECURITY.enable_activity_monitoring,
  };
}

export async function logExamActivityServer(
  db: Pool | PoolClient,
  entry: {
    quiz_id: string;
    attempt_id: string;
    student_id: string;
    institute_id?: string | null;
    event_type: ExamEventType;
    is_violation?: boolean;
    violation_count?: number;
    warning_number?: number | null;
    device_type?: ExamDeviceType;
    browser?: string;
    os_name?: string;
    protection_level?: ExamProtectionLevel;
    submission_reason?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    const vCount = Number(entry.violation_count || 0);
    await db.query(
      `INSERT INTO public.exam_activity_logs (
         quiz_id, examination_id, attempt_id, student_id, institute_id, event_type,
         is_violation, violation_count, warning_count, warning_number,
         device_type, browser, os_name, protection_level, event_timestamp,
         submission_reason, metadata_json
       ) VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11,$12,now(),$13,$14::jsonb)`,
      [
        entry.quiz_id,
        entry.attempt_id,
        entry.student_id,
        entry.institute_id || null,
        entry.event_type,
        Boolean(entry.is_violation),
        vCount,
        entry.warning_number ?? null,
        entry.device_type || 'unknown',
        String(entry.browser || 'unknown').slice(0, 64),
        String(entry.os_name || 'unknown').slice(0, 48),
        entry.protection_level || 'desktop_browser',
        entry.submission_reason || null,
        JSON.stringify(entry.metadata || {}),
      ]
    );
  } catch (err) {
    console.warn('[EduVista Exam Security] Failed to record activity event:', err instanceof Error ? err.message : String(err));
  }
}

export function sanitizeEventMetadata(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const allowedKeys = new Set([
    'source',
    'viewport_w',
    'viewport_h',
    'screen_w',
    'screen_h',
    'visibility',
    'fullscreen',
    'fullscreen_supported',
    'key',
    'reason',
    'device',
    'device_type',
    'browser',
    'os_name',
    'protection_level',
    'orientation',
    'online',
    'native_bridge',
    'is_recording',
  ]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowedKeys.has(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 80);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

export async function isStudentEligibleForQuiz(
  pool: Pool,
  quizId: string,
  studentId: string,
  studentInstId: string
): Promise<{ ok: boolean; error?: string }> {
  const instCheck = await pool.query('SELECT institute_id FROM public.quiz_institutes WHERE quiz_id = $1', [quizId]);
  if (instCheck.rows.length > 0 && !instCheck.rows.some((r) => String(r.institute_id) === String(studentInstId))) {
    return { ok: false, error: 'This exam is not assigned to your institute.' };
  }

  const assignRes = await pool.query(
    `SELECT batch_id, student_ids, institute_id
     FROM public.quiz_assignments
     WHERE quiz_id = $1 AND (institute_id IS NULL OR institute_id = $2)`,
    [quizId, studentInstId]
  );
  if (assignRes.rows.length === 0) {
    return { ok: true };
  }

  const hasSpecificTargeting = assignRes.rows.some(
    (r) => r.batch_id || (Array.isArray(r.student_ids) && r.student_ids.length > 0)
  );
  if (!hasSpecificTargeting) {
    return { ok: true };
  }

  const stRes = await pool.query(
    `SELECT batch_id FROM public.enrollments
     WHERE student_id = $1
     ORDER BY (status = 'active') DESC, enrolled_at DESC
     LIMIT 1`,
    [studentId]
  );
  const studentBatchId = stRes.rows[0]?.batch_id ? String(stRes.rows[0].batch_id) : null;

  const matched = assignRes.rows.some((r) => {
    const stuIds: string[] = Array.isArray(r.student_ids) ? r.student_ids.map(String) : [];
    const batchMatch = r.batch_id && studentBatchId && String(r.batch_id) === studentBatchId;
    const stuMatch = stuIds.length > 0 && stuIds.includes(String(studentId));
    const openBatch = !r.batch_id && stuIds.length === 0;
    return batchMatch || stuMatch || openBatch;
  });

  if (!matched) {
    return { ok: false, error: 'This exam is not assigned to your batch.' };
  }
  return { ok: true };
}

export function registerExamSecurityRoutes(apiApp: Express, deps: ExamSecurityDeps): void {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler } = deps;

  // -------------------------------------------------------------------------
  // 1. Pre-Exam Instructions & Metadata Check (ZERO questions or answer keys)
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/exams/:quizId/precheck',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.quizId)) {
        res.status(400).json({ error: 'Invalid examination ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const studentId = req.user!.student_id;
      const studentInstId = req.user!.institute_ids[0];
      if (!studentId || !studentInstId) {
        res.status(400).json({ error: 'Only enrolled student accounts can access examinations.' });
        return;
      }

      const quizRes = await pool.query(
        `SELECT q.*,
                s.name AS joined_subject_name,
                GREATEST(
                  (SELECT count(*)::int FROM public.exam_questions eq JOIN public.questions qs ON qs.id = eq.question_id WHERE eq.exam_id = q.id AND qs.approval_status != 'rejected'),
                  (SELECT count(*)::int FROM public.questions qs WHERE qs.quiz_id = q.id AND qs.approval_status != 'rejected')
                ) AS active_question_count
         FROM public.quizzes q
         LEFT JOIN public.subjects s ON s.id = q.subject_id
         WHERE q.id = $1`,
        [req.params.quizId]
      );
      const quiz = quizRes.rows[0];
      if (!quiz || quiz.is_archived) {
        res.status(404).json({ error: 'Examination not found.' });
        return;
      }
      if (!quiz.is_published && quiz.status !== 'published' && quiz.status !== 'live') {
        res.status(403).json({ error: 'This examination is not currently published.' });
        return;
      }

      const eligibility = await isStudentEligibleForQuiz(pool, String(quiz.id), String(studentId), String(studentInstId));
      if (!eligibility.ok) {
        res.status(403).json({ error: eligibility.error });
        return;
      }

      const [attStatsRes, stuRes] = await Promise.all([
        pool.query(
          `SELECT
             count(*) FILTER (WHERE status IN ('submitted','evaluated','expired'))::int AS attempts_used,
             bool_or(status = 'in_progress') AS has_in_progress,
             max(violation_count) FILTER (WHERE status = 'in_progress') AS current_violations
           FROM public.quiz_attempts
           WHERE quiz_id = $1 AND student_id = $2`,
          [quiz.id, studentId]
        ),
        pool.query('SELECT full_name, admission_number, student_code FROM public.students WHERE id = $1 LIMIT 1', [studentId]),
      ]);

      const nowMs = Date.now();
      const startsAtMs = quiz.starts_at ? new Date(quiz.starts_at).getTime() : null;
      const endsAtMs = quiz.ends_at ? new Date(quiz.ends_at).getTime() : null;
      const maxAttempts = Math.max(1, Number(quiz.max_attempts || (quiz.allow_multiple_attempts ? 5 : 1)));
      const attemptsUsed = Number(attStatsRes.rows[0]?.attempts_used || 0);
      const hasInProgress = Boolean(attStatsRes.rows[0]?.has_in_progress);
      const activeQCount = Number(quiz.active_question_count || 0);

      let canStart = true;
      let blockedReason: string | null = null;
      if (activeQCount === 0) {
        canStart = false;
        blockedReason = 'This examination has no active questions yet.';
      } else if (startsAtMs && startsAtMs > nowMs && !hasInProgress) {
        canStart = false;
        blockedReason = 'This examination is not yet open.';
      } else if (endsAtMs && endsAtMs < nowMs && !hasInProgress) {
        canStart = false;
        blockedReason = 'The deadline for this examination has passed.';
      } else if (!hasInProgress && attemptsUsed >= maxAttempts) {
        canStart = false;
        blockedReason = `You have reached the maximum allowed attempts (${maxAttempts}) for this examination.`;
      }

      const stu = stuRes.rows[0];
      res.json({
        exam: {
          id: quiz.id,
          title: quiz.title,
          subject_name: quiz.joined_subject_name || quiz.subject_name || 'General',
          exam_category: quiz.exam_category || 'Assessment',
          mode: quiz.mode || 'assessment',
          is_timed: quiz.is_timed !== false,
          duration_minutes: Number(quiz.duration_minutes || 30),
          total_questions: activeQCount,
          max_marks: Number(quiz.total_marks || 0),
          marks_per_question: Number(quiz.marks_per_correct || 1),
          negative_marking: Boolean(quiz.negative_marking),
          negative_marks_per_wrong: Number(quiz.negative_marks_per_wrong || 0),
          unanswered_marks: Number(quiz.unanswered_marks || 0),
          starts_at: quiz.starts_at,
          ends_at: quiz.ends_at,
          instructions: quiz.description || quiz.instructions || '',
          max_attempts: maxAttempts,
          attempts_used: attemptsUsed,
          has_in_progress: hasInProgress,
          current_violations: Number(attStatsRes.rows[0]?.current_violations || 0),
          security: extractSecurityPolicy(quiz),
        },
        student_identifier: {
          name: stu?.full_name || req.user!.full_name,
          code: stu?.admission_number || stu?.student_code || String(studentId).slice(0, 8).toUpperCase(),
        },
        can_start: canStart,
        blocked_reason: blockedReason,
        server_now: new Date().toISOString(),
      });
    })
  );

  // -------------------------------------------------------------------------
  // 2. Server-Side Exam Activity Logging & Atomic Violation Counting
  // -------------------------------------------------------------------------
  apiApp.post(
    '/api/exams/attempts/:attemptId/events',
    requireAuth,
    requireRole('student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid attempt ID.' });
        return;
      }

      const schema = z.object({
        event_type: z.enum(EXAM_EVENT_TYPES),
        device_type: z.enum(EXAM_DEVICE_TYPES).optional(),
        browser: z.string().max(64).optional(),
        os_name: z.string().max(48).optional(),
        protection_level: z.enum(EXAM_PROTECTION_LEVELS).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid activity event payload.' });
        return;
      }

      const eventType = parsed.data.event_type;
      const meta = sanitizeEventMetadata(parsed.data.metadata);
      const deviceType: ExamDeviceType = parsed.data.device_type || 'unknown';
      const browserName = (parsed.data.browser || String(meta.browser || 'unknown')).slice(0, 64);
      const osName = (parsed.data.os_name || String(meta.os_name || 'unknown')).slice(0, 48);
      const protectionLevel: ExamProtectionLevel =
        parsed.data.protection_level ||
        (MOBILE_BROWSER_DEVICE_SET.has(deviceType) ? 'mobile_browser_limited' : 'desktop_browser');

      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const attRes = await client.query(
          `SELECT qa.id, qa.quiz_id, qa.student_id, qa.institute_id, qa.status, qa.violation_count,
                  qz.strict_mode, qz.max_tab_warnings, qz.auto_submit_on_max_warnings,
                  qz.allow_mobile_auto_submit, qz.enable_activity_monitoring
           FROM public.quiz_attempts qa
           JOIN public.quizzes qz ON qz.id = qa.quiz_id
           WHERE qa.id = $1
           FOR UPDATE OF qa`,
          [req.params.attemptId]
        );
        const att = attRes.rows[0];
        if (!att) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Attempt not found.' });
          return;
        }
        if (String(att.student_id) !== String(req.user!.student_id)) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'Unauthorized attempt access.' });
          return;
        }
        if (att.status !== 'in_progress') {
          await client.query('COMMIT');
          res.json({
            recorded: false,
            attempt_closed: true,
            violation_count: Number(att.violation_count || 0),
            warning_count: Number(att.violation_count || 0),
          });
          return;
        }

        const policy = extractSecurityPolicy(att);
        const maxWarnings = policy.max_tab_warnings;
        const currentViolations = Number(att.violation_count || 0);
        const isMobileBrowser = MOBILE_BROWSER_DEVICE_SET.has(deviceType);

        // Determine whether this signal is reliable enough to count as a formal violation
        // (avoids punishing students for soft-keyboard blur or unsupported iOS fullscreen).
        const isUnreliableMobileEvent =
          isMobileBrowser &&
          ((eventType === 'window_blur' && !NATIVE_RELIABLE_VIOLATIONS.has(eventType)) ||
            (eventType === 'fullscreen_exited' && meta.fullscreen_supported === false));

        // Only allow auto-submit when policy allows it AND either:
        //  - it is a desktop browser or native verified event, OR
        //  - the exam owner explicitly enabled allow_mobile_auto_submit
        const canAutoSubmitForEvent =
          policy.strict_mode &&
          policy.auto_submit_on_max_warnings &&
          (!isMobileBrowser || NATIVE_RELIABLE_VIOLATIONS.has(eventType) || policy.allow_mobile_auto_submit);

        // Hard cap per attempt to prevent log flooding
        const cntRes = await client.query(
          'SELECT count(*)::int AS cnt FROM public.exam_activity_logs WHERE attempt_id = $1',
          [att.id]
        );
        if (Number(cntRes.rows[0]?.cnt || 0) >= 500) {
          await client.query('COMMIT');
          res.json({
            recorded: false,
            capped: true,
            violation_count: currentViolations,
            warning_count: currentViolations,
            max_warnings: maxWarnings,
            warning_number: null,
            should_auto_submit: canAutoSubmitForEvent && currentViolations >= maxWarnings,
            auto_submit_policy: policy.auto_submit_on_max_warnings,
          });
          return;
        }

        // Duplicate suppression: skip exact same event_type within 1.5s
        const dupRes = await client.query(
          `SELECT 1 FROM public.exam_activity_logs
           WHERE attempt_id = $1 AND event_type = $2 AND created_at > now() - interval '1500 milliseconds'
           LIMIT 1`,
          [att.id, eventType]
        );
        if (dupRes.rows.length > 0) {
          await client.query('COMMIT');
          res.json({
            recorded: false,
            deduplicated: true,
            violation_count: currentViolations,
            warning_count: currentViolations,
            max_warnings: maxWarnings,
            warning_number: null,
            should_auto_submit: false,
            auto_submit_policy: policy.auto_submit_on_max_warnings,
          });
          return;
        }

        // Smart coalescing: browsers often fire blur + visibilitychange + pagehide + fullscreenchange
        // together for a single app/tab switch. Count at most 1 violation per 3.0s window.
        let isViolation = false;
        let nextViolationCount = currentViolations;
        let warningNumber: number | null = null;
        let coalesced = false;

        if (policy.strict_mode && VIOLATION_EVENT_SET.has(eventType) && !isUnreliableMobileEvent) {
          const coalesceWindow = NATIVE_RELIABLE_VIOLATIONS.has(eventType) ? '1500 milliseconds' : '3000 milliseconds';
          const recentVioRes = await client.query(
            `SELECT 1 FROM public.exam_activity_logs
             WHERE attempt_id = $1 AND is_violation = true AND created_at > now() - $2::interval
             LIMIT 1`,
            [att.id, coalesceWindow]
          );
          if (recentVioRes.rows.length === 0) {
            isViolation = true;
            nextViolationCount = currentViolations + 1;
            warningNumber = nextViolationCount;
            await client.query(
              'UPDATE public.quiz_attempts SET violation_count = $1, last_activity_at = now() WHERE id = $2',
              [nextViolationCount, att.id]
            );
          } else {
            coalesced = true;
          }
        }

        const shouldLog = policy.enable_activity_monitoring || policy.strict_mode || isViolation;
        if (shouldLog) {
          await client.query(
            `INSERT INTO public.exam_activity_logs (
               quiz_id, examination_id, attempt_id, student_id, institute_id, event_type,
               is_violation, violation_count, warning_count, warning_number,
               device_type, browser, os_name, protection_level, event_timestamp, metadata_json
             ) VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11,$12,now(),$13::jsonb)`,
            [
              att.quiz_id,
              att.id,
              att.student_id,
              att.institute_id || null,
              eventType,
              isViolation,
              nextViolationCount,
              warningNumber,
              deviceType,
              browserName,
              osName,
              protectionLevel,
              JSON.stringify(meta),
            ]
          );
        }

        await client.query('COMMIT');
        res.json({
          recorded: shouldLog,
          coalesced,
          is_violation: isViolation,
          unreliable_mobile_signal: isUnreliableMobileEvent,
          violation_count: nextViolationCount,
          warning_count: nextViolationCount,
          max_warnings: maxWarnings,
          warning_number: warningNumber,
          should_auto_submit: isViolation && canAutoSubmitForEvent && nextViolationCount >= maxWarnings,
          auto_submit_policy: policy.auto_submit_on_max_warnings,
          allow_mobile_auto_submit: policy.allow_mobile_auto_submit,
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
  // 3. Class Owner / Teacher Activity Report & Event Timeline for an Attempt
  // -------------------------------------------------------------------------
  apiApp.get(
    '/api/exams/attempts/:attemptId/activity',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.attemptId)) {
        res.status(400).json({ error: 'Invalid attempt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureExamsTestsSchema(pool);

      const attRes = await pool.query(
        `SELECT qa.id, qa.quiz_id, qa.student_id, qa.institute_id, qa.status,
                qa.started_at, qa.submitted_at, qa.auto_submitted, qa.time_taken_seconds,
                qa.rules_accepted_at, qa.violation_count, qa.submission_reason,
                qz.title AS exam_title, qz.exam_category, qz.strict_mode, qz.max_tab_warnings,
                qz.auto_submit_on_max_warnings, qz.duration_minutes,
                s.full_name AS student_name, s.admission_number, s.student_code,
                i.name AS institute_name,
                qr.marks_obtained, qr.max_marks, qr.percentage,
                qr.correct_count, qr.incorrect_count, qr.unanswered_count
         FROM public.quiz_attempts qa
         JOIN public.quizzes qz ON qz.id = qa.quiz_id
         LEFT JOIN public.students s ON s.id = qa.student_id
         LEFT JOIN public.institutes i ON i.id = qa.institute_id
         LEFT JOIN public.quiz_results qr ON qr.attempt_id = qa.id
         WHERE qa.id = $1`,
        [req.params.attemptId]
      );
      const att = attRes.rows[0];
      if (!att) {
        res.status(404).json({ error: 'Exam attempt not found.' });
        return;
      }
      if (att.institute_id && !canAccessInstitute(req.user!, String(att.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }

      const logsRes = await pool.query(
        `SELECT id, event_type, is_violation, violation_count, warning_count, warning_number,
                device_type, browser, os_name, protection_level, event_timestamp,
                submission_reason, metadata_json, created_at
         FROM public.exam_activity_logs
         WHERE attempt_id = $1
         ORDER BY COALESCE(event_timestamp, created_at) ASC`,
        [att.id]
      );

      let tabSwitchCount = 0;
      let windowBlurCount = 0;
      let fullscreenExitCount = 0;
      let copyPasteCount = 0;
      let contextMenuCount = 0;
      let printSaveCount = 0;
      let devtoolsCount = 0;
      let displayCaptureCount = 0;
      let screenshotCount = 0;
      let screenRecordingCount = 0;
      let appBackgroundCount = 0;
      let multiWindowCount = 0;
      let backNavCount = 0;
      const devicesSeen = new Set<string>();

      for (const row of logsRes.rows) {
        if (row.device_type && row.device_type !== 'unknown') {
          devicesSeen.add(`${row.device_type} · ${row.browser || 'Browser'}`);
        }
        switch (row.event_type) {
          case 'tab_hidden':
          case 'page_hide':
            tabSwitchCount++;
            break;
          case 'window_blur':
            windowBlurCount++;
            break;
          case 'fullscreen_exited':
            fullscreenExitCount++;
            break;
          case 'copy_attempt':
          case 'cut_attempt':
          case 'paste_attempt':
            copyPasteCount++;
            break;
          case 'context_menu_attempt':
            contextMenuCount++;
            break;
          case 'print_attempt':
          case 'before_print_attempt':
          case 'save_attempt':
            printSaveCount++;
            break;
          case 'devtools_signal':
            devtoolsCount++;
            break;
          case 'display_capture_signal':
            displayCaptureCount++;
            break;
          case 'screenshot_detected':
            screenshotCount++;
            break;
          case 'screen_recording_detected':
            screenRecordingCount++;
            break;
          case 'app_backgrounded':
            appBackgroundCount++;
            break;
          case 'multi_window_entered':
            multiWindowCount++;
            break;
          case 'back_navigation_attempt':
            backNavCount++;
            break;
          default:
            break;
        }
      }

      res.json({
        attempt: {
          id: att.id,
          quiz_id: att.quiz_id,
          exam_title: att.exam_title,
          exam_category: att.exam_category || 'Assessment',
          student_id: att.student_id,
          student_name: att.student_name || 'Student',
          student_code: att.admission_number || att.student_code || String(att.student_id).slice(0, 8).toUpperCase(),
          institute_name: att.institute_name || '',
          status: att.status,
          started_at: att.started_at,
          submitted_at: att.submitted_at,
          rules_accepted_at: att.rules_accepted_at,
          auto_submitted: Boolean(att.auto_submitted),
          submission_reason: att.submission_reason || (att.auto_submitted ? 'timer_expired' : 'manual'),
          violation_count: Number(att.violation_count || 0),
          max_tab_warnings: Number(att.max_tab_warnings || 3),
          strict_mode: Boolean(att.strict_mode),
          time_taken_seconds: att.time_taken_seconds != null ? Number(att.time_taken_seconds) : null,
          marks_obtained: att.marks_obtained != null ? Number(att.marks_obtained) : null,
          max_marks: att.max_marks != null ? Number(att.max_marks) : null,
          percentage: att.percentage != null ? Number(att.percentage) : null,
          correct_count: att.correct_count != null ? Number(att.correct_count) : null,
          incorrect_count: att.incorrect_count != null ? Number(att.incorrect_count) : null,
          unanswered_count: att.unanswered_count != null ? Number(att.unanswered_count) : null,
        },
        summary: {
          total_events: logsRes.rows.length,
          total_violations: Number(att.violation_count || 0),
          tab_switch_events: tabSwitchCount,
          window_blur_events: windowBlurCount,
          fullscreen_exits: fullscreenExitCount,
          copy_paste_attempts: copyPasteCount,
          context_menu_attempts: contextMenuCount,
          print_save_attempts: printSaveCount,
          devtools_signals: devtoolsCount,
          display_capture_signals: displayCaptureCount,
          screenshot_events: screenshotCount,
          screen_recording_events: screenRecordingCount,
          app_background_events: appBackgroundCount,
          multi_window_events: multiWindowCount,
          back_navigation_attempts: backNavCount,
          devices_used: Array.from(devicesSeen),
        },
        events: logsRes.rows,
        disclaimer:
          'Security events combine native app signals (where installed) and browser activity signals for faculty review. Mobile browsers cannot block OS-level screenshots; automated signals alone should not be treated as confirmed misconduct.',
      });
    })
  );
}
