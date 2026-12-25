import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  ExternalLink,
  Eye,
  FileSearch,
  FileText,
  Globe,
  Link2,
  Loader2,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { SecureAssetImage } from '../exams-tests/SecureAssetImage';

interface PortalItem {
  key: string;
  exam_name: string;
  authority_name: string;
  url: string;
  reuse_status: string;
  discovered_count: number;
  question_paper_count: number;
  answer_key_count: number;
  imported_count: number;
  failed_count: number;
  last_access_status: 'unknown' | 'accessible' | 'auth_required' | 'blocked_403' | 'unavailable';
  last_message: string | null;
  last_scanned_at: string | null;
}

interface DiscoveredDoc {
  id: string;
  exam_name: string;
  authority_name: string;
  archive_url: string;
  document_url: string;
  title: string;
  doc_type: 'question_paper' | 'answer_key' | 'notice' | 'unknown';
  exam_year: number | null;
  paper_label: string | null;
  exam_shift: string | null;
  access_status: 'accessible' | 'auth_required' | 'blocked_403' | 'unavailable';
  import_status: 'discovered' | 'queued' | 'processing' | 'imported' | 'failed' | 'skipped';
  reuse_status: string;
  storage_bucket: string | null;
  storage_path: string | null;
  total_pages: number;
  extracted_count: number;
  verified_count: number;
  duplicate_count: number;
  flagged_count: number;
  error_message: string | null;
  last_scanned_at: string;
  imported_at: string | null;
}

interface ImportJob {
  id: string;
  status: 'pending' | 'running' | 'paused' | 'completed' | 'completed_with_errors' | 'failed';
  total_docs: number;
  processed_docs: number;
  succeeded_docs: number;
  failed_docs: number;
  extracted_questions: number;
  verified_questions: number;
  duplicate_questions: number;
  pending_review_questions: number;
  current_doc_title: string | null;
  error_log_json: Array<{ doc_id: string; title: string; error: string }>;
  created_at: string;
  completed_at: string | null;
}

interface ImportReport {
  discovered_papers: number;
  processed_papers: number;
  extracted_questions: number;
  verified_questions: number;
  rejected_duplicates: number;
  pending_reviews: number;
  failed_imports: number;
  blocked_docs: number;
  by_exam: Array<{
    exam_name: string;
    discovered: number;
    processed: number;
    extracted: number;
    verified: number;
    duplicates: number;
    failed: number;
  }>;
}

interface PreviewQuestion {
  id: string;
  stem: string;
  question_type: string;
  subject_name: string | null;
  chapter_name: string | null;
  original_question_number: number | null;
  source_page_number: number | null;
  correct_option_label: string | null;
  explanation: string | null;
  detailed_solution: string | null;
  approval_status: string;
  practice_published: boolean;
  is_flagged: boolean;
  flag_reason: string | null;
  has_diagram: boolean;
  audit_status: string | null;
  answer_key_status: string | null;
  options: Array<{ id: string; label: string; text: string }>;
  assets: Array<{ id: string; url: string; caption: string | null }>;
}

interface Props {
  onNotify: (msg: string) => void;
  onOpenBank?: () => void;
}

const DOC_TYPE_LABELS: Record<string, string> = {
  question_paper: 'Question Paper',
  answer_key: 'Answer Key',
  notice: 'Notice / Manual',
  unknown: 'Document',
};

const ACCESS_BADGES: Record<string, { label: string; cls: string }> = {
  accessible: {
    label: 'Accessible',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
  },
  blocked_403: {
    label: 'Restricted (HTTP 403)',
    cls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
  },
  auth_required: {
    label: 'Login Required',
    cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800',
  },
  unavailable: {
    label: 'Unavailable',
    cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  unknown: {
    label: 'Not Scanned',
    cls: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
};

const IMPORT_BADGES: Record<string, string> = {
  discovered: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  queued: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300',
  processing: 'bg-violet-50 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300',
  imported: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
  failed: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300',
  skipped: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
};

export function OnlinePyqImporter({ onNotify, onOpenBank }: Props) {
  const [portals, setPortals] = useState<PortalItem[]>([]);
  const [aiVisionReady, setAiVisionReady] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [docs, setDocs] = useState<DiscoveredDoc[]>([]);
  const [totalDocs, setTotalDocs] = useState(0);
  const [facets, setFacets] = useState<{ exams: string[]; years: number[]; docTypes: string[] }>({
    exams: [],
    years: [],
    docTypes: [],
  });
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanningKey, setScanningKey] = useState<string | null>(null);
  const [startingJob, setStartingJob] = useState(false);

  // Filters
  const [examFilter, setExamFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState('all');
  const [docTypeFilter, setDocTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  // Selection
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Paste URL form
  const [pasteUrl, setPasteUrl] = useState('');
  const [pasteExam, setPasteExam] = useState('JEE Advanced');
  const [useVisionOcr, setUseVisionOcr] = useState(true);
  const [generateAiSolutions, setGenerateAiSolutions] = useState(false);
  const [importImmediately, setImportImmediately] = useState(true);
  const [submittingUrl, setSubmittingUrl] = useState(false);

  // Error log drawer
  const [showErrors, setShowErrors] = useState(false);

  // Preview modal
  const [previewDoc, setPreviewDoc] = useState<DiscoveredDoc | null>(null);
  const [previewQuestions, setPreviewQuestions] = useState<PreviewQuestion[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [publishingDocId, setPublishingDocId] = useState<string | null>(null);

  const pollTimerRef = useRef<number | null>(null);

  const loadMeta = useCallback(async () => {
    const [pRes, rRes, jRes] = await Promise.all([
      apiRequest<{ portals: PortalItem[]; ai_vision_ready: boolean }>('/api/online-pyq/portals'),
      apiRequest<ImportReport>('/api/online-pyq/report'),
      apiRequest<{ jobs: ImportJob[] }>('/api/online-pyq/jobs'),
    ]);
    setPortals(pRes.portals || []);
    setAiVisionReady(Boolean(pRes.ai_vision_ready));
    setReport(rRes);
    setJobs(jRes.jobs || []);
  }, []);

  const loadDiscovered = useCallback(async () => {
    const qs = new URLSearchParams();
    if (examFilter !== 'all') qs.set('exam', examFilter);
    if (yearFilter !== 'all') qs.set('year', yearFilter);
    if (docTypeFilter !== 'all') qs.set('docType', docTypeFilter);
    if (statusFilter !== 'all') qs.set('importStatus', statusFilter);
    if (search.trim()) qs.set('search', search.trim());
    qs.set('limit', '120');
    const res = await apiRequest<{
      total: number;
      facets: { exams: string[]; years: number[]; docTypes: string[] };
      items: DiscoveredDoc[];
    }>(`/api/online-pyq/discovered?${qs.toString()}`);
    setTotalDocs(res.total || 0);
    setFacets(res.facets || { exams: [], years: [], docTypes: [] });
    setDocs(res.items || []);
  }, [examFilter, yearFilter, docTypeFilter, statusFilter, search]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([loadMeta(), loadDiscovered()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load Online PYQ Importer data.');
    } finally {
      setLoading(false);
    }
  }, [loadMeta, loadDiscovered, onNotify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  // Poll active job every 2.5s while pending/running
  const activeJob = useMemo(
    () => jobs.find((j) => j.status === 'running' || j.status === 'pending') || jobs[0] || null,
    [jobs]
  );

  useEffect(() => {
    const shouldPoll = jobs.some((j) => j.status === 'running' || j.status === 'pending');
    if (shouldPoll) {
      pollTimerRef.current = window.setInterval(() => {
        loadMeta().catch(() => {});
        loadDiscovered().catch(() => {});
      }, 2500);
    }
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [jobs, loadMeta, loadDiscovered]);

  const handleScanPortals = async (portalKeys?: string[]) => {
    const tag = portalKeys && portalKeys.length === 1 ? portalKeys[0] : 'all';
    setScanningKey(tag);
    try {
      const res = await apiRequest<{
        results: Array<{ key: string; exam_name: string; ok: boolean; discoveredCount: number; message: string }>;
      }>('/api/online-pyq/scan', {
        method: 'POST',
        body: JSON.stringify(portalKeys ? { portalKeys } : {}),
      });
      const okCount = res.results.filter((r) => r.ok).length;
      const totalFound = res.results.reduce((acc, r) => acc + (r.discoveredCount || 0), 0);
      const restricted = res.results.filter((r) => !r.ok).map((r) => r.exam_name);
      if (restricted.length > 0 && res.results.length === 1) {
        onNotify(`${res.results[0].exam_name}: ${res.results[0].message}`);
      } else {
        onNotify(
          `Scanned ${res.results.length} portal(s): ${okCount} accessible, ${totalFound} PDF link(s) found.` +
            (restricted.length > 0 ? ` Restricted: ${restricted.join(', ')}.` : '')
        );
      }
      await Promise.all([loadMeta(), loadDiscovered()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Archive scan failed.');
    } finally {
      setScanningKey(null);
    }
  };

  const handlePasteUrlImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pasteUrl.trim();
    if (!trimmed.startsWith('https://')) {
      onNotify('Please enter a valid public HTTPS URL.');
      return;
    }
    setSubmittingUrl(true);
    try {
      const res = await apiRequest<{
        scan: { ok: boolean; discoveredCount: number; message: string };
        job: ImportJob | null;
      }>('/api/online-pyq/import-url', {
        method: 'POST',
        body: JSON.stringify({
          url: trimmed,
          examName: pasteExam,
          importImmediately,
          useVisionOcr,
          generateAiSolutions,
        }),
      });
      if (res.job) {
        onNotify('Direct PDF queued for automatic extraction. Track live progress below.');
        setPasteUrl('');
      } else {
        onNotify(res.scan.message);
        if (res.scan.ok) setPasteUrl('');
      }
      await Promise.all([loadMeta(), loadDiscovered()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'URL import failed.');
    } finally {
      setSubmittingUrl(false);
    }
  };

  const handleStartBatch = async (mode: 'selected' | 'all') => {
    if (mode === 'selected' && selectedIds.length === 0) return;
    setStartingJob(true);
    try {
      const body =
        mode === 'selected'
          ? { docIds: selectedIds, useVisionOcr, generateAiSolutions }
          : {
              importAllAccessible: true,
              exam: examFilter !== 'all' ? examFilter : undefined,
              year: yearFilter !== 'all' ? Number(yearFilter) : undefined,
              docType: docTypeFilter !== 'all' ? docTypeFilter : 'question_paper',
              useVisionOcr,
              generateAiSolutions,
            };
      await apiRequest<{ job: ImportJob }>('/api/online-pyq/jobs/start', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setSelectedIds([]);
      onNotify('Background import job started. Papers are being fetched directly into EduVista.');
      await Promise.all([loadMeta(), loadDiscovered()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not start import job.');
    } finally {
      setStartingJob(false);
    }
  };

  const handleJobAction = async (jobId: string, action: 'pause' | 'resume' | 'retry') => {
    try {
      await apiRequest(`/api/online-pyq/jobs/${jobId}/${action}`, { method: 'POST' });
      onNotify(
        action === 'pause'
          ? 'Pause requested. Job will stop cleanly after the current document.'
          : action === 'resume'
          ? 'Import job resumed.'
          : 'Retry job started for failed documents.'
      );
      await Promise.all([loadMeta(), loadDiscovered()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `Could not ${action} job.`);
    }
  };

  const openPreview = async (doc: DiscoveredDoc) => {
    setPreviewDoc(doc);
    setLoadingPreview(true);
    setPreviewQuestions([]);
    try {
      const res = await apiRequest<{ doc: DiscoveredDoc; questions: PreviewQuestion[] }>(
        `/api/online-pyq/docs/${doc.id}/preview`
      );
      setPreviewDoc(res.doc);
      setPreviewQuestions(res.questions || []);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load question preview.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handlePublishDoc = async (docId: string) => {
    setPublishingDocId(docId);
    try {
      const res = await apiRequest<{ published_count: number; skipped_count: number }>(
        `/api/online-pyq/docs/${docId}/publish`,
        { method: 'POST' }
      );
      onNotify(
        `Published ${res.published_count} verified question(s) to the Question Bank & Chapterwise Practice.` +
          (res.skipped_count > 0 ? ` ${res.skipped_count} flagged/unverified kept pending review.` : '')
      );
      await Promise.all([loadMeta(), loadDiscovered()]);
      if (previewDoc && previewDoc.id === docId) {
        await openPreview(previewDoc);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Publish failed.');
    } finally {
      setPublishingDocId(null);
    }
  };

  const accessibleVisibleIds = useMemo(
    () => docs.filter((d) => d.access_status === 'accessible').map((d) => d.id),
    [docs]
  );

  const toggleAllVisible = () => {
    const allSelected =
      accessibleVisibleIds.length > 0 && accessibleVisibleIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !accessibleVisibleIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...accessibleVisibleIds])));
    }
  };

  const toggleOne = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const jobPct = activeJob && activeJob.total_docs > 0
    ? Math.min(100, Math.round((activeJob.processed_docs / activeJob.total_docs) * 100))
    : 0;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-gradient-to-r from-[#101B3D] to-[#1E3A8A] text-white p-5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Globe className="h-5 w-5 text-blue-300" />
              <h2 className="font-display text-lg font-bold">Automatic Online PYQ Importer</h2>
            </div>
            <p className="text-xs text-blue-100/90 max-w-2xl">
              Discover and retrieve publicly accessible official question papers directly from exam authority portals into EduVista’s Question Bank — no manual downloads required. Extracted questions stay in Pending Review until you preview and publish them.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onOpenBank && (
              <button
                type="button"
                onClick={onOpenBank}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20"
              >
                <FileText className="h-3.5 w-3.5" /> Open Question Bank
              </button>
            )}
            <button
              type="button"
              onClick={() => handleScanPortals()}
              disabled={scanningKey !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white shadow hover:bg-blue-500 disabled:opacity-60"
            >
              {scanningKey === 'all' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Scan All Official Portals
            </button>
          </div>
        </div>
      </div>

      {/* Live Import Report KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        {[
          { label: 'Discovered Papers', value: report?.discovered_papers ?? 0, tone: 'text-slate-900 dark:text-white' },
          { label: 'Processed Papers', value: report?.processed_papers ?? 0, tone: 'text-[#2563EB]' },
          { label: 'Extracted Questions', value: report?.extracted_questions ?? 0, tone: 'text-[#7C3AED]' },
          { label: 'Verified Questions', value: report?.verified_questions ?? 0, tone: 'text-emerald-600' },
          { label: 'Rejected Duplicates', value: report?.rejected_duplicates ?? 0, tone: 'text-slate-600 dark:text-slate-300' },
          { label: 'Pending Reviews', value: report?.pending_reviews ?? 0, tone: 'text-amber-600' },
          { label: 'Failed Imports', value: report?.failed_imports ?? 0, tone: 'text-rose-600' },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-3.5"
          >
            <div className="text-[11px] font-medium text-slate-500 leading-tight">{kpi.label}</div>
            <div className={`mt-1 font-display text-xl font-bold tabular-nums ${kpi.tone}`}>{kpi.value}</div>
          </div>
        ))}
      </div>

      {/* 4 Official Source Portal Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {portals.map((p) => {
          const badge = ACCESS_BADGES[p.last_access_status] || ACCESS_BADGES.unknown;
          const isRestricted = p.last_access_status === 'blocked_403' || p.last_access_status === 'auth_required';
          return (
            <div
              key={p.key}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                      {p.exam_name}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">{p.authority_name}</div>
                  </div>
                  <span className={`shrink-0 inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                    {isRestricted && <Lock className="h-2.5 w-2.5" />}
                    {badge.label}
                  </span>
                </div>

                <a
                  href={p.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-[#2563EB] hover:underline break-all"
                >
                  {p.url} <ExternalLink className="h-3 w-3 shrink-0" />
                </a>

                <div className="grid grid-cols-3 gap-1.5 pt-1 text-center">
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 py-1.5">
                    <div className="text-[10px] text-slate-500">Found</div>
                    <div className="text-xs font-bold tabular-nums">{p.discovered_count}</div>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 py-1.5">
                    <div className="text-[10px] text-slate-500">Papers</div>
                    <div className="text-xs font-bold tabular-nums text-[#2563EB]">{p.question_paper_count}</div>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 py-1.5">
                    <div className="text-[10px] text-slate-500">Imported</div>
                    <div className="text-xs font-bold tabular-nums text-emerald-600">{p.imported_count}</div>
                  </div>
                </div>

                {p.last_message && (
                  <p className={`text-[11px] leading-snug ${isRestricted ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500'}`}>
                    {p.last_message}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleScanPortals([p.key])}
                disabled={scanningKey !== null}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-[#2563EB] hover:text-[#2563EB] disabled:opacity-60"
              >
                {scanningKey === p.key ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileSearch className="h-3.5 w-3.5" />
                )}
                Scan Archive
              </button>
            </div>
          );
        })}
      </div>

      {/* Compliance Notice */}
      <div className="rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/25 px-4 py-2.5 flex items-start gap-2.5 text-[11px] text-blue-900 dark:text-blue-200">
        <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-[#2563EB]" />
        <span>
          EduVista retrieves only publicly accessible HTTPS official documents. It never bypasses logins, CAPTCHAs, candidate response portals, or anti-bot restrictions (such as HTTP 403 responses from NTA). For restricted portals, download officially permitted PDFs manually and upload them in PDF Import History.
        </span>
      </div>

      {/* Paste Official URL + Extraction Settings */}
      <form
        onSubmit={handlePasteUrlImport}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-[#2563EB]" />
            <h3 className="font-display text-sm font-bold">Paste Official PDF or Archive URL</h3>
          </div>
          <span className="text-[11px] text-slate-500">
            Vision OCR: {aiVisionReady ? 'Available' : 'Not configured'}
          </span>
        </div>

        <div className="flex flex-col md:flex-row gap-2">
          <input
            type="url"
            required
            value={pasteUrl}
            onChange={(e) => setPasteUrl(e.target.value)}
            placeholder="https://jeeadv.ac.in/past_qps/2023_1.pdf or an official HTTPS archive page"
            className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs outline-none focus:border-[#2563EB]"
          />
          <select
            value={pasteExam}
            onChange={(e) => setPasteExam(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 text-xs outline-none focus:border-[#2563EB]"
          >
            <option value="JEE Advanced">JEE Advanced</option>
            <option value="JEE Main">JEE Main</option>
            <option value="NEET UG">NEET UG</option>
            <option value="MHT-CET">MHT-CET</option>
          </select>
          <button
            type="submit"
            disabled={submittingUrl}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-60"
          >
            {submittingUrl ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
            Fetch & Add
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 dark:text-slate-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={useVisionOcr}
              onChange={(e) => setUseVisionOcr(e.target.checked)}
              className="rounded border-slate-300 text-[#2563EB]"
            />
            <span>Use Vision OCR fallback for scanned PDFs</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={generateAiSolutions}
              onChange={(e) => setGenerateAiSolutions(e.target.checked)}
              className="rounded border-slate-300 text-[#7C3AED]"
            />
            <Sparkles className="h-3 w-3 text-[#7C3AED]" />
            <span>Generate detailed solutions (capped per paper)</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={importImmediately}
              onChange={(e) => setImportImmediately(e.target.checked)}
              className="rounded border-slate-300 text-[#2563EB]"
            />
            <span>Import immediately for direct PDF links</span>
          </label>
        </div>
      </form>

      {/* Active / Latest Background Import Job */}
      {activeJob && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {(activeJob.status === 'running' || activeJob.status === 'pending') && (
                <Loader2 className="h-4 w-4 animate-spin text-[#2563EB] shrink-0" />
              )}
              {activeJob.status === 'completed' && <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />}
              {(activeJob.status === 'failed' || activeJob.status === 'completed_with_errors') && (
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              )}
              {activeJob.status === 'paused' && <Pause className="h-4 w-4 text-amber-600 shrink-0" />}
              <div className="min-w-0">
                <div className="text-xs font-bold capitalize">
                  Import Job: {activeJob.status.replace(/_/g, ' ')} ({activeJob.processed_docs}/{activeJob.total_docs} papers)
                </div>
                {activeJob.current_doc_title && (
                  <div className="text-[11px] text-slate-500 truncate">Processing: {activeJob.current_doc_title}</div>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(activeJob.status === 'running' || activeJob.status === 'pending') && (
                <button
                  type="button"
                  onClick={() => handleJobAction(activeJob.id, 'pause')}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                >
                  <Pause className="h-3.5 w-3.5" /> Pause
                </button>
              )}
              {activeJob.status === 'paused' && (
                <button
                  type="button"
                  onClick={() => handleJobAction(activeJob.id, 'resume')}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  <Play className="h-3.5 w-3.5" /> Resume
                </button>
              )}
              {activeJob.failed_docs > 0 && (
                <button
                  type="button"
                  onClick={() => handleJobAction(activeJob.id, 'retry')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:border-[#2563EB]"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Retry Failed ({activeJob.failed_docs})
                </button>
              )}
            </div>
          </div>

          <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#2563EB] to-[#7C3AED] transition-all duration-300"
              style={{ width: `${jobPct}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
            <span>Succeeded: <strong className="text-emerald-600">{activeJob.succeeded_docs}</strong></span>
            <span>Failed: <strong className="text-rose-600">{activeJob.failed_docs}</strong></span>
            <span>Extracted: <strong className="text-[#7C3AED]">{activeJob.extracted_questions}</strong></span>
            <span>Verified: <strong className="text-emerald-600">{activeJob.verified_questions}</strong></span>
            <span>Duplicates Skipped: <strong>{activeJob.duplicate_questions}</strong></span>
            <span>Pending Review: <strong className="text-amber-600">{activeJob.pending_review_questions}</strong></span>
          </div>

          {Array.isArray(activeJob.error_log_json) && activeJob.error_log_json.length > 0 && (
            <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowErrors((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 hover:underline"
              >
                {showErrors ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                {showErrors ? 'Hide Error Report' : `View Error Report (${activeJob.error_log_json.length})`}
              </button>
              {showErrors && (
                <ul className="mt-2 space-y-1 max-h-40 overflow-y-auto text-[11px] text-slate-600 dark:text-slate-300">
                  {activeJob.error_log_json.map((e, i) => (
                    <li key={`${e.doc_id}-${i}`} className="rounded bg-rose-50/60 dark:bg-rose-950/20 px-2.5 py-1.5">
                      <span className="font-semibold text-slate-900 dark:text-white">{e.title}:</span> {e.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {/* Discovered Papers Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-bold">
              Discovered Official Documents ({totalDocs})
            </h3>
            <p className="text-[11px] text-slate-500">
              Select years/shifts below and import directly into EduVista’s Question Bank for preview & publication.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleStartBatch('selected')}
              disabled={selectedIds.length === 0 || startingJob}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {startingJob ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
              Import Selected ({selectedIds.length})
            </button>
            <button
              type="button"
              onClick={() => handleStartBatch('all')}
              disabled={startingJob || totalDocs === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-3.5 py-2 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50"
            >
              Import All Accessible Papers
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-xs">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title or URL..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent pl-8 pr-2.5 py-1.5 outline-none focus:border-[#2563EB]"
            />
          </div>
          <select
            value={examFilter}
            onChange={(e) => setExamFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-1.5"
          >
            <option value="all">All Exams</option>
            {facets.exams.map((ex) => (
              <option key={ex} value={ex}>{ex}</option>
            ))}
          </select>
          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-1.5"
          >
            <option value="all">All Years</option>
            {facets.years.map((yr) => (
              <option key={yr} value={String(yr)}>{yr}</option>
            ))}
          </select>
          <select
            value={docTypeFilter}
            onChange={(e) => setDocTypeFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-1.5"
          >
            <option value="all">All Types</option>
            <option value="question_paper">Question Papers</option>
            <option value="answer_key">Answer Keys</option>
            <option value="notice">Notices / Manuals</option>
            <option value="unknown">Other Documents</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-1.5"
          >
            <option value="all">All Statuses</option>
            <option value="discovered">Discovered</option>
            <option value="queued">Queued</option>
            <option value="processing">Processing</option>
            <option value="imported">Imported</option>
            <option value="failed">Failed</option>
          </select>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-10 gap-2 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading discovered documents...
          </div>
        ) : docs.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 space-y-2">
            <Globe className="h-8 w-8 mx-auto text-slate-300 dark:text-slate-600" />
            <div className="font-semibold text-slate-700 dark:text-slate-300">No discovered papers match your filter yet</div>
            <p>Click “Scan All Official Portals” above or paste a direct public HTTPS PDF URL to start importing.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                <tr>
                  <th className="py-2 pr-2 w-8">
                    <input
                      type="checkbox"
                      checked={
                        accessibleVisibleIds.length > 0 &&
                        accessibleVisibleIds.every((id) => selectedIds.includes(id))
                      }
                      onChange={toggleAllVisible}
                      title="Select all accessible"
                      className="rounded border-slate-300 text-[#2563EB]"
                    />
                  </th>
                  <th className="py-2 pr-3">Document / Source</th>
                  <th className="py-2 pr-3">Exam</th>
                  <th className="py-2 pr-3">Year / Shift</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3 text-right">Q / Ver / Dup</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {docs.map((d) => {
                  const canSelect = d.access_status === 'accessible';
                  const importCls = IMPORT_BADGES[d.import_status] || IMPORT_BADGES.discovered;
                  return (
                    <tr key={d.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                      <td className="py-2.5 pr-2">
                        <input
                          type="checkbox"
                          disabled={!canSelect}
                          checked={selectedIds.includes(d.id)}
                          onChange={() => toggleOne(d.id)}
                          className="rounded border-slate-300 text-[#2563EB] disabled:opacity-40"
                        />
                      </td>
                      <td className="py-2.5 pr-3 max-w-xs">
                        <div className="font-semibold text-slate-900 dark:text-white truncate">{d.title}</div>
                        <a
                          href={d.document_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[10px] text-[#2563EB] hover:underline inline-flex items-center gap-0.5 truncate max-w-full"
                        >
                          {d.authority_name} <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                        </a>
                        {d.error_message && (
                          <div className="text-[10px] text-rose-600 line-clamp-2 mt-0.5">{d.error_message}</div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">{d.exam_name}</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap tabular-nums">
                        {d.exam_year || '—'}
                        {d.paper_label ? ` · ${d.paper_label}` : ''}
                        {d.exam_shift ? ` · ${d.exam_shift}` : ''}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap text-[11px] text-slate-600 dark:text-slate-300">
                        {DOC_TYPE_LABELS[d.doc_type] || d.doc_type}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold capitalize ${importCls}`}>
                          {d.import_status}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-right whitespace-nowrap tabular-nums text-[11px]">
                        {d.import_status === 'imported' ? (
                          <>
                            <span className="font-semibold text-[#7C3AED]">{d.extracted_count}</span>
                            {' / '}
                            <span className="text-emerald-600">{d.verified_count}</span>
                            {' / '}
                            <span className="text-slate-500">{d.duplicate_count}</span>
                          </>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {d.import_status === 'imported' && (
                            <button
                              type="button"
                              onClick={() => openPreview(d)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold hover:border-[#2563EB] hover:text-[#2563EB]"
                            >
                              <Eye className="h-3 w-3" /> Preview
                            </button>
                          )}
                          {canSelect && d.import_status !== 'processing' && d.import_status !== 'queued' && (
                            <button
                              type="button"
                              onClick={async () => {
                                setStartingJob(true);
                                try {
                                  await apiRequest('/api/online-pyq/jobs/start', {
                                    method: 'POST',
                                    body: JSON.stringify({ docIds: [d.id], useVisionOcr, generateAiSolutions }),
                                  });
                                  onNotify(`Queued "${d.title}" for automatic import.`);
                                  await Promise.all([loadMeta(), loadDiscovered()]);
                                } catch (err) {
                                  onNotify(err instanceof Error ? err.message : 'Failed to queue paper.');
                                } finally {
                                  setStartingJob(false);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded bg-[#2563EB]/10 text-[#2563EB] px-2 py-1 text-[11px] font-semibold hover:bg-[#2563EB]/20"
                            >
                              <CloudDownload className="h-3 w-3" />
                              {d.import_status === 'imported' ? 'Re-import' : d.import_status === 'failed' ? 'Retry' : 'Import'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Preview & Publish Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-4xl max-h-[88vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] shadow-2xl overflow-hidden">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold truncate">{previewDoc.title}</h3>
                <p className="text-[11px] text-slate-500">
                  {previewDoc.exam_name}
                  {previewDoc.exam_year ? ` · ${previewDoc.exam_year}` : ''} · {previewDoc.authority_name} ·{' '}
                  {previewQuestions.length} extracted question(s)
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handlePublishDoc(previewDoc.id)}
                  disabled={publishingDocId === previewDoc.id || previewQuestions.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {publishingDocId === previewDoc.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  Publish Verified Questions
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {loadingPreview ? (
                <div className="flex items-center justify-center py-12 gap-2 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading extracted questions...
                </div>
              ) : previewQuestions.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  No questions are linked to this document in the Question Bank.
                </div>
              ) : (
                previewQuestions.map((q, idx) => (
                  <div
                    key={q.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-slate-500">
                        Q{q.original_question_number ?? idx + 1} · {q.subject_name || 'General'} · {q.chapter_name || 'General'}
                        {q.source_page_number ? ` · Page ${q.source_page_number}` : ''}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {q.practice_published ? (
                          <span className="rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 px-2 py-0.5 text-[10px] font-semibold">
                            Published
                          </span>
                        ) : q.is_flagged ? (
                          <span className="rounded bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 px-2 py-0.5 text-[10px] font-semibold">
                            Needs Review
                          </span>
                        ) : (
                          <span className="rounded bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 px-2 py-0.5 text-[10px] font-semibold">
                            Ready to Publish
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-slate-900 dark:text-white whitespace-pre-wrap leading-relaxed">{q.stem}</div>

                    {q.assets && q.assets.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {q.assets.map((a) => (
                          <SecureAssetImage
                            key={a.id}
                            url={a.url}
                            alt={a.caption || 'Question diagram'}
                            thumbClassName="max-h-40 w-auto rounded border border-slate-200 dark:border-slate-700 object-contain bg-white"
                          />
                        ))}
                      </div>
                    )}

                    {q.options.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {q.options.map((o) => {
                          const isCorrect = q.correct_option_label === o.label;
                          return (
                            <div
                              key={o.id}
                              className={`rounded-lg border px-2.5 py-1.5 ${
                                isCorrect
                                  ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200 font-semibold'
                                  : 'border-slate-200 dark:border-slate-800'
                              }`}
                            >
                              <span className="font-bold mr-1.5">{o.label}.</span>
                              {o.text}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {q.flag_reason && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/25 rounded px-2.5 py-1.5">
                        Review note: {q.flag_reason}
                      </div>
                    )}

                    {(q.detailed_solution || q.explanation) && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-2">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">Solution: </span>
                        {q.detailed_solution || q.explanation}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
