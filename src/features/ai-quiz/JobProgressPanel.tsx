import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  Play,
  RefreshCw,
  StopCircle,
  XCircle,
} from 'lucide-react';
import type { QuizGenerationJob } from './types';

interface JobProgressPanelProps {
  job: QuizGenerationJob;
  running: boolean;
  onResume: (jobId: string) => void;
  onRetryFailed: (jobId: string) => void;
  onCancel: (jobId: string) => void;
  onOpenReview: (quizId: string) => void;
}

export function JobProgressPanel({
  job,
  running,
  onResume,
  onRetryFailed,
  onCancel,
  onOpenReview,
}: JobProgressPanelProps) {
  const hasPending = job.batches.some((b) => b.status === 'pending' || b.status === 'processing');
  const hasFailed = job.batches.some((b) => b.status === 'failed');

  const statusMeta: Record<string, { label: string; color: string }> = {
    queued: { label: 'Queued', color: 'text-blue-600 dark:text-blue-400' },
    processing: { label: 'Generating Batches', color: 'text-[#7C3AED] dark:text-purple-400' },
    review_required: { label: 'Ready for Review', color: 'text-emerald-600 dark:text-emerald-400' },
    partial: { label: 'Partial — Retry Available', color: 'text-amber-600 dark:text-amber-400' },
    failed: { label: 'Failed', color: 'text-rose-600 dark:text-rose-400' },
    cancelled: { label: 'Cancelled', color: 'text-slate-500' },
    completed: { label: 'Completed', color: 'text-emerald-600 dark:text-emerald-400' },
    approved: { label: 'Approved', color: 'text-emerald-600 dark:text-emerald-400' },
  };
  const meta = statusMeta[job.status] || { label: job.status, color: 'text-slate-600' };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`font-semibold ${meta.color}`}>{meta.label}</span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-500">{job.exam_category}</span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-500">{job.language}</span>
          </div>
          <h3 className="mt-1 font-display text-base font-bold text-[#101B3D] dark:text-white truncate">
            {job.title}
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
            {job.generated_count} / {job.requested_count} questions saved · Batch {job.completed_batches} / {job.total_batches} complete
            {job.failed_batches > 0 ? ` · ${job.failed_batches} failed` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {hasPending && !running && (
            <button
              type="button"
              onClick={() => onResume(job.id)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <Play className="h-3.5 w-3.5" /> Resume
            </button>
          )}
          {hasFailed && (
            <button
              type="button"
              onClick={() => onRetryFailed(job.id)}
              disabled={running}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} /> Retry Failed Batches
            </button>
          )}
          {hasPending && (
            <button
              type="button"
              onClick={() => onCancel(job.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <StopCircle className="h-3.5 w-3.5" /> Cancel
            </button>
          )}
          {job.quiz_id && job.generated_count > 0 && (
            <button
              type="button"
              onClick={() => onOpenReview(job.quiz_id!)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <Eye className="h-3.5 w-3.5" /> Review Questions ({job.generated_count})
            </button>
          )}
        </div>
      </div>

      {/* Real Database-Backed Progress Bar */}
      <div className="space-y-1.5">
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              job.status === 'failed'
                ? 'bg-rose-500'
                : job.status === 'partial'
                ? 'bg-amber-500'
                : job.status === 'review_required' || job.status === 'completed'
                ? 'bg-emerald-500'
                : 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED]'
            }`}
            style={{ width: `${Math.max(4, job.progress_percent)}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
          <span>
            {running ? 'Processing controlled batch safely in PostgreSQL...' : `Persistent Job ID: ${job.id.slice(0, 8)}`}
          </span>
          <span className="font-semibold text-[#101B3D] dark:text-white">{job.progress_percent}%</span>
        </div>
      </div>

      {/* Per-batch honest status grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2">
        {job.batches.map((b) => {
          const cls =
            b.status === 'completed'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300'
              : b.status === 'processing'
              ? 'border-purple-300 bg-purple-50 text-[#7C3AED] dark:border-purple-700 dark:bg-purple-950/30 dark:text-purple-300'
              : b.status === 'failed'
              ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-300'
              : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300';

          const Icon =
            b.status === 'completed'
              ? CheckCircle2
              : b.status === 'processing'
              ? Loader2
              : b.status === 'failed'
              ? XCircle
              : Clock;

          return (
            <div key={b.index} title={b.error || undefined} className={`rounded-lg border px-2.5 py-2 text-[11px] ${cls}`}>
              <div className="flex items-center justify-between gap-1 font-semibold">
                <span>B{b.index + 1}</span>
                <Icon className={`h-3.5 w-3.5 ${b.status === 'processing' ? 'animate-spin' : ''}`} />
              </div>
              <div className="mt-0.5 tabular-nums opacity-90">
                {b.status === 'completed' ? `${b.saved_count} saved` : `${b.count} Qs`}
              </div>
            </div>
          );
        })}
      </div>

      {/* Warnings / Insufficient Content / Last Error */}
      {(job.insufficient_content || job.warnings.length > 0) && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-700/50 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold">Content Coverage Notice</div>
            {job.warnings.map((w, i) => (
              <div key={i}>{w}</div>
            ))}
          </div>
        </div>
      )}

      {job.last_error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-200">
          <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{job.last_error}</span>
        </div>
      )}
    </div>
  );
}
