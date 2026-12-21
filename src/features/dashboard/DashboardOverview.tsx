import React from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { BarChart3, PieChart as PieChartIcon, ClipboardCheck } from 'lucide-react';
import type { AppRole, DashboardSummary } from '../../types/erp';
import { formatBytes, formatINR } from '../../utils/format';
import type { NavRoute } from '../../components/layout/AppShell';
import { EmptyState } from '../../components/ui/EmptyState';

interface DashboardOverviewProps {
  role: AppRole;
  userName: string;
  summary: DashboardSummary | null;
  loading: boolean;
  selectedInstituteName: string;
  onNavigate: (route: NavRoute) => void;
}

const PIE_COLORS = ['#2563EB', '#7C3AED', '#F5B942', '#101B3D'];

function StatCell({
  label,
  value,
  sub,
  accent = 'from-[#2563EB] to-indigo-500',
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
}) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1733] p-5">
      <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${accent}`} aria-hidden="true" />
      <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</div>
      <div className="mt-2 font-display text-2xl font-bold tracking-tight text-[#101B3D] dark:text-white tabular-nums">
        {value}
      </div>
      {sub && <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">{sub}</div>}
    </div>
  );
}

export function DashboardOverview({
  role,
  userName,
  summary,
  loading,
  selectedInstituteName,
  onNavigate,
}: DashboardOverviewProps) {
  if (loading || !summary) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-64 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      </div>
    );
  }

  const isFinancialVisible = role === 'superadmin' || role === 'owner';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Welcome back, {userName.split(' ')[0]}
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Showing records for {selectedInstituteName}
            <span className="mx-1.5" aria-hidden="true">·</span>
            Academic Year 2026-27
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {(role === 'superadmin' || role === 'owner') && (
            <button
              type="button"
              onClick={() => onNavigate('students')}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 transition whitespace-nowrap"
            >
              New Admission
            </button>
          )}
          {(role === 'superadmin' || role === 'owner' || role === 'teacher') && (
            <button
              type="button"
              onClick={() => onNavigate('ai-quiz')}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition whitespace-nowrap"
            >
              AI Quiz Generator
            </button>
          )}
          {role === 'student' && (
            <button
              type="button"
              onClick={() => onNavigate('exams')}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 transition whitespace-nowrap"
            >
              Start Examination
            </button>
          )}
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell
          label={role === 'student' ? 'Enrolled Courses' : 'Total Students'}
          value={role === 'student' ? String(summary.total_courses) : String(summary.total_students)}
          sub={role === 'student' ? 'Active academic track' : `Across ${summary.total_institutes} active institutes`}
          accent="from-[#2563EB] to-cyan-500"
        />
        <StatCell
          label="Today’s Attendance"
          value={`${summary.attendance_rate}%`}
          sub={`${summary.today_present} present · ${summary.today_absent} absent · ${summary.today_late} late`}
          accent="from-emerald-500 to-teal-500"
        />
        {isFinancialVisible ? (
          <>
            <StatCell
              label="Total Fee Collection"
              value={formatINR(summary.total_fee_collection)}
              sub={`Payroll disbursed: ${formatINR(summary.total_payroll_paid)}`}
              accent="from-[#7C3AED] to-fuchsia-500"
            />
            <StatCell
              label="Pending Fees"
              value={formatINR(summary.pending_fees)}
              sub={`${summary.total_teachers} unique teachers · ${summary.active_exams} active exams`}
              accent="from-[#F5B942] to-orange-500"
            />
          </>
        ) : (
          <>
            <StatCell
              label="Shared Faculty"
              value={String(summary.total_teachers)}
              sub="Central directory count"
              accent="from-[#7C3AED] to-fuchsia-500"
            />
            <StatCell
              label="Active Examinations"
              value={String(summary.active_exams)}
              sub="Server-timed assessments"
              accent="from-[#F5B942] to-orange-500"
            />
          </>
        )}
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {isFinancialVisible ? (
          <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Monthly Fee Collection vs Pending
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Consolidated ledger overview in INR</p>
              </div>
            </div>
            {summary.monthly_collection.length === 0 ? (
              <EmptyState
                compact
                icon={BarChart3}
                title="No payments recorded yet"
                description="Monthly collection totals will appear here automatically once fee transactions are saved in PostgreSQL."
                actionLabel="Open Fee Ledger"
                onAction={() => onNavigate('fees')}
              />
            ) : (
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={summary.monthly_collection}>
                    <defs>
                      <linearGradient id="evBarCollected" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#2563EB" />
                        <stop offset="100%" stopColor="#7C3AED" />
                      </linearGradient>
                      <linearGradient id="evBarPending" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#F5B942" />
                        <stop offset="100%" stopColor="#F97316" />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" className="dark:opacity-20" />
                    <XAxis dataKey="month" tick={{ fontSize: 12, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 12, fill: '#64748b' }} tickFormatter={(v) => `₹${Math.round(v / 1000)}k`} />
                    <Tooltip formatter={(val: unknown) => formatINR(Number(val))} />
                    <Bar dataKey="collected" name="Collected" fill="url(#evBarCollected)" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="pending" name="Pending" fill="url(#evBarPending)" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        ) : (
          <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-1">
              Attendance Trend
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">14-day attendance percentage</p>
            {summary.attendance_trend.length === 0 ? (
              <EmptyState
                compact
                icon={ClipboardCheck}
                title="No attendance recorded yet"
                description="Daily attendance trends will plot automatically after sessions are marked."
                actionLabel={role === 'teacher' ? 'Mark Attendance' : undefined}
                onAction={role === 'teacher' ? () => onNavigate('attendance') : undefined}
              />
            ) : (
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={summary.attendance_trend}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" className="dark:opacity-20" />
                    <XAxis dataKey="date" tick={{ fontSize: 12, fill: '#64748b' }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 12, fill: '#64748b' }} tickFormatter={(v) => `${v}%`} />
                    <Tooltip />
                    <Area type="monotone" dataKey="rate" name="Attendance %" stroke="#2563EB" fill="#2563EB" fillOpacity={0.14} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        )}

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white mb-1">
            Course Distribution
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">Active enrollments by track</p>
          {summary.course_distribution.every((c) => c.value === 0) ? (
            <EmptyState
              compact
              icon={PieChartIcon}
              title="No active enrollments"
              description="Enroll students into courses to view track distribution."
              actionLabel={isFinancialVisible ? 'New Admission' : undefined}
              onAction={isFinancialVisible ? () => onNavigate('students') : undefined}
            />
          ) : (
            <>
              <div className="h-[210px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={summary.course_distribution} dataKey="value" nameKey="name" innerRadius={52} outerRadius={78} paddingAngle={3}>
                      {summary.course_distribution.map((_, idx) => (
                        <Cell key={idx} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                {summary.course_distribution.map((c, idx) => (
                  <div key={c.name} className="flex items-center justify-between border-t border-slate-100 dark:border-slate-800 pt-1.5">
                    <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate">
                      <span className="h-2 w-2 rounded-xs shrink-0" style={{ backgroundColor: PIE_COLORS[idx % PIE_COLORS.length] }} />
                      {c.name}
                    </span>
                    <span className="font-mono font-medium tabular-nums">{c.value}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Institute Comparison Table (Admin/Owner) */}
      {isFinancialVisible && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Institute Performance Summary
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Separated records per campus · Storage used: {formatBytes(summary.storage_used_bytes)} / {formatBytes(summary.storage_quota_bytes)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('institutes')}
              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline self-start sm:self-auto"
            >
              Manage institutes
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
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
                {summary.institute_breakdown.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-500">
                      No institutes configured yet. Add an institute to begin tracking campus metrics.
                    </td>
                  </tr>
                ) : (
                  summary.institute_breakdown.map((row) => (
                    <tr key={row.institute_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                      <td className="px-5 py-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">{row.name}</td>
                      <td className="px-5 py-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">{row.location}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{row.students}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">{row.attendance_rate}%</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatINR(row.fee_collected)}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{formatINR(row.fee_pending)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
