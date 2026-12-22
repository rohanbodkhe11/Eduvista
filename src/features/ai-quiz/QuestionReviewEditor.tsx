import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckSquare,
  Edit3,
  Eye,
  Loader2,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type { Batch, Course, Institute } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';
import { QUESTION_TYPE_LABELS, type ReviewQuestion } from './types';

interface QuestionReviewEditorProps {
  quizId: string;
  institutes: Institute[];
  courses: Course[];
  batches: Batch[];
  onBack: () => void;
  onPublished: () => void;
  onNotify: (msg: string) => void;
}

export function QuestionReviewEditor({
  quizId,
  institutes,
  courses,
  batches,
  onBack,
  onPublished,
  onNotify,
}: QuestionReviewEditorProps) {
  const [quiz, setQuiz] = useState<Record<string, unknown> | null>(null);
  const [questions, setQuestions] = useState<ReviewQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ReviewQuestion | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Selection & Regeneration
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [regenId, setRegenId] = useState<string | null>(null);
  const [bulkRegenRunning, setBulkRegenRunning] = useState(false);

  // Add manual question modal
  const [showAdd, setShowAdd] = useState(false);
  const [manualStem, setManualStem] = useState('');
  const [manualType, setManualType] = useState<'single_mcq' | 'multi_mcq' | 'true_false' | 'fill_blank' | 'numerical'>('single_mcq');
  const [manualDiff, setManualDiff] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [manualMarks, setManualMarks] = useState(1);
  const [manualAnswerText, setManualAnswerText] = useState('');
  const [manualExplanation, setManualExplanation] = useState('');
  const [manualOptions, setManualOptions] = useState([
    { label: 'A', text: '', is_correct: true },
    { label: 'B', text: '', is_correct: false },
    { label: 'C', text: '', is_correct: false },
    { label: 'D', text: '', is_correct: false },
  ]);

  // Preview modal
  const [showPreview, setShowPreview] = useState(false);

  // Publish modal
  const [showPublish, setShowPublish] = useState(false);
  const [pubTitle, setPubTitle] = useState('');
  const [pubInstructions, setPubInstructions] = useState('');
  const [pubInstIds, setPubInstIds] = useState<string[]>([]);
  const [pubBatchIds, setPubBatchIds] = useState<string[]>([]);
  const [pubCourseId, setPubCourseId] = useState('');
  const [pubClass, setPubClass] = useState('');
  const [pubStartsAt, setPubStartsAt] = useState('');
  const [pubEndsAt, setPubEndsAt] = useState('');
  const [pubIsTimed, setPubIsTimed] = useState(true);
  const [pubDuration, setPubDuration] = useState(30);
  const [pubMaxAttempts, setPubMaxAttempts] = useState(1);
  const [pubRandQ, setPubRandQ] = useState(false);
  const [pubRandO, setPubRandO] = useState(false);
  const [pubMode, setPubMode] = useState<'assessment' | 'practice'>('assessment');
  const [pubShowAns, setPubShowAns] = useState(true);
  const [pubShowExp, setPubShowExp] = useState(true);
  const [pubLeaderboard, setPubLeaderboard] = useState(true);
  const [pubAnonymize, setPubAnonymize] = useState(false);
  const [pubNeg, setPubNeg] = useState(false);
  const [pubNegMarks, setPubNegMarks] = useState(0.25);
  const [pubUnansMarks, setPubUnansMarks] = useState(0);
  const [pubApproveAuto, setPubApproveAuto] = useState(true);
  const [publishing, setPublishing] = useState(false);

  const loadQuiz = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ quiz: Record<string, unknown>; questions: ReviewQuestion[] }>(
        `/api/quiz-generator/quizzes/${quizId}`
      );
      setQuiz(res.quiz);
      setQuestions(res.questions);

      setPubTitle(String(res.quiz.title || ''));
      setPubInstructions(String(res.quiz.instructions || ''));
      const insts = Array.isArray(res.quiz.institute_ids) && res.quiz.institute_ids.length > 0
        ? (res.quiz.institute_ids as string[])
        : institutes.map((i) => i.id);
      setPubInstIds(insts);
      setPubCourseId(String(res.quiz.course_id || ''));
      setPubClass(String(res.quiz.target_class || ''));
      setPubIsTimed(res.quiz.is_timed !== false);
      setPubDuration(Number(res.quiz.duration_minutes || 30));
      setPubMaxAttempts(Number(res.quiz.max_attempts || 1));
      setPubRandQ(Boolean(res.quiz.randomize_questions));
      setPubRandO(Boolean(res.quiz.randomize_options));
      setPubMode(res.quiz.mode === 'practice' ? 'practice' : 'assessment');
      setPubShowAns(res.quiz.show_answers_after_submit !== false);
      setPubShowExp(res.quiz.show_explanations_after_submit !== false);
      setPubLeaderboard(res.quiz.show_leaderboard !== false);
      setPubAnonymize(Boolean(res.quiz.anonymize_leaderboard));
      setPubNeg(Boolean(res.quiz.negative_marking));
      setPubNegMarks(Number(res.quiz.negative_marks_per_wrong || 0));
      setPubUnansMarks(Number(res.quiz.unanswered_marks || 0));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load quiz details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadQuiz();
  }, [quizId]);

  const totalMarks = useMemo(
    () => Math.round(questions.filter((q) => q.approval_status !== 'rejected').reduce((s, q) => s + Number(q.marks || 0), 0) * 100) / 100,
    [questions]
  );
  const approvedCount = useMemo(() => questions.filter((q) => q.approval_status === 'approved').length, [questions]);

  const startEdit = (q: ReviewQuestion) => {
    setEditingId(q.id);
    setEditDraft({
      ...q,
      options: q.options.map((o) => ({ ...o })),
    });
  };

  const saveEdit = async () => {
    if (!editDraft) return;
    setSavingEdit(true);
    setError(null);
    try {
      await apiRequest(`/api/quiz-generator/questions/${editDraft.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          stem: editDraft.stem,
          explanation: editDraft.explanation,
          correct_answer_text: editDraft.correct_answer_text,
          difficulty: editDraft.difficulty,
          marks: Number(editDraft.marks) || 1,
          options: editDraft.options,
        }),
      });
      setEditingId(null);
      setEditDraft(null);
      onNotify('Question updated and quiz total marks recalculated.');
      await loadQuiz();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save question edit.');
    } finally {
      setSavingEdit(false);
    }
  };

  const updateApproval = async (id: string, status: 'approved' | 'rejected') => {
    try {
      await apiRequest(`/api/quiz-generator/questions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ approval_status: status }),
      });
      setQuestions((prev) => prev.map((q) => (q.id === id ? { ...q, approval_status: status } : q)));
      onNotify(status === 'approved' ? 'Question approved.' : 'Question rejected.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update question status.');
    }
  };

  const deleteQuestion = async (id: string) => {
    try {
      await apiRequest(`/api/questions/${id}`, { method: 'DELETE' });
      setQuestions((prev) => prev.filter((q) => q.id !== id));
      setSelectedIds((prev) => prev.filter((x) => x !== id));
      onNotify('Question removed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete question.');
    }
  };

  const regenerateOne = async (id: string) => {
    setRegenId(id);
    setError(null);
    try {
      const res = await apiRequest<{ item: ReviewQuestion }>(`/api/quiz-generator/questions/${id}/regenerate`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setQuestions((prev) => prev.map((q) => (q.id === id ? { ...q, ...res.item } : q)));
      onNotify('Question regenerated — please review before publishing.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to regenerate question.');
    } finally {
      setRegenId(null);
    }
  };

  const regenerateSelected = async () => {
    if (selectedIds.length === 0) return;
    setBulkRegenRunning(true);
    setError(null);
    let okCount = 0;
    for (const qid of selectedIds) {
      try {
        setRegenId(qid);
        const res = await apiRequest<{ item: ReviewQuestion }>(`/api/quiz-generator/questions/${qid}/regenerate`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        setQuestions((prev) => prev.map((q) => (q.id === qid ? { ...q, ...res.item } : q)));
        okCount++;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'One selected question failed to regenerate.');
      }
    }
    setRegenId(null);
    setBulkRegenRunning(false);
    setSelectedIds([]);
    if (okCount > 0) onNotify(`Regenerated ${okCount} selected question(s).`);
  };

  const approveAll = async () => {
    try {
      const res = await apiRequest<{ approved_count: number }>(`/api/quiz-generator/quizzes/${quizId}/approve-all`, {
        method: 'POST',
      });
      onNotify(`Approved ${res.approved_count} question(s).`);
      await loadQuiz();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve questions.');
    }
  };

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const opts =
      manualType === 'true_false'
        ? [
            { label: 'A', text: 'True', is_correct: manualOptions[0].is_correct },
            { label: 'B', text: 'False', is_correct: !manualOptions[0].is_correct },
          ]
        : manualType === 'single_mcq' || manualType === 'multi_mcq'
        ? manualOptions.filter((o) => o.text.trim())
        : [];
    try {
      await apiRequest(`/api/quiz-generator/quizzes/${quizId}/questions`, {
        method: 'POST',
        body: JSON.stringify({
          stem: manualStem,
          question_type: manualType,
          difficulty: manualDiff,
          marks: Number(manualMarks) || 1,
          explanation: manualExplanation,
          correct_answer_text: manualAnswerText || undefined,
          options: opts,
        }),
      });
      setShowAdd(false);
      setManualStem('');
      setManualExplanation('');
      setManualAnswerText('');
      setManualOptions([
        { label: 'A', text: '', is_correct: true },
        { label: 'B', text: '', is_correct: false },
        { label: 'C', text: '', is_correct: false },
        { label: 'D', text: '', is_correct: false },
      ]);
      onNotify('Manual question added.');
      await loadQuiz();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add manual question.');
    }
  };

  const handlePublish = async (e: React.FormEvent, publishStatus: 'draft' | 'scheduled' | 'published') => {
    e.preventDefault();
    if (pubInstIds.length === 0) {
      setError('Select at least one institute to assign this quiz.');
      return;
    }
    setPublishing(true);
    setError(null);
    try {
      await apiRequest(`/api/quiz-generator/quizzes/${quizId}/publish`, {
        method: 'POST',
        body: JSON.stringify({
          title: pubTitle.trim(),
          instructions: pubInstructions.trim(),
          institute_ids: pubInstIds,
          batch_ids: pubBatchIds,
          course_id: pubCourseId || null,
          target_class: pubClass.trim() || null,
          starts_at: pubStartsAt || null,
          ends_at: pubEndsAt || null,
          is_timed: pubIsTimed,
          duration_minutes: Number(pubDuration) || 30,
          max_attempts: Number(pubMaxAttempts) || 1,
          randomize_questions: pubRandQ,
          randomize_options: pubRandO,
          mode: pubMode,
          show_answers_after_submit: pubShowAns,
          show_explanations_after_submit: pubShowExp,
          show_leaderboard: pubLeaderboard,
          anonymize_leaderboard: pubAnonymize,
          negative_marking: pubNeg,
          negative_marks_per_wrong: pubNeg ? Number(pubNegMarks) || 0 : 0,
          unanswered_marks: Number(pubUnansMarks) || 0,
          status: publishStatus,
          approve_reviewed_automatically: pubApproveAuto,
        }),
      });
      setShowPublish(false);
      onNotify(
        publishStatus === 'published'
          ? 'Quiz published and assigned to students!'
          : publishStatus === 'scheduled'
          ? 'Quiz scheduled successfully!'
          : 'Quiz settings saved as draft.'
      );
      onPublished();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Publishing failed.');
    } finally {
      setPublishing(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-28 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="no-print flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
        <div className="flex items-start gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-[#101B3D] dark:text-white truncate">
              {String(quiz?.title || 'Quiz Review')}
            </h2>
            <p className="text-xs text-slate-500 tabular-nums">
              {String(quiz?.exam_category || '')} · {questions.length} Qs · {approvedCount} Approved · {totalMarks} Max Marks
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={regenerateSelected}
              disabled={bulkRegenRunning}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#7C3AED] px-3 py-2 text-xs font-semibold text-white hover:bg-purple-600 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${bulkRegenRunning ? 'animate-spin' : ''}`} />
              Regenerate ({selectedIds.length})
            </button>
          )}
          <button type="button" onClick={() => setShowAdd(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
            <Plus className="h-3.5 w-3.5" /> Add Manual Question
          </button>
          <button type="button" onClick={() => setShowPreview(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
            <Eye className="h-3.5 w-3.5" /> Preview Quiz
          </button>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
            <Printer className="h-3.5 w-3.5" /> Print
          </button>
          <button type="button" onClick={approveAll} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500">
            <CheckSquare className="h-3.5 w-3.5" /> Approve All
          </button>
          <button type="button" onClick={() => setShowPublish(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500">
            <Send className="h-3.5 w-3.5" /> Publish Quiz
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <EduVistaDocumentHeader printOnly documentTitle={String(quiz?.title || 'Quiz Paper')} />

      {questions.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-10 text-center text-sm text-slate-500">
          No questions in this quiz yet. Click &ldquo;Add Manual Question&rdquo; or wait for generation batches to complete.
        </div>
      ) : (
        <div className="space-y-3">
          {questions.map((q, idx) => {
            const isEditing = editingId === q.id && editDraft;
            const isSelected = selectedIds.includes(q.id);
            const isRegenerating = regenId === q.id;
            return (
              <div
                key={q.id}
                className={`rounded-xl border bg-white dark:bg-[#0E1733] p-5 space-y-3 transition ${
                  isSelected ? 'border-[#7C3AED] ring-1 ring-[#7C3AED]/30' : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() =>
                        setSelectedIds((prev) =>
                          prev.includes(q.id) ? prev.filter((x) => x !== q.id) : [...prev, q.id]
                        )
                      }
                      className="no-print"
                      aria-label={`Select question ${idx + 1}`}
                    />
                    <span className="font-mono font-bold text-[#101B3D] dark:text-white">Q{idx + 1}</span>
                    <span className="text-slate-500 capitalize">
                      {q.difficulty} · {QUESTION_TYPE_LABELS[q.question_type] || q.question_type} · {q.marks} mark{q.marks === 1 ? '' : 's'}
                    </span>
                  </div>
                  <span
                    className={`font-semibold capitalize ${
                      q.approval_status === 'approved'
                        ? 'text-emerald-600'
                        : q.approval_status === 'rejected'
                        ? 'text-rose-600'
                        : 'text-amber-600'
                    }`}
                  >
                    {q.approval_status.replace('_', ' ')}
                  </span>
                </div>

                {isEditing ? (
                  <div className="space-y-3 pt-1">
                    <textarea
                      rows={3}
                      value={editDraft.stem}
                      onChange={(e) => setEditDraft({ ...editDraft, stem: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent px-3 py-2 text-sm"
                    />
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] text-slate-500 mb-1">Difficulty</label>
                        <select
                          value={editDraft.difficulty}
                          onChange={(e) => setEditDraft({ ...editDraft, difficulty: e.target.value as 'easy' | 'medium' | 'hard' })}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent px-2.5 py-1.5 text-xs"
                        >
                          <option value="easy">Easy</option>
                          <option value="medium">Medium</option>
                          <option value="hard">Hard</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-500 mb-1">Marks</label>
                        <input
                          type="number"
                          step={0.25}
                          min={0.25}
                          value={editDraft.marks}
                          onChange={(e) => setEditDraft({ ...editDraft, marks: Number(e.target.value) })}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    </div>

                    {editDraft.options.length > 0 ? (
                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold text-slate-500">Options (check correct answer{editDraft.question_type === 'multi_mcq' ? 's' : ''})</div>
                        {editDraft.options.map((o, oi) => (
                          <div key={oi} className="flex items-center gap-2">
                            <input
                              type={editDraft.question_type === 'multi_mcq' ? 'checkbox' : 'radio'}
                              name={`correct-${editDraft.id}`}
                              checked={o.is_correct}
                              onChange={() => {
                                const next = editDraft.options.map((opt, idx2) =>
                                  editDraft.question_type === 'multi_mcq'
                                    ? idx2 === oi ? { ...opt, is_correct: !opt.is_correct } : opt
                                    : { ...opt, is_correct: idx2 === oi }
                                );
                                setEditDraft({ ...editDraft, options: next });
                              }}
                            />
                            <span className="font-mono text-xs font-bold w-5">{o.label}.</span>
                            <input
                              value={o.text}
                              onChange={(e) => {
                                const next = editDraft.options.map((opt, idx2) =>
                                  idx2 === oi ? { ...opt, text: e.target.value } : opt
                                );
                                setEditDraft({ ...editDraft, options: next });
                              }}
                              className="flex-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent px-2.5 py-1.5 text-xs"
                            />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div>
                        <label className="block text-[11px] text-slate-500 mb-1">Correct Answer</label>
                        <input
                          value={editDraft.correct_answer_text || ''}
                          onChange={(e) => setEditDraft({ ...editDraft, correct_answer_text: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Explanation</label>
                      <textarea
                        rows={2}
                        value={editDraft.explanation}
                        onChange={(e) => setEditDraft({ ...editDraft, explanation: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-transparent px-3 py-2 text-xs"
                      />
                    </div>

                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => { setEditingId(null); setEditDraft(null); }} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold">Cancel</button>
                      <button type="button" disabled={savingEdit} onClick={saveEdit} className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white">
                        {savingEdit ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save Changes
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="text-sm font-medium text-[#101B3D] dark:text-white whitespace-pre-wrap">{q.stem}</p>
                    {q.options.length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        {q.options.map((o, oi) => (
                          <div
                            key={o.id || oi}
                            className={`rounded-lg border px-3 py-2 ${
                              o.is_correct
                                ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30 font-medium text-emerald-900 dark:text-emerald-200'
                                : 'border-slate-200 dark:border-slate-800'
                            }`}
                          >
                            <span className="font-mono font-bold mr-1.5">{o.label}.</span>{o.text}
                          </div>
                        ))}
                      </div>
                    ) : q.correct_answer_text ? (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/30 px-3 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                        Answer: {q.correct_answer_text}
                      </div>
                    ) : null}

                    {q.explanation && (
                      <div className="border-t border-slate-100 dark:border-slate-800 pt-2 text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                        <span className="font-semibold text-[#101B3D] dark:text-white">Explanation: </span>{q.explanation}
                      </div>
                    )}

                    <div className="no-print flex flex-wrap items-center justify-end gap-2 pt-1">
                      <button type="button" onClick={() => startEdit(q)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800">
                        <Edit3 className="h-3.5 w-3.5" /> Edit
                      </button>
                      <button type="button" disabled={isRegenerating} onClick={() => regenerateOne(q.id)} className="inline-flex items-center gap-1 rounded-lg border border-purple-200 dark:border-purple-700/60 px-3 py-1.5 text-xs font-medium text-[#7C3AED] dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/30 disabled:opacity-50">
                        <RefreshCw className={`h-3.5 w-3.5 ${isRegenerating ? 'animate-spin' : ''}`} /> Regenerate
                      </button>
                      {q.approval_status !== 'approved' && (
                        <button type="button" onClick={() => updateApproval(q.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500">
                          <Check className="h-3.5 w-3.5" /> Approve
                        </button>
                      )}
                      <button type="button" onClick={() => deleteQuestion(q.id)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/20">
                        <Trash2 className="h-3.5 w-3.5" /> Delete
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      <EduVistaDocumentFooter printOnly />

      {/* Add Manual Question Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleAddManual} className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">Add Manual Question</h3>
              <button type="button" onClick={() => setShowAdd(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <select value={manualType} onChange={(e) => setManualType(e.target.value as typeof manualType)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-2 text-xs">
                <option value="single_mcq">Single MCQ</option>
                <option value="multi_mcq">Multi-Select MCQ</option>
                <option value="true_false">True / False</option>
                <option value="fill_blank">Fill in Blanks</option>
                <option value="numerical">Numerical</option>
              </select>
              <select value={manualDiff} onChange={(e) => setManualDiff(e.target.value as typeof manualDiff)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-2 text-xs">
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
              <input type="number" step={0.25} min={0.25} value={manualMarks} onChange={(e) => setManualMarks(Number(e.target.value))} placeholder="Marks" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-2 text-xs" />
            </div>
            <textarea required rows={3} value={manualStem} onChange={(e) => setManualStem(e.target.value)} placeholder="Write the question statement..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />

            {(manualType === 'single_mcq' || manualType === 'multi_mcq') && (
              <div className="space-y-2">
                {manualOptions.map((o, i) => (
                  <div key={o.label} className="flex items-center gap-2">
                    <input
                      type={manualType === 'multi_mcq' ? 'checkbox' : 'radio'}
                      name="manual-correct"
                      checked={o.is_correct}
                      onChange={() =>
                        setManualOptions((prev) =>
                          prev.map((opt, idx) =>
                            manualType === 'multi_mcq'
                              ? idx === i ? { ...opt, is_correct: !opt.is_correct } : opt
                              : { ...opt, is_correct: idx === i }
                          )
                        )
                      }
                    />
                    <span className="font-mono text-xs font-bold w-5">{o.label}.</span>
                    <input required value={o.text} onChange={(e) => setManualOptions((prev) => prev.map((opt, idx) => (idx === i ? { ...opt, text: e.target.value } : opt)))} placeholder={`Option ${o.label}`} className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs" />
                  </div>
                ))}
              </div>
            )}

            {manualType === 'true_false' && (
              <div className="flex gap-4 text-xs">
                <label className="flex items-center gap-1.5"><input type="radio" checked={manualOptions[0].is_correct} onChange={() => setManualOptions([{ label: 'A', text: 'True', is_correct: true }, { label: 'B', text: 'False', is_correct: false }])} /> Correct Answer: True</label>
                <label className="flex items-center gap-1.5"><input type="radio" checked={!manualOptions[0].is_correct} onChange={() => setManualOptions([{ label: 'A', text: 'True', is_correct: false }, { label: 'B', text: 'False', is_correct: true }])} /> Correct Answer: False</label>
              </div>
            )}

            {(manualType === 'fill_blank' || manualType === 'numerical') && (
              <input required value={manualAnswerText} onChange={(e) => setManualAnswerText(e.target.value)} placeholder="Exact correct answer" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            )}

            <textarea rows={2} value={manualExplanation} onChange={(e) => setManualExplanation(e.target.value)} placeholder="Explanation (shown to students if enabled)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAdd(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white">Add Question</button>
            </div>
          </form>
        </div>
      )}

      {/* Student Preview Modal */}
      {showPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="font-display text-lg font-bold">{String(quiz?.title || 'Quiz Preview')}</h3>
                <p className="text-xs text-slate-500">Student View Preview · {questions.length} Questions · {totalMarks} Marks</p>
              </div>
              <button type="button" onClick={() => setShowPreview(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="space-y-4">
              {questions.filter((q) => q.approval_status !== 'rejected').map((q, i) => (
                <div key={q.id} className="space-y-2 border-b border-slate-100 dark:border-slate-800 pb-4 last:border-0">
                  <div className="text-sm font-medium text-[#101B3D] dark:text-white">
                    <span className="font-mono font-bold mr-2">Q{i + 1}.</span>{q.stem}
                  </div>
                  {q.options.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {q.options.map((o, oi) => (
                        <div key={oi} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2">
                          <span className="font-mono font-semibold mr-1.5">{o.label}.</span>{o.text}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-400">
                      Student answer input field
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Full Publish & Assign Modal */}
      {showPublish && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
          <form onSubmit={(e) => handlePublish(e, 'published')} className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">Publish & Assign Quiz</h3>
              <button type="button" onClick={() => setShowPublish(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-slate-500 mb-1">Quiz Title</label>
                <input required value={pubTitle} onChange={(e) => setPubTitle(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-slate-500 mb-1">Instructions</label>
                <textarea rows={2} value={pubInstructions} onChange={(e) => setPubInstructions(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Course</label>
                <select value={pubCourseId} onChange={(e) => setPubCourseId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
                  <option value="">All Courses</option>
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Target Class</label>
                <input value={pubClass} onChange={(e) => setPubClass(e.target.value)} placeholder="12th Science" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Available From</label>
                <input type="datetime-local" value={pubStartsAt} onChange={(e) => setPubStartsAt(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Deadline</label>
                <input type="datetime-local" value={pubEndsAt} onChange={(e) => setPubEndsAt(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Mode</label>
                <select value={pubMode} onChange={(e) => setPubMode(e.target.value as 'assessment' | 'practice')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
                  <option value="assessment">Assessment Mode</option>
                  <option value="practice">Practice Mode</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Duration (min)</label>
                  <input type="number" min={1} max={360} disabled={!pubIsTimed} value={pubDuration} onChange={(e) => setPubDuration(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-2 text-xs disabled:opacity-40" />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Max Attempts</label>
                  <input type="number" min={1} max={20} value={pubMaxAttempts} onChange={(e) => setPubMaxAttempts(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-2 text-xs" />
                </div>
              </div>
            </div>

            {institutes.length > 0 && (
              <div>
                <div className="text-[11px] font-semibold text-slate-500 mb-1.5">Assign to Institutes *</div>
                <div className="flex flex-wrap gap-2">
                  {institutes.map((inst) => (
                    <label key={inst.id} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pubInstIds.includes(inst.id)}
                        onChange={() =>
                          setPubInstIds((prev) =>
                            prev.includes(inst.id) ? prev.filter((x) => x !== inst.id) : [...prev, inst.id]
                          )
                        }
                      />
                      <span>{inst.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {batches.length > 0 && (
              <div>
                <div className="text-[11px] font-semibold text-slate-500 mb-1.5">Specific Batches (optional — leave empty for all batches)</div>
                <div className="flex flex-wrap gap-2 max-h-24 overflow-y-auto">
                  {batches.filter((b) => pubInstIds.includes(b.institute_id)).map((b) => (
                    <label key={b.id} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pubBatchIds.includes(b.id)}
                        onChange={() =>
                          setPubBatchIds((prev) =>
                            prev.includes(b.id) ? prev.filter((x) => x !== b.id) : [...prev, b.id]
                          )
                        }
                      />
                      <span>{b.name}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubIsTimed} onChange={(e) => setPubIsTimed(e.target.checked)} /> Timed Quiz</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubRandQ} onChange={(e) => setPubRandQ(e.target.checked)} /> Randomize Questions</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubRandO} onChange={(e) => setPubRandO(e.target.checked)} /> Randomize Options</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubShowAns} onChange={(e) => setPubShowAns(e.target.checked)} /> Show Answers</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubShowExp} onChange={(e) => setPubShowExp(e.target.checked)} /> Show Explanations</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubLeaderboard} onChange={(e) => setPubLeaderboard(e.target.checked)} /> Leaderboard</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubAnonymize} onChange={(e) => setPubAnonymize(e.target.checked)} /> Anonymize Names</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubNeg} onChange={(e) => setPubNeg(e.target.checked)} /> Negative Marking</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={pubApproveAuto} onChange={(e) => setPubApproveAuto(e.target.checked)} /> Approve Reviewed</label>
            </div>

            {pubNeg && (
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Negative Marks / Wrong</label>
                  <input type="number" step={0.25} min={0} value={pubNegMarks} onChange={(e) => setPubNegMarks(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-1.5" />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Unanswered Marks</label>
                  <input type="number" step={0.25} value={pubUnansMarks} onChange={(e) => setPubUnansMarks(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-1.5" />
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button type="button" disabled={publishing} onClick={(e) => handlePublish(e, 'draft')} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Save Draft</button>
              <button type="button" disabled={publishing} onClick={(e) => handlePublish(e, 'scheduled')} className="rounded-lg bg-[#7C3AED] px-4 py-2 text-xs font-semibold text-white">Schedule</button>
              <button type="submit" disabled={publishing} className="rounded-lg bg-emerald-600 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-60">
                {publishing ? 'Publishing...' : 'Publish Now'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
