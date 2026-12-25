import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Database,
  Edit3,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Plus,
  Rocket,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { Batch, Course, Institute } from '../../types/erp';
import { useAuth } from '../../app/AuthContext';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';
import { QUESTION_TYPE_LABELS } from '../ai-quiz/types';
import { SecureAssetImage } from './SecureAssetImage';
import { BulkPublishChapterwiseModal } from './BulkPublishChapterwiseModal';

export interface QuestionAssetDTO {
  id: string;
  question_id: string;
  option_id: string | null;
  original_filename: string;
  mime_type: string;
  asset_type: string;
  caption: string | null;
  page_number?: number | null;
  display_order: number;
  url: string;
}

export interface CentralBankQuestion {
  id: string;
  question_code: string | null;
  stem: string;
  question_type: string;
  difficulty: 'easy' | 'medium' | 'hard';
  marks: number;
  negative_marks: number;
  explanation: string;
  correct_answer_text: string | null;
  correct_option_label: string | null;
  exam_name: string | null;
  subject_id?: string | null;
  subject_name: string | null;
  standard: string | null;
  chapter_name: string | null;
  topic: string | null;
  source_method: string;
  source_pdf_filename?: string | null;
  has_diagram: boolean;
  diagram_count: number;
  is_flagged: boolean;
  flag_reason: string | null;
  approval_status: string;
  practice_published?: boolean;
  is_archived: boolean;
  exam_usage_count: number;
  options: Array<{ id: string; label: string; text: string; is_correct: boolean; assets: QuestionAssetDTO[] }>;
  assets: QuestionAssetDTO[];
}

interface BankSummary {
  total_questions: number;
  verified_questions: number;
  pending_review_questions: number;
  flagged_questions: number;
  with_diagrams: number;
  text_only: number;
  archived_questions: number;
  imported_pdfs: number;
  facets: { exams: string[]; subjects: string[]; chapters: string[]; standards: string[] };
}

interface Props {
  onNotify: (msg: string) => void;
  institutes?: Institute[];
  courses?: Course[];
  batches?: Batch[];
  onOpenOnlineImporter?: () => void;
}

const QUESTION_TYPES = [
  'single_mcq',
  'multi_mcq',
  'true_false',
  'numerical',
  'fill_blank',
  'assertion_reason',
  'descriptive',
] as const;

export function QuestionBankManager({
  onNotify,
  institutes = [],
  courses = [],
  batches = [],
  onOpenOnlineImporter,
}: Props) {
  const { user } = useAuth();
  const canBulkPublish = user?.role === 'superadmin' || user?.role === 'owner';
  const [bulkPublishOpen, setBulkPublishOpen] = useState(false);

  const [summary, setSummary] = useState<BankSummary | null>(null);
  const [items, setItems] = useState<CentralBankQuestion[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  // Filters
  const [search, setSearch] = useState('');
  const [examFilter, setExamFilter] = useState('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [chapterFilter, setChapterFilter] = useState('all');
  const [difficultyFilter, setDifficultyFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [diagramFilter, setDiagramFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showArchived, setShowArchived] = useState(false);

  // Bulk selection
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busyBulk, setBusyBulk] = useState(false);

  // Create / Edit modal
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editing, setEditing] = useState<CentralBankQuestion | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingAsset, setUploadingAsset] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  const [stem, setStem] = useState('');
  const [qType, setQType] = useState<string>('single_mcq');
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [marks, setMarks] = useState(1);
  const [negMarks, setNegMarks] = useState(0);
  const [examName, setExamName] = useState('MHT-CET');
  const [subjectName, setSubjectName] = useState('Physics');
  const [standard, setStandard] = useState('12');
  const [chapterName, setChapterName] = useState('');
  const [topic, setTopic] = useState('');
  const [explanation, setExplanation] = useState('');
  const [correctText, setCorrectText] = useState('');
  const [approvalStatus, setApprovalStatus] = useState<'draft' | 'pending_review' | 'approved'>('pending_review');
  const [practicePublished, setPracticePublished] = useState(true);
  const [options, setOptions] = useState<Array<{ id?: string; label: string; text: string; is_correct: boolean }>>([
    { label: 'A', text: '', is_correct: true },
    { label: 'B', text: '', is_correct: false },
    { label: 'C', text: '', is_correct: false },
    { label: 'D', text: '', is_correct: false },
  ]);

  // Delete dependency dialog
  const [deleteTarget, setDeleteTarget] = useState<CentralBankQuestion | null>(null);
  const [deleteError, setDeleteError] = useState<{ message: string; exams: Array<{ id: string; title: string }> } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (examFilter !== 'all') qs.set('examName', examFilter);
      if (subjectFilter !== 'all') qs.set('subjectName', subjectFilter);
      if (chapterFilter !== 'all') qs.set('chapterName', chapterFilter);
      if (difficultyFilter !== 'all') qs.set('difficulty', difficultyFilter);
      if (typeFilter !== 'all') qs.set('questionType', typeFilter);
      if (diagramFilter !== 'all') qs.set('diagramFilter', diagramFilter);
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (showArchived) qs.set('showArchived', 'true');
      qs.set('limit', '60');

      const [sumRes, qRes] = await Promise.all([
        apiRequest<BankSummary>('/api/question-bank/v2/summary'),
        apiRequest<{ total: number; items: CentralBankQuestion[] }>(`/api/question-bank/v2/questions?${qs.toString()}`),
      ]);
      setSummary(sumRes);
      setItems(qRes.items);
      setTotal(qRes.total);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load Central Question Bank.');
    } finally {
      setLoading(false);
    }
  }, [search, examFilter, subjectFilter, chapterFilter, difficultyFilter, typeFilter, diagramFilter, statusFilter, showArchived, onNotify]);

  useEffect(() => {
    const t = setTimeout(loadData, 150);
    return () => clearTimeout(t);
  }, [loadData]);

  const openCreate = () => {
    setModalMode('create');
    setEditing(null);
    setFormErr(null);
    setStem('');
    setQType('single_mcq');
    setDifficulty('medium');
    setMarks(1);
    setNegMarks(0);
    setExamName(examFilter !== 'all' ? examFilter : 'MHT-CET');
    setSubjectName(subjectFilter !== 'all' ? subjectFilter : 'Physics');
    setStandard('12');
    setChapterName('');
    setTopic('');
    setExplanation('');
    setCorrectText('');
    setApprovalStatus('pending_review');
    setPracticePublished(true);
    setOptions([
      { label: 'A', text: '', is_correct: true },
      { label: 'B', text: '', is_correct: false },
      { label: 'C', text: '', is_correct: false },
      { label: 'D', text: '', is_correct: false },
    ]);
  };

  const openEdit = (q: CentralBankQuestion) => {
    setModalMode('edit');
    setEditing(q);
    setFormErr(null);
    setStem(q.stem);
    setQType(q.question_type || 'single_mcq');
    setDifficulty((q.difficulty as 'easy' | 'medium' | 'hard') || 'medium');
    setMarks(Number(q.marks || 1));
    setNegMarks(Number(q.negative_marks || 0));
    setExamName(q.exam_name || 'MHT-CET');
    setSubjectName(q.subject_name || 'Physics');
    setStandard(q.standard || '12');
    setChapterName(q.chapter_name || '');
    setTopic(q.topic || '');
    setExplanation(q.explanation || '');
    setCorrectText(q.correct_answer_text || '');
    setApprovalStatus(q.approval_status === 'approved' ? 'approved' : q.approval_status === 'draft' ? 'draft' : 'pending_review');
    setPracticePublished(q.practice_published !== false);
    setOptions(
      q.options.length > 0
        ? q.options.map((o) => ({ id: o.id, label: o.label, text: o.text, is_correct: o.is_correct }))
        : [
            { label: 'A', text: '', is_correct: true },
            { label: 'B', text: '', is_correct: false },
            { label: 'C', text: '', is_correct: false },
            { label: 'D', text: '', is_correct: false },
          ]
    );
  };

  const needsOptions =
    qType === 'single_mcq' || qType === 'multi_mcq' || qType === 'true_false' || qType === 'assertion_reason';

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErr(null);
    setSaving(true);
    try {
      const payload = {
        stem,
        question_type: qType,
        difficulty,
        marks: Number(marks),
        negative_marks: Number(negMarks),
        exam_name: examName,
        subject_name: subjectName,
        standard,
        chapter_name: chapterName.trim() || null,
        topic: topic.trim() || null,
        explanation: explanation.trim(),
        correct_answer_text: needsOptions ? null : correctText.trim() || null,
        approval_status: approvalStatus,
        practice_published: approvalStatus === 'approved' ? practicePublished : false,
        options: needsOptions
          ? options.filter((o) => o.text.trim().length > 0)
          : [],
      };
      if (modalMode === 'create') {
        const res = await apiRequest<{ id: string; question_code: string }>('/api/question-bank/questions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify(`Question ${res.question_code} saved directly to the Central Question Bank.`);
      } else if (editing) {
        await apiRequest(`/api/question-bank/v2/questions/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        onNotify('Question updated in Central Question Bank.');
      }
      setModalMode(null);
      setEditing(null);
      loadData();
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : 'Unable to save question.');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadDiagram = async (file: File, optionId?: string) => {
    if (!editing) return;
    setUploadingAsset(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (optionId) fd.append('option_id', optionId);
      fd.append('asset_type', optionId ? 'option_image' : 'diagram');
      const res = await apiRequest<{ asset: QuestionAssetDTO }>(`/api/question-bank/questions/${editing.id}/assets`, {
        method: 'POST',
        body: fd,
      });
      setEditing((prev) => {
        if (!prev) return prev;
        if (optionId) {
          return {
            ...prev,
            has_diagram: true,
            diagram_count: prev.diagram_count + 1,
            options: prev.options.map((o) => (o.id === optionId ? { ...o, assets: [...(o.assets || []), res.asset] } : o)),
          };
        }
        return {
          ...prev,
          has_diagram: true,
          diagram_count: prev.diagram_count + 1,
          assets: [...(prev.assets || []), res.asset],
        };
      });
      onNotify('Original diagram uploaded and preserved.');
      loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Diagram upload failed.');
    } finally {
      setUploadingAsset(false);
    }
  };

  const handleDeleteDiagram = async (assetId: string) => {
    if (!editing) return;
    try {
      await apiRequest(`/api/question-bank/assets/${assetId}`, { method: 'DELETE' });
      setEditing((prev) =>
        prev
          ? {
              ...prev,
              assets: prev.assets.filter((a) => a.id !== assetId),
              options: prev.options.map((o) => ({ ...o, assets: (o.assets || []).filter((a) => a.id !== assetId) })),
            }
          : prev
      );
      onNotify('Diagram removed.');
      loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete diagram.');
    }
  };

  const handleReorderDiagram = async (index: number, dir: -1 | 1) => {
    if (!editing) return;
    const next = [...editing.assets];
    const swap = index + dir;
    if (swap < 0 || swap >= next.length) return;
    [next[index], next[swap]] = [next[swap], next[index]];
    setEditing({ ...editing, assets: next });
    try {
      await apiRequest('/api/question-bank/assets/reorder', {
        method: 'PATCH',
        body: JSON.stringify({ question_id: editing.id, asset_ids: next.map((a) => a.id) }),
      });
    } catch {
      // ignore non-critical
    }
  };

  const runBulkAction = async (
    action: 'approve' | 'pending_review' | 'archive' | 'restore' | 'publish_practice' | 'unpublish_practice'
  ) => {
    if (selectedIds.length === 0) return;
    setBusyBulk(true);
    try {
      const res = await apiRequest<{ updated: number }>('/api/question-bank/questions/bulk-action', {
        method: 'POST',
        body: JSON.stringify({ question_ids: selectedIds, action }),
      });
      onNotify(`${res.updated} question(s) updated (${action.replace('_', ' ')}).`);
      setSelectedIds([]);
      loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Bulk action failed.');
    } finally {
      setBusyBulk(false);
    }
  };

  const toggleArchive = async (q: CentralBankQuestion) => {
    try {
      await apiRequest(`/api/question-bank/questions/${q.id}/archive`, {
        method: 'PATCH',
        body: JSON.stringify({ is_archived: !q.is_archived }),
      });
      onNotify(q.is_archived ? 'Question restored to Question Bank.' : 'Question archived.');
      loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Archive toggle failed.');
    }
  };

  const confirmPermanentDelete = async () => {
    if (!deleteTarget) return;
    setDeleteError(null);
    try {
      await apiRequest(`/api/question-bank/questions/${deleteTarget.id}`, { method: 'DELETE' });
      onNotify('Question permanently deleted from Central Question Bank.');
      setDeleteTarget(null);
      loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Delete blocked because this question is referenced by an exam.';
      setDeleteError({ message: msg, exams: [] });
    }
  };

  return (
    <div className="space-y-5">
      {/* Real KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total Questions', value: summary?.total_questions ?? '—', icon: Database, tone: 'text-[#2563EB]' },
          { label: 'Verified / Approved', value: summary?.verified_questions ?? '—', icon: CheckCircle2, tone: 'text-emerald-600' },
          { label: 'Pending Review', value: summary?.pending_review_questions ?? '—', icon: FileText, tone: 'text-amber-600' },
          { label: 'With Diagrams', value: summary?.with_diagrams ?? '—', icon: ImageIcon, tone: 'text-[#7C3AED]' },
          { label: 'Text-Only', value: summary?.text_only ?? '—', icon: FileText, tone: 'text-slate-600 dark:text-slate-300' },
          { label: 'Imported PDFs', value: summary?.imported_pdfs ?? '—', icon: Upload, tone: 'text-teal-600' },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <div key={card.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-3.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                <span className="truncate">{card.label}</span>
                <Icon className={`h-3.5 w-3.5 shrink-0 ${card.tone}`} />
              </div>
              <div className={`mt-1 font-display text-xl font-bold tabular-nums ${card.tone}`}>{card.value}</div>
            </div>
          );
        })}
      </div>

      {/* Filters + Manual Create Button */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search stem, code (QB-...), chapter, or topic..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent pl-9 pr-3 py-2 text-xs outline-none focus:border-[#2563EB]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${
                showArchived
                  ? 'border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Archive className="h-3.5 w-3.5" />
              {showArchived ? 'Showing Archived' : `Show Archived (${summary?.archived_questions ?? 0})`}
            </button>
            {canBulkPublish && onOpenOnlineImporter && (
              <button
                type="button"
                onClick={onOpenOnlineImporter}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/40 bg-[#2563EB]/10 px-3.5 py-2 text-xs font-semibold text-[#2563EB] hover:bg-[#2563EB]/15"
              >
                <Globe className="h-3.5 w-3.5" /> Online PYQ Importer
              </button>
            )}
            {canBulkPublish && (
              <button
                type="button"
                onClick={() => setBulkPublishOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95"
              >
                <Rocket className="h-3.5 w-3.5" /> Publish All MCQs Chapterwise
              </button>
            )}
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
            >
              <Plus className="h-3.5 w-3.5" /> Add Question
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
          <select value={examFilter} onChange={(e) => setExamFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-2">
            <option value="all">All Exams</option>
            {(summary?.facets.exams || []).map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <select value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-2">
            <option value="all">All Subjects</option>
            {(summary?.facets.subjects || []).map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <select value={chapterFilter} onChange={(e) => setChapterFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-2">
            <option value="all">All Chapters</option>
            {(summary?.facets.chapters || []).map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
          <select value={difficultyFilter} onChange={(e) => setDifficultyFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-2">
            <option value="all">All Difficulty</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2.5 py-2">
            <option value="all">All Types</option>
            {QUESTION_TYPES.map((t) => <option key={t} value={t}>{QUESTION_TYPE_LABELS[t] || t}</option>)}
          </select>
          <div className="flex gap-2">
            <select value={diagramFilter} onChange={(e) => setDiagramFilter(e.target.value)} className="w-1/2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2 py-2">
              <option value="all">Media</option>
              <option value="with_diagram">Diagrams</option>
              <option value="text_only">Text Only</option>
            </select>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-1/2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-2 py-2">
              <option value="all">Status</option>
              <option value="verified">Verified</option>
              <option value="pending_review">Pending</option>
              <option value="flagged">Flagged</option>
            </select>
          </div>
        </div>
      </div>

      {/* Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/90 dark:border-blue-800 dark:bg-blue-950/40 px-4 py-2.5 text-xs">
          <span className="font-semibold text-blue-900 dark:text-blue-200">{selectedIds.length} question(s) selected</span>
          <div className="flex flex-wrap gap-2">
            <button disabled={busyBulk} type="button" onClick={() => runBulkAction('approve')} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white">Approve</button>
            <button disabled={busyBulk} type="button" onClick={() => runBulkAction('publish_practice')} className="rounded-lg bg-[#2563EB] px-3 py-1.5 font-semibold text-white">Publish for Practice</button>
            <button disabled={busyBulk} type="button" onClick={() => runBulkAction('unpublish_practice')} className="rounded-lg border border-blue-300 bg-white px-3 py-1.5 font-semibold text-blue-700">Unpublish Practice</button>
            <button disabled={busyBulk} type="button" onClick={() => runBulkAction('pending_review')} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-700">Mark Pending</button>
            <button disabled={busyBulk} type="button" onClick={() => runBulkAction('archive')} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700">Archive</button>
            <button disabled={busyBulk} type="button" onClick={() => runBulkAction('restore')} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700">Restore</button>
            <button type="button" onClick={() => setSelectedIds([])} className="px-2 text-slate-500">Clear</button>
          </div>
        </div>
      )}

      {/* Results List */}
      <div className="flex items-center justify-between text-xs text-slate-500 px-1">
        <span>Showing {items.length} of {total} master question(s) in Central Question Bank</span>
        {items.length > 0 && (
          <button
            type="button"
            onClick={() => setSelectedIds(selectedIds.length === items.length ? [] : items.map((i) => i.id))}
            className="font-semibold text-[#2563EB] hover:underline"
          >
            {selectedIds.length === items.length ? 'Deselect all' : 'Select visible'}
          </button>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center p-12 text-sm text-slate-500 gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading Central Question Bank...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
          <EmptyState
            icon={Database}
            title="No questions match these filters"
            description="Add a question manually or import a PDF from the PDF Import History tab. All verified questions are stored centrally and reused across exams."
            actionLabel="Add Question Manually"
            onAction={openCreate}
          />
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((q) => {
            const checked = selectedIds.includes(q.id);
            return (
              <div
                key={q.id}
                className={`rounded-xl border bg-white dark:bg-[#0E1733] p-4 sm:p-5 space-y-3 ${
                  q.is_archived ? 'border-amber-300/70 opacity-75' : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => setSelectedIds((p) => (checked ? p.filter((x) => x !== q.id) : [...p, q.id]))}
                    />
                    <span className="font-mono font-bold text-[#2563EB]">{q.question_code || 'QB'}</span>
                    <span className="text-slate-500">
                      {[q.exam_name, q.subject_name, q.chapter_name].filter(Boolean).join(' · ') || 'Unclassified'}
                    </span>
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    {q.has_diagram && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-purple-100 dark:bg-purple-500/20 px-2 py-0.5 font-semibold text-purple-700 dark:text-purple-300">
                        <ImageIcon className="h-3 w-3" /> {q.diagram_count || q.assets.length} Diagram(s)
                      </span>
                    )}
                    <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-0.5 font-medium capitalize">{q.difficulty}</span>
                    <span className="font-mono text-slate-500">{q.marks}m{q.negative_marks > 0 ? ` / -${q.negative_marks}` : ''}</span>
                    <span className={`font-semibold capitalize ${q.approval_status === 'approved' ? 'text-emerald-600' : 'text-amber-600'}`}>
                      {q.is_archived ? 'Archived' : q.approval_status.replace('_', ' ')}
                    </span>
                    {!q.is_archived && q.practice_published && (
                      <span className="rounded-md bg-blue-100 dark:bg-blue-500/20 px-2 py-0.5 text-[11px] font-semibold text-[#2563EB] dark:text-blue-300">
                        Practice Live
                      </span>
                    )}
                    {q.exam_usage_count > 0 && (
                      <span className="text-[11px] font-semibold text-blue-600">Used in {q.exam_usage_count} exam(s)</span>
                    )}
                  </div>
                </div>

                <p className="text-sm font-medium text-[#101B3D] dark:text-white whitespace-pre-wrap">{q.stem}</p>

                {q.assets && q.assets.length > 0 && (
                  <div className="flex flex-wrap gap-3">
                    {q.assets.map((a) => (
                      <SecureAssetImage
                        key={a.id}
                        url={a.url}
                        alt={a.caption || a.original_filename}
                        caption={a.caption}
                        thumbClassName="max-h-96 max-w-full w-auto object-contain rounded-lg border border-slate-200 dark:border-slate-700 bg-white"
                      />
                    ))}
                  </div>
                )}

                {q.options.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {q.options.map((o) => (
                      <div
                        key={o.id}
                        className={`rounded-lg border px-3 py-2 space-y-1.5 ${
                          o.is_correct
                            ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30 font-medium'
                            : 'border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <div>
                          <span className="font-mono font-bold mr-1.5">{o.label}.</span>
                          {o.text}
                        </div>
                        {o.assets && o.assets.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {o.assets.map((oa) => (
                              <SecureAssetImage
                                key={oa.id}
                                url={oa.url}
                                alt={`Option ${o.label} diagram`}
                                thumbClassName="max-h-24 w-auto object-contain rounded border border-slate-200 bg-white"
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {q.correct_answer_text && q.options.length === 0 && (
                  <div className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    Answer: {q.correct_answer_text}
                  </div>
                )}

                {q.explanation && (
                  <div className="text-xs text-slate-600 dark:text-slate-300 border-t border-slate-100 dark:border-slate-800 pt-2">
                    <span className="font-semibold">Explanation:</span> {q.explanation}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-slate-400">
                    Source: {q.source_pdf_filename || q.source_method}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(q)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <Edit3 className="h-3.5 w-3.5" /> Edit / Diagrams
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleArchive(q)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      {q.is_archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                      {q.is_archived ? 'Restore' : 'Archive'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setDeleteTarget(q); setDeleteError(null); }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Question Modal */}
      {modalMode && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form
            onSubmit={handleSaveQuestion}
            className="my-6 w-full max-w-3xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">
                {modalMode === 'create' ? 'Add Question to Central Question Bank' : `Edit ${editing?.question_code || 'Question'}`}
              </h2>
              <button type="button" onClick={() => setModalMode(null)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            {formErr && <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{formErr}</div>}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Exam Category</label>
                <input list="qb-exams-list" value={examName} onChange={(e) => setExamName(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" required />
                <datalist id="qb-exams-list">
                  {(summary?.facets.exams || []).map((ex) => <option key={ex} value={ex} />)}
                </datalist>
              </div>
              <div>
                <label className="block font-semibold mb-1">Subject</label>
                <input list="qb-subjects-list" value={subjectName} onChange={(e) => setSubjectName(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" required />
                <datalist id="qb-subjects-list">
                  {(summary?.facets.subjects || []).map((s) => <option key={s} value={s} />)}
                </datalist>
              </div>
              <div>
                <label className="block font-semibold mb-1">Standard / Class</label>
                <input value={standard} onChange={(e) => setStandard(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Chapter</label>
                <input list="qb-chapters-list" value={chapterName} onChange={(e) => setChapterName(e.target.value)} placeholder="e.g. Rotational Dynamics" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" required />
                <datalist id="qb-chapters-list">
                  {(summary?.facets.chapters || []).map((c) => <option key={c} value={c} />)}
                </datalist>
              </div>
              <div>
                <label className="block font-semibold mb-1">Topic</label>
                <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Moment of Inertia" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Question Type</label>
                <select value={qType} onChange={(e) => {
                  const t = e.target.value;
                  setQType(t);
                  if (t === 'true_false') {
                    setOptions([{ label: 'A', text: 'True', is_correct: true }, { label: 'B', text: 'False', is_correct: false }]);
                  }
                }} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
                  {QUESTION_TYPES.map((t) => <option key={t} value={t}>{QUESTION_TYPE_LABELS[t] || t}</option>)}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">Difficulty</label>
                <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as 'easy' | 'medium' | 'hard')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Marks</label>
                <input type="number" step="0.25" min="0.25" value={marks} onChange={(e) => setMarks(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Negative Marks</label>
                <input type="number" step="0.25" min="0" value={negMarks} onChange={(e) => setNegMarks(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Status</label>
                <select value={approvalStatus} onChange={(e) => setApprovalStatus(e.target.value as 'draft' | 'pending_review' | 'approved')} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2">
                  <option value="pending_review">Pending Review</option>
                  <option value="approved">Verified / Approved</option>
                  <option value="draft">Draft</option>
                </select>
              </div>
            </div>

            {approvalStatus === 'approved' && (
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={practicePublished}
                  onChange={(e) => setPracticePublished(e.target.checked)}
                />
                Publish immediately to Student Chapterwise Practice
              </label>
            )}

            <div className="text-xs">
              <label className="block font-semibold mb-1">Question Stem</label>
              <textarea required rows={3} value={stem} onChange={(e) => setStem(e.target.value)} placeholder="Type the exact question wording..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
            </div>

            {needsOptions ? (
              <div className="space-y-2 text-xs">
                <div className="font-semibold">Options (select correct answer{qType === 'multi_mcq' ? 's' : ''})</div>
                {options.map((opt, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <input
                      type={qType === 'multi_mcq' ? 'checkbox' : 'radio'}
                      name="correct_opt"
                      checked={opt.is_correct}
                      onChange={() => {
                        setOptions((prev) =>
                          prev.map((o, i) =>
                            qType === 'multi_mcq'
                              ? i === idx ? { ...o, is_correct: !o.is_correct } : o
                              : { ...o, is_correct: i === idx }
                          )
                        );
                      }}
                    />
                    <span className="font-mono font-bold w-5">{opt.label}.</span>
                    <input
                      value={opt.text}
                      onChange={(e) => setOptions((prev) => prev.map((o, i) => (i === idx ? { ...o, text: e.target.value } : o)))}
                      placeholder={`Option ${opt.label}`}
                      className="flex-1 min-w-[180px] rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-1.5"
                    />
                    {modalMode === 'edit' && opt.id && (
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <ImageIcon className="h-3.5 w-3.5" /> Img
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleUploadDiagram(f, opt.id);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs">
                <label className="block font-semibold mb-1">Correct Answer</label>
                <input value={correctText} onChange={(e) => setCorrectText(e.target.value)} placeholder="Expected answer..." className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
              </div>
            )}

            <div className="text-xs">
              <label className="block font-semibold mb-1">Explanation / Solution (Optional)</label>
              <textarea rows={2} value={explanation} onChange={(e) => setExplanation(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2" />
            </div>

            {/* Diagram Preservation Manager (when editing an existing question) */}
            {modalMode === 'edit' && editing && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold">Original Diagrams & Images (Preserved Verbatim)</div>
                    <p className="text-[11px] text-slate-500">Upload PNG/JPG/WEBP crops directly. Diagrams are never redrawn with AI.</p>
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#7C3AED] px-3 py-1.5 text-xs font-semibold text-white hover:bg-purple-600">
                    {uploadingAsset ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                    Upload Diagram
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={uploadingAsset}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleUploadDiagram(f);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                {editing.assets.length === 0 ? (
                  <p className="text-[11px] text-slate-500">No question-level diagrams attached yet.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {editing.assets.map((a, idx) => (
                      <div key={a.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 space-y-2">
                        <SecureAssetImage url={a.url} alt={a.original_filename} thumbClassName="max-h-40 w-auto object-contain rounded mx-auto" />
                        <div className="flex items-center justify-between gap-1 text-[11px]">
                          <span className="truncate text-slate-500">{a.original_filename}</span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button type="button" onClick={() => handleReorderDiagram(idx, -1)} className="rounded border px-1 py-0.5"><ArrowUp className="h-3 w-3" /></button>
                            <button type="button" onClick={() => handleReorderDiagram(idx, 1)} className="rounded border px-1 py-0.5"><ArrowDown className="h-3 w-3" /></button>
                            <button type="button" onClick={() => handleDeleteDiagram(a.id)} className="rounded border border-rose-200 px-1 py-0.5 text-rose-600"><Trash2 className="h-3 w-3" /></button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setModalMode(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60">
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                {modalMode === 'create' ? 'Save to Question Bank' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete / Dependency Warning Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-base font-bold">Delete Question {deleteTarget.question_code}?</h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Questions referenced by any exam cannot be permanently deleted. Use <strong>Archive</strong> to hide them safely while keeping historical exam records intact.
            </p>
            {deleteError && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200">
                {deleteError.message}
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold">Cancel</button>
              <button type="button" onClick={() => { toggleArchive(deleteTarget); setDeleteTarget(null); }} className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white">Archive Instead</button>
              <button type="button" onClick={confirmPermanentDelete} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white">Delete Permanently</button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Publish All Chapterwise MCQs Modal */}
      {canBulkPublish && (
        <BulkPublishChapterwiseModal
          open={bulkPublishOpen}
          onClose={() => setBulkPublishOpen(false)}
          institutes={institutes}
          courses={courses}
          batches={batches}
          onCompleted={() => {
            void loadData();
          }}
          onJumpToQuestion={(code) => {
            setShowArchived(false);
            setExamFilter('all');
            setSubjectFilter('all');
            setChapterFilter('all');
            setDifficultyFilter('all');
            setTypeFilter('all');
            setDiagramFilter('all');
            setStatusFilter('all');
            setSearch(code);
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
