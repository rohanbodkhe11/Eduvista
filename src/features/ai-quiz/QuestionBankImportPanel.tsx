import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Edit3,
  FileUp,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';

interface WorkspacePdf {
  key: string;
  filename: string;
  exam_name: string;
  subject_name: string;
  standard: string;
  description: string;
  size_bytes: number;
}

interface ImportSourceRow {
  id: string;
  filename: string;
  exam_name: string;
  subject_name: string;
  standard: string;
  status: 'queued' | 'processing' | 'partial' | 'completed' | 'failed';
  total_chapters: number;
  total_detected: number;
  total_imported: number;
  total_duplicates: number;
  total_flagged: number;
  total_batches: number;
  completed_batches: number;
  failed_batches: number;
  progress_percent: number;
  warnings_json?: string[];
  approved_count?: number;
  pending_count?: number;
  rejected_count?: number;
  current_flagged_count?: number;
  db_question_count?: number;
  created_at: string;
}

interface SummaryChapter {
  exam_name: string;
  subject_name: string;
  standard: string;
  chapter_number: number;
  chapter_name: string;
  total: number;
  approved: number;
  pending_review: number;
  rejected: number;
  flagged: number;
}

interface BankSummary {
  totals: {
    total_questions: number;
    total_chapters: number;
    approved: number;
    pending_review: number;
    rejected: number;
    flagged: number;
  };
  facets: {
    exams: string[];
    subjects: string[];
    standards: string[];
  };
  chapters: SummaryChapter[];
}

interface BankOption {
  id: string;
  label: 'A' | 'B' | 'C' | 'D';
  text: string;
  is_correct: boolean;
}

interface BankQuestion {
  id: string;
  stem: string;
  exam_name: string;
  subject_name: string;
  standard: string;
  chapter_number: number | null;
  chapter_name: string;
  topic: string | null;
  original_question_number: number | null;
  difficulty_label: 'unclassified' | 'easy' | 'medium' | 'hard';
  correct_option_label: 'A' | 'B' | 'C' | 'D' | null;
  explanation: string;
  approval_status: 'pending_review' | 'approved' | 'rejected';
  practice_published?: boolean;
  is_flagged: boolean;
  flag_reason: string | null;
  source_pdf_id: string | null;
  options: BankOption[];
}

interface QuestionBankImportPanelProps {
  onNotify: (msg: string) => void;
  onOpenChapterQuiz: () => void;
}

export function QuestionBankImportPanel({ onNotify, onOpenChapterQuiz }: QuestionBankImportPanelProps) {
  const [subView, setSubView] = useState<'import' | 'chapters' | 'questions'>('import');

  // Attached workspace PDFs & upload state
  const [workspacePdfs, setWorkspacePdfs] = useState<WorkspacePdf[]>([]);
  const [imports, setImports] = useState<ImportSourceRow[]>([]);
  const [runningImportId, setRunningImportId] = useState<string | null>(null);
  const runnerRef = useRef<string | null>(null);

  const [uploadExam, setUploadExam] = useState('MHT-CET');
  const [uploadSubject, setUploadSubject] = useState('Physics');
  const [uploadStandard, setUploadStandard] = useState('12');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Real DB summary & chapters
  const [summary, setSummary] = useState<BankSummary | null>(null);
  const [filterExam, setFilterExam] = useState('all');
  const [filterSubject, setFilterSubject] = useState('all');
  const [filterStandard, setFilterStandard] = useState('all');
  const [filterChapter, setFilterChapter] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterDifficulty, setFilterDifficulty] = useState('all');
  const [filterFlagged, setFilterFlagged] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  // Paginated questions
  const [questions, setQuestions] = useState<BankQuestion[]>([]);
  const [totalQuestions, setTotalQuestions] = useState(0);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Edit modal
  const [editingQ, setEditingQ] = useState<BankQuestion | null>(null);
  const [editSaving, setEditSaving] = useState(false);

  const loadWorkspacePdfs = useCallback(async () => {
    try {
      const r = await apiRequest<{ items: WorkspacePdf[] }>('/api/question-bank/workspace-pdfs');
      setWorkspacePdfs(r.items);
    } catch {
      // Ignore quietly
    }
  }, []);

  const loadImports = useCallback(async () => {
    try {
      const r = await apiRequest<{ items: ImportSourceRow[] }>('/api/question-bank/imports');
      setImports(r.items);
    } catch {
      // Ignore quietly
    }
  }, []);

  const loadSummary = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (filterExam !== 'all') qs.set('exam', filterExam);
      if (filterSubject !== 'all') qs.set('subject', filterSubject);
      if (filterStandard !== 'all') qs.set('standard', filterStandard);
      const r = await apiRequest<BankSummary>(`/api/question-bank/summary?${qs.toString()}`);
      setSummary(r);
    } catch {
      // Ignore quietly
    }
  }, [filterExam, filterSubject, filterStandard]);

  const loadQuestions = useCallback(async () => {
    setLoadingQuestions(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '20',
      });
      if (filterExam !== 'all') qs.set('exam', filterExam);
      if (filterSubject !== 'all') qs.set('subject', filterSubject);
      if (filterStandard !== 'all') qs.set('standard', filterStandard);
      if (filterChapter !== 'all') qs.set('chapter', filterChapter);
      if (filterStatus !== 'all') qs.set('status', filterStatus);
      if (filterDifficulty !== 'all') qs.set('difficulty', filterDifficulty);
      if (filterFlagged) qs.set('flagged', 'true');
      if (search.trim()) qs.set('search', search.trim());
      const r = await apiRequest<{ total: number; items: BankQuestion[] }>(`/api/question-bank/questions?${qs.toString()}`);
      setQuestions(r.items);
      setTotalQuestions(r.total);
      setSelectedIds(new Set());
    } finally {
      setLoadingQuestions(false);
    }
  }, [page, filterExam, filterSubject, filterStandard, filterChapter, filterStatus, filterDifficulty, filterFlagged, search]);

  useEffect(() => {
    loadWorkspacePdfs();
    loadImports();
    loadSummary();
  }, [loadWorkspacePdfs, loadImports, loadSummary]);

  useEffect(() => {
    if (subView === 'questions') {
      loadQuestions();
    }
  }, [subView, loadQuestions]);

  // Durable batch processor runner (recovers seamlessly after refresh)
  const driveImportBatches = useCallback(
    async (importId: string) => {
      if (runnerRef.current === importId) return;
      runnerRef.current = importId;
      setRunningImportId(importId);

      try {
        let safety = 0;
        while (runnerRef.current === importId && safety < 150) {
          safety++;
          const res = await apiRequest<{ processed: boolean; source: ImportSourceRow }>(
            `/api/question-bank/imports/${importId}/process-batch`,
            { method: 'POST', body: JSON.stringify({}) }
          );
          setImports((prev) => {
            const exists = prev.some((i) => i.id === importId);
            return exists ? prev.map((i) => (i.id === importId ? { ...i, ...res.source } : i)) : [res.source, ...prev];
          });
          if (!res.processed || res.source.status === 'completed' || res.source.status === 'partial' || res.source.status === 'failed') {
            if (res.source.status === 'completed') {
              onNotify(`Imported ${res.source.total_imported} questions (${res.source.total_duplicates} duplicates skipped, ${res.source.total_flagged} flagged).`);
            }
            break;
          }
        }
        await Promise.all([loadImports(), loadSummary()]);
        if (subView === 'questions') await loadQuestions();
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Batch import paused. You can resume safely.');
      } finally {
        if (runnerRef.current === importId) runnerRef.current = null;
        setRunningImportId(null);
      }
    },
    [loadImports, loadSummary, loadQuestions, onNotify, subView]
  );

  // Auto-resume queued/processing import on reload
  useEffect(() => {
    const active = imports.find((i) => i.status === 'queued' || (i.status === 'processing' && i.completed_batches + i.failed_batches < i.total_batches));
    if (active && !runnerRef.current) {
      driveImportBatches(active.id);
    }
  }, [imports, driveImportBatches]);

  const startUploadImport = async () => {
    if (!selectedFile) {
      onNotify('Choose a PDF file first.');
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', selectedFile);
      form.append('examName', uploadExam);
      form.append('subjectName', uploadSubject);
      form.append('standard', uploadStandard);
      const res = await apiRequest<{ already_imported?: boolean; retrying_failed?: boolean; source: ImportSourceRow }>('/api/question-bank/imports', {
        method: 'POST',
        body: form,
      });
      setSelectedFile(null);
      if (res.already_imported) {
        onNotify(`This exact PDF (${res.source.filename}) is already imported. Duplicate import prevented.`);
      } else if (res.retrying_failed) {
        onNotify(`Retrying import batches for ${res.source.filename}...`);
      } else {
        onNotify(`Extracted ${res.source.total_detected} MCQs across ${res.source.total_chapters} chapters. Saving to Question Bank...`);
      }
      await loadImports();
      if (res.source.status === 'queued' || res.source.status === 'processing') {
        await driveImportBatches(res.source.id);
      } else {
        await loadSummary();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to parse PDF.');
    } finally {
      setUploading(false);
    }
  };

  const startWorkspaceImport = async (pdf: WorkspacePdf) => {
    setUploading(true);
    try {
      const res = await apiRequest<{ already_imported?: boolean; retrying_failed?: boolean; source: ImportSourceRow }>('/api/question-bank/imports', {
        method: 'POST',
        body: JSON.stringify({
          workspaceFileKey: pdf.key,
          examName: pdf.exam_name,
          subjectName: pdf.subject_name,
          standard: pdf.standard,
        }),
      });
      if (res.already_imported) {
        onNotify(`${pdf.filename} is already imported in the Question Bank (duplicates prevented).`);
      } else if (res.retrying_failed) {
        onNotify(`Retrying failed batches for ${pdf.filename}...`);
      } else {
        onNotify(`Extracted ${res.source.total_detected} MCQs across ${res.source.total_chapters} chapters from ${pdf.filename}. Importing now...`);
      }
      await loadImports();
      if (res.source.status === 'queued' || res.source.status === 'processing') {
        await driveImportBatches(res.source.id);
      } else {
        await loadSummary();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to import PDF.');
    } finally {
      setUploading(false);
    }
  };

  const retryFailed = async (importId: string) => {
    try {
      await apiRequest(`/api/question-bank/imports/${importId}/retry-failed`, { method: 'POST', body: JSON.stringify({}) });
      await driveImportBatches(importId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to retry failed batches.');
    }
  };

  const handleBulkStatus = async (
    status: 'approved' | 'rejected' | 'pending_review',
    scope: { questionIds?: string[]; exam?: string; subject?: string; standard?: string; chapter?: string }
  ) => {
    setBulkBusy(true);
    try {
      const res = await apiRequest<{ updated_count: number }>('/api/question-bank/questions/bulk-status', {
        method: 'POST',
        body: JSON.stringify({ status, skipFlagged: status === 'approved', ...scope }),
      });
      onNotify(`Updated ${res.updated_count} question${res.updated_count === 1 ? '' : 's'} to ${status.replace('_', ' ')}.`);
      await loadSummary();
      if (subView === 'questions') await loadQuestions();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bulk action failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSingleStatus = async (id: string, status: 'approved' | 'rejected' | 'pending_review') => {
    try {
      await apiRequest(`/api/question-bank/questions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ approval_status: status }),
      });
      setQuestions((prev) => prev.map((q) => (q.id === id ? { ...q, approval_status: status } : q)));
      loadSummary();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update question.');
    }
  };

  const saveEdit = async () => {
    if (!editingQ) return;
    setEditSaving(true);
    try {
      await apiRequest(`/api/question-bank/questions/${editingQ.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          stem: editingQ.stem,
          exam_name: editingQ.exam_name.trim(),
          subject_name: editingQ.subject_name.trim(),
          chapter_name: editingQ.chapter_name.trim(),
          topic: editingQ.topic || null,
          explanation: editingQ.explanation,
          difficulty_label: editingQ.difficulty_label,
          correct_option_label: editingQ.correct_option_label,
          approval_status: editingQ.approval_status,
          practice_published: editingQ.approval_status === 'approved' ? Boolean(editingQ.practice_published) : false,
          is_flagged: editingQ.is_flagged,
          flag_reason: editingQ.is_flagged ? editingQ.flag_reason : null,
          options: editingQ.options.map((o) => ({ label: o.label, text: o.text })),
        }),
      });
      onNotify('Question saved and answer key updated.');
      setEditingQ(null);
      await Promise.all([loadQuestions(), loadSummary()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save question.');
    } finally {
      setEditSaving(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalQuestions / 20));
  const totals = summary?.totals;

  return (
    <div className="space-y-5">
      {/* Real DB Summary Header */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-lg font-bold text-[#101B3D] dark:text-white">
              Question Bank & PDF Importer
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              All counts reflect live PostgreSQL records. Only approved questions appear in Quiz Generator.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenChapterQuiz}
              disabled={!totals || totals.approved === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-3.5 py-2 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" /> Build Chapter Quiz
            </button>
            <button
              type="button"
              onClick={() => { loadImports(); loadSummary(); if (subView === 'questions') loadQuestions(); }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { label: 'Chapters', value: totals?.total_chapters ?? 0, tone: 'text-[#101B3D] dark:text-white' },
            { label: 'Total MCQs', value: totals?.total_questions ?? 0, tone: 'text-[#2563EB]' },
            { label: 'Approved', value: totals?.approved ?? 0, tone: 'text-emerald-600' },
            { label: 'Pending Review', value: totals?.pending_review ?? 0, tone: 'text-amber-600' },
            { label: 'Rejected', value: totals?.rejected ?? 0, tone: 'text-rose-600' },
            { label: 'Flagged', value: totals?.flagged ?? 0, tone: 'text-orange-600' },
          ].map((stat) => (
            <div key={stat.label} className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 px-3.5 py-2.5">
              <div className="text-[11px] font-medium text-slate-500">{stat.label}</div>
              <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${stat.tone}`}>{stat.value}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="inline-flex flex-wrap gap-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-1">
        {[
          { id: 'import' as const, label: 'Import Questions from PDF', icon: FileUp },
          { id: 'chapters' as const, label: 'Chapters Summary', icon: Layers },
          { id: 'questions' as const, label: 'Review & Edit MCQs', icon: Database },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubView(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                subView === t.id
                  ? 'bg-[#2563EB] text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {/* SUB-VIEW 1: PDF IMPORT */}
      {subView === 'import' && (
        <div className="space-y-5">
          {/* Master Extracted Chapterwise Dataset Banner */}
          <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-gradient-to-r from-indigo-50/70 via-blue-50/50 to-purple-50/50 dark:from-indigo-950/30 dark:via-blue-950/20 dark:to-purple-950/20 p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold px-2.5 py-0.5">
                    <CheckCircle2 className="h-3 w-3" /> 1,000 Questions Extracted
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 text-[11px] font-bold px-2.5 py-0.5">
                    61 Diagrams Embedded
                  </span>
                </div>
                <h3 className="font-display text-base font-bold text-[#101B3D] dark:text-white mt-1.5">
                  MHT-CET 2026 PCB Chapterwise Master Dataset
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                  Complete extraction of all 5 shifts (Apr 21 S1, Apr 22 S2, Apr 23 S2, Apr 24 S2, Apr 25 S2): 250 Physics, 250 Chemistry, 500 Biology MCQs classified chapterwise with question diagrams.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href="/assets/mhtcet_pcb_chapterwise_questions.json"
                  download="mhtcet_pcb_chapterwise_questions.json"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-500 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download JSON
                </a>
              </div>
            </div>
          </div>

          {/* Quick import for user's attached PDFs */}
          {workspacePdfs.length > 0 && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20 p-5 space-y-3">
              <div className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">
                Attached Ready-to-Import PDFs
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {workspacePdfs.map((pdf) => {
                  const already = imports.find((i) => i.filename === pdf.filename && i.status === 'completed');
                  return (
                    <div key={pdf.key} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-4 flex flex-col justify-between gap-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-display text-sm font-bold text-[#101B3D] dark:text-white truncate">
                            {pdf.filename}
                          </span>
                          <span className="text-[11px] font-mono text-slate-400">
                            {(pdf.size_bytes / 1024).toFixed(0)} KB
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-500">{pdf.description}</p>
                        <div className="mt-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          {pdf.exam_name} · {pdf.subject_name} · Std. {pdf.standard}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        {already ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Imported ({already.db_question_count ?? already.total_imported} Qs)
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">Ready to import</span>
                        )}
                        <button
                          type="button"
                          disabled={uploading || Boolean(runningImportId)}
                          onClick={() => startWorkspaceImport(pdf)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                          {already ? 'Verify Duplicate' : 'Import to Bank'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Upload custom PDF */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4">
            <h3 className="font-display text-sm font-bold text-[#101B3D] dark:text-white">
              Upload New MCQ PDF
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="text-xs space-y-1">
                <span className="font-semibold text-slate-600 dark:text-slate-300">Exam Name</span>
                <select value={uploadExam} onChange={(e) => setUploadExam(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
                  {['MHT-CET', 'NEET UG', 'JEE Main', 'JEE Advanced', 'Maharashtra HSC Board'].map((x) => (
                    <option key={x} value={x}>{x}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs space-y-1">
                <span className="font-semibold text-slate-600 dark:text-slate-300">Subject</span>
                <select value={uploadSubject} onChange={(e) => setUploadSubject(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
                  {['Physics', 'Chemistry', 'Mathematics', 'Biology', 'PCMB'].map((x) => (
                    <option key={x} value={x}>{x}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs space-y-1">
                <span className="font-semibold text-slate-600 dark:text-slate-300">Standard</span>
                <select value={uploadStandard} onChange={(e) => setUploadStandard(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
                  {['11', '12', '11-12'].map((x) => (
                    <option key={x} value={x}>Std. {x}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <input
                type="file"
                accept="application/pdf"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 dark:file:bg-slate-800 file:px-3 file:py-2 file:text-xs file:font-semibold hover:file:bg-slate-200"
              />
              <button
                type="button"
                onClick={startUploadImport}
                disabled={!selectedFile || uploading || Boolean(runningImportId)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileUp className="h-3.5 w-3.5" />}
                Start Extraction & Import
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              Supports selectable-text PDFs up to 15 MB. Original wording, math symbols, and answer keys are preserved verbatim without guessing missing answers.
            </p>
          </div>

          {/* Import History & Progress */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 font-display text-sm font-bold text-[#101B3D] dark:text-white">
              Import Jobs (Durable & Resumable)
            </div>
            {imports.length === 0 ? (
              <EmptyState
                icon={FileUp}
                title="No PDF imports yet"
                description="Import MHT-CET_Physics_12_MCQs.pdf above or upload a selectable-text MCQ PDF to populate your Question Bank."
              />
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {imports.map((imp) => {
                  const isRunning = runningImportId === imp.id;
                  return (
                    <div key={imp.id} className="p-5 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div>
                          <div className="font-display text-sm font-bold text-[#101B3D] dark:text-white">{imp.filename}</div>
                          <div className="text-xs text-slate-500">
                            {imp.exam_name} · {imp.subject_name} · Std. {imp.standard} · {imp.total_chapters} chapters · {imp.total_detected} detected
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={`text-xs font-semibold capitalize ${
                            imp.status === 'completed' ? 'text-emerald-600' :
                            imp.status === 'failed' ? 'text-rose-600' :
                            imp.status === 'partial' ? 'text-amber-600' : 'text-[#2563EB]'
                          }`}>
                            {isRunning ? 'Importing...' : imp.status}
                          </span>
                          {(imp.status === 'queued' || imp.status === 'processing') && !isRunning && (
                            <button type="button" onClick={() => driveImportBatches(imp.id)} className="rounded-lg bg-[#2563EB] px-2.5 py-1 text-xs font-semibold text-white">
                              Resume
                            </button>
                          )}
                          {imp.failed_batches > 0 && (
                            <button type="button" onClick={() => retryFailed(imp.id)} className="inline-flex items-center gap-1 rounded-lg border border-amber-300 px-2.5 py-1 text-xs font-semibold text-amber-700">
                              <RotateCcw className="h-3 w-3" /> Retry Failed ({imp.failed_batches})
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full transition-all ${imp.status === 'completed' ? 'bg-emerald-500' : imp.failed_batches > 0 ? 'bg-amber-500' : 'bg-[#2563EB]'}`}
                          style={{ width: `${Math.min(100, imp.progress_percent)}%` }}
                        />
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        <span>Progress: {imp.progress_percent}% ({imp.completed_batches}/{imp.total_batches} batches)</span>
                        <span className="text-emerald-600">Imported: {imp.total_imported}</span>
                        <span className="text-slate-500">Duplicates skipped: {imp.total_duplicates}</span>
                        <span className="text-orange-600">Flagged: {imp.current_flagged_count ?? imp.total_flagged}</span>
                        {typeof imp.approved_count === 'number' && (
                          <span className="text-emerald-700">Approved: {imp.approved_count} · Pending: {imp.pending_count}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-VIEW 2: CHAPTERS SUMMARY */}
      {subView === 'chapters' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <select value={filterExam} onChange={(e) => setFilterExam(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs">
              <option value="all">All Exams</option>
              {(summary?.facets.exams || []).map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <select value={filterSubject} onChange={(e) => setFilterSubject(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs">
              <option value="all">All Subjects</option>
              {(summary?.facets.subjects || []).map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <select value={filterStandard} onChange={(e) => setFilterStandard(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs">
              <option value="all">All Standards</option>
              {(summary?.facets.standards || []).map((x) => <option key={x} value={x}>Std. {x}</option>)}
            </select>
            {summary && summary.chapters.length > 0 && (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => handleBulkStatus('approved', {
                  exam: filterExam !== 'all' ? filterExam : undefined,
                  subject: filterSubject !== 'all' ? filterSubject : undefined,
                  standard: filterStandard !== 'all' ? filterStandard : undefined,
                })}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" /> Approve All Unflagged (Filtered)
              </button>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
            {!summary || summary.chapters.length === 0 ? (
              <EmptyState icon={Layers} title="No chapters imported yet" description="Import a PDF first to see chapter-wise counts and approval controls." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Chapter</th>
                      <th className="px-4 py-3">Subject / Std</th>
                      <th className="px-4 py-3 text-right">Total</th>
                      <th className="px-4 py-3 text-right">Approved</th>
                      <th className="px-4 py-3 text-right">Pending</th>
                      <th className="px-4 py-3 text-right">Flagged</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {summary.chapters.map((ch) => (
                      <tr key={`${ch.exam_name}-${ch.subject_name}-${ch.standard}-${ch.chapter_name}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="px-4 py-3 font-medium text-[#101B3D] dark:text-white">
                          {ch.chapter_number > 0 ? `${ch.chapter_number}. ` : ''}{ch.chapter_name}
                        </td>
                        <td className="px-4 py-3 text-slate-500">{ch.subject_name} · Std. {ch.standard}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">{ch.total}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-600">{ch.approved}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-600">{ch.pending_review}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-orange-600">{ch.flagged}</td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => {
                              setFilterExam(ch.exam_name);
                              setFilterSubject(ch.subject_name);
                              setFilterStandard(ch.standard);
                              setFilterChapter(ch.chapter_name);
                              setPage(1);
                              setSubView('questions');
                            }}
                            className="rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            Review
                          </button>
                          {ch.pending_review > 0 && (
                            <button
                              type="button"
                              disabled={bulkBusy}
                              onClick={() => handleBulkStatus('approved', {
                                exam: ch.exam_name,
                                subject: ch.subject_name,
                                standard: ch.standard,
                                chapter: ch.chapter_name,
                              })}
                              className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              Approve Chapter
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-VIEW 3: QUESTION REVIEW & EDIT */}
      {subView === 'questions' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <div className="relative lg:col-span-2">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                <input
                  value={search}
                  onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                  placeholder="Search question text, chapter, topic..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 py-1.5 text-xs outline-none focus:border-[#2563EB]"
                />
              </div>
              <select value={filterSubject} onChange={(e) => { setFilterSubject(e.target.value); setFilterChapter('all'); setPage(1); }} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs">
                <option value="all">All Subjects</option>
                {(summary?.facets.subjects || []).map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
              <select value={filterChapter} onChange={(e) => { setFilterChapter(e.target.value); setPage(1); }} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs">
                <option value="all">All Chapters</option>
                {(summary?.chapters || [])
                  .filter((c) => filterSubject === 'all' || c.subject_name === filterSubject)
                  .map((c) => <option key={`${c.subject_name}-${c.standard}-${c.chapter_name}`} value={c.chapter_name}>{c.chapter_name}</option>)}
              </select>
              <select value={filterStatus} onChange={(e) => { setFilterStatus(e.target.value); setPage(1); }} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs">
                <option value="all">All Statuses</option>
                <option value="pending_review">Pending Review</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
              </select>
              <select value={filterDifficulty} onChange={(e) => { setFilterDifficulty(e.target.value); setPage(1); }} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs">
                <option value="all">All Difficulties</option>
                <option value="unclassified">Unclassified</option>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={filterFlagged} onChange={(e) => { setFilterFlagged(e.target.checked); setPage(1); }} />
                Flagged / needs manual review only
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {selectedIds.size > 0 && (
                  <>
                    <span className="font-mono text-slate-500">{selectedIds.size} selected</span>
                    <button type="button" disabled={bulkBusy} onClick={() => handleBulkStatus('approved', { questionIds: Array.from(selectedIds) })} className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white">
                      Approve Selected
                    </button>
                    <button type="button" disabled={bulkBusy} onClick={() => handleBulkStatus('rejected', { questionIds: Array.from(selectedIds) })} className="rounded-md border border-rose-300 px-2.5 py-1 font-semibold text-rose-600">
                      Reject Selected
                    </button>
                  </>
                )}
                {filterChapter !== 'all' && (
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkStatus('approved', {
                      exam: filterExam !== 'all' ? filterExam : undefined,
                      subject: filterSubject !== 'all' ? filterSubject : undefined,
                      standard: filterStandard !== 'all' ? filterStandard : undefined,
                      chapter: filterChapter,
                    })}
                    className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white"
                  >
                    Approve Entire Chapter
                  </button>
                )}
              </div>
            </div>
          </div>

          {loadingQuestions ? (
            <div className="flex items-center justify-center p-10 text-sm text-slate-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading questions...
            </div>
          ) : questions.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
              <EmptyState icon={Database} title="No matching questions" description="Adjust filters or import a PDF to populate the Question Bank." />
            </div>
          ) : (
            <div className="space-y-3">
              {questions.map((q) => {
                const checked = selectedIds.has(q.id);
                return (
                  <div key={q.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2 text-xs">
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = new Set(selectedIds);
                            if (e.target.checked) next.add(q.id);
                            else next.delete(q.id);
                            setSelectedIds(next);
                          }}
                        />
                        <span className="font-semibold text-[#2563EB]">{q.chapter_name}</span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono text-slate-500">
                          {q.original_question_number ? `Q${q.original_question_number}` : 'MCQ'} · {q.subject_name} Std. {q.standard}
                        </span>
                        <span className="capitalize text-slate-500">· {q.difficulty_label}</span>
                      </label>
                      <div className="flex items-center gap-2">
                        {q.is_flagged && (
                          <span className="inline-flex items-center gap-1 text-orange-600 font-semibold">
                            <AlertTriangle className="h-3.5 w-3.5" /> {q.flag_reason || 'Flagged'}
                          </span>
                        )}
                        <span className={`font-semibold capitalize ${
                          q.approval_status === 'approved' ? 'text-emerald-600' :
                          q.approval_status === 'rejected' ? 'text-rose-600' : 'text-amber-600'
                        }`}>
                          {q.approval_status.replace('_', ' ')}
                        </span>
                        {q.practice_published && (
                          <span className="rounded bg-blue-50 dark:bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#2563EB] dark:text-blue-300">
                            Published
                          </span>
                        )}
                      </div>
                    </div>

                    <p className="text-sm font-medium text-[#101B3D] dark:text-white whitespace-pre-wrap">{q.stem}</p>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {q.options.map((o) => (
                        <div
                          key={o.id}
                          className={`rounded-lg border px-3 py-2 ${
                            o.is_correct
                              ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30 font-semibold'
                              : 'border-slate-200 dark:border-slate-800'
                          }`}
                        >
                          <span className="font-mono mr-1.5">({o.label})</span>{o.text}
                        </div>
                      ))}
                    </div>

                    {q.explanation && (
                      <div className="text-xs text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-2">
                        <span className="font-semibold">Note:</span> {q.explanation}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button type="button" onClick={() => setEditingQ(JSON.parse(JSON.stringify(q)))} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                        <Edit3 className="h-3.5 w-3.5" /> Edit
                      </button>
                      {q.approval_status !== 'approved' && (
                        <button type="button" onClick={() => handleSingleStatus(q.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white">
                          <Check className="h-3.5 w-3.5" /> Approve
                        </button>
                      )}
                      {q.approval_status !== 'rejected' && (
                        <button type="button" onClick={() => handleSingleStatus(q.id, 'rejected')} className="inline-flex items-center gap-1 rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-semibold text-rose-600">
                          <X className="h-3.5 w-3.5" /> Reject
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Pagination */}
              <div className="flex items-center justify-between text-xs text-slate-500 pt-2">
                <span>Showing page {page} of {totalPages} ({totalQuestions} total)</span>
                <div className="flex gap-2">
                  <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 disabled:opacity-40">
                    <ChevronLeft className="h-3.5 w-3.5" /> Prev
                  </button>
                  <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 disabled:opacity-40">
                    Next <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Edit Modal */}
      {editingQ && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-[#0E1733] border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#101B3D] dark:text-white">
                Edit Question ({editingQ.chapter_name} {editingQ.original_question_number ? `Q${editingQ.original_question_number}` : ''})
              </h3>
              <button type="button" onClick={() => setEditingQ(null)} className="p-1 text-slate-400 hover:text-slate-600"><X className="h-4 w-4" /></button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block text-xs space-y-1">
                <span className="font-semibold">Exam</span>
                <input
                  value={editingQ.exam_name}
                  onChange={(e) => setEditingQ({ ...editingQ, exam_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                />
              </label>
              <label className="block text-xs space-y-1">
                <span className="font-semibold">Subject</span>
                <input
                  value={editingQ.subject_name}
                  onChange={(e) => setEditingQ({ ...editingQ, subject_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                />
              </label>
              <label className="block text-xs space-y-1">
                <span className="font-semibold">Chapter</span>
                <input
                  value={editingQ.chapter_name}
                  onChange={(e) => setEditingQ({ ...editingQ, chapter_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                />
              </label>
            </div>

            <label className="block text-xs space-y-1">
              <span className="font-semibold">Question Stem</span>
              <textarea rows={3} value={editingQ.stem} onChange={(e) => setEditingQ({ ...editingQ, stem: e.target.value })} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-sm" />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {editingQ.options.map((opt, idx) => (
                <label key={opt.label} className="block text-xs space-y-1">
                  <span className="font-semibold">Option ({opt.label})</span>
                  <input
                    value={opt.text}
                    onChange={(e) => {
                      const nextOpts = [...editingQ.options];
                      nextOpts[idx] = { ...opt, text: e.target.value };
                      setEditingQ({ ...editingQ, options: nextOpts });
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                  />
                </label>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block text-xs space-y-1">
                <span className="font-semibold">Correct Answer Key</span>
                <select
                  value={editingQ.correct_option_label || ''}
                  onChange={(e) => setEditingQ({ ...editingQ, correct_option_label: (e.target.value || null) as 'A' | 'B' | 'C' | 'D' | null })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                >
                  <option value="">Unset (Needs Review)</option>
                  {(['A', 'B', 'C', 'D'] as const).map((l) => <option key={l} value={l}>Option ({l})</option>)}
                </select>
              </label>
              <label className="block text-xs space-y-1">
                <span className="font-semibold">Difficulty</span>
                <select
                  value={editingQ.difficulty_label}
                  onChange={(e) => setEditingQ({ ...editingQ, difficulty_label: e.target.value as BankQuestion['difficulty_label'] })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                >
                  <option value="unclassified">Unclassified</option>
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </label>
              <label className="block text-xs space-y-1">
                <span className="font-semibold">Status</span>
                <select
                  value={editingQ.approval_status}
                  onChange={(e) => setEditingQ({ ...editingQ, approval_status: e.target.value as BankQuestion['approval_status'] })}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                >
                  <option value="pending_review">Pending Review</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block text-xs space-y-1">
                <span className="font-semibold">Topic (optional)</span>
                <input value={editingQ.topic || ''} onChange={(e) => setEditingQ({ ...editingQ, topic: e.target.value })} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs" />
              </label>
              <div className="flex flex-col justify-end gap-1.5 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={editingQ.is_flagged} onChange={(e) => setEditingQ({ ...editingQ, is_flagged: e.target.checked })} />
                  Keep flagged for review
                </label>
                {editingQ.approval_status === 'approved' && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(editingQ.practice_published)}
                      onChange={(e) => setEditingQ({ ...editingQ, practice_published: e.target.checked })}
                    />
                    Publish to Chapterwise Practice
                  </label>
                )}
              </div>
            </div>

            <label className="block text-xs space-y-1">
              <span className="font-semibold">Explanation (optional)</span>
              <textarea rows={2} value={editingQ.explanation} onChange={(e) => setEditingQ({ ...editingQ, explanation: e.target.value })} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-xs" />
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingQ(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="button" disabled={editSaving} onClick={saveEdit} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
                {editSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
