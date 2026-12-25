import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileWarning,
  ImageOff,
  Loader2,
  MessageSquareWarning,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';

interface QualityMetrics {
  total_imported: number;
  successfully_extracted: number;
  verified: number;
  requiring_review: number;
  missing_answers: number;
  missing_explanations: number;
  duplicates: number;
  diagram_errors: number;
  published: number;
}

interface QualityFacets {
  institutes: Array<{ id: string; name: string }>;
  exams: string[];
  subjects: Array<{ id: string; name: string }>;
  chapters: Array<{ id: string; name: string; subject_id: string }>;
}

interface QualityQuestionItem {
  id: string;
  stem: string;
  exam_name: string | null;
  subject_name: string | null;
  chapter_name: string | null;
  approval_status: string;
  practice_published: boolean;
  is_flagged: boolean;
  flag_reason: string | null;
  quality_score: number;
  quality_status: 'verified' | 'needs_review';
  issues: string[];
  warnings: string[];
  missing_answer: boolean;
  missing_explanation: boolean;
  diagram_error: boolean;
  asset_count: number;
}

interface Props {
  onNotify: (msg: string) => void;
  onOpenBank?: () => void;
}

export function QuestionQualityDashboard({ onNotify, onOpenBank }: Props) {
  const [instituteId, setInstituteId] = useState('all');
  const [examType, setExamType] = useState('all');
  const [subjectId, setSubjectId] = useState('all');
  const [chapterId, setChapterId] = useState('all');
  const [verificationStatus, setVerificationStatus] = useState('all');

  const [metrics, setMetrics] = useState<QualityMetrics | null>(null);
  const [facets, setFacets] = useState<QualityFacets>({
    institutes: [],
    exams: [],
    subjects: [],
    chapters: [],
  });
  const [items, setItems] = useState<QualityQuestionItem[]>([]);
  const [loading, setLoading] = useState(true);

  const loadQuality = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (instituteId !== 'all') qs.set('instituteId', instituteId);
      if (examType !== 'all') qs.set('examType', examType);
      if (subjectId !== 'all') qs.set('subjectId', subjectId);
      if (chapterId !== 'all') qs.set('chapterId', chapterId);
      if (verificationStatus !== 'all') qs.set('verificationStatus', verificationStatus);
      const data = await apiRequest<{
        metrics: QualityMetrics;
        facets: QualityFacets;
        items: QualityQuestionItem[];
      }>(`/api/question-bank/quality-summary?${qs.toString()}`);
      setMetrics(data.metrics);
      setFacets(data.facets);
      setItems(data.items);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load question quality summary.');
    } finally {
      setLoading(false);
    }
  }, [instituteId, examType, subjectId, chapterId, verificationStatus, onNotify]);

  useEffect(() => {
    loadQuality();
  }, [loadQuality]);

  const visibleChapters =
    subjectId === 'all' ? facets.chapters : facets.chapters.filter((c) => c.subject_id === subjectId);

  const cards = [
    {
      label: 'Total Imported',
      value: metrics?.total_imported ?? '—',
      tone: 'text-[#101B3D] dark:text-white',
      icon: Sparkles,
      filter: 'all',
    },
    {
      label: 'Successfully Extracted',
      value: metrics?.successfully_extracted ?? '—',
      tone: 'text-[#2563EB]',
      icon: CheckCircle2,
      filter: 'all',
    },
    {
      label: 'Verified',
      value: metrics?.verified ?? '—',
      tone: 'text-emerald-600 dark:text-emerald-400',
      icon: ShieldCheck,
      filter: 'verified',
    },
    {
      label: 'Requiring Review',
      value: metrics?.requiring_review ?? '—',
      tone: 'text-amber-600 dark:text-amber-400',
      icon: ShieldAlert,
      filter: 'requiring_review',
    },
    {
      label: 'Missing Answers',
      value: metrics?.missing_answers ?? '—',
      tone: 'text-rose-600 dark:text-rose-400',
      icon: FileWarning,
      filter: 'missing_answers',
    },
    {
      label: 'Missing Explanations',
      value: metrics?.missing_explanations ?? '—',
      tone: 'text-orange-600 dark:text-orange-400',
      icon: MessageSquareWarning,
      filter: 'missing_explanations',
    },
    {
      label: 'Duplicates',
      value: metrics?.duplicates ?? '—',
      tone: 'text-[#7C3AED]',
      icon: Copy,
      filter: 'all',
    },
    {
      label: 'Diagram Errors',
      value: metrics?.diagram_errors ?? '—',
      tone: 'text-rose-600 dark:text-rose-400',
      icon: ImageOff,
      filter: 'diagram_errors',
    },
    {
      label: 'Published',
      value: metrics?.published ?? '—',
      tone: 'text-teal-600 dark:text-teal-400',
      icon: CheckCircle2,
      filter: 'published',
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-[#101B3D] dark:text-white">
            Question Bank Quality Dashboard
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Audit extracted questions for missing answer keys, missing explanations, diagram issues, and duplicates. Only verified questions can be published.
          </p>
        </div>
        <button
          type="button"
          onClick={loadQuality}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 self-start"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Audit
        </button>
      </div>

      {/* 9 KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-3">
        {cards.map((c) => {
          const Icon = c.icon;
          const active = c.filter !== 'all' && verificationStatus === c.filter;
          return (
            <button
              key={c.label}
              type="button"
              onClick={() => setVerificationStatus(c.filter)}
              className={`text-left rounded-xl border p-3 transition bg-white dark:bg-[#0E1733] ${
                active
                  ? 'border-[#2563EB] ring-1 ring-[#2563EB]/30'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-medium text-slate-500 leading-tight">{c.label}</span>
                <Icon className={`h-3.5 w-3.5 shrink-0 ${c.tone}`} />
              </div>
              <div className={`mt-2 font-display text-xl font-bold tabular-nums ${c.tone}`}>{c.value}</div>
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
        <label className="space-y-1 text-xs">
          <span className="font-medium text-slate-500">Institute</span>
          <select
            value={instituteId}
            onChange={(e) => setInstituteId(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs"
          >
            <option value="all">All Assigned Institutes</option>
            {facets.institutes.map((inst) => (
              <option key={inst.id} value={inst.id}>
                {inst.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs">
          <span className="font-medium text-slate-500">Exam Type</span>
          <select
            value={examType}
            onChange={(e) => setExamType(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs"
          >
            <option value="all">All Exam Types</option>
            {facets.exams.map((ex) => (
              <option key={ex} value={ex}>
                {ex}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs">
          <span className="font-medium text-slate-500">Subject</span>
          <select
            value={subjectId}
            onChange={(e) => {
              setSubjectId(e.target.value);
              setChapterId('all');
            }}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs"
          >
            <option value="all">All Subjects</option>
            {facets.subjects.map((sub) => (
              <option key={sub.id} value={sub.id}>
                {sub.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs">
          <span className="font-medium text-slate-500">Chapter</span>
          <select
            value={chapterId}
            onChange={(e) => setChapterId(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs"
          >
            <option value="all">All Chapters</option>
            {visibleChapters.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-xs">
          <span className="font-medium text-slate-500">Verification Status</span>
          <select
            value={verificationStatus}
            onChange={(e) => setVerificationStatus(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-2 text-xs"
          >
            <option value="all">All Questions</option>
            <option value="requiring_review">Requiring Review</option>
            <option value="verified">Verified</option>
            <option value="published">Published</option>
            <option value="missing_answers">Missing Answers</option>
            <option value="missing_explanations">Missing Explanations</option>
            <option value="diagram_errors">Diagram Errors</option>
            <option value="rejected">Rejected</option>
          </select>
        </label>
      </div>

      {/* Audit List */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-4 py-3">
          <h3 className="text-sm font-semibold text-[#101B3D] dark:text-white">
            Question Verification Queue ({items.length} shown)
          </h3>
          {onOpenBank && (
            <button
              type="button"
              onClick={onOpenBank}
              className="text-xs font-semibold text-[#2563EB] hover:underline"
            >
              Open Question Bank Editor
            </button>
          )}
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Running quality checks...
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title="No questions match the current filter"
            description="Adjust filters above or inspect another verification category."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4">Question & Classification</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Score</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Status</th>
                  <th className="py-2.5 px-4">Issues & Warnings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((item) => (
                  <tr key={item.id} className="align-top hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-4 max-w-md">
                      <p className="font-medium text-[#101B3D] dark:text-white line-clamp-2">{item.stem}</p>
                      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                        <span>{item.exam_name || 'General'}</span>
                        <span>·</span>
                        <span>{item.subject_name || 'Unassigned Subject'}</span>
                        <span>·</span>
                        <span>{item.chapter_name || 'Unassigned Chapter'}</span>
                      </div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap font-mono tabular-nums">
                      <span
                        className={`font-semibold ${
                          item.quality_score >= 85
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : item.quality_score >= 60
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {item.quality_score}%
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold capitalize ${
                          item.approval_status === 'approved' && !item.is_flagged
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                            : item.approval_status === 'rejected'
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                            : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                        }`}
                      >
                        {item.approval_status === 'pending_review' || item.is_flagged
                          ? 'Needs Review'
                          : item.approval_status}
                      </span>
                    </td>
                    <td className="py-3 px-4 space-y-1">
                      {item.issues.length === 0 && item.warnings.length === 0 && !item.flag_reason ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Clean
                        </span>
                      ) : (
                        <>
                          {item.issues.map((iss, i) => (
                            <div key={`i-${i}`} className="flex items-start gap-1.5 text-rose-600 dark:text-rose-400">
                              <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                              <span>{iss}</span>
                            </div>
                          ))}
                          {item.warnings.map((w, i) => (
                            <div key={`w-${i}`} className="flex items-start gap-1.5 text-amber-600 dark:text-amber-400">
                              <MessageSquareWarning className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                              <span>{w}</span>
                            </div>
                          ))}
                          {item.flag_reason && item.issues.length === 0 && (
                            <div className="text-slate-500 dark:text-slate-400">{item.flag_reason}</div>
                          )}
                        </>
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
  );
}
