import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { Chapter, Course, DifficultyLevel, Institute, QuestionType, Subject } from '../../types/erp';
import { apiRequest } from '../../services/api';
import {
  COUNT_PRESETS,
  EXAM_CATEGORIES,
  QUESTION_TYPE_LABELS,
  QUIZ_LANGUAGES,
  type ExamCategory,
  type ExtractedDocumentMeta,
  type QuizGenerationJob,
  type QuizLanguage,
} from './types';

interface CreateQuizWizardProps {
  institutes: Institute[];
  courses: Course[];
  subjects: Subject[];
  chapters: Chapter[];
  onJobCreated: (job: QuizGenerationJob) => void;
  onQuizExtracted: (quizId: string, count: number) => void;
  onNotify: (msg: string) => void;
}

export function CreateQuizWizard({
  institutes,
  courses,
  subjects,
  chapters,
  onJobCreated,
  onQuizExtracted,
  onNotify,
}: CreateQuizWizardProps) {
  const [sourceMethod, setSourceMethod] = useState<'pdf' | 'text' | 'topic'>('pdf');
  const [extractMode, setExtractMode] = useState<'direct' | 'generate'>('direct');
  const [rawUploadFile, setRawUploadFile] = useState<File | null>(null);
  const [examCategory, setExamCategory] = useState<ExamCategory>('MHT-CET');
  const [title, setTitle] = useState('');
  const [instituteId, setInstituteId] = useState('');
  const [courseId, setCourseId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [chapterId, setChapterId] = useState('');
  const [topic, setTopic] = useState('');
  const [subtopic, setSubtopic] = useState('');
  const [targetClass, setTargetClass] = useState('12th Science');
  const [language, setLanguage] = useState<QuizLanguage>('English');
  const [difficulty, setDifficulty] = useState<DifficultyLevel>('mixed');
  const [questionType, setQuestionType] = useState<QuestionType>('single_mcq');
  const [count, setCount] = useState(10);
  const [customInstructions, setCustomInstructions] = useState('');

  // Marks & timing
  const [marksPerCorrect, setMarksPerCorrect] = useState(1);
  const [negativeMarking, setNegativeMarking] = useState(false);
  const [negativeMarks, setNegativeMarks] = useState(0.25);
  const [unansweredMarks, setUnansweredMarks] = useState(0);
  const [isTimed, setIsTimed] = useState(true);
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [availableFrom, setAvailableFrom] = useState('');
  const [availableUntil, setAvailableUntil] = useState('');

  // Source content
  const [sourceText, setSourceText] = useState('');
  const [pdfDocId, setPdfDocId] = useState<string | null>(null);
  const [pdfFilename, setPdfFilename] = useState('');
  const [pdfPages, setPdfPages] = useState<Array<{ page: number; text: string }>>([]);
  const [selectedPageNums, setSelectedPageNums] = useState<number[]>([]);
  const [pdfInfo, setPdfInfo] = useState<{ isScanned: boolean; ocrUsed: boolean; reused: boolean; storageUploaded: boolean } | null>(null);
  const [savedDocs, setSavedDocs] = useState<ExtractedDocumentMeta[]>([]);
  const [uploadingPdf, setUploadingPdf] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!courseId && courses[0]) setCourseId(courses[0].id);
    if (!instituteId && institutes[0]) setInstituteId(institutes[0].id);
  }, [courses, courseId, institutes, instituteId]);

  useEffect(() => {
    if (sourceMethod === 'pdf') {
      apiRequest<{ items: ExtractedDocumentMeta[] }>('/api/quiz-generator/documents')
        .then((r) => setSavedDocs(r.items))
        .catch(() => {});
    }
  }, [sourceMethod]);

  const filteredSubjects = useMemo(() => {
    if (!courseId) return subjects;
    const match = subjects.filter((s) => s.course_id === courseId || !s.course_id);
    return match.length > 0 ? match : subjects;
  }, [courseId, subjects]);

  const filteredChapters = useMemo(() => {
    if (!subjectId) return [];
    return chapters.filter((ch) => ch.subject_id === subjectId);
  }, [subjectId, chapters]);

  const maxMarks = useMemo(
    () => Math.round(Math.max(1, Number(count) || 0) * Math.max(0.25, Number(marksPerCorrect) || 0) * 100) / 100,
    [count, marksPerCorrect]
  );

  const batchCount = useMemo(() => {
    const n = Math.max(1, Math.min(100, Number(count) || 10));
    return n <= 10 ? 1 : Math.ceil(n / 10);
  }, [count]);

  const applyPdfResponse = (res: {
    document_id: string;
    filename: string;
    pages: Array<{ page: number; text: string }>;
    is_scanned: boolean;
    ocr_used: boolean;
    reused_cache: boolean;
    storage_uploaded: boolean;
  }) => {
    setPdfDocId(res.document_id);
    setPdfFilename(res.filename);
    setPdfPages(res.pages);
    const nums = res.pages.map((p) => p.page);
    setSelectedPageNums(nums);
    setPdfInfo({
      isScanned: res.is_scanned,
      ocrUsed: res.ocr_used,
      reused: res.reused_cache,
      storageUploaded: res.storage_uploaded,
    });
    setSourceText(res.pages.map((p) => `[Page ${p.page}]\n${p.text}`).join('\n\n'));
    if (!title.trim()) {
      setTitle(`${res.filename.replace(/\.pdf$/i, '').slice(0, 60)} Quiz`);
    }
  };

  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    if (file.size > 15 * 1024 * 1024) {
      setError('File must be under 15 MB.');
      return;
    }
    setRawUploadFile(file);
    setPdfFilename(file.name);
    if (!title.trim()) {
      setTitle(`${file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 60)} Quiz`);
    }

    // In direct mode, skip slow separate OCR step — extract questions directly in ONE fast step on submit!
    if (extractMode === 'direct') {
      setPdfPages([]);
      setSelectedPageNums([]);
      setPdfDocId(null);
      setPdfInfo(null);
      setSourceText('');
      onNotify(`Ready to extract quiz questions directly from ${file.name}.`);
      return;
    }

    setUploadingPdf(true);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await apiRequest<{
        document_id: string;
        filename: string;
        total_pages: number;
        pages: Array<{ page: number; text: string }>;
        is_scanned: boolean;
        ocr_used: boolean;
        reused_cache: boolean;
        storage_uploaded: boolean;
      }>('/api/quiz-generator/extract-pdf', { method: 'POST', body: fd });
      applyPdfResponse(res);
      onNotify(
        res.reused_cache
          ? `Reused cached extraction for ${res.filename} (${res.pages.length} pages).`
          : `Extracted ${res.pages.length} page(s) from ${res.filename}${res.ocr_used ? ' using OCR' : ''}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File extraction failed.');
    } finally {
      setUploadingPdf(false);
    }
  };

  const reuseSavedDoc = async (docId: string) => {
    setError(null);
    setUploadingPdf(true);
    try {
      const res = await apiRequest<{
        document_id: string;
        filename: string;
        pages: Array<{ page: number; text: string }>;
        is_scanned: boolean;
        ocr_used: boolean;
        reused_cache: boolean;
        storage_uploaded: boolean;
      }>(`/api/quiz-generator/documents/${docId}`);
      applyPdfResponse(res);
      onNotify(`Loaded cached PDF: ${res.filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load cached document.');
    } finally {
      setUploadingPdf(false);
    }
  };

  const togglePageSelection = (pageNum: number) => {
    const next = selectedPageNums.includes(pageNum)
      ? selectedPageNums.filter((n) => n !== pageNum)
      : [...selectedPageNums, pageNum].sort((a, b) => a - b);
    setSelectedPageNums(next);
    setSourceText(
      pdfPages
        .filter((p) => next.includes(p.page))
        .map((p) => `[Page ${p.page}]\n${p.text}`)
        .join('\n\n')
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const finalTitle =
      title.trim() ||
      (topic.trim() ? `${examCategory} — ${topic.trim()}` : `${examCategory} Practice Quiz`);

    // FAST DIRECT EXTRACTION: one request sends PDF/image/text → extracts real MCQs directly!
    if ((sourceMethod === 'pdf' || sourceMethod === 'text') && extractMode === 'direct') {
      if (sourceMethod === 'pdf' && !rawUploadFile && sourceText.trim().length < 20) {
        setError('Please select a PDF or image quiz file (or choose a cached document).');
        return;
      }
      if (sourceMethod === 'text' && sourceText.trim().length < 20) {
        setError('Paste your quiz questions or text (at least 20 characters).');
        return;
      }
      setSubmitting(true);
      try {
        const fd = new FormData();
        if (sourceMethod === 'pdf' && rawUploadFile) {
          fd.append('file', rawUploadFile);
        } else {
          fd.append('sourceText', sourceText.trim());
        }
        fd.append('title', finalTitle);
        fd.append('examCategory', examCategory);
        fd.append('language', language);
        if (instituteId) fd.append('instituteId', instituteId);
        if (courseId) fd.append('courseId', courseId);
        if (subjectId) fd.append('subjectId', subjectId);
        if (chapterId) fd.append('chapterId', chapterId);
        if (topic.trim()) fd.append('topic', topic.trim());
        if (targetClass.trim()) fd.append('targetClass', targetClass.trim());
        fd.append('marksPerCorrect', String(Number(marksPerCorrect) || 1));
        fd.append('negativeMarking', String(negativeMarking));
        fd.append('negativeMarks', String(negativeMarking ? Number(negativeMarks) || 0 : 0));
        fd.append('unansweredMarks', String(Number(unansweredMarks) || 0));
        fd.append('isTimed', String(isTimed));
        fd.append('durationMinutes', String(Math.max(1, Number(durationMinutes) || 30)));

        const res = await apiRequest<{ quiz_id: string; extracted_count: number }>(
          '/api/quiz-generator/extract-questions',
          { method: 'POST', body: fd }
        );
        onQuizExtracted(res.quiz_id, res.extracted_count);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to extract quiz questions.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (sourceMethod === 'topic' && !topic.trim() && !subjectId && !chapterId) {
      setError('Enter a topic or select a subject/chapter to generate questions.');
      return;
    }
    if (sourceMethod === 'text' && sourceText.trim().length < 30) {
      setError('Paste at least 30 characters of study material.');
      return;
    }
    if (sourceMethod === 'pdf' && sourceText.trim().length < 30) {
      setError('Upload a readable PDF/image and select at least one page with text.');
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const res = await apiRequest<{ accepted: boolean; job: QuizGenerationJob }>('/api/quiz-generator/jobs', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey,
          sourceMethod,
          examCategory,
          title: finalTitle,
          instituteId: instituteId || undefined,
          courseId: courseId || undefined,
          subjectId: subjectId || undefined,
          chapterId: chapterId || undefined,
          topic: topic.trim(),
          subtopic: subtopic.trim(),
          targetClass: targetClass.trim(),
          language,
          difficulty,
          questionType,
          count: Math.min(100, Math.max(1, Number(count) || 10)),
          marksPerCorrect: Number(marksPerCorrect) || 1,
          negativeMarking,
          negativeMarks: negativeMarking ? Number(negativeMarks) || 0 : 0,
          unansweredMarks: Number(unansweredMarks) || 0,
          isTimed,
          durationMinutes: Math.max(1, Number(durationMinutes) || 30),
          availableFrom: availableFrom || null,
          availableUntil: availableUntil || null,
          customInstructions: customInstructions.trim(),
          sourceDocumentId: sourceMethod === 'pdf' ? pdfDocId : null,
          selectedPages: sourceMethod === 'pdf' && selectedPageNums.length > 0 ? selectedPageNums.join(',') : null,
          sourceText: sourceMethod === 'topic' ? '' : sourceText,
        }),
      });
      onNotify(`Generation queued (${res.job.total_batches} batch${res.job.total_batches === 1 ? '' : 'es'}) — starting in parallel.`);
      onJobCreated(res.job);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start generation job.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Main Form */}
      <div className="lg:col-span-2 space-y-5">
        {/* Step 1: Content Input Method */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold text-[#101B3D] dark:text-white flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#2563EB]/10 text-[#2563EB] text-xs font-bold">1</span>
              Content Source
            </h2>
            <span className="text-[11px] text-slate-500">Choose how questions are grounded</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {([
              ['pdf', 'Upload PDF / Image', 'Extract quiz directly (fastest)', Upload],
              ['text', 'Paste Quiz / Notes', 'Questions or textbook text', FileText],
              ['topic', 'Topic-Based AI', 'Generate from syllabus topic', BookOpen],
            ] as const).map(([key, label, desc, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSourceMethod(key)}
                className={`rounded-xl border p-3 text-left transition ${
                  sourceMethod === key
                    ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-500/10 ring-1 ring-[#2563EB]/30'
                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center gap-2">
                  <Icon className={`h-4 w-4 ${sourceMethod === key ? 'text-[#2563EB]' : 'text-slate-500'}`} />
                  <span className="text-xs font-bold text-[#101B3D] dark:text-white">{label}</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">{desc}</p>
              </button>
            ))}
          </div>

          {(sourceMethod === 'pdf' || sourceMethod === 'text') && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg bg-[#F5F7FC] dark:bg-[#0B1228] p-1.5 border border-slate-200/70 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setExtractMode('direct')}
                className={`rounded-md px-3 py-2 text-xs font-semibold transition ${
                  extractMode === 'direct'
                    ? 'bg-white dark:bg-[#101B3D] text-[#2563EB] shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Extract Questions Directly (Fastest)
              </button>
              <button
                type="button"
                onClick={() => {
                  setExtractMode('generate');
                  if (sourceMethod === 'pdf' && rawUploadFile && !sourceText && !uploadingPdf) {
                    setUploadingPdf(true);
                    const fd = new FormData();
                    fd.append('file', rawUploadFile);
                    apiRequest<{
                      document_id: string;
                      filename: string;
                      total_pages: number;
                      pages: Array<{ page: number; text: string }>;
                      is_scanned: boolean;
                      ocr_used: boolean;
                      reused_cache: boolean;
                      storage_uploaded: boolean;
                    }>('/api/quiz-generator/extract-pdf', { method: 'POST', body: fd })
                      .then((res) => {
                        applyPdfResponse(res);
                        onNotify(`Extracted ${res.pages.length} page(s) from ${res.filename}.`);
                      })
                      .catch((err) => setError(err instanceof Error ? err.message : 'File extraction failed.'))
                      .finally(() => setUploadingPdf(false));
                  }
                }}
                className={`rounded-md px-3 py-2 text-xs font-semibold transition ${
                  extractMode === 'generate'
                    ? 'bg-white dark:bg-[#101B3D] text-[#7C3AED] shadow-xs'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                Generate New Questions From Material
              </button>
            </div>
          )}

          {sourceMethod === 'pdf' && (
            <div className="space-y-3">
              <label className="flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-[#F5F7FC] dark:bg-[#0B1228] p-6 text-center cursor-pointer hover:border-[#2563EB] transition">
                {uploadingPdf ? (
                  <Loader2 className="h-6 w-6 animate-spin text-[#2563EB]" />
                ) : (
                  <Upload className="h-6 w-6 text-[#2563EB]" />
                )}
                <div className="text-xs font-semibold text-[#101B3D] dark:text-white">
                  {uploadingPdf
                    ? 'Reading file & checking cache...'
                    : pdfFilename
                    ? `${pdfFilename}${pdfPages.length > 0 ? ` (${pdfPages.length} pages loaded)` : ' (ready to extract)'}`
                    : 'Click to upload Quiz PDF or Question Image (PNG, JPG, WEBP · max 15 MB)'}
                </div>
                <div className="text-[11px] text-slate-500">
                  {extractMode === 'direct'
                    ? 'Extracts exact questions, MCQ options, formulas & answer keys in one fast step.'
                    : 'Extracts text once, caches duplicates, and triggers OCR automatically for scans.'}
                </div>
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                  onChange={handlePdfUpload}
                  disabled={uploadingPdf}
                  className="hidden"
                />
              </label>

              {savedDocs.length > 0 && !pdfDocId && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-500">Or reuse a previously extracted PDF:</div>
                  <div className="flex flex-wrap gap-2">
                    {savedDocs.slice(0, 6).map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => reuseSavedDoc(d.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-[11px] font-medium hover:border-[#2563EB]"
                      >
                        <FileText className="h-3.5 w-3.5 text-[#2563EB]" />
                        <span className="max-w-[180px] truncate">{d.filename}</span>
                        <span className="text-slate-400">({d.total_pages}p)</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {pdfInfo && (
                <div className="flex flex-wrap gap-2 text-[11px]">
                  {pdfInfo.reused && (
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-600">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Cached Extraction Reused
                    </span>
                  )}
                  {pdfInfo.isScanned && (
                    <span className="inline-flex items-center gap-1 font-semibold text-amber-600">
                      <AlertCircle className="h-3.5 w-3.5" />
                      {pdfInfo.ocrUsed ? 'Scanned PDF — OCR Completed' : 'Scanned PDF — Limited text extracted'}
                    </span>
                  )}
                  {pdfInfo.storageUploaded && (
                    <span className="inline-flex items-center gap-1 font-semibold text-blue-600">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Saved in Storage
                    </span>
                  )}
                </div>
              )}

              {pdfPages.length > 1 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                    <span>Select pages to include ({selectedPageNums.length}/{pdfPages.length})</span>
                    <button
                      type="button"
                      onClick={() => {
                        const all = pdfPages.map((p) => p.page);
                        setSelectedPageNums(all);
                        setSourceText(pdfPages.map((p) => `[Page ${p.page}]\n${p.text}`).join('\n\n'));
                      }}
                      className="text-[#2563EB] hover:underline"
                    >
                      Select All
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {pdfPages.map((p) => {
                      const active = selectedPageNums.includes(p.page);
                      return (
                        <button
                          key={p.page}
                          type="button"
                          onClick={() => togglePageSelection(p.page)}
                          className={`rounded-md border px-2.5 py-1 text-[11px] font-mono ${
                            active
                              ? 'border-[#2563EB] bg-[#2563EB] text-white'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          P{p.page}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {(sourceMethod === 'text' || (sourceMethod === 'pdf' && sourceText)) && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-semibold">
                  {sourceMethod === 'pdf' ? 'Preview & edit extracted PDF text' : 'Paste study notes / textbook content'}
                </span>
                <span className="tabular-nums">{sourceText.length.toLocaleString()} / 60,000 chars</span>
              </div>
              <textarea
                rows={6}
                maxLength={60000}
                value={sourceText}
                onChange={(e) => setSourceText(e.target.value)}
                placeholder="Paste chapter notes, definitions, formulas, or study material here..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs leading-relaxed outline-none focus:border-[#2563EB]"
              />
            </div>
          )}
        </section>

        {/* Step 2: Quiz Details & Exam Pattern */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4">
          <h2 className="font-display text-sm font-bold text-[#101B3D] dark:text-white flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#7C3AED]/10 text-[#7C3AED] text-xs font-bold">2</span>
            Examination Category & Academic Details
          </h2>

          <div className="flex flex-wrap gap-1.5">
            {EXAM_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setExamCategory(cat)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                  examCategory === cat
                    ? 'border-[#7C3AED] bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Quiz Title</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. MHT-CET Rotational Dynamics Unit Test 1"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-[#2563EB]"
              />
            </div>

            {institutes.length > 0 && (
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Target Institute</label>
                <select value={instituteId} onChange={(e) => setInstituteId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                  {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Target Class</label>
              <input value={targetClass} onChange={(e) => setTargetClass(e.target.value)} placeholder="11th Science / 12th Science / Repeater" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Course</label>
              <select value={courseId} onChange={(e) => setCourseId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                <option value="">General / All Courses</option>
                {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Subject</label>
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
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Language</label>
              <select value={language} onChange={(e) => setLanguage(e.target.value as QuizLanguage)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                {QUIZ_LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Topic</label>
              <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Electrostatics, Genetics, Integration" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Subtopic (Optional)</label>
              <input value={subtopic} onChange={(e) => setSubtopic(e.target.value)} placeholder="e.g. Gauss Law & Capacitors" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Optional Instructions for AI</label>
              <input value={customInstructions} onChange={(e) => setCustomInstructions(e.target.value)} placeholder="e.g. Focus on numerical applications and avoid definition-only MCQs." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            </div>
          </div>
        </section>

        {/* Step 3: Questions, Marks & Timing */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4">
          <h2 className="font-display text-sm font-bold text-[#101B3D] dark:text-white flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-amber-500/15 text-amber-600 text-xs font-bold">3</span>
            Questions, Marking Scheme & Time
          </h2>

          <div className="space-y-2">
            <label className="block text-[11px] font-medium text-slate-500">Number of Questions (generated in fast batches of 5)</label>
            <div className="flex flex-wrap items-center gap-2">
              {COUNT_PRESETS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCount(n)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-mono font-bold transition ${
                    count === n
                      ? 'border-[#2563EB] bg-[#2563EB] text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {n}
                </button>
              ))}
              <input
                type="number"
                min={1}
                max={100}
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
                className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-1.5 text-xs font-mono font-bold"
                aria-label="Custom question count"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Question Type</label>
              <select value={questionType} onChange={(e) => setQuestionType(e.target.value as QuestionType)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                {Object.entries(QUESTION_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Difficulty</label>
              <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as DifficultyLevel)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                <option value="mixed">Mixed</option>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Marks / Correct Answer</label>
              <input type="number" step={0.25} min={0.25} max={20} value={marksPerCorrect} onChange={(e) => setMarksPerCorrect(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <label className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2.5 text-xs font-semibold cursor-pointer">
              <input type="checkbox" checked={negativeMarking} onChange={(e) => setNegativeMarking(e.target.checked)} />
              <span>Negative Marking</span>
            </label>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Negative Marks / Wrong</label>
              <input
                type="number"
                step={0.25}
                min={0}
                max={10}
                disabled={!negativeMarking}
                value={negativeMarking ? negativeMarks : 0}
                onChange={(e) => setNegativeMarks(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums disabled:opacity-40"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Marks / Unanswered</label>
              <input type="number" step={0.25} min={-5} max={5} value={unansweredMarks} onChange={(e) => setUnansweredMarks(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end pt-1">
            <label className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2.5 text-xs font-semibold cursor-pointer">
              <input type="checkbox" checked={isTimed} onChange={(e) => setIsTimed(e.target.checked)} />
              <span>Timed Quiz</span>
            </label>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Duration (minutes)</label>
              <input
                type="number"
                min={1}
                max={360}
                disabled={!isTimed}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums disabled:opacity-40"
              />
            </div>
            <div className="text-[11px] text-slate-500 flex items-center gap-1.5 pb-2">
              <Clock className="h-3.5 w-3.5 text-[#2563EB]" />
              {isTimed ? 'Server-authoritative timer' : 'Untimed practice mode'}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Available From (Optional)</label>
              <input type="datetime-local" value={availableFrom} onChange={(e) => setAvailableFrom(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Deadline (Optional)</label>
              <input type="datetime-local" value={availableUntil} onChange={(e) => setAvailableUntil(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            </div>
          </div>
        </section>
      </div>

      {/* Right Sticky Summary Card */}
      <div className="space-y-4">
        <div className="lg:sticky lg:top-20 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4 shadow-sm">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#7C3AED]">Configuration Summary</div>
            <h3 className="mt-1 font-display text-lg font-bold text-[#101B3D] dark:text-white">
              {title.trim() || (topic.trim() ? `${examCategory} — ${topic.trim()}` : `${examCategory} Quiz`)}
            </h3>
          </div>

          <dl className="space-y-2.5 text-xs border-y border-slate-100 dark:border-slate-800 py-3.5">
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Source</dt><dd className="font-semibold capitalize">{sourceMethod}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Exam Pattern</dt><dd className="font-semibold">{examCategory}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Language</dt><dd className="font-semibold">{language}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Question Type</dt><dd className="font-semibold text-right">{QUESTION_TYPE_LABELS[questionType]}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Difficulty</dt><dd className="font-semibold capitalize">{difficulty}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Questions</dt><dd className="font-mono font-bold text-[#2563EB]">{count}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Maximum Marks</dt><dd className="font-mono font-bold text-emerald-600">{maxMarks}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Scoring</dt><dd className="font-mono font-semibold">+{marksPerCorrect} / {negativeMarking ? `-${negativeMarks}` : '0'} / {unansweredMarks}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Time</dt><dd className="font-semibold">{isTimed ? `${durationMinutes} min` : 'Untimed'}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-slate-500">Mode</dt><dd className="font-semibold text-[#2563EB]">{(sourceMethod === 'pdf' || sourceMethod === 'text') && extractMode === 'direct' ? 'Direct Extract (1 Step)' : `${batchCount} × up to 10 Qs`}</dd></div>
          </dl>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            {(sourceMethod === 'pdf' || sourceMethod === 'text') && extractMode === 'direct'
              ? 'Pulls the actual quiz questions, options, formulas, and answer keys directly into Review Editor in one fast pass.'
              : 'Questions are queued durably and generated in parallel batches of 10. Refreshing the page preserves all progress.'}
          </p>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-200">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || uploadingPdf}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-5 py-3 text-sm font-bold text-white shadow-md shadow-blue-500/20 hover:opacity-95 disabled:opacity-60 transition"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {(sourceMethod === 'pdf' || sourceMethod === 'text') && extractMode === 'direct'
              ? submitting
                ? 'Extracting Quiz Questions...'
                : 'Extract Quiz Questions Now'
              : submitting
              ? 'Queuing Generation Job...'
              : `Generate ${count} Questions`}
          </button>
        </div>
      </div>
    </form>
  );
}
