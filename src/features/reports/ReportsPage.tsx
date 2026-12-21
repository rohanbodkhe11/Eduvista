import React, { useState } from 'react';
import { Download, Printer, BarChart3 } from 'lucide-react';
import type { DashboardSummary } from '../../types/erp';
import { downloadCsv, formatINR } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

export function ReportsPage({ summary }: { summary: DashboardSummary | null }) {
  const [tab, setTab] = useState<'institute' | 'monthly'>('institute');

  if (!summary) return <div className="text-sm text-slate-500">Loading analytics...</div>;

  return (
    <div className="space-y-6">
      <EduVistaDocumentHeader
        printOnly
        documentTitle={tab === 'institute' ? 'Institute Performance Summary Report' : 'Monthly Fee Collection Report'}
      />
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Reports & Analytics Export</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Export institute-filtered or consolidated academic and financial reports.
          </p>
        </div>
        <div className="no-print flex gap-2">
          <button
            type="button"
            disabled={tab === 'institute' ? summary.institute_breakdown.length === 0 : summary.monthly_collection.length === 0}
            onClick={() =>
              tab === 'institute'
                ? downloadCsv(
                    'eduvista_institute_report.csv',
                    summary.institute_breakdown.map((r) => ({
                      Institute: r.name,
                      Location: r.location,
                      Students: r.students,
                      AttendanceRate: `${r.attendance_rate}%`,
                      FeeCollected: r.fee_collected,
                      FeePending: r.fee_pending,
                    }))
                  )
                : downloadCsv(
                    'eduvista_monthly_collection.csv',
                    summary.monthly_collection.map((m) => ({
                      Month: m.month,
                      Collected: m.collected,
                      Pending: m.pending,
                    }))
                  )
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" /> CSV Export
          </button>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500">
            <Printer className="h-3.5 w-3.5" /> Print / PDF
          </button>
        </div>
      </div>

      <div className="no-print inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
        <button type="button" onClick={() => setTab('institute')} className={`px-3.5 py-1.5 text-xs font-semibold rounded-md ${tab === 'institute' ? 'bg-white dark:bg-slate-900 shadow-xs' : ''}`}>Institute Summary</button>
        <button type="button" onClick={() => setTab('monthly')} className={`px-3.5 py-1.5 text-xs font-semibold rounded-md ${tab === 'monthly' ? 'bg-white dark:bg-slate-900 shadow-xs' : ''}`}>Monthly Collection</button>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {tab === 'institute' ? (
          summary.institute_breakdown.length === 0 ? (
            <EmptyState
              icon={BarChart3}
              title="No institute report data yet"
              description="Campus metrics will appear here once institutes are configured."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-3">Institute</th>
                    <th className="px-5 py-3">Location</th>
                    <th className="px-5 py-3 text-right">Students</th>
                    <th className="px-5 py-3 text-right">Attendance</th>
                    <th className="px-5 py-3 text-right">Collected</th>
                    <th className="px-5 py-3 text-right">Pending</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {summary.institute_breakdown.map((r) => (
                    <tr key={r.institute_id}>
                      <td className="px-5 py-3 font-medium whitespace-nowrap">{r.name}</td>
                      <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">{r.location}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{r.students}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{r.attendance_rate}%</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{formatINR(r.fee_collected)}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{formatINR(r.fee_pending)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : summary.monthly_collection.length === 0 ? (
          <EmptyState
            icon={BarChart3}
            title="No monthly collections recorded"
            description="Recorded fee transactions are aggregated by month automatically here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3">Month</th>
                  <th className="px-5 py-3 text-right">Collected</th>
                  <th className="px-5 py-3 text-right">Pending</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {summary.monthly_collection.map((m) => (
                  <tr key={m.month}>
                    <td className="px-5 py-3 font-medium whitespace-nowrap">{m.month}</td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatINR(m.collected)}</td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{formatINR(m.pending)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <EduVistaDocumentFooter printOnly />
    </div>
  );
}
