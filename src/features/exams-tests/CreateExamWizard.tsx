import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  DEFAULT_STRICT_EXAM_SECURITY,
  type Batch,
  type Course,
  type ExamSecuritySettings,
  type Institute,
  type Subject,
} from '../../types/erp';
import { apiRequest } from '../../services/api';
import type { CentralBankQuestion } from './QuestionBankManager';
import { SecureAssetImage } from './SecureAssetImage';
import { ExamSecuritySettingsSection } from './ExamSecuritySettingsSection';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBJECT_REQUIRED_MSG = 'Please select a subject before creating the examination.';

interface Props {
  institutes: Institute[];
  courses?: Course[];
  subjects?: Subject[];
  batches: Batch[];
  onCreated: (examId: string) => void;
  onNotify: (msg: string) => void;
}

export function CreateExamWizard({ institutes, courses: propCourses, subjects: propSubjects, batches, onCreated, onNotify }: Props) {
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Live Courses & Subjects from PostgreSQL (/api/academics)
  const [courses, setCourses] = useState<Course[]>(propCourses || []);
  const [subjects, setSubjects] = useState<Subject[]>(propSubjects || []);
  const [loadingAcademics, setLoadingAcademics] = useState(true);
  const [academicsError, setAcademicsError] = useState<string | null>(null);

  const loadAcademics = useCallback(async () => {
    setLoadingAcademics(true);
    setAcademicsError(null);
    try {
      const res = await apiRequest<{ courses?: Course[]; subjects?: Subject[] }>('/api/academics');
      const liveCourses = Array.isArray(res.courses) ? res.courses.filter((c) => c.is_active !== false) : [];
      const liveSubjects = Array.isArray(res.subjects) ? res.subjects.filter((s) => s.is_active !== false) : [];
      setCourses(liveCourses);
      setSubjects(liveSubjects);
    } catch (err) {
      setAcademicsError(err instanceof Error ? err.message : 'Unable to load subjects from the database.');
    } finally {
      setLoadingAcademics(false);
    }
  }, []);

  useEffect(() => {
    loadAcademics();
  }, [loadAcademics]);

  // Step 1: Exam Details
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [examCategory, setExamCategory] = useState('MHT-CET');
  const [courseId, setCourseId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [standard, setStandard] = useState('12');
  const [mode, setMode] = useState<'assessment' | 'practice'>('assessment');
  const [isTimed, setIsTimed] = useState(true);
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [marksPerCorrect, setMarksPerCorrect] = useState(1);
  const [negativeMarking, setNegativeMarking] = useState(false);
  const [negativeMarks, setNegativeMarks] = useState(0.25);

  // Step 2: Question Selection from Central Question Bank
  const [selectionMode, setSelectionMode] = useState<'manual' | 'auto'>('manual');
  const [bankSearch, setBankSearch] = useState('');
  const [bankItems, setBankItems] = useState<CentralBankQuestion[]>([]);
  const [loadingBank, setLoadingBank] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedQuestionMeta, setSelectedQuestionMeta] = useState<Record<string, { subject_id?: string | null; subject_name?: string | null }>>({});
  const [verifiedOnly, setVerifiedOnly] = useState(true);
  const [autoDifficulty, setAutoDifficulty] = useState<'all' | 'easy' | 'medium' | 'hard'>('all');
  const [autoCount, setAutoCount] = useState(20);

  // Step 3: Schedule, Assign & Publish
  const [publishStatus, setPublishStatus] = useState<'draft' | 'scheduled' | 'published'>('published');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [resultsReleaseMode, setResultsReleaseMode] = useState<'immediately' | 'after_end_time' | 'manual'>('after_end_time');
  const [maxAttempts, setMaxAttempts] = useState(1);
  const [randomizeQ, setRandomizeQ] = useState(false);
  const [randomizeOpt, setRandomizeOpt] = useState(false);
  const [selectedInstIds, setSelectedInstIds] = useState<string[]>(institutes[0] ? [institutes[0].id] : []);
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [security, setSecurity] = useState<ExamSecuritySettings>(DEFAULT_STRICT_EXAM_SECURITY);
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const courseNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of courses) map.set(c.id, c.code || c.name);
    return map;
  }, [courses]);

  const filteredSubjects = useMemo(() => {
    if (!courseId) return subjects;
    return subjects.filter((s) => s.course_id === courseId);
  }, [subjects, courseId]);

  const selectedSubject = useMemo(
    () => subjects.find((s) => s.id === subjectId) || null,
    [subjects, subjectId]
  );

  // Clear subjectId if course filter changes and current subject no longer belongs to it
  useEffect(() => {
    if (courseId && subjectId && !filteredSubjects.some((s) => s.id === subjectId)) {
      setSubjectId('');
    }
  }, [courseId, subjectId, filteredSubjects]);

  // Clear subjectId if live subjects list refreshed and removed it
  useEffect(() => {
    if (!loadingAcademics && subjectId && !subjects.some((s) => s.id === subjectId)) {
      setSubjectId('');
    }
  }, [loadingAcademics, subjects, subjectId]);

  const duplicateNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of filteredSubjects) {
      const k = s.name.trim().toLowerCase();
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return counts;
  }, [filteredSubjects]);

  useEffect(() => {
    if (step !== 2 || selectionMode !== 'manual') return;
    let active = true;
    setLoadingBank(true);
    const qs = new URLSearchParams({ limit: '80' });
    if (bankSearch.trim()) qs.set('search', bankSearch.trim());
    if (selectedSubject) {
      qs.set('subjectId', selectedSubject.id);
      qs.set('subjectName', selectedSubject.name);
    }
    if (verifiedOnly) qs.set('status', 'verified');
    apiRequest<{ items: CentralBankQuestion[] }>(`/api/question-bank/v2/questions?${qs.toString()}`)
      .then((res) => {
        if (!active) return;
        setBankItems(res.items);
        setSelectedQuestionMeta((prev) => {
          const next = { ...prev };
          for (const item of res.items) {
            next[item.id] = { subject_id: item.subject_id, subject_name: item.subject_name };
          }
          return next;
        });
      })
      .catch((err) => {
        if (!active) return;
        setBankItems([]);
        setError(err instanceof Error ? err.message : 'Unable to load questions from the Central Question Bank.');
      })
      .finally(() => {
        if (active) setLoadingBank(false);
      });
    return () => {
      active = false;
    };
  }, [step, selectionMode, bankSearch, selectedSubject, verifiedOnly]);

  const mismatchedSelectedCount = useMemo(() => {
    if (!selectedSubject || selectionMode !== 'manual' || selectedIds.length === 0) return 0;
    const subjLower = selectedSubject.name.trim().toLowerCase();
    return selectedIds.filter((id) => {
      const meta = selectedQuestionMeta[id];
      if (!meta) return false;
      if (meta.subject_id && meta.subject_id === selectedSubject.id) return false;
      if (meta.subject_name && meta.subject_name.trim().toLowerCase() === subjLower) return false;
      return Boolean(meta.subject_id || meta.subject_name);
    }).length;
  }, [selectedIds, selectedQuestionMeta, selectedSubject, selectionMode]);

  const toggleId = (q: CentralBankQuestion) => {
    setSelectedQuestionMeta((prev) => ({
      ...prev,
      [q.id]: { subject_id: q.subject_id, subject_name: q.subject_name },
    }));
    setSelectedIds((prev) => (prev.includes(q.id) ? prev.filter((x) => x !== q.id) : [...prev, q.id]));
  };

  const validateSubjectSelected = (): boolean => {
    if (!subjectId || !UUID_REGEX.test(subjectId) || !selectedSubject) {
      setError(SUBJECT_REQUIRED_MSG);
      return false;
    }
    return true;
  };

  const goToStep = (target: 1 | 2 | 3) => {
    setError(null);
    if (target > 1 && !validateSubjectSelected()) {
      setStep(1);
      return;
    }
    setStep(target);
  };

  const handleSubmit = async () => {
    if (submitLockRef.current || submitting) return;
    setError(null);
    if (title.trim().length < 2) {
      setError('Enter an exam title in Step 1.');
      setStep(1);
      return;
    }
    if (!validateSubjectSelected() || !selectedSubject) {
      setStep(1);
      return;
    }
    if (selectionMode === 'manual' && selectedIds.length === 0) {
      setError('Select at least one question from the Central Question Bank.');
      setStep(2);
      return;
    }
    if (startsAt && endsAt && new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      setError('Exam end time must be after the start time.');
      setStep(3);
      return;
    }
    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const res = await apiRequest<{ id: string; question_count: number; warning?: string | null }>('/api/exams', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          exam_category: examCategory,
          course_id: courseId || selectedSubject.course_id || null,
          subject_id: selectedSubject.id,
          subject_name: selectedSubject.name,
          standard,
          mode,
          is_timed: isTimed,
          duration_minutes: Number(durationMinutes),
          marks_per_correct: Number(marksPerCorrect),
          negative_marking: negativeMarking,
          negative_marks_per_wrong: negativeMarking ? Number(negativeMarks) : 0,
          max_attempts: Number(maxAttempts),
          randomize_questions: randomizeQ,
          randomize_options: randomizeOpt,
          results_release_mode: resultsReleaseMode,
          starts_at: startsAt ? new Date(startsAt).toISOString() : null,
          ends_at: endsAt ? new Date(endsAt).toISOString() : null,
          status: publishStatus,
          question_ids: selectionMode === 'manual' ? selectedIds : [],
          auto_select:
            selectionMode === 'auto'
              ? {
                  exam_name: examCategory,
                  subject_id: selectedSubject.id,
                  subject_name: selectedSubject.name,
                  chapter_names: [],
                  difficulty: autoDifficulty,
                  count: Number(autoCount),
                }
              : undefined,
          institute_ids: selectedInstIds,
          batch_ids: selectedBatchIds,
          security,
        }),
      });
      onNotify(
        res.warning
          ? `${res.warning}`
          : `Exam created with ${res.question_count} linked Question Bank reference(s).`
      );
      onCreated(res.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create exam.');
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 sm:p-6 space-y-6">
      {/* Stepper */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 dark:border-slate-800 pb-4">
        {[
          { num: 1 as const, label: '1. Exam Info' },
          { num: 2 as const, label: '2. Select Questions from Bank' },
          { num: 3 as const, label: '3. Schedule & Assign' },
        ].map((s) => (
          <button
            key={s.num}
            type="button"
            onClick={() => goToStep(s.num)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              step === s.num
                ? 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white'
                : step > s.num
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            {s.label}
          </button>
        ))}
        <span className="ml-auto text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
          Questions link by ID — never duplicated
        </span>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/30 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {step === 1 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="sm:col-span-2">
            <label className="block font-semibold mb-1">Exam Title <span className="text-rose-500">*</span></label>
            <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. MHT-CET Physics Mock Test 01" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2.5 text-sm" />
          </div>
          <div>
            <label className="block font-semibold mb-1">Exam Category</label>
            <select value={examCategory} onChange={(e) => setExamCategory(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
              {['MHT-CET', 'JEE Main', 'JEE Advanced', 'NEET UG', 'Maharashtra HSC Board', 'General Practice'].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1">Course Filter (optional)</label>
            <select
              value={courseId}
              onChange={(e) => setCourseId(e.target.value)}
              disabled={loadingAcademics}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 disabled:opacity-60"
            >
              <option value="">All Courses</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block font-semibold mb-1">
              Subject <span className="text-rose-500">*</span>
            </label>
            {loadingAcademics ? (
              <div className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading subjects from database...
              </div>
            ) : academicsError ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-rose-700 dark:text-rose-300">
                <span>{academicsError}</span>
                <button
                  type="button"
                  onClick={loadAcademics}
                  className="inline-flex items-center gap-1 rounded border border-rose-300 bg-white dark:bg-transparent px-2 py-1 font-semibold hover:bg-rose-100"
                >
                  <RefreshCw className="h-3 w-3" /> Retry
                </button>
              </div>
            ) : filteredSubjects.length === 0 ? (
              <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2.5 text-amber-800 dark:text-amber-200">
                {courseId
                  ? 'No active subjects are configured for this course yet. Choose "All Courses" or add a subject under Academics / Courses.'
                  : 'No active subjects found in the database. Add subjects under Academics / Courses before creating an examination.'}
              </div>
            ) : (
              <select
                required
                value={subjectId}
                onChange={(e) => {
                  setSubjectId(e.target.value);
                  if (error === SUBJECT_REQUIRED_MSG) setError(null);
                }}
                className={`w-full rounded-lg border bg-white dark:bg-[#0E1733] px-3 py-2 ${
                  error === SUBJECT_REQUIRED_MSG && !subjectId
                    ? 'border-rose-400'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                <option value="">-- Select a Subject --</option>
                {filteredSubjects.map((s) => {
                  const needsCourseLabel = !courseId && (duplicateNameCounts.get(s.name.trim().toLowerCase()) || 0) > 1;
                  const courseLabel = needsCourseLabel ? courseNameById.get(s.course_id) : null;
                  return (
                    <option key={s.id} value={s.id}>
                      {courseLabel ? `${s.name} (${courseLabel})` : s.name}
                    </option>
                  );
                })}
              </select>
            )}
          </div>
          <div>
            <label className="block font-semibold mb-1">Standard / Class</label>
            <input value={standard} onChange={(e) => setStandard(e.target.value)} placeholder="12" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
          </div>
          <div>
            <label className="block font-semibold mb-1">Mode</label>
            <select value={mode} onChange={(e) => setMode(e.target.value as 'assessment' | 'practice')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
              <option value="assessment">Official Assessment</option>
              <option value="practice">Practice Test</option>
            </select>
          </div>
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-2 font-semibold">
              <input type="checkbox" checked={isTimed} onChange={(e) => setIsTimed(e.target.checked)} />
              Timed Exam
            </label>
            {isTimed && (
              <input type="number" min={1} max={360} value={durationMinutes} onChange={(e) => setDurationMinutes(Number(e.target.value))} className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2.5 py-1.5" />
            )}
            {isTimed && <span className="text-slate-500">minutes</span>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="font-semibold">Marks/Q:</label>
            <input type="number" step="0.25" min="0.25" value={marksPerCorrect} onChange={(e) => setMarksPerCorrect(Number(e.target.value))} className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5" />
            <label className="inline-flex items-center gap-1.5 font-semibold">
              <input type="checkbox" checked={negativeMarking} onChange={(e) => setNegativeMarking(e.target.checked)} />
              Negative
            </label>
            {negativeMarking && (
              <input type="number" step="0.25" min="0" value={negativeMarks} onChange={(e) => setNegativeMarks(Number(e.target.value))} className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5" />
            )}
          </div>
          <div className="sm:col-span-2">
            <label className="block font-semibold mb-1">Instructions (optional)</label>
            <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Rules or syllabus covered..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          {mismatchedSelectedCount > 0 && selectedSubject && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                {mismatchedSelectedCount} selected question(s) belong to a different subject than <strong>{selectedSubject.name}</strong>. Review your selection if you intend a single-subject exam.
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs">
              <button type="button" onClick={() => setSelectionMode('manual')} className={`rounded-md px-3 py-1.5 font-semibold ${selectionMode === 'manual' ? 'bg-white dark:bg-[#0E1733] shadow-xs' : ''}`}>
                Manual Pick ({selectedIds.length})
              </button>
              <button type="button" onClick={() => setSelectionMode('auto')} className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 font-semibold ${selectionMode === 'auto' ? 'bg-white dark:bg-[#0E1733] shadow-xs' : ''}`}>
                <Sparkles className="h-3.5 w-3.5" /> Auto-Select Verified
              </button>
            </div>
            {selectedSubject && (
              <span className="text-[11px] font-semibold text-[#7C3AED]">
                Filtered by subject: {selectedSubject.name}
              </span>
            )}
          </div>

          {selectionMode === 'manual' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input value={bankSearch} onChange={(e) => setBankSearch(e.target.value)} placeholder="Search Central Question Bank..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent pl-9 pr-3 py-2 text-xs" />
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs font-medium">
                  <input type="checkbox" checked={verifiedOnly} onChange={(e) => setVerifiedOnly(e.target.checked)} />
                  Verified only
                </label>
                <button
                  type="button"
                  onClick={() => setSelectedIds(bankItems.map((b) => b.id))}
                  className="text-xs font-semibold text-[#2563EB] hover:underline"
                >
                  Select all shown
                </button>
              </div>

              {loadingBank ? (
                <div className="flex items-center gap-2 p-8 justify-center text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading Central Question Bank...
                </div>
              ) : bankItems.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500">
                  No matching {selectedSubject?.name || ''} questions found in the Central Question Bank. Uncheck &ldquo;Verified only&rdquo; or add/import questions in the Question Bank tab first.
                </div>
              ) : (
                <div className="max-h-[420px] overflow-y-auto space-y-2.5 pr-1">
                  {bankItems.map((q) => {
                    const checked = selectedIds.includes(q.id);
                    return (
                      <label
                        key={q.id}
                        className={`block cursor-pointer rounded-xl border p-3.5 text-xs transition ${
                          checked ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/30' : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <input type="checkbox" checked={checked} onChange={() => toggleId(q)} className="mt-0.5" />
                          <div className="flex-1 min-w-0 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                              <span className="font-mono font-bold text-[#2563EB]">{q.question_code || 'QB'}</span>
                              <span>{q.chapter_name || q.subject_name}</span>
                              <span className="capitalize">{q.difficulty}</span>
                              {q.has_diagram && (
                                <span className="inline-flex items-center gap-1 text-purple-600 font-semibold">
                                  <ImageIcon className="h-3 w-3" /> Diagram
                                </span>
                              )}
                            </div>
                            <p className="font-medium text-[#101B3D] dark:text-white line-clamp-3">{q.stem}</p>
                            {q.assets?.[0] && (
                              <SecureAssetImage url={q.assets[0].url} alt="Question diagram" thumbClassName="max-h-24 w-auto object-contain rounded border bg-white" />
                            )}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl border border-slate-200 dark:border-slate-800 p-4 text-xs">
              <div>
                <label className="block font-semibold mb-1">Number of Verified Questions</label>
                <input type="number" min={1} max={200} value={autoCount} onChange={(e) => setAutoCount(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Difficulty</label>
                <select value={autoDifficulty} onChange={(e) => setAutoDifficulty(e.target.value as 'all' | 'easy' | 'medium' | 'hard')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
                  <option value="all">Mixed / All</option>
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </div>
              <p className="sm:col-span-2 text-slate-500">
                Auto-select picks ONLY verified/approved questions from the Central Question Bank matching <strong>{examCategory}</strong> / <strong>{selectedSubject?.name || 'selected subject'}</strong> and links their IDs via <code>exam_questions</code> without duplicating master records.
              </p>
            </div>
          )}
        </div>
      )}

      {step === 3 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          {mismatchedSelectedCount > 0 && selectedSubject && (
            <div className="sm:col-span-2 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                {mismatchedSelectedCount} selected question(s) have a different subject than <strong>{selectedSubject.name}</strong>.
              </span>
            </div>
          )}
          <div>
            <label className="block font-semibold mb-1">Initial Status</label>
            <select value={publishStatus} onChange={(e) => setPublishStatus(e.target.value as 'draft' | 'scheduled' | 'published')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
              <option value="published">Publish Now (Students can attempt)</option>
              <option value="scheduled">Schedule for Later</option>
              <option value="draft">Save as Draft</option>
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1">Result & Answer Key Release</label>
            <select value={resultsReleaseMode} onChange={(e) => setResultsReleaseMode(e.target.value as 'immediately' | 'after_end_time' | 'manual')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
              <option value="after_end_time">After Exam Window Closes</option>
              <option value="immediately">Immediately After Submit</option>
              <option value="manual">Manual Release</option>
            </select>
          </div>
          <div>
            <label className="block font-semibold mb-1">Start Window (optional)</label>
            <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
          </div>
          <div>
            <label className="block font-semibold mb-1">End Window (optional)</label>
            <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
          </div>
          <div>
            <label className="block font-semibold mb-1">Max Attempts per Student</label>
            <input type="number" min={1} max={20} value={maxAttempts} onChange={(e) => setMaxAttempts(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
          </div>
          <div className="flex flex-wrap items-center gap-4 pt-5">
            <label className="inline-flex items-center gap-1.5 font-medium"><input type="checkbox" checked={randomizeQ} onChange={(e) => setRandomizeQ(e.target.checked)} /> Randomize Questions</label>
            <label className="inline-flex items-center gap-1.5 font-medium"><input type="checkbox" checked={randomizeOpt} onChange={(e) => setRandomizeOpt(e.target.checked)} /> Randomize Options</label>
          </div>
          <div className="sm:col-span-2 space-y-2 border-t border-slate-100 dark:border-slate-800 pt-3">
            <div className="font-semibold">Assign to Institutes (separate from Question Bank)</div>
            <div className="flex flex-wrap gap-2">
              {institutes.map((inst) => {
                const active = selectedInstIds.includes(inst.id);
                return (
                  <button
                    key={inst.id}
                    type="button"
                    onClick={() => setSelectedInstIds((p) => (active ? p.filter((x) => x !== inst.id) : [...p, inst.id]))}
                    className={`rounded-lg border px-3 py-1.5 font-semibold ${active ? 'border-[#2563EB] bg-blue-50 text-[#2563EB] dark:bg-blue-950/30' : 'border-slate-200 dark:border-slate-700'}`}
                  >
                    {inst.name}
                  </button>
                );
              })}
            </div>
            {batches.length > 0 && (
              <>
                <div className="font-semibold pt-2">Assign to Specific Batches (optional — leave empty for whole institute)</div>
                <div className="flex flex-wrap gap-2">
                  {batches.map((b) => {
                    const active = selectedBatchIds.includes(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setSelectedBatchIds((p) => (active ? p.filter((x) => x !== b.id) : [...p, b.id]))}
                        className={`rounded-lg border px-3 py-1.5 font-medium ${active ? 'border-[#7C3AED] bg-purple-50 text-[#7C3AED] dark:bg-purple-950/30' : 'border-slate-200 dark:border-slate-700'}`}
                      >
                        {b.name}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
          <div className="sm:col-span-2 pt-2">
            <ExamSecuritySettingsSection
              value={security}
              onChange={setSecurity}
              resultsReleaseMode={resultsReleaseMode}
              onResultsReleaseChange={setResultsReleaseMode}
              defaultOpen
            />
          </div>
        </div>
      )}

      {/* Navigation Footer */}
      <div className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 pt-4">
        <button
          type="button"
          disabled={step === 1}
          onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold disabled:opacity-40"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back
        </button>
        {step < 3 ? (
          <button
            type="button"
            onClick={() => goToStep(step === 1 ? 2 : 3)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
          >
            Next Step <ArrowRight className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button
            type="button"
            disabled={submitting || !selectedSubject}
            onClick={handleSubmit}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-60"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Create Exam
          </button>
        )}
      </div>
    </div>
  );
}
