import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpenCheck,
  CheckCircle2,
  EyeOff,
  Loader2,
  Plus,
  Rocket,
  Settings2,
  Trash2,
  Users,
} from 'lucide-react';
import type { Batch, Course, Institute } from '../../types/erp';
import { useAuth } from '../../app/AuthContext';
import { apiRequest } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';
import { formatDuration } from '../../utils/format';
import { BulkPublishChapterwiseModal } from '../exams-tests/BulkPublishChapterwiseModal';

interface AdminStats {
  total_attempts: number;
  active_students: number;
  avg_percentage: number;
  avg_accuracy: number;
}

interface ChapterAdminRow {
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  total_questions: number;
  approved_questions: number;
  published_questions: number;
}

interface VisibilityRule {
  id: string;
  institute_id: string | null;
  institute_name?: string | null;
  exam_name: string;
  subject_name: string | null;
  course_id: string | null;
  course_name?: string | null;
  class_standard: string | null;
  batch_id: string | null;
  batch_name?: string | null;
  is_enabled: boolean;
  default_duration_minutes: number | null;
  negative_marking_enabled: boolean;
  negative_marks_per_wrong: number;
  show_pass_fail: boolean;
  passing_percentage: number | null;
}

interface RecentAttemptRow {
  id: string;
  student_name: string | null;
  admission_number: string | null;
  institute_name: string | null;
  exam_name: string;
  subject_name: string;
  chapter_name: string;
  marks_obtained: number;
  total_marks: number;
  percentage: number;
  accuracy: number;
  time_taken_seconds: number;
  submitted_at: string;
}

interface PracticeAdminPanelProps {
  institutes: Institute[];
  courses: Course[];
  batches: Batch[];
  onNotify: (msg: string) => void;
}

export function PracticeAdminPanel({ institutes, courses, batches, onNotify }: PracticeAdminPanelProps) {
  const { user } = useAuth();
  const canBulkPublish = user?.role === 'superadmin' || user?.role === 'owner' || user?.role === 'teacher';
  const [bulkPublishOpen, setBulkPublishOpen] = useState(false);

  const [subTab, setSubTab] = useState<'chapters' | 'rules' | 'reports'>('chapters');
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [chapters, setChapters] = useState<ChapterAdminRow[]>([]);
  const [rules, setRules] = useState<VisibilityRule[]>([]);
  const [attempts, setAttempts] = useState<RecentAttemptRow[]>([]);

  // Chapter publish scope controls
  const [scopeInstId, setScopeInstId] = useState('');
  const [scopeCourseId, setScopeCourseId] = useState('');
  const [scopeBatchId, setScopeBatchId] = useState('');
  const [scopeClass, setScopeClass] = useState('');
  const [approvePending, setApprovePending] = useState(true);
  const [busyChapterKey, setBusyChapterKey] = useState<string | null>(null);
  const [publishingAll, setPublishingAll] = useState(false);

  // Rule form
  const [ruleExam, setRuleExam] = useState('MHT-CET');
  const [ruleSubject, setRuleSubject] = useState('');
  const [ruleInstId, setRuleInstId] = useState('');
  const [ruleCourseId, setRuleCourseId] = useState('');
  const [ruleBatchId, setRuleBatchId] = useState('');
  const [ruleClass, setRuleClass] = useState('');
  const [ruleEnabled, setRuleEnabled] = useState(true);
  const [ruleDuration, setRuleDuration] = useState('');
  const [ruleNegEnabled, setRuleNegEnabled] = useState(false);
  const [ruleNegMarks, setRuleNegMarks] = useState('0.25');
  const [ruleShowPassFail, setRuleShowPassFail] = useState(false);
  const [rulePassPct, setRulePassPct] = useState('40');
  const [savingRule, setSavingRule] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{
        stats: AdminStats;
        chapters: ChapterAdminRow[];
        rules: VisibilityRule[];
        recent_attempts: RecentAttemptRow[];
      }>('/api/practice/admin/overview');
      setStats(res.stats);
      setChapters(res.chapters || []);
      setRules(res.rules || []);
      setAttempts(res.recent_attempts || []);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load practice overview.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handlePublishChapter = async (ch: ChapterAdminRow, publish: boolean) => {
    const key = `${ch.exam_name}||${ch.subject_name}||${ch.chapter_name}`;
    setBusyChapterKey(key);
    try {
      const body: Record<string, unknown> = {
        exam_name: ch.exam_name,
        subject_name: ch.subject_name,
        chapter_name: ch.chapter_name,
        publish,
        approve_pending: publish ? approvePending : false,
      };
      if (publish) {
        if (scopeInstId) body.institute_ids = [scopeInstId];
        if (scopeCourseId) body.course_ids = [scopeCourseId];
        if (scopeBatchId) body.batch_ids = [scopeBatchId];
        if (scopeClass.trim()) body.class_standards = [scopeClass.trim()];
      }
      const res = await apiRequest<{ updated: number }>('/api/practice/admin/chapters/publish', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      onNotify(
        publish
          ? `Published ${res.updated} question(s) from "${ch.chapter_name}" for student practice.`
          : `Unpublished ${res.updated} question(s) from "${ch.chapter_name}".`
      );
      void loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update chapter publishing.');
    } finally {
      setBusyChapterKey(null);
    }
  };

  const handlePublishAll = async () => {
    setPublishingAll(true);
    try {
      const body: Record<string, unknown> = { approve_pending: approvePending };
      if (scopeInstId) body.institute_ids = [scopeInstId];
      if (scopeCourseId) body.course_ids = [scopeCourseId];
      if (scopeBatchId) body.batch_ids = [scopeBatchId];
      if (scopeClass.trim()) body.class_standards = [scopeClass.trim()];
      const res = await apiRequest<{ updated: number }>('/api/practice/admin/publish-all', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      onNotify(
        res.updated > 0
          ? `Published ${res.updated} Question Bank question(s) for student Chapterwise Practice.`
          : 'No matching unpublished questions found. Check approval status or add questions in Question Bank.'
      );
      void loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to publish chapters.');
    } finally {
      setPublishingAll(false);
    }
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleExam.trim()) return;
    setSavingRule(true);
    try {
      await apiRequest('/api/practice/admin/visibility', {
        method: 'POST',
        body: JSON.stringify({
          exam_name: ruleExam.trim(),
          subject_name: ruleSubject.trim() || null,
          institute_id: ruleInstId || null,
          course_id: ruleCourseId || null,
          batch_id: ruleBatchId || null,
          class_standard: ruleClass.trim() || null,
          is_enabled: ruleEnabled,
          default_duration_minutes: ruleDuration.trim() ? Number(ruleDuration) : null,
          negative_marking_enabled: ruleNegEnabled,
          negative_marks_per_wrong: ruleNegEnabled ? Number(ruleNegMarks || 0) : 0,
          show_pass_fail: ruleShowPassFail,
          passing_percentage: ruleShowPassFail ? Number(rulePassPct || 40) : null,
        }),
      });
      onNotify('Practice visibility & marking rule saved.');
      setRuleSubject('');
      void loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save rule.');
    } finally {
      setSavingRule(false);
    }
  };

  const handleDeleteRule = async (id: string) => {
    try {
      await apiRequest(`/api/practice/admin/visibility/${id}`, { method: 'DELETE' });
      onNotify('Practice rule deleted.');
      void loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to delete rule.');
    }
  };

  return (
    <div className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: 'Practice Attempts', value: stats?.total_attempts ?? '—', tone: 'text-[#2563EB]' },
          { label: 'Active Students', value: stats?.active_students ?? '—', tone: 'text-emerald-600' },
          { label: 'Avg Score %', value: stats ? `${stats.avg_percentage}%` : '—', tone: 'text-[#7C3AED]' },
          { label: 'Avg Accuracy %', value: stats ? `${stats.avg_accuracy}%` : '—', tone: 'text-amber-600' },
        ].map((k) => (
          <div key={k.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
            <div className="text-[11px] font-medium text-slate-500">{k.label}</div>
            <div className={`mt-1 font-display text-xl font-bold tabular-nums ${k.tone}`}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'chapters' as const, label: 'Chapter Publishing', icon: BookOpenCheck },
          { id: 'rules' as const, label: 'Visibility & Rules', icon: Settings2 },
          { id: 'reports' as const, label: 'Student Reports', icon: Users },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
                active
                  ? 'bg-[#101B3D] text-white dark:bg-white dark:text-[#101B3D]'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="flex items-center justify-center p-12 text-sm text-slate-500 gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading practice management data...
        </div>
      ) : subTab === 'chapters' ? (
        <div className="space-y-4">
          {/* Publishing Scope Controls */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-[#101B3D] dark:text-white">
                Target Scope for Publishing (leave blank for all authorized students)
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={approvePending}
                    onChange={(e) => setApprovePending(e.target.checked)}
                  />
                  Auto-approve pending questions on publish
                </label>
                {canBulkPublish && (
                  <button
                    type="button"
                    onClick={() => setBulkPublishOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95"
                  >
                    <Rocket className="h-3.5 w-3.5" /> Publish All MCQs Chapterwise
                  </button>
                )}
                {chapters.length > 0 && (
                  <button
                    type="button"
                    disabled={publishingAll}
                    onClick={() => void handlePublishAll()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {publishingAll ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    {publishingAll ? 'Publishing...' : 'Publish All Chapters'}
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              <select
                value={scopeInstId}
                onChange={(e) => setScopeInstId(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
              >
                <option value="">All Institutes</option>
                {institutes.map((i) => (
                  <option key={i.id} value={i.id}>{i.name}</option>
                ))}
              </select>
              <select
                value={scopeCourseId}
                onChange={(e) => setScopeCourseId(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
              >
                <option value="">All Courses</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <select
                value={scopeBatchId}
                onChange={(e) => setScopeBatchId(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
              >
                <option value="">All Batches</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
              <input
                value={scopeClass}
                onChange={(e) => setScopeClass(e.target.value)}
                placeholder="Class / Standard (optional, e.g. 12)"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
              />
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
            {chapters.length === 0 ? (
              <EmptyState
                icon={BookOpenCheck}
                title="No objective questions in Question Bank yet"
                description="Add or import MCQ, numerical, or fill-in-the-blank questions in the Question Bank tab to publish them for student chapterwise practice."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 text-slate-500 uppercase tracking-wider text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Exam / Subject / Chapter</th>
                      <th className="px-4 py-3 text-right">Total</th>
                      <th className="px-4 py-3 text-right">Approved</th>
                      <th className="px-4 py-3 text-right">Published</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {chapters.map((ch) => {
                      const key = `${ch.exam_name}||${ch.subject_name}||${ch.chapter_name}`;
                      const busy = busyChapterKey === key;
                      return (
                        <tr key={key} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                          <td className="px-4 py-3 min-w-[200px]">
                            <div className="font-semibold text-[#101B3D] dark:text-white">{ch.chapter_name}</div>
                            <div className="text-[11px] text-slate-500">{ch.exam_name} · {ch.subject_name}</div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono">{ch.total_questions}</td>
                          <td className="px-4 py-3 text-right font-mono text-emerald-600">{ch.approved_questions}</td>
                          <td className="px-4 py-3 text-right font-mono font-bold text-[#2563EB]">{ch.published_questions}</td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handlePublishChapter(ch, true)}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" /> Publish
                              </button>
                              {ch.published_questions > 0 && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handlePublishChapter(ch, false)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                                >
                                  <EyeOff className="h-3.5 w-3.5" /> Unpublish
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
        </div>
      ) : subTab === 'rules' ? (
        <div className="space-y-4">
          <form onSubmit={handleSaveRule} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4 sm:p-5 space-y-4 text-xs">
            <h3 className="font-display text-sm font-bold text-[#101B3D] dark:text-white flex items-center gap-1.5">
              <Plus className="h-4 w-4 text-[#2563EB]" /> Add Visibility or Marking Policy Rule
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold mb-1">Exam Type *</label>
                <input
                  required
                  value={ruleExam}
                  onChange={(e) => setRuleExam(e.target.value)}
                  placeholder="e.g. MHT-CET, NEET, JEE, HSC"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Subject (blank = all subjects)</label>
                <input
                  value={ruleSubject}
                  onChange={(e) => setRuleSubject(e.target.value)}
                  placeholder="e.g. Physics"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Institute</label>
                <select
                  value={ruleInstId}
                  onChange={(e) => setRuleInstId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                >
                  <option value="">All Institutes</option>
                  {institutes.map((i) => (
                    <option key={i.id} value={i.id}>{i.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Course</label>
                <select
                  value={ruleCourseId}
                  onChange={(e) => setRuleCourseId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                >
                  <option value="">All Courses</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Batch</label>
                <select
                  value={ruleBatchId}
                  onChange={(e) => setRuleBatchId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                >
                  <option value="">All Batches</option>
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Class / Standard</label>
                <input
                  value={ruleClass}
                  onChange={(e) => setRuleClass(e.target.value)}
                  placeholder="Optional, e.g. 12"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Optional Timer (minutes, blank = untimed)</label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={ruleDuration}
                  onChange={(e) => setRuleDuration(e.target.value)}
                  placeholder="Untimed"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3 pt-4">
                <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                  <input type="checkbox" checked={ruleEnabled} onChange={(e) => setRuleEnabled(e.target.checked)} />
                  Enabled for Students
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3 pt-4">
                <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                  <input type="checkbox" checked={ruleNegEnabled} onChange={(e) => setRuleNegEnabled(e.target.checked)} />
                  Negative Marking
                </label>
                {ruleNegEnabled && (
                  <input
                    type="number"
                    step="0.25"
                    min="0"
                    max="20"
                    value={ruleNegMarks}
                    onChange={(e) => setRuleNegMarks(e.target.value)}
                    className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1"
                  />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                  <input type="checkbox" checked={ruleShowPassFail} onChange={(e) => setRuleShowPassFail(e.target.checked)} />
                  Show Pass / Fail badge
                </label>
                {ruleShowPassFail && (
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={rulePassPct}
                    onChange={(e) => setRulePassPct(e.target.value)}
                    placeholder="Pass %"
                    className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1"
                  />
                )}
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingRule}
                className="rounded-xl bg-gradient-to-r from-[#2563EB] to-[#7C3AED] px-4 py-2 font-semibold text-white disabled:opacity-60"
              >
                {savingRule ? 'Saving...' : 'Save Rule'}
              </button>
            </div>
          </form>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
            {rules.length === 0 ? (
              <EmptyState
                icon={Settings2}
                title="No custom visibility or marking rules"
                description="By default, published practice chapters are untimed, have no negative marking, and do not display pass/fail badges."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 text-slate-500 uppercase tracking-wider text-[11px]">
                    <tr>
                      <th className="px-4 py-3">Exam / Subject</th>
                      <th className="px-4 py-3">Scope</th>
                      <th className="px-4 py-3">Policy</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {rules.map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#101B3D] dark:text-white">{r.exam_name}</div>
                          <div className="text-[11px] text-slate-500">{r.subject_name || 'All subjects'}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-500">
                          {[r.institute_name, r.course_name, r.batch_name, r.class_standard ? `Class ${r.class_standard}` : null]
                            .filter(Boolean)
                            .join(' · ') || 'All students'}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          {[
                            r.default_duration_minutes ? `${r.default_duration_minutes} min` : 'Untimed',
                            r.negative_marking_enabled ? `-${r.negative_marks_per_wrong}` : 'No neg',
                            r.show_pass_fail ? `Pass ${r.passing_percentage ?? 40}%` : 'No pass/fail',
                          ].join(' · ')}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`font-semibold ${r.is_enabled ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {r.is_enabled ? 'Enabled' : 'Hidden'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteRule(r.id)}
                            className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15"
                            aria-label="Delete rule"
                          >
                            <Trash2 className="h-4 w-4" />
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
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
          {attempts.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No student practice attempts yet"
              description="Once students complete chapterwise practice quizzes, their scores, accuracy, and completion dates appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 text-slate-500 uppercase tracking-wider text-[11px]">
                  <tr>
                    <th className="px-4 py-3">Student</th>
                    <th className="px-4 py-3">Exam / Subject / Chapter</th>
                    <th className="px-4 py-3 text-right">Score</th>
                    <th className="px-4 py-3 text-right">%</th>
                    <th className="px-4 py-3 text-right">Accuracy</th>
                    <th className="px-4 py-3 text-right">Time</th>
                    <th className="px-4 py-3 text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {attempts.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3 min-w-[160px]">
                        <div className="font-semibold text-[#101B3D] dark:text-white">{a.student_name || 'Student'}</div>
                        <div className="text-[11px] text-slate-500">{[a.admission_number, a.institute_name].filter(Boolean).join(' · ') || '—'}</div>
                      </td>
                      <td className="px-4 py-3 min-w-[200px]">
                        <div className="font-medium text-[#101B3D] dark:text-slate-100">{a.chapter_name}</div>
                        <div className="text-[11px] text-slate-500">{a.exam_name} · {a.subject_name}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono">{a.marks_obtained}/{a.total_marks}</td>
                      <td className="px-4 py-3 text-right font-bold text-[#2563EB]">{a.percentage}%</td>
                      <td className="px-4 py-3 text-right font-mono">{a.accuracy}%</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-500 whitespace-nowrap">
                        {formatDuration(a.time_taken_seconds)}
                      </td>
                      <td className="px-4 py-3 text-right text-slate-500 whitespace-nowrap">
                        {new Date(a.submitted_at).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {canBulkPublish && (
        <BulkPublishChapterwiseModal
          open={bulkPublishOpen}
          onClose={() => setBulkPublishOpen(false)}
          institutes={institutes}
          courses={courses}
          batches={batches}
          onCompleted={() => {
            void loadOverview();
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
