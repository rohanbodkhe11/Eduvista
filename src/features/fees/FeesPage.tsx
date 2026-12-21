import React, { useEffect, useState } from 'react';
import { Download, Printer, X, MessageSquare, Wallet } from 'lucide-react';
import type { AppRole, FeeAccount, FeeTransaction, Institute, PaymentMethod, Student } from '../../types/erp';
import { apiRequest } from '../../services/api';
import { buildWhatsAppLink, downloadCsv, formatDate, formatINR } from '../../utils/format';
import { EmptyState } from '../../components/ui/EmptyState';
import { EduVistaDocumentFooter, EduVistaDocumentHeader } from '../../components/brand/EduVistaBrand';

interface FeesPageProps {
  role: AppRole;
  institutes: Institute[];
  selectedInstituteId: string;
  onNotify: (msg: string) => void;
}

export function FeesPage({ role, institutes, selectedInstituteId, onNotify }: FeesPageProps) {
  const [accounts, setAccounts] = useState<FeeAccount[]>([]);
  const [transactions, setTransactions] = useState<FeeTransaction[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [filter, setFilter] = useState<'all' | 'due' | 'paid'>('all');
  const [payAccount, setPayAccount] = useState<FeeAccount | null>(null);
  const [receipt, setReceipt] = useState<FeeTransaction | null>(null);

  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('upi');
  const [refNo, setRefNo] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async () => {
    const [fRes, sRes] = await Promise.all([
      apiRequest<{ accounts: FeeAccount[]; transactions: FeeTransaction[] }>(`/api/fees?instituteId=${selectedInstituteId}`),
      apiRequest<{ items: Student[] }>(`/api/students?instituteId=${selectedInstituteId}&limit=50`),
    ]);
    setAccounts(fRes.accounts);
    setTransactions(fRes.transactions);
    setStudents(sRes.items);
  };

  useEffect(() => { load(); }, [selectedInstituteId]);

  const stuOf = (id: string) => students.find((s) => s.id === id);
  const instName = (id: string) => institutes.find((i) => i.id === id)?.name || id;

  const visibleAccounts = accounts.filter((a) => {
    if (filter === 'due') return a.balance_due > 0;
    if (filter === 'paid') return a.balance_due === 0;
    return true;
  });

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payAccount) return;
    setSaving(true);
    try {
      const idempotencyKey = `pay_${payAccount.id}_${Date.now()}`;
      const res = await apiRequest<{ transaction: FeeTransaction }>('/api/fees/payments', {
        method: 'POST',
        body: JSON.stringify({
          idempotency_key: idempotencyKey,
          fee_account_id: payAccount.id,
          amount: Number(amount),
          payment_method: method,
          reference_number: refNo || undefined,
        }),
      });
      setPayAccount(null);
      setAmount('');
      setRefNo('');
      setReceipt(res.transaction);
      onNotify(`Payment recorded. Receipt ${res.transaction.receipt_number} generated.`);
      load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Payment failed.');
    } finally {
      setSaving(false);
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
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Fees & Financial Ledger</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Append-only immutable transactions with idempotency protection and server-calculated balances.
          </p>
        </div>
        <div className="no-print flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => window.print()}
            disabled={accounts.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
          >
            <Printer className="h-3.5 w-3.5" />
            Print Statement
          </button>
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                'eduvista_fee_transactions.csv',
                transactions.map((t) => ({
                  ReceiptNo: t.receipt_number,
                  Date: t.payment_date,
                  Student: stuOf(t.student_id)?.full_name || t.student_id,
                  Institute: instName(t.institute_id),
                  Amount: t.amount,
                  Method: t.payment_method,
                  Reference: t.reference_number || '',
                }))
              )
            }
            disabled={transactions.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs text-slate-500">Total Collected</div>
          <div className="mt-1 font-display text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">{formatINR(totalCollected)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs text-slate-500">Outstanding Balance</div>
          <div className="mt-1 font-display text-2xl font-bold text-amber-700 dark:text-amber-400 tabular-nums">{formatINR(totalDue)}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="text-xs text-slate-500">Recorded Receipts</div>
          <div className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">{transactions.length}</div>
        </div>
      </div>

      <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
        {(['all', 'due', 'paid'] as const).map((f) => (
          <button key={f} type="button" onClick={() => setFilter(f)} className={`px-3.5 py-1.5 text-xs font-semibold rounded-md capitalize ${filter === f ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300'}`}>
            {f === 'all' ? 'All Accounts' : f === 'due' ? 'Balance Due' : 'Fully Paid'}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {visibleAccounts.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title="No fee accounts recorded"
            description="Student fee accounts are provisioned automatically when you register an admission."
          />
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
                  return (
                    <tr key={acc.id}>
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">{stu?.full_name || acc.student_id}</td>
                      <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">{instName(acc.institute_id)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(acc.net_payable)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">{formatINR(acc.total_paid)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">{formatINR(acc.balance_due)}</td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        {(role === 'superadmin' || role === 'owner') && acc.balance_due > 0 && (
                          <button type="button" onClick={() => { setPayAccount(acc); setAmount(String(acc.balance_due)); }} className="text-xs font-semibold text-blue-600 hover:underline">
                            Record Payment
                          </button>
                        )}
                        {stu && acc.balance_due > 0 && (
                          <a
                            href={buildWhatsAppLink(stu.guardian.phone, `Fee reminder for ${stu.full_name} at ${instName(acc.institute_id)}: Pending balance ${formatINR(acc.balance_due)}.`)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            Remind
                          </a>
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

      {/* Record Payment Modal */}
      {payAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleRecordPayment} className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Record Fee Payment</h2>
              <button type="button" onClick={() => setPayAccount(null)}><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="text-xs text-slate-500">
              Outstanding balance: <span className="font-mono font-semibold text-slate-900 dark:text-white">{formatINR(payAccount.balance_due)}</span>
            </div>
            <input required type="number" min={1} max={payAccount.balance_due} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount (INR)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm tabular-nums" />
            <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)} className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm">
              <option value="upi">UPI</option>
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="cheque">Cheque</option>
            </select>
            <input value={refNo} onChange={(e) => setRefNo(e.target.value)} placeholder="Transaction / UTR reference (optional)" className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent px-3 py-2 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPayAccount(null)} className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white">
                {saving ? 'Processing...' : 'Save Immutable Entry'}
              </button>
            </div>
          </form>
        </div>
      )}

      <EduVistaDocumentFooter printOnly />

      {/* Printable Receipt Modal */}
      {receipt && (
        <div className="print-only-modal fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="print-card w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-4">
            <EduVistaDocumentHeader
              printOnly
              documentTitle="Official Fee Payment Receipt"
              instituteName={instName(receipt.institute_id)}
              instituteLocation={institutes.find((i) => i.id === receipt.institute_id)?.location}
              issueDate={formatDate(receipt.payment_date)}
              referenceNo={receipt.receipt_number}
            />
            <div className="flex items-start justify-between">
              <div>
                <div className="text-xs text-slate-500">Payment Receipt</div>
                <h2 className="font-mono text-lg font-bold text-[#101B3D] dark:text-white">{receipt.receipt_number}</h2>
                <div className="text-xs text-slate-500">{instName(receipt.institute_id)}</div>
              </div>
              <button type="button" onClick={() => setReceipt(null)} className="no-print"><X className="h-5 w-5 text-slate-400" /></button>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              <div className="py-2 flex justify-between"><span className="text-slate-500">Student</span><span className="font-medium">{stuOf(receipt.student_id)?.full_name || receipt.student_id}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Amount Paid</span><span className="font-mono font-bold text-emerald-700">{formatINR(receipt.amount)}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Method</span><span className="uppercase">{receipt.payment_method}</span></div>
              {receipt.reference_number && (
                <div className="py-2 flex justify-between"><span className="text-slate-500">Reference</span><span className="font-mono">{receipt.reference_number}</span></div>
              )}
              <div className="py-2 flex justify-between"><span className="text-slate-500">Date</span><span>{formatDate(receipt.payment_date)}</span></div>
              <div className="py-2 flex justify-between"><span className="text-slate-500">Recorded By</span><span>{receipt.recorded_by}</span></div>
            </div>
            <EduVistaDocumentFooter printOnly />
            <div className="no-print flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                <Printer className="h-3.5 w-3.5" /> Print PDF
              </button>
              <button type="button" onClick={() => setReceipt(null)} className="rounded-lg bg-[#101B3D] dark:bg-white text-white dark:text-[#101B3D] px-4 py-2 text-xs font-semibold">Done</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
