import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  BarChart3,
  BookOpenCheck,
  CalendarClock,
  ClipboardCheck,
  Database,
  Download,
  FilePlus2,
  FileText,
  Globe,
  History,
  LayoutDashboard,
  Loader2,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import {
  DEFAULT_STRICT_EXAM_SECURITY,
  type Batch,
  type Chapter,
  type Course,
  type ExamSecuritySettings,
  type Institute,
  type Subject,
} from '../../types/erp';
import { apiFetchBlob, apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';
import { formatDuration } from '../../utils/format';
import { QuestionBankImportPanel } from '../ai-quiz/QuestionBankImportPanel';
import { QuizAnalyticsPanel } from '../ai-quiz/QuizAnalyticsPanel';
import { CreateExamWizard } from './CreateExamWizard';
import { QuestionBankManager } from './QuestionBankManager';
import { ExamSecuritySettingsSection } from './ExamSecuritySettingsSection';
import { ExamActivityTimelineModal } from './ExamActivityTimelineModal';
import { PracticeAdminPanel } from '../practice/PracticeAdminPanel';
import { QuestionQualityDashboard } from '../ai-quiz/QuestionQualityDashboard';
import { AiAuditPyqHub } from '../ai-audit/AiAuditPyqHub';
import { OnlinePyqImporter } from '../ai-audit/OnlinePyqImporter';

export type ExamsHubSection =
  | 'dashboard'
  | 'create'
  | 'bank'
  | 'online-pyq'
  | 'ai-audit'
  | 'quality'
  | 'practice'
  | 'imports'
  | 'scheduled'
  | 'published'
  | 'attempts'
  | 'results'
  | 'reports';

interface DashboardStats {
  total_exams: number;
  draft_exams: number;
  scheduled_exams: number;
  published_exams: number;
  live_exams: number;
  completed_exams: number;
  archived_exams: number;
  total_attempts: number;
  average_score: number | null;
}

interface ExamSummaryRow {
  id: string;
  title: string;
  exam_category: string;
  subject_name: string;
  standard: string;
  mode: string;
  duration_minutes: number;
  total_marks: number;
  question_count: number;
  attempt_count: number;
  assignment_count: number;
  avg_percentage: number | null;
  starts_at: string | null;
  ends_at: string | null;
  status: 'draft' | 'scheduled' | 'published' | 'live' | 'completed' | 'archived';
  uses_question_bank_refs: boolean;
  strict_mode?: boolean;
  results_release_mode?: 'immediately' | 'after_end_time' | 'manual';
  security?: ExamSecuritySettings;
}

interface AttemptRow {
  id: string;
  exam_title: string;
  student_name: string | null;
  admission_number: string | null;
  institute_name: string | null;
  status: string;
  started_at: string;
  time_taken_seconds: number | null;
  marks_obtained: number | null;
  max_marks: number | null;
  percentage: number | null;
  auto_submitted: boolean;
  submission_reason?: string;
  violation_count?: number;
  max_tab_warnings?: number;
  tab_switch_count?: number;
  fullscreen_exit_count?: number;
  copy_paste_count?: number;
  activity_event_count?: number;
  strict_mode?: boolean;
}

interface ResultRow {
  rank: number;
  attempt_id: string;
  student_name: string;
  admission_number: string;
  institute_name: string;
  marks_obtained: number;
  max_marks: number;
  percentage: number;
  correct_count: number;
  incorrect_count: number;
  unanswered_count: number;
  time_taken_seconds: number;
}

interface ImportRow {
  id: string;
  filename: string;
  exam_name: string;
  subject_name: string;
  standard: string;
  status: string;
  total_pages: number;
  total_detected: number;
  total_imported: number;
  total_duplicates: number;
  total_flagged: number;
  extraction_method: string;
  created_at: string;
}

interface Props {
  institutes: Institute[];
  courses: Course[];
  subjects: Subject[];
  chapters: Chapter[];
  batches: Batch[];
  onNotify: (msg: string) => void;
}

export function ExamsTestsHub({ institutes, courses, subjects, batches, onNotify }: Props) {
  const [section, setSection] = useState<ExamsHubSection>('dashboard');

  // Dashboard state
  const [statusTab, setStatusTab] = useState<'all' | 'draft' | 'scheduled' | 'published' | 'live' | 'completed' | 'archived'>('all');
  const [search, setSearch] = useState('');
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [exams, setExams] = useState<ExamSummaryRow[]>([]);
  const [loadingDash, setLoadingDash] = useState(false);

  // Attempts state
  const [attempts, setAttempts] = useState<AttemptRow[]>([]);
  const [loadingAttempts, setLoadingAttempts] = useState(false);

  // Results state
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [results, setResults] = useState<ResultRow[]>([]);
  const [loadingResults, setLoadingResults] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);

  // Imports extras
  const [imports, setImports] = useState<ImportRow[]>([]);
  const [aiExtractingId, setAiExtractingId] = useState<string | null>(null);

  // Assign modal
  const [assignExam, setAssignExam] = useState<ExamSummaryRow | null>(null);
  const [assignInstId, setAssignInstId] = useState(institutes[0]?.id || '');
  const [assignBatchId, setAssignBatchId] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);

  // Strict Exam Security modal & Activity Timeline modal
  const [securityExam, setSecurityExam] = useState<ExamSummaryRow | null>(null);
  const [securityDraft, setSecurityDraft] = useState<ExamSecuritySettings>(DEFAULT_STRICT_EXAM_SECURITY);
  const [securityReleaseDraft, setSecurityReleaseDraft] = useState<'immediately' | 'after_end_time' | 'manual'>('after_end_time');
  const [securityBusy, setSecurityBusy] = useState(false);
  const [activityAttemptId, setActivityAttemptId] = useState<string | null>(null);

  const loadDashboard = useCallback(async (tabOverride?: typeof statusTab) => {
    setLoadingDash(true);
    try {
      const qs = new URLSearchParams({ tab: tabOverride || statusTab });
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ stats: DashboardStats; items: ExamSummaryRow[] }>(`/api/exams/dashboard?${qs.toString()}`);
      setStats(res.stats);
      setExams(res.items);
      if (!selectedExamId && res.items[0]) {
        setSelectedExamId(res.items[0].id);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load Exams dashboard.');
    } finally {
      setLoadingDash(false);
    }
  }, [statusTab, search, selectedExamId, onNotify]);

  const loadAttempts = useCallback(async () => {
    setLoadingAttempts(true);
    try {
      const res = await apiRequest<{ items: AttemptRow[] }>('/api/exams/attempts/list');
      setAttempts(res.items);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load exam attempts.');
    } finally {
      setLoadingAttempts(false);
    }
  }, [onNotify]);

  const loadResults = useCallback(async (examId: string) => {
    if (!examId) return;
    setLoadingResults(true);
    try {
      const res = await apiRequest<{ items: ResultRow[] }>(`/api/exams/${examId}/results-v2`);
      setResults(res.items);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load exam rankings.');
    } finally {
      setLoadingResults(false);
    }
  }, [onNotify]);

  const loadImports = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: ImportRow[] }>('/api/question-bank/imports');
      setImports(res.items || []);
    } catch {
      setImports([]);
    }
  }, []);

  useEffect(() => {
    if (section === 'dashboard' || section === 'results' || section === 'reports') {
      loadDashboard('all');
    }
    if (section === 'scheduled') loadDashboard('scheduled');
    if (section === 'published') loadDashboard('published');
    if (section === 'attempts') loadAttempts();
    if (section === 'imports') loadImports();
  }, [section, loadDashboard, loadAttempts, loadImports]);

  useEffect(() => {
    if (section === 'dashboard') {
      loadDashboard(statusTab);
    }
  }, [statusTab, search, section, loadDashboard]);

  useEffect(() => {
    if (section === 'results' && selectedExamId) {
      loadResults(selectedExamId);
    }
  }, [section, selectedExamId, loadResults]);

  const updateExamStatus = async (examId: string, status: 'draft' | 'published' | 'completed' | 'archived') => {
    try {
      await apiRequest(`/api/exams/${examId}/detail`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      onNotify(`Exam marked as ${status}.`);
      loadDashboard(section === 'scheduled' ? 'scheduled' : section === 'published' ? 'published' : statusTab);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignExam || !assignInstId) return;
    setAssignBusy(true);
    try {
      await apiRequest(`/api/exams/${assignExam.id}/assignments`, {
        method: 'POST',
        body: JSON.stringify({
          institute_id: assignInstId,
          batch_id: assignBatchId || null,
        }),
      });
      onNotify(`Assigned "${assignExam.title}" successfully.`);
      setAssignExam(null);
      setAssignBatchId('');
      loadDashboard();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to assign exam.');
    } finally {
      setAssignBusy(false);
    }
  };

  const openSecurityModal = (ex: ExamSummaryRow) => {
    setSecurityExam(ex);
    setSecurityDraft(
      ex.security || {
        strict_mode: false,
        require_fullscreen: false,
        max_tab_warnings: 3,
        auto_submit_on_max_warnings: true,
        allow_mobile_auto_submit: false,
        disable_copy_paste: false,
        disable_context_menu: false,
        enable_watermark: false,
        enable_activity_monitoring: false,
      }
    );
    setSecurityReleaseDraft(ex.results_release_mode || 'after_end_time');
  };

  const handleSaveSecurity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!securityExam) return;
    setSecurityBusy(true);
    try {
      await apiRequest(`/api/exams/${securityExam.id}/detail`, {
        method: 'PATCH',
        body: JSON.stringify({
          security: securityDraft,
          results_release_mode: securityReleaseDraft,
        }),
      });
      onNotify(`Security settings updated for "${securityExam.title}".`);
      setSecurityExam(null);
      loadDashboard(section === 'scheduled' ? 'scheduled' : section === 'published' ? 'published' : statusTab);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save security settings.');
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleExport = async (format: 'csv' | 'xlsx' | 'pdf') => {
    setExporting(format);
    try {
      const qs = new URLSearchParams({ format });
      if (selectedExamId) qs.set('examId', selectedExamId);
      const { blob, filename } = await apiFetchBlob(`/api/exams/reports/export?${qs.toString()}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || `eduvista-exam-results.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify(`Exported ${format.toUpperCase()} report.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(null);
    }
  };

  const handleDownloadPdf = async (imp: ImportRow) => {
    try {
      const { blob, filename } = await apiFetchBlob(`/api/question-bank/imports/${imp.id}/pdf`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || imp.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PDF file could not be downloaded.');
    }
  };

  const handleAiExtract = async (imp: ImportRow) => {
    setAiExtractingId(imp.id);
    try {
      const res = await apiRequest<{ inserted: number; duplicates: number; note: string }>(
        `/api/question-bank/imports/${imp.id}/ai-extract`,
        { method: 'POST' }
      );
      onNotify(`Saved ${res.inserted} question(s) (${res.duplicates} duplicates skipped) to Central Question Bank as Pending Review.`);
      loadImports();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'AI-assisted extraction failed.');
    } finally {
      setAiExtractingId(null);
    }
  };

  const NAV: Array<{ id: ExamsHubSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'dashboard', label: 'Exam Dashboard', icon: LayoutDashboard },
    { id: 'create', label: 'Create New Exam', icon: FilePlus2 },
    { id: 'bank', label: 'Question Bank', icon: Database },
    { id: 'online-pyq', label: 'Online PYQ Importer', icon: Globe },
    { id: 'ai-audit', label: 'AI Audit & PYQ Import', icon: Sparkles },
    { id: 'quality', label: 'Quality Dashboard', icon: ShieldAlert },
    { id: 'practice', label: 'Chapterwise Practice', icon: BookOpenCheck },
    { id: 'imports', label: 'PDF Import History', icon: History },
    { id: 'scheduled', label: 'Scheduled Exams', icon: CalendarClock },
    { id: 'published', label: 'Published Exams', icon: Send },
    { id: 'attempts', label: 'Exam Attempts', icon: ClipboardCheck },
    { id: 'results', label: 'Results & Rankings', icon: Trophy },
    { id: 'reports', label: 'Exam Reports', icon: BarChart3 },
  ];

  const renderExamList = (items: ExamSummaryRow[], emptyTitle: string) => {
    if (loadingDash) {
      return (
        <div className="flex items-center justify-center p-10 text-sm text-slate-500 gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading exams...
        </div>
      );
    }
    if (items.length === 0) {
      return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
          <EmptyState
            icon={FileText}
            title={emptyTitle}
            description="Create an exam from your Central Question Bank using the 3-step Quick Mode wizard."
            actionLabel="Create New Exam"
            onAction={() => setSection('create')}
          />
        </div>
      );
    }
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {items.map((ex) => (
          <div key={ex.id} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-[#7C3AED]">{ex.exam_category} {ex.subject_name ? `· ${ex.subject_name}` : ''}</span>
                <span className={`rounded-md px-2 py-0.5 font-semibold capitalize ${
                  ex.status === 'published' || ex.status === 'live'
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                    : ex.status === 'scheduled'
                    ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
                    : ex.status === 'draft'
                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                }`}>
                  {ex.status}
                </span>
              </div>
              <h3 className="font-display text-base font-bold text-[#101B3D] dark:text-white">{ex.title}</h3>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-mono text-slate-500 tabular-nums">
                <span>{ex.question_count} Qs</span>
                <span>{ex.total_marks} marks</span>
                <span>{ex.duration_minutes} min</span>
                <span>{ex.attempt_count} attempts</span>
                {ex.avg_percentage != null && <span className="text-[#2563EB] font-semibold">{ex.avg_percentage}% avg</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {ex.uses_question_bank_refs && (
                  <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    Linked to Central Question Bank
                  </div>
                )}
                {ex.strict_mode && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 px-2 py-0.5 rounded-md">
                    <ShieldCheck className="h-3 w-3" /> Strict Mode
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
              <button
                type="button"
                onClick={() => openSecurityModal(ex)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                title="Configure strict exam security"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-indigo-600" /> Security
              </button>
              <button
                type="button"
                onClick={() => { setAssignExam(ex); setAssignInstId(institutes[0]?.id || ''); }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Users className="h-3.5 w-3.5" /> Assign
              </button>
              <button
                type="button"
                onClick={() => { setSelectedExamId(ex.id); setSection('results'); }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Trophy className="h-3.5 w-3.5" /> Results
              </button>
              {(ex.status === 'draft' || ex.status === 'scheduled') && (
                <button
                  type="button"
                  onClick={() => updateExamStatus(ex.id, 'published')}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Send className="h-3.5 w-3.5" /> Publish
                </button>
              )}
              {ex.status !== 'archived' && (
                <button
                  type="button"
                  onClick={() => updateExamStatus(ex.id, 'archived')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
                  title="Archive exam"
                >
                  <Archive className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="no-print flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#101B3D] dark:text-white">Exams & Tests</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Central Question Bank → Create Exam → Assign to Batch → Online Attempt → Results & Rankings.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSection('imports')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3.5 py-2 text-xs font-semibold hover:bg-slate-50"
          >
            <History className="h-3.5 w-3.5 text-[#7C3AED]" /> Import PDF
          </button>
          <button
            type="button"
            onClick={() => setSection('create')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white shadow-sm"
          >
            <FilePlus2 className="h-3.5 w-3.5" /> Create New Exam
          </button>
        </div>
      </div>

      {/* 9-Section Responsive Navigation Strip */}
      <div className="no-print overflow-x-auto pb-1">
        <div className="inline-flex min-w-max gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-1.5">
          {NAV.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition whitespace-nowrap ${
                  active
                    ? 'bg-gradient-to-r from-[#2563EB] to-[#7C3AED] text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 1. EXAM DASHBOARD */}
      {section === 'dashboard' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            {[
              { label: 'Total Exams', value: stats?.total_exams ?? '—', tone: 'text-[#101B3D] dark:text-white' },
              { label: 'Draft', value: stats?.draft_exams ?? '—', tone: 'text-amber-600' },
              { label: 'Scheduled', value: stats?.scheduled_exams ?? '—', tone: 'text-[#2563EB]' },
              { label: 'Published', value: stats?.published_exams ?? '—', tone: 'text-emerald-600' },
              { label: 'Live', value: stats?.live_exams ?? '—', tone: 'text-teal-600' },
              { label: 'Completed', value: stats?.completed_exams ?? '—', tone: 'text-slate-600 dark:text-slate-300' },
              { label: 'Attempts', value: stats?.total_attempts ?? '—', tone: 'text-[#7C3AED]' },
              { label: 'Avg Score', value: stats?.average_score != null ? `${stats.average_score}%` : '—', tone: 'text-[#F5B942]' },
            ].map((k) => (
              <div key={k.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-3">
                <div className="text-[11px] font-medium text-slate-500">{k.label}</div>
                <div className={`mt-1 font-display text-lg font-bold tabular-nums ${k.tone}`}>{k.value}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'draft', 'scheduled', 'published', 'live', 'completed', 'archived'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setStatusTab(t)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold capitalize ${
                    statusTab === t ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search exams..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] pl-9 pr-3 py-2 text-xs"
              />
            </div>
          </div>

          {renderExamList(exams, `No ${statusTab === 'all' ? '' : `${statusTab} `}exams found`)}
        </div>
      )}

      {/* 2. CREATE NEW EXAM */}
      {section === 'create' && (
        <CreateExamWizard
          institutes={institutes}
          courses={courses}
          subjects={subjects}
          batches={batches}
          onCreated={() => {
            setSection('dashboard');
            loadDashboard('all');
          }}
          onNotify={onNotify}
        />
      )}

      {/* 3. CENTRAL QUESTION BANK */}
      {section === 'bank' && (
        <QuestionBankManager
          institutes={institutes}
          courses={courses}
          batches={batches}
          onNotify={onNotify}
          onOpenOnlineImporter={() => setSection('online-pyq')}
        />
      )}

      {/* 3a. AUTOMATIC ONLINE PYQ IMPORTER */}
      {section === 'online-pyq' && (
        <OnlinePyqImporter onNotify={onNotify} onOpenBank={() => setSection('bank')} />
      )}

      {/* 3b. AI QUESTION BANK AUDIT & PYQ IMPORT */}
      {section === 'ai-audit' && <AiAuditPyqHub onNotify={onNotify} />}

      {/* 3c. QUESTION QUALITY DASHBOARD */}
      {section === 'quality' && (
        <QuestionQualityDashboard onNotify={onNotify} onOpenBank={() => setSection('bank')} />
      )}

      {/* 3c. CHAPTERWISE PRACTICE CONTROLS */}
      {section === 'practice' && (
        <PracticeAdminPanel
          institutes={institutes}
          courses={courses}
          batches={batches}
          onNotify={onNotify}
        />
      )}

      {/* 4. PDF IMPORT HISTORY */}
      {section === 'imports' && (
        <div className="space-y-6">
          <QuestionBankImportPanel
            onNotify={(m) => { onNotify(m); loadImports(); }}
            onOpenChapterQuiz={() => setSection('create')}
          />
          {imports.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-3">
              <h2 className="font-display text-sm font-bold">Original PDF Actions & Hybrid AI-Assisted OCR</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">File</th>
                      <th className="py-2 pr-3">Scope</th>
                      <th className="py-2 pr-3">Detected / Imported / Flagged</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {imports.map((imp) => (
                      <tr key={imp.id}>
                        <td className="py-2.5 pr-3 font-medium max-w-[220px] truncate">{imp.filename}</td>
                        <td className="py-2.5 pr-3 text-slate-500">{imp.exam_name} · {imp.subject_name}</td>
                        <td className="py-2.5 pr-3 font-mono tabular-nums">{imp.total_detected} / {imp.total_imported} / {imp.total_flagged}</td>
                        <td className="py-2.5 pr-3 capitalize">{imp.status.replace('_', ' ')}</td>
                        <td className="py-2.5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => handleDownloadPdf(imp)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-semibold hover:bg-slate-50"
                          >
                            <Download className="h-3 w-3" /> PDF
                          </button>
                          <button
                            type="button"
                            disabled={aiExtractingId === imp.id}
                            onClick={() => handleAiExtract(imp)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#7C3AED] px-2.5 py-1 font-semibold text-white disabled:opacity-60"
                          >
                            {aiExtractingId === imp.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                            AI OCR Extract
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 5 & 6. SCHEDULED & PUBLISHED */}
      {section === 'scheduled' && renderExamList(exams, 'No scheduled exams')}
      {section === 'published' && renderExamList(exams, 'No published exams')}

      {/* 7. EXAM ATTEMPTS */}
      {section === 'attempts' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4">
          <h2 className="font-display text-base font-bold">Student Exam Attempts</h2>
          {loadingAttempts ? (
            <div className="flex items-center gap-2 p-8 justify-center text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading attempts...
            </div>
          ) : attempts.length === 0 ? (
            <EmptyState icon={ClipboardCheck} title="No student attempts recorded yet" description="Once students start assigned exams, live progress and evaluated scores appear here." />
          ) : (
            <div className="space-y-3">
              <p className="text-[11px] text-slate-500">
                Activity signals (tab switches, fullscreen exits, copy attempts) are recorded as events for faculty review and do not automatically confirm misconduct.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Student</th>
                      <th className="py-2 pr-3">Exam</th>
                      <th className="py-2 pr-3">Status / Reason</th>
                      <th className="py-2 pr-3">Score</th>
                      <th className="py-2 pr-3">Signals</th>
                      <th className="py-2 pr-3">Time</th>
                      <th className="py-2 text-right">Timeline</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {attempts.map((a) => {
                      const vCount = Number(a.violation_count || 0);
                      const reasonLabel =
                        a.submission_reason === 'rule_violation_limit'
                          ? 'Rule limit'
                          : a.submission_reason === 'timer_expired'
                            ? 'Timer expired'
                            : a.auto_submitted
                              ? 'Auto-submitted'
                              : a.status === 'in_progress'
                                ? 'In progress'
                                : 'Manual';
                      return (
                        <tr key={a.id}>
                          <td className="py-2.5 pr-3 font-medium">
                            <div>{a.student_name || 'Student'}</div>
                            <div className="text-[11px] text-slate-400">{a.admission_number || a.institute_name || ''}</div>
                          </td>
                          <td className="py-2.5 pr-3">{a.exam_title}</td>
                          <td className="py-2.5 pr-3">
                            <div className="capitalize font-medium">{a.status.replace('_', ' ')}</div>
                            <div className={`text-[11px] ${a.submission_reason === 'rule_violation_limit' ? 'text-rose-600 font-semibold' : 'text-slate-500'}`}>
                              {reasonLabel}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono tabular-nums">
                            {a.marks_obtained != null ? `${a.marks_obtained}/${a.max_marks} (${a.percentage}%)` : '—'}
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className={`font-semibold ${vCount > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                              {vCount} warning{vCount === 1 ? '' : 's'}
                            </div>
                            <div className="text-[10px] text-slate-500 whitespace-nowrap">
                              Tab: {a.tab_switch_count || 0} · FS: {a.fullscreen_exit_count || 0} · C/P: {a.copy_paste_count || 0}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                            {a.time_taken_seconds ? formatDuration(a.time_taken_seconds) : '—'}
                          </td>
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => setActivityAttemptId(a.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                            >
                              <ShieldCheck className="h-3 w-3 text-indigo-600" /> View Log
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 8. RESULTS & RANKINGS */}
      {section === 'results' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-2">
              <label className="text-xs font-semibold text-slate-500">Select Exam:</label>
              <select value={selectedExamId} onChange={(e) => setSelectedExamId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 text-xs">
                {exams.length === 0 && <option value="">No exams available</option>}
                {exams.map((ex) => <option key={ex.id} value={ex.id}>{ex.title}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap gap-2">
              {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  disabled={exporting === fmt}
                  onClick={() => handleExport(fmt)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold uppercase hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" /> {fmt}
                </button>
              ))}
            </div>
          </div>

          {loadingResults ? (
            <div className="flex items-center justify-center p-10 text-xs text-slate-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Calculating rankings...
            </div>
          ) : results.length === 0 ? (
            <EmptyState icon={Trophy} title="No evaluated results for this exam yet" description="Results and tie-aware rankings appear automatically once students submit their attempts." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Rank</th>
                    <th className="py-2 pr-3">Student</th>
                    <th className="py-2 pr-3">Institute</th>
                    <th className="py-2 pr-3">Score</th>
                    <th className="py-2 pr-3">C / I / U</th>
                    <th className="py-2">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {results.map((r) => (
                    <tr key={r.attempt_id}>
                      <td className="py-2.5 pr-3 font-mono font-bold text-[#2563EB]">#{r.rank}</td>
                      <td className="py-2.5 pr-3 font-medium">{r.student_name} <span className="text-slate-400">{r.admission_number}</span></td>
                      <td className="py-2.5 pr-3 text-slate-500">{r.institute_name}</td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums font-semibold">{r.marks_obtained}/{r.max_marks} ({r.percentage}%)</td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-500">{r.correct_count} / {r.incorrect_count} / {r.unanswered_count}</td>
                      <td className="py-2.5 font-mono tabular-nums">{formatDuration(r.time_taken_seconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 9. EXAM REPORTS */}
      {section === 'reports' && (
        <div className="space-y-4">
          <div className="flex flex-wrap justify-end gap-2">
            {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => (
              <button key={fmt} type="button" onClick={() => handleExport(fmt)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-1.5 text-xs font-semibold uppercase">
                <Download className="h-3.5 w-3.5" /> Export {fmt}
              </button>
            ))}
          </div>
          <QuizAnalyticsPanel selectedQuizId={selectedExamId || null} />
        </div>
      )}

      {/* Assign Exam Modal */}
      {assignExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleAssignSubmit} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold">Assign Exam: {assignExam.title}</h3>
              <button type="button" onClick={() => setAssignExam(null)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Institute</label>
                <select required value={assignInstId} onChange={(e) => setAssignInstId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
                  {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Batch (optional — leave blank for whole institute)</label>
                <select value={assignBatchId} onChange={(e) => setAssignBatchId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
                  <option value="">All batches in institute</option>
                  {batches.filter((b) => !assignInstId || b.institute_id === assignInstId).map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAssignExam(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={assignBusy} className="rounded-lg bg-[#2563EB] px-4 py-1.5 text-xs font-semibold text-white">Assign Exam</button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Strict Exam Security Modal */}
      {securityExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4 backdrop-blur-xs overflow-y-auto">
          <form onSubmit={handleSaveSecurity} className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-5 shadow-2xl space-y-4 my-auto">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold truncate">Exam Security Settings</h3>
                <p className="text-xs text-slate-500 truncate">{securityExam.title}</p>
              </div>
              <button type="button" onClick={() => setSecurityExam(null)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {securityExam.attempt_count > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                This exam already has {securityExam.attempt_count} submitted attempt(s). Updating settings applies only going forward and does not alter existing submitted reports.
              </div>
            )}
            <ExamSecuritySettingsSection
              value={securityDraft}
              onChange={setSecurityDraft}
              resultsReleaseMode={securityReleaseDraft}
              onResultsReleaseChange={setSecurityReleaseDraft}
              defaultOpen
              compact
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSecurityExam(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={securityBusy} className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
                {securityBusy ? 'Saving...' : 'Save Security Settings'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Attempt Activity Timeline Modal */}
      {activityAttemptId && (
        <ExamActivityTimelineModal
          attemptId={activityAttemptId}
          onClose={() => setActivityAttemptId(null)}
        />
      )}
    </div>
  );
}
