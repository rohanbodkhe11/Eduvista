import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarClock, CheckCircle2, Layers, Loader2, Sparkles } from 'lucide-react';
import type { Batch, Course, Institute } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';

interface ChapterStat {
  exam_name: string;
  subject_name: string;
  standard: string;
  chapter_number: number;
  chapter_name: string;
  total: number;
  approved: number;
}

interface ChapterQuizBuilderProps {
  institutes: Institute[];
  courses: Course[];
  batches: Batch[];
  onCreated: (quizId: string) => void;
  onNotify: (msg: string) => void;
}

export function ChapterQuizBuilder({ institutes, courses, batches, onCreated, onNotify }: ChapterQuizBuilderProps) {
  const [chapters, setChapters] = useState<ChapterStat[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [examName, setExamName] = useState('MHT-CET');
  const [subjectName, setSubjectName] = useState('Physics');
  const [standard, setStandard] = useState('12');
  const [selectedChapters, setSelectedChapters] = useState<Set<string>>(new Set());

  const [title, setTitle] = useState('');
  const [difficulty, setDifficulty] = useState<'all' | 'unclassified' | 'easy' | 'medium' | 'hard'>('all');
  const [questionCount, setQuestionCount] = useState(20);
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [marksPerCorrect, setMarksPerCorrect] = useState(1);
  const [negativeMarking, setNegativeMarking] = useState(false);
  const [negativeMarks, setNegativeMarks] = useState(0.25);
  const [mode, setMode] = useState<'practice' | 'assessment'>('practice');
  const [resultsReleaseMode, setResultsReleaseMode] = useState<'after_end_time' | 'immediately'>('after_end_time');
  const [publishImmediately, setPublishImmediately] = useState(true);
  const [selectedInstIds, setSelectedInstIds] = useState<Set<string>>(new Set(institutes.map((i) => i.id)));
  const [courseId, setCourseId] = useState('');
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(new Set());
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiRequest<{ chapters: ChapterStat[] }>('/api/question-bank/summary');
      setChapters(r.chapters || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const filteredChapters = useMemo(
    () =>
      chapters.filter(
        (c) =>
          c.exam_name === examName &&
          (subjectName === 'all' || c.subject_name === subjectName) &&
          (standard === 'all' || c.standard === standard)
      ),
    [chapters, examName, subjectName, standard]
  );

  const availableApprovedCount = useMemo(() => {
    const active = selectedChapters.size > 0
      ? filteredChapters.filter((c) => selectedChapters.has(c.chapter_name))
      : filteredChapters;
    return active.reduce((sum, c) => sum + c.approved, 0);
  }, [filteredChapters, selectedChapters]);

  const uniqueExams = useMemo(() => Array.from(new Set(chapters.map((c) => c.exam_name))), [chapters]);
  const uniqueSubjects = useMemo(() => Array.from(new Set(chapters.map((c) => c.subject_name))), [chapters]);
  const uniqueStandards = useMemo(() => Array.from(new Set(chapters.map((c) => c.standard))), [chapters]);

  const toggleChapter = (name: string) => {
    const next = new Set(selectedChapters);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setSelectedChapters(next);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (availableApprovedCount === 0) {
      onNotify('Approve questions in the selected chapters first.');
      return;
    }
    const finalTitle =
      title.trim() ||
      `${examName} ${subjectName} ${selectedChapters.size === 1 ? Array.from(selectedChapters)[0] : selectedChapters.size > 1 ? `(${selectedChapters.size} Chapters)` : 'Full Mock'}`;

    setSubmitting(true);
    try {
      const res = await apiRequest<{ quiz_id: string; question_count: number }>('/api/question-bank/create-chapter-quiz', {
        method: 'POST',
        body: JSON.stringify({
          title: finalTitle,
          examName,
          subjectName,
          standard,
          chapters: Array.from(selectedChapters),
          difficulty,
          questionCount: Math.min(questionCount, availableApprovedCount),
          durationMinutes,
          marksPerCorrect,
          negativeMarking,
          negativeMarks: negativeMarking ? negativeMarks : 0,
          mode,
          publishImmediately,
          instituteIds: Array.from(selectedInstIds),
          courseId: courseId || null,
          batchIds: Array.from(selectedBatchIds),
          startsAt: startsAt ? new Date(startsAt).toISOString() : null,
          endsAt: endsAt ? new Date(endsAt).toISOString() : null,
          resultsReleaseMode,
        }),
      });
      onNotify(`Created quiz with ${res.question_count} approved Question Bank MCQs.`);
      onCreated(res.quiz_id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to create quiz.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-12 text-sm text-slate-500 gap-2">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading approved Question Bank chapters...
      </div>
    );
  }

  if (chapters.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
        <EmptyState
          icon={Layers}
          title="No Question Bank chapters yet"
          description="Import questions from a PDF inside Question Bank and approve chapters before creating chapter-wise quizzes."
        />
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
        <div>
          <h2 className="font-display text-base font-bold text-[#101B3D] dark:text-white">
            Create Chapter-Wise Quiz from Approved Bank
          </h2>
          <p className="text-xs text-slate-500">
            Selects strictly from approved MCQs with random non-repeating selection.
          </p>
        </div>
        <div className="font-mono text-xs font-semibold text-emerald-600">
          {availableApprovedCount} approved MCQ{availableApprovedCount === 1 ? '' : 's'} available
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <label className="text-xs space-y-1">
          <span className="font-semibold">Quiz Title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Auto-generated if left blank"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
          />
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Exam</span>
          <select value={examName} onChange={(e) => { setExamName(e.target.value); setSelectedChapters(new Set()); }} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
            {uniqueExams.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Subject</span>
          <select value={subjectName} onChange={(e) => { setSubjectName(e.target.value); setSelectedChapters(new Set()); }} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
            <option value="all">All Subjects</option>
            {uniqueSubjects.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Standard</span>
          <select value={standard} onChange={(e) => { setStandard(e.target.value); setSelectedChapters(new Set()); }} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
            <option value="all">All Standards</option>
            {uniqueStandards.map((x) => <option key={x} value={x}>Std. {x}</option>)}
          </select>
        </label>
      </div>

      {/* Chapter selector */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold">Chapters (select one, multiple, or leave empty for full subject mock)</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setSelectedChapters(new Set(filteredChapters.filter((c) => c.approved > 0).map((c) => c.chapter_name)))}
              className="text-[#2563EB] font-semibold hover:underline"
            >
              Select All Approved
            </button>
            <button type="button" onClick={() => setSelectedChapters(new Set())} className="text-slate-500 hover:underline">
              Full Mock (Clear)
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-60 overflow-y-auto p-1">
          {filteredChapters.map((c) => {
            const checked = selectedChapters.has(c.chapter_name);
            return (
              <label
                key={`${c.subject_name}-${c.standard}-${c.chapter_name}`}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer transition ${
                  checked
                    ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/30'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                } ${c.approved === 0 ? 'opacity-50' : ''}`}
              >
                <span className="flex items-center gap-2 truncate">
                  <input type="checkbox" disabled={c.approved === 0} checked={checked} onChange={() => toggleChapter(c.chapter_name)} />
                  <span className="truncate">{c.chapter_number > 0 ? `${c.chapter_number}. ` : ''}{c.chapter_name}</span>
                </span>
                <span className="font-mono text-[11px] font-semibold text-emerald-600 whitespace-nowrap">{c.approved}/{c.total}</span>
              </label>
            );
          })}
        </div>
      </div>

      {/* Scoring & timing */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <label className="text-xs space-y-1">
          <span className="font-semibold">Questions</span>
          <input type="number" min={1} max={Math.max(1, availableApprovedCount)} value={questionCount} onChange={(e) => setQuestionCount(Number(e.target.value) || 1)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs" />
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Duration (min)</span>
          <input type="number" min={1} max={300} value={durationMinutes} onChange={(e) => setDurationMinutes(Number(e.target.value) || 1)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs" />
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Difficulty</span>
          <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as typeof difficulty)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
            <option value="all">All Levels</option>
            <option value="unclassified">Unclassified</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Marks / Correct</span>
          <input type="number" step="0.25" min={0.25} max={20} value={marksPerCorrect} onChange={(e) => setMarksPerCorrect(Number(e.target.value) || 1)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs" />
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Mode</span>
          <select value={mode} onChange={(e) => setMode(e.target.value as 'practice' | 'assessment')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
            <option value="practice">Practice Mode</option>
            <option value="assessment">Scheduled Exam</option>
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Answer Release</span>
          <select value={resultsReleaseMode} onChange={(e) => setResultsReleaseMode(e.target.value as typeof resultsReleaseMode)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
            <option value="after_end_time">After End Time</option>
            <option value="immediately">Immediately</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-xs">
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={negativeMarking} onChange={(e) => setNegativeMarking(e.target.checked)} />
          Negative marking
        </label>
        {negativeMarking && (
          <input type="number" step="0.25" min={0} max={10} value={negativeMarks} onChange={(e) => setNegativeMarks(Number(e.target.value) || 0)} className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs" />
        )}
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={publishImmediately} onChange={(e) => setPublishImmediately(e.target.checked)} />
          Publish immediately for assigned students
        </label>
      </div>

      {/* Scheduling & assignment */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 border-t border-slate-100 dark:border-slate-800 pt-4">
        <label className="text-xs space-y-1">
          <span className="font-semibold inline-flex items-center gap-1"><CalendarClock className="h-3.5 w-3.5" /> Start Date/Time (optional)</span>
          <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs" />
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">End Date/Time (optional)</span>
          <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs" />
        </label>
        <label className="text-xs space-y-1">
          <span className="font-semibold">Course (optional)</span>
          <select value={courseId} onChange={(e) => setCourseId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
            <option value="">All Courses</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <div className="text-xs space-y-1">
          <span className="font-semibold">Institutes</span>
          <div className="flex flex-wrap gap-2 pt-1">
            {institutes.map((inst) => (
              <label key={inst.id} className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedInstIds.has(inst.id)}
                  onChange={(e) => {
                    const next = new Set(selectedInstIds);
                    if (e.target.checked) next.add(inst.id);
                    else next.delete(inst.id);
                    setSelectedInstIds(next);
                  }}
                />
                <span className="truncate max-w-[110px]">{inst.name}</span>
              </label>
            ))}
          </div>
        </div>
      </div>

      {batches.length > 0 && (
        <div className="text-xs space-y-1">
          <span className="font-semibold">Target Batches (optional)</span>
          <div className="flex flex-wrap gap-3 pt-1">
            {batches.map((b) => (
              <label key={b.id} className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedBatchIds.has(b.id)}
                  onChange={(e) => {
                    const next = new Set(selectedBatchIds);
                    if (e.target.checked) next.add(b.id);
                    else next.delete(b.id);
                    setSelectedBatchIds(next);
                  }}
                />
                {b.name}
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="flex justify-end pt-2">
        <button
          type="submit"
          disabled={submitting || availableApprovedCount === 0}
          className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-5 py-2.5 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50"
        >
          {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : publishImmediately ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
          {publishImmediately ? 'Create & Publish Quiz' : 'Create Draft Quiz'}
        </button>
      </div>
    </form>
  );
}
