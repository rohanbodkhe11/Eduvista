import React, { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  BookOpen,
  CheckCircle2,
  CreditCard,
  Download,
  FileText,
  IndianRupee,
  Loader2,
  Plus,
  Printer,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import type { AppRole, Institute, SalaryModel, StaffPaymentRecord, Teacher } from '../../types/erp';
import { apiFetchBlob, apiRequest } from '../../services/api';
import { formatDate, formatINR } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface PayrollRow extends Omit<StaffPaymentRecord, 'payment_method' | 'payment_date' | 'reference_number'> {
  subject_name?: string | null;
  chapter_name?: string | null;
  description?: string | null;
  payment_mode?: 'cash' | 'online' | string | null;
  payment_method?: string | null;
  reference_number?: string | null;
  receipt_number?: string | null;
  paid_by_name?: string | null;
  teacher_name?: string | null;
  institute_name?: string | null;
  payment_date?: string | null;
}

interface ChapterSuggestion {
  subject_name: string;
  chapter_name: string;
  standard?: string;
}

interface PayrollPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  onNotify: (msg: string) => void;
}

function modelLabel(model: string): string {
  if (model === 'custom') return 'Chapter Wise';
  return model.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function displayMode(row: PayrollRow): 'CASH' | 'ONLINE' | '-' {
  const raw = (row.payment_mode || row.payment_method || '').toLowerCase();
  if (!raw) return '-';
  if (raw === 'cash') return 'CASH';
  return 'ONLINE';
}

async function downloadStaffReceiptPdf(record: PayrollRow): Promise<void> {
  const { blob, filename } = await apiFetchBlob(`/api/payroll/${record.id}/receipt`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `${record.receipt_number || 'staff-payment-receipt'}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

interface StaffReceiptModalProps {
  record: PayrollRow;
  teacherName: string;
  institute?: Institute;
  justPaid?: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

function StaffReceiptModal({ record, teacherName, institute, justPaid = false, onClose, onNotify }: StaffReceiptModalProps) {
  const [downloading, setDownloading] = useState(false);
  const totalPayable = Number(record.net_payable ?? record.base_amount ?? 0);
  const amountPaid = Number(record.amount_paid ?? 0);
  const balanceDue = Math.max(0, totalPayable - amountPaid);
  const mode = displayMode(record);
  const receiptNo = record.receipt_number || `PAY-${record.id.slice(0, 8).toUpperCase()}`;
  const instName = record.institute_name || institute?.name || 'Institute';
  const instAddress = [institute?.address, institute?.location].filter(Boolean).join(', ');

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadStaffReceiptPdf(record);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to download staff payment receipt.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="print-only-modal fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
      <div className="print-card w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-5 my-auto max-h-[92vh] overflow-y-auto">
        {justPaid && (
          <div className="no-print flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/30 px-4 py-3 text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <div className="text-xs">
              <div className="font-bold">Staff Payment Recorded</div>
              <div>
                Receipt <span className="font-mono font-semibold">{receiptNo}</span> is ready to download or print.
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="space-y-1">
            <div className="font-display text-lg font-bold text-[#101B3D] dark:text-white">{instName}</div>
            {instAddress && <div className="text-xs text-slate-500">{instAddress}</div>}
            <div className="text-xs text-slate-500">
              {[institute?.contact_phone ? `Ph: ${institute.contact_phone}` : '', institute?.email || '']
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
          <div className="flex items-start gap-2">
            <div className="rounded-lg border border-teal-200 bg-teal-50/70 dark:border-teal-900 dark:bg-teal-950/30 px-3.5 py-2 text-center">
              <div className="text-[10px] font-bold tracking-wider text-teal-800 dark:text-teal-300">STAFF PAYMENT RECEIPT</div>
              <div className="font-mono text-sm font-bold text-[#101B3D] dark:text-white">{receiptNo}</div>
              <div className={`text-[10px] font-bold uppercase ${record.status === 'paid' ? 'text-emerald-600' : 'text-amber-600'}`}>
                {record.status}
              </div>
            </div>
            <button type="button" onClick={onClose} className="no-print p-1 text-slate-400 hover:text-slate-600" aria-label="Close receipt">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 p-4">
          <div>
            <span className="text-slate-500">Faculty Name:</span>{' '}
            <strong className="text-[#101B3D] dark:text-white">{teacherName}</strong>
          </div>
          <div>
            <span className="text-slate-500">Period:</span> <span className="font-mono font-semibold">{record.period_label}</span>
          </div>
          <div>
            <span className="text-slate-500">Subject:</span> <strong>{record.subject_name || '-'}</strong>
          </div>
          <div>
            <span className="text-slate-500">Chapter:</span> <strong>{record.chapter_name || '-'}</strong>
          </div>
          <div>
            <span className="text-slate-500">Payout Basis:</span>{' '}
            <span>
              {modelLabel(record.model)} (Units: {record.units_count})
            </span>
          </div>
          <div>
            <span className="text-slate-500">Payment Date:</span> <span>{record.payment_date ? formatDate(record.payment_date) : '-'}</span>
          </div>
        </div>

        {record.description && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/30 p-3.5 text-xs">
            <div className="font-semibold text-slate-500 uppercase tracking-wide text-[10px] mb-1">Description / Work Notes</div>
            <div className="text-slate-700 dark:text-slate-200 whitespace-pre-wrap">{record.description}</div>
          </div>
        )}

        <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 flex justify-between">
            <span className="text-slate-500">Total Payable Amount</span>
            <span className="font-mono tabular-nums">{formatINR(totalPayable)}</span>
          </div>
          <div className="px-4 py-3 flex justify-between bg-emerald-50/70 dark:bg-emerald-950/20">
            <span className="font-semibold text-emerald-900 dark:text-emerald-200">Amount Paid</span>
            <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">{formatINR(amountPaid)}</span>
          </div>
          <div className="px-4 py-2.5 flex justify-between">
            <span className="font-medium text-slate-600 dark:text-slate-300">Remaining Balance</span>
            <span className={`font-mono font-semibold tabular-nums ${balanceDue > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>
              {formatINR(balanceDue)}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-300">
          <div>
            <span className="text-slate-500">Payment Method:</span> <strong className="uppercase">{mode}</strong>
          </div>
          <div>
            <span className="text-slate-500">Reference / UTR ID:</span>{' '}
            <span className="font-mono">{record.reference_number || (mode === 'CASH' ? 'Cash Voucher' : '-')}</span>
          </div>
          <div className="sm:col-span-2">
            <span className="text-slate-500">Authorized / Paid By:</span> <span>{record.paid_by_name || 'Authorized Staff'}</span>
          </div>
        </div>

        <div className="no-print flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800 pt-4">
          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 disabled:opacity-50"
          >
            {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Download Receipt PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Printer className="h-3.5 w-3.5" /> Print Receipt
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[#101B3D] dark:bg-white text-white dark:text-[#101B3D] px-4 py-2 text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

export function PayrollPage({ role, institutes, selectedInstituteId, onNotify }: PayrollPageProps) {
  const canPay = role === 'superadmin' || role === 'owner';

  const [records, setRecords] = useState<PayrollRow[]>([]);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [chapterSuggestions, setChapterSuggestions] = useState<ChapterSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'paid' | 'partial' | 'pending'>('all');

  // Create Chapter-Wise / Standard Payout Modal
  const [openCreate, setOpenCreate] = useState(false);
  const [savingCreate, setSavingCreate] = useState(false);
  const [createError, setCreateError] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [instId, setInstId] = useState('');
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [model, setModel] = useState<SalaryModel>('custom');
  const [subjectName, setSubjectName] = useState('');
  const [chapterName, setChapterName] = useState('');
  const [description, setDescription] = useState('');
  const [units, setUnits] = useState(1);
  const [baseAmount, setBaseAmount] = useState<string>('');
  const [paidAmount, setPaidAmount] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<'cash' | 'online'>('cash');
  const [referenceNumber, setReferenceNumber] = useState('');

  // Quick Pay Balance Modal (for existing pending/partial rows)
  const [payTarget, setPayTarget] = useState<PayrollRow | null>(null);
  const [payAmount, setPayAmount] = useState<string>('');
  const [payMode, setPayMode] = useState<'cash' | 'online'>('cash');
  const [payRef, setPayRef] = useState('');
  const [payDesc, setPayDesc] = useState('');
  const [payError, setPayError] = useState('');
  const [savingPay, setSavingPay] = useState(false);

  // Receipt Modal
  const [activeReceipt, setActiveReceipt] = useState<{ record: PayrollRow; justPaid: boolean } | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [pRes, tRes] = await Promise.all([
        apiRequest<{ items: PayrollRow[] }>(`/api/payroll?instituteId=${selectedInstituteId}`),
        apiRequest<{ items: Teacher[] }>('/api/teachers'),
      ]);
      setRecords(pRes.items || []);
      setTeachers(tRes.items || []);
      if (!teacherId && tRes.items?.[0]) setTeacherId(tRes.items[0].id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load payroll records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [selectedInstituteId]);

  useEffect(() => {
    if (selectedInstituteId && selectedInstituteId !== 'all') {
      setInstId(selectedInstituteId);
    } else if (!instId && institutes[0]) {
      setInstId(institutes[0].id);
    }
  }, [institutes, selectedInstituteId, instId]);

  useEffect(() => {
    if (!canPay) return;
    apiRequest<{ chapters?: ChapterSuggestion[] }>('/api/question-bank/summary')
      .then((res) => setChapterSuggestions(res.chapters || []))
      .catch(() => {
        // Optional autocomplete; free-text subject/chapter entry always works
      });
  }, [canPay]);

  const subjectOptions = useMemo(
    () => Array.from(new Set(chapterSuggestions.map((c) => c.subject_name).filter(Boolean))).sort(),
    [chapterSuggestions]
  );

  const chapterOptions = useMemo(() => {
    const filtered = subjectName.trim()
      ? chapterSuggestions.filter((c) => c.subject_name.toLowerCase() === subjectName.trim().toLowerCase())
      : chapterSuggestions;
    return Array.from(new Set(filtered.map((c) => c.chapter_name).filter(Boolean))).sort();
  }, [chapterSuggestions, subjectName]);

  const teacherNameById = useMemo(() => {
    const map = new Map<string, string>();
    teachers.forEach((t) => map.set(t.id, t.full_name));
    return map;
  }, [teachers]);

  const instituteById = useMemo(() => {
    const map = new Map<string, Institute>();
    institutes.forEach((i) => map.set(i.id, i));
    return map;
  }, [institutes]);

  const getTeacherName = (r: PayrollRow) => r.teacher_name || teacherNameById.get(r.teacher_id) || 'Faculty';
  const getInstituteName = (r: PayrollRow) => r.institute_name || instituteById.get(r.institute_id)?.name || r.institute_id;

  const filteredRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      const hay = [
        getTeacherName(r),
        getInstituteName(r),
        r.period_label,
        r.subject_name || '',
        r.chapter_name || '',
        r.description || '',
        r.receipt_number || '',
        r.reference_number || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [records, search, statusFilter, teacherNameById, instituteById]);

  const totals = useMemo(() => {
    let payable = 0;
    let paid = 0;
    let receipts = 0;
    for (const r of records) {
      payable += Number(r.net_payable ?? r.base_amount ?? 0);
      paid += Number(r.amount_paid ?? 0);
      if (r.receipt_number || Number(r.amount_paid ?? 0) > 0) receipts += 1;
    }
    return { payable, paid, due: Math.max(0, payable - paid), receipts };
  }, [records]);

  const openNewPaymentModal = () => {
    setCreateError('');
    setSubjectName('');
    setChapterName('');
    setDescription('');
    setUnits(1);
    setBaseAmount('');
    setPaidAmount('');
    setPaymentMode('cash');
    setReferenceNumber('');
    setModel('custom');
    if (selectedInstituteId && selectedInstituteId !== 'all') setInstId(selectedInstituteId);
    else if (!instId && institutes[0]) setInstId(institutes[0].id);
    if (!teacherId && teachers[0]) setTeacherId(teachers[0].id);
    setOpenCreate(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    const base = Number(baseAmount);
    const paid = paidAmount.trim() === '' ? 0 : Number(paidAmount);

    if (!teacherId) {
      setCreateError('Please select a faculty member.');
      return;
    }
    if (!Number.isFinite(base) || base <= 0) {
      setCreateError('Please enter a valid Total Payable amount greater than 0.');
      return;
    }
    if (!Number.isFinite(paid) || paid < 0) {
      setCreateError('Paid amount cannot be negative.');
      return;
    }
    if (paid > base) {
      setCreateError('Amount paying now cannot exceed total payable amount.');
      return;
    }

    setSavingCreate(true);
    try {
      const res = await apiRequest<{ item: PayrollRow }>('/api/payroll/chapter-payment', {
        method: 'POST',
        body: JSON.stringify({
          teacher_id: teacherId,
          institute_id: instId || institutes[0]?.id,
          period_label: period.trim(),
          model,
          subject_name: subjectName.trim() || null,
          chapter_name: chapterName.trim() || null,
          description: description.trim() || null,
          units_count: Number(units) || 1,
          base_amount: base,
          amount_paid: paid,
          payment_mode: paymentMode,
          reference_number: paymentMode === 'online' ? referenceNumber.trim() || null : null,
        }),
      });
      setOpenCreate(false);
      await load();
      if (paid > 0 && res.item) {
        setActiveReceipt({ record: res.item, justPaid: true });
        onNotify(`Payment recorded. Receipt ${res.item.receipt_number || ''} generated.`);
      } else {
        onNotify('Chapter-wise staff allocation saved as pending.');
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to record staff payment.');
    } finally {
      setSavingCreate(false);
    }
  };

  const openPayModal = (row: PayrollRow) => {
    const net = Number(row.net_payable ?? row.base_amount ?? 0);
    const due = Math.max(0, Math.round((net - Number(row.amount_paid ?? 0)) * 100) / 100);
    setPayTarget(row);
    setPayAmount(due > 0 ? String(due) : '');
    setPayMode('cash');
    setPayRef(row.reference_number || '');
    setPayDesc(row.description || '');
    setPayError('');
  };

  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setPayError('');
    const amt = Number(payAmount);
    const net = Number(payTarget.net_payable ?? payTarget.base_amount ?? 0);
    const due = Math.max(0, net - Number(payTarget.amount_paid ?? 0));

    if (!Number.isFinite(amt) || amt <= 0) {
      setPayError('Enter a payment amount greater than 0.');
      return;
    }
    if (amt > due + 0.01) {
      setPayError(`Amount cannot exceed remaining balance due (${formatINR(due)}).`);
      return;
    }

    setSavingPay(true);
    try {
      const res = await apiRequest<{ item: PayrollRow }>(`/api/payroll/${payTarget.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          amount: amt,
          payment_mode: payMode,
          reference_number: payMode === 'online' ? payRef.trim() || null : null,
          description: payDesc.trim() || null,
        }),
      });
      setPayTarget(null);
      await load();
      if (res.item) {
        setActiveReceipt({ record: res.item, justPaid: true });
        onNotify(`Payment successful. Receipt ${res.item.receipt_number || ''} updated.`);
      }
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'Unable to process payment.');
    } finally {
      setSavingPay(false);
    }
  };

  const handleDownloadRow = async (row: PayrollRow) => {
    setDownloadingId(row.id);
    try {
      await downloadStaffReceiptPdf(row);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to download receipt PDF.');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <EduVistaDocumentHeader printOnly documentTitle="Staff Chapter-Wise Salary & Payment Register" />

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Staff Salary & Chapter-Wise Payroll</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Pay faculty per chapter or standard schedule with Cash/Online tracking and automatic PDF payment receipts.
          </p>
        </div>
        {canPay && teachers.length > 0 && (
          <button
            type="button"
            onClick={openNewPaymentModal}
            className="no-print inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 self-start shadow-xs"
          >
            <Plus className="h-4 w-4" />
            New Chapter Payment
          </button>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Total Payable</span>
            <IndianRupee className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-1.5 font-display text-xl font-bold text-slate-900 dark:text-white tabular-nums">{formatINR(totals.payable)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Total Paid</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-1.5 font-display text-xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">{formatINR(totals.paid)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Balance Due</span>
            <Wallet className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-1.5 font-display text-xl font-bold text-amber-600 dark:text-amber-400 tabular-nums">{formatINR(totals.due)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Receipts Issued</span>
            <FileText className="h-4 w-4 text-teal-500" />
          </div>
          <div className="mt-1.5 font-display text-xl font-bold text-slate-900 dark:text-white tabular-nums">{totals.receipts}</div>
        </div>
      </div>

      {/* Search & Filter */}
      <div className="no-print flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by faculty, subject, chapter, description, or receipt no..."
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/30"
          />
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {(['all', 'paid', 'partial', 'pending'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-lg px-3 py-2 text-xs font-semibold capitalize border transition-colors ${
                statusFilter === st
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-sm text-slate-500 gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading payroll records...
          </div>
        ) : filteredRecords.length === 0 ? (
          <EmptyState
            icon={Banknote}
            title={records.length === 0 ? 'No payroll records yet' : 'No matching payments found'}
            description={
              teachers.length === 0
                ? 'Add teachers to the Shared Teachers Directory before recording chapter-wise payments.'
                : records.length === 0
                ? 'Record chapter-wise, fixed monthly, per-lecture, or per-hour payouts with instant PDF receipts.'
                : 'Try adjusting your search or status filter.'
            }
            actionLabel={canPay && teachers.length > 0 && records.length === 0 ? 'New Chapter Payment' : undefined}
            onAction={canPay && teachers.length > 0 && records.length === 0 ? openNewPaymentModal : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3">Faculty</th>
                  <th className="px-4 py-3">Chapter / Subject & Notes</th>
                  <th className="px-4 py-3">Institute & Period</th>
                  <th className="px-4 py-3 text-right">Total Payable</th>
                  <th className="px-4 py-3 text-right">Paid</th>
                  <th className="px-4 py-3">Mode / Receipt</th>
                  <th className="px-4 py-3 text-right">Status & Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredRecords.map((r) => {
                  const net = Number(r.net_payable ?? r.base_amount ?? 0);
                  const paid = Number(r.amount_paid ?? 0);
                  const due = Math.max(0, net - paid);
                  const mode = displayMode(r);
                  const hasReceipt = paid > 0 || Boolean(r.receipt_number);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3 font-medium whitespace-nowrap text-slate-900 dark:text-white">
                        {getTeacherName(r)}
                        <div className="text-[11px] font-normal text-slate-500 capitalize">
                          {modelLabel(r.model)} ({r.units_count})
                        </div>
                      </td>
                      <td className="px-4 py-3 min-w-[200px] max-w-[300px]">
                        {r.chapter_name || r.subject_name ? (
                          <div className="flex items-start gap-1.5">
                            <BookOpen className="h-3.5 w-3.5 text-teal-600 mt-0.5 shrink-0" />
                            <div>
                              <div className="font-medium text-xs text-slate-800 dark:text-slate-100">
                                {r.chapter_name || r.subject_name}
                              </div>
                              {r.chapter_name && r.subject_name && (
                                <div className="text-[11px] text-slate-500">{r.subject_name}</div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">General payout</span>
                        )}
                        {r.description && (
                          <div className="mt-1 text-[11px] text-slate-500 line-clamp-2">{r.description}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="text-xs text-slate-700 dark:text-slate-300">{getInstituteName(r)}</div>
                        <div className="font-mono text-[11px] text-slate-500">{r.period_label}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">{formatINR(net)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="text-emerald-700 dark:text-emerald-400 font-semibold">{formatINR(paid)}</div>
                        {due > 0 && <div className="text-[11px] text-amber-600">Due: {formatINR(due)}</div>}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {hasReceipt ? (
                          <div className="space-y-0.5">
                            <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                              {mode === 'ONLINE' ? <CreditCard className="h-3 w-3 text-blue-500" /> : <Banknote className="h-3 w-3 text-emerald-500" />}
                              {mode}
                            </div>
                            {r.receipt_number && (
                              <div className="font-mono text-[11px] text-teal-700 dark:text-teal-400">{r.receipt_number}</div>
                            )}
                            {r.reference_number && (
                              <div className="font-mono text-[10px] text-slate-400 truncate max-w-[130px]">{r.reference_number}</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Unpaid</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          <span
                            className={`text-[11px] font-semibold capitalize px-2 py-0.5 rounded-full ${
                              r.status === 'paid'
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : r.status === 'partial'
                                ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                                : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                            }`}
                          >
                            {r.status}
                          </span>
                          {canPay && due > 0.01 && (
                            <button
                              type="button"
                              onClick={() => openPayModal(r)}
                              className="no-print inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-500"
                            >
                              <Wallet className="h-3 w-3" /> Make Payment
                            </button>
                          )}
                          {hasReceipt && (
                            <>
                              <button
                                type="button"
                                onClick={() => setActiveReceipt({ record: r, justPaid: false })}
                                className="no-print inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                                title="View / Print Receipt"
                              >
                                <Printer className="h-3 w-3" /> Receipt
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDownloadRow(r)}
                                disabled={downloadingId === r.id}
                                className="no-print inline-flex items-center gap-1 rounded-md border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/30 text-teal-700 dark:text-teal-300 px-2 py-1 text-[11px] font-semibold hover:bg-teal-100 disabled:opacity-50"
                                title="Download PDF Receipt"
                              >
                                {downloadingId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                                PDF
                              </button>
                            </>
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

      {/* Create Chapter-Wise Staff Payment Modal */}
      {openCreate && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form
            onSubmit={handleCreateSubmit}
            className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4 my-auto max-h-[92vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">New Staff Payment (Chapter-Wise)</h2>
                <p className="text-xs text-slate-500">Create an allocation and optionally pay now to generate a PDF receipt.</p>
              </div>
              <button type="button" onClick={() => setOpenCreate(false)} aria-label="Close modal">
                <X className="h-5 w-5 text-slate-400 hover:text-slate-600" />
              </button>
            </div>

            {createError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {createError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Faculty Member</label>
                <select
                  value={teacherId}
                  onChange={(e) => setTeacherId(e.target.value)}
                  required
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                >
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.full_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Institute</label>
                <select
                  value={instId}
                  onChange={(e) => setInstId(e.target.value)}
                  required
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                >
                  {institutes.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Period (YYYY-MM)</label>
                <input
                  value={period}
                  onChange={(e) => setPeriod(e.target.value)}
                  placeholder="2026-12"
                  required
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Payment Basis</label>
                <select
                  value={model}
                  onChange={(e) => setModel(e.target.value as SalaryModel)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                >
                  <option value="custom">Chapter Wise</option>
                  <option value="per_lecture">Per Lecture</option>
                  <option value="per_hour">Per Hour</option>
                  <option value="monthly_fixed">Monthly Fixed</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Units / Chapters</label>
                <input
                  type="number"
                  min={0.5}
                  step={0.5}
                  value={units}
                  onChange={(e) => setUnits(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Subject</label>
                <input
                  list="payroll-subject-options"
                  value={subjectName}
                  onChange={(e) => setSubjectName(e.target.value)}
                  placeholder="e.g., Physics"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
                />
                <datalist id="payroll-subject-options">
                  {subjectOptions.map((s) => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Chapter Name</label>
                <input
                  list="payroll-chapter-options"
                  value={chapterName}
                  onChange={(e) => setChapterName(e.target.value)}
                  placeholder="e.g., Rotational Dynamics"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
                />
                <datalist id="payroll-chapter-options">
                  {chapterOptions.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Description / Work Notes</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Completed chapter lectures, notes, MCQ test discussion..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm resize-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Total Payable (₹)</label>
                <input
                  type="number"
                  min={1}
                  step="0.01"
                  required
                  value={baseAmount}
                  onChange={(e) => setBaseAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-semibold text-slate-500">Amount Paying Now (₹)</label>
                  <button
                    type="button"
                    onClick={() => setPaidAmount(baseAmount)}
                    className="text-[11px] font-semibold text-teal-600 hover:text-teal-500"
                  >
                    Pay Full
                  </button>
                </div>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={paidAmount}
                  onChange={(e) => setPaidAmount(e.target.value)}
                  placeholder="0.00 (leave 0 for pending)"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-[11px] font-semibold text-slate-500">Payment Method</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentMode('cash')}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                    paymentMode === 'cash'
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <Banknote className="h-4 w-4" /> Cash
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMode('online')}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                    paymentMode === 'online'
                      ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <CreditCard className="h-4 w-4" /> Online (UPI / Bank)
                </button>
              </div>
              {paymentMode === 'online' && (
                <input
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="UTR / UPI Transaction Reference (optional)"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono"
                />
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setOpenCreate(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingCreate}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 disabled:opacity-50"
              >
                {savingCreate && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {Number(paidAmount) > 0 ? 'Save & Generate Receipt' : 'Save Allocation'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Make Payment Modal (for existing pending/partial rows) */}
      {payTarget && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
          <form
            onSubmit={handlePaySubmit}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Make Staff Payment</h2>
                <p className="text-xs text-slate-500">
                  {getTeacherName(payTarget)} · {payTarget.chapter_name || payTarget.subject_name || payTarget.period_label}
                </p>
              </div>
              <button type="button" onClick={() => setPayTarget(null)} aria-label="Close modal">
                <X className="h-5 w-5 text-slate-400 hover:text-slate-600" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 text-center text-xs">
              <div>
                <div className="text-slate-500">Payable</div>
                <div className="font-mono font-bold tabular-nums">{formatINR(Number(payTarget.net_payable ?? payTarget.base_amount))}</div>
              </div>
              <div>
                <div className="text-slate-500">Paid</div>
                <div className="font-mono font-bold text-emerald-600 tabular-nums">{formatINR(Number(payTarget.amount_paid))}</div>
              </div>
              <div>
                <div className="text-slate-500">Balance</div>
                <div className="font-mono font-bold text-amber-600 tabular-nums">
                  {formatINR(Math.max(0, Number(payTarget.net_payable ?? payTarget.base_amount) - Number(payTarget.amount_paid)))}
                </div>
              </div>
            </div>

            {payError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {payError}
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Amount to Pay (₹)</label>
              <input
                type="number"
                min={0.01}
                step="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-[11px] font-semibold text-slate-500">Payment Method</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPayMode('cash')}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${
                    payMode === 'cash'
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Banknote className="h-4 w-4" /> Cash
                </button>
                <button
                  type="button"
                  onClick={() => setPayMode('online')}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${
                    payMode === 'online'
                      ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <CreditCard className="h-4 w-4" /> Online
                </button>
              </div>
              {payMode === 'online' && (
                <input
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="UTR / Transaction Reference (optional)"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono"
                />
              )}
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Description / Payment Note</label>
              <textarea
                rows={2}
                value={payDesc}
                onChange={(e) => setPayDesc(e.target.value)}
                placeholder="Notes for this payment receipt..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm resize-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPay}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {savingPay && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Pay & Generate Receipt
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Staff Payment Receipt Modal */}
      {activeReceipt && (
        <StaffReceiptModal
          record={activeReceipt.record}
          teacherName={getTeacherName(activeReceipt.record)}
          institute={instituteById.get(activeReceipt.record.institute_id)}
          justPaid={activeReceipt.justPaid}
          onClose={() => setActiveReceipt(null)}
          onNotify={onNotify}
        />
      )}

      <EduVistaDocumentFooter printOnly />
    </div>
  );
}
