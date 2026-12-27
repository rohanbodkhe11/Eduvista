import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api';

interface ActivityEvent {
  id: string;
  event_type: string;
  is_violation: boolean;
  violation_count: number;
  warning_number: number | null;
  warning_count?: number;
  device_type?: string;
  browser?: string;
  os_name?: string;
  protection_level?: string;
  event_timestamp?: string;
  submission_reason: string | null;
  metadata_json: Record<string, unknown>;
  created_at: string;
}

interface ActivityResponse {
  attempt: {
    id: string;
    quiz_id: string;
    exam_title: string;
    exam_category: string;
    student_id: string;
    student_name: string;
    student_code: string;
    institute_name: string;
    status: string;
    started_at: string;
    submitted_at: string | null;
    rules_accepted_at: string | null;
    auto_submitted: boolean;
    submission_reason: string;
    violation_count: number;
    max_tab_warnings: number;
    strict_mode: boolean;
    time_taken_seconds: number | null;
    marks_obtained: number | null;
    max_marks: number | null;
    percentage: number | null;
    correct_count: number | null;
    incorrect_count: number | null;
    unanswered_count: number | null;
  };
  summary: {
    total_events: number;
    total_violations: number;
    tab_switch_events: number;
    window_blur_events: number;
    fullscreen_exits: number;
    copy_paste_attempts: number;
    context_menu_attempts: number;
    print_save_attempts: number;
    devtools_signals: number;
    display_capture_signals: number;
    screenshot_events?: number;
    screen_recording_events?: number;
    app_background_events?: number;
    multi_window_events?: number;
    back_navigation_attempts?: number;
    devices_used?: string[];
  };
  events: ActivityEvent[];
  disclaimer: string;
}

const EVENT_LABELS: Record<string, string> = {
  exam_started: 'Examination started',
  exam_resumed: 'Examination resumed',
  fullscreen_entered: 'Entered fullscreen mode',
  fullscreen_exited: 'Exited fullscreen mode',
  fullscreen_denied: 'Fullscreen denied / unsupported',
  tab_hidden: 'Tab hidden / switched away',
  window_blur: 'Window lost focus',
  tab_returned: 'Returned to examination tab',
  page_hide: 'Page hidden / navigated away',
  copy_attempt: 'Copy attempt detected',
  cut_attempt: 'Cut attempt detected',
  paste_attempt: 'Paste attempt detected',
  context_menu_attempt: 'Right-click context menu blocked',
  print_attempt: 'Print shortcut blocked',
  before_print_attempt: 'Browser print dialog triggered',
  save_attempt: 'Save shortcut blocked',
  devtools_signal: 'Developer tools signal detected',
  display_capture_signal: 'Display capture signal detected',
  screenshot_detected: 'Screenshot detected (Native OS)',
  screen_recording_detected: 'Screen recording detected (Native OS)',
  app_backgrounded: 'App moved to background',
  multi_window_entered: 'Split-screen / multi-window detected',
  back_navigation_attempt: 'Back navigation attempted',
  orientation_change: 'Device orientation changed',
  native_security_enabled: 'Native FLAG_SECURE / monitoring enabled',
  native_security_unavailable: 'Native screenshot protection unavailable',
  exam_auto_submitted: 'Examination auto-submitted',
  exam_completed: 'Examination submitted',
};

function formatReason(reason: string): string {
  if (reason === 'rule_violation_limit') return 'Rule Violation Limit';
  if (reason === 'timer_expired') return 'Timer Expired';
  return 'Manual Submission';
}

function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function ExamActivityTimelineModal({
  attemptId,
  onClose,
}: {
  attemptId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<ActivityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    apiRequest<ActivityResponse>(`/api/exams/attempts/${attemptId}/activity`)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load activity report.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [attemptId]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5">
      <div className="w-full max-w-3xl max-h-[90dvh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-indigo-600 shrink-0" />
              <span className="truncate">Exam Activity Report</span>
            </h2>
            {data && (
              <p className="text-xs text-slate-500 truncate mt-0.5">
                {data.attempt.student_name} ({data.attempt.student_code}) • {data.attempt.exam_title}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close report"
            className="w-8 h-8 rounded-lg hover:bg-slate-200/70 flex items-center justify-center text-slate-600 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center text-slate-500 gap-2 text-sm">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
              Loading activity signals...
            </div>
          ) : error ? (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : data ? (
            <>
              {/* Disclaimer Banner */}
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
                <Info className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
                <span>{data.disclaimer}</span>
              </div>

              {/* Attempt Overview */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-xl border border-slate-200 p-3 bg-slate-50">
                  <div className="text-[11px] text-slate-500 font-medium">Score</div>
                  <div className="text-sm font-bold text-slate-900 mt-0.5">
                    {data.attempt.marks_obtained != null ? `${data.attempt.marks_obtained} / ${data.attempt.max_marks}` : 'Pending'}
                  </div>
                  {data.attempt.percentage != null && (
                    <div className="text-[11px] text-indigo-600 font-semibold">{data.attempt.percentage}%</div>
                  )}
                </div>
                <div className="rounded-xl border border-slate-200 p-3 bg-slate-50">
                  <div className="text-[11px] text-slate-500 font-medium">C / I / U</div>
                  <div className="text-sm font-bold text-slate-900 mt-0.5">
                    {data.attempt.correct_count ?? 0} / {data.attempt.incorrect_count ?? 0} / {data.attempt.unanswered_count ?? 0}
                  </div>
                  <div className="text-[11px] text-slate-500">Correct / Wrong / Unanswered</div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 bg-slate-50">
                  <div className="text-[11px] text-slate-500 font-medium">Violations Recorded</div>
                  <div className={`text-sm font-bold mt-0.5 ${data.summary.total_violations > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                    {data.summary.total_violations} / {data.attempt.max_tab_warnings}
                  </div>
                  <div className="text-[11px] text-slate-500">{data.attempt.strict_mode ? 'Strict Mode ON' : 'Standard Mode'}</div>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 bg-slate-50">
                  <div className="text-[11px] text-slate-500 font-medium">Submission Reason</div>
                  <div className="text-xs font-bold text-slate-900 mt-0.5">{formatReason(data.attempt.submission_reason)}</div>
                  <div className="text-[11px] text-slate-500">{data.attempt.auto_submitted ? 'Auto-submitted' : 'Student submitted'}</div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-lg border border-slate-200 px-3 py-2 flex items-center justify-between">
                  <span className="text-slate-500">Started At</span>
                  <span className="font-medium text-slate-800">{formatTime(data.attempt.started_at)}</span>
                </div>
                <div className="rounded-lg border border-slate-200 px-3 py-2 flex items-center justify-between">
                  <span className="text-slate-500">Submitted At</span>
                  <span className="font-medium text-slate-800">{formatTime(data.attempt.submitted_at)}</span>
                </div>
              </div>

              {/* Event Counters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded-lg border border-slate-200 p-2.5 text-center">
                  <div className="text-lg font-bold text-slate-900">{data.summary.tab_switch_events}</div>
                  <div className="text-[11px] text-slate-500">Tab-Switch Events</div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5 text-center">
                  <div className="text-lg font-bold text-slate-900">{data.summary.fullscreen_exits}</div>
                  <div className="text-[11px] text-slate-500">Fullscreen Exits</div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5 text-center">
                  <div className="text-lg font-bold text-slate-900">{data.summary.copy_paste_attempts}</div>
                  <div className="text-[11px] text-slate-500">Copy/Paste Attempts</div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5 text-center">
                  <div className="text-lg font-bold text-slate-900">
                    {data.summary.context_menu_attempts + data.summary.print_save_attempts + data.summary.devtools_signals + data.summary.display_capture_signals}
                  </div>
                  <div className="text-[11px] text-slate-500">Other Signals</div>
                </div>
              </div>

              {data.summary.devices_used && data.summary.devices_used.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-slate-700">Device(s):</span>
                  {data.summary.devices_used.map((d) => (
                    <span key={d} className="rounded bg-white border border-slate-200 px-2 py-0.5 text-slate-700">
                      {d}
                    </span>
                  ))}
                  {((data.summary.screenshot_events || 0) > 0 || (data.summary.screen_recording_events || 0) > 0) && (
                    <span className="ml-auto font-semibold text-rose-700">
                      Native Capture Alerts: {(data.summary.screenshot_events || 0) + (data.summary.screen_recording_events || 0)}
                    </span>
                  )}
                </div>
              )}

              {/* Chronological Timeline */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600 mb-2">
                  Activity Timeline ({data.events.length})
                </h3>
                {data.events.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-500">
                    No activity events were logged for this attempt.
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
                    {data.events.map((ev) => (
                      <div key={ev.id} className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs hover:bg-slate-50">
                        <div className="flex items-start gap-2.5 min-w-0">
                          {ev.is_violation ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-red-600 mt-0.5 shrink-0" />
                          ) : ev.event_type === 'exam_completed' || ev.event_type === 'fullscreen_entered' || ev.event_type === 'native_security_enabled' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 mt-0.5 shrink-0" />
                          ) : (
                            <Clock className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-800">
                              {EVENT_LABELS[ev.event_type] || ev.event_type}
                              {ev.warning_number != null && (
                                <span className="ml-1.5 text-[11px] font-bold text-red-700 bg-red-50 px-1.5 py-0.5 rounded">
                                  Warning {ev.warning_number}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-2">
                              {ev.device_type && ev.device_type !== 'unknown' && (
                                <span>{ev.device_type} · {ev.browser || 'Browser'}</span>
                              )}
                              {ev.protection_level && (
                                <span className="capitalize">{ev.protection_level.replace(/_/g, ' ')}</span>
                              )}
                              {ev.submission_reason && (
                                <span>Reason: {formatReason(ev.submission_reason)}</span>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                          {formatTime(ev.event_timestamp || ev.created_at)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
