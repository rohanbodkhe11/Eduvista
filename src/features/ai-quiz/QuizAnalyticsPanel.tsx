import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { BarChart3, Download, TrendingUp, Users, Award, Target } from 'lucide-react';
import { apiRequest, getAuthToken } from '../../services/api';
import { EmptyState } from '../../components/ui/EmptyState';
import type { QuizAnalyticsOverview, SingleQuizAnalytics } from './types';
import { formatDuration } from '../../utils/format';

export function QuizAnalyticsPanel({ selectedQuizId }: { selectedQuizId?: string | null }) {
  const [overview, setOverview] = useState<QuizAnalyticsOverview | null>(null);
  const [activeQuizId, setActiveQuizId] = useState<string>(selectedQuizId || '');
  const [detail, setDetail] = useState<SingleQuizAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setLoading(true);
    apiRequest<QuizAnalyticsOverview>('/api/quiz-generator/analytics/overview')
      .then((res) => {
        setOverview(res);
        if (!activeQuizId && res.quiz_performance[0]?.quiz_id) {
          setActiveQuizId(selectedQuizId || res.quiz_performance[0].quiz_id);
        }
      })
      .finally(() => setLoading(false));
  }, [selectedQuizId]);

  useEffect(() => {
    if (!activeQuizId) {
      setDetail(null);
      return;
    }
    apiRequest<SingleQuizAnalytics>(`/api/quiz-generator/quizzes/${activeQuizId}/analytics`)
      .then(setDetail)
      .catch(() => setDetail(null));
  }, [activeQuizId]);

  const handleExportCsv = async () => {
    if (!activeQuizId) return;
    setExporting(true);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/quiz-generator/quizzes/${activeQuizId}/export-csv`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `eduvista-quiz-results-${activeQuizId.slice(0, 8)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />;
  }

  if (!overview || overview.quiz_performance.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733]">
        <EmptyState
          icon={BarChart3}
          title="No quiz analytics yet"
          description="Publish a quiz and once students submit attempts, real scores, accuracy, and institute breakdowns will appear here."
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Platform/Authorized KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500"><span>Total Attempts</span><Users className="h-4 w-4 text-[#2563EB]" /></div>
          <div className="mt-2 font-display text-2xl font-bold tabular-nums text-[#101B3D] dark:text-white">{overview.summary.total_attempts}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500"><span>Average Score</span><TrendingUp className="h-4 w-4 text-[#7C3AED]" /></div>
          <div className="mt-2 font-display text-2xl font-bold tabular-nums text-[#101B3D] dark:text-white">{overview.summary.avg_percentage}%</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500"><span>Highest Score</span><Award className="h-4 w-4 text-emerald-600" /></div>
          <div className="mt-2 font-display text-2xl font-bold tabular-nums text-emerald-600">{overview.summary.highest_percentage}%</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500"><span>Lowest Score</span><Target className="h-4 w-4 text-amber-500" /></div>
          <div className="mt-2 font-display text-2xl font-bold tabular-nums text-amber-600">{overview.summary.lowest_percentage}%</div>
        </div>
      </div>

      {/* Quiz Drilldown Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <label className="text-xs font-semibold text-slate-500">Inspect Quiz:</label>
          <select
            value={activeQuizId}
            onChange={(e) => setActiveQuizId(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] px-3 py-2 text-xs font-medium min-w-[240px]"
          >
            {overview.quiz_performance.map((q) => (
              <option key={q.quiz_id} value={q.quiz_id}>
                {q.title} ({q.attempts} attempts)
              </option>
            ))}
          </select>
        </div>
        {activeQuizId && (
          <button
            type="button"
            disabled={exporting || !detail || detail.student_results.length === 0}
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#101B3D] dark:bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" /> {exporting ? 'Exporting...' : 'Export CSV Report'}
          </button>
        )}
      </div>

      {detail && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-3.5">
              <div className="text-slate-500">Completion Rate</div>
              <div className="mt-1 text-lg font-bold tabular-nums">{detail.summary.completion_rate}%</div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-3.5">
              <div className="text-slate-500">Average Marks</div>
              <div className="mt-1 text-lg font-bold tabular-nums">{detail.summary.avg_score} / {detail.quiz.total_marks}</div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-3.5">
              <div className="text-slate-500">Highest Marks</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-emerald-600">{detail.summary.highest_score}</div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-3.5">
              <div className="text-slate-500">Lowest Marks</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-amber-600">{detail.summary.lowest_score}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {detail.institute_performance.length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5">
                <h3 className="font-display text-sm font-bold mb-4">Institute-Wise Average (%)</h3>
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={detail.institute_performance}>
                      <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                      <XAxis dataKey="institute_name" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="avg_percentage" fill="#2563EB" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}

            {detail.topic_performance.length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5">
                <h3 className="font-display text-sm font-bold mb-4">Topic-Wise Accuracy (%)</h3>
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={detail.topic_performance}>
                      <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                      <XAxis dataKey="topic" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="accuracy" fill="#7C3AED" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>

          {detail.question_accuracy.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5 space-y-3">
              <h3 className="font-display text-sm font-bold">Question-Wise Accuracy</h3>
              <div className="space-y-2.5">
                {detail.question_accuracy.map((q, idx) => (
                  <div key={q.question_id} className="space-y-1 text-xs">
                    <div className="flex justify-between gap-3">
                      <span className="truncate font-medium">Q{idx + 1}. {q.stem}</span>
                      <span className="font-mono font-bold shrink-0">{q.accuracy}% ({q.correct}/{q.total})</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div className="h-full rounded-full bg-gradient-to-r from-[#2563EB] to-emerald-500" style={{ width: `${q.accuracy}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Student Results Table */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 font-display text-sm font-bold">
              Student Performance ({detail.student_results.length})
            </div>
            {detail.student_results.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No student submissions recorded for this quiz yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Rank</th>
                      <th className="px-4 py-2.5 font-semibold">Student</th>
                      <th className="px-4 py-2.5 font-semibold">Institute</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Score</th>
                      <th className="px-4 py-2.5 font-semibold text-right">%</th>
                      <th className="px-4 py-2.5 font-semibold text-right">C / I / U</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {detail.student_results.map((r) => (
                      <tr key={`${r.admission_number}-${r.rank}`}>
                        <td className="px-4 py-2.5 font-mono font-bold">#{r.rank}</td>
                        <td className="px-4 py-2.5 font-medium">{r.student_name}</td>
                        <td className="px-4 py-2.5 text-slate-500">{r.institute_name}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold">{r.marks_obtained} / {r.max_marks}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-[#2563EB]">{r.percentage}%</td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-500">{r.correct_count}/{r.incorrect_count}/{r.unanswered_count}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-500">{formatDuration(r.time_taken_seconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
