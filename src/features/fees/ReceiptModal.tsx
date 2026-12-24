import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, Loader2, Printer, X } from 'lucide-react';
import { EDUVISTA_BRAND } from '../../brand/tokens';
import { apiFetchBlob, apiRequest } from '../../services/api';
import { formatDate, formatINR } from '../../utils/format';

export interface FeeRefundRecord {
  id: string;
  refund_number: string;
  original_receipt_id: string;
  amount: number;
  reason: string;
  reference_number?: string | null;
  processed_by_name?: string | null;
  created_at: string;
}

export interface FeeReceiptRecord {
  id: string;
  receipt_number: string;
  transaction_id: string;
  institute_id: string;
  student_id: string;
  academic_year?: string;
  student_name?: string;
  admission_number?: string | null;
  student_phone?: string | null;
  guardian_name?: string | null;
  guardian_phone?: string | null;
  class_name?: string | null;
  course_name?: string | null;
  batch_name?: string | null;
  institute_name?: string;
  institute_address?: string | null;
  institute_phone?: string | null;
  institute_email?: string | null;
  institute_gstin?: string | null;
  institute_logo_url?: string | null;
  installment_label?: string | null;
  gross_course_fee?: number | null;
  discount_amount?: number | null;
  scholarship_amount?: number | null;
  total_course_fee: number;
  previous_amount_paid: number;
  amount_received: number;
  remaining_balance: number;
  payment_method: string;
  payment_reference?: string | null;
  razorpay_payment_id?: string | null;
  razorpay_order_id?: string | null;
  payment_status: string;
  collected_by_name?: string | null;
  notes?: string | null;
  payment_timestamp?: string;
  issued_at?: string;
  refund_amount?: number;
  refund_reason?: string | null;
  storage_path?: string | null;
  refunds?: FeeRefundRecord[];
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o ? `${TENS[t]} ${ONES[o]}` : TENS[t];
}

function threeDigits(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (h && r) return `${ONES[h]} Hundred ${twoDigits(r)}`;
  if (h) return `${ONES[h]} Hundred`;
  return twoDigits(r);
}

function rupeesInWords(amount: number): string {
  const clean = Math.max(0, Number.isFinite(amount) ? amount : 0);
  let rupees = Math.floor(clean);
  const paise = Math.round((clean - rupees) * 100);
  if (rupees === 0 && paise === 0) return 'Rupees Zero Only';
  const parts: string[] = [];
  const crore = Math.floor(rupees / 10_000_000);
  rupees %= 10_000_000;
  const lakh = Math.floor(rupees / 100_000);
  rupees %= 100_000;
  const thousand = Math.floor(rupees / 1000);
  rupees %= 1000;
  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rupees) parts.push(threeDigits(rupees));
  const main = parts.length ? `Rupees ${parts.join(' ')}` : 'Rupees Zero';
  const sub = paise ? ` and ${twoDigits(paise)} Paise` : '';
  return `${main}${sub} Only`;
}

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return formatDate(iso);
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return iso;
  }
}

export async function downloadReceiptPdfFile(receiptId: string, receiptNumber: string): Promise<void> {
  // Prefer signed URL when private Supabase Storage holds the PDF; fall back to authenticated stream
  try {
    const signed = await apiRequest<{ signed_url?: string }>(`/api/receipts/${receiptId}/download?mode=signed`);
    if (signed?.signed_url) {
      const a = document.createElement('a');
      a.href = signed.signed_url;
      a.download = `${receiptNumber}.pdf`;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
  } catch {
    // Fall back to authenticated binary stream below
  }
  const { blob, filename } = await apiFetchBlob(`/api/receipts/${receiptId}/download`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `${receiptNumber}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function downloadRefundPdfFile(refundId: string, refundNumber: string): Promise<void> {
  const { blob, filename } = await apiFetchBlob(`/api/fees/refunds/${refundId}/download`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `${refundNumber}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

interface ReceiptModalProps {
  receipt: FeeReceiptRecord;
  justPaid?: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function ReceiptModal({ receipt, justPaid = false, onClose, onNotify }: ReceiptModalProps) {
  const [downloading, setDownloading] = useState(false);
  const [logoSrc, setLogoSrc] = useState<string>(receipt.institute_logo_url || EDUVISTA_BRAND.assets.icon);

  useEffect(() => {
    setLogoSrc(receipt.institute_logo_url || EDUVISTA_BRAND.assets.icon);
  }, [receipt.institute_logo_url]);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadReceiptPdfFile(receipt.id, receipt.receipt_number);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to download receipt PDF.');
    } finally {
      setDownloading(false);
    }
  };

  const isRefunded = (receipt.payment_status || '').toUpperCase().includes('REFUND');
  const displayDate = receipt.payment_timestamp || receipt.issued_at || '';
  const grossFee = Number(receipt.gross_course_fee ?? receipt.total_course_fee ?? 0);
  const discount = Number(receipt.discount_amount ?? 0);
  const scholarship = Number(receipt.scholarship_amount ?? 0);
  const totalPaidToDate = Number(receipt.previous_amount_paid ?? 0) + Number(receipt.amount_received ?? 0);
  const showDiscounts = discount > 0 || scholarship > 0;
  const contactLine = [
    receipt.institute_phone ? `Ph: ${receipt.institute_phone}` : '',
    receipt.institute_email ? `Email: ${receipt.institute_email}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="print-only-modal fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
      <div className="print-card print-receipt-sheet w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] shadow-2xl my-auto max-h-[92vh] overflow-y-auto">
        {/* Dual-tone top accent bar */}
        <div className="flex h-2 w-full rounded-t-2xl overflow-hidden">
          <div className="w-[72%] bg-[#101B3D]" />
          <div className="w-[28%] bg-[#F5B942]" />
        </div>

        <div className="p-6 space-y-4">
          {justPaid && (
            <div className="no-print flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/30 px-4 py-3 text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <div className="text-xs">
                <div className="font-bold">Payment Successful</div>
                <div>
                  Unique receipt <span className="font-mono font-semibold">{receipt.receipt_number}</span> has been generated and saved.
                </div>
              </div>
            </div>
          )}

          {/* Receipt Header with Logo */}
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="h-14 w-14 shrink-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white p-1.5 flex items-center justify-center shadow-xs overflow-hidden">
                <img
                  src={logoSrc}
                  alt={receipt.institute_name || 'EduVista'}
                  onError={() => setLogoSrc(EDUVISTA_BRAND.assets.icon)}
                  className="h-full w-full object-contain"
                />
              </div>
              <div className="space-y-0.5 min-w-0">
                <div className="font-display text-lg font-bold text-[#101B3D] dark:text-white leading-tight">
                  {receipt.institute_name || 'EduVista Institute'}
                </div>
                {receipt.institute_address && (
                  <div className="text-xs text-slate-600 dark:text-slate-300">{receipt.institute_address}</div>
                )}
                {contactLine && <div className="text-xs text-slate-500">{contactLine}</div>}
                {receipt.institute_gstin && (
                  <div className="text-[11px] font-mono text-slate-500">GSTIN: {receipt.institute_gstin}</div>
                )}
              </div>
            </div>

            <div className="flex items-start gap-2 shrink-0">
              <div className="rounded-xl border border-blue-200 bg-blue-50/80 dark:border-blue-900 dark:bg-blue-950/30 px-4 py-2 text-center min-w-[165px]">
                <div className="text-[10px] font-bold tracking-wider text-blue-800 dark:text-blue-300">OFFICIAL FEE RECEIPT</div>
                <div className="font-mono text-sm font-bold text-[#101B3D] dark:text-white mt-0.5">{receipt.receipt_number}</div>
                <div
                  className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                    isRefunded
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                      : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                  }`}
                >
                  {receipt.payment_status === 'PAID' ? 'SUCCESSFUL / PAID' : receipt.payment_status}
                </div>
              </div>
              <button type="button" onClick={onClose} className="no-print p-1 text-slate-400 hover:text-slate-600">
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Student & Receipt Details */}
          <div>
            <div className="text-[11px] font-bold tracking-wider uppercase text-[#1E3A8A] dark:text-blue-300 mb-2">
              Student & Receipt Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4">
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Student Name</div>
                <div className="font-semibold text-[#101B3D] dark:text-white text-sm">{receipt.student_name || '-'}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Admission / Student No.</div>
                <div className="font-mono font-semibold text-[#101B3D] dark:text-white">{receipt.admission_number || '-'}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Class / Course</div>
                <div className="font-semibold text-slate-800 dark:text-slate-100">
                  {[receipt.class_name, receipt.course_name].filter(Boolean).join(' — ') || '-'}
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Batch</div>
                <div className="font-medium text-slate-800 dark:text-slate-200">{receipt.batch_name || 'Not Assigned'}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Academic Year</div>
                <div className="font-mono font-medium text-slate-800 dark:text-slate-200">{receipt.academic_year || '-'}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Payment Date & Time</div>
                <div className="font-medium text-slate-800 dark:text-slate-200">{displayDate ? formatDateTime(displayDate) : '-'}</div>
              </div>
              {(receipt.student_phone || receipt.guardian_name || receipt.guardian_phone) && (
                <>
                  <div>
                    <div className="text-[10px] uppercase tracking-wide text-slate-500">Student Phone</div>
                    <div className="font-mono text-slate-800 dark:text-slate-200">{receipt.student_phone || '-'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wide text-slate-500">Parent / Guardian</div>
                    <div className="text-slate-800 dark:text-slate-200">
                      {[receipt.guardian_name, receipt.guardian_phone].filter(Boolean).join(' · ') || '-'}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Fee & Payment Summary */}
          <div>
            <div className="text-[11px] font-bold tracking-wider uppercase text-[#1E3A8A] dark:text-blue-300 mb-2">
              Fee & Payment Summary
            </div>
            <div className="text-xs border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-4 py-2 bg-[#101B3D] text-white font-semibold flex justify-between text-[11px] uppercase tracking-wider">
                <span>Particulars / Description</span>
                <span>Amount (INR)</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {showDiscounts ? (
                  <>
                    <div className="px-4 py-2 flex justify-between">
                      <span className="text-slate-600 dark:text-slate-300">Gross Course Fee</span>
                      <span className="font-mono tabular-nums">{formatINR(grossFee)}</span>
                    </div>
                    {discount > 0 && (
                      <div className="px-4 py-2 flex justify-between text-slate-600 dark:text-slate-400">
                        <span>Less: Fee Discount</span>
                        <span className="font-mono tabular-nums">- {formatINR(discount)}</span>
                      </div>
                    )}
                    {scholarship > 0 && (
                      <div className="px-4 py-2 flex justify-between text-slate-600 dark:text-slate-400">
                        <span>Less: Scholarship / Concession</span>
                        <span className="font-mono tabular-nums">- {formatINR(scholarship)}</span>
                      </div>
                    )}
                    <div className="px-4 py-2 flex justify-between bg-slate-50/80 dark:bg-slate-800/40 font-semibold">
                      <span className="text-slate-800 dark:text-slate-100">Net Payable Course Fee</span>
                      <span className="font-mono tabular-nums">{formatINR(receipt.total_course_fee)}</span>
                    </div>
                  </>
                ) : (
                  <div className="px-4 py-2 flex justify-between">
                    <span className="text-slate-600 dark:text-slate-300">Total Course Fee (Net Payable)</span>
                    <span className="font-mono tabular-nums">{formatINR(receipt.total_course_fee)}</span>
                  </div>
                )}

                <div className="px-4 py-2 flex justify-between">
                  <span className="text-slate-600 dark:text-slate-300">Previously Paid Amount</span>
                  <span className="font-mono tabular-nums">{formatINR(receipt.previous_amount_paid)}</span>
                </div>
                <div className="px-4 py-2.5 flex justify-between bg-emerald-50 dark:bg-emerald-950/25">
                  <span className="font-bold text-emerald-900 dark:text-emerald-200">
                    Current Amount Received{receipt.installment_label ? ` — ${receipt.installment_label}` : ''}
                  </span>
                  <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    {formatINR(receipt.amount_received)}
                  </span>
                </div>
                <div className="px-4 py-2 flex justify-between">
                  <span className="text-slate-600 dark:text-slate-300">Total Paid to Date</span>
                  <span className="font-mono font-medium text-teal-700 dark:text-teal-400 tabular-nums">{formatINR(totalPaidToDate)}</span>
                </div>
                <div className={`px-4 py-2.5 flex justify-between ${receipt.remaining_balance > 0 ? 'bg-amber-50/70 dark:bg-amber-950/20' : 'bg-emerald-50/40 dark:bg-emerald-950/15'}`}>
                  <span className="font-semibold text-slate-800 dark:text-slate-100">Remaining Balance Due</span>
                  <span className={`font-mono font-bold tabular-nums ${receipt.remaining_balance > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                    {formatINR(receipt.remaining_balance)}
                  </span>
                </div>
                {Number(receipt.refund_amount || 0) > 0 && (
                  <div className="px-4 py-2 flex justify-between bg-rose-50/60 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300">
                    <span>Refunded Amount{receipt.refund_reason ? ` (${receipt.refund_reason})` : ''}</span>
                    <span className="font-mono font-semibold tabular-nums">- {formatINR(Number(receipt.refund_amount))}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Amount in Words */}
          <div className="rounded-xl border border-blue-200 bg-blue-50/70 dark:border-blue-900/60 dark:bg-blue-950/25 px-4 py-2.5 text-xs">
            <div className="text-[10px] font-bold uppercase tracking-wider text-blue-800 dark:text-blue-300">Amount in Words (Received)</div>
            <div className="font-semibold text-[#101B3D] dark:text-white mt-0.5">{rupeesInWords(receipt.amount_received)}</div>
          </div>

          {/* Transaction & Payment Meta */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 p-3.5">
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Payment Mode</div>
              <div className="font-bold uppercase text-[#101B3D] dark:text-white">{receipt.payment_method}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-500">
                {receipt.razorpay_payment_id ? 'Razorpay Payment ID' : 'Transaction / UTR Reference'}
              </div>
              <div className="font-mono font-medium text-slate-800 dark:text-slate-200">
                {receipt.razorpay_payment_id || receipt.payment_reference || 'Cash Entry'}
              </div>
            </div>
            {receipt.razorpay_order_id && (
              <div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Razorpay Order ID</div>
                <div className="font-mono text-slate-700 dark:text-slate-300">{receipt.razorpay_order_id}</div>
              </div>
            )}
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Collected / Verified By</div>
              <div className="font-medium text-slate-800 dark:text-slate-200">{receipt.collected_by_name || 'Authorized Staff'}</div>
            </div>
            {receipt.notes && (
              <div className="sm:col-span-2">
                <div className="text-[10px] uppercase tracking-wide text-slate-500">Remarks / Notes</div>
                <div className="text-slate-700 dark:text-slate-200">{receipt.notes}</div>
              </div>
            )}
          </div>

          {/* Seal & Authorized Signatory */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3">
            <div className="rounded-xl border border-slate-300 dark:border-slate-700 p-3 flex items-center gap-3">
              <div className="h-12 w-12 rounded-full border border-slate-400 flex flex-col items-center justify-center text-[8px] font-bold tracking-wider text-slate-500 shrink-0 leading-tight">
                <span>OFFICIAL</span>
                <span>SEAL</span>
              </div>
              <div className="text-xs min-w-0">
                <div className="font-semibold text-[#101B3D] dark:text-white truncate">{receipt.institute_name || 'EduVista Institute'}</div>
                <div className="text-[11px] text-slate-500">Verified receipt. Retain safely for records.</div>
              </div>
            </div>
            <div className="flex flex-col items-center justify-end text-center pt-4 sm:pt-0">
              <div className="w-48 border-b border-slate-400 mb-1.5" />
              <div className="text-xs font-bold text-[#101B3D] dark:text-white">Authorized Signatory</div>
              <div className="text-[10px] text-slate-500">
                {receipt.payment_method.toUpperCase() === 'RAZORPAY'
                  ? `Digital Verification (${receipt.razorpay_payment_id || 'Online'})`
                  : `Issued by ${receipt.collected_by_name || 'Authorized Staff'}`}
              </div>
            </div>
          </div>

          {/* Footer Disclaimer */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5 text-center text-[10px] text-slate-500 space-y-0.5">
            <div>
              Computer-generated official fee receipt issued by {receipt.institute_name || 'EduVista Institute'} · Receipt No: {receipt.receipt_number}.
              Refunds, if any, are issued via separate Credit Note documents.
            </div>
            <div className="font-semibold text-[#1E3A8A] dark:text-blue-400">Powered by EduVista Coaching ERP + LMS</div>
          </div>

          {/* Modal Action Buttons */}
          <div className="no-print flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800 pt-4">
            <button
              type="button"
              onClick={handleDownload}
              disabled={downloading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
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
    </div>
  );
}
