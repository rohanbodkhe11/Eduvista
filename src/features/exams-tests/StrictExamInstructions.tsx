import { useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  FileText,
  Maximize2,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { ExamSecuritySettings } from '../../types/erp';
import { detectExamDeviceEnvironment } from '../../utils/examDeviceSecurity';

export interface PrecheckExamData {
  id: string;
  title: string;
  subject_name: string;
  exam_category: string;
  mode: string;
  is_timed: boolean;
  duration_minutes: number;
  total_questions: number;
  max_marks: number;
  marks_per_question: number;
  negative_marking: boolean;
  negative_marks_per_wrong: number;
  unanswered_marks: number;
  starts_at?: string | null;
  ends_at?: string | null;
  instructions?: string;
  max_attempts: number;
  attempts_used: number;
  has_in_progress: boolean;
  current_violations: number;
  security: ExamSecuritySettings;
}

const STRICT_RULES = [
  'Do not switch to another browser tab or application during the examination.',
  'Do not minimize the examination window.',
  'Do not copy examination questions or text.',
  'Do not use browser printing or save the exam page.',
  'Do not take screenshots or record the examination screen.',
  'Do not open developer tools or inspect examination content.',
  'Do not refresh or close the examination page.',
  'Do not use another person or device to obtain answers.',
  'Do not communicate with others during the examination.',
  'Keep the examination page active until submission.',
];

interface Props {
  exam: PrecheckExamData;
  canStart: boolean;
  blockedReason: string | null;
  starting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirmStart: () => void;
}

function formatDateTime(value?: string | null): string {
  if (!value) return 'Flexible / Open';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'Flexible / Open';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function StrictExamInstructions({
  exam,
  canStart,
  blockedReason,
  starting,
  error,
  onCancel,
  onConfirmStart,
}: Props) {
  const [accepted, setAccepted] = useState(false);
  const deviceEnv = detectExamDeviceEnvironment();

  return (
    <div className="fixed inset-0 z-50 h-[100dvh] w-full bg-slate-950/95 text-slate-900 overflow-y-auto">
      <div className="min-h-full flex items-start justify-center p-3 sm:p-6 md:p-8">
        <div className="w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
          {/* Header Banner */}
          <div className="bg-slate-900 text-white px-5 py-5 sm:px-7 sm:py-6 flex items-start justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-300">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{exam.security.strict_mode ? 'Strict Exam Mode' : 'Examination Instructions'}</span>
              </div>
              <h1 className="text-xl sm:text-2xl font-bold leading-tight text-white">
                {exam.security.strict_mode ? 'STRICT EXAM MODE' : exam.title}
              </h1>
              <p className="text-xs sm:text-sm text-slate-300">
                Before starting, read and accept all examination rules.
              </p>
            </div>
            <button
              type="button"
              onClick={onCancel}
              disabled={starting}
              aria-label="Close instructions"
              className="w-9 h-9 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-4 sm:p-7 space-y-5">
            {blockedReason && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{blockedReason}</span>
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {exam.has_in_progress && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-800">
                You have an in-progress attempt for this examination. Your previously saved answers and remaining server timer will be restored automatically.
              </div>
            )}

            {/* Dynamic Exam Metadata Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 col-span-2">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Exam Name</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5 break-words">{exam.title}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 col-span-2">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Subject</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5 break-words">{exam.subject_name || 'General'}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Total Questions</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">{exam.total_questions}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Total Marks</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">{exam.max_marks}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 flex items-center gap-1">
                  <Clock className="w-3 h-3" /> Duration
                </div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">
                  {exam.is_timed ? `${exam.duration_minutes} mins` : 'Untimed'}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Negative Marking</div>
                <div className={`text-sm font-bold mt-0.5 ${exam.negative_marking ? 'text-red-700' : 'text-emerald-700'}`}>
                  {exam.negative_marking ? `-${exam.negative_marks_per_wrong} / wrong` : 'None'}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 col-span-2">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 flex items-center gap-1">
                  <Calendar className="w-3 h-3" /> Start Time
                </div>
                <div className="text-xs sm:text-sm font-semibold text-slate-800 mt-0.5">{formatDateTime(exam.starts_at)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 col-span-2">
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 flex items-center gap-1">
                  <Calendar className="w-3 h-3" /> End Time
                </div>
                <div className="text-xs sm:text-sm font-semibold text-slate-800 mt-0.5">{formatDateTime(exam.ends_at)}</div>
              </div>
            </div>

            {exam.instructions && exam.instructions.trim() && (
              <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3.5 sm:p-4">
                <div className="text-xs font-bold uppercase tracking-wide text-indigo-800 flex items-center gap-1.5 mb-1.5">
                  <FileText className="w-3.5 h-3.5" /> Exam-Specific Instructions
                </div>
                <p className="text-xs sm:text-sm text-slate-700 whitespace-pre-line leading-relaxed">{exam.instructions}</p>
              </div>
            )}

            {/* 10 Mandatory Rules */}
            <div className="rounded-xl border border-slate-200 p-4 sm:p-5 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-bold text-slate-900">Examination Rules</h2>
                {exam.security.strict_mode && (
                  <span className="text-[11px] font-semibold text-amber-800 bg-amber-100 px-2.5 py-1 rounded-md">
                    Max warnings: {exam.security.max_tab_warnings}
                    {exam.security.auto_submit_on_max_warnings ? ' (auto-submit enabled)' : ''}
                  </span>
                )}
              </div>
              <ol className="space-y-2 text-xs sm:text-sm text-slate-700">
                {STRICT_RULES.map((rule, idx) => (
                  <li key={idx} className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-700 font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                      {idx + 1}
                    </span>
                    <span className="leading-snug">{rule}</span>
                  </li>
                ))}
              </ol>
            </div>

            {/* Honest Device-Specific Protection & Limitations Notice */}
            <div
              className={`rounded-xl border p-3 text-[11px] sm:text-xs space-y-1 ${
                deviceEnv.protection_level === 'native_secure'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : deviceEnv.protection_level === 'mobile_browser_limited' || deviceEnv.protection_level === 'webview_limited'
                    ? 'border-amber-200 bg-amber-50 text-amber-900'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              <div className="font-semibold flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                  {deviceEnv.summary_label}
                </span>
                <span className="text-[10px] font-medium opacity-80">
                  {deviceEnv.os_name} · {deviceEnv.browser}
                </span>
              </div>
              <p>
                {exam.security.require_fullscreen && deviceEnv.supports_fullscreen
                  ? 'Clicking Start Examination will request browser fullscreen mode. '
                  : ''}
                {deviceEnv.honest_notice}
              </p>
            </div>

            {/* Mandatory Acceptance Checkbox */}
            <label className="flex items-start gap-3 p-3.5 rounded-xl border-2 border-slate-200 hover:border-indigo-400 cursor-pointer transition-colors bg-slate-50/40">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
                className="mt-0.5 h-5 w-5 accent-indigo-600 shrink-0"
              />
              <span className="text-sm font-semibold text-slate-900 select-none">
                I have read and agree to follow all examination rules.
              </span>
            </label>

            {/* Actions */}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={onCancel}
                disabled={starting}
                className="px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onConfirmStart}
                disabled={!accepted || !canStart || starting}
                className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <CheckCircle2 className="w-4 h-4" />
                {starting
                  ? 'Starting Examination...'
                  : exam.has_in_progress
                    ? 'Resume Examination'
                    : 'Start Examination'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
