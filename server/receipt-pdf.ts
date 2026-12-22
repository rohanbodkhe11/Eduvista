import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';

export interface FeeReceiptSnapshot {
  receipt_number: string;
  institute_name: string;
  institute_address: string | null;
  institute_phone: string | null;
  institute_email: string | null;
  institute_gstin: string | null;
  institute_logo_url: string | null;
  student_name: string;
  admission_number: string | null;
  class_name: string | null;
  course_name: string | null;
  batch_name: string | null;
  academic_year: string;
  payment_timestamp: string;
  installment_label: string | null;
  total_course_fee: number;
  previous_amount_paid: number;
  amount_received: number;
  remaining_balance: number;
  payment_method: string;
  payment_reference: string | null;
  razorpay_payment_id: string | null;
  razorpay_order_id: string | null;
  payment_status: string;
  collected_by_name: string | null;
  refund_amount?: number;
  refund_reason?: string | null;
}

export interface RefundReceiptSnapshot {
  refund_number: string;
  original_receipt_number: string;
  institute_name: string;
  institute_address: string | null;
  institute_phone: string | null;
  institute_email: string | null;
  institute_gstin: string | null;
  student_name: string;
  admission_number: string | null;
  class_name: string | null;
  course_name: string | null;
  academic_year: string;
  refund_amount: number;
  original_amount_received: number;
  reason: string;
  reference_number: string | null;
  processed_by_name: string | null;
  created_at: string;
}

function fmtMoney(n: number): string {
  const val = Number.isFinite(n) ? n : 0;
  return `Rs. ${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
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

/**
 * Safely resolves an institute logo buffer ONLY from local workspace /public assets
 * or HTTPS URLs (strict SSRF guard: refuses private/loopback hosts and caps size to 2 MB).
 */
async function tryLoadLogoBuffer(logoUrl: string | null | undefined): Promise<Buffer | null> {
  if (!logoUrl) return null;
  try {
    if (logoUrl.startsWith('/assets/')) {
      const safeRel = path.normalize(logoUrl).replace(/^(\.\.(\/|\\|$))+/, '');
      const full = path.resolve(process.cwd(), 'public', safeRel.replace(/^\/+/, ''));
      const publicRoot = path.resolve(process.cwd(), 'public');
      if (full.startsWith(publicRoot) && fs.existsSync(full)) {
        const stat = fs.statSync(full);
        if (stat.size <= 2 * 1024 * 1024) {
          return fs.readFileSync(full);
        }
      }
      return null;
    }
    if (logoUrl.startsWith('https://')) {
      const parsed = new URL(logoUrl);
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host.startsWith('169.254.') ||
        host.endsWith('.local')
      ) {
        return null;
      }
      const res = await fetch(parsed.toString(), { signal: AbortSignal.timeout(4000) });
      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('image/png') && !ct.includes('image/jpeg')) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 2 * 1024 * 1024) return null;
      return buf;
    }
  } catch {
    return null;
  }
  return null;
}

function renderPdfToBuffer(build: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 42,
      info: {
        Title: 'Student Fee Receipt',
        Author: 'EduVista',
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    build(doc);
    doc.end();
  });
}

export async function generateFeeReceiptPdfBuffer(data: FeeReceiptSnapshot): Promise<Buffer> {
  const logoBuffer = await tryLoadLogoBuffer(data.institute_logo_url);
  const methodUpper = (data.payment_method || 'CASH').toUpperCase();
  const statusUpper = (data.payment_status || 'PAID').toUpperCase();
  const isRefunded = statusUpper.includes('REFUND');

  return renderPdfToBuffer((doc) => {
    const left = 42;
    const width = 595.28 - 84; // 511.28 pt
    const right = left + width;

    // Top accent bar
    doc.rect(left, 34, width, 6).fill('#1E3A8A');

    // Institute Header
    let textX = left;
    if (logoBuffer) {
      try {
        doc.image(logoBuffer, left, 52, { fit: [62, 62] });
        textX = left + 74;
      } catch {
        textX = left;
      }
    }

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(17).text(data.institute_name || 'Institute', textX, 52, {
      width: width - (textX - left) - 165,
    });

    const metaLines: string[] = [];
    if (data.institute_address) metaLines.push(data.institute_address);
    const contactParts = [
      data.institute_phone ? `Ph: ${data.institute_phone}` : '',
      data.institute_email ? `Email: ${data.institute_email}` : '',
    ].filter(Boolean);
    if (contactParts.length > 0) metaLines.push(contactParts.join('  |  '));
    if (data.institute_gstin) metaLines.push(`GSTIN: ${data.institute_gstin}`);

    doc.fillColor('#475569').font('Helvetica').fontSize(8.8).text(metaLines.join('\n'), textX, doc.y + 3, {
      width: width - (textX - left) - 165,
      lineGap: 2,
    });

    // Receipt title box on top right
    const badgeX = right - 155;
    doc.roundedRect(badgeX, 50, 155, 58, 6).fillAndStroke('#EFF6FF', '#BFDBFE');
    doc.fillColor('#1E3A8A').font('Helvetica-Bold').fontSize(9.5).text('STUDENT FEE RECEIPT', badgeX, 60, {
      width: 155,
      align: 'center',
    });
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text(data.receipt_number, badgeX, 76, {
      width: 155,
      align: 'center',
    });
    const statusColor = isRefunded ? '#B45309' : '#047857';
    doc.fillColor(statusColor).font('Helvetica-Bold').fontSize(8.5).text(statusUpper === 'PAID' ? 'SUCCESSFUL / PAID' : statusUpper, badgeX, 92, {
      width: 155,
      align: 'center',
    });

    let y = Math.max(doc.y + 18, 128);
    doc.moveTo(left, y).lineTo(right, y).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    y += 14;

    // Student Information Card
    doc.fillColor('#1E3A8A').font('Helvetica-Bold').fontSize(10).text('STUDENT INFORMATION', left, y);
    y += 16;

    doc.roundedRect(left, y, width, 96, 6).strokeColor('#E2E8F0').lineWidth(0.9).stroke();
    const col1X = left + 14;
    const col2X = left + width / 2 + 10;
    const field = (label: string, value: string, x: number, fy: number, w: number) => {
      doc.fillColor('#64748B').font('Helvetica').fontSize(8).text(label, x, fy, { width: w });
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text(value || '-', x, fy + 10, { width: w });
    };

    const halfW = width / 2 - 28;
    field('Student Name', data.student_name, col1X, y + 10, halfW);
    field('Student ID / Admission No.', data.admission_number || '-', col2X, y + 10, halfW);
    field('Class / Course', [data.class_name, data.course_name].filter(Boolean).join(' — ') || '-', col1X, y + 40, halfW);
    field('Batch', data.batch_name || 'Not Assigned', col2X, y + 40, halfW);
    field('Academic Year', data.academic_year || '-', col1X, y + 68, halfW);
    field('Payment Date & Time', fmtDateTime(data.payment_timestamp), col2X, y + 68, halfW);

    y += 116;

    // Payment Breakdown Table
    doc.fillColor('#1E3A8A').font('Helvetica-Bold').fontSize(10).text('PAYMENT SUMMARY', left, y);
    y += 16;

    // Table header
    doc.rect(left, y, width, 24).fill('#F1F5F9');
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(8.8);
    doc.text('DESCRIPTION', left + 14, y + 7, { width: 320 });
    doc.text('AMOUNT (INR)', right - 154, y + 7, { width: 140, align: 'right' });
    y += 24;

    const addRow = (label: string, value: string, opts: { bold?: boolean; highlight?: boolean; color?: string } = {}) => {
      if (opts.highlight) {
        doc.rect(left, y, width, 26).fill('#ECFDF5');
      }
      doc.moveTo(left, y + (opts.highlight ? 26 : 24)).lineTo(right, y + (opts.highlight ? 26 : 24)).strokeColor('#E2E8F0').lineWidth(0.6).stroke();
      doc.fillColor(opts.color || '#1E293B').font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.bold ? 10 : 9.2);
      doc.text(label, left + 14, y + 7, { width: 320 });
      doc.text(value, right - 154, y + 7, { width: 140, align: 'right' });
      y += opts.highlight ? 26 : 24;
    };

    addRow('Total Course Fee', fmtMoney(data.total_course_fee));
    addRow('Previous Amount Paid', fmtMoney(data.previous_amount_paid));
    addRow(
      `Current Amount Received${data.installment_label ? ` (${data.installment_label})` : ''}`,
      fmtMoney(data.amount_received),
      { bold: true, highlight: true, color: '#065F46' }
    );
    addRow('Remaining Balance Due', fmtMoney(data.remaining_balance), { bold: true, color: data.remaining_balance > 0 ? '#B45309' : '#047857' });

    if (data.refund_amount && data.refund_amount > 0) {
      addRow(`Refunded Amount${data.refund_reason ? ` (${data.refund_reason})` : ''}`, `- ${fmtMoney(data.refund_amount)}`, {
        bold: true,
        color: '#B91C1C',
      });
    }

    y += 18;

    // Transaction Metadata Box
    doc.roundedRect(left, y, width, 74, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
    field('Payment Mode', methodUpper, col1X, y + 12, halfW);
    field('Payment Status', statusUpper === 'PAID' ? 'SUCCESSFUL / PAID' : statusUpper, col2X, y + 12, halfW);
    if (data.razorpay_payment_id) {
      field('Razorpay Payment ID', data.razorpay_payment_id, col1X, y + 40, halfW);
      field('Razorpay Order ID', data.razorpay_order_id || '-', col2X, y + 40, halfW);
    } else {
      field('Transaction Reference', data.payment_reference || 'Cash Entry', col1X, y + 40, halfW);
      field('Collected / Recorded By', data.collected_by_name || 'Authorized Staff', col2X, y + 40, halfW);
    }

    y += 116;

    // Authorization & Seal Section
    doc.fillColor('#334155').font('Helvetica').fontSize(8.5);
    doc.roundedRect(left, y, 220, 74, 6).dash(3, { space: 3 }).strokeColor('#CBD5E1').stroke();
    doc.undash();
    doc.fillColor('#64748B').fontSize(8).text('INSTITUTE SEAL / LOGO AREA', left, y + 32, { width: 220, align: 'center' });

    const sigX = right - 220;
    doc.moveTo(sigX, y + 48).lineTo(right, y + 48).strokeColor('#475569').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9).text('Authorized Signatory', sigX, y + 54, { width: 220, align: 'center' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.8).text(
      methodUpper === 'RAZORPAY'
        ? `Verified Digital Payment (${data.razorpay_payment_id || data.payment_reference || 'Online'})`
        : `Collected by: ${data.collected_by_name || 'Authorized Staff'}`,
      sigX,
      y + 66,
      { width: 220, align: 'center' }
    );

    // Footer disclaimer
    const footY = 770;
    doc.moveTo(left, footY).lineTo(right, footY).strokeColor('#E2E8F0').lineWidth(0.7).stroke();
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.8).text(
      `This is an official computer-generated receipt issued by ${data.institute_name}. Receipt No: ${data.receipt_number}. Please retain for your records. Refunds, if any, are issued via separate Credit Note documents.`,
      left,
      footY + 8,
      { width, align: 'center', lineGap: 2 }
    );
  });
}

export async function generateRefundReceiptPdfBuffer(data: RefundReceiptSnapshot): Promise<Buffer> {
  return renderPdfToBuffer((doc) => {
    const left = 42;
    const width = 595.28 - 84;
    const right = left + width;

    doc.rect(left, 34, width, 6).fill('#B45309');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(17).text(data.institute_name || 'Institute', left, 54, { width: 330 });
    const contact = [data.institute_address, data.institute_phone ? `Ph: ${data.institute_phone}` : '', data.institute_email || '']
      .filter(Boolean)
      .join(' | ');
    doc.fillColor('#475569').font('Helvetica').fontSize(8.8).text(contact, left, doc.y + 3, { width: 330 });

    const badgeX = right - 165;
    doc.roundedRect(badgeX, 50, 165, 56, 6).fillAndStroke('#FFFBEB', '#FCD34D');
    doc.fillColor('#B45309').font('Helvetica-Bold').fontSize(9.5).text('FEE REFUND / CREDIT NOTE', badgeX, 60, { width: 165, align: 'center' });
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(data.refund_number, badgeX, 76, { width: 165, align: 'center' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.8).text(`Against: ${data.original_receipt_number}`, badgeX, 91, { width: 165, align: 'center' });

    let y = 132;
    doc.moveTo(left, y).lineTo(right, y).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    y += 20;

    const line = (label: string, value: string) => {
      doc.fillColor('#64748B').font('Helvetica').fontSize(9).text(label, left + 12, y, { width: 180 });
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text(value || '-', left + 195, y, { width: width - 205 });
      y += 24;
    };

    line('Student Name', data.student_name);
    line('Admission Number', data.admission_number || '-');
    line('Class / Course', [data.class_name, data.course_name].filter(Boolean).join(' — ') || '-');
    line('Academic Year', data.academic_year || '-');
    line('Original Receipt Number', data.original_receipt_number);
    line('Original Amount Received', fmtMoney(data.original_amount_received));
    line('Refunded Amount', fmtMoney(data.refund_amount));
    line('Reason for Refund', data.reason);
    line('Refund Reference', data.reference_number || '-');
    line('Processed By', data.processed_by_name || 'Authorized Staff');
    line('Refund Date & Time', fmtDateTime(data.created_at));

    doc.fillColor('#64748B').font('Helvetica').fontSize(8).text(
      `This Credit Note documents a refund issued against original receipt ${data.original_receipt_number}. The original receipt record is preserved permanently.`,
      left,
      760,
      { width, align: 'center' }
    );
  });
}
