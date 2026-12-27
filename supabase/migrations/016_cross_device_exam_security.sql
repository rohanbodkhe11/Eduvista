-- ============================================================================
-- Migration 016: Cross-Device Exam Security & Native Android/iOS Telemetry
-- Additive, backwards-compatible upgrade to public.quizzes & public.exam_activity_logs.
-- Preserves all existing exam attempts, results, timers, and activity logs.
-- ============================================================================

ALTER TABLE public.quizzes
  ADD COLUMN IF NOT EXISTS allow_mobile_auto_submit boolean NOT NULL DEFAULT false;

ALTER TABLE public.exam_activity_logs
  ADD COLUMN IF NOT EXISTS examination_id uuid,
  ADD COLUMN IF NOT EXISTS device_type text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS browser text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS os_name text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS protection_level text NOT NULL DEFAULT 'desktop_browser',
  ADD COLUMN IF NOT EXISTS event_timestamp timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS warning_count integer NOT NULL DEFAULT 0;

-- Backfill examination_id, event_timestamp, and warning_count for existing rows
UPDATE public.exam_activity_logs
SET examination_id = COALESCE(examination_id, quiz_id),
    event_timestamp = COALESCE(event_timestamp, created_at),
    warning_count = COALESCE(warning_count, violation_count)
WHERE examination_id IS NULL;

-- Expand allowed event_type values safely to cover desktop, mobile, and native APK/iOS events
DO $$
DECLARE c_name text;
BEGIN
  FOR c_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.exam_activity_logs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.exam_activity_logs DROP CONSTRAINT %I', c_name);
  END LOOP;

  ALTER TABLE public.exam_activity_logs
    ADD CONSTRAINT exam_activity_logs_event_type_check
    CHECK (event_type IN (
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
      'exam_completed'
    ));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_eal_device_type
  ON public.exam_activity_logs(device_type, event_timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_eal_exam_student_time
  ON public.exam_activity_logs(examination_id, student_id, event_timestamp DESC);

-- Strict RLS & Immutability: students cannot read, insert directly, modify, or delete security logs.
-- All writes/reads are strictly validated and executed server-side via authenticated API routes.
ALTER TABLE public.exam_activity_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS exam_activity_logs_deny_all ON public.exam_activity_logs;
CREATE POLICY exam_activity_logs_deny_all
  ON public.exam_activity_logs
  FOR ALL
  USING (false)
  WITH CHECK (false);

REVOKE UPDATE, DELETE, TRUNCATE ON public.exam_activity_logs FROM anon, authenticated;
