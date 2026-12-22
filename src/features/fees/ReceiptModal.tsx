import React, { useState } from 'react';
import { CheckCircle2, Download, Loader2, Printer, X } from 'lucide-react';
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
  class_name?: string | null;
  course_name?: string | null;
  batch_name?: string | null;
  institute_name?: string;
  institute_address?: string | null;
  institute_phone?: string | null;
  institute_email?: string | null;
  institute_gstin?: string | null;
  installment_label?: string | null;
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
  payment_timestamp?: string;
  issued_at?: string;
  refund_amount?: number;
  refund_reason?: string | null;
  storage_path?: string | null;
  refunds?: FeeRefundRecord[];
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

  return (
    <div className="print-only-modal fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs overflow-y-auto">
      <div className="print-card w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0E1733] p-6 shadow-2xl space-y-5 my-auto max-h-[92vh] overflow-y-auto">
        {justPaid && (
          <div className="no-print flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/30 px-4 py-3 text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <div className="text-xs">
              <div className="font-bold">Payment Successful</div>
              <div>Unique receipt <span className="font-mono font-semibold">{receipt.receipt_number}</span> has been generated and saved.</div>
            </div>
          </div>
        )}

        {/* Receipt Header */}
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="space-y-1">
            <div className="font-display text-lg font-bold text-[#101B3D] dark:text-white">
              {receipt.institute_name || 'Institute'}
            </div>
            {receipt.institute_address && <div className="text-xs text-slate-500">{receipt.institute_address}</div>}
            <div className="text-xs text-slate-500">
              {[receipt.institute_phone ? `Ph: ${receipt.institute_phone}` : '', receipt.institute_email || '']
                .filter(Boolean)
                .join(' · ')}
            </div>
            {receipt.institute_gstin && (
              <div className="text-[11px] font-mono text-slate-500">GSTIN: {receipt.institute_gstin}</div>
            )}
          </div>
          <div className="flex items-start gap-2">
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 dark:border-blue-900 dark:bg-blue-950/30 px-3.5 py-2 text-center">
              <div className="text-[10px] font-bold tracking-wider text-blue-800 dark:text-blue-300">STUDENT FEE RECEIPT</div>
              <div className="font-mono text-sm font-bold text-[#101B3D] dark:text-white">{receipt.receipt_number}</div>
              <div className={`text-[10px] font-bold ${isRefunded ? 'text-amber-600' : 'text-emerald-600'}`}>
                {receipt.payment_status === 'PAID' ? 'SUCCESSFUL / PAID' : receipt.payment_status}
              </div>
            </div>
            <button type="button" onClick={onClose} className="no-print p-1 text-slate-400 hover:text-slate-600">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Student Info */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 p-4">
          <div><span className="text-slate-500">Student Name:</span> <strong className="text-[#101B3D] dark:text-white">{receipt.student_name || '-'}</strong></div>
          <div><span className="text-slate-500">Admission No:</span> <span className="font-mono font-semibold">{receipt.admission_number || '-'}</span></div>
          <div><span className="text-slate-500">Class / Course:</span> <strong>{[receipt.class_name, receipt.course_name].filter(Boolean).join(' — ') || '-'}</strong></div>
          <div><span className="text-slate-500">Batch:</span> <span>{receipt.batch_name || 'Not Assigned'}</span></div>
          <div><span className="text-slate-500">Academic Year:</span> <span className="font-mono">{receipt.academic_year || '-'}</span></div>
          <div><span className="text-slate-500">Payment Date:</span> <span>{displayDate ? formatDate(displayDate) : '-'}</span></div>
        </div>

        {/* Payment Summary */}
        <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 flex justify-between">
            <span className="text-slate-500">Total Course Fee</span>
            <span className="font-mono tabular-nums">{formatINR(receipt.total_course_fee)}</span>
          </div>
          <div className="px-4 py-2.5 flex justify-between">
            <span className="text-slate-500">Previous Amount Paid</span>
            <span className="font-mono tabular-nums">{formatINR(receipt.previous_amount_paid)}</span>
          </div>
          <div className="px-4 py-3 flex justify-between bg-emerald-50/70 dark:bg-emerald-950/20">
            <span className="font-semibold text-emerald-900 dark:text-emerald-200">
              Current Amount Received{receipt.installment_label ? ` (${receipt.installment_label})` : ''}
            </span>
            <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {formatINR(receipt.amount_received)}
            </span>
          </div>
          <div className="px-4 py-2.5 flex justify-between">
            <span className="font-medium text-slate-600 dark:text-slate-300">Remaining Balance</span>
            <span className={`font-mono font-semibold tabular-nums ${receipt.remaining_balance > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>
              {formatINR(receipt.remaining_balance)}
            </span>
          </div>
          {Number(receipt.refund_amount || 0) > 0 && (
            <div className="px-4 py-2.5 flex justify-between bg-rose-50/60 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300">
              <span>Refunded Amount{receipt.refund_reason ? ` (${receipt.refund_reason})` : ''}</span>
              <span className="font-mono font-semibold tabular-nums">- {formatINR(Number(receipt.refund_amount))}</span>
            </div>
          )}
        </div>

        {/* Authorization Meta */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-300">
          <div><span className="text-slate-500">Payment Method:</span> <strong className="uppercase">{receipt.payment_method}</strong></div>
          <div><span className="text-slate-500">Reference / Payment ID:</span> <span className="font-mono">{receipt.razorpay_payment_id || receipt.payment_reference || 'Cash Entry'}</span></div>
          <div className="sm:col-span-2">
            <span className="text-slate-500">Authorized / Collected By:</span> <span>{receipt.collected_by_name || 'Authorized Staff'}</span>
          </div>
        </div>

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
  );
}
