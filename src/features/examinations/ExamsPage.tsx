import React, { useEffect, useState } from 'react';
import { Clock, CheckCircle2, Play, Flag, RotateCcw, Plus, X, FileCheck2, Printer } from 'lucide-react';
import type { AppRole, QuestionItem, Quiz, QuizResult } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { formatDuration } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface ExamQuestionSafe {
  id: string;
  stem: string;
  question_type: string;
  marks: number;
  options: Array<{ id: string; label: string; text: string }>;
}

interface ActiveAttempt {
  attempt_id: string;
  quiz: { id: string; title: string; instructions: string; duration_minutes: number; max_marks: number };
  server_deadline_at: string;
  questions: ExamQuestionSafe[];
}

export function ExamsPage({ role, onNotify }: { role: AppRole; onNotify: (msg: string) => void }) {
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState<ActiveAttempt | null>(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [marked, setMarked] = useState<Record<string, boolean>>({});
  const [visited, setVisited] = useState<Record<string, boolean>>({});
  const [remainingSec, setRemainingSec] = useState(0);
  const [submittedResult, setSubmittedResult] = useState<{
    result: QuizResult;
    review: Array<{ question_id: string; stem: string; explanation: string; is_correct: boolean }>;
  } | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [approvedQuestions, setApprovedQuestions] = useState<QuestionItem[]>([]);
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [duration, setDuration] = useState(30);
  const [selectedQIds, setSelectedQIds] = useState<string[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);

  const isStaff = role === 'superadmin' || role === 'owner' || role === 'teacher';

  const loadQuizzes = async () => {
    setLoading(true);
    try {
      const r = await apiRequest<{ items: Quiz[] }>('/api/quizzes');
      setQuizzes(r.items);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadQuizzes();
  }, []);

  const openCreateModal = async () => {
    setCreateError(null);
    setShowCreate(true);
    try {
      const r = await apiRequest<{ items: QuestionItem[] }>('/api/questions?status=approved');
      setApprovedQuestions(r.items);
      setSelectedQIds(r.items.map((q) => q.id));
    } catch {
      setApprovedQuestions([]);
    }
  };

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (selectedQIds.length === 0) {
      setCreateError('Select at least one approved question from the Question Bank.');
      return;
    }
    try {
      await apiRequest('/api/quizzes', {
        method: 'POST',
        body: JSON.stringify({
          title,
          instructions: instructions || undefined,
          duration_minutes: Number(duration || 30),
          status: 'published',
          question_ids: selectedQIds,
        }),
      });
      setShowCreate(false);
      setTitle('');
      setInstructions('');
      setSelectedQIds([]);
      onNotify('Examination published to PostgreSQL.');
      loadQuizzes();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create examination.');
    }
  };

  const toggleQuizStatus = async (q: Quiz) => {
    const next = q.status === 'published' ? 'closed' : 'published';
    await apiRequest(`/api/quizzes/${q.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    onNotify(`Examination marked ${next}.`);
    loadQuizzes();
  };

  useEffect(() => {
    if (!attempt) return;
    const deadlineMs = new Date(attempt.server_deadline_at).getTime();
    const tick = () => {
      const left = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
      setRemainingSec(left);
      if (left === 0) {
        submitExam();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [attempt]);

  const startExam = async (quizId: string) => {
    try {
      const res = await apiRequest<ActiveAttempt>(`/api/exams/${quizId}/start`, { method: 'POST' });
      setSubmittedResult(null);
      setAttempt(res);
      setCurrentIdx(0);
      setAnswers({});
      setMarked({});
      setVisited(res.questions[0] ? { [res.questions[0].id]: true } : {});
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to start examination.');
    }
  };

  const selectOption = async (qId: string, optionId: string) => {
    if (!attempt) return;
    const next = [optionId];
    setAnswers((prev) => ({ ...prev, [qId]: next }));
    await apiRequest(`/api/exams/attempts/${attempt.attempt_id}/answer`, {
      method: 'POST',
      body: JSON.stringify({ question_id: qId, selected_option_ids: next, is_marked_for_review: Boolean(marked[qId]) }),
    });
  };

  const toggleReview = async (qId: string) => {
    if (!attempt) return;
    const nextMarked = !marked[qId];
    setMarked((prev) => ({ ...prev, [qId]: nextMarked }));
    await apiRequest(`/api/exams/attempts/${attempt.attempt_id}/answer`, {
      method: 'POST',
      body: JSON.stringify({ question_id: qId, selected_option_ids: answers[qId] || [], is_marked_for_review: nextMarked }),
    });
  };

  const clearResponse = async (qId: string) => {
    if (!attempt) return;
    setAnswers((prev) => ({ ...prev, [qId]: [] }));
    await apiRequest(`/api/exams/attempts/${attempt.attempt_id}/answer`, {
      method: 'POST',
      body: JSON.stringify({ question_id: qId, selected_option_ids: [], is_marked_for_review: Boolean(marked[qId]) }),
    });
  };

  const submitExam = async () => {
    if (!attempt) return;
    const res = await apiRequest<{
      result: QuizResult;
      review: Array<{ question_id: string; stem: string; explanation: string; is_correct: boolean }>;
    }>(`/api/exams/attempts/${attempt.attempt_id}/submit`, { method: 'POST' });
    setAttempt(null);
    setSubmittedResult(res);
    onNotify(`Exam evaluated on server: ${res.result.marks_obtained}/${res.result.max_marks}`);
  };

  if (attempt) {
    const q = attempt.questions[currentIdx];
    return (
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900 dark:text-white">{attempt.quiz.title}</h1>
            <p className="text-xs text-slate-500">Server-authoritative timer · Auto-saved answers</p>
          </div>
          <div className="flex items-center gap-3">
            <span className={`inline-flex items-center gap-1.5 font-mono text-lg font-bold tabular-nums ${remainingSec < 120 ? 'text-rose-600' : 'text-blue-600 dark:text-blue-400'}`}>
              <Clock className="h-4 w-4" />
              {formatDuration(remainingSec)}
            </span>
            <button type="button" onClick={submitExam} className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500">
              Submit Exam
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
          <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Question {currentIdx + 1} of {attempt.questions.length}</span>
              <span className="font-mono">{q.marks} mark</span>
            </div>
            <p className="text-base font-medium text-slate-900 dark:text-white leading-relaxed">{q.stem}</p>
            <div className="space-y-2.5">
              {q.options.map((o) => {
                const chosen = (answers[q.id] || []).includes(o.id);
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => selectOption(q.id, o.id)}
                    className={`flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm transition ${
                      chosen
                        ? 'border-blue-600 bg-blue-50 text-blue-900 dark:bg-blue-500/15 dark:text-blue-200 font-medium'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="font-mono text-xs font-semibold">{o.label}.</span>
                    <span>{o.text}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800 pt-4">
              <div className="flex gap-2">
                <button type="button" onClick={() => toggleReview(q.id)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium">
                  <Flag className="h-3.5 w-3.5" /> {marked[q.id] ? 'Unmark Review' : 'Mark for Review'}
                </button>
                <button type="button" onClick={() => clearResponse(q.id)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium">
                  <RotateCcw className="h-3.5 w-3.5" /> Clear
                </button>
              </div>
              <div className="flex gap-2">
                <button type="button" disabled={currentIdx === 0} onClick={() => { const i = currentIdx - 1; setCurrentIdx(i); setVisited((v) => ({ ...v, [attempt.questions[i].id]: true })); }} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-1.5 text-xs font-semibold disabled:opacity-40">
                  Previous
                </button>
                <button type="button" disabled={currentIdx >= attempt.questions.length - 1} onClick={() => { const i = currentIdx + 1; setCurrentIdx(i); setVisited((v) => ({ ...v, [attempt.questions[i].id]: true })); }} className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-40">
                  Next
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold">Question Palette</h2>
            <div className="grid grid-cols-5 gap-2">
              {attempt.questions.map((item, idx) => {
                const isAns = (answers[item.id] || []).length > 0;
                const isMark = Boolean(marked[item.id]);
                const isVis = Boolean(visited[item.id]);
                let cls = 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
                if (isAns && isMark) cls = 'bg-indigo-600 text-white';
                else if (isMark) cls = 'bg-amber-500 text-white';
                else if (isAns) cls = 'bg-emerald-600 text-white';
                else if (isVis) cls = 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-200';
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => { setCurrentIdx(idx); setVisited((v) => ({ ...v, [item.id]: true })); }}
                    className={`h-9 rounded-lg font-mono text-xs font-semibold ${cls} ${idx === currentIdx ? 'ring-2 ring-blue-500 ring-offset-1' : ''}`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <div className="text-[11px] text-slate-500 space-y-1 border-t border-slate-100 dark:border-slate-800 pt-3">
              <div>Green: Answered · Amber: Marked</div>
              <div>Indigo: Answered & Marked · Rose: Unanswered</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (submittedResult) {
    const r = submittedResult.result;
    return (
      <div className="space-y-6">
        <div className="print-card rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-6 space-y-5">
          <EduVistaDocumentHeader
            printOnly
            documentTitle="Official Examination Result Sheet"
            referenceNo={r.attempt_id?.slice(0, 8).toUpperCase()}
          />
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-emerald-600 text-sm font-semibold">
                <CheckCircle2 className="h-4 w-4" /> Server-Evaluated Result
              </div>
              <h1 className="mt-1 font-display text-3xl font-bold text-[#101B3D] dark:text-white tabular-nums">
                {r.marks_obtained} / {r.max_marks} ({r.percentage}%)
              </h1>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {r.correct_count} correct · {r.incorrect_count} incorrect · {r.unanswered_count} unanswered · Time: {formatDuration(r.time_taken_seconds)}
              </p>
            </div>
            <div className="no-print flex items-center gap-2 self-start flex-wrap">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Printer className="h-3.5 w-3.5" /> Print Result
              </button>
              <button type="button" onClick={() => setSubmittedResult(null)} className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500">
                Back to Examinations
              </button>
            </div>
          </div>
          {submittedResult.review.length > 0 && (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-3">
              {submittedResult.review.map((item, idx) => (
                <div key={item.question_id} className="py-3 text-xs space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-slate-900 dark:text-white">
                      {idx + 1}. {item.stem}
                    </span>
                    <span className={`font-semibold shrink-0 ${item.is_correct ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {item.is_correct ? 'Correct' : 'Incorrect'}
                    </span>
                  </div>
                  {item.explanation && (
                    <p className="text-slate-500 dark:text-slate-400">{item.explanation}</p>
                  )}
                </div>
              ))}
            </div>
          )}
          <EduVistaDocumentFooter printOnly />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Online Examinations</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Answer keys remain locked in PostgreSQL and are evaluated exclusively on the server.
          </p>
        </div>
        {isStaff && (
          <button type="button" onClick={openCreateModal} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 self-start">
            <Plus className="h-4 w-4" /> Create Examination
          </button>
        )}
      </div>

      {loading ? (
        <div className="h-40 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : quizzes.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            icon={FileCheck2}
            title="No examinations published"
            description="Approve questions in the AI Quiz Generator or Question Bank, then publish a server-timed examination here."
            actionLabel={isStaff ? 'Create Examination' : undefined}
            onAction={isStaff ? openCreateModal : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {quizzes.map((q) => (
            <div key={q.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="capitalize">{q.difficulty} difficulty</span>
                  <span className={`font-semibold capitalize ${q.status === 'published' ? 'text-emerald-600' : 'text-amber-600'}`}>{q.status}</span>
                </div>
                <h2 className="mt-2 font-display text-lg font-semibold text-slate-900 dark:text-white">{q.title}</h2>
                <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">{q.instructions}</p>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono text-slate-500 tabular-nums">
                  <span>{q.total_questions} Qs</span>
                  <span>{q.duration_minutes} min</span>
                  <span>{q.max_marks} marks</span>
                  <span>{q.negative_marking ? 'Negative ON' : 'No negative'}</span>
                </div>
              </div>
              <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex items-center justify-end gap-2">
                {role === 'student' && q.status === 'published' && (
                  <button type="button" onClick={() => startExam(q.id)} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500">
                    <Play className="h-3.5 w-3.5" /> Start Examination
                  </button>
                )}
                {isStaff && (
                  <button type="button" onClick={() => toggleQuizStatus(q)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                    {q.status === 'published' ? 'Close Exam' : 'Publish Exam'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleCreateExam} className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Create Examination</h2>
              <button type="button" onClick={() => setShowCreate(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {createError && <div className="text-xs text-rose-600">{createError}</div>}
            <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Examination title" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <textarea rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Instructions (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div>
              <label className="block text-xs font-medium mb-1">Duration (minutes)</label>
              <input type="number" min={5} max={300} value={duration} onChange={(e) => setDuration(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
            <div>
              <div className="text-xs font-medium mb-2">Approved questions ({selectedQIds.length} selected)</div>
              {approvedQuestions.length === 0 ? (
                <p className="text-xs text-slate-500 rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  No approved questions in the Question Bank yet. Generate and approve questions first under AI Quiz Generator.
                </p>
              ) : (
                <div className="max-h-48 overflow-y-auto space-y-2 rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  {approvedQuestions.map((q) => (
                    <label key={q.id} className="flex items-start gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedQIds.includes(q.id)}
                        onChange={() =>
                          setSelectedQIds((prev) =>
                            prev.includes(q.id) ? prev.filter((x) => x !== q.id) : [...prev, q.id]
                          )
                        }
                        className="mt-0.5"
                      />
                      <span className="line-clamp-2">{q.stem}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={approvedQuestions.length === 0} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">Publish Examination</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
