import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardList,
  Database,
  Edit3,
  FileEdit,
  Loader2,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Batch, Chapter, Course, Institute, QuestionItem, Quiz, Subject } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';
import { CreateQuizWizard } from './CreateQuizWizard';
import { JobProgressPanel } from './JobProgressPanel';
import { QuestionReviewEditor } from './QuestionReviewEditor';
import { QuizAnalyticsPanel } from './QuizAnalyticsPanel';
import { QuestionBankImportPanel } from './QuestionBankImportPanel';
import { ChapterQuizBuilder } from './ChapterQuizBuilder';
import { QUESTION_TYPE_LABELS, type QuizGenerationJob } from './types';

type DashboardTab =
  | 'create'
  | 'chapter_quiz'
  | 'my'
  | 'draft'
  | 'published'
  | 'completed'
  | 'analytics'
  | 'bank';

interface AiQuizPageProps {
  institutes?: Institute[];
  courses: Course[];
  subjects: Subject[];
  chapters: Chapter[];
  batches?: Batch[];
  onNotify: (msg: string) => void;
}

export function AiQuizPage({
  institutes = [],
  courses,
  subjects,
  chapters,
  batches = [],
  onNotify,
}: AiQuizPageProps) {
  const [tab, setTab] = useState<DashboardTab>('create');
  const [reviewQuizId, setReviewQuizId] = useState<string | null>(null);
  const [analyticsQuizId, setAnalyticsQuizId] = useState<string | null>(null);

  // Generation Jobs & Durable Runner
  const [jobs, setJobs] = useState<QuizGenerationJob[]>([]);
  const [runningJobId, setRunningJobId] = useState<string | null>(null);
  const activeRunRef = useRef<string | null>(null);

  // Quiz Lists
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [loadingQuizzes, setLoadingQuizzes] = useState(false);
  const [quizSearch, setQuizSearch] = useState('');

  // Reusable Question Bank
  const [bank, setBank] = useState<QuestionItem[]>([]);
  const [loadingBank, setLoadingBank] = useState(false);
  const [bankStatus, setBankStatus] = useState<'all' | 'pending_review' | 'approved'>('all');

  const loadJobs = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: QuizGenerationJob[] }>('/api/quiz-generator/jobs');
      setJobs(res.items);
    } catch {
      // Ignore silent background fetch failure
    }
  }, []);

  const loadQuizzes = useCallback(async (targetTab: string, search = '') => {
    setLoadingQuizzes(true);
    try {
      const qs = new URLSearchParams({ tab: targetTab });
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ items: Quiz[] }>(`/api/quiz-generator/quizzes?${qs.toString()}`);
      setQuizzes(res.items);
    } finally {
      setLoadingQuizzes(false);
    }
  }, []);

  const loadBank = useCallback(async () => {
    setLoadingBank(true);
    try {
      const res = await apiRequest<{ items: QuestionItem[] }>(`/api/questions?status=${bankStatus}`);
      setBank(res.items);
    } finally {
      setLoadingBank(false);
    }
  }, [bankStatus]);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  useEffect(() => {
    if (tab === 'my' || tab === 'draft' || tab === 'published' || tab === 'completed') {
      loadQuizzes(tab, quizSearch);
    } else if (tab === 'bank') {
      loadBank();
    }
  }, [tab, quizSearch, loadQuizzes, loadBank]);

  // Drives a durable generation job with up to 2 parallel fast batches (zero 504 timeout!)
  const runJobBatches = useCallback(
    async (jobId: string) => {
      if (activeRunRef.current === jobId) return;
      activeRunRef.current = jobId;
      setRunningJobId(jobId);

      try {
        let keepGoing = true;
        let safetyCounter = 0;
        let finalJob: QuizGenerationJob | null = null;

        while (keepGoing && activeRunRef.current === jobId && safetyCounter < 20) {
          safetyCounter++;
          const workers = [0, 1].map(() =>
            apiRequest<{ job: QuizGenerationJob; processed: boolean }>(
              `/api/quiz-generator/jobs/${jobId}/process-batch`,
              { method: 'POST', body: JSON.stringify({}) }
            )
          );
          const settled = await Promise.allSettled(workers);
          let anyProcessed = false;
          let latest: QuizGenerationJob | null = null;

          for (const item of settled) {
            if (item.status === 'fulfilled') {
              if (item.value.processed) anyProcessed = true;
              const j = item.value.job;
              if (!latest || j.generated_count >= latest.generated_count) {
                latest = j;
              }
            }
          }

          if (!latest) {
            const firstErr = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
            throw firstErr?.reason || new Error('Batch worker paused.');
          }

          finalJob = latest;
          setJobs((prev) => {
            const exists = prev.some((j) => j.id === jobId);
            return exists ? prev.map((j) => (j.id === jobId ? latest! : j)) : [latest!, ...prev];
          });

          const hasPending = latest.batches.some((b) => b.status === 'pending');
          if (!anyProcessed || !hasPending) {
            keepGoing = false;
          }
        }

        if (finalJob) {
          if (finalJob.status === 'review_required' && finalJob.quiz_id) {
            onNotify(`Quiz ready! ${finalJob.generated_count} question(s) generated — opening review editor.`);
            setReviewQuizId(finalJob.quiz_id);
          } else if (finalJob.status === 'partial') {
            onNotify(`Saved ${finalJob.generated_count} question(s). Some batches failed — you can retry only failed batches.`);
          } else if (finalJob.status === 'failed') {
            onNotify('Generation failed. Check the error notice and retry.');
          }
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Batch worker paused. Click Resume to continue.');
        await loadJobs();
      } finally {
        if (activeRunRef.current === jobId) {
          activeRunRef.current = null;
          setRunningJobId(null);
        }
      }
    },
    [onNotify, loadJobs]
  );

  const handleJobCreated = (job: QuizGenerationJob) => {
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
    runJobBatches(job.id);
  };

  const handleQuizExtracted = useCallback(
    (quizId: string, count: number) => {
      onNotify(`Extracted ${count} question(s) — review answer keys and publish.`);
      setReviewQuizId(quizId);
    },
    [onNotify]
  );

  const handleRetryFailed = async (jobId: string) => {
    try {
      const res = await apiRequest<{ job: QuizGenerationJob; reset: number }>(
        `/api/quiz-generator/jobs/${jobId}/retry-failed`,
        { method: 'POST' }
      );
      setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
      if (res.reset > 0) {
        onNotify(`Retrying ${res.reset} failed batch(es) safely without duplicating saved questions.`);
        runJobBatches(jobId);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to retry failed batches.');
    }
  };

  const handleCancelJob = async (jobId: string) => {
    if (activeRunRef.current === jobId) {
      activeRunRef.current = null;
      setRunningJobId(null);
    }
    try {
      const res = await apiRequest<{ job: QuizGenerationJob }>(
        `/api/quiz-generator/jobs/${jobId}/cancel`,
        { method: 'POST' }
      );
      setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
      onNotify('Remaining batches cancelled. Already-saved questions are kept.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to cancel job.');
    }
  };

  const handleDeleteQuiz = async (quizId: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; closed?: boolean; message?: string }>(
        `/api/quiz-generator/quizzes/${quizId}`,
        { method: 'DELETE' }
      );
      onNotify(res.message || 'Quiz deleted.');
      loadQuizzes(tab, quizSearch);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to remove quiz.');
    }
  };

  const updateBankStatus = async (id: string, status: 'approved' | 'rejected') => {
    try {
      await apiRequest(`/api/questions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ approval_status: status }),
      });
      onNotify(status === 'approved' ? 'Question approved.' : 'Question rejected.');
      loadBank();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update question.');
    }
  };

  const deleteBankQ = async (id: string) => {
    try {
      await apiRequest(`/api/questions/${id}`, { method: 'DELETE' });
      onNotify('Question removed.');
      loadBank();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to delete question.');
    }
  };

  if (reviewQuizId) {
    return (
      <QuestionReviewEditor
        quizId={reviewQuizId}
        institutes={institutes}
        courses={courses}
        batches={batches}
        onBack={() => {
          setReviewQuizId(null);
          loadJobs();
          if (tab !== 'create' && tab !== 'analytics' && tab !== 'bank') {
            loadQuizzes(tab, quizSearch);
          }
        }}
        onPublished={() => {
          setReviewQuizId(null);
          setTab('published');
          loadQuizzes('published');
          loadJobs();
        }}
        onNotify={onNotify}
      />
    );
  }

  const activeJobs = jobs.filter(
    (j) =>
      j.status === 'queued' ||
      j.status === 'processing' ||
      j.status === 'partial' ||
      j.status === 'failed' ||
      j.status === 'review_required'
  );

  const TABS: Array<{ id: DashboardTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'create', label: 'Create New Quiz', icon: Sparkles },
    { id: 'chapter_quiz', label: 'Chapter-Wise Quiz', icon: BookOpen },
    { id: 'my', label: 'My Quizzes', icon: ClipboardList },
    { id: 'draft', label: 'Draft Quizzes', icon: FileEdit },
    { id: 'published', label: 'Published Quizzes', icon: Send },
    { id: 'completed', label: 'Completed Quizzes', icon: CheckCircle2 },
    { id: 'analytics', label: 'Quiz Analytics', icon: BarChart3 },
    { id: 'bank', label: 'Question Bank', icon: Database },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="no-print flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#101B3D] dark:text-white">
            AI Quiz Generator
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Create, review, publish, and analyze MHT-CET, JEE, NEET & HSC quizzes powered by durable batch generation.
          </p>
        </div>
      </div>

      {/* Responsive Module Tabs */}
      <div className="no-print overflow-x-auto pb-1">
        <div className="inline-flex min-w-max gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-1.5">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition whitespace-nowrap ${
                  active
                    ? 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Active / Recoverable Generation Jobs Banner */}
      {tab === 'create' && activeJobs.length > 0 && (
        <div className="space-y-3">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Generation Jobs (Persistent — Safe Across Refresh)
          </div>
          {activeJobs.slice(0, 3).map((job) => (
            <JobProgressPanel
              key={job.id}
              job={job}
              running={runningJobId === job.id}
              onResume={runJobBatches}
              onRetryFailed={handleRetryFailed}
              onCancel={handleCancelJob}
              onOpenReview={(qid) => setReviewQuizId(qid)}
            />
          ))}
        </div>
      )}

      {/* Tab Content */}
      {tab === 'create' && (
        <CreateQuizWizard
          institutes={institutes}
          courses={courses}
          subjects={subjects}
          chapters={chapters}
          onJobCreated={handleJobCreated}
          onQuizExtracted={handleQuizExtracted}
          onNotify={onNotify}
        />
      )}

      {tab === 'chapter_quiz' && (
        <ChapterQuizBuilder
          institutes={institutes}
          courses={courses}
          batches={batches}
          onCreated={(quizId) => {
            setReviewQuizId(quizId);
            loadQuizzes('published');
          }}
          onNotify={onNotify}
        />
      )}

      {(tab === 'my' || tab === 'draft' || tab === 'published' || tab === 'completed') && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                value={quizSearch}
                onChange={(e) => setQuizSearch(e.target.value)}
                placeholder="Search quizzes by title, topic or exam..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] pl-9 pr-3 py-2 text-xs outline-none focus:border-[#2563EB]"
              />
            </div>
            <button
              type="button"
              onClick={() => setTab('create')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 self-start"
            >
              <Sparkles className="h-3.5 w-3.5" /> New AI Quiz
            </button>
          </div>

          {loadingQuizzes ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[1, 2].map((i) => <div key={i} className="h-36 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />)}
            </div>
          ) : quizzes.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
              <EmptyState
                icon={BookOpen}
                title={`No ${tab === 'my' ? '' : `${tab} `}quizzes yet`}
                description="Generate your first AI-powered quiz from a PDF, pasted notes, or topic to see it here."
                actionLabel="Create New Quiz"
                onAction={() => setTab('create')}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {quizzes.map((q) => (
                <div key={q.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-[#7C3AED]">{q.exam_category || 'General Practice'}</span>
                      <span
                        className={`font-semibold capitalize ${
                          q.status === 'published'
                            ? 'text-emerald-600'
                            : q.status === 'draft'
                            ? 'text-amber-600'
                            : 'text-slate-500'
                        }`}
                      >
                        {q.status}
                      </span>
                    </div>
                    <h3 className="font-display text-base font-bold text-[#101B3D] dark:text-white">{q.title}</h3>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-mono text-slate-500 tabular-nums">
                      <span>{q.total_questions} Qs</span>
                      <span>{q.max_marks} marks</span>
                      <span>{q.is_timed === false ? 'Untimed' : `${q.duration_minutes} min`}</span>
                      <span>{q.language || 'English'}</span>
                      {(q.attempt_count || 0) > 0 && (
                        <span className="text-[#2563EB] font-semibold">
                          {q.attempt_count} attempts · {q.avg_percentage}% avg
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                    <button
                      type="button"
                      onClick={() => setReviewQuizId(q.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                    >
                      <Edit3 className="h-3.5 w-3.5" /> Review / Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => { setAnalyticsQuizId(q.id); setTab('analytics'); }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <BarChart3 className="h-3.5 w-3.5" /> Analytics
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteQuiz(q.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/20"
                      title="Delete or close quiz"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'analytics' && <QuizAnalyticsPanel selectedQuizId={analyticsQuizId} />}

      {tab === 'bank' && (
        <div className="space-y-8">
          <QuestionBankImportPanel
            onNotify={onNotify}
            onOpenChapterQuiz={() => setTab('chapter_quiz')}
          />

          <div className="space-y-4 border-t border-slate-200 dark:border-slate-800 pt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-[#101B3D] dark:text-white">All Quiz & AI Question Bank Items</h2>
            <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {(['all', 'pending_review', 'approved'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setBankStatus(st)}
                  className={`px-3 py-1 text-xs font-semibold rounded-md capitalize ${
                    bankStatus === st ? 'bg-white dark:bg-[#0E1733] text-[#101B3D] dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {st.replace('_', ' ')}
                </button>
              ))}
            </div>
          </div>

          {loadingBank ? (
            <div className="flex items-center justify-center p-10 text-sm text-slate-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading question bank...
            </div>
          ) : bank.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
              <EmptyState
                icon={Database}
                title="No questions in this view"
                description="Generate a quiz first and review its questions to populate your reusable question bank."
              />
            </div>
          ) : (
            <div className="space-y-3">
              {bank.map((q, idx) => (
                <div key={q.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-slate-500 capitalize">
                      Q{idx + 1} · {q.difficulty} · {QUESTION_TYPE_LABELS[q.question_type] || q.question_type} · {q.marks} mark{q.marks === 1 ? '' : 's'}
                    </span>
                    <span className={`font-semibold capitalize ${q.approval_status === 'approved' ? 'text-emerald-600' : q.approval_status === 'pending_review' ? 'text-amber-600' : 'text-rose-600'}`}>
                      {q.approval_status.replace('_', ' ')}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-[#101B3D] dark:text-white whitespace-pre-wrap">{q.stem}</p>
                  {q.options.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {q.options.map((o) => (
                        <div key={o.id} className={`rounded-lg border px-3 py-2 ${o.is_correct ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30 font-medium' : 'border-slate-200 dark:border-slate-800'}`}>
                          <span className="font-mono mr-1.5">{o.label}.</span>{o.text}
                        </div>
                      ))}
                    </div>
                  )}
                  {q.explanation && (
                    <div className="border-t border-slate-100 dark:border-slate-800 pt-2 text-xs text-slate-600 dark:text-slate-300">
                      <span className="font-semibold">Explanation:</span> {q.explanation}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {q.approval_status !== 'approved' && (
                      <button type="button" onClick={() => updateBankStatus(q.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">
                        <Check className="h-3.5 w-3.5" /> Approve
                      </button>
                    )}
                    {q.approval_status === 'pending_review' && (
                      <button type="button" onClick={() => updateBankStatus(q.id, 'rejected')} className="inline-flex items-center gap-1 rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
                        <X className="h-3.5 w-3.5" /> Reject
                      </button>
                    )}
                    <button type="button" onClick={() => deleteBankQ(q.id)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs text-rose-600">
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>
        </div>
      )}
    </div>
  );
}
