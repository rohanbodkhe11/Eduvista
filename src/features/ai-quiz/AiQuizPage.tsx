import React, { useEffect, useState } from 'react';
import { Sparkles, Upload, Loader2, Check, Trash2, AlertCircle, Printer } from 'lucide-react';
import type { Chapter, Course, DifficultyLevel, QuestionItem, QuestionType, Subject } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface AiQuizPageProps {
  courses: Course[];
  subjects: Subject[];
  chapters: Chapter[];
  onNotify: (msg: string) => void;
}

export function AiQuizPage({ courses, subjects, chapters, onNotify }: AiQuizPageProps) {
  const [method, setMethod] = useState<'topic' | 'text' | 'pdf'>('topic');
  const [courseId, setCourseId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [chapterId, setChapterId] = useState('');
  const [topic, setTopic] = useState('');
  const [sourceText, setSourceText] = useState('');
  const [pdfBase64, setPdfBase64] = useState<string | undefined>();
  const [pdfPages, setPdfPages] = useState<Array<{ page: number; text: string }>>([]);
  const [count, setCount] = useState(5);
  const [difficulty, setDifficulty] = useState<DifficultyLevel>('mixed');
  const [questionType, setQuestionType] = useState<QuestionType>('single_mcq');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bank, setBank] = useState<QuestionItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending_review' | 'approved'>('all');

  const loadBank = async () => {
    const res = await apiRequest<{ items: QuestionItem[] }>(`/api/questions?status=${statusFilter}`);
    setBank(res.items);
  };

  useEffect(() => {
    loadBank();
  }, [statusFilter]);

  useEffect(() => {
    if (!courseId && courses[0]) setCourseId(courses[0].id);
    if (!subjectId && subjects[0]) setSubjectId(subjects[0].id);
  }, [courses, subjects, courseId, subjectId]);

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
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
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setGenerating(true);
    try {
      const res = await apiRequest<{ questions: QuestionItem[]; model: string }>('/api/ai/generate-quiz', {
        method: 'POST',
        body: JSON.stringify({
          sourceMethod: method,
          courseId: courseId || courses[0]?.id,
          subjectId: subjectId || subjects[0]?.id,
          chapterId: chapterId || undefined,
          topic,
          sourceText,
          pdfBase64: method === 'pdf' ? pdfBase64 : undefined,
          count: Number(count),
          difficulty,
          questionType,
          marksPerQuestion: 1,
        }),
      });
      onNotify(`Generated ${res.questions.length} draft questions into the mandatory review queue.`);
      setStatusFilter('pending_review');
      loadBank();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const updateStatus = async (id: string, approval_status: 'approved' | 'rejected') => {
    await apiRequest(`/api/questions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ approval_status }),
    });
    onNotify(approval_status === 'approved' ? 'Question approved and added to Question Bank.' : 'Question rejected.');
    loadBank();
  };

  const deleteQuestion = async (id: string) => {
    await apiRequest(`/api/questions/${id}`, { method: 'DELETE' });
    loadBank();
  };

  return (
    <div className="space-y-6">
      <div className="no-print">
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">AI Quiz Generator & Question Bank</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Generate drafts from PDF, pasted notes, or syllabus topics. All AI questions require human approval before publication.
        </p>
      </div>

      <form onSubmit={handleGenerate} className="no-print rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {([['topic', 'By Topic / Chapter'], ['text', 'Paste Study Notes'], ['pdf', 'Upload PDF']] as const).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setMethod(key)} className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition ${method === key ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}>
              {label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <select value={courseId} onChange={(e) => setCourseId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
            {courses.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
          </select>
          <select value={subjectId} onChange={(e) => setSubjectId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
            {subjects.length === 0 && <option value="">No subjects yet</option>}
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={chapterId} onChange={(e) => setChapterId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
            <option value="">Any Chapter</option>
            {chapters.map((ch) => <option key={ch.id} value={ch.id}>{ch.name}</option>)}
          </select>
          <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as DifficultyLevel)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
            <option value="mixed">Mixed Difficulty</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
          <input type="number" min={1} max={30} value={count} onChange={(e) => setCount(Number(e.target.value))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" placeholder="Questions" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <select value={questionType} onChange={(e) => setQuestionType(e.target.value as QuestionType)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
            <option value="single_mcq">Single-Correct MCQ</option>
            <option value="multi_mcq">Multiple-Correct MCQ</option>
            <option value="assertion_reason">Assertion & Reason</option>
            <option value="numerical">Numerical</option>
            <option value="descriptive">Descriptive (Board)</option>
          </select>
          <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Topic / concept focus" className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
        </div>

        {method === 'pdf' && (
          <div className="space-y-2">
            <label className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-5 text-sm text-slate-600 dark:text-slate-300 cursor-pointer hover:border-blue-500">
              <Upload className="h-4 w-4 text-blue-600" />
              <span>{pdfPages.length > 0 ? `${pdfPages.length} page(s) extracted — click to replace PDF` : 'Upload PDF chapter notes to extract text'}</span>
              <input type="file" accept="application/pdf" onChange={handlePdfUpload} className="hidden" />
            </label>
          </div>
        )}

        {(method === 'text' || (method === 'pdf' && sourceText)) && (
          <textarea
            rows={5}
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            placeholder="Paste study material text here..."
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
          <button type="submit" disabled={generating} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60">
            {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {generating ? 'Generating Drafts...' : 'Generate Draft Questions'}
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
              <Printer className="h-3.5 w-3.5" /> Print Question Paper
            </button>
          </div>
        </div>

        {bank.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
            No questions in this view yet.
          </div>
        ) : (
          <div className="space-y-3">
            {bank.map((q) => (
              <div key={q.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-500 capitalize">
                    {q.difficulty} · {q.question_type.replace('_', ' ')} · {q.source_method.replace('_', ' ')} · {q.marks} mark{q.marks === 1 ? '' : 's'}
                  </span>
                  <span className={`font-semibold capitalize ${q.approval_status === 'approved' ? 'text-emerald-600' : q.approval_status === 'pending_review' ? 'text-amber-600' : 'text-rose-600'}`}>
                    {q.approval_status.replace('_', ' ')}
                  </span>
                </div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">{q.stem}</p>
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
                  <div className="text-xs text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-2">
                    <span className="font-semibold">Explanation:</span> {q.explanation}
                  </div>
                )}
                <div className="no-print flex items-center justify-end gap-2">
                  {q.approval_status !== 'approved' && (
                    <button type="button" onClick={() => updateStatus(q.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500">
                      <Check className="h-3.5 w-3.5" /> Approve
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
    </div>
  );
}
