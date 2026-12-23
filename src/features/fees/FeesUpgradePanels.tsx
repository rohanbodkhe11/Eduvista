import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Banknote, CheckCircle2, Layers, Loader2, Play, Plus, Trash2, X, XCircle } from 'lucide-react';
import type { AppRole, FeeAccount, Institute } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { formatDate, formatINR } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';

export interface CashRequestRow {
  id: string;
  request_number: string;
  fee_account_id: string;
  student_id: string;
  student_name: string;
  admission_number?: string;
  institute_id: string;
  institute_name: string;
  requested_amount: number;
  confirmed_amount: number | null;
  collection_date?: string | null;
  collector_name?: string | null;
  remarks?: string | null;
  admin_remarks?: string | null;
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled';
  created_at: string;
}

export function CashRequestsPanel({
  role,
  accounts,
  selectedInstituteId,
  onNotify,
  onConfirmed,
}: {
  role: AppRole;
  accounts: FeeAccount[];
  selectedInstituteId: string;
  onNotify: (msg: string) => void;
  onConfirmed: () => Promise<void>;
}) {
  const isStaff = role === 'superadmin' || role === 'owner';
  const [items, setItems] = useState<CashRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [reqAccId, setReqAccId] = useState('');
  const [reqAmount, setReqAmount] = useState('');
  const [reqRemarks, setReqRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [confirmTarget, setConfirmTarget] = useState<CashRequestRow | null>(null);
  const [confAmount, setConfAmount] = useState('');
  const [confDate, setConfDate] = useState(new Date().toISOString().slice(0, 10));
  const [confCollector, setConfCollector] = useState('');
  const [confRemarks, setConfRemarks] = useState('');
  const [confSaving, setConfSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: CashRequestRow[] }>(`/api/fees/cash-requests?instituteId=${selectedInstituteId}`);
      setItems(res.items || []);
    } finally {
      setLoading(false);
    }
  }, [selectedInstituteId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const firstDue = accounts.find((a) => a.balance_due > 0);
    if (!reqAccId && firstDue) {
      setReqAccId(firstDue.id);
      setReqAmount(String(firstDue.balance_due));
    }
  }, [accounts, reqAccId]);

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqAccId || !reqAmount) return;
    setSubmitting(true);
    try {
      const res = await apiRequest<{ item: CashRequestRow; instructions: string }>('/api/fees/cash-requests', {
        method: 'POST',
        body: JSON.stringify({
          fee_account_id: reqAccId,
          requested_amount: Number(reqAmount),
          remarks: reqRemarks.trim() || undefined,
        }),
      });
      onNotify(`Cash request ${res.item.request_number} submitted. Visit your institute office to complete payment.`);
      setReqRemarks('');
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to submit cash request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmTarget) return;
    setConfSaving(true);
    try {
      const res = await apiRequest<{ receipt?: { receipt_number?: string } }>(
        `/api/fees/cash-requests/${confirmTarget.id}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({
            confirmed_amount: Number(confAmount),
            collection_date: confDate,
            collector_name: confCollector.trim() || undefined,
            admin_remarks: confRemarks.trim() || undefined,
          }),
        }
      );
      onNotify(`Cash payment verified! Receipt ${res.receipt?.receipt_number || ''} generated and emailed.`);
      setConfirmTarget(null);
      await load();
      await onConfirmed();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not confirm cash payment.');
    } finally {
      setConfSaving(false);
    }
  };

  const handleReject = async (row: CashRequestRow) => {
    try {
      await apiRequest(`/api/fees/cash-requests/${row.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ admin_remarks: 'Cash not received / request declined' }),
      });
      onNotify(`Request ${row.request_number} rejected.`);
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to reject request.');
    }
  };

  return (
    <div className="space-y-4">
      {!isStaff && accounts.some((a) => a.balance_due > 0) && (
        <form onSubmit={handleSubmitRequest} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="text-sm font-bold text-[#101B3D] dark:text-white">Request Cash Payment at Office</div>
          <p className="text-xs text-slate-500">
            Submit a cash request before visiting the institute office. Your fee balance only updates after authorized staff confirms cash receipt and issues your official PDF receipt.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <select value={reqAccId} onChange={(e) => setReqAccId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
              {accounts.filter((a) => a.balance_due > 0).map((a) => (
                <option key={a.id} value={a.id}>Due: {formatINR(a.balance_due)} ({a.academic_year})</option>
              ))}
            </select>
            <input required type="number" step="0.01" min={1} value={reqAmount} onChange={(e) => setReqAmount(e.target.value)} placeholder="Cash amount (INR)" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs tabular-nums" />
            <input value={reqRemarks} onChange={(e) => setReqRemarks(e.target.value)} placeholder="Planned visit date / notes" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
          </div>
          <button type="submit" disabled={submitting} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Submit Cash Request
          </button>
        </form>
      )}

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-400">Loading cash payment requests...</div>
        ) : items.length === 0 ? (
          <EmptyState icon={Banknote} title="No cash payment requests" description="Cash payment requests submitted by students appear here for staff verification." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Request No</th>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Institute</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-mono font-semibold whitespace-nowrap">
                      <div>{r.request_number}</div>
                      <div className="text-[11px] font-normal text-slate-400">{formatDate(r.created_at)}</div>
                    </td>
                    <td className="px-4 py-3 font-medium">{r.student_name}</td>
                    <td className="px-4 py-3 text-slate-500">{r.institute_name}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(r.confirmed_amount ?? r.requested_amount)}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold capitalize ${
                        r.status === 'confirmed' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' :
                        r.status === 'rejected' ? 'border-rose-200 bg-rose-50 text-rose-700' :
                        'border-amber-200 bg-amber-50 text-amber-700'
                      }`}>{r.status}</span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      {isStaff && r.status === 'pending' && (
                        <>
                          <button
                            type="button"
                            onClick={() => { setConfirmTarget(r); setConfAmount(String(r.requested_amount)); setConfCollector(''); setConfRemarks(''); }}
                            className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Confirm Cash
                          </button>
                          <button type="button" onClick={() => handleReject(r)} className="inline-flex items-center gap-1 font-semibold text-rose-600 hover:underline">
                            <XCircle className="h-3.5 w-3.5" /> Reject
                          </button>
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

      {confirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleConfirm} className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold">Confirm Cash Receipt</h3>
              <button type="button" onClick={() => setConfirmTarget(null)}><X className="h-4 w-4" /></button>
            </div>
            <div className="text-xs text-slate-500">{confirmTarget.request_number} · {confirmTarget.student_name}</div>
            <label className="block text-xs space-y-1"><span>Actual Amount Received (INR) *</span><input required type="number" step="0.01" min={1} value={confAmount} onChange={(e) => setConfAmount(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs tabular-nums" /></label>
            <label className="block text-xs space-y-1"><span>Collection Date *</span><input required type="date" value={confDate} onChange={(e) => setConfDate(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" /></label>
            <label className="block text-xs space-y-1"><span>Authorized Collector Name</span><input value={confCollector} onChange={(e) => setConfCollector(e.target.value)} placeholder="Defaults to your name" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" /></label>
            <label className="block text-xs space-y-1"><span>Verification Remarks</span><input value={confRemarks} onChange={(e) => setConfRemarks(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" /></label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setConfirmTarget(null)} className="rounded-lg border px-3 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={confSaving} className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
                {confSaving ? 'Generating Receipt...' : 'Verify & Issue Receipt'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export function FeeStructuresPanel({
  institutes,
  selectedInstituteId,
  onNotify,
}: {
  institutes: Institute[];
  selectedInstituteId: string;
  onNotify: (msg: string) => void;
}) {
  const [items, setItems] = useState<Array<{ id: string; name: string; institute_id: string; class_standard?: string; admission_fee: number; tuition_fee: number; study_material_fee: number; exam_fee: number; other_charges: number; total_fee: number }>>([]);
  const [instId, setInstId] = useState(institutes[0]?.id || '');
  const [name, setName] = useState('');
  const [std, setStd] = useState('');
  const [admFee, setAdmFee] = useState(0);
  const [tuiFee, setTuiFee] = useState(0);
  const [matFee, setMatFee] = useState(0);
  const [exFee, setExFee] = useState(0);
  const [othFee, setOthFee] = useState(0);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await apiRequest<{ items: typeof items }>(`/api/fees/structures?instituteId=${selectedInstituteId}`);
    setItems(res.items || []);
  }, [selectedInstituteId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!instId && institutes[0]?.id) setInstId(institutes[0].id); }, [instId, institutes]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/fees/structures', {
        method: 'POST',
        body: JSON.stringify({
          institute_id: instId || institutes[0]?.id,
          name: name.trim(),
          class_standard: std.trim() || undefined,
          admission_fee: admFee,
          tuition_fee: tuiFee,
          study_material_fee: matFee,
          exam_fee: exFee,
          other_charges: othFee,
        }),
      });
      setName(''); setStd(''); setAdmFee(0); setTuiFee(0); setMatFee(0); setExFee(0); setOthFee(0);
      onNotify('Fee structure saved.');
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save fee structure.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    await apiRequest(`/api/fees/structures/${id}`, { method: 'DELETE' });
    onNotify('Fee structure deleted.');
    await load();
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleCreate} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="text-sm font-bold flex items-center gap-2"><Layers className="h-4 w-4 text-[#2563EB]" /> Create Dynamic Fee Structure</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <select value={instId} onChange={(e) => setInstId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
            {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Structure name (e.g. HSC 12 PCM 2026-27)" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
          <input value={std} onChange={(e) => setStd(e.target.value)} placeholder="Class / Standard" className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <label className="text-[11px] space-y-1"><span>Admission Fee</span><input type="number" min={0} value={admFee} onChange={(e) => setAdmFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs" /></label>
          <label className="text-[11px] space-y-1"><span>Tuition Fee</span><input type="number" min={0} value={tuiFee} onChange={(e) => setTuiFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs" /></label>
          <label className="text-[11px] space-y-1"><span>Study Materials</span><input type="number" min={0} value={matFee} onChange={(e) => setMatFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs" /></label>
          <label className="text-[11px] space-y-1"><span>Exam Fee</span><input type="number" min={0} value={exFee} onChange={(e) => setExFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs" /></label>
          <label className="text-[11px] space-y-1"><span>Other Charges</span><input type="number" min={0} value={othFee} onChange={(e) => setOthFee(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs" /></label>
        </div>
        <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white">
          <Plus className="h-3.5 w-3.5" /> Save Fee Structure
        </button>
      </form>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {items.length === 0 ? (
          <EmptyState icon={Layers} title="No fee structures configured" description="Create dynamic component-based fee structures per institute and course above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Institute</th>
                  <th className="px-4 py-3 text-right">Tuition</th>
                  <th className="px-4 py-3 text-right">Admission</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-medium">{s.name}{s.class_standard ? <div className="text-[11px] text-slate-400">{s.class_standard}</div> : null}</td>
                    <td className="px-4 py-3 text-slate-500">{institutes.find((i) => i.id === s.institute_id)?.name || s.institute_id}</td>
                    <td className="px-4 py-3 text-right font-mono">{formatINR(s.tuition_fee)}</td>
                    <td className="px-4 py-3 text-right font-mono">{formatINR(s.admission_fee)}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-[#101B3D] dark:text-white">{formatINR(s.total_fee)}</td>
                    <td className="px-4 py-3 text-right"><button type="button" onClick={() => handleDelete(s.id)} className="text-rose-600 hover:underline"><Trash2 className="h-3.5 w-3.5 inline" /></button></td>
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

export function RemindersPanel({
  institutes,
  onNotify,
}: {
  institutes: Institute[];
  onNotify: (msg: string) => void;
}) {
  const [instId, setInstId] = useState(institutes[0]?.id || '');
  const [daysBefore, setDaysBefore] = useState(3);
  const [sendOnDue, setSendOnDue] = useState(true);
  const [overdueEvery, setOverdueEvery] = useState(7);
  const [enabled, setEnabled] = useState(true);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<Array<{ id: string; student_name: string; student_email: string; institute_name: string; reminder_type: string; status: string; sent_at: string }>>([]);

  const loadLogs = useCallback(async () => {
    const res = await apiRequest<{ items: typeof logs }>('/api/fees/reminders/logs');
    setLogs(res.items || []);
  }, []);

  useEffect(() => { loadLogs(); }, [loadLogs]);
  useEffect(() => { if (!instId && institutes[0]?.id) setInstId(institutes[0].id); }, [instId, institutes]);

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/fees/reminders/schedules', {
      method: 'PUT',
      body: JSON.stringify({
        institute_id: instId || institutes[0]?.id,
        days_before_due: daysBefore,
        send_on_due: sendOnDue,
        overdue_interval_days: overdueEvery,
        is_enabled: enabled,
      }),
    });
    onNotify('Automated reminder schedule updated.');
  };

  const handleRunNow = async () => {
    setRunning(true);
    try {
      const res = await apiRequest<{ sent: number; skipped: number; failed: number; scanned: number }>('/api/fees/reminders/run', { method: 'POST' });
      onNotify(`Reminder scan complete: ${res.sent} sent, ${res.skipped} skipped, ${res.failed} failed (of ${res.scanned} installments).`);
      await loadLogs();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Reminder run failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSaveSchedule} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-bold flex items-center gap-2"><Bell className="h-4 w-4 text-[#2563EB]" /> Automated Fee Reminder Schedule</div>
          <button type="button" onClick={handleRunNow} disabled={running} className="inline-flex items-center gap-1.5 rounded-lg bg-[#7C3AED] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
            {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Run Due Reminders Now
          </button>
        </div>
        <p className="text-xs text-slate-500">Backend cron endpoint <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1 rounded">POST /api/fees/reminders/run</code> can be scheduled with <code className="font-mono">CRON_SECRET</code> so reminders send even when no browser is open.</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <select value={instId} onChange={(e) => setInstId(e.target.value)} className="rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs">
            {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
          <label className="text-[11px] space-y-1"><span>Days Before Due Date</span><input type="number" min={0} max={60} value={daysBefore} onChange={(e) => setDaysBefore(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs" /></label>
          <label className="text-[11px] space-y-1"><span>Overdue Repeat Interval (days)</span><input type="number" min={1} max={60} value={overdueEvery} onChange={(e) => setOverdueEvery(Number(e.target.value))} className="w-full rounded border border-slate-200 dark:border-slate-700 bg-transparent px-2 py-1.5 text-xs" /></label>
        </div>
        <div className="flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={sendOnDue} onChange={(e) => setSendOnDue(e.target.checked)} /> Send on due date</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Reminders enabled</label>
        </div>
        <button type="submit" className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white">Save Schedule</button>
      </form>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {logs.length === 0 ? (
          <EmptyState icon={Bell} title="No fee reminders sent yet" description="Automated and manual fee reminders are logged here with delivery status." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Institute</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Email Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-3 font-mono whitespace-nowrap">{formatDate(l.sent_at)}</td>
                    <td className="px-4 py-3 font-medium">{l.student_name}<div className="text-[11px] text-slate-400">{l.student_email}</div></td>
                    <td className="px-4 py-3 text-slate-500">{l.institute_name}</td>
                    <td className="px-4 py-3 capitalize">{l.reminder_type.replace('_', ' ')}</td>
                    <td className="px-4 py-3 font-semibold uppercase">{l.status}</td>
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
