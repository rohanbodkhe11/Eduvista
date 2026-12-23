import React, { useEffect, useState } from 'react';
import { Download, Printer, BarChart3 } from 'lucide-react';
import type { DashboardSummary } from '../../types/erp';
import { apiFetchBlob, apiRequest } from '../../services/api';
import { downloadCsv, formatINR } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface ExtendedSummary {
  total_admissions: number;
  total_students: number;
  total_staff: number;
  active_accounts: number;
  pending_activations: number;
  total_course_fees: number;
  total_fees_collected: number;
  online_payments: number;
  cash_collections: number;
  outstanding_fees: number;
  overdue_fees: number;
  emails_sent: number;
  emails_failed: number;
  pending_cash_requests: number;
}

export function ReportsPage({ summary }: { summary: DashboardSummary | null }) {
  const [tab, setTab] = useState<'institute' | 'monthly'>('institute');
  const [ext, setExt] = useState<ExtendedSummary | null>(null);
  const [exportStatus, setExportStatus] = useState('all');
  const [exportExam, setExportExam] = useState('all');

  useEffect(() => {
    apiRequest<ExtendedSummary>('/api/reports/summary').then(setExt).catch(() => {});
  }, []);

  const triggerExport = async (entity: 'students' | 'staff', format: 'csv' | 'xlsx' | 'pdf') => {
    const qs = new URLSearchParams({ format, accountStatus: exportStatus });
    if (entity === 'students' && exportExam !== 'all') qs.set('exam', exportExam);
    const { blob, filename } = await apiFetchBlob(`/api/exports/${entity}?${qs.toString()}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || `eduvista_${entity}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (!summary) return <div className="text-sm text-slate-500">Loading analytics...</div>;

  const cards: Array<[string, string]> = ext
    ? [
        ['Total Admissions', String(ext.total_admissions)],
        ['Total Students', String(ext.total_students)],
        ['Total Staff', String(ext.total_staff)],
        ['Active Accounts', String(ext.active_accounts)],
        ['Pending Activations', String(ext.pending_activations)],
        ['Total Course Fees', formatINR(ext.total_course_fees)],
        ['Total Fees Collected', formatINR(ext.total_fees_collected)],
        ['Online Payments', formatINR(ext.online_payments)],
        ['Cash Collections', formatINR(ext.cash_collections)],
        ['Outstanding Fees', formatINR(ext.outstanding_fees)],
        ['Overdue Fees', formatINR(ext.overdue_fees)],
        ['Emails Delivered', String(ext.emails_sent)],
        ['Emails Failed', String(ext.emails_failed)],
      ]
    : [];

  return (
    <div className="space-y-6">
      <EduVistaDocumentHeader
        printOnly
        documentTitle={tab === 'institute' ? 'Institute Performance Summary Report' : 'Monthly Fee Collection Report'}
      />
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Reports, Metrics &amp; Exports</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Live admissions, finance, email delivery metrics, and secure CSV / Excel / PDF exports (zero passwords exported).
          </p>
        </div>
        <div className="no-print flex gap-2 flex-wrap">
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
            <Download className="h-3.5 w-3.5" /> Report CSV
          </button>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-500">
            <Printer className="h-3.5 w-3.5" /> Print / PDF
          </button>
        </div>
      </div>

      {/* 13 Live KPI Summary Cards */}
      {cards.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {cards.map(([label, val]) => (
            <div key={label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
              <div className="text-[11px] font-medium text-slate-500">{label}</div>
              <div className="mt-1 font-display text-lg font-bold tabular-nums text-[#101B3D] dark:text-white">{val}</div>
            </div>
          ))}
        </div>
      )}

      {/* Filtered Staff & Student Exports */}
      <div className="no-print rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="text-sm font-bold text-[#101B3D] dark:text-white">Export Students &amp; Staff</div>
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <select value={exportStatus} onChange={(e) => setExportStatus(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-1.5">
            <option value="all">All Account Statuses</option>
            <option value="active">Active Only</option>
            <option value="pending_activation">Pending Activation</option>
            <option value="revoked">Revoked Only</option>
          </select>
          <select value={exportExam} onChange={(e) => setExportExam(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-1.5">
            <option value="all">All Exams</option>
            <option value="MHT-CET">MHT-CET</option>
            <option value="NEET">NEET</option>
            <option value="JEE Main">JEE Main</option>
            <option value="JEE Advanced">JEE Advanced</option>
            <option value="HSC">HSC Board</option>
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => (
            <button key={`stu_${fmt}`} type="button" onClick={() => triggerExport('students', fmt)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
              <Download className="h-3.5 w-3.5" /> Students {fmt.toUpperCase()}
            </button>
          ))}
          {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => (
            <button key={`stf_${fmt}`} type="button" onClick={() => triggerExport('staff', fmt)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
              <Download className="h-3.5 w-3.5" /> Staff {fmt.toUpperCase()}
            </button>
          ))}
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
