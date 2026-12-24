import React, { useCallback, useEffect, useState } from 'react';
import {
  Banknote,
  Bell,
  CreditCard,
  Download,
  FileText,
  Layers,
  Loader2,
  Mail,
  MessageSquare,
  Pencil,
  Printer,
  RotateCcw,
  Settings2,
  Wallet,
  X,
} from 'lucide-react';
import type { AppRole, FeeAccount, Institute, PaymentMethod, Student } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { queryCache } from '../../services/queryCache';
import { buildWhatsAppLink, downloadCsv, formatDate, formatINR } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';
import {
  ReceiptModal,
  downloadReceiptPdfFile,
  downloadRefundPdfFile,
  type FeeReceiptRecord,
} from './ReceiptModal';
import { CashRequestsPanel, FeeStructuresPanel, RemindersPanel } from './FeesUpgradePanels';

type FeeAccountRow = FeeAccount & {
  student_name?: string;
  admission_number?: string;
  student_phone?: string;
  institute_name?: string;
};

interface FeesPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  onNotify: (msg: string) => void;
  onDataChanged?: () => void | Promise<void>;
}

interface FeesStatus {
  razorpay_configured: boolean;
  razorpay_key_id: string | null;
  storage_mode: string;
}

interface RazorpayWindow extends Window {
  Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
}

function loadRazorpayCheckoutScript(): Promise<boolean> {
  return new Promise((resolve) => {
    const win = window as RazorpayWindow;
    if (win.Razorpay) {
      resolve(true);
      return;
    }
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(true));
      existing.addEventListener('error', () => resolve(false));
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.async = true;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.body.appendChild(s);
  });
}

export function FeesPage({ role, institutes, selectedInstituteId, onNotify, onDataChanged }: FeesPageProps) {
  const isStaff = role === 'superadmin' || role === 'owner';
  const [tab, setTab] = useState<'accounts' | 'history' | 'cash_requests' | 'structures' | 'reminders' | 'settings'>('accounts');

  const [accounts, setAccounts] = useState<FeeAccountRow[]>([]);
  const [receipts, setReceipts] = useState<FeeReceiptRecord[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [gatewayStatus, setGatewayStatus] = useState<FeesStatus | null>(null);
  const [filter, setFilter] = useState<'all' | 'due' | 'paid'>('all');

  // Cash/Offline payment modal
  const [payAccount, setPayAccount] = useState<FeeAccountRow | null>(null);
  const [payModeTab, setPayModeTab] = useState<'cash' | 'razorpay'>('cash');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [installmentLabel, setInstallmentLabel] = useState('');
  const [refNo, setRefNo] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  // Edit Fees modal (supports editing total fee, discount, scholarship & already-paid amount)
  const [editAccount, setEditAccount] = useState<FeeAccountRow | null>(null);
  const [editTotalFee, setEditTotalFee] = useState('');
  const [editDiscount, setEditDiscount] = useState('');
  const [editScholarship, setEditScholarship] = useState('');
  const [editTotalPaid, setEditTotalPaid] = useState('');
  const [editReason, setEditReason] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  // Edit Payment / Receipt modal
  const [editReceipt, setEditReceipt] = useState<FeeReceiptRecord | null>(null);
  const [erAmount, setErAmount] = useState('');
  const [erMethod, setErMethod] = useState<PaymentMethod>('cash');
  const [erLabel, setErLabel] = useState('');
  const [erRef, setErRef] = useState('');
  const [erDate, setErDate] = useState('');
  const [erNotes, setErNotes] = useState('');
  const [erSaving, setErSaving] = useState(false);

  // Active receipt preview modal
  const [activeReceipt, setActiveReceipt] = useState<{ record: FeeReceiptRecord; justPaid: boolean } | null>(null);

  // Refund modal
  const [refundTarget, setRefundTarget] = useState<FeeReceiptRecord | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundRef, setRefundRef] = useState('');
  const [refundSaving, setRefundSaving] = useState(false);

  // Institute Receipt Prefix Settings
  const [settingsInstId, setSettingsInstId] = useState(institutes[0]?.id || '');
  const [cfgPrefix, setCfgPrefix] = useState('');
  const [cfgYear, setCfgYear] = useState('2026-27');
  const [cfgAddress, setCfgAddress] = useState('');
  const [cfgPhone, setCfgPhone] = useState('');
  const [cfgEmail, setCfgEmail] = useState('');
  const [cfgGstin, setCfgGstin] = useState('');
  const [cfgLogo, setCfgLogo] = useState('');
  const [cfgSaving, setCfgSaving] = useState(false);

  const abortRef = React.useRef<AbortController | null>(null);

  const load = useCallback(async (force = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const cacheKey = `fees:${selectedInstituteId}`;
    const hit = queryCache.get<{
      accounts: FeeAccountRow[];
      receipts: FeeReceiptRecord[];
      students: Student[];
      gatewayStatus: FeesStatus | null;
    }>(cacheKey);
    if (hit) {
      setAccounts(hit.data.accounts);
      setReceipts(hit.data.receipts);
      setStudents(hit.data.students);
      if (hit.data.gatewayStatus) setGatewayStatus(hit.data.gatewayStatus);
      if (!force && Date.now() - hit.updatedAt < 15_000) return;
    }

    try {
      const [fRes, rRes, sRes, stRes] = await Promise.all([
        apiRequest<{ accounts: FeeAccountRow[] }>(`/api/fees?instituteId=${selectedInstituteId}`, { signal: controller.signal }),
        apiRequest<{ items: FeeReceiptRecord[] }>(`/api/receipts?instituteId=${selectedInstituteId}`, { signal: controller.signal }),
        isStaff
          ? apiRequest<{ items: Student[] }>(`/api/students?instituteId=${selectedInstituteId}&limit=100`, { signal: controller.signal }).catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
        apiRequest<FeesStatus>('/api/fees/status', { signal: controller.signal }).catch(() => null),
      ]);
      if (controller.signal.aborted) return;
      const payload = {
        accounts: fRes.accounts || [],
        receipts: rRes.items || [],
        students: sRes.items || [],
        gatewayStatus: stRes,
      };
      queryCache.set(cacheKey, payload);
      setAccounts(payload.accounts);
      setReceipts(payload.receipts);
      setStudents(payload.students);
      if (stRes) setGatewayStatus(stRes);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) return;
    }
  }, [selectedInstituteId, isStaff]);

  useEffect(() => {
    void load(false);
    return () => abortRef.current?.abort();
  }, [load]);

  useEffect(() => {
    if (!settingsInstId && institutes[0]?.id) {
      setSettingsInstId(institutes[0].id);
      return;
    }
    const inst = institutes.find((i) => i.id === settingsInstId) as (Institute & { gstin?: string; logo_url?: string }) | undefined;
    if (inst) {
      setCfgPrefix(inst.receipt_prefix || inst.code || 'RCP');
      setCfgYear(inst.academic_year || '2026-27');
      setCfgAddress(inst.address || '');
      setCfgPhone(inst.contact_phone || '');
      setCfgEmail(inst.email || '');
      setCfgGstin(inst.gstin || '');
      setCfgLogo(inst.logo_url || '');
    }
  }, [settingsInstId, institutes]);

  const stuOf = (id: string) => students.find((s) => s.id === id);
  const instName = (id: string) => institutes.find((i) => i.id === id)?.name || id;

  const visibleAccounts = accounts.filter((a) => {
    if (filter === 'due') return a.balance_due > 0;
    if (filter === 'paid') return a.balance_due === 0;
    return true;
  });

  const openPaymentModal = (acc: FeeAccountRow, preferred: 'cash' | 'razorpay') => {
    setPayAccount(acc);
    setPayModeTab(preferred);
    setAmount(String(acc.balance_due));
    setMethod('cash');
    setInstallmentLabel('');
    setRefNo('');
    setNotes('');
  };

  const openEditAccountModal = (acc: FeeAccountRow) => {
    setEditAccount(acc);
    setEditTotalFee(String(acc.total_fee ?? acc.net_payable ?? 0));
    setEditDiscount(String(acc.discount_amount ?? 0));
    setEditScholarship(String(acc.scholarship_amount ?? 0));
    setEditTotalPaid(String(acc.total_paid ?? 0));
    setEditReason('');
  };

  const openEditReceiptModal = (r: FeeReceiptRecord) => {
    setEditReceipt(r);
    setErAmount(String(r.amount_received ?? 0));
    const m = (r.payment_method || 'cash').toLowerCase() as PaymentMethod;
    setErMethod(['cash', 'upi', 'bank_transfer', 'cheque', 'razorpay', 'other'].includes(m) ? m : 'cash');
    setErLabel(r.installment_label || '');
    setErRef(r.payment_reference || r.razorpay_payment_id || '');
    setErDate((r.payment_timestamp || r.issued_at || new Date().toISOString()).slice(0, 10));
    setErNotes(r.notes || '');
  };

  const syncAllDashboards = async () => {
    queryCache.invalidate('fees:');
    queryCache.invalidate('workspace:');
    await load(true);
    if (onDataChanged) await onDataChanged();
  };

  const handleSaveFeeEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editAccount) return;
    setEditSaving(true);
    try {
      await apiRequest(`/api/fees/accounts/${editAccount.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          total_fee: Number(editTotalFee),
          discount_amount: Number(editDiscount || 0),
          scholarship_amount: Number(editScholarship || 0),
          total_paid: Number(editTotalPaid || 0),
          reason: editReason.trim() || undefined,
        }),
      });
      setEditAccount(null);
      onNotify('Fees updated across both Admin and Student dashboards.');
      await syncAllDashboards();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update fees.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleSaveReceiptEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editReceipt) return;
    setErSaving(true);
    try {
      await apiRequest(`/api/fees/receipts/${editReceipt.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          amount: Number(erAmount),
          payment_method: erMethod,
          installment_label: erLabel.trim() || null,
          reference_number: erRef.trim() || null,
          payment_date: erDate || undefined,
          notes: erNotes.trim() || null,
        }),
      });
      setEditReceipt(null);
      onNotify(`Receipt ${editReceipt.receipt_number} updated. Dashboards and PDF synced.`);
      await syncAllDashboards();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update payment record.');
    } finally {
      setErSaving(false);
    }
  };

  const handleRecordCashPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payAccount) return;
    setSaving(true);
    try {
      const idempotencyKey = `pay_${payAccount.id}_${Date.now()}`;
      const res = await apiRequest<{ receipt: FeeReceiptRecord; duplicate: boolean }>('/api/fees/cash-payment', {
        method: 'POST',
        body: JSON.stringify({
          idempotency_key: idempotencyKey,
          fee_account_id: payAccount.id,
          amount: Number(amount),
          payment_method: method,
          installment_label: installmentLabel.trim() || undefined,
          reference_number: refNo.trim() || undefined,
          notes: notes.trim() || undefined,
        }),
      });
      setPayAccount(null);
      setActiveReceipt({ record: res.receipt, justPaid: !res.duplicate });
      onNotify(`Payment confirmed. Receipt ${res.receipt.receipt_number} generated.`);
      await syncAllDashboards();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Payment failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleRazorpayCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payAccount) return;
    setSaving(true);
    try {
      const order = await apiRequest<{ order_id: string; amount: number; currency: string; key_id: string }>(
        '/api/fees/razorpay/create-order',
        {
          method: 'POST',
          body: JSON.stringify({
            fee_account_id: payAccount.id,
            amount: Number(amount),
            installment_label: installmentLabel.trim() || 'Online Fee Payment',
            notes: notes.trim() || undefined,
          }),
        }
      );

      const loaded = await loadRazorpayCheckoutScript();
      if (!loaded || !(window as RazorpayWindow).Razorpay) {
        onNotify('Unable to load Razorpay Checkout. Check your network connection.');
        setSaving(false);
        return;
      }

      const stu = stuOf(payAccount.student_id);
      const RzpCtor = (window as RazorpayWindow).Razorpay!;
      const instance = new RzpCtor({
        key: order.key_id,
        amount: order.amount,
        currency: order.currency,
        name: instName(payAccount.institute_id),
        description: installmentLabel.trim() || 'Student Fee Payment',
        order_id: order.order_id,
        prefill: {
          name: stu?.full_name || '',
        },
        handler: async (response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          try {
            const verified = await apiRequest<{ receipt: FeeReceiptRecord; duplicate: boolean }>(
              '/api/fees/razorpay/verify',
              {
                method: 'POST',
                body: JSON.stringify(response),
              }
            );
            setPayAccount(null);
            setActiveReceipt({ record: verified.receipt, justPaid: !verified.duplicate });
            onNotify(`Razorpay payment verified! Receipt ${verified.receipt.receipt_number} generated.`);
            await syncAllDashboards();
          } catch (err) {
            onNotify(err instanceof Error ? err.message : 'Payment verification failed.');
          } finally {
            setSaving(false);
          }
        },
        modal: {
          ondismiss: () => {
            setSaving(false);
            apiRequest('/api/fees/razorpay/cancel', {
              method: 'POST',
              body: JSON.stringify({ razorpay_order_id: order.order_id }),
            }).catch(() => {});
            onNotify('Payment cancelled. No receipt was issued.');
          },
        },
      });
      instance.open();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not initiate Razorpay order.');
      setSaving(false);
    }
  };

  const handleIssueRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundTarget) return;
    setRefundSaving(true);
    try {
      await apiRequest(`/api/fees/receipts/${refundTarget.id}/refund`, {
        method: 'POST',
        body: JSON.stringify({
          amount: Number(refundAmount),
          reason: refundReason.trim(),
          reference_number: refundRef.trim() || undefined,
        }),
      });
      onNotify('Refund recorded and Credit Note PDF generated. Original receipt preserved.');
      setRefundTarget(null);
      setRefundAmount('');
      setRefundReason('');
      setRefundRef('');
      await syncAllDashboards();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Refund failed.');
    } finally {
      setRefundSaving(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsInstId) return;
    setCfgSaving(true);
    try {
      await apiRequest(`/api/institutes/${settingsInstId}/receipt-settings`, {
        method: 'PATCH',
        body: JSON.stringify({
          receipt_prefix: cfgPrefix.trim().toUpperCase(),
          academic_year: cfgYear.trim(),
          address: cfgAddress.trim() || null,
          contact_phone: cfgPhone.trim() || null,
          email: cfgEmail.trim() || null,
          gstin: cfgGstin.trim() || null,
          logo_url: cfgLogo.trim() || null,
        }),
      });
      onNotify('Institute receipt prefix and header details saved.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setCfgSaving(false);
    }
  };

  const totalCollected = accounts.reduce((a, b) => a + b.total_paid, 0);
  const totalDue = accounts.reduce((a, b) => a + b.balance_due, 0);

  return (
    <div className="space-y-6">
      <EduVistaDocumentHeader
        printOnly
        documentTitle="Fee Ledger & Payment Statement"
        instituteName={selectedInstituteId === 'all' ? 'All Configured Institutes' : instName(selectedInstituteId)}
        instituteLocation={selectedInstituteId === 'all' ? undefined : institutes.find((i) => i.id === selectedInstituteId)?.location}
      />
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            {role === 'student' ? 'My Fees & Payment Receipts' : 'Fees, Receipts & Payments'}
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Automatic sequential A4 PDF receipts for every verified Razorpay and Cash payment.
          </p>
        </div>
        <div className="no-print flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => window.print()}
            disabled={accounts.length === 0 && receipts.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
          >
            <Printer className="h-3.5 w-3.5" /> Print Statement
          </button>
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                'eduvista_fee_receipts.csv',
                receipts.map((r) => ({
                  ReceiptNo: r.receipt_number,
                  Date: r.payment_timestamp || r.issued_at || '',
                  Student: r.student_name || r.student_id,
                  Institute: r.institute_name || instName(r.institute_id),
                  ClassCourse: [r.class_name, r.course_name].filter(Boolean).join(' - '),
                  Batch: r.batch_name || '',
                  Amount: r.amount_received,
                  Method: r.payment_method,
                  Status: r.payment_status,
                  Reference: r.razorpay_payment_id || r.payment_reference || '',
                }))
              )
            }
            disabled={receipts.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs text-slate-500">Total Paid</div>
          <div className="mt-1 font-display text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">{formatINR(totalCollected)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs text-slate-500">Outstanding Balance</div>
          <div className="mt-1 font-display text-2xl font-bold text-amber-700 dark:text-amber-400 tabular-nums">{formatINR(totalDue)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs text-slate-500">Issued Receipts</div>
          <div className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">{receipts.length}</div>
        </div>
      </div>

      {/* Student Pay Online Quick Banner */}
      {role === 'student' && accounts.some((a) => a.balance_due > 0) && (
        <div className="no-print rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/20 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs text-slate-700 dark:text-slate-200">
            <div className="font-bold text-[#1E3A8A] dark:text-blue-300">Pending Fee Balance Available</div>
            {gatewayStatus?.razorpay_configured
              ? 'Pay securely online via Razorpay and receive your A4 PDF receipt immediately.'
              : 'Online Razorpay checkout is not configured yet by your institute. Please pay at the office to receive your official PDF receipt.'}
          </div>
          {gatewayStatus?.razorpay_configured && (
            <button
              type="button"
              onClick={() => {
                const dueAcc = accounts.find((a) => a.balance_due > 0);
                if (dueAcc) openPaymentModal(dueAcc, 'razorpay');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 shrink-0"
            >
              <CreditCard className="h-3.5 w-3.5" /> Pay Online (Razorpay)
            </button>
          )}
        </div>
      )}

      {/* Module Tabs */}
      <div className="no-print inline-flex flex-wrap gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
        <button
          type="button"
          onClick={() => setTab('accounts')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg ${tab === 'accounts' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}
        >
          <Wallet className="h-3.5 w-3.5" /> Fee Accounts
        </button>
        <button
          type="button"
          onClick={() => setTab('history')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg ${tab === 'history' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}
        >
          <FileText className="h-3.5 w-3.5" /> Payment History & Receipts ({receipts.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('cash_requests')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg ${tab === 'cash_requests' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}
        >
          <Banknote className="h-3.5 w-3.5" /> Cash Requests
        </button>
        {isStaff && (
          <>
            <button
              type="button"
              onClick={() => setTab('structures')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg ${tab === 'structures' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}
            >
              <Layers className="h-3.5 w-3.5" /> Fee Structures
            </button>
            <button
              type="button"
              onClick={() => setTab('reminders')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg ${tab === 'reminders' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}
            >
              <Bell className="h-3.5 w-3.5" /> Reminders
            </button>
            <button
              type="button"
              onClick={() => setTab('settings')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg ${tab === 'settings' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}
            >
              <Settings2 className="h-3.5 w-3.5" /> Receipt Prefixes
            </button>
          </>
        )}
      </div>

      {/* TAB 1: FEE ACCOUNTS */}
      {tab === 'accounts' && (
        <div className="space-y-4">
          <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            {(['all', 'due', 'paid'] as const).map((f) => (
              <button key={f} type="button" onClick={() => setFilter(f)} className={`px-3.5 py-1.5 text-xs font-semibold rounded-md capitalize ${filter === f ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}>
                {f === 'all' ? 'All Accounts' : f === 'due' ? 'Balance Due' : 'Fully Paid'}
              </button>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {visibleAccounts.length === 0 ? (
              <EmptyState icon={Wallet} title="No fee accounts recorded" description="Student fee accounts are provisioned automatically when an admission is registered." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs font-medium text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-4 py-3">Student</th>
                      <th className="px-4 py-3">Institute</th>
                      <th className="px-4 py-3 text-right">Net Payable</th>
                      <th className="px-4 py-3 text-right">Paid</th>
                      <th className="px-4 py-3 text-right">Balance Due</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {visibleAccounts.map((acc) => {
                      const stu = stuOf(acc.student_id);
                      const displayStuName = acc.student_name || stu?.full_name || acc.student_id;
                      const displayInstName = acc.institute_name || instName(acc.institute_id);
                      return (
                        <tr key={acc.id}>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-medium text-slate-900 dark:text-white">{displayStuName}</div>
                            {acc.admission_number && (
                              <div className="text-[11px] font-mono text-slate-400">{acc.admission_number}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">{displayInstName}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(acc.net_payable)}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatINR(acc.total_paid)}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{formatINR(acc.balance_due)}</td>
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-2.5">
                            {isStaff && (
                              <button
                                type="button"
                                onClick={() => openEditAccountModal(acc)}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-blue-600 hover:underline"
                                title="Edit Total Fee, Discount, Scholarship, or Already Paid Amount"
                              >
                                <Pencil className="h-3.5 w-3.5" /> Edit Fees
                              </button>
                            )}
                            {isStaff && acc.balance_due > 0 && (
                              <button type="button" onClick={() => openPaymentModal(acc, 'cash')} className="text-xs font-semibold text-blue-600 hover:underline">
                                Record Payment
                              </button>
                            )}
                            {role === 'student' && acc.balance_due > 0 && gatewayStatus?.razorpay_configured && (
                              <button type="button" onClick={() => openPaymentModal(acc, 'razorpay')} className="text-xs font-semibold text-blue-600 hover:underline">
                                Pay Online
                              </button>
                            )}
                            {isStaff && stu && acc.balance_due > 0 && (
                              <>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      const r = await apiRequest<{ ok: boolean; email_result?: { status: string; error?: string | null } }>(
                                        '/api/fees/reminders/send-manual',
                                        { method: 'POST', body: JSON.stringify({ fee_account_id: acc.id }) }
                                      );
                                      onNotify(r.ok ? 'Fee reminder email sent.' : `Email not sent (${r.email_result?.status}): ${r.email_result?.error || ''}`);
                                    } catch (err) {
                                      onNotify(err instanceof Error ? err.message : 'Email reminder failed.');
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-violet-600 hover:underline"
                                >
                                  <Mail className="h-3.5 w-3.5" /> Email
                                </button>
                                <a
                                  href={buildWhatsAppLink(stu.guardian.phone, `Fee reminder for ${displayStuName} at ${displayInstName}: Pending balance ${formatINR(acc.balance_due)}.`)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                                >
                                  <MessageSquare className="h-3.5 w-3.5" /> Remind
                                </a>
                              </>
                            )}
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
      )}

      {/* TAB 2: PAYMENT HISTORY & RECEIPTS */}
      {tab === 'history' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {receipts.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No fee receipts issued yet"
              description="Verified Razorpay and Cash payments automatically generate sequential A4 PDF receipts here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Receipt No.</th>
                    <th className="px-4 py-3">Student & Class</th>
                    <th className="px-4 py-3">Institute</th>
                    <th className="px-4 py-3">Mode / Status</th>
                    <th className="px-4 py-3 text-right">Received</th>
                    <th className="px-4 py-3 text-right">Balance After</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {receipts.map((r) => {
                    const isRef = (r.payment_status || '').toUpperCase().includes('REFUND');
                    const refundable = Math.round((r.amount_received - Number(r.refund_amount || 0)) * 100) / 100;
                    return (
                      <tr key={r.id} className="align-top hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-mono font-bold text-[#101B3D] dark:text-white">{r.receipt_number}</div>
                          <div className="text-[11px] text-slate-400">{formatDate(r.payment_timestamp || r.issued_at || '')}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900 dark:text-white">{r.student_name || stuOf(r.student_id)?.full_name || r.student_id}</div>
                          <div className="text-[11px] text-slate-500">
                            {[r.class_name, r.course_name, r.batch_name].filter(Boolean).join(' · ') || '-'}
                          </div>
                          {r.refunds && r.refunds.length > 0 && (
                            <div className="mt-1 space-y-0.5">
                              {r.refunds.map((rf) => (
                                <button
                                  key={rf.id}
                                  type="button"
                                  onClick={() => downloadRefundPdfFile(rf.id, rf.refund_number).catch((e) => onNotify(e.message))}
                                  className="block text-[11px] font-mono text-amber-700 hover:underline"
                                >
                                  Credit Note: {rf.refund_number} (-{formatINR(rf.amount)})
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">{r.institute_name || instName(r.institute_id)}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-semibold uppercase">{r.payment_method}</div>
                          <div className={`text-[11px] font-semibold ${isRef ? 'text-amber-600' : 'text-emerald-600'}`}>
                            {r.payment_status}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                          {formatINR(r.amount_received)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {formatINR(r.remaining_balance)}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                          <button type="button" onClick={() => setActiveReceipt({ record: r, justPaid: false })} className="font-semibold text-blue-600 hover:underline">
                            View / Print
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadReceiptPdfFile(r.id, r.receipt_number).catch((e) => onNotify(e.message))}
                            className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                          >
                            <Download className="h-3 w-3" /> PDF
                          </button>
                          {isStaff && !isRef && (
                            <button
                              type="button"
                              onClick={() => openEditReceiptModal(r)}
                              className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-200 hover:text-blue-600 hover:underline"
                            >
                              <Pencil className="h-3 w-3" /> Edit
                            </button>
                          )}
                          {isStaff && refundable > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setRefundTarget(r);
                                setRefundAmount(String(refundable));
                                setRefundReason('');
                                setRefundRef('');
                              }}
                              className="inline-flex items-center gap-1 text-amber-700 hover:underline"
                            >
                              <RotateCcw className="h-3 w-3" /> Refund
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2b: CASH PAYMENT REQUESTS */}
      {tab === 'cash_requests' && (
        <CashRequestsPanel
          role={role}
          accounts={accounts}
          selectedInstituteId={selectedInstituteId}
          onNotify={onNotify}
          onConfirmed={load}
        />
      )}

      {/* TAB 2c: FEE STRUCTURES */}
      {tab === 'structures' && isStaff && (
        <FeeStructuresPanel institutes={institutes} selectedInstituteId={selectedInstituteId} onNotify={onNotify} />
      )}

      {/* TAB 2d: AUTOMATED FEE REMINDERS */}
      {tab === 'reminders' && isStaff && (
        <RemindersPanel institutes={institutes} onNotify={onNotify} />
      )}

      {/* TAB 3: INSTITUTE RECEIPT PREFIX SETTINGS */}
      {tab === 'settings' && isStaff && (
        <form onSubmit={handleSaveSettings} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 max-w-2xl">
          <div className="space-y-1">
            <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Institute Receipt Header & Prefix Settings
            </h2>
            <p className="text-xs text-slate-500">
              Receipts generate sequential numbers in format <span className="font-mono font-semibold">PREFIX-YEAR-000001</span> (for example: ECC, SCC, DSP).
            </p>
          </div>
          <label className="block text-xs space-y-1">
            <span className="font-semibold">Select Institute</span>
            <select value={settingsInstId} onChange={(e) => setSettingsInstId(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs">
              {institutes.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs space-y-1">
              <span className="font-semibold">Receipt Prefix (2–10 chars)</span>
              <input required value={cfgPrefix} onChange={(e) => setCfgPrefix(e.target.value.toUpperCase())} placeholder="e.g. ECC, SCC, DSP" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 font-mono text-xs" />
            </label>
            <label className="block text-xs space-y-1">
              <span className="font-semibold">Academic Year</span>
              <input required value={cfgYear} onChange={(e) => setCfgYear(e.target.value)} placeholder="2026-27" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 font-mono text-xs" />
            </label>
            <label className="block text-xs space-y-1">
              <span className="font-semibold">Contact Phone</span>
              <input value={cfgPhone} onChange={(e) => setCfgPhone(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            </label>
            <label className="block text-xs space-y-1">
              <span className="font-semibold">Contact Email</span>
              <input type="email" value={cfgEmail} onChange={(e) => setCfgEmail(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            </label>
            <label className="block text-xs space-y-1 sm:col-span-2">
              <span className="font-semibold">Address</span>
              <input value={cfgAddress} onChange={(e) => setCfgAddress(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            </label>
            <label className="block text-xs space-y-1">
              <span className="font-semibold">GSTIN (optional)</span>
              <input value={cfgGstin} onChange={(e) => setCfgGstin(e.target.value.toUpperCase())} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 font-mono text-xs" />
            </label>
            <label className="block text-xs space-y-1">
              <span className="font-semibold">Logo URL (optional, https:// or /assets/)</span>
              <input value={cfgLogo} onChange={(e) => setCfgLogo(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            </label>
          </div>
          <div className="flex justify-end">
            <button type="submit" disabled={cfgSaving} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
              {cfgSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Receipt Settings
            </button>
          </div>
        </form>
      )}

      {/* PAYMENT MODAL (CASH / OFFLINE OR RAZORPAY) */}
      {payAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form
            onSubmit={payModeTab === 'razorpay' ? handleRazorpayCheckout : handleRecordCashPayment}
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">
                {payModeTab === 'razorpay' ? 'Pay Online via Razorpay' : 'Record Fee Payment'}
              </h2>
              <button type="button" onClick={() => setPayAccount(null)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>

            {isStaff && (
              <div className="inline-flex w-full p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button type="button" onClick={() => setPayModeTab('cash')} className={`flex-1 py-1.5 text-xs font-semibold rounded-md ${payModeTab === 'cash' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'}`}>
                  Cash / Offline
                </button>
                <button type="button" onClick={() => setPayModeTab('razorpay')} className={`flex-1 py-1.5 text-xs font-semibold rounded-md ${payModeTab === 'razorpay' ? 'bg-white dark:bg-slate-900 shadow-xs' : 'text-slate-500'}`}>
                  Razorpay Online
                </button>
              </div>
            )}

            <div className="text-xs text-slate-500">
              Outstanding balance: <span className="font-mono font-semibold text-slate-900 dark:text-white">{formatINR(payAccount.balance_due)}</span>
            </div>

            {payModeTab === 'razorpay' && !gatewayStatus?.razorpay_configured && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200">
                Razorpay keys (`RAZORPAY_KEY_ID` & `RAZORPAY_KEY_SECRET`) are not configured on the server yet. Add them in Settings → Secrets to accept live online payments.
              </div>
            )}

            <input required type="number" step="0.01" min={1} max={payAccount.balance_due} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount (INR)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            <input value={installmentLabel} onChange={(e) => setInstallmentLabel(e.target.value)} placeholder="Installment label (e.g., Installment 1, Admission Fee)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />

            {payModeTab === 'cash' && (
              <>
                <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="cheque">Cheque</option>
                </select>
                <input value={refNo} onChange={(e) => setRefNo(e.target.value)} placeholder="Transaction / UTR reference (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </>
            )}

            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPayAccount(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button
                type="submit"
                disabled={saving || (payModeTab === 'razorpay' && !gatewayStatus?.razorpay_configured)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {payModeTab === 'razorpay' ? 'Proceed to Razorpay' : 'Confirm & Generate Receipt'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* REFUND MODAL */}
      {refundTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleIssueRefund} className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Issue Refund / Credit Note</h2>
              <button type="button" onClick={() => setRefundTarget(null)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="text-xs text-slate-500">
              Against <span className="font-mono font-bold text-slate-900 dark:text-white">{refundTarget.receipt_number}</span>. The original receipt record will be preserved permanently.
            </div>
            <input required type="number" step="0.01" min={1} max={Math.max(1, refundTarget.amount_received - Number(refundTarget.refund_amount || 0))} value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} placeholder="Refund amount (INR)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            <input required value={refundReason} onChange={(e) => setRefundReason(e.target.value)} placeholder="Reason for refund" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            <input value={refundRef} onChange={(e) => setRefundRef(e.target.value)} placeholder="Bank / Razorpay refund reference (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRefundTarget(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={refundSaving} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
                {refundSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Issue Credit Note
              </button>
            </div>
          </form>
        </div>
      )}

      {/* EDIT FEES MODAL */}
      {editAccount && (() => {
        const previewGross = Number(editTotalFee || 0);
        const previewDisc = Number(editDiscount || 0);
        const previewSch = Number(editScholarship || 0);
        const previewNet = Math.max(0, previewGross - previewDisc - previewSch);
        const previewPaid = Number(editTotalPaid || 0);
        const previewBal = Math.max(0, previewNet - previewPaid);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
            <form onSubmit={handleSaveFeeEdit} className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Edit Student Fees</h2>
                  <p className="text-xs text-slate-500">
                    {editAccount.student_name || stuOf(editAccount.student_id)?.full_name || 'Student'}
                    {editAccount.admission_number ? ` · ${editAccount.admission_number}` : ''}
                  </p>
                </div>
                <button type="button" onClick={() => setEditAccount(null)}><X className="h-5 w-5 text-slate-400" /></button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="block space-y-1 sm:col-span-2">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Total Course Fee (INR)</span>
                  <input required type="number" step="0.01" min={0} value={editTotalFee} onChange={(e) => setEditTotalFee(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Discount (INR)</span>
                  <input type="number" step="0.01" min={0} value={editDiscount} onChange={(e) => setEditDiscount(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Scholarship (INR)</span>
                  <input type="number" step="0.01" min={0} value={editScholarship} onChange={(e) => setEditScholarship(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
                </label>
                <label className="block space-y-1 sm:col-span-2">
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">Already Paid / Total Paid Fee (INR)</span>
                  <input required type="number" step="0.01" min={0} value={editTotalPaid} onChange={(e) => setEditTotalPaid(e.target.value)} className="w-full rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 px-3 py-2 text-sm font-semibold tabular-nums" />
                </label>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-3 flex items-center justify-between text-xs">
                <div>
                  <div className="text-slate-500">Net Payable</div>
                  <div className="font-mono font-bold text-slate-900 dark:text-white">{formatINR(previewNet)}</div>
                </div>
                <div className="text-right">
                  <div className="text-slate-500">Updated Balance Due</div>
                  <div className={`font-mono font-bold ${previewBal > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>{formatINR(previewBal)}</div>
                </div>
              </div>

              <label className="block text-xs space-y-1">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Adjustment Note / Reason (optional)</span>
                <input value={editReason} onChange={(e) => setEditReason(e.target.value)} placeholder="e.g., Prior fee paid before portal setup" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </label>

              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setEditAccount(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
                <button type="submit" disabled={editSaving} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
                  {editSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save & Update Dashboards
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* EDIT PAYMENT / RECEIPT MODAL */}
      {editReceipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleSaveReceiptEdit} className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Edit Payment / Receipt</h2>
                <p className="text-xs font-mono text-slate-500">{editReceipt.receipt_number} · {editReceipt.student_name}</p>
              </div>
              <button type="button" onClick={() => setEditReceipt(null)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block space-y-1">
                <span className="font-semibold">Amount Paid (INR)</span>
                <input required type="number" step="0.01" min={1} value={erAmount} onChange={(e) => setErAmount(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">Payment Mode</span>
                <select value={erMethod} onChange={(e) => setErMethod(e.target.value as PaymentMethod)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm">
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="cheque">Cheque</option>
                  <option value="other">Other</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">Payment Date</span>
                <input type="date" value={erDate} onChange={(e) => setErDate(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">Installment Label</span>
                <input value={erLabel} onChange={(e) => setErLabel(e.target.value)} placeholder="Installment 1" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </label>
              <label className="block space-y-1 sm:col-span-2">
                <span className="font-semibold">Transaction / UTR Reference</span>
                <input value={erRef} onChange={(e) => setErRef(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </label>
              <label className="block space-y-1 sm:col-span-2">
                <span className="font-semibold">Remarks / Notes</span>
                <input value={erNotes} onChange={(e) => setErNotes(e.target.value)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-xs" />
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditReceipt(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={erSaving} className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
                {erSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Update Receipt & Sync
              </button>
            </div>
          </form>
        </div>
      )}

      <EduVistaDocumentFooter printOnly />

      {activeReceipt && (
        <ReceiptModal
          receipt={activeReceipt.record}
          justPaid={activeReceipt.justPaid}
          onClose={() => setActiveReceipt(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
