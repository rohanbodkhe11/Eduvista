import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  FileWarning,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Rocket,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { Batch, Course, Institute } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { SecureAssetImage } from './SecureAssetImage';

interface ChapterBucket {
  chapter_key: string;
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  chapter_number: number | null;
  topics: string[];
  easy_count: number;
  medium_count: number;
  hard_count: number;
  total_questions: number;
  published_count: number;
  unpublished_ready_count: number;
  invalid_count: number;
}

interface SubjectBucket {
  subject_key: string;
  exam_name: string;
  subject_name: string;
  subject_id: string | null;
  total_questions: number;
  published_count: number;
  unpublished_ready_count: number;
  invalid_count: number;
  chapters: ChapterBucket[];
}

interface ExamBucket {
  exam_name: string;
  total_questions: number;
  published_count: number;
  unpublished_ready_count: number;
  invalid_count: number;
  subjects: SubjectBucket[];
}

interface BulkPublishSummary {
  total_mcqs: number;
  total_exams: number;
  total_subjects: number;
  total_chapters: number;
  already_published: number;
  unpublished_ready: number;
  requiring_correction: number;
  missing_answers_or_invalid_options: number;
}

interface ValidationIssueItem {
  question_id: string;
  question_code: string | null;
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  stem_preview: string;
  reasons: string[];
  category: 'answer_or_options' | 'classification' | 'diagram' | 'duplicate' | 'approval' | 'type' | 'valid';
}

interface PublishJobFailedItem {
  question_id: string;
  question_code: string | null;
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  stem_preview: string;
  reasons: string[];
}

interface BulkPublishJob {
  id: string;
  mode: string;
  status: 'pending' | 'running' | 'paused' | 'completed' | 'completed_with_errors' | 'failed';
  scope: Record<string, unknown>;
  total_questions: number;
  cursor_index: number;
  processed_count: number;
  published_count: number;
  skipped_count: number;
  failed_count: number;
  remaining_count: number;
  current_exam: string | null;
  current_subject: string | null;
  current_chapter: string | null;
  failed_items: PublishJobFailedItem[];
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
  created_at: string;
}

interface ClassificationResponse {
  summary: BulkPublishSummary;
  exams: ExamBucket[];
  validation_issues: ValidationIssueItem[];
  total_validation_issues: number;
  latest_job: BulkPublishJob | null;
}

interface PreviewQuestionItem {
  id: string;
  question_code: string | null;
  stem: string;
  question_type: string;
  difficulty: string;
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  topic: string | null;
  approval_status: string | null;
  practice_published: boolean;
  valid: boolean;
  validation_reasons: string[];
  options: Array<{ id: string; label: string; text: string; is_correct: boolean }>;
  correct_answer_text: string | null;
  assets: Array<{ id: string; url: string; accessible: boolean }>;
}

interface Props {
  open: boolean;
  onClose: () => void;
  institutes?: Institute[];
  courses?: Course[];
  batches?: Batch[];
  onCompleted: () => void;
  onJumpToQuestion?: (questionCode: string) => void;
  onNotify: (msg: string) => void;
}

type ModalTab = 'classify' | 'preview' | 'issues';
type PublishMode = 'all_chapters' | 'selected_chapters' | 'selected_subjects' | 'only_unpublished';

const ISSUE_CATEGORY_LABELS: Record<string, string> = {
  all: 'All Issues',
  answer_or_options: 'Missing Answer / Options',
  diagram: 'Diagram / Image Error',
  classification: 'Missing Subject / Chapter',
  duplicate: 'Duplicate Question',
  approval: 'Rejected / Flagged',
  type: 'Unsupported Type',
};

export function BulkPublishChapterwiseModal({
  open,
  onClose,
  institutes = [],
  courses = [],
  batches = [],
  onCompleted,
  onJumpToQuestion,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<ModalTab>('classify');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ClassificationResponse | null>(null);
  const [expandedExams, setExpandedExams] = useState<Record<string, boolean>>({});

  // Scope & publishing settings
  const [approvePending, setApprovePending] = useState(true);
  const [skipAlreadyPublished, setSkipAlreadyPublished] = useState(true);
  const [scopeInstId, setScopeInstId] = useState('');
  const [scopeCourseId, setScopeCourseId] = useState('');
  const [scopeBatchId, setScopeBatchId] = useState('');
  const [scopeClass, setScopeClass] = useState('');

  // Selection state (stored by composite key: exam||subject||chapter and exam||subject)
  const [selectedChapterKeys, setSelectedChapterKeys] = useState<Set<string>>(() => new Set());
  const [selectedSubjectKeys, setSelectedSubjectKeys] = useState<Set<string>>(() => new Set());

  // Validation filter
  const [issueCategory, setIssueCategory] = useState<string>('all');

  // Preview state
  const [previewScope, setPreviewScope] = useState<PublishMode>('all_chapters');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewOffset, setPreviewOffset] = useState(0);
  const [previewData, setPreviewData] = useState<{
    total: number;
    valid_count: number;
    invalid_count: number;
    items: PreviewQuestionItem[];
  } | null>(null);

  // Active Resumable Job State
  const [activeJob, setActiveJob] = useState<BulkPublishJob | null>(null);
  const [startingJob, setStartingJob] = useState(false);
  const [steppingJob, setSteppingJob] = useState(false);
  const [pausingJob, setPausingJob] = useState(false);
  const [jobError, setJobError] = useState<string | null>(null);
  const loopAbortRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loopAbortRef.current = true;
    };
  }, []);

  const loadClassification = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set('approvePending', String(approvePending));
      if (scopeCourseId) qs.set('courseId', scopeCourseId);

      const res = await apiRequest<ClassificationResponse>(`/api/practice/bulk-publish/classification?${qs.toString()}`);
      if (!mountedRef.current) return;
      setData(res);
      setExpandedExams((prev) => {
        if (Object.keys(prev).length > 0) return prev;
        const init: Record<string, boolean> = {};
        for (const e of res.exams) init[e.exam_name] = true;
        return init;
      });
      if (res.latest_job) {
        setActiveJob((prev) => prev ?? res.latest_job);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load chapterwise MCQ classification.');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [open, approvePending, scopeCourseId, onNotify]);

  useEffect(() => {
    if (open) {
      void loadClassification();
    } else {
      loopAbortRef.current = true;
    }
  }, [open, loadClassification]);

  // All chapters / subjects lookup maps
  const allChaptersMap = useMemo(() => {
    const map = new Map<string, ChapterBucket>();
    if (!data) return map;
    for (const e of data.exams) {
      for (const s of e.subjects) {
        for (const c of s.chapters) {
          map.set(c.chapter_key, c);
        }
      }
    }
    return map;
  }, [data]);

  const allSubjectsMap = useMemo(() => {
    const map = new Map<string, SubjectBucket>();
    if (!data) return map;
    for (const e of data.exams) {
      for (const s of e.subjects) {
        map.set(s.subject_key, s);
      }
    }
    return map;
  }, [data]);

  const toggleChapter = (chapterKey: string, subject: SubjectBucket) => {
    setSelectedChapterKeys((prev) => {
      const next = new Set(prev);
      if (next.has(chapterKey)) next.delete(chapterKey);
      else next.add(chapterKey);

      setSelectedSubjectKeys((prevSubj) => {
        const nextSubj = new Set(prevSubj);
        const allInSubjChecked = subject.chapters.length > 0 && subject.chapters.every((c) => next.has(c.chapter_key));
        if (allInSubjChecked) nextSubj.add(subject.subject_key);
        else nextSubj.delete(subject.subject_key);
        return nextSubj;
      });
      return next;
    });
  };

  const toggleSubject = (subject: SubjectBucket) => {
    const currentlyAllChecked =
      selectedSubjectKeys.has(subject.subject_key) ||
      (subject.chapters.length > 0 && subject.chapters.every((c) => selectedChapterKeys.has(c.chapter_key)));

    setSelectedSubjectKeys((prev) => {
      const next = new Set(prev);
      if (currentlyAllChecked) next.delete(subject.subject_key);
      else next.add(subject.subject_key);
      return next;
    });
    setSelectedChapterKeys((prev) => {
      const next = new Set(prev);
      for (const c of subject.chapters) {
        if (currentlyAllChecked) next.delete(c.chapter_key);
        else next.add(c.chapter_key);
      }
      return next;
    });
  };

  const selectAllChapters = () => {
    setSelectedChapterKeys(new Set(allChaptersMap.keys()));
    setSelectedSubjectKeys(new Set(allSubjectsMap.keys()));
  };

  const selectChaptersWithUnpublished = () => {
    const nextCh = new Set<string>();
    const nextSub = new Set<string>();
    if (data) {
      for (const e of data.exams) {
        for (const s of e.subjects) {
          let allUnpubChecked = true;
          for (const c of s.chapters) {
            if (c.unpublished_ready_count > 0) nextCh.add(c.chapter_key);
            else allUnpubChecked = false;
          }
          if (allUnpubChecked && s.chapters.length > 0) nextSub.add(s.subject_key);
        }
      }
    }
    setSelectedChapterKeys(nextCh);
    setSelectedSubjectKeys(nextSub);
  };

  const clearSelection = () => {
    setSelectedChapterKeys(new Set());
    setSelectedSubjectKeys(new Set());
  };

  const selectedChaptersList = useMemo(() => {
    const out: Array<{ exam_name: string; subject_name: string; chapter_name: string }> = [];
    for (const key of selectedChapterKeys) {
      const c = allChaptersMap.get(key);
      if (c) {
        out.push({ exam_name: c.exam_name, subject_name: c.subject_name, chapter_name: c.chapter_name });
      }
    }
    return out;
  }, [selectedChapterKeys, allChaptersMap]);

  const selectedSubjectsList = useMemo(() => {
    const derivedKeys = new Set<string>(selectedSubjectKeys);
    for (const key of selectedChapterKeys) {
      const c = allChaptersMap.get(key);
      if (c) derivedKeys.add(`${c.exam_name}||${c.subject_name}`);
    }
    const out: Array<{ exam_name: string; subject_name: string }> = [];
    for (const sKey of derivedKeys) {
      const s = allSubjectsMap.get(sKey);
      if (s) out.push({ exam_name: s.exam_name, subject_name: s.subject_name });
    }
    return out;
  }, [selectedSubjectKeys, selectedChapterKeys, allChaptersMap, allSubjectsMap]);

  const buildScopePayload = (mode: PublishMode) => ({
    mode,
    selected_chapters: mode === 'selected_chapters' ? selectedChaptersList : [],
    selected_subjects: mode === 'selected_subjects' ? selectedSubjectsList : [],
    approve_pending: approvePending,
    skip_already_published: mode === 'only_unpublished' ? true : skipAlreadyPublished,
    institute_ids: scopeInstId ? [scopeInstId] : [],
    course_ids: scopeCourseId ? [scopeCourseId] : [],
    batch_ids: scopeBatchId ? [scopeBatchId] : [],
    class_standards: scopeClass.trim() ? [scopeClass.trim()] : [],
  });

  const loadPreview = useCallback(
    async (mode: PublishMode, offset = 0) => {
      setPreviewScope(mode);
      setPreviewOffset(offset);
      setPreviewLoading(true);
      setTab('preview');
      try {
        const res = await apiRequest<{
          total: number;
          valid_count: number;
          invalid_count: number;
          items: PreviewQuestionItem[];
        }>('/api/practice/bulk-publish/preview', {
          method: 'POST',
          body: JSON.stringify({
            mode,
            selected_chapters: mode === 'selected_chapters' ? selectedChaptersList : [],
            selected_subjects: mode === 'selected_subjects' ? selectedSubjectsList : [],
            approve_pending: approvePending,
            course_ids: scopeCourseId ? [scopeCourseId] : [],
            limit: 30,
            offset,
          }),
        });
        if (mountedRef.current) setPreviewData(res);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Unable to preview questions.');
      } finally {
        if (mountedRef.current) setPreviewLoading(false);
      }
    },
    [selectedChaptersList, selectedSubjectsList, approvePending, scopeCourseId, onNotify]
  );

  const runJobLoop = useCallback(
    async (jobId: string, resumeFlag = false) => {
      loopAbortRef.current = false;
      setSteppingJob(true);
      setJobError(null);
      let firstStep = true;
      try {
        while (!loopAbortRef.current && mountedRef.current) {
          const stepRes = await apiRequest<{ job: BulkPublishJob; done: boolean }>(
            `/api/practice/bulk-publish/jobs/${jobId}/step`,
            {
              method: 'POST',
              body: JSON.stringify({ batch_size: 50, resume: firstStep && resumeFlag }),
            }
          );
          firstStep = false;
          if (!mountedRef.current) return;
          setActiveJob(stepRes.job);

          if (stepRes.job.status === 'paused') {
            break;
          }
          if (stepRes.done || stepRes.job.status === 'completed' || stepRes.job.status === 'completed_with_errors') {
            if (stepRes.job.failed_count > 0) {
              onNotify(
                `Bulk publish finished: ${stepRes.job.published_count} published, ${stepRes.job.skipped_count} skipped, ${stepRes.job.failed_count} require correction.`
              );
            } else {
              onNotify(
                `Bulk publish completed: ${stepRes.job.published_count} question(s) published, ${stepRes.job.skipped_count} already live.`
              );
            }
            onCompleted();
            void loadClassification();
            break;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Publishing batch interrupted. You can safely resume without losing progress.';
        if (mountedRef.current) {
          setJobError(msg);
          onNotify(msg);
        }
      } finally {
        if (mountedRef.current) setSteppingJob(false);
      }
    },
    [loadClassification, onCompleted, onNotify]
  );

  const handleStartPublish = async (mode: PublishMode) => {
    if (mode === 'selected_chapters' && selectedChaptersList.length === 0) {
      onNotify('Select at least one chapter checkbox before publishing selected chapters.');
      return;
    }
    if (mode === 'selected_subjects' && selectedSubjectsList.length === 0) {
      onNotify('Select at least one subject before publishing selected subjects.');
      return;
    }
    setStartingJob(true);
    setJobError(null);
    try {
      const res = await apiRequest<{ job: BulkPublishJob }>('/api/practice/bulk-publish/jobs', {
        method: 'POST',
        body: JSON.stringify(buildScopePayload(mode)),
      });
      setActiveJob(res.job);
      setTab('classify');
      void runJobLoop(res.job.id, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not start bulk publishing job.';
      setJobError(msg);
      onNotify(msg);
    } finally {
      if (mountedRef.current) setStartingJob(false);
    }
  };

  const handlePauseJob = async () => {
    if (!activeJob) return;
    loopAbortRef.current = true;
    setPausingJob(true);
    try {
      const res = await apiRequest<{ job: BulkPublishJob }>(`/api/practice/bulk-publish/jobs/${activeJob.id}/pause`, {
        method: 'POST',
      });
      setActiveJob(res.job);
      onNotify('Bulk publishing paused. Remaining questions can be resumed safely anytime.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not pause job.');
    } finally {
      if (mountedRef.current) setPausingJob(false);
    }
  };

  const handleRetryFailed = async () => {
    if (!activeJob || activeJob.failed_count === 0) return;
    setStartingJob(true);
    setJobError(null);
    try {
      const res = await apiRequest<{ job: BulkPublishJob }>(`/api/practice/bulk-publish/jobs/${activeJob.id}/retry-failed`, {
        method: 'POST',
      });
      setActiveJob(res.job);
      void runJobLoop(res.job.id, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not create retry job.';
      setJobError(msg);
      onNotify(msg);
    } finally {
      if (mountedRef.current) setStartingJob(false);
    }
  };

  const filteredIssues = useMemo(() => {
    const list = data?.validation_issues || [];
    if (issueCategory === 'all') return list;
    return list.filter((i) => i.category === issueCategory);
  }, [data, issueCategory]);

  if (!open) return null;

  const summary = data?.summary;
  const pct =
    activeJob && activeJob.total_questions > 0
      ? Math.min(100, Math.round((activeJob.processed_count / activeJob.total_questions) * 100))
      : 0;
  const isResumableJob =
    activeJob && (activeJob.status === 'pending' || activeJob.status === 'running' || activeJob.status === 'paused');

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/65 p-2 sm:p-4 backdrop-blur-xs overflow-y-auto">
      <div className="my-2 sm:my-4 w-full max-w-6xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-4 bg-slate-50/80 dark:bg-slate-900/50">
          <div>
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#2563EB] to-[#7C3AED] text-white">
                <Rocket className="h-4 w-4" />
              </div>
              <h2 className="font-display text-base sm:text-lg font-bold text-[#101B3D] dark:text-white">
                Publish All MCQs Chapterwise to Students
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Automatically classifies approved Question Bank MCQs by Exam Type, Subject, and Chapter using live database records.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadClassification()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800 hover:text-slate-700"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-6 space-y-5 overflow-y-auto max-h-[82vh]">
          {/* Live Resumable Progress Panel */}
          {activeJob && (
            <div
              className={`rounded-xl border p-4 space-y-3 ${
                activeJob.status === 'completed'
                  ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/25'
                  : activeJob.status === 'completed_with_errors'
                  ? 'border-amber-300 bg-amber-50/70 dark:border-amber-800 dark:bg-amber-950/25'
                  : 'border-blue-300 bg-blue-50/70 dark:border-blue-800 dark:bg-blue-950/25'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#101B3D] dark:text-white">
                  {steppingJob ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#2563EB]" />
                  ) : activeJob.status === 'completed' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                  )}
                  <span>
                    Publishing: {activeJob.processed_count} / {activeJob.total_questions} ({pct}%)
                  </span>
                  <span className="rounded-md bg-white/80 dark:bg-slate-900/80 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                    {activeJob.status.replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {steppingJob ? (
                    <button
                      type="button"
                      disabled={pausingJob}
                      onClick={() => void handlePauseJob()}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                    >
                      <Pause className="h-3.5 w-3.5" /> Pause
                    </button>
                  ) : isResumableJob ? (
                    <button
                      type="button"
                      onClick={() => void runJobLoop(activeJob.id, true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Play className="h-3.5 w-3.5" /> Resume Publishing ({activeJob.remaining_count} remaining)
                    </button>
                  ) : null}

                  {!steppingJob && activeJob.failed_count > 0 && (
                    <button
                      type="button"
                      disabled={startingJob}
                      onClick={() => void handleRetryFailed()}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Retry Failed ({activeJob.failed_count}) Only
                    </button>
                  )}
                </div>
              </div>

              <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div
                  className={`h-full transition-all duration-300 ${
                    activeJob.failed_count > 0 && !steppingJob ? 'bg-amber-500' : 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED]'
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                <div className="rounded-lg bg-white/80 dark:bg-slate-900/70 px-3 py-2">
                  <div className="text-[11px] text-slate-500">Published Successfully</div>
                  <div className="font-mono font-bold text-emerald-600">{activeJob.published_count}</div>
                </div>
                <div className="rounded-lg bg-white/80 dark:bg-slate-900/70 px-3 py-2">
                  <div className="text-[11px] text-slate-500">Skipped (Already Live)</div>
                  <div className="font-mono font-bold text-[#2563EB]">{activeJob.skipped_count}</div>
                </div>
                <div className="rounded-lg bg-white/80 dark:bg-slate-900/70 px-3 py-2">
                  <div className="text-[11px] text-slate-500">Failed Validation</div>
                  <div className="font-mono font-bold text-rose-600">{activeJob.failed_count}</div>
                </div>
                <div className="rounded-lg bg-white/80 dark:bg-slate-900/70 px-3 py-2">
                  <div className="text-[11px] text-slate-500">Remaining</div>
                  <div className="font-mono font-bold text-slate-700 dark:text-slate-200">{activeJob.remaining_count}</div>
                </div>
                <div className="col-span-2 sm:col-span-1 rounded-lg bg-white/80 dark:bg-slate-900/70 px-3 py-2">
                  <div className="text-[11px] text-slate-500">Current Subject & Chapter</div>
                  <div className="truncate font-semibold text-[#101B3D] dark:text-white">
                    {activeJob.current_subject ? `${activeJob.current_subject} · ${activeJob.current_chapter || ''}` : 'Queued'}
                  </div>
                </div>
              </div>

              {jobError && (
                <div className="rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {jobError}
                </div>
              )}

              {activeJob.failed_items.length > 0 && !steppingJob && (
                <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-white/90 dark:bg-slate-900/80 p-3 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-amber-800 dark:text-amber-300">
                    <span>{activeJob.failed_items.length} question(s) failed validation and were NOT published:</span>
                    <button
                      type="button"
                      onClick={() => setTab('issues')}
                      className="text-[#2563EB] hover:underline font-semibold"
                    >
                      Open Full Validation Report
                    </button>
                  </div>
                  <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {activeJob.failed_items.slice(0, 15).map((f) => (
                      <div key={f.question_id} className="py-1.5 flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <span className="font-mono font-bold text-[#2563EB] mr-2">{f.question_code || 'QB'}</span>
                          <span className="text-slate-600 dark:text-slate-300">
                            {f.subject_name} · {f.chapter_name}: {f.reasons.join(' ')}
                          </span>
                        </div>
                        {f.question_code && onJumpToQuestion && (
                          <button
                            type="button"
                            onClick={() => {
                              onJumpToQuestion(f.question_code!);
                              onClose();
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2563EB] hover:underline"
                          >
                            Fix <ExternalLink className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 7-Metric Bulk Publishing Dashboard Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
            {[
              { label: 'Total Available MCQs', value: summary?.total_mcqs ?? '—', tone: 'text-[#101B3D] dark:text-white' },
              { label: 'Total Subjects', value: summary?.total_subjects ?? '—', tone: 'text-[#2563EB]' },
              { label: 'Total Chapters', value: summary?.total_chapters ?? '—', tone: 'text-[#7C3AED]' },
              { label: 'Already Published', value: summary?.already_published ?? '—', tone: 'text-emerald-600' },
              { label: 'Unpublished Ready', value: summary?.unpublished_ready ?? '—', tone: 'text-teal-600' },
              { label: 'Requiring Correction', value: summary?.requiring_correction ?? '—', tone: 'text-amber-600' },
              {
                label: 'Missing Answer / Options',
                value: summary?.missing_answers_or_invalid_options ?? '—',
                tone: 'text-rose-600',
              },
            ].map((k) => (
              <div
                key={k.label}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3"
              >
                <div className="text-[11px] font-medium text-slate-500 leading-tight">{k.label}</div>
                <div className={`mt-1.5 font-display text-xl font-bold tabular-nums ${k.tone}`}>{k.value}</div>
              </div>
            ))}
          </div>

          {/* Modal Sub-Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setTab('classify')}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
                  tab === 'classify'
                    ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                <Layers className="h-3.5 w-3.5" /> Classification & Bulk Actions
              </button>
              <button
                type="button"
                onClick={() => void loadPreview(selectedChaptersList.length > 0 ? 'selected_chapters' : 'all_chapters', 0)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
                  tab === 'preview'
                    ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                <Eye className="h-3.5 w-3.5" /> Preview Questions Before Publishing
              </button>
              <button
                type="button"
                onClick={() => setTab('issues')}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
                  tab === 'issues'
                    ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                <FileWarning className="h-3.5 w-3.5" /> Validation Report ({data?.total_validation_issues ?? 0})
              </button>
            </div>
          </div>

          {loading && !data ? (
            <div className="flex items-center justify-center p-12 text-sm text-slate-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Classifying Question Bank records...
            </div>
          ) : tab === 'classify' ? (
            <div className="space-y-4">
              {/* Target Visibility Scope & Safety Options */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="font-bold text-[#101B3D] dark:text-white">
                    Publishing Rules & Student Visibility Scope (optional — leave blank for all authorized students)
                  </span>
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={approvePending}
                        onChange={(e) => setApprovePending(e.target.checked)}
                      />
                      Auto-approve pending valid questions
                    </label>
                    <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={skipAlreadyPublished}
                        onChange={(e) => setSkipAlreadyPublished(e.target.checked)}
                      />
                      Skip already published (prevent duplicates)
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  {institutes.length > 0 && (
                    <select
                      value={scopeInstId}
                      onChange={(e) => setScopeInstId(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2"
                    >
                      <option value="">All Institutes</option>
                      {institutes.map((i) => (
                        <option key={i.id} value={i.id}>{i.name}</option>
                      ))}
                    </select>
                  )}
                  {courses.length > 0 && (
                    <select
                      value={scopeCourseId}
                      onChange={(e) => setScopeCourseId(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2"
                    >
                      <option value="">All Courses</option>
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  )}
                  {batches.length > 0 && (
                    <select
                      value={scopeBatchId}
                      onChange={(e) => setScopeBatchId(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2"
                    >
                      <option value="">All Batches</option>
                      {batches.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                  )}
                  <input
                    value={scopeClass}
                    onChange={(e) => setScopeClass(e.target.value)}
                    placeholder="Class / Standard (optional, e.g. 12)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2"
                  />
                </div>
              </div>

              {/* Primary 5 Action Buttons */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-semibold text-slate-600 dark:text-slate-300">
                    Selected: <span className="text-[#2563EB] font-bold">{selectedChaptersList.length}</span> chapter(s) across{' '}
                    <span className="text-[#7C3AED] font-bold">{selectedSubjectsList.length}</span> subject(s)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={selectAllChapters}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Select All Chapters
                    </button>
                    <button
                      type="button"
                      onClick={selectChaptersWithUnpublished}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Select Unpublished Chapters
                    </button>
                    <button
                      type="button"
                      onClick={clearSelection}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-semibold text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-xs">
                  <button
                    type="button"
                    disabled={startingJob || steppingJob || !summary || summary.total_mcqs === 0}
                    onClick={() => void handleStartPublish('all_chapters')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-3 py-2.5 font-semibold text-white hover:opacity-95 disabled:opacity-50"
                  >
                    <Rocket className="h-3.5 w-3.5" /> Publish All Chapters
                  </button>

                  <button
                    type="button"
                    disabled={startingJob || steppingJob || selectedChaptersList.length === 0}
                    onClick={() => void handleStartPublish('selected_chapters')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Publish Selected Chapters ({selectedChaptersList.length})
                  </button>

                  <button
                    type="button"
                    disabled={startingJob || steppingJob || selectedSubjectsList.length === 0}
                    onClick={() => void handleStartPublish('selected_subjects')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#101B3D] dark:bg-slate-700 px-3 py-2.5 font-semibold text-white hover:opacity-95 disabled:opacity-50"
                  >
                    <BookOpenCheck className="h-3.5 w-3.5" /> Publish Selected Subjects ({selectedSubjectsList.length})
                  </button>

                  <button
                    type="button"
                    disabled={startingJob || steppingJob || !summary || summary.unpublished_ready === 0}
                    onClick={() => void handleStartPublish('only_unpublished')}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-300 dark:border-teal-700 bg-teal-50 dark:bg-teal-950/30 px-3 py-2.5 font-semibold text-teal-800 dark:text-teal-300 hover:bg-teal-100 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Publish Only Unpublished ({summary?.unpublished_ready ?? 0})
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void loadPreview(selectedChaptersList.length > 0 ? 'selected_chapters' : 'all_chapters', 0)
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2.5 font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Eye className="h-3.5 w-3.5" /> Preview Questions
                  </button>
                </div>
              </div>

              {/* Automatic Exam Type -> Subject -> Chapter Classification Tree */}
              {(!data || data.exams.length === 0) ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
                  No active questions found in the Question Bank.
                </div>
              ) : (
                <div className="space-y-4">
                  {data.exams.map((exam) => {
                    const isOpen = expandedExams[exam.exam_name] !== false;
                    return (
                      <div
                        key={exam.exam_name}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => setExpandedExams((p) => ({ ...p, [exam.exam_name]: !isOpen }))}
                          className="w-full flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900/60 px-4 py-3 text-left"
                        >
                          <div className="flex items-center gap-2">
                            {isOpen ? <ChevronDown className="h-4 w-4 text-slate-500" /> : <ChevronRight className="h-4 w-4 text-slate-500" />}
                            <span className="font-display text-sm sm:text-base font-bold text-[#101B3D] dark:text-white">
                              {exam.exam_name}
                            </span>
                            <span className="text-xs text-slate-500">({exam.subjects.length} subject(s))</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                            <span className="rounded-md bg-slate-200/80 dark:bg-slate-800 px-2 py-0.5 text-slate-700 dark:text-slate-200">
                              Total: {exam.total_questions}
                            </span>
                            <span className="rounded-md bg-emerald-100 dark:bg-emerald-950/50 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                              Published: {exam.published_count}
                            </span>
                            <span className="rounded-md bg-blue-100 dark:bg-blue-950/50 px-2 py-0.5 text-[#2563EB] dark:text-blue-300">
                              Ready: {exam.unpublished_ready_count}
                            </span>
                            {exam.invalid_count > 0 && (
                              <span className="rounded-md bg-rose-100 dark:bg-rose-950/50 px-2 py-0.5 text-rose-700 dark:text-rose-300">
                                Needs Fix: {exam.invalid_count}
                              </span>
                            )}
                          </div>
                        </button>

                        {isOpen && (
                          <div className="divide-y divide-slate-100 dark:divide-slate-800">
                            {exam.subjects.map((subject) => {
                              const allChecked =
                                subject.chapters.length > 0 &&
                                subject.chapters.every((c) => selectedChapterKeys.has(c.chapter_key));
                              const someChecked =
                                !allChecked && subject.chapters.some((c) => selectedChapterKeys.has(c.chapter_key));
                              return (
                                <div key={subject.subject_key} className="p-4 space-y-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <label className="inline-flex items-center gap-2.5 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={allChecked}
                                        ref={(el) => {
                                          if (el) el.indeterminate = someChecked;
                                        }}
                                        onChange={() => toggleSubject(subject)}
                                      />
                                      <span className="font-display text-sm font-bold text-[#101B3D] dark:text-white">
                                        {subject.subject_name}
                                      </span>
                                      <span className="text-xs text-slate-500">({subject.chapters.length} chapters)</span>
                                    </label>
                                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                                      <span className="text-slate-500">Total {subject.total_questions}</span>
                                      <span className="text-emerald-600 font-semibold">Pub {subject.published_count}</span>
                                      <span className="text-[#2563EB] font-semibold">Ready {subject.unpublished_ready_count}</span>
                                      {subject.invalid_count > 0 && (
                                        <span className="text-rose-600 font-semibold">Invalid {subject.invalid_count}</span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                                    {subject.chapters.map((ch) => {
                                      const checked = selectedChapterKeys.has(ch.chapter_key);
                                      return (
                                        <label
                                          key={ch.chapter_key}
                                          className={`flex flex-col justify-between gap-2 rounded-xl border p-3 text-xs cursor-pointer transition-colors ${
                                            checked
                                              ? 'border-[#2563EB] bg-blue-50/50 dark:bg-blue-950/25'
                                              : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50/70 dark:hover:bg-slate-900/40'
                                          }`}
                                        >
                                          <div className="flex items-start gap-2">
                                            <input
                                              type="checkbox"
                                              className="mt-0.5 shrink-0"
                                              checked={checked}
                                              onChange={() => toggleChapter(ch.chapter_key, subject)}
                                            />
                                            <div className="min-w-0 flex-1">
                                              <div className="font-semibold text-[#101B3D] dark:text-white leading-snug">
                                                {ch.chapter_number != null ? `${ch.chapter_number}. ` : ''}
                                                {ch.chapter_name}
                                              </div>
                                              {ch.topics.length > 0 && (
                                                <div className="mt-1 truncate text-[11px] text-slate-500">
                                                  Topics: {ch.topics.slice(0, 3).join(', ')}
                                                  {ch.topics.length > 3 ? ` +${ch.topics.length - 3}` : ''}
                                                </div>
                                              )}
                                            </div>
                                          </div>

                                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800/80 text-[11px]">
                                            <span className="text-slate-500">
                                              E:{ch.easy_count} · M:{ch.medium_count} · H:{ch.hard_count}
                                            </span>
                                            <div className="flex items-center gap-2 font-mono font-semibold">
                                              <span className="text-emerald-600">{ch.published_count} pub</span>
                                              {ch.unpublished_ready_count > 0 && (
                                                <span className="text-[#2563EB]">{ch.unpublished_ready_count} ready</span>
                                              )}
                                              {ch.invalid_count > 0 && (
                                                <span className="text-rose-600">{ch.invalid_count} fix</span>
                                              )}
                                            </div>
                                          </div>
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : tab === 'preview' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">Preview Scope:</span>
                  {(
                    [
                      { id: 'all_chapters', label: 'All Chapters' },
                      { id: 'only_unpublished', label: 'Only Unpublished' },
                      ...(selectedChaptersList.length > 0 ? [{ id: 'selected_chapters', label: `Selected Chapters (${selectedChaptersList.length})` }] : []),
                      ...(selectedSubjectsList.length > 0 ? [{ id: 'selected_subjects', label: `Selected Subjects (${selectedSubjectsList.length})` }] : []),
                    ] as Array<{ id: PublishMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => void loadPreview(opt.id, 0)}
                      className={`rounded-lg px-2.5 py-1.5 font-semibold ${
                        previewScope === opt.id
                          ? 'bg-[#2563EB] text-white'
                          : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {previewData && (
                  <div className="flex flex-wrap items-center gap-3 font-semibold">
                    <span>Matching: {previewData.total}</span>
                    <span className="text-emerald-600">Valid: {previewData.valid_count}</span>
                    <span className="text-rose-600">Invalid: {previewData.invalid_count}</span>
                  </div>
                )}
              </div>

              {previewLoading ? (
                <div className="flex items-center justify-center p-12 text-sm text-slate-500 gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading question preview...
                </div>
              ) : !previewData || previewData.items.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
                  No matching questions for this preview filter.
                </div>
              ) : (
                <div className="space-y-3">
                  {previewData.items.map((q) => (
                    <div
                      key={q.id}
                      className={`rounded-xl border p-4 space-y-2.5 text-xs ${
                        q.valid
                          ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]'
                          : 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-[#2563EB]">{q.question_code || 'QB'}</span>
                          <span className="text-slate-500">
                            {q.exam_name} · {q.subject_name} · {q.chapter_name}
                            {q.topic ? ` · ${q.topic}` : ''}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 capitalize">{q.difficulty}</span>
                          {q.practice_published && (
                            <span className="rounded bg-blue-100 dark:bg-blue-950/50 px-2 py-0.5 font-semibold text-[#2563EB]">
                              Already Published
                            </span>
                          )}
                          <span
                            className={`rounded px-2 py-0.5 font-semibold ${
                              q.valid
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : 'bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                            }`}
                          >
                            {q.valid ? 'Ready' : 'Requires Correction'}
                          </span>
                        </div>
                      </div>

                      <div className="text-sm font-medium text-[#101B3D] dark:text-white whitespace-pre-wrap">
                        {q.stem || '(Empty question text)'}
                      </div>

                      {q.assets.length > 0 && (
                        <div className="flex flex-wrap gap-3">
                          {q.assets.map((a) => (
                            <div key={a.id} className="space-y-1">
                              <SecureAssetImage url={a.url} alt="Question diagram" thumbClassName="max-h-32 w-auto rounded border" />
                              {!a.accessible && (
                                <div className="text-[11px] font-semibold text-rose-600">Broken image reference</div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {q.options.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {q.options.map((o) => (
                            <div
                              key={o.id}
                              className={`rounded-lg border px-3 py-1.5 ${
                                o.is_correct
                                  ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30 font-semibold'
                                  : 'border-slate-200 dark:border-slate-800'
                              }`}
                            >
                              <span className="font-mono font-bold mr-1.5">{o.label}.</span>
                              {o.text || '(Empty option)'}
                            </div>
                          ))}
                        </div>
                      )}

                      {!q.valid && q.validation_reasons.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-100/70 dark:bg-rose-950/40 px-3 py-2 text-rose-800 dark:text-rose-200">
                          <span>{q.validation_reasons.join(' ')}</span>
                          {q.question_code && onJumpToQuestion && (
                            <button
                              type="button"
                              onClick={() => {
                                onJumpToQuestion(q.question_code!);
                                onClose();
                              }}
                              className="inline-flex items-center gap-1 font-semibold underline"
                            >
                              Fix in Question Bank <ExternalLink className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs">
                    <span className="text-slate-500">
                      Showing {previewOffset + 1}–{Math.min(previewOffset + previewData.items.length, previewData.total)} of{' '}
                      {previewData.total}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={previewOffset === 0}
                        onClick={() => void loadPreview(previewScope, Math.max(0, previewOffset - 30))}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-semibold disabled:opacity-40"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={previewOffset + 30 >= previewData.total}
                        onClick={() => void loadPreview(previewScope, previewOffset + 30)}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-semibold disabled:opacity-40"
                      >
                        Next
                      </button>
                      <button
                        type="button"
                        disabled={startingJob || steppingJob || previewData.valid_count === 0}
                        onClick={() => void handleStartPublish(previewScope)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <Rocket className="h-3.5 w-3.5" /> Publish Valid Questions ({previewData.valid_count})
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Validation Report Tab */
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(ISSUE_CATEGORY_LABELS).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setIssueCategory(key)}
                      className={`rounded-lg px-2.5 py-1.5 font-semibold ${
                        issueCategory === key
                          ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredIssues.length === 0 ? (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20 p-8 text-center space-y-2">
                  <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
                  <div className="font-display text-sm font-bold text-emerald-800 dark:text-emerald-300">
                    All questions in this view pass strict validation
                  </div>
                  <p className="text-xs text-slate-500">
                    Every MCQ has valid text, subject, chapter, options, verified answer key, and accessible diagram assets.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>
                      Questions below are left unpublished so students never encounter broken answers, missing options, or unreadable diagrams.
                    </span>
                  </div>
                  {filteredIssues.map((issue) => (
                    <div
                      key={issue.question_id}
                      className="rounded-xl border border-rose-200 dark:border-rose-800/60 bg-white dark:bg-[#0E1733] p-3.5 text-xs space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-[#2563EB]">{issue.question_code || 'QB'}</span>
                          <span className="font-semibold text-slate-700 dark:text-slate-200">
                            {issue.exam_name} · {issue.subject_name} · {issue.chapter_name}
                          </span>
                        </div>
                        {issue.question_code && onJumpToQuestion && (
                          <button
                            type="button"
                            onClick={() => {
                              onJumpToQuestion(issue.question_code!);
                              onClose();
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] px-2.5 py-1 font-semibold text-white hover:bg-blue-700"
                          >
                            Edit Question <ExternalLink className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <p className="text-slate-600 dark:text-slate-300 line-clamp-2">{issue.stem_preview}</p>
                      <ul className="list-disc pl-5 text-rose-600 dark:text-rose-400 font-medium space-y-0.5">
                        {issue.reasons.map((r, idx) => (
                          <li key={idx}>{r}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
