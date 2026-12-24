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
  student_phone?: string | null;
  guardian_name?: string | null;
  guardian_phone?: string | null;
  class_name: string | null;
  course_name: string | null;
  batch_name: string | null;
  academic_year: string;
  payment_timestamp: string;
  installment_label: string | null;
  gross_course_fee?: number | null;
  discount_amount?: number | null;
  scholarship_amount?: number | null;
  total_course_fee: number;
  previous_amount_paid: number;
  amount_received: number;
  total_paid_to_date?: number | null;
  remaining_balance: number;
  payment_method: string;
  payment_reference: string | null;
  razorpay_payment_id: string | null;
  razorpay_order_id: string | null;
  payment_status: string;
  collected_by_name: string | null;
  notes?: string | null;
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

export function rupeesInWords(amount: number): string {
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

  const main = parts.length ? `Rupees ${parts.join(' ')}` : '';
  const sub = paise ? ` and ${twoDigits(paise)} Paise` : '';
  return `${main || 'Rupees Zero'}${sub} Only`;
}

/**
 * Draws a crisp vector EduVista emblem directly in PDFKit so every official PDF receipt
 * always displays a sharp logo mark even when an institute has not uploaded a PNG/JPEG logo.
 */
function drawEduVistaVectorEmblem(doc: PDFKit.PDFDocument, x: number, y: number, size: number) {
  doc.save();
  doc.roundedRect(x, y, size, size, size * 0.22).fill('#101B3D');
  // Subtle inner gold accent border
  doc.roundedRect(x + 2.5, y + 2.5, size - 5, size - 5, size * 0.18).strokeColor('#F5B942').lineWidth(0.9).stroke();

  const cx = x + size / 2;
  const cy = y + size * 0.44;
  // Graduation cap diamond
  doc
    .moveTo(cx, cy - size * 0.19)
    .lineTo(cx + size * 0.29, cy - size * 0.04)
    .lineTo(cx, cy + size * 0.11)
    .lineTo(cx - size * 0.29, cy - size * 0.04)
    .closePath()
    .fill('#2563EB');
  // Cap highlight stroke
  doc
    .moveTo(cx, cy - size * 0.19)
    .lineTo(cx + size * 0.29, cy - size * 0.04)
    .lineTo(cx, cy + size * 0.11)
    .lineTo(cx - size * 0.29, cy - size * 0.04)
    .closePath()
    .strokeColor('#FFFFFF')
    .lineWidth(0.7)
    .stroke();
  // Cap band
  doc.roundedRect(cx - size * 0.16, cy + size * 0.08, size * 0.32, size * 0.1, 2).fill('#FFFFFF');
  // Tassel
  doc.moveTo(cx + size * 0.24, cy - size * 0.01).lineTo(cx + size * 0.24, cy + size * 0.16).strokeColor('#F5B942').lineWidth(1.4).stroke();
  doc.circle(cx + size * 0.24, cy + size * 0.18, 2.2).fill('#F5B942');
  // Brand lettermark at bottom
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(size * 0.13).text('EDUVISTA', x, y + size * 0.72, {
    width: size,
    align: 'center',
  });
  doc.restore();
}

/**
 * Safely resolves an institute logo buffer ONLY from local workspace /public assets
 * or HTTPS URLs (strict SSRF guard: refuses private/loopback hosts and caps size to 2 MB).
 */
async function tryLoadLogoBuffer(logoUrl: string | null | undefined): Promise<Buffer | null> {
  if (!logoUrl) return null;
  // PDFKit cannot natively decode SVGs — use vector emblem fallback for .svg URLs
  if (/\.svg(\?|$)/i.test(logoUrl)) return null;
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
      margin: 40,
      info: {
        Title: 'Official Student Fee Receipt',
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

  const grossFee = Number(data.gross_course_fee ?? data.total_course_fee ?? 0);
  const discount = Number(data.discount_amount ?? 0);
  const scholarship = Number(data.scholarship_amount ?? 0);
  const netFee = Number(data.total_course_fee ?? 0);
  const prevPaid = Number(data.previous_amount_paid ?? 0);
  const received = Number(data.amount_received ?? 0);
  const totalPaidToDate = Number(data.total_paid_to_date ?? prevPaid + received);
  const remaining = Number(data.remaining_balance ?? Math.max(0, netFee - totalPaidToDate));

  return renderPdfToBuffer((doc) => {
    const left = 40;
    const width = 595.28 - 80; // 515.28 pt
    const right = left + width;

    // Outer subtle A4 certificate border
    doc.roundedRect(left - 12, 24, width + 24, 794, 8).strokeColor('#E2E8F0').lineWidth(0.9).stroke();

    // Top dual-tone header accent bar
    doc.rect(left - 12, 24, width * 0.72 + 12, 7).fill('#101B3D');
    doc.rect(left + width * 0.72, 24, width * 0.28 + 12, 7).fill('#F5B942');

    // Institute Logo (PNG/JPEG or crisp vector emblem fallback)
    let drewImage = false;
    if (logoBuffer) {
      try {
        doc.image(logoBuffer, left, 46, { fit: [60, 60] });
        drewImage = true;
      } catch {
        drewImage = false;
      }
    }
    if (!drewImage) {
      drawEduVistaVectorEmblem(doc, left, 46, 58);
    }

    const textX = left + 70;
    const headerTextW = width - 70 - 172;
    doc.fillColor('#101B3D').font('Helvetica-Bold').fontSize(16).text(data.institute_name || 'EduVista Institute', textX, 46, {
      width: headerTextW,
    });

    const metaLines: string[] = [];
    if (data.institute_address) metaLines.push(data.institute_address);
    const contactParts = [
      data.institute_phone ? `Ph: ${data.institute_phone}` : '',
      data.institute_email ? `Email: ${data.institute_email}` : '',
    ].filter(Boolean);
    if (contactParts.length > 0) metaLines.push(contactParts.join('  |  '));
    if (data.institute_gstin) metaLines.push(`GSTIN: ${data.institute_gstin}`);
    if (metaLines.length === 0) metaLines.push('Official Coaching Institute Fee Receipt');

    doc.fillColor('#475569').font('Helvetica').fontSize(8.2).text(metaLines.join('\n'), textX, doc.y + 3, {
      width: headerTextW,
      lineGap: 1.8,
    });

    // Receipt title box on top right
    const badgeW = 162;
    const badgeX = right - badgeW;
    doc.roundedRect(badgeX, 44, badgeW, 64, 6).fillAndStroke('#EFF6FF', '#BFDBFE');
    doc.fillColor('#1E3A8A').font('Helvetica-Bold').fontSize(8.8).text('OFFICIAL FEE RECEIPT', badgeX, 53, {
      width: badgeW,
      align: 'center',
    });
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text(data.receipt_number, badgeX, 68, {
      width: badgeW,
      align: 'center',
    });
    const statusColor = isRefunded ? '#B45309' : '#047857';
    doc.roundedRect(badgeX + 20, 86, badgeW - 40, 14, 4).fill(isRefunded ? '#FEF3C7' : '#D1FAE5');
    doc.fillColor(statusColor).font('Helvetica-Bold').fontSize(7.4).text(statusUpper === 'PAID' ? 'SUCCESSFUL / PAID' : statusUpper, badgeX + 20, 90, {
      width: badgeW - 40,
      align: 'center',
    });

    let y = Math.max(doc.y + 16, 120);
    doc.moveTo(left, y).lineTo(right, y).strokeColor('#CBD5E1').lineWidth(0.9).stroke();
    y += 14;

    // Student & Receipt Information Card
    doc.fillColor('#1E3A8A').font('Helvetica-Bold').fontSize(9.2).text('STUDENT & RECEIPT DETAILS', left, y);
    y += 14;

    const showContactRow = Boolean(data.student_phone || data.guardian_name || data.guardian_phone);
    const infoBoxH = showContactRow ? 122 : 94;
    doc.roundedRect(left, y, width, infoBoxH, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
    const col1X = left + 14;
    const col2X = left + width / 2 + 10;
    const halfW = width / 2 - 26;

    const field = (label: string, value: string, x: number, fy: number, w: number) => {
      doc.fillColor('#64748B').font('Helvetica').fontSize(7.6).text(label.toUpperCase(), x, fy, { width: w });
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.3).text(value || '-', x, fy + 10, { width: w });
    };

    field('Student Name', data.student_name, col1X, y + 10, halfW);
    field('Admission / Student No.', data.admission_number || '-', col2X, y + 10, halfW);
    field('Class / Course', [data.class_name, data.course_name].filter(Boolean).join(' — ') || '-', col1X, y + 38, halfW);
    field('Batch', data.batch_name || 'Not Assigned', col2X, y + 38, halfW);
    field('Academic Year', data.academic_year || '-', col1X, y + 66, halfW);
    field('Payment Date & Time', fmtDateTime(data.payment_timestamp), col2X, y + 66, halfW);
    if (showContactRow) {
      field('Student Phone', data.student_phone || '-', col1X, y + 94, halfW);
      field(
        'Parent / Guardian',
        [data.guardian_name, data.guardian_phone].filter(Boolean).join(' · ') || '-',
        col2X,
        y + 94,
        halfW
      );
    }

    y += infoBoxH + 16;

    // Fee & Payment Breakdown Table
    doc.fillColor('#1E3A8A').font('Helvetica-Bold').fontSize(9.2).text('FEE & PAYMENT SUMMARY', left, y);
    y += 14;

    doc.rect(left, y, width, 23).fill('#101B3D');
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.2);
    doc.text('PARTICULARS / DESCRIPTION', left + 14, y + 7, { width: 325 });
    doc.text('AMOUNT (INR)', right - 154, y + 7, { width: 140, align: 'right' });
    y += 23;

    const addRow = (
      label: string,
      value: string,
      opts: { bold?: boolean; bg?: string; color?: string; h?: number } = {}
    ) => {
      const rh = opts.h || 23;
      if (opts.bg) {
        doc.rect(left, y, width, rh).fill(opts.bg);
      }
      doc.moveTo(left, y + rh).lineTo(right, y + rh).strokeColor('#E2E8F0').lineWidth(0.6).stroke();
      doc.fillColor(opts.color || '#1E293B').font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.bold ? 9.6 : 8.9);
      doc.text(label, left + 14, y + 6.5, { width: 335 });
      doc.text(value, right - 154, y + 6.5, { width: 140, align: 'right' });
      y += rh;
    };

    if (discount > 0 || scholarship > 0) {
      addRow('Gross Course Fee', fmtMoney(grossFee));
      if (discount > 0) addRow('Less: Fee Discount', `- ${fmtMoney(discount)}`, { color: '#475569' });
      if (scholarship > 0) addRow('Less: Scholarship / Concession', `- ${fmtMoney(scholarship)}`, { color: '#475569' });
      addRow('Net Payable Course Fee', fmtMoney(netFee), { bold: true, bg: '#F8FAFC' });
    } else {
      addRow('Total Course Fee (Net Payable)', fmtMoney(netFee));
    }

    addRow('Previously Paid Amount', fmtMoney(prevPaid));
    addRow(
      `Current Amount Received${data.installment_label ? ` — ${data.installment_label}` : ''}`,
      fmtMoney(received),
      { bold: true, bg: '#ECFDF5', color: '#065F46', h: 27 }
    );
    addRow('Total Paid to Date', fmtMoney(totalPaidToDate), { color: '#0F766E' });
    addRow('Remaining Balance Due', fmtMoney(remaining), {
      bold: true,
      bg: remaining > 0 ? '#FFFBEB' : '#F0FDF4',
      color: remaining > 0 ? '#B45309' : '#047857',
      h: 25,
    });

    if (data.refund_amount && data.refund_amount > 0) {
      addRow(`Refunded Amount${data.refund_reason ? ` (${data.refund_reason})` : ''}`, `- ${fmtMoney(data.refund_amount)}`, {
        bold: true,
        bg: '#FEF2F2',
        color: '#B91C1C',
      });
    }

    // Outer table frame
    y += 10;

    // Amount in words banner
    doc.roundedRect(left, y, width, 30, 5).fillAndStroke('#EFF6FF', '#DBEAFE');
    doc.fillColor('#1E3A8A').font('Helvetica-Bold').fontSize(7.6).text('AMOUNT IN WORDS (RECEIVED):', left + 12, y + 6);
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9).text(rupeesInWords(received), left + 12, y + 16, {
      width: width - 24,
    });
    y += 42;

    // Transaction Metadata Box
    const txBoxH = data.notes ? 96 : 70;
    doc.roundedRect(left, y, width, txBoxH, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
    field('Payment Mode', methodUpper, col1X, y + 11, halfW);
    field('Payment Status', statusUpper === 'PAID' ? 'SUCCESSFUL / PAID' : statusUpper, col2X, y + 11, halfW);
    if (data.razorpay_payment_id) {
      field('Razorpay Payment ID', data.razorpay_payment_id, col1X, y + 39, halfW);
      field('Razorpay Order ID', data.razorpay_order_id || '-', col2X, y + 39, halfW);
    } else {
      field('Transaction / UTR Ref.', data.payment_reference || 'Cash Entry', col1X, y + 39, halfW);
      field('Collected / Recorded By', data.collected_by_name || 'Authorized Staff', col2X, y + 39, halfW);
    }
    if (data.notes) {
      field('Remarks / Notes', data.notes, col1X, y + 67, width - 28);
    }

    y += txBoxH + 26;

    // Official Seal & Authorized Signatory Section (aligned cleanly near bottom)
    const sigY = Math.min(Math.max(y, 625), 670);
    doc.roundedRect(left, sigY, 210, 68, 6).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    doc.circle(left + 38, sigY + 34, 22).strokeColor('#94A3B8').lineWidth(0.8).stroke();
    doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(6.5).text('OFFICIAL', left + 16, sigY + 27, { width: 44, align: 'center' });
    doc.text('SEAL', left + 16, sigY + 35, { width: 44, align: 'center' });
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8.2).text(data.institute_name || 'Institute', left + 70, sigY + 21, { width: 132 });
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.4).text('Verified Official Fee Receipt\nKeep safely for future reference.', left + 70, sigY + 34, { width: 132, lineGap: 1.8 });

    const sigX = right - 210;
    doc.moveTo(sigX, sigY + 42).lineTo(right, sigY + 42).strokeColor('#334155').lineWidth(0.9).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9).text('Authorized Signatory', sigX, sigY + 47, { width: 210, align: 'center' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.5).text(
      methodUpper === 'RAZORPAY'
        ? `Verified Digital Payment (${data.razorpay_payment_id || data.payment_reference || 'Online'})`
        : `Collected by: ${data.collected_by_name || 'Authorized Staff'}`,
      sigX,
      sigY + 59,
      { width: 210, align: 'center' }
    );

    // Footer disclaimer
    const footY = 768;
    doc.moveTo(left, footY).lineTo(right, footY).strokeColor('#CBD5E1').lineWidth(0.7).stroke();
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.4).text(
      `This is a computer-generated official fee receipt issued by ${data.institute_name}. Receipt No: ${data.receipt_number}. Subject to realization of cheque/bank transfer if applicable. Refunds, if any, are issued via separate Credit Note documents.`,
      left,
      footY + 8,
      { width, align: 'center', lineGap: 1.8 }
    );
    doc.fillColor('#1E3A8A').font('Helvetica-Bold').fontSize(7.2).text(
      'Powered by EduVista Coaching ERP + LMS',
      left,
      footY + 30,
      { width, align: 'center' }
    );
  });
}

export async function generateRefundReceiptPdfBuffer(data: RefundReceiptSnapshot): Promise<Buffer> {
  return renderPdfToBuffer((doc) => {
    const left = 40;
    const width = 595.28 - 80;
    const right = left + width;

    doc.roundedRect(left - 12, 24, width + 24, 794, 8).strokeColor('#E2E8F0').lineWidth(0.9).stroke();
    doc.rect(left - 12, 24, width + 24, 7).fill('#B45309');
    drawEduVistaVectorEmblem(doc, left, 46, 52);

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(16).text(data.institute_name || 'Institute', left + 64, 48, { width: 270 });
    const contact = [data.institute_address, data.institute_phone ? `Ph: ${data.institute_phone}` : '', data.institute_email || '']
      .filter(Boolean)
      .join(' | ');
    doc.fillColor('#475569').font('Helvetica').fontSize(8.4).text(contact, left + 64, doc.y + 3, { width: 270 });

    const badgeX = right - 165;
    doc.roundedRect(badgeX, 44, 165, 58, 6).fillAndStroke('#FFFBEB', '#FCD34D');
    doc.fillColor('#B45309').font('Helvetica-Bold').fontSize(9).text('FEE REFUND / CREDIT NOTE', badgeX, 54, { width: 165, align: 'center' });
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(data.refund_number, badgeX, 70, { width: 165, align: 'center' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.6).text(`Against: ${data.original_receipt_number}`, badgeX, 85, { width: 165, align: 'center' });

    let y = 124;
    doc.moveTo(left, y).lineTo(right, y).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    y += 18;

    const line = (label: string, value: string) => {
      doc.fillColor('#64748B').font('Helvetica').fontSize(8.8).text(label, left + 12, y, { width: 180 });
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
    line('Amount in Words', rupeesInWords(data.refund_amount));
    line('Reason for Refund', data.reason);
    line('Refund Reference', data.reference_number || '-');
    line('Processed By', data.processed_by_name || 'Authorized Staff');
    line('Refund Date & Time', fmtDateTime(data.created_at));

    doc.fillColor('#64748B').font('Helvetica').fontSize(7.8).text(
      `This Credit Note documents a refund issued against original receipt ${data.original_receipt_number}. The original receipt record is preserved permanently.`,
      left,
      768,
      { width, align: 'center' }
    );
  });
}
