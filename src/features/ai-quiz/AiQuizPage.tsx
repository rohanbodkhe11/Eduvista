import React, { useEffect, useMemo, useState } from 'react';
import { Sparkles, Upload, Loader2, Check, X, Trash2, AlertCircle, Printer, Send } from 'lucide-react';
import type { Chapter, Course, DifficultyLevel, Institute, QuestionItem, QuestionType, Subject } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface AiQuizPageProps {
  institutes?: Institute[];
  courses: Course[];
  subjects: Subject[];
  chapters: Chapter[];
  onNotify: (msg: string) => void;
}

export function AiQuizPage({ institutes = [], courses, subjects, chapters, onNotify }: AiQuizPageProps) {
  const [method, setMethod] = useState<'topic' | 'text' | 'pdf'>('topic');
  const [courseId, setCourseId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [chapterId, setChapterId] = useState('');
  const [topic, setTopic] = useState('');
  const [sourceText, setSourceText] = useState('');
  const [pdfBase64, setPdfBase64] = useState<string | undefined>();
  const [pdfPages, setPdfPages] = useState<Array<{ page: number; text: string }>>([]);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [count, setCount] = useState(5);
  const [marksPerQuestion, setMarksPerQuestion] = useState(1);
  const [difficulty, setDifficulty] = useState<DifficultyLevel>('mixed');
  const [questionType, setQuestionType] = useState<QuestionType>('single_mcq');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bank, setBank] = useState<QuestionItem[]>([]);
  const [loadingBank, setLoadingBank] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending_review' | 'approved'>('all');

  // Direct Publish as Quiz modal state
  const [showQuizModal, setShowQuizModal] = useState(false);
  const [quizTitle, setQuizTitle] = useState('');
  const [quizDuration, setQuizDuration] = useState(30);
  const [selectedQIds, setSelectedQIds] = useState<string[]>([]);
  const [targetInstIds, setTargetInstIds] = useState<string[]>([]);
  const [publishing, setPublishing] = useState(false);

  const filteredSubjects = useMemo(() => {
    if (!courseId) return subjects;
    const match = subjects.filter((s) => s.course_id === courseId || !s.course_id);
    return match.length > 0 ? match : subjects;
  }, [courseId, subjects]);

  const filteredChapters = useMemo(() => {
    if (!subjectId) return [];
    return chapters.filter((ch) => ch.subject_id === subjectId);
  }, [subjectId, chapters]);

  const loadBank = async () => {
    setLoadingBank(true);
    try {
      const res = await apiRequest<{ items: QuestionItem[] }>(`/api/questions?status=${statusFilter}`);
      setBank(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load question bank.');
    } finally {
      setLoadingBank(false);
    }
  };

  useEffect(() => {
    loadBank();
  }, [statusFilter]);

  useEffect(() => {
    if (!courseId && courses[0]) setCourseId(courses[0].id);
  }, [courses, courseId]);

  useEffect(() => {
    if (subjectId && !filteredSubjects.some((s) => s.id === subjectId)) {
      setSubjectId('');
      setChapterId('');
    }
  }, [filteredSubjects, subjectId]);

  useEffect(() => {
    if (institutes.length > 0 && targetInstIds.length === 0) {
      setTargetInstIds(institutes.map((i) => i.id));
    }
  }, [institutes, targetInstIds.length]);

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    if (file.size > 15 * 1024 * 1024) {
      setError('PDF must be under 15 MB.');
      return;
    }
    setPdfUploading(true);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await apiRequest<{ filename: string; pages: Array<{ page: number; text: string }>; pdfBase64: string }>('/api/ai/extract-pdf', {
        method: 'POST',
        body: fd,
      });
      setPdfPages(res.pages);
      setPdfBase64(res.pdfBase64);
      setSourceText(res.pages.map((p) => `[Page ${p.page}]\n${p.text}`).join('\n\n'));
      onNotify(`Extracted ${res.pages.length} page(s) from ${res.filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF extraction failed.');
    } finally {
      setPdfUploading(false);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (method === 'topic' && !topic.trim() && !subjectId && !chapterId) {
      setError('Enter a topic (for example: "Rotational Motion" or "Electrostatics") or choose a subject.');
      return;
    }
    if (method === 'text' && sourceText.trim().length < 20) {
      setError('Paste at least a short paragraph of study notes (20+ characters).');
      return;
    }
    if (method === 'pdf' && !pdfBase64 && sourceText.trim().length < 20) {
      setError('Please upload a PDF file first.');
      return;
    }

    setGenerating(true);
    try {
      const res = await apiRequest<{ questions: QuestionItem[]; model: string }>('/api/ai/generate-quiz', {
        method: 'POST',
        body: JSON.stringify({
          sourceMethod: method,
          courseId: courseId || undefined,
          subjectId: subjectId || undefined,
          chapterId: chapterId || undefined,
          topic: topic.trim(),
          sourceText,
          pdfBase64: method === 'pdf' ? pdfBase64 : undefined,
          count: Math.min(30, Math.max(1, Number(count) || 5)),
          difficulty,
          questionType,
          marksPerQuestion: Math.max(0.5, Number(marksPerQuestion) || 1),
        }),
      });
      onNotify(`Generated ${res.questions.length} draft question(s) into the review queue.`);
      setStatusFilter('pending_review');
      loadBank();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const updateStatus = async (id: string, approval_status: 'approved' | 'rejected') => {
    try {
      await apiRequest(`/api/questions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ approval_status }),
      });
      onNotify(approval_status === 'approved' ? 'Question approved and added to Question Bank.' : 'Question rejected.');
      loadBank();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update question status.');
    }
  };

  const deleteQuestion = async (id: string) => {
    try {
      await apiRequest(`/api/questions/${id}`, { method: 'DELETE' });
      setSelectedQIds((prev) => prev.filter((qId) => qId !== id));
      onNotify('Question removed.');
      loadBank();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete question.');
    }
  };

  const approvedQuestions = bank.filter((q) => q.approval_status === 'approved');

  const openPublishModal = () => {
    setError(null);
    setSelectedQIds(approvedQuestions.map((q) => q.id));
    setQuizTitle(topic.trim() ? `${topic.trim()} Practice Test` : 'EduVista Practice Quiz');
    setShowQuizModal(true);
  };

  const handlePublishQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedQIds.length === 0) {
      setError('Select at least one approved question to publish.');
      return;
    }
    setPublishing(true);
    setError(null);
    try {
      await apiRequest('/api/quizzes', {
        method: 'POST',
        body: JSON.stringify({
          title: quizTitle.trim(),
          course_id: courseId || null,
          subject_id: subjectId || null,
          difficulty,
          duration_minutes: Math.max(5, Number(quizDuration) || 30),
          status: 'published',
          institute_ids: targetInstIds.length > 0 ? targetInstIds : undefined,
          question_ids: selectedQIds,
        }),
      });
      setShowQuizModal(false);
      onNotify('Quiz published! Students can now attempt it under Online Exams.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to publish quiz.');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">AI Quiz Generator & Question Bank</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Generate MHT-CET, HSC, NEET & JEE drafts from topics, notes, or PDFs. Review and approve before publishing.
          </p>
        </div>
        {approvedQuestions.length > 0 && (
          <button
            type="button"
            onClick={openPublishModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 self-start sm:self-auto"
          >
            <Send className="h-3.5 w-3.5" /> Publish Approved Quiz ({approvedQuestions.length})
          </button>
        )}
      </div>

      <form onSubmit={handleGenerate} className="no-print rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="inline-flex flex-wrap p-1 bg-slate-100 dark:bg-slate-800 rounded-lg gap-1">
          {([['topic', 'By Topic / Chapter'], ['text', 'Paste Study Notes'], ['pdf', 'Upload PDF']] as const).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setMethod(key)} className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition ${method === key ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}>
              {label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Course</label>
            <select value={courseId} onChange={(e) => setCourseId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              <option value="">Any Course</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Subject (Optional)</label>
            <select value={subjectId} onChange={(e) => { setSubjectId(e.target.value); setChapterId(''); }} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              <option value="">General / From Topic</option>
              {filteredSubjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Chapter (Optional)</label>
            <select value={chapterId} onChange={(e) => setChapterId(e.target.value)} disabled={filteredChapters.length === 0} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm disabled:opacity-50">
              <option value="">Any Chapter</option>
              {filteredChapters.map((ch) => <option key={ch.id} value={ch.id}>{ch.chapter_number}. {ch.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Difficulty</label>
            <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as DifficultyLevel)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              <option value="mixed">Mixed Difficulty</option>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Count</label>
              <input type="number" min={1} max={30} value={count} onChange={(e) => setCount(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Marks</label>
              <input type="number" min={0.5} step={0.5} max={20} value={marksPerQuestion} onChange={(e) => setMarksPerQuestion(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Question Type</label>
            <select value={questionType} onChange={(e) => setQuestionType(e.target.value as QuestionType)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              <option value="single_mcq">Single-Correct MCQ</option>
              <option value="multi_mcq">Multiple-Correct MCQ</option>
              <option value="assertion_reason">Assertion & Reason</option>
              <option value="numerical">Numerical</option>
              <option value="descriptive">Descriptive (Board)</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Topic / Concept Focus</label>
            <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Electrostatics — Gauss Law & Capacitance, Genetics, Integration" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
          </div>
        </div>

        {method === 'pdf' && (
          <div className="space-y-2">
            <label className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-5 text-sm text-slate-600 dark:text-slate-300 cursor-pointer hover:border-blue-500">
              {pdfUploading ? <Loader2 className="h-4 w-4 animate-spin text-blue-600" /> : <Upload className="h-4 w-4 text-blue-600" />}
              <span>
                {pdfUploading
                  ? 'Extracting PDF text...'
                  : pdfPages.length > 0
                  ? `${pdfPages.length} page(s) extracted — click to replace PDF`
                  : 'Upload PDF chapter notes (max 15 MB)'}
              </span>
              <input type="file" accept="application/pdf" onChange={handlePdfUpload} disabled={pdfUploading} className="hidden" />
            </label>
          </div>
        )}

        {(method === 'text' || (method === 'pdf' && sourceText)) && (
          <textarea
            rows={5}
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            placeholder="Paste study material text here (minimum 20 characters)..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
          />
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end">
          <button type="submit" disabled={generating || pdfUploading} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
            {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {generating ? 'Generating Draft Questions...' : 'Generate Draft Questions'}
          </button>
        </div>
      </form>

      {/* Mandatory Review Queue & Reusable Bank */}
      <div className="space-y-4">
        <EduVistaDocumentHeader
          printOnly
          documentTitle={`Question Paper${topic ? ` — ${topic}` : ''}`}
          instituteName={courses.find((c) => c.id === courseId)?.name}
        />
        <div className="no-print flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Question Review & Bank</h2>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {(['all', 'pending_review', 'approved'] as const).map((st) => (
                <button key={st} type="button" onClick={() => setStatusFilter(st)} className={`px-3 py-1 text-xs font-semibold rounded-md capitalize ${statusFilter === st ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}>
                  {st.replace('_', ' ')}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              disabled={bank.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" /> Print Paper
            </button>
          </div>
        </div>

        {loadingBank ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
            Loading question bank...
          </div>
        ) : bank.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
            No questions in this view yet. Generate drafts above to start reviewing.
          </div>
        ) : (
          <div className="space-y-3">
            {bank.map((q, idx) => (
              <div key={q.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-500 capitalize">
                    Q{idx + 1} · {q.difficulty} · {q.question_type.replace('_', ' ')} · {q.marks} mark{q.marks === 1 ? '' : 's'}
                  </span>
                  <span className={`font-semibold capitalize ${q.approval_status === 'approved' ? 'text-emerald-600' : q.approval_status === 'pending_review' ? 'text-amber-600' : 'text-rose-600'}`}>
                    {q.approval_status.replace('_', ' ')}
                  </span>
                </div>
                <p className="text-sm font-medium text-slate-900 dark:text-white whitespace-pre-wrap">{q.stem}</p>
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
                  <div className="text-xs text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-2 whitespace-pre-wrap">
                    <span className="font-semibold">Explanation:</span> {q.explanation}
                  </div>
                )}
                <div className="no-print flex flex-wrap items-center justify-end gap-2">
                  {q.approval_status !== 'approved' && (
                    <button type="button" onClick={() => updateStatus(q.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500">
                      <Check className="h-3.5 w-3.5" /> Approve
                    </button>
                  )}
                  {q.approval_status !== 'rejected' && q.approval_status !== 'approved' && (
                    <button type="button" onClick={() => updateStatus(q.id, 'rejected')} className="inline-flex items-center gap-1 rounded-lg border border-amber-200 dark:border-amber-600/40 px-3 py-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-500/10">
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                  )}
                  <button type="button" onClick={() => deleteQuestion(q.id)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <EduVistaDocumentFooter printOnly />
      </div>

      {/* Publish Approved Questions as Quiz Modal */}
      {showQuizModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handlePublishQuiz} className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Publish Online Quiz</h2>
              <button type="button" onClick={() => setShowQuizModal(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {error && <div className="text-xs text-rose-600">{error}</div>}
            <input required value={quizTitle} onChange={(e) => setQuizTitle(e.target.value)} placeholder="Quiz title" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">Duration (minutes)</label>
              <input type="number" min={5} max={300} value={quizDuration} onChange={(e) => setQuizDuration(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
            {institutes.length > 0 && (
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1.5">Assign to Institutes</label>
                <div className="flex flex-wrap gap-2">
                  {institutes.map((inst) => {
                    const checked = targetInstIds.includes(inst.id);
                    return (
                      <label key={inst.id} className="inline-flex items-center gap-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setTargetInstIds((prev) =>
                              prev.includes(inst.id) ? prev.filter((id) => id !== inst.id) : [...prev, inst.id]
                            )
                          }
                        />
                        <span>{inst.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="text-xs text-slate-500">
              Including <strong>{selectedQIds.length}</strong> approved question(s) from the current view.
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowQuizModal(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={publishing} className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60">
                {publishing ? 'Publishing...' : 'Publish Quiz'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
