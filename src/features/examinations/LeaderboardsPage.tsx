import React, { useEffect, useState } from 'react';
import { Trophy, Printer } from 'lucide-react';
import type { Institute, Quiz } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { formatDuration } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface LeaderboardRow {
  rank: number;
  display_name: string;
  institute_name: string;
  marks_obtained: number;
  max_marks: number;
  percentage: number;
  time_taken_seconds: number;
}

export function LeaderboardsPage({ institutes, selectedInstituteId }: { institutes: Institute[]; selectedInstituteId: string }) {
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [quizId, setQuizId] = useState('');
  const [scope, setScope] = useState<string>(selectedInstituteId);
  const [rows, setRows] = useState<LeaderboardRow[]>([]);

  useEffect(() => {
    apiRequest<{ items: Quiz[] }>('/api/quizzes').then((r) => {
      setQuizzes(r.items);
      if (r.items[0]) setQuizId(r.items[0].id);
    });
  }, []);

  useEffect(() => {
    if (!quizId) return;
    apiRequest<{ items: LeaderboardRow[] }>(`/api/exams/${quizId}/leaderboard?instituteId=${scope}`).then((r) => setRows(r.items));
  }, [quizId, scope]);

  return (
    <div className="space-y-6">
      <EduVistaDocumentHeader
        printOnly
        documentTitle={`Leaderboard & Performance Report${quizzes.find((q) => q.id === quizId)?.title ? ` — ${quizzes.find((q) => q.id === quizId)?.title}` : ''}`}
        instituteName={scope === 'all' ? 'All Configured Institutes' : institutes.find((i) => i.id === scope)?.name}
        instituteLocation={scope === 'all' ? undefined : institutes.find((i) => i.id === scope)?.location}
      />
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Leaderboards & Rankings</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Ranked by higher marks, then lower completion time. Private phone numbers are never exposed.
          </p>
        </div>
        {quizzes.length > 0 && (
          <div className="no-print flex gap-2 flex-wrap">
            <select value={quizId} onChange={(e) => setQuizId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium">
              {quizzes.map((q) => <option key={q.id} value={q.id}>{q.title}</option>)}
            </select>
            <select value={scope} onChange={(e) => setScope(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium">
              <option value="all">Combined (All Institutes)</option>
              {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            <button
              type="button"
              onClick={() => window.print()}
              disabled={rows.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
            >
              <Printer className="h-3.5 w-3.5" /> Print Report
            </button>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {quizzes.length === 0 ? (
          <EmptyState
            icon={Trophy}
            title="No examination rankings yet"
            description="Publish an examination and wait for student submissions to generate institute and combined leaderboards."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">Rank</th>
                  <th className="px-5 py-3">Student</th>
                  <th className="px-5 py-3">Institute</th>
                  <th className="px-5 py-3 text-right">Score</th>
                  <th className="px-5 py-3 text-right">Percentage</th>
                  <th className="px-5 py-3 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.length === 0 ? (
                  <tr><td colSpan={6} className="px-5 py-8 text-center text-slate-400">No submissions recorded yet for this examination.</td></tr>
                ) : (
                  rows.map((r) => (
                    <tr key={`${r.rank}-${r.display_name}`}>
                      <td className="px-5 py-3 font-mono font-bold tabular-nums">#{r.rank}</td>
                      <td className="px-5 py-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">{r.display_name}</td>
                      <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">{r.institute_name}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{r.marks_obtained} / {r.max_marks}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{r.percentage}%</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-xs text-slate-500">{formatDuration(r.time_taken_seconds)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <EduVistaDocumentFooter printOnly />
    </div>
  );
}
