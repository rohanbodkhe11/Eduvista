import React, { useEffect, useState } from 'react';
import { Plus, X, Banknote } from 'lucide-react';
import type { AppRole, Institute, SalaryModel, StaffPaymentRecord, Teacher } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { formatINR } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';

interface PayrollPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  onNotify: (msg: string) => void;
}

export function PayrollPage({ role, institutes, selectedInstituteId, onNotify }: PayrollPageProps) {
  const [records, setRecords] = useState<StaffPaymentRecord[]>([]);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [open, setOpen] = useState(false);

  const [teacherId, setTeacherId] = useState('');
  const [instId, setInstId] = useState('');
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [model, setModel] = useState<SalaryModel>('per_lecture');
  const [units, setUnits] = useState(1);
  const [baseAmount, setBaseAmount] = useState(0);
  const [paidAmount, setPaidAmount] = useState(0);

  const load = async () => {
    const [pRes, tRes] = await Promise.all([
      apiRequest<{ items: StaffPaymentRecord[] }>(`/api/payroll?instituteId=${selectedInstituteId}`),
      apiRequest<{ items: Teacher[] }>('/api/teachers'),
    ]);
    setRecords(pRes.items);
    setTeachers(tRes.items);
    if (!teacherId && tRes.items[0]) setTeacherId(tRes.items[0].id);
  };

  useEffect(() => {
    load();
  }, [selectedInstituteId]);

  useEffect(() => {
    if (!instId && institutes[0]) setInstId(institutes[0].id);
  }, [institutes, instId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/payroll', {
      method: 'POST',
      body: JSON.stringify({
        teacher_id: teacherId,
        institute_id: instId || institutes[0]?.id,
        period_label: period,
        model,
        units_count: Number(units),
        base_amount: Number(baseAmount),
        amount_paid: Number(paidAmount),
      }),
    });
    setOpen(false);
    onNotify('Staff salary allocation recorded.');
    load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Staff Salary & Payroll</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Institute-specific payout allocations for fixed, per-lecture, and per-hour faculty models.
          </p>
        </div>
        {(role === 'superadmin' || role === 'owner') && teachers.length > 0 && (
          <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 self-start">
            <Plus className="h-4 w-4" />
            Record Payout
          </button>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {records.length === 0 ? (
          <EmptyState
            icon={Banknote}
            title="No payroll records yet"
            description={
              teachers.length === 0
                ? 'Add teachers to the Shared Teachers Directory before recording salary payouts.'
                : 'Record fixed monthly, per-lecture, or per-hour payouts per institute.'
            }
            actionLabel={(role === 'superadmin' || role === 'owner') && teachers.length > 0 ? 'Record Payout' : undefined}
            onAction={(role === 'superadmin' || role === 'owner') && teachers.length > 0 ? () => setOpen(true) : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Faculty</th>
                  <th className="px-4 py-3">Institute</th>
                  <th className="px-4 py-3">Period</th>
                  <th className="px-4 py-3">Model</th>
                  <th className="px-4 py-3 text-right">Net Payable</th>
                  <th className="px-4 py-3 text-right">Paid</th>
                  <th className="px-4 py-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {records.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-medium whitespace-nowrap">{teachers.find((t) => t.id === r.teacher_id)?.full_name || r.teacher_id}</td>
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">{institutes.find((i) => i.id === r.institute_id)?.name || r.institute_id}</td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums">{r.period_label}</td>
                    <td className="px-4 py-3 text-xs capitalize whitespace-nowrap">{r.model.replace('_', ' ')} ({r.units_count})</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(r.net_payable)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatINR(r.amount_paid)}</td>
                    <td className="px-4 py-3 text-right text-xs font-semibold capitalize">
                      <span className={r.status === 'paid' ? 'text-emerald-600' : r.status === 'partial' ? 'text-amber-600' : 'text-rose-600'}>
                        {r.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleSave} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Record Faculty Payment</h2>
              <button type="button" onClick={() => setOpen(false)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <select value={teacherId} onChange={(e) => setTeacherId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              {teachers.map((t) => <option key={t.id} value={t.id}>{t.full_name}</option>)}
            </select>
            <select value={instId} onChange={(e) => setInstId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            <div className="grid grid-cols-2 gap-3">
              <input value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="YYYY-MM" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono" />
              <select value={model} onChange={(e) => setModel(e.target.value as SalaryModel)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                <option value="monthly_fixed">Monthly Fixed</option>
                <option value="per_lecture">Per Lecture</option>
                <option value="per_hour">Per Hour</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input type="number" value={units} onChange={(e) => setUnits(Number(e.target.value))} placeholder="Units" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
              <input type="number" value={baseAmount} onChange={(e) => setBaseAmount(Number(e.target.value))} placeholder="Base ₹" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
              <input type="number" value={paidAmount} onChange={(e) => setPaidAmount(Number(e.target.value))} placeholder="Paid ₹" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">Save Allocation</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
