import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  FileCheck2,
  Flag,
  Loader2,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  X,
} from 'lucide-react';
import type { AppRole, Course, QuestionItem, Quiz, QuizResult, Subject } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { formatDuration } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';
import { SecureAssetImage } from '../exams-tests/SecureAssetImage';

interface SafeAsset {
  id: string;
  url: string;
  caption?: string | null;
}

interface ExamQuestionSafe {
  id: string;
  stem: string;
  question_type: string;
  difficulty?: string;
  marks: number;
  assets?: SafeAsset[];
  options: Array<{ id: string; label: string; text: string; assets?: SafeAsset[] }>;
}

interface ActiveAttempt {
  attempt_id: string;
  reconnected?: boolean;
  quiz: {
    id: string;
    title: string;
    instructions: string;
    exam_category?: string;
    mode?: string;
    is_timed?: boolean;
    duration_minutes: number;
    max_marks: number;
    negative_marking?: boolean;
    negative_marks_per_wrong?: number;
    unanswered_marks?: number;
  };
  server_deadline_at: string;
  questions: ExamQuestionSafe[];
  saved_answers?: Record<string, string[]>;
  saved_text_answers?: Record<string, string>;
  saved_marked?: Record<string, boolean>;
}

interface ReviewItem {
  question_id: string;
  stem: string;
  status?: string;
  is_correct: boolean;
  marks_awarded?: number;
  max_marks?: number;
  selected?: string;
  correct_answer?: string;
  explanation?: string;
}

export function ExamsPage({ role, onNotify }: { role: AppRole; onNotify: (msg: string) => void }) {
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState<ActiveAttempt | null>(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [textAnswers, setTextAnswers] = useState<Record<string, string>>({});
  const [marked, setMarked] = useState<Record<string, boolean>>({});
  const [visited, setVisited] = useState<Record<string, boolean>>({});
  const [remainingSec, setRemainingSec] = useState(0);
  const [savingLabel, setSavingLabel] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const autoSubmittedRef = useRef(false);

  const [submittedResult, setSubmittedResult] = useState<{
    result: QuizResult;
    scoring_policy?: { negative_marking: boolean; negative_marks_per_wrong: number; unanswered_marks: number };
    results_released?: boolean;
    release_after?: string | null;
    review: ReviewItem[];
  } | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [approvedQuestions, setApprovedQuestions] = useState<QuestionItem[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [loadingAcademics, setLoadingAcademics] = useState(false);
  const [academicsError, setAcademicsError] = useState<string | null>(null);
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [selectedSubjectId, setSelectedSubjectId] = useState('');
  const [creatingExam, setCreatingExam] = useState(false);
  const createLockRef = useRef(false);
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

  const loadModalAcademics = async () => {
    setLoadingAcademics(true);
    setAcademicsError(null);
    try {
      const res = await apiRequest<{ courses?: Course[]; subjects?: Subject[] }>('/api/academics');
      setCourses(Array.isArray(res.courses) ? res.courses.filter((c) => c.is_active !== false) : []);
      setSubjects(Array.isArray(res.subjects) ? res.subjects.filter((s) => s.is_active !== false) : []);
    } catch (err) {
      setAcademicsError(err instanceof Error ? err.message : 'Unable to load subjects from the database.');
    } finally {
      setLoadingAcademics(false);
    }
  };

  const openCreateModal = async () => {
    setCreateError(null);
    setSelectedCourseId('');
    setSelectedSubjectId('');
    setShowCreate(true);
    loadModalAcademics();
    try {
      const r = await apiRequest<{ items: QuestionItem[] }>('/api/questions?status=approved');
      setApprovedQuestions(r.items);
      setSelectedQIds(r.items.map((q) => q.id));
    } catch {
      setApprovedQuestions([]);
    }
  };

  const filteredModalSubjects = selectedCourseId
    ? subjects.filter((s) => s.course_id === selectedCourseId)
    : subjects;

  const selectedModalSubject = subjects.find((s) => s.id === selectedSubjectId) || null;

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createLockRef.current || creatingExam) return;
    setCreateError(null);
    if (!selectedSubjectId || !selectedModalSubject) {
      setCreateError('Please select a subject before creating the examination.');
      return;
    }
    if (selectedQIds.length === 0) {
      setCreateError('Select at least one approved question from the Question Bank.');
      return;
    }
    createLockRef.current = true;
    setCreatingExam(true);
    try {
      await apiRequest('/api/quizzes', {
        method: 'POST',
        body: JSON.stringify({
          title,
          instructions: instructions || undefined,
          course_id: selectedCourseId || selectedModalSubject.course_id || undefined,
          subject_id: selectedModalSubject.id,
          duration_minutes: Number(duration || 30),
          status: 'published',
          question_ids: selectedQIds,
        }),
      });
      setShowCreate(false);
      setTitle('');
      setInstructions('');
      setSelectedCourseId('');
      setSelectedSubjectId('');
      setSelectedQIds([]);
      onNotify('Examination published to PostgreSQL.');
      loadQuizzes();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create examination.');
    } finally {
      createLockRef.current = false;
      setCreatingExam(false);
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

  const submitExam = async () => {
    if (!attempt || submitting) return;
    setSubmitting(true);
    setConfirmSubmit(false);
    try {
      const res = await apiRequest<{
        result: QuizResult;
        scoring_policy?: { negative_marking: boolean; negative_marks_per_wrong: number; unanswered_marks: number };
        review: ReviewItem[];
      }>(`/api/exams/attempts/${attempt.attempt_id}/submit`, { method: 'POST' });
      setAttempt(null);
      setSubmittedResult(res);
      onNotify(`Quiz evaluated on server: ${res.result.marks_obtained}/${res.result.max_marks}`);
      loadQuizzes();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Submission failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (!attempt || attempt.quiz.is_timed === false) return;
    autoSubmittedRef.current = false;
    const deadlineMs = new Date(attempt.server_deadline_at).getTime();
    const tick = () => {
      const left = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
      setRemainingSec(left);
      if (left === 0 && !autoSubmittedRef.current) {
        autoSubmittedRef.current = true;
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
      setAnswers(res.saved_answers || {});
      setTextAnswers(res.saved_text_answers || {});
      setMarked(res.saved_marked || {});
      setVisited(res.questions[0] ? { [res.questions[0].id]: true } : {});
      if (res.reconnected) {
        onNotify('Reconnected to your in-progress attempt with saved answers restored.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to start quiz.');
    }
  };

  const persistAnswer = async (
    qId: string,
    selectedOptionIds: string[],
    textAns: string,
    isMarked: boolean
  ) => {
    if (!attempt) return;
    setSavingLabel('saving');
    try {
      await apiRequest(`/api/exams/attempts/${attempt.attempt_id}/answer`, {
        method: 'POST',
        body: JSON.stringify({
          question_id: qId,
          selected_option_ids: selectedOptionIds,
          text_answer: textAns || null,
          is_marked_for_review: isMarked,
        }),
      });
      setSavingLabel('saved');
    } catch {
      setSavingLabel('idle');
    }
  };

  const selectOption = async (q: ExamQuestionSafe, optionId: string) => {
    if (!attempt) return;
    const prev = answers[q.id] || [];
    const next =
      q.question_type === 'multi_mcq'
        ? prev.includes(optionId)
          ? prev.filter((id) => id !== optionId)
          : [...prev, optionId]
        : [optionId];
    setAnswers((p) => ({ ...p, [q.id]: next }));
    await persistAnswer(q.id, next, textAnswers[q.id] || '', Boolean(marked[q.id]));
  };

  const updateTextAnswer = (qId: string, val: string) => {
    setTextAnswers((p) => ({ ...p, [qId]: val }));
  };

  const toggleReview = async (qId: string) => {
    if (!attempt) return;
    const nextMarked = !marked[qId];
    setMarked((prev) => ({ ...prev, [qId]: nextMarked }));
    await persistAnswer(qId, answers[qId] || [], textAnswers[qId] || '', nextMarked);
  };

  const clearResponse = async (qId: string) => {
    if (!attempt) return;
    setAnswers((prev) => ({ ...prev, [qId]: [] }));
    setTextAnswers((prev) => ({ ...prev, [qId]: '' }));
    await persistAnswer(qId, [], '', Boolean(marked[qId]));
  };

  if (attempt) {
    const q = attempt.questions[currentIdx];
    const isTextType = q.question_type === 'fill_blank' || q.question_type === 'numerical';
    const answeredCount = attempt.questions.filter(
      (item) => (answers[item.id] || []).length > 0 || Boolean((textAnswers[item.id] || '').trim())
    ).length;

    return (
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-[#7C3AED]">
              {attempt.quiz.exam_category || 'EduVista Assessment'} · {attempt.quiz.mode === 'practice' ? 'Practice Mode' : 'Assessment Mode'}
            </div>
            <h1 className="font-display text-lg font-bold text-[#101B3D] dark:text-white truncate">{attempt.quiz.title}</h1>
            <p className="text-xs text-slate-500 flex items-center gap-2">
              <Save className="h-3.5 w-3.5 text-emerald-500" />
              {savingLabel === 'saving' ? 'Saving...' : 'Auto-saved to server'} · {answeredCount}/{attempt.questions.length} answered
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {attempt.quiz.is_timed !== false ? (
              <span className={`inline-flex items-center gap-1.5 font-mono text-lg font-bold tabular-nums ${remainingSec < 120 ? 'text-rose-600' : 'text-[#2563EB] dark:text-blue-400'}`}>
                <Clock className="h-4 w-4" />
                {formatDuration(remainingSec)}
              </span>
            ) : (
              <span className="text-xs font-semibold text-emerald-600">Untimed Practice</span>
            )}
            <button
              type="button"
              onClick={() => setConfirmSubmit(true)}
              disabled={submitting}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-60"
            >
              Submit Quiz
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
          <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span>Question {currentIdx + 1} of {attempt.questions.length}</span>
              <span className="font-mono">
                +{q.marks} mark{q.marks === 1 ? '' : 's'}
                {attempt.quiz.negative_marking ? ` · -${attempt.quiz.negative_marks_per_wrong} wrong` : ''}
                {q.question_type === 'multi_mcq' ? ' · Select all that apply' : ''}
              </span>
            </div>
            <p className="text-base font-medium text-[#101B3D] dark:text-white leading-relaxed whitespace-pre-wrap">{q.stem}</p>

            {q.assets && q.assets.length > 0 && (
              <div className="flex flex-wrap gap-3">
                {q.assets.map((a) => (
                  <SecureAssetImage key={a.id} url={a.url} alt={a.caption || 'Question diagram'} caption={a.caption} />
                ))}
              </div>
            )}

            {isTextType ? (
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-500">
                  {q.question_type === 'numerical' ? 'Enter numerical value' : 'Fill in the blank'}
                </label>
                <input
                  value={textAnswers[q.id] || ''}
                  onChange={(e) => updateTextAnswer(q.id, e.target.value)}
                  onBlur={() => persistAnswer(q.id, [], textAnswers[q.id] || '', Boolean(marked[q.id]))}
                  placeholder="Type your answer here..."
                  className="w-full max-w-md rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-4 py-3 text-sm font-medium outline-none focus:border-[#2563EB]"
                />
              </div>
            ) : (
              <div className="space-y-2.5">
                {q.options.map((o) => {
                  const chosen = (answers[q.id] || []).includes(o.id);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => selectOption(q, o.id)}
                      className={`flex w-full flex-col items-start gap-2 rounded-lg border px-4 py-3 text-left text-sm transition ${
                        chosen
                          ? 'border-[#2563EB] bg-blue-50 text-blue-900 dark:bg-blue-500/15 dark:text-blue-200 font-medium'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-xs font-bold">{o.label}.</span>
                        <span>{o.text}</span>
                      </div>
                      {o.assets && o.assets.length > 0 && (
                        <div className="flex flex-wrap gap-2 pl-6" onClick={(e) => e.stopPropagation()}>
                          {o.assets.map((oa) => (
                            <SecureAssetImage
                              key={oa.id}
                              url={oa.url}
                              alt={`Option ${o.label} diagram`}
                              thumbClassName="max-h-28 w-auto object-contain rounded border border-slate-200 bg-white"
                            />
                          ))}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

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
                <button type="button" disabled={currentIdx >= attempt.questions.length - 1} onClick={() => { const i = currentIdx + 1; setCurrentIdx(i); setVisited((v) => ({ ...v, [attempt.questions[i].id]: true })); }} className="rounded-lg bg-[#2563EB] px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-40">
                  Next
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4">
            <h2 className="font-display text-sm font-bold">Question Palette</h2>
            <div className="grid grid-cols-5 gap-2">
              {attempt.questions.map((item, idx) => {
                const isAns = (answers[item.id] || []).length > 0 || Boolean((textAnswers[item.id] || '').trim());
                const isMark = Boolean(marked[item.id]);
                const isVis = Boolean(visited[item.id]);
                let cls = 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
                if (isAns && isMark) cls = 'bg-[#7C3AED] text-white';
                else if (isMark) cls = 'bg-amber-500 text-white';
                else if (isAns) cls = 'bg-emerald-600 text-white';
                else if (isVis) cls = 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-200';
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => { setCurrentIdx(idx); setVisited((v) => ({ ...v, [item.id]: true })); }}
                    className={`h-9 rounded-lg font-mono text-xs font-bold ${cls} ${idx === currentIdx ? 'ring-2 ring-[#2563EB] ring-offset-1' : ''}`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <div className="text-[11px] text-slate-500 space-y-1 border-t border-slate-100 dark:border-slate-800 pt-3">
              <div>Green: Answered · Amber: Marked</div>
              <div>Purple: Answered & Marked · Rose: Unanswered</div>
            </div>
          </div>
        </div>

        {/* Submission Confirmation Dialog */}
        {confirmSubmit && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
            <div className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4">
              <h3 className="font-display text-lg font-bold">Submit quiz now?</h3>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                You answered <strong>{answeredCount}</strong> of <strong>{attempt.questions.length}</strong> questions.
                {attempt.questions.length - answeredCount > 0 && (
                  <> {attempt.questions.length - answeredCount} question(s) are unanswered.</>
                )}
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setConfirmSubmit(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Continue Quiz</button>
                <button type="button" onClick={submitExam} className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white">Confirm Submit</button>
              </div>
            </div>
          </div>
        )}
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold"
              >
                <Printer className="h-3.5 w-3.5" /> Print Result
              </button>
              <button type="button" onClick={() => setSubmittedResult(null)} className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white">
                Back to Examinations
              </button>
            </div>
          </div>

          {submittedResult.results_released === false ? (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-4 text-xs text-slate-600 dark:text-slate-300">
              Correct answers and explanations are hidden until the scheduled examination window closes
              {submittedResult.release_after ? ` (${new Date(submittedResult.release_after).toLocaleString()})` : ''}.
            </div>
          ) : submittedResult.review.length > 0 && (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-3">
              {submittedResult.review.map((item, idx) => (
                <div key={item.question_id} className="py-3 text-xs space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-[#101B3D] dark:text-white">
                      {idx + 1}. {item.stem}
                    </span>
                    <span className={`font-semibold shrink-0 ${item.is_correct ? 'text-emerald-600' : item.status === 'unanswered' ? 'text-slate-500' : 'text-rose-600'}`}>
                      {item.is_correct ? 'Correct' : item.status === 'unanswered' ? 'Unanswered' : 'Incorrect'}
                      {typeof item.marks_awarded === 'number' ? ` (${item.marks_awarded >= 0 ? '+' : ''}${item.marks_awarded})` : ''}
                    </span>
                  </div>
                  {item.selected && <div className="text-slate-500">Your answer: {item.selected}</div>}
                  {item.correct_answer && <div className="text-emerald-700 dark:text-emerald-400 font-medium">Correct answer: {item.correct_answer}</div>}
                  {item.explanation && <p className="text-slate-500 dark:text-slate-400">{item.explanation}</p>}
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
          <h1 className="font-display text-2xl font-bold text-[#101B3D] dark:text-white">Online Examinations</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Answer keys stay locked on the server. Supports timed assessments, untimed practice, and reconnect recovery.
          </p>
        </div>
        {isStaff && (
          <button type="button" onClick={openCreateModal} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 self-start">
            <Plus className="h-4 w-4" /> Create Examination
          </button>
        )}
      </div>

      {loading ? (
        <div className="h-40 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : quizzes.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
          <EmptyState
            icon={FileCheck2}
            title="No examinations published"
            description="Create and publish a quiz in the AI Quiz Generator or here to make it available to students."
            actionLabel={isStaff ? 'Create Examination' : undefined}
            onAction={isStaff ? openCreateModal : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {quizzes.map((q) => {
            const maxAtt = q.max_attempts || 1;
            const used = q.attempts_used || 0;
            const exhausted = role === 'student' && !q.has_in_progress && used >= maxAtt;
            return (
              <div key={q.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 flex flex-col justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[#7C3AED]">
                      {q.exam_category || 'General Practice'}
                      {q.subject_name ? ` · ${q.subject_name}` : ''}
                      {` · ${q.mode === 'practice' ? 'Practice' : 'Assessment'}`}
                    </span>
                    <span className={`font-semibold capitalize ${q.status === 'published' ? 'text-emerald-600' : 'text-amber-600'}`}>{q.status}</span>
                  </div>
                  <h2 className="mt-2 font-display text-lg font-bold text-[#101B3D] dark:text-white">{q.title}</h2>
                  <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">{q.instructions}</p>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono text-slate-500 tabular-nums">
                    <span>{q.total_questions} Qs</span>
                    <span>{q.is_timed === false ? 'Untimed' : `${q.duration_minutes} min`}</span>
                    <span>{q.max_marks} marks</span>
                    <span>{q.negative_marking ? `Negative -${q.negative_marks_per_wrong}` : 'No negative'}</span>
                    {role === 'student' && <span>Attempts {used}/{maxAtt}</span>}
                  </div>
                </div>
                <div className="border-t border-slate-100 dark:border-slate-800 pt-3 flex items-center justify-end gap-2">
                  {role === 'student' && q.status === 'published' && (
                    <button
                      type="button"
                      disabled={exhausted}
                      onClick={() => startExam(q.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-bold text-white hover:bg-blue-500 disabled:opacity-40"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {q.has_in_progress ? 'Resume Quiz' : exhausted ? 'Max Attempts Used' : 'Start Quiz'}
                    </button>
                  )}
                  {isStaff && (
                    <button type="button" onClick={() => toggleQuizStatus(q)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                      {q.status === 'published' ? 'Close Exam' : 'Publish Exam'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleCreateExam} className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Create Examination</h2>
              <button type="button" onClick={() => setShowCreate(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {createError && <div className="text-xs text-rose-600">{createError}</div>}
            <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Examination title" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">Course Filter (optional)</label>
                <select
                  value={selectedCourseId}
                  onChange={(e) => {
                    const nextCourse = e.target.value;
                    setSelectedCourseId(nextCourse);
                    if (nextCourse && selectedSubjectId && !subjects.some((s) => s.id === selectedSubjectId && s.course_id === nextCourse)) {
                      setSelectedSubjectId('');
                    }
                  }}
                  disabled={loadingAcademics}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 text-sm disabled:opacity-60"
                >
                  <option value="">All Courses</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Subject <span className="text-rose-500">*</span></label>
                {loadingAcademics ? (
                  <div className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading subjects...
                  </div>
                ) : academicsError ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                    <span className="truncate">{academicsError}</span>
                    <button type="button" onClick={loadModalAcademics} className="inline-flex items-center gap-1 font-semibold shrink-0">
                      <RefreshCw className="h-3 w-3" /> Retry
                    </button>
                  </div>
                ) : filteredModalSubjects.length === 0 ? (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                    No active subjects available. Add a subject in Courses &amp; Batches first.
                  </div>
                ) : (
                  <select
                    required
                    value={selectedSubjectId}
                    onChange={(e) => {
                      setSelectedSubjectId(e.target.value);
                      if (createError?.toLowerCase().includes('subject')) setCreateError(null);
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 text-sm"
                  >
                    <option value="">-- Select a Subject --</option>
                    {filteredModalSubjects.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                )}
              </div>
            </div>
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
              <button type="submit" disabled={approvedQuestions.length === 0 || !selectedModalSubject || creatingExam} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">
                {creatingExam && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Publish Examination
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
