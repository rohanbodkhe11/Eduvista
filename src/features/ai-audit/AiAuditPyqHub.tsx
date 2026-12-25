import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileUp,
  History,
  ImagePlus,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetchBlob, apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';
import { SecureAssetImage } from '../exams-tests/SecureAssetImage';

interface OverviewData {
  ai_configured: boolean;
  target: {
    min: number;
    max: number;
    current_total_questions: number;
    current_published_pyqs: number;
    progress_pct: number;
    remaining_to_min_target: number;
  };
  stats: {
    existing_questions: number;
    audited_questions: number;
    corrected_questions: number;
    verified_questions: number;
    needs_review_questions: number;
    missing_solutions: number;
    duplicate_questions: number;
    diagram_based_questions: number;
    newly_imported_30d: number;
    total_published_pyqs: number;
    total_published_all: number;
  };
  breakdown: {
    by_exam: Array<{ exam_name: string; total: number; published: number; needs_review: number }>;
    by_year: Array<{ exam_year: number; total: number }>;
    by_subject: Array<{ subject_name: string; total: number }>;
  };
  recent_jobs: Array<{
    id: string;
    job_type: string;
    status: string;
    total_questions: number;
    processed_count: number;
    verified_count: number;
    needs_review_count: number;
    duplicate_count: number;
    missing_solution_count: number;
    created_at: string;
  }>;
  pyq_sources: PyqSourceRow[];
}

interface PyqSourceRow {
  id: string;
  authority_name: string;
  exam_name: string;
  official_portal_url: string;
  exam_year: number | null;
  exam_shift: string | null;
  paper_code: string | null;
  document_url: string | null;
  answer_key_url: string | null;
  availability_status: string;
  reuse_status: string;
  imported_count: number;
  notes: string | null;
}

interface AuditQuestionRow {
  id: string;
  question_code: string | null;
  stem: string;
  original_stem: string | null;
  corrected_stem: string | null;
  question_type: string;
  exam_name: string | null;
  subject_name: string | null;
  chapter_name: string | null;
  topic: string | null;
  difficulty: string | null;
  approval_status: string;
  practice_published: boolean;
  is_flagged: boolean;
  flag_reason: string | null;
  correct_option_label: string | null;
  official_answer_label: string | null;
  verified_answer_label: string | null;
  answer_key_status: string;
  explanation: string | null;
  detailed_solution: string | null;
  formula_used: string | null;
  concept_tested: string | null;
  diagram_explanation: string | null;
  exam_year: number | null;
  exam_shift: string | null;
  paper_code: string | null;
  is_pyq: boolean;
  audit_status: string;
  ai_confidence: number | null;
  correction_summary: string | null;
  has_diagram: boolean;
  asset_count: number;
  options: Array<{ id: string; label: string; text: string }>;
  assets: Array<{ id: string; url: string; caption: string | null }>;
}

interface DupGroup {
  norm_stem: string;
  count: number;
  question_ids: string[];
  sample_stem: string;
  exams: string[];
  subjects: string[];
}

interface AuditLogEntry {
  id: string;
  actor_type: string;
  decision: string;
  original_answer: string | null;
  new_answer: string | null;
  ai_answer: string | null;
  confidence: number | null;
  reason: string | null;
  created_at: string;
}

interface Props {
  onNotify: (msg: string) => void;
}

export function AiAuditPyqHub({ onNotify }: Props) {
  const [subTab, setSubTab] = useState<'queue' | 'sources' | 'duplicates'>('queue');
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);

  // Audit queue filters
  const [examFilter, setExamFilter] = useState('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [auditFilter, setAuditFilter] = useState('all');
  const [diagramFilter, setDiagramFilter] = useState('all');
  const [missingSolOnly, setMissingSolOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [questions, setQuestions] = useState<AuditQuestionRow[]>([]);
  const [totalQuestions, setTotalQuestions] = useState(0);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Actions state
  const [runningBatchAudit, setRunningBatchAudit] = useState(false);
  const [runningAiId, setRunningAiId] = useState<string | null>(null);
  const [bulkPublishing, setBulkPublishing] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Review / Fix Modal
  const [editing, setEditing] = useState<AuditQuestionRow | null>(null);
  const [editStem, setEditStem] = useState('');
  const [editOptions, setEditOptions] = useState<Array<{ label: string; text: string }>>([]);
  const [editAnswer, setEditAnswer] = useState('');
  const [editOfficialKey, setEditOfficialKey] = useState('');
  const [editShortExp, setEditShortExp] = useState('');
  const [editDetailedSol, setEditDetailedSol] = useState('');
  const [editFormula, setEditFormula] = useState('');
  const [editConcept, setEditConcept] = useState('');
  const [editDiagramExp, setEditDiagramExp] = useState('');
  const [editYear, setEditYear] = useState('');
  const [editShift, setEditShift] = useState('');
  const [savingFix, setSavingFix] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  // Duplicates state
  const [dupGroups, setDupGroups] = useState<DupGroup[]>([]);
  const [loadingDups, setLoadingDups] = useState(false);

  // PYQ Source URL registration & OCR upload state
  const [urlForm, setUrlForm] = useState({
    authority_name: 'National Testing Agency (NTA) — JEE Main',
    exam_name: 'JEE Main',
    official_portal_url: 'https://jeemain.nta.nic.in/',
    document_url: '',
    answer_key_url: '',
    exam_year: '2025',
    exam_shift: '',
    paper_code: '',
    reuse_status: 'official_archive',
    notes: '',
  });
  const [savingSource, setSavingSource] = useState(false);
  const [ocrFile, setOcrFile] = useState<File | null>(null);
  const [ocrExam, setOcrExam] = useState('MHT-CET');
  const [ocrSubject, setOcrSubject] = useState('Physics');
  const [ocrYear, setOcrYear] = useState('2025');
  const [ocrShift, setOcrShift] = useState('');
  const [ocrUrl, setOcrUrl] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const data = await apiRequest<OverviewData>('/api/ai-audit/overview');
      setOverview(data);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load AI audit overview.');
    } finally {
      setLoadingOverview(false);
    }
  }, [onNotify]);

  const loadQueue = useCallback(async () => {
    setLoadingQueue(true);
    try {
      const qs = new URLSearchParams({ limit: '40' });
      if (examFilter !== 'all') qs.set('exam', examFilter);
      if (subjectFilter !== 'all') qs.set('subject', subjectFilter);
      if (auditFilter !== 'all') qs.set('auditStatus', auditFilter);
      if (diagramFilter !== 'all') qs.set('hasDiagram', diagramFilter);
      if (missingSolOnly) qs.set('missingSolution', 'true');
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ total: number; items: AuditQuestionRow[] }>(`/api/ai-audit/questions?${qs.toString()}`);
      setTotalQuestions(res.total);
      setQuestions(res.items);
      setSelectedIds([]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load audit queue.');
    } finally {
      setLoadingQueue(false);
    }
  }, [examFilter, subjectFilter, auditFilter, diagramFilter, missingSolOnly, search, onNotify]);

  const loadDuplicates = useCallback(async () => {
    setLoadingDups(true);
    try {
      const res = await apiRequest<{ groups: DupGroup[] }>('/api/ai-audit/duplicates');
      setDupGroups(res.groups);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load duplicate groups.');
    } finally {
      setLoadingDups(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (subTab === 'queue') void loadQueue();
    if (subTab === 'duplicates') void loadDuplicates();
  }, [subTab, loadQueue, loadDuplicates]);

  const openEditor = async (q: AuditQuestionRow) => {
    setEditing(q);
    setEditStem(q.corrected_stem || q.stem);
    setEditOptions(q.options.map((o) => ({ label: o.label, text: o.text })));
    setEditAnswer(q.correct_option_label || q.verified_answer_label || '');
    setEditOfficialKey(q.official_answer_label || '');
    setEditShortExp(q.explanation || '');
    setEditDetailedSol(q.detailed_solution || '');
    setEditFormula(q.formula_used || '');
    setEditConcept(q.concept_tested || '');
    setEditDiagramExp(q.diagram_explanation || '');
    setEditYear(q.exam_year ? String(q.exam_year) : '');
    setEditShift(q.exam_shift || '');
    setAuditLogs([]);
    try {
      const res = await apiRequest<{ items: AuditLogEntry[] }>(`/api/ai-audit/questions/${q.id}/audit-log`);
      setAuditLogs(res.items);
    } catch {
      // non-fatal
    }
  };

  const runBulkDeterministicAudit = async () => {
    setRunningBatchAudit(true);
    try {
      const res = await apiRequest<{ job: { processed_count: number; verified_count: number; needs_review_count: number; duplicate_count: number } }>(
        '/api/ai-audit/jobs/start',
        {
          method: 'POST',
          body: JSON.stringify({ exam: examFilter, subject: subjectFilter }),
        }
      );
      const j = res.job;
      onNotify(
        `Audited ${j.processed_count} questions — ${j.verified_count} clean, ${j.needs_review_count} need review, ${j.duplicate_count} duplicate(s) flagged.`
      );
      void loadOverview();
      void loadQueue();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bulk audit failed.');
    } finally {
      setRunningBatchAudit(false);
    }
  };

  const runAiAuditSingle = async (q: AuditQuestionRow) => {
    setRunningAiId(q.id);
    try {
      const res = await apiRequest<{
        proposal: {
          corrected_stem: string;
          corrected_options: Array<{ label: string; text: string }>;
          ai_solved_answer: string;
          short_explanation: string;
          detailed_solution: string;
          formula_used: string;
          concept_tested: string;
          diagram_explanation: string;
          confidence: number;
          review_reason: string;
        };
        final_status: string;
      }>(`/api/ai-audit/questions/${q.id}/ai-audit`, { method: 'POST' });

      onNotify(
        `AI Audit complete (${Math.round(res.proposal.confidence * 100)}% confidence) — Status: ${res.final_status === 'verified' ? 'Verified' : 'Needs Review'}.`
      );
      await loadQueue();
      void loadOverview();
      if (editing && editing.id === q.id) {
        setEditStem(res.proposal.corrected_stem);
        if (res.proposal.corrected_options.length > 0) setEditOptions(res.proposal.corrected_options);
        if (!editAnswer && res.proposal.ai_solved_answer) setEditAnswer(res.proposal.ai_solved_answer);
        setEditShortExp(res.proposal.short_explanation);
        setEditDetailedSol(res.proposal.detailed_solution);
        setEditFormula(res.proposal.formula_used || '');
        setEditConcept(res.proposal.concept_tested || '');
        setEditDiagramExp(res.proposal.diagram_explanation || '');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'AI audit request failed.');
    } finally {
      setRunningAiId(null);
    }
  };

  const saveCorrection = async (approveAndPublish: boolean) => {
    if (!editing) return;
    setSavingFix(true);
    try {
      await apiRequest(`/api/ai-audit/questions/${editing.id}/apply-fix`, {
        method: 'POST',
        body: JSON.stringify({
          stem: editStem,
          options: editOptions,
          correct_option_label: editAnswer || null,
          official_answer_label: editOfficialKey || null,
          explanation: editShortExp,
          detailed_solution: editDetailedSol,
          formula_used: editFormula || null,
          concept_tested: editConcept || null,
          diagram_explanation: editDiagramExp || null,
          exam_year: editYear ? Number(editYear) : null,
          exam_shift: editShift || null,
          approve_and_publish: approveAndPublish,
        }),
      });
      onNotify(approveAndPublish ? 'Correction saved and question published.' : 'Correction saved to audit history.');
      setEditing(null);
      void loadQueue();
      void loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save correction.');
    } finally {
      setSavingFix(false);
    }
  };

  const handleBulkPublish = async () => {
    if (selectedIds.length === 0) return;
    setBulkPublishing(true);
    try {
      const res = await apiRequest<{ published_count: number; skipped_count: number }>(
        '/api/ai-audit/questions/bulk-publish',
        { method: 'POST', body: JSON.stringify({ questionIds: selectedIds }) }
      );
      onNotify(`Published ${res.published_count} verified question(s). Skipped ${res.skipped_count} requiring review.`);
      void loadQueue();
      void loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bulk publish failed.');
    } finally {
      setBulkPublishing(false);
    }
  };

  const handleExportReport = async () => {
    setExportingCsv(true);
    try {
      const { blob, filename } = await apiFetchBlob('/api/ai-audit/report/export');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'eduvista-question-quality-report.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify('Quality audit report exported (CSV).');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleRegisterSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSource(true);
    try {
      await apiRequest('/api/ai-audit/pyq-sources/register-url', {
        method: 'POST',
        body: JSON.stringify({
          ...urlForm,
          document_url: urlForm.document_url.trim() || null,
          answer_key_url: urlForm.answer_key_url.trim() || null,
          exam_year: urlForm.exam_year ? Number(urlForm.exam_year) : null,
          exam_shift: urlForm.exam_shift.trim() || null,
          paper_code: urlForm.paper_code.trim() || null,
          notes: urlForm.notes.trim() || null,
        }),
      });
      onNotify('Official PYQ source metadata registered.');
      setUrlForm((p) => ({ ...p, document_url: '', answer_key_url: '', exam_shift: '', paper_code: '', notes: '' }));
      void loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to register source URL.');
    } finally {
      setSavingSource(false);
    }
  };

  const handleOcrUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ocrFile) return;
    setOcrBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', ocrFile);
      fd.append('exam_name', ocrExam);
      fd.append('subject_name', ocrSubject);
      if (ocrYear) fd.append('exam_year', ocrYear);
      if (ocrShift.trim()) fd.append('exam_shift', ocrShift.trim());
      if (ocrUrl.trim()) fd.append('source_url', ocrUrl.trim());
      const res = await apiRequest<{ detected: number; inserted: number; duplicates: number; flagged: number }>(
        '/api/ai-audit/ocr-upload',
        { method: 'POST', body: fd }
      );
      onNotify(
        `Vision OCR extracted ${res.detected} question(s): ${res.inserted} imported as Pending Review (${res.duplicates} duplicate(s), ${res.flagged} flagged).`
      );
      setOcrFile(null);
      void loadOverview();
      void loadQueue();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'OCR extraction failed.');
    } finally {
      setOcrBusy(false);
    }
  };

  const handleUploadDiagram = async (questionId: string, file: File) => {
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('caption', 'Original examination diagram');
      const res = await apiRequest<{ id: string; url: string }>(`/api/ai-audit/questions/${questionId}/diagram`, {
        method: 'POST',
        body: fd,
      });
      onNotify('Original diagram attached to question.');
      if (editing && editing.id === questionId) {
        setEditing({ ...editing, has_diagram: true, assets: [...editing.assets, { id: res.id, url: res.url, caption: 'Original examination diagram' }] });
      }
      void loadQueue();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Diagram upload failed.');
    }
  };

  const stats = overview?.stats;
  const target = overview?.target;

  return (
    <div className="space-y-6">
      {/* Header & Honest Target Progress */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-[#101B3D] dark:text-white flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-[#7C3AED]" />
              AI Question Bank Audit & PYQ Import
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Clean existing MCQs, verify answers independently, generate full solutions, extract scanned official PDFs via Gemini Vision OCR, and track progress toward 5,000–6,000 unique verified PYQs.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={runningBatchAudit}
              onClick={runBulkDeterministicAudit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-60"
            >
              {runningBatchAudit ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldAlert className="h-3.5 w-3.5" />}
              Audit All Existing MCQs
            </button>
            <button
              type="button"
              disabled={exportingCsv}
              onClick={handleExportReport}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
            >
              {exportingCsv ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              Export Report (CSV)
            </button>
            <button
              type="button"
              onClick={() => {
                void loadOverview();
                void loadQueue();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold"
              title="Refresh"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Actual PYQ Target Bar (honest live DB counts) */}
        <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#101B3D] dark:text-white">
              Actual Published Unique PYQs: {target?.current_published_pyqs ?? '—'} / {target?.min ?? 5000}–{target?.max ?? 6000} Target
            </span>
            <span className="font-mono text-[#7C3AED] font-semibold">
              {target ? `${target.progress_pct}% of minimum target (${target.remaining_to_min_target} remaining)` : 'Loading...'}
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#2563EB] to-[#7C3AED] transition-all"
              style={{ width: `${Math.max(2, target?.progress_pct ?? 0)}%` }}
            />
          </div>
          {overview && !overview.ai_configured && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              AI OCR and independent AI solving require server GEMINI_API_KEY configuration. Deterministic validation remains active.
            </p>
          )}
        </div>

        {/* 10 KPI Stat Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {[
            { label: 'Existing Questions', value: stats?.existing_questions, tone: 'text-[#101B3D] dark:text-white' },
            { label: 'Audited', value: stats?.audited_questions, tone: 'text-[#2563EB]' },
            { label: 'Corrected', value: stats?.corrected_questions, tone: 'text-indigo-600 dark:text-indigo-400' },
            { label: 'Verified', value: stats?.verified_questions, tone: 'text-emerald-600 dark:text-emerald-400' },
            { label: 'Needs Review', value: stats?.needs_review_questions, tone: 'text-amber-600 dark:text-amber-400' },
            { label: 'Missing Solutions', value: stats?.missing_solutions, tone: 'text-orange-600 dark:text-orange-400' },
            { label: 'Duplicates', value: stats?.duplicate_questions, tone: 'text-[#7C3AED]' },
            { label: 'Diagram-Based', value: stats?.diagram_based_questions, tone: 'text-sky-600 dark:text-sky-400' },
            { label: 'Newly Imported (30d)', value: stats?.newly_imported_30d, tone: 'text-cyan-600 dark:text-cyan-400' },
            { label: 'Total Published PYQs', value: stats?.total_published_pyqs, tone: 'text-teal-600 dark:text-teal-400' },
          ].map((k) => (
            <div key={k.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 p-3">
              <div className="text-[11px] font-medium text-slate-500">{k.label}</div>
              <div className={`mt-1 font-display text-xl font-bold tabular-nums ${k.tone}`}>{k.value ?? '—'}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-1 gap-1">
        {[
          { id: 'queue', label: 'Audit & Fix Queue', icon: ShieldAlert },
          { id: 'sources', label: 'Official PYQ Sources & OCR', icon: FileUp },
          { id: 'duplicates', label: 'Duplicates', icon: Copy },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as typeof subTab)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                active ? 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: AUDIT & FIX QUEUE */}
      {subTab === 'queue' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-3.5">
            <div className="relative lg:col-span-2">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search stem, chapter, topic..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 pl-8 pr-3 py-2 text-xs"
              />
            </div>
            <select value={examFilter} onChange={(e) => setExamFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs">
              <option value="all">All Exams</option>
              <option value="MHT-CET">MHT-CET</option>
              <option value="JEE Main">JEE Main</option>
              <option value="JEE Advanced">JEE Advanced</option>
              <option value="NEET UG">NEET UG</option>
              <option value="NEET">NEET</option>
            </select>
            <select value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs">
              <option value="all">All Subjects</option>
              <option value="Physics">Physics</option>
              <option value="Chemistry">Chemistry</option>
              <option value="Mathematics">Mathematics</option>
              <option value="Biology">Biology</option>
            </select>
            <select value={auditFilter} onChange={(e) => setAuditFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs">
              <option value="all">All Statuses</option>
              <option value="needs_review">Needs Review</option>
              <option value="conflict">Answer Conflicts</option>
              <option value="unaudited">Unaudited</option>
              <option value="corrected">AI Corrected</option>
              <option value="verified">Verified</option>
              <option value="published">Published</option>
            </select>
            <select value={diagramFilter} onChange={(e) => setDiagramFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs">
              <option value="all">All Types</option>
              <option value="true">Diagram-Based</option>
              <option value="false">Text Only</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={missingSolOnly}
                onChange={(e) => setMissingSolOnly(e.target.checked)}
                className="rounded border-slate-300"
              />
              Show only missing solutions
            </label>
            <div className="flex items-center gap-2">
              <span className="text-slate-500">{totalQuestions} matching questions</span>
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  disabled={bulkPublishing}
                  onClick={handleBulkPublish}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white disabled:opacity-60"
                >
                  {bulkPublishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  Publish Verified ({selectedIds.length})
                </button>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
            {loadingQueue ? (
              <div className="flex items-center justify-center gap-2 p-10 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading audit queue...
              </div>
            ) : questions.length === 0 ? (
              <EmptyState icon={CheckCircle2} title="No questions match filters" description="Change filters or run Audit All Existing MCQs." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-500">
                    <tr>
                      <th className="py-2.5 pl-4 pr-2">
                        <input
                          type="checkbox"
                          checked={selectedIds.length > 0 && selectedIds.length === questions.length}
                          onChange={(e) => setSelectedIds(e.target.checked ? questions.map((q) => q.id) : [])}
                        />
                      </th>
                      <th className="py-2.5 px-3">Question</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Key / AI</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Status</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {questions.map((q) => (
                      <tr key={q.id} className="align-top hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="py-3 pl-4 pr-2">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(q.id)}
                            onChange={(e) =>
                              setSelectedIds((prev) => (e.target.checked ? [...prev, q.id] : prev.filter((id) => id !== q.id)))
                            }
                          />
                        </td>
                        <td className="py-3 px-3 max-w-md space-y-1">
                          <p className="font-medium text-[#101B3D] dark:text-white line-clamp-2">{q.stem}</p>
                          <div className="flex flex-wrap gap-x-2 text-[11px] text-slate-500">
                            <span>{q.exam_name || 'General'}</span>
                            <span>·</span>
                            <span>{q.subject_name || '—'}</span>
                            <span>·</span>
                            <span>{q.chapter_name || '—'}</span>
                            {q.exam_year && <span>· {q.exam_year}</span>}
                            {q.has_diagram && <span className="text-[#2563EB] font-medium">· Diagram ({q.asset_count})</span>}
                          </div>
                          {q.flag_reason && (
                            <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                              <AlertTriangle className="h-3 w-3 shrink-0" /> {q.flag_reason}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono text-[11px]">
                          <div>Key: <strong>{q.correct_option_label || 'Missing'}</strong></div>
                          {q.verified_answer_label && (
                            <div className={q.answer_key_status === 'conflict' ? 'text-rose-600 font-semibold' : 'text-emerald-600'}>
                              AI: {q.verified_answer_label}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold capitalize ${
                              q.answer_key_status === 'conflict'
                                ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                                : q.approval_status === 'approved' && !q.is_flagged
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                                : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                            }`}
                          >
                            {q.answer_key_status === 'conflict' ? 'Key Conflict' : q.practice_published ? 'Published' : q.audit_status.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            disabled={runningAiId === q.id}
                            onClick={() => void runAiAuditSingle(q)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#7C3AED] px-2.5 py-1.5 font-semibold text-white disabled:opacity-60"
                          >
                            {runningAiId === q.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                            AI Audit
                          </button>
                          <button
                            type="button"
                            onClick={() => void openEditor(q)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            Review & Fix
                          </button>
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

      {/* TAB 2: OFFICIAL PYQ SOURCES & OCR */}
      {subTab === 'sources' && (
        <div className="space-y-5">
          {/* Official Exam Authority Portals */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-3">
            <h3 className="font-display text-sm font-bold text-[#101B3D] dark:text-white">
              Approved Official Examination Authority Sources
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {(overview?.pyq_sources || []).map((src) => (
                <div key={src.id} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#101B3D] dark:text-white">
                      {src.exam_name} {src.exam_year ? `· ${src.exam_year}` : ''} {src.exam_shift ? `(${src.exam_shift})` : ''}
                    </span>
                    <span className="rounded-md bg-blue-50 dark:bg-blue-900/30 px-2 py-0.5 text-[10px] font-semibold capitalize text-[#2563EB]">
                      {src.availability_status.replace('_', ' ')}
                    </span>
                  </div>
                  <p className="text-slate-500">{src.authority_name}</p>
                  {src.notes && <p className="text-[11px] text-slate-400">{src.notes}</p>}
                  <div className="flex flex-wrap gap-3 pt-1">
                    <a
                      href={src.official_portal_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#2563EB] font-semibold hover:underline"
                    >
                      Official Portal <ExternalLink className="h-3 w-3" />
                    </a>
                    {src.document_url && (
                      <a
                        href={src.document_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[#7C3AED] font-semibold hover:underline"
                      >
                        Paper URL <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {src.answer_key_url && (
                      <a
                        href={src.answer_key_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-emerald-600 font-semibold hover:underline"
                      >
                        Final Key <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Vision OCR Upload */}
            <form onSubmit={handleOcrUpload} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-3 text-xs">
              <h3 className="font-display text-sm font-bold flex items-center gap-2">
                <FileUp className="h-4 w-4 text-[#7C3AED]" /> Extract Scanned Official PDF / Page Image (Gemini OCR)
              </h3>
              <p className="text-slate-500">
                Extracts text, formulas, and flags diagram-based questions as Pending Review so you can attach cropped original PDF diagrams before publishing.
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <select value={ocrExam} onChange={(e) => setOcrExam(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
                  <option value="MHT-CET">MHT-CET</option>
                  <option value="JEE Main">JEE Main</option>
                  <option value="JEE Advanced">JEE Advanced</option>
                  <option value="NEET UG">NEET UG</option>
                </select>
                <select value={ocrSubject} onChange={(e) => setOcrSubject(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
                  <option value="Physics">Physics</option>
                  <option value="Chemistry">Chemistry</option>
                  <option value="Mathematics">Mathematics</option>
                  <option value="Biology">Biology</option>
                </select>
                <input value={ocrYear} onChange={(e) => setOcrYear(e.target.value)} placeholder="Year (e.g. 2025)" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                <input value={ocrShift} onChange={(e) => setOcrShift(e.target.value)} placeholder="Shift (optional)" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
              </div>
              <input value={ocrUrl} onChange={(e) => setOcrUrl(e.target.value)} placeholder="Official source HTTPS URL (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
              <input
                type="file"
                accept="application/pdf,image/png,image/jpeg,image/webp"
                onChange={(e) => setOcrFile(e.target.files?.[0] || null)}
                className="w-full text-xs"
              />
              <button
                type="submit"
                disabled={!ocrFile || ocrBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 font-semibold text-white disabled:opacity-60"
              >
                {ocrBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {ocrBusy ? 'Extracting with Vision OCR...' : 'Run Vision OCR Import'}
              </button>
            </form>

            {/* Register Permitted Official URL */}
            <form onSubmit={handleRegisterSource} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-3 text-xs">
              <h3 className="font-display text-sm font-bold flex items-center gap-2">
                <Link2 className="h-4 w-4 text-[#2563EB]" /> Register Permitted Official Paper & Key URL
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <select value={urlForm.exam_name} onChange={(e) => setUrlForm((p) => ({ ...p, exam_name: e.target.value }))} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2">
                  <option value="MHT-CET">MHT-CET</option>
                  <option value="JEE Main">JEE Main</option>
                  <option value="JEE Advanced">JEE Advanced</option>
                  <option value="NEET UG">NEET UG</option>
                </select>
                <input value={urlForm.exam_year} onChange={(e) => setUrlForm((p) => ({ ...p, exam_year: e.target.value }))} placeholder="Year" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                <input value={urlForm.authority_name} onChange={(e) => setUrlForm((p) => ({ ...p, authority_name: e.target.value }))} placeholder="Authority Name" className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                <input value={urlForm.official_portal_url} onChange={(e) => setUrlForm((p) => ({ ...p, official_portal_url: e.target.value }))} placeholder="Official portal HTTPS URL" className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                <input value={urlForm.document_url} onChange={(e) => setUrlForm((p) => ({ ...p, document_url: e.target.value }))} placeholder="Question paper PDF URL (optional)" className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                <input value={urlForm.answer_key_url} onChange={(e) => setUrlForm((p) => ({ ...p, answer_key_url: e.target.value }))} placeholder="Revised final answer key URL (optional)" className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                <input value={urlForm.exam_shift} onChange={(e) => setUrlForm((p) => ({ ...p, exam_shift: e.target.value }))} placeholder="Shift (optional)" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                <input value={urlForm.paper_code} onChange={(e) => setUrlForm((p) => ({ ...p, paper_code: e.target.value }))} placeholder="Paper Code (optional)" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
              </div>
              <button
                type="submit"
                disabled={savingSource}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#101B3D] dark:bg-white px-4 py-2 font-semibold text-white dark:text-[#101B3D] disabled:opacity-60"
              >
                {savingSource && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Source Entry
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 3: DUPLICATES */}
      {subTab === 'duplicates' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-3">
          <h3 className="font-display text-sm font-bold">Detected Duplicate Question Groups ({dupGroups.length})</h3>
          {loadingDups ? (
            <div className="flex items-center justify-center p-8 gap-2 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Scanning for duplicates...
            </div>
          ) : dupGroups.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="No duplicate stems found" description="Every question stem in the active bank is unique." />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {dupGroups.map((g, i) => (
                <div key={i} className="py-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#101B3D] dark:text-white line-clamp-2">{g.sample_stem}</span>
                    <span className="rounded-md bg-violet-100 dark:bg-violet-900/40 px-2 py-0.5 text-[11px] font-bold text-[#7C3AED] shrink-0">
                      {g.count} copies
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {g.exams.join(', ')} · {g.subjects.join(', ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* REVIEW & CORRECTION MODAL */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 overflow-y-auto">
          <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 space-y-5 shadow-2xl text-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-[#101B3D] dark:text-white">
                  Review, Correct & Verify Question
                </h3>
                <p className="text-slate-500">
                  {editing.exam_name} · {editing.subject_name} · {editing.chapter_name}
                </p>
              </div>
              <button type="button" onClick={() => setEditing(null)}>
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>

            {editing.original_stem && editing.original_stem !== editStem && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/20 p-3">
                <div className="font-bold text-amber-800 dark:text-amber-300 mb-1">Preserved Original Statement</div>
                <p className="text-amber-900 dark:text-amber-100 whitespace-pre-wrap">{editing.original_stem}</p>
              </div>
            )}

            <div className="space-y-2">
              <label className="font-semibold block">Question Statement</label>
              <textarea
                rows={3}
                value={editStem}
                onChange={(e) => setEditStem(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-2.5"
              />
            </div>

            {/* Original Diagrams + Upload */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold">Original Exam Diagrams ({editing.assets.length})</span>
                <label className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-semibold cursor-pointer hover:bg-slate-50">
                  <ImagePlus className="h-3.5 w-3.5 text-[#2563EB]" /> Attach Diagram
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadDiagram(editing.id, f);
                    }}
                  />
                </label>
              </div>
              {editing.assets.length > 0 && (
                <div className="flex flex-wrap gap-3">
                  {editing.assets.map((a) => (
                    <SecureAssetImage key={a.id} url={a.url} alt={a.caption || 'Question diagram'} caption={a.caption} />
                  ))}
                </div>
              )}
            </div>

            {/* Options */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {editOptions.map((opt, idx) => (
                <div key={opt.label} className="space-y-1">
                  <label className="font-semibold">Option {opt.label}</label>
                  <input
                    value={opt.text}
                    onChange={(e) => {
                      const next = [...editOptions];
                      next[idx] = { ...opt, text: e.target.value };
                      setEditOptions(next);
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2"
                  />
                </div>
              ))}
            </div>

            {/* Keys & PYQ Metadata */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <label className="space-y-1">
                <span className="font-semibold">Verified Answer</span>
                <input value={editAnswer} onChange={(e) => setEditAnswer(e.target.value)} placeholder="A / B / C / D" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
              </label>
              <label className="space-y-1">
                <span className="font-semibold">Official Key</span>
                <input value={editOfficialKey} onChange={(e) => setEditOfficialKey(e.target.value)} placeholder="A / B / C / D" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
              </label>
              <label className="space-y-1">
                <span className="font-semibold">Exam Year</span>
                <input value={editYear} onChange={(e) => setEditYear(e.target.value)} placeholder="e.g. 2025" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
              </label>
              <label className="space-y-1">
                <span className="font-semibold">Shift</span>
                <input value={editShift} onChange={(e) => setEditShift(e.target.value)} placeholder="Shift 1" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
              </label>
            </div>

            {/* Solutions */}
            <div className="space-y-2.5">
              <label className="block space-y-1">
                <span className="font-semibold">Short Explanation (2–3 concise lines)</span>
                <textarea rows={2} value={editShortExp} onChange={(e) => setEditShortExp(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-2.5" />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">Detailed Step-by-Step Solution</span>
                <textarea rows={4} value={editDetailedSol} onChange={(e) => setEditDetailedSol(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-2.5" />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="font-semibold">Formula Used</span>
                  <input value={editFormula} onChange={(e) => setEditFormula(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold">Concept Tested</span>
                  <input value={editConcept} onChange={(e) => setEditConcept(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2" />
                </label>
              </div>
              {editing.has_diagram && (
                <label className="block space-y-1">
                  <span className="font-semibold">Diagram Explanation</span>
                  <textarea rows={2} value={editDiagramExp} onChange={(e) => setEditDiagramExp(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-2.5" />
                </label>
              )}
            </div>

            {/* Correction Audit History */}
            {auditLogs.length > 0 && (
              <div className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-1.5">
                <div className="font-bold flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <History className="h-3.5 w-3.5" /> Audit History ({auditLogs.length})
                </div>
                <div className="max-h-28 overflow-y-auto space-y-1">
                  {auditLogs.map((l) => (
                    <div key={l.id} className="rounded bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap justify-between gap-2">
                      <span>
                        <strong className="uppercase">{l.actor_type}</strong> · {l.decision} {l.ai_answer ? `· AI: ${l.ai_answer}` : ''} {l.reason ? `· ${l.reason}` : ''}
                      </span>
                      <span className="text-slate-400">{new Date(l.created_at).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                disabled={runningAiId === editing.id}
                onClick={() => void runAiAuditSingle(editing)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#7C3AED] px-3.5 py-2 font-semibold text-white disabled:opacity-60"
              >
                {runningAiId === editing.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Re-run AI Audit & Solve
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={savingFix}
                  onClick={() => void saveCorrection(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 font-semibold disabled:opacity-60"
                >
                  Save Draft Fix
                </button>
                <button
                  type="button"
                  disabled={savingFix}
                  onClick={() => void saveCorrection(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white disabled:opacity-60"
                >
                  {savingFix && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Approve & Publish
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
