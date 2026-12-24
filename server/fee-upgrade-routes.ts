import crypto from 'crypto';
import type { Express, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { ensureUpgradeSchema } from './upgrade-schema.js';
import { hashToken, logAuditPg } from './db-service.js';
import { issueFeePaymentAndReceipt } from './receipt-routes.js';
import {
  buildFeeReminderEmail,
  buildPaymentConfirmationEmail,
  getEmailConfig,
  loadInstituteBrand,
  sendAppEmail,
} from './email-service.js';
import { generateFeeReceiptPdfBuffer } from './receipt-pdf.js';
import { downloadFromSupabaseStorage } from './storage.js';
import type { UpgradeRoutesDeps } from './provisioning-routes.js';

function csvCell(val: unknown): string {
  let s = String(val ?? '');
  // Neutralize spreadsheet formula injection (CWE-1236)
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildSafeCsv(headers: string[], rows: Array<Record<string, unknown>>, keys: string[]): string {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(keys.map((k) => csvCell(row[k])).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

async function buildXlsxBuffer(sheetName: string, headers: string[], keys: string[], rows: Array<Record<string, unknown>>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  ws.columns = headers.map((h, i) => ({
    header: h,
    key: keys[i],
    width: Math.max(14, Math.min(34, h.length + 6)),
  }));
  const hdr = ws.getRow(1);
  hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  hdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF101B3D' } };
  for (const r of rows) {
    const clean: Record<string, unknown> = {};
    for (const k of keys) {
      let v = r[k] ?? '';
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) v = `'${v}`;
      clean[k] = v;
    }
    ws.addRow(clean);
  }
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab);
}

function buildTablePdfBuffer(title: string, headers: string[], keys: string[], rows: Array<Record<string, unknown>>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 28 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fillColor('#101B3D').font('Helvetica-Bold').fontSize(15).text(`EduVista — ${title}`);
    doc.fillColor('#64748B').font('Helvetica').fontSize(8.5).text(`Generated: ${new Date().toLocaleString('en-IN')} · Records: ${rows.length}`);
    doc.moveDown(0.8);

    const usableW = 841.89 - 56;
    const colW = usableW / headers.length;
    let y = doc.y;

    const drawHeader = () => {
      doc.rect(28, y, usableW, 18).fill('#101B3D');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.2);
      headers.forEach((h, i) => {
        doc.text(h, 31 + i * colW, y + 5, { width: colW - 6, ellipsis: true, lineBreak: false });
      });
      y += 18;
    };

    drawHeader();
    doc.font('Helvetica').fontSize(7);
    rows.forEach((r, idx) => {
      if (y > 545) {
        doc.addPage({ size: 'A4', layout: 'landscape', margin: 28 });
        y = 32;
        drawHeader();
      }
      if (idx % 2 === 1) doc.rect(28, y, usableW, 15).fill('#F8FAFC');
      doc.fillColor('#1E293B');
      keys.forEach((k, i) => {
        doc.text(String(r[k] ?? ''), 31 + i * colW, y + 4, { width: colW - 6, ellipsis: true, lineBreak: false });
      });
      y += 15;
    });
    doc.end();
  });
}

async function nextCashRequestSeq(client: PoolClient, instituteId: string, yearCode: string): Promise<number> {
  const res = await client.query(
    `INSERT INTO public.cash_request_sequences (institute_id, year_code, last_number, updated_at)
     VALUES ($1,$2,1,now())
     ON CONFLICT (institute_id, year_code)
     DO UPDATE SET last_number = public.cash_request_sequences.last_number + 1, updated_at = now()
     RETURNING last_number`,
    [instituteId, yearCode]
  );
  return Number(res.rows[0].last_number);
}

export async function createReceiptShareToken(pool: Pool, receiptId: string, ttlDays = 7): Promise<string> {
  await ensureUpgradeSchema(pool);
  const raw = crypto.randomBytes(24).toString('base64url');
  const hash = hashToken(raw);
  const exp = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  await pool.query(
    `INSERT INTO public.receipt_download_tokens (receipt_id, token_hash, expires_at) VALUES ($1,$2,$3)`,
    [receiptId, hash, exp.toISOString()]
  );
  return raw;
}

export async function sendPaymentConfirmationEmailIfPossible(pool: Pool, receiptRow: Record<string, unknown>) {
  try {
    const stuId = String(receiptRow.student_id || '');
    if (!stuId) return;
    const stuRes = await pool.query(`SELECT full_name, email FROM public.students WHERE id = $1 LIMIT 1`, [stuId]);
    const email = String(stuRes.rows[0]?.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) return;

    const cfg = getEmailConfig();
    const token = await createReceiptShareToken(pool, String(receiptRow.id), 7);
    const dlUrl = `${cfg.appBaseUrl}/api/receipts/shared/${encodeURIComponent(token)}`;
    const brand = await loadInstituteBrand(pool, String(receiptRow.institute_id));
    const tpl = buildPaymentConfirmationEmail({
      institute: brand,
      studentName: String(receiptRow.student_name || stuRes.rows[0]?.full_name || 'Student'),
      receiptNumber: String(receiptRow.receipt_number),
      amountPaid: Number(receiptRow.amount_received ?? receiptRow.amount ?? 0),
      remainingBalance: Number(receiptRow.remaining_balance ?? 0),
      paymentMethod: String(receiptRow.payment_method || 'CASH'),
      paymentReference: (receiptRow.razorpay_payment_id as string) || (receiptRow.payment_reference as string) || null,
      paymentDate: receiptRow.payment_timestamp
        ? new Date(String(receiptRow.payment_timestamp)).toLocaleDateString('en-IN')
        : new Date().toLocaleDateString('en-IN'),
      courseName: (receiptRow.course_name as string) || null,
      receiptDownloadUrl: dlUrl,
    });
    await sendAppEmail(pool, {
      instituteId: String(receiptRow.institute_id),
      to: email,
      recipientName: String(receiptRow.student_name || 'Student'),
      templateType: 'payment_confirmation',
      subject: tpl.subject,
      html: tpl.html,
      relatedEntityType: 'receipts',
      relatedEntityId: String(receiptRow.id),
    });
  } catch {
    // Email notification must never roll back a confirmed payment receipt
  }
}

export function registerFeeUpgradeRoutes(apiApp: Express, deps: UpgradeRoutesDeps) {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler } = deps;

  // ---------------------------------------------------------------------------
  // 1. TOKENIZED RECEIPT DOWNLOAD FOR EMAIL LINKS (HASHED + TIME-LIMITED)
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/receipts/shared/:token',
    asyncHandler(async (req, res) => {
      const raw = String(req.params.token || '').trim();
      if (raw.length < 16) {
        res.status(400).json({ error: 'Invalid download token.' });
        return;
      }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const tHash = hashToken(raw);
      const found = await pool.query(
        `SELECT r.*, t.expires_at
         FROM public.receipt_download_tokens t
         JOIN public.receipts r ON r.id = t.receipt_id
         WHERE t.token_hash = $1 LIMIT 1`,
        [tHash]
      );
      const r = found.rows[0];
      if (!r || new Date(String(r.expires_at)).getTime() < Date.now()) {
        res.status(404).json({ error: 'This receipt download link is invalid or has expired. Please sign in to your EduVista portal to download the receipt.' });
        return;
      }

      let pdfBuffer: Buffer | null = null;
      if (r.storage_bucket && r.storage_path) {
        pdfBuffer = await downloadFromSupabaseStorage(String(r.storage_bucket), String(r.storage_path));
      }
      if (!pdfBuffer) {
        const blob = await pool.query(`SELECT content_bytea FROM public.receipt_pdf_blobs WHERE receipt_id = $1`, [r.id]);
        if (blob.rows[0]?.content_bytea) pdfBuffer = blob.rows[0].content_bytea as Buffer;
      }
      if (!pdfBuffer) {
        pdfBuffer = await generateFeeReceiptPdfBuffer({
          receipt_number: String(r.receipt_number),
          institute_name: String(r.institute_name || 'Institute'),
          institute_address: r.institute_address || null,
          institute_phone: r.institute_phone || null,
          institute_email: r.institute_email || null,
          institute_gstin: r.institute_gstin || null,
          institute_logo_url: r.institute_logo_url || null,
          student_name: String(r.student_name || 'Student'),
          admission_number: r.admission_number || null,
          class_name: r.class_name || null,
          course_name: r.course_name || null,
          batch_name: r.batch_name || null,
          academic_year: String(r.academic_year || ''),
          payment_timestamp: r.payment_timestamp ? new Date(String(r.payment_timestamp)).toISOString() : new Date().toISOString(),
          installment_label: r.installment_label || null,
          total_course_fee: Number(r.total_course_fee ?? r.amount ?? 0),
          previous_amount_paid: Number(r.previous_amount_paid ?? 0),
          amount_received: Number(r.amount_received ?? r.amount ?? 0),
          remaining_balance: Number(r.remaining_balance ?? 0),
          payment_method: String(r.payment_method || 'CASH'),
          payment_reference: r.payment_reference || null,
          razorpay_payment_id: r.razorpay_payment_id || null,
          razorpay_order_id: r.razorpay_order_id || null,
          payment_status: String(r.payment_status || 'PAID'),
          collected_by_name: r.collected_by_name || null,
          refund_amount: Number(r.refund_amount ?? 0),
          refund_reason: r.refund_reason || null,
        });
      }

      const safeFilename = `${String(r.receipt_number).replace(/[^A-Z0-9_-]/gi, '_')}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdfBuffer);
    })
  );

  // ---------------------------------------------------------------------------
  // 2. DYNAMIC FEE STRUCTURES CRUD
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/fees/structures',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const user = req.user!;
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      if (instFilter) {
        if (!isValidUuid(instFilter)) { res.status(400).json({ error: 'Invalid institute ID.' }); return; }
        if (!canAccessInstitute(user, instFilter)) { res.status(403).json({ error: 'Unauthorized institute access.' }); return; }
      }
      const rows = instFilter
        ? await pool.query(`SELECT * FROM public.fee_structures WHERE institute_id = $1 ORDER BY created_at DESC`, [instFilter])
        : user.role === 'superadmin'
        ? await pool.query(`SELECT * FROM public.fee_structures ORDER BY created_at DESC`)
        : await pool.query(`SELECT * FROM public.fee_structures WHERE institute_id = ANY($1::uuid[]) ORDER BY created_at DESC`, [user.institute_ids]);
      res.json({
        items: rows.rows.map((r) => ({
          ...r,
          admission_fee: Number(r.admission_fee || 0),
          tuition_fee: Number(r.tuition_fee || 0),
          study_material_fee: Number(r.study_material_fee || 0),
          exam_fee: Number(r.exam_fee || 0),
          other_charges: Number(r.other_charges || 0),
          total_fee: Number(r.total_fee || 0),
        })),
      });
    })
  );

  apiApp.post(
    '/api/fees/structures',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        institute_id: z.string().uuid(),
        class_standard: z.string().max(80).optional(),
        course_id: z.string().uuid().optional().nullable(),
        batch_id: z.string().uuid().optional().nullable(),
        name: z.string().min(2).max(160),
        admission_fee: z.coerce.number().min(0).default(0),
        tuition_fee: z.coerce.number().min(0).default(0),
        study_material_fee: z.coerce.number().min(0).default(0),
        exam_fee: z.coerce.number().min(0).default(0),
        other_charges: z.coerce.number().min(0).default(0),
        installment_template: z
          .array(z.object({ label: z.string().min(1), percent: z.coerce.number().positive().max(100), days_offset: z.coerce.number().min(0) }))
          .default([]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Invalid fee structure payload.' }); return; }
      const d = parsed.data;
      if (!canAccessInstitute(req.user!, d.institute_id)) { res.status(403).json({ error: 'Unauthorized institute access.' }); return; }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const ins = await pool.query(
        `INSERT INTO public.fee_structures (
           institute_id, class_standard, course_id, batch_id, name,
           admission_fee, tuition_fee, study_material_fee, exam_fee, other_charges, installment_template
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) RETURNING *`,
        [
          d.institute_id,
          d.class_standard || null,
          d.course_id || null,
          d.batch_id || null,
          d.name.trim(),
          d.admission_fee,
          d.tuition_fee,
          d.study_material_fee,
          d.exam_fee,
          d.other_charges,
          JSON.stringify(d.installment_template),
        ]
      );
      await logAuditPg(pool, req.user, 'FEE_STRUCTURE_CREATED', 'fee_structures', ins.rows[0].id, d.institute_id, { name: d.name });
      res.status(201).json({ item: ins.rows[0] });
    })
  );

  apiApp.delete(
    '/api/fees/structures/:id',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) { res.status(400).json({ error: 'Invalid fee structure ID.' }); return; }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const found = (await pool.query(`SELECT institute_id FROM public.fee_structures WHERE id = $1`, [req.params.id])).rows[0];
      if (!found) { res.status(404).json({ error: 'Fee structure not found.' }); return; }
      if (!canAccessInstitute(req.user!, String(found.institute_id))) { res.status(403).json({ error: 'Unauthorized institute access.' }); return; }
      await pool.query(`DELETE FROM public.fee_structures WHERE id = $1`, [req.params.id]);
      res.json({ ok: true });
    })
  );

  // ---------------------------------------------------------------------------
  // 3. INSTALLMENTS
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/fees/installments',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const user = req.user!;
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      const rows =
        user.role === 'student'
          ? await pool.query(
              `SELECT fi.*, s.full_name AS student_name, s.admission_number,
                      CASE WHEN fi.paid_amount >= fi.amount THEN 'paid'
                           WHEN fi.due_date < current_date THEN 'overdue'
                           WHEN fi.paid_amount > 0 THEN 'partial'
                           ELSE 'pending' END AS computed_status
               FROM public.fee_installments fi
               JOIN public.students s ON s.id = fi.student_id
               WHERE fi.student_id = $1
               ORDER BY fi.due_date ASC`,
              [user.student_id || '00000000-0000-0000-0000-000000000000']
            )
          : instFilter && isValidUuid(instFilter) && canAccessInstitute(user, instFilter)
          ? await pool.query(
              `SELECT fi.*, s.full_name AS student_name, s.admission_number,
                      CASE WHEN fi.paid_amount >= fi.amount THEN 'paid'
                           WHEN fi.due_date < current_date THEN 'overdue'
                           WHEN fi.paid_amount > 0 THEN 'partial'
                           ELSE 'pending' END AS computed_status
               FROM public.fee_installments fi
               JOIN public.students s ON s.id = fi.student_id
               WHERE fi.institute_id = $1
               ORDER BY fi.due_date ASC`,
              [instFilter]
            )
          : user.role === 'superadmin'
          ? await pool.query(
              `SELECT fi.*, s.full_name AS student_name, s.admission_number,
                      CASE WHEN fi.paid_amount >= fi.amount THEN 'paid'
                           WHEN fi.due_date < current_date THEN 'overdue'
                           WHEN fi.paid_amount > 0 THEN 'partial'
                           ELSE 'pending' END AS computed_status
               FROM public.fee_installments fi
               JOIN public.students s ON s.id = fi.student_id
               ORDER BY fi.due_date ASC`
            )
          : await pool.query(
              `SELECT fi.*, s.full_name AS student_name, s.admission_number,
                      CASE WHEN fi.paid_amount >= fi.amount THEN 'paid'
                           WHEN fi.due_date < current_date THEN 'overdue'
                           WHEN fi.paid_amount > 0 THEN 'partial'
                           ELSE 'pending' END AS computed_status
               FROM public.fee_installments fi
               JOIN public.students s ON s.id = fi.student_id
               WHERE fi.institute_id = ANY($1::uuid[])
               ORDER BY fi.due_date ASC`,
              [user.institute_ids]
            );
      res.json({
        items: rows.rows.map((r) => ({
          ...r,
          amount: Number(r.amount),
          paid_amount: Number(r.paid_amount),
          status: r.computed_status,
        })),
      });
    })
  );

  apiApp.post(
    '/api/fees/accounts/:id/installments',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) { res.status(400).json({ error: 'Invalid fee account ID.' }); return; }
      const schema = z.object({
        installments: z.array(z.object({ label: z.string().min(1).max(120), amount: z.coerce.number().positive(), due_date: z.string().min(8) })).min(1),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Provide at least one valid installment.' }); return; }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const acc = (await pool.query(`SELECT * FROM public.student_fee_accounts WHERE id = $1`, [req.params.id])).rows[0];
      if (!acc) { res.status(404).json({ error: 'Fee account not found.' }); return; }
      if (!canAccessInstitute(req.user!, String(acc.institute_id))) { res.status(403).json({ error: 'Unauthorized institute access.' }); return; }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM public.fee_installments WHERE fee_account_id = $1 AND paid_amount = 0`, [acc.id]);
        const maxRes = await client.query(`SELECT coalesce(max(installment_number), 0)::int AS m FROM public.fee_installments WHERE fee_account_id = $1`, [acc.id]);
        let nextNo = Number(maxRes.rows[0]?.m || 0);
        for (const it of parsed.data.installments) {
          nextNo += 1;
          await client.query(
            `INSERT INTO public.fee_installments (fee_account_id, student_id, institute_id, installment_number, label, amount, due_date, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'pending')`,
            [acc.id, acc.student_id, acc.institute_id, nextNo, it.label.trim(), it.amount, it.due_date]
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      res.status(201).json({ ok: true });
    })
  );

  // ---------------------------------------------------------------------------
  // 4. CASH PAYMENT REQUESTS (STUDENT SUBMITS -> ADMIN CONFIRMS / REJECTS)
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/fees/cash-requests',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const user = req.user!;
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      const baseSql = `SELECT cpr.*, s.full_name AS student_name, s.admission_number, i.name AS institute_name
                       FROM public.cash_payment_requests cpr
                       JOIN public.students s ON s.id = cpr.student_id
                       JOIN public.institutes i ON i.id = cpr.institute_id`;
      const rows =
        user.role === 'student'
          ? await pool.query(`${baseSql} WHERE cpr.student_id = $1 ORDER BY cpr.created_at DESC`, [user.student_id || '00000000-0000-0000-0000-000000000000'])
          : instFilter && isValidUuid(instFilter) && canAccessInstitute(user, instFilter)
          ? await pool.query(`${baseSql} WHERE cpr.institute_id = $1 ORDER BY cpr.created_at DESC`, [instFilter])
          : user.role === 'superadmin'
          ? await pool.query(`${baseSql} ORDER BY cpr.created_at DESC`)
          : await pool.query(`${baseSql} WHERE cpr.institute_id = ANY($1::uuid[]) ORDER BY cpr.created_at DESC`, [user.institute_ids]);
      res.json({
        items: rows.rows.map((r) => ({
          ...r,
          requested_amount: Number(r.requested_amount),
          confirmed_amount: r.confirmed_amount !== null ? Number(r.confirmed_amount) : null,
        })),
      });
    })
  );

  apiApp.post(
    '/api/fees/cash-requests',
    requireAuth,
    requireRole('student', 'owner', 'superadmin'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        fee_account_id: z.string().uuid(),
        installment_id: z.string().uuid().optional().nullable(),
        requested_amount: z.coerce.number().positive(),
        remarks: z.string().max(400).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Enter a valid cash payment amount.' }); return; }
      const d = parsed.data;
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const acc = (await pool.query(`SELECT * FROM public.student_fee_accounts WHERE id = $1`, [d.fee_account_id])).rows[0];
      if (!acc) { res.status(404).json({ error: 'Fee account not found.' }); return; }
      const user = req.user!;
      if (user.role === 'student' && acc.student_id !== user.student_id) {
        res.status(403).json({ error: 'You can only submit a cash request for your own fee account.' });
        return;
      }
      if (user.role !== 'student' && !canAccessInstitute(user, String(acc.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }
      const balanceDue = Number(acc.balance_due || 0);
      if (d.requested_amount > balanceDue + 0.01) {
        res.status(400).json({ error: `Requested amount exceeds remaining balance due of Rs. ${balanceDue.toFixed(2)}.` });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const yr = String(new Date().getFullYear());
        const seq = await nextCashRequestSeq(client, String(acc.institute_id), yr);
        const reqNo = `CPR-${yr}-${String(seq).padStart(5, '0')}`;
        const ins = await client.query(
          `INSERT INTO public.cash_payment_requests (
             request_number, fee_account_id, student_id, institute_id, installment_id, requested_amount, remarks, status
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING *`,
          [reqNo, acc.id, acc.student_id, acc.institute_id, d.installment_id || null, d.requested_amount, d.remarks || null]
        );
        await client.query('COMMIT');
        await logAuditPg(pool, user, 'CASH_REQUEST_CREATED', 'cash_payment_requests', ins.rows[0].id, String(acc.institute_id), { request_number: reqNo });
        res.status(201).json({
          item: { ...ins.rows[0], requested_amount: Number(ins.rows[0].requested_amount) },
          instructions: 'Please visit your institute office with the cash amount and quote your Request Number. Once an authorized administrator confirms cash receipt, your fee ledger will update and your official PDF receipt will be generated automatically.',
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    })
  );

  apiApp.post(
    '/api/fees/cash-requests/:id/confirm',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) { res.status(400).json({ error: 'Invalid request ID.' }); return; }
      const schema = z.object({
        confirmed_amount: z.coerce.number().positive(),
        collection_date: z.string().min(8).optional(),
        collector_name: z.string().min(2).max(120).optional(),
        admin_remarks: z.string().max(400).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Enter the verified cash amount received.' }); return; }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const reqRow = (await pool.query(`SELECT * FROM public.cash_payment_requests WHERE id = $1`, [req.params.id])).rows[0];
      if (!reqRow) { res.status(404).json({ error: 'Cash payment request not found.' }); return; }
      if (!canAccessInstitute(req.user!, String(reqRow.institute_id))) { res.status(403).json({ error: 'Unauthorized institute access.' }); return; }
      if (reqRow.status !== 'pending') { res.status(409).json({ error: `Cash request is already ${reqRow.status}.` }); return; }

      const collector = parsed.data.collector_name?.trim() || req.user!.full_name;
      const result = await issueFeePaymentAndReceipt(pool, {
        idempotencyKey: `cpr_${reqRow.id}`,
        feeAccountId: String(reqRow.fee_account_id),
        amount: parsed.data.confirmed_amount,
        paymentMethod: 'cash',
        referenceNumber: String(reqRow.request_number),
        installmentLabel: `Cash Request ${reqRow.request_number}`,
        notes: parsed.data.admin_remarks || reqRow.remarks || null,
        collectedByAccountId: req.user!.id,
        collectedByName: collector,
      });

      await pool.query(
        `UPDATE public.cash_payment_requests
         SET status = 'confirmed', confirmed_amount = $1, collection_date = coalesce($2::date, current_date),
             collector_name = $3, admin_remarks = $4, transaction_id = $5, receipt_id = $6,
             confirmed_by_account_id = $7, confirmed_at = now(), updated_at = now()
         WHERE id = $8`,
        [
          parsed.data.confirmed_amount,
          parsed.data.collection_date || null,
          collector,
          parsed.data.admin_remarks || null,
          result.transaction.id || null,
          result.receipt.id || null,
          req.user!.id,
          reqRow.id,
        ]
      );

      if (reqRow.installment_id) {
        await pool.query(
          `UPDATE public.fee_installments
           SET paid_amount = LEAST(amount, paid_amount + $1),
               status = CASE WHEN paid_amount + $1 >= amount THEN 'paid' ELSE 'partial' END,
               updated_at = now()
           WHERE id = $2`,
          [parsed.data.confirmed_amount, reqRow.installment_id]
        );
      }

      if (!result.duplicate && result.receipt?.id) {
        sendPaymentConfirmationEmailIfPossible(pool, result.receipt).catch(() => {});
      }

      await logAuditPg(pool, req.user, 'CASH_REQUEST_CONFIRMED', 'cash_payment_requests', String(reqRow.id), String(reqRow.institute_id), {
        request_number: reqRow.request_number,
        amount: parsed.data.confirmed_amount,
        receipt_number: result.receipt.receipt_number,
      });

      res.json({ ok: true, ...result });
    })
  );

  apiApp.post(
    '/api/fees/cash-requests/:id/reject',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) { res.status(400).json({ error: 'Invalid request ID.' }); return; }
      const adminRemarks = String(req.body?.admin_remarks || '').trim();
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const reqRow = (await pool.query(`SELECT * FROM public.cash_payment_requests WHERE id = $1`, [req.params.id])).rows[0];
      if (!reqRow) { res.status(404).json({ error: 'Cash payment request not found.' }); return; }
      if (!canAccessInstitute(req.user!, String(reqRow.institute_id))) { res.status(403).json({ error: 'Unauthorized institute access.' }); return; }
      if (reqRow.status !== 'pending') { res.status(409).json({ error: `Cash request is already ${reqRow.status}.` }); return; }
      await pool.query(
        `UPDATE public.cash_payment_requests SET status = 'rejected', admin_remarks = $1, confirmed_by_account_id = $2, confirmed_at = now(), updated_at = now() WHERE id = $3`,
        [adminRemarks || 'Rejected by administrator', req.user!.id, reqRow.id]
      );
      await logAuditPg(pool, req.user, 'CASH_REQUEST_REJECTED', 'cash_payment_requests', String(reqRow.id), String(reqRow.institute_id));
      res.json({ ok: true });
    })
  );

  // ---------------------------------------------------------------------------
  // 5. AUTOMATED FEE REMINDERS (SCHEDULE + CRON-PROTECTED RUNNER + LOGS)
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/fees/reminders/schedules',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const rows =
        req.user!.role === 'superadmin'
          ? await pool.query(`SELECT * FROM public.fee_reminder_schedules ORDER BY updated_at DESC`)
          : await pool.query(`SELECT * FROM public.fee_reminder_schedules WHERE institute_id = ANY($1::uuid[])`, [req.user!.institute_ids]);
      res.json({ items: rows.rows });
    })
  );

  apiApp.put(
    '/api/fees/reminders/schedules',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        institute_id: z.string().uuid(),
        days_before_due: z.coerce.number().int().min(0).max(60).default(3),
        send_on_due: z.boolean().default(true),
        overdue_interval_days: z.coerce.number().int().min(1).max(60).default(7),
        is_enabled: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Invalid reminder schedule.' }); return; }
      const d = parsed.data;
      if (!canAccessInstitute(req.user!, d.institute_id)) { res.status(403).json({ error: 'Unauthorized institute access.' }); return; }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const up = await pool.query(
        `INSERT INTO public.fee_reminder_schedules (institute_id, days_before_due, send_on_due, overdue_interval_days, is_enabled, updated_at)
         VALUES ($1,$2,$3,$4,$5,now())
         ON CONFLICT (institute_id) DO UPDATE SET
           days_before_due = EXCLUDED.days_before_due,
           send_on_due = EXCLUDED.send_on_due,
           overdue_interval_days = EXCLUDED.overdue_interval_days,
           is_enabled = EXCLUDED.is_enabled,
           updated_at = now()
         RETURNING *`,
        [d.institute_id, d.days_before_due, d.send_on_due, d.overdue_interval_days, d.is_enabled]
      );
      res.json({ item: up.rows[0] });
    })
  );

  apiApp.get(
    '/api/fees/reminders/logs',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const rows =
        req.user!.role === 'superadmin'
          ? await pool.query(
              `SELECT rl.*, s.full_name AS student_name, s.email AS student_email, i.name AS institute_name
               FROM public.fee_reminder_logs rl
               JOIN public.students s ON s.id = rl.student_id
               JOIN public.institutes i ON i.id = rl.institute_id
               ORDER BY rl.sent_at DESC LIMIT 100`
            )
          : await pool.query(
              `SELECT rl.*, s.full_name AS student_name, s.email AS student_email, i.name AS institute_name
               FROM public.fee_reminder_logs rl
               JOIN public.students s ON s.id = rl.student_id
               JOIN public.institutes i ON i.id = rl.institute_id
               WHERE rl.institute_id = ANY($1::uuid[])
               ORDER BY rl.sent_at DESC LIMIT 100`,
              [req.user!.institute_ids]
            );
      res.json({ items: rows.rows });
    })
  );

  // Protected backend cron endpoint (authorized via CRON_SECRET OR Superadmin session)
  apiApp.post(
    '/api/fees/reminders/run',
    asyncHandler(async (req, res) => {
      const cronSecret = (process.env.CRON_SECRET || '').trim();
      const bearer = String(req.headers.authorization || '').startsWith('Bearer ')
        ? String(req.headers.authorization).slice(7).trim()
        : '';
      const headerSecret = String(req.headers['x-cron-secret'] || '').trim();
      const cronAuthorized = Boolean(cronSecret && (bearer === cronSecret || headerSecret === cronSecret));

      let isAdmin = false;
      if (!cronAuthorized) {
        await new Promise<void>((resolve) => {
          requireAuth(req, res, () => resolve());
        });
        if (res.headersSent) return;
        if (req.user?.role === 'superadmin' || req.user?.role === 'owner') {
          isAdmin = true;
        } else {
          res.status(403).json({ error: 'Only CRON_SECRET or authorized administrators can run fee reminders.' });
          return;
        }
      }

      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const cfg = getEmailConfig();
      const todayIso = new Date().toISOString().slice(0, 10);

      // Query pending/partial/overdue installments whose fee account still has positive balance_due
      const instFilter = isAdmin && req.user!.role !== 'superadmin' ? req.user!.institute_ids : null;
      const candRes = await pool.query(
        `SELECT fi.*, s.full_name AS student_name, s.email AS student_email, s.student_code,
                fa.balance_due, coalesce(sc.days_before_due, 3) AS days_before_due,
                coalesce(sc.send_on_due, true) AS send_on_due,
                coalesce(sc.overdue_interval_days, 7) AS overdue_interval_days,
                coalesce(sc.is_enabled, true) AS is_enabled
         FROM public.fee_installments fi
         JOIN public.students s ON s.id = fi.student_id
         JOIN public.student_fee_accounts fa ON fa.id = fi.fee_account_id
         LEFT JOIN public.fee_reminder_schedules sc ON sc.institute_id = fi.institute_id
         WHERE fa.balance_due > 0
           AND fi.paid_amount < fi.amount
           AND s.email IS NOT NULL AND s.email <> ''
           AND ($1::uuid[] IS NULL OR fi.institute_id = ANY($1::uuid[]))
         ORDER BY fi.due_date ASC`,
        [instFilter]
      );

      let sentCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      for (const row of candRes.rows) {
        if (!row.is_enabled) { skippedCount += 1; continue; }
        const dueDate = String(row.due_date).slice(0, 10);
        const diffDays = Math.round((new Date(dueDate).getTime() - new Date(todayIso).getTime()) / 86400000);
        let reminderType: 'upcoming' | 'due_today' | 'overdue' | null = null;
        let dedupeBucket = todayIso;

        if (diffDays === Number(row.days_before_due)) {
          reminderType = 'upcoming';
        } else if (diffDays === 0 && row.send_on_due) {
          reminderType = 'due_today';
        } else if (diffDays < 0 && Math.abs(diffDays) % Number(row.overdue_interval_days || 7) === 0) {
          reminderType = 'overdue';
          dedupeBucket = `od_${Math.abs(diffDays)}`;
        }
        if (!reminderType) { skippedCount += 1; continue; }

        const dedupeKey = `${row.id}:${reminderType}:${dedupeBucket}`;
        const dup = await pool.query(`SELECT id FROM public.fee_reminder_logs WHERE dedupe_key = $1`, [dedupeKey]);
        if (dup.rows[0]) { skippedCount += 1; continue; }

        const brand = await loadInstituteBrand(pool, String(row.institute_id));
        const tpl = buildFeeReminderEmail({
          institute: brand,
          studentName: String(row.student_name),
          studentCode: row.student_code || null,
          installmentLabel: String(row.label),
          amountDue: Math.max(0, Number(row.amount) - Number(row.paid_amount)),
          totalOutstanding: Number(row.balance_due),
          dueDate,
          reminderType,
          portalUrl: cfg.appBaseUrl,
        });
        const sendRes = await sendAppEmail(pool, {
          instituteId: String(row.institute_id),
          to: String(row.student_email),
          recipientName: String(row.student_name),
          templateType: 'fee_reminder',
          subject: tpl.subject,
          html: tpl.html,
          relatedEntityType: 'fee_installments',
          relatedEntityId: String(row.id),
        });

        await pool.query(
          `INSERT INTO public.fee_reminder_logs (installment_id, fee_account_id, student_id, institute_id, reminder_type, dedupe_key, email_log_id, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (dedupe_key) DO NOTHING`,
          [row.id, row.fee_account_id, row.student_id, row.institute_id, reminderType, dedupeKey, sendRes.logged_id, sendRes.status]
        );
        if (sendRes.status === 'sent') sentCount += 1;
        else failedCount += 1;
      }

      res.json({ ok: true, sent: sentCount, skipped: skippedCount, failed: failedCount, scanned: candRes.rows.length });
    })
  );

  apiApp.post(
    '/api/fees/reminders/send-manual',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({ fee_account_id: z.string().uuid() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Invalid fee account ID.' }); return; }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const r = (
        await pool.query(
          `SELECT fa.*, s.full_name AS student_name, s.email AS student_email, s.student_code
           FROM public.student_fee_accounts fa
           JOIN public.students s ON s.id = fa.student_id
           WHERE fa.id = $1`,
          [parsed.data.fee_account_id]
        )
      ).rows[0];
      if (!r) { res.status(404).json({ error: 'Fee account not found.' }); return; }
      if (!canAccessInstitute(req.user!, String(r.institute_id))) { res.status(403).json({ error: 'Unauthorized institute access.' }); return; }
      if (Number(r.balance_due || 0) <= 0) { res.status(400).json({ error: 'This fee account is already fully paid.' }); return; }
      if (!r.student_email) { res.status(400).json({ error: 'Student email address is not configured.' }); return; }

      const cfg = getEmailConfig();
      const brand = await loadInstituteBrand(pool, String(r.institute_id));
      const tpl = buildFeeReminderEmail({
        institute: brand,
        studentName: String(r.student_name),
        studentCode: r.student_code || null,
        installmentLabel: 'Outstanding Fee Balance',
        amountDue: Number(r.balance_due),
        totalOutstanding: Number(r.balance_due),
        dueDate: new Date().toISOString().slice(0, 10),
        reminderType: 'manual',
        portalUrl: cfg.appBaseUrl,
      });
      const sendRes = await sendAppEmail(pool, {
        instituteId: String(r.institute_id),
        to: String(r.student_email),
        recipientName: String(r.student_name),
        templateType: 'fee_reminder',
        subject: tpl.subject,
        html: tpl.html,
        relatedEntityType: 'student_fee_accounts',
        relatedEntityId: String(r.id),
      });
      await pool.query(
        `INSERT INTO public.fee_reminder_logs (fee_account_id, student_id, institute_id, reminder_type, dedupe_key, email_log_id, status)
         VALUES ($1,$2,$3,'manual',$4,$5,$6)`,
        [r.id, r.student_id, r.institute_id, `manual:${r.id}:${Date.now()}`, sendRes.logged_id, sendRes.status]
      );
      res.json({ ok: sendRes.status === 'sent', email_result: sendRes });
    })
  );

  // ---------------------------------------------------------------------------
  // 6. EXPANDED ADMIN REPORTS SUMMARY (ALL 13 KPI CARDS)
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/reports/summary',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const user = req.user!;
      const instParam = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      if (instParam && (!isValidUuid(instParam) || !canAccessInstitute(user, instParam))) {
        res.status(403).json({ error: 'Unauthorized institute filter.' });
        return;
      }
      const allowedInsts =
        user.role === 'superadmin'
          ? (await pool.query(`SELECT id FROM public.institutes`)).rows.map((r) => String(r.id))
          : user.institute_ids;
      const targetIds = instParam ? [instParam] : allowedInsts;
      if (targetIds.length === 0) {
        res.json({
          total_admissions: 0, total_students: 0, total_staff: 0, active_accounts: 0,
          pending_activations: 0, total_course_fees: 0, total_fees_collected: 0,
          online_payments: 0, cash_collections: 0, outstanding_fees: 0, overdue_fees: 0,
          emails_sent: 0, emails_failed: 0, pending_cash_requests: 0,
        });
        return;
      }

      const [admRes, stuRes, tchRes, accRes, feeRes, txRes, ovdRes, emailRes, cprRes] = await Promise.all([
        pool.query(`SELECT count(*)::int AS c FROM public.admissions WHERE institute_id = ANY($1::uuid[])`, [targetIds]),
        pool.query(`SELECT count(*)::int AS c FROM public.students WHERE institute_id = ANY($1::uuid[]) AND status = 'active' AND COALESCE(is_hidden, false) = false`, [targetIds]),
        pool.query(`SELECT count(distinct teacher_id)::int AS c FROM public.teacher_assignments WHERE institute_id = ANY($1::uuid[]) AND is_active = true`, [targetIds]),
        pool.query(
          `SELECT
             count(*) FILTER (WHERE account_status = 'active' AND status = 'active')::int AS active_c,
             count(*) FILTER (WHERE account_status = 'pending_activation')::int AS pending_c
           FROM public.app_accounts
           WHERE $1::boolean OR institute_ids && $2::uuid[]`,
          [user.role === 'superadmin', targetIds]
        ),
        pool.query(
          `SELECT coalesce(sum(fa.net_payable),0)::numeric AS total_fees,
                  coalesce(sum(fa.total_paid),0)::numeric AS collected,
                  coalesce(sum(fa.balance_due),0)::numeric AS outstanding
           FROM public.student_fee_accounts fa
           JOIN public.students s ON s.id = fa.student_id
           WHERE fa.institute_id = ANY($1::uuid[]) AND s.status = 'active' AND COALESCE(s.is_hidden, false) = false`,
          [targetIds]
        ),
        pool.query(
          `SELECT
             coalesce(sum(ft.amount) FILTER (WHERE ft.payment_method = 'razorpay'), 0)::numeric AS online_amt,
             coalesce(sum(ft.amount) FILTER (WHERE ft.payment_method = 'cash'), 0)::numeric AS cash_amt
           FROM public.fee_transactions ft
           JOIN public.students s ON s.id = ft.student_id
           WHERE ft.institute_id = ANY($1::uuid[]) AND ft.payment_status = 'paid' AND s.status = 'active' AND COALESCE(s.is_hidden, false) = false`,
          [targetIds]
        ),
        pool.query(
          `SELECT coalesce(sum(GREATEST(0, fi.amount - fi.paid_amount)), 0)::numeric AS ovd
           FROM public.fee_installments fi
           JOIN public.student_fee_accounts fa ON fa.id = fi.fee_account_id
           JOIN public.students s ON s.id = fa.student_id
           WHERE fi.institute_id = ANY($1::uuid[]) AND fi.due_date < current_date AND fi.paid_amount < fi.amount
             AND s.status = 'active' AND COALESCE(s.is_hidden, false) = false`,
          [targetIds]
        ),
        pool.query(
          `SELECT
             count(*) FILTER (WHERE status = 'sent')::int AS sent_c,
             count(*) FILTER (WHERE status IN ('failed','blocked_test_mode'))::int AS failed_c
           FROM public.email_logs
           WHERE $1::boolean OR institute_id = ANY($2::uuid[])`,
          [user.role === 'superadmin', targetIds]
        ),
        pool.query(
          `SELECT count(*)::int AS c FROM public.cash_payment_requests WHERE institute_id = ANY($1::uuid[]) AND status = 'pending'`,
          [targetIds]
        ),
      ]);

      res.json({
        total_admissions: admRes.rows[0]?.c ?? 0,
        total_students: stuRes.rows[0]?.c ?? 0,
        total_staff: tchRes.rows[0]?.c ?? 0,
        active_accounts: accRes.rows[0]?.active_c ?? 0,
        pending_activations: accRes.rows[0]?.pending_c ?? 0,
        total_course_fees: Number(feeRes.rows[0]?.total_fees ?? 0),
        total_fees_collected: Number(feeRes.rows[0]?.collected ?? 0),
        online_payments: Number(txRes.rows[0]?.online_amt ?? 0),
        cash_collections: Number(txRes.rows[0]?.cash_amt ?? 0),
        outstanding_fees: Number(feeRes.rows[0]?.outstanding ?? 0),
        overdue_fees: Number(ovdRes.rows[0]?.ovd ?? 0),
        emails_sent: emailRes.rows[0]?.sent_c ?? 0,
        emails_failed: emailRes.rows[0]?.failed_c ?? 0,
        pending_cash_requests: cprRes.rows[0]?.c ?? 0,
      });
    })
  );

  // ---------------------------------------------------------------------------
  // 7. EXPORTS: STUDENTS & STAFF IN CSV / EXCEL (.xlsx) / PDF (ZERO PASSWORDS!)
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/exports/students',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const user = req.user!;
      const format = String(req.query.format || 'csv').toLowerCase();
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      const batchFilter = typeof req.query.batchId === 'string' && req.query.batchId !== 'all' ? req.query.batchId : null;
      const examFilter = typeof req.query.exam === 'string' && req.query.exam !== 'all' ? req.query.exam.trim() : null;
      const statusFilter = typeof req.query.accountStatus === 'string' && req.query.accountStatus !== 'all' ? req.query.accountStatus : null;

      if (instFilter && (!isValidUuid(instFilter) || !canAccessInstitute(user, instFilter))) {
        res.status(403).json({ error: 'Unauthorized institute export.' });
        return;
      }

      const conds: string[] = [];
      const params: unknown[] = [];
      if (instFilter) { params.push(instFilter); conds.push(`s.institute_id = $${params.length}`); }
      else if (user.role !== 'superadmin') { params.push(user.institute_ids); conds.push(`s.institute_id = ANY($${params.length}::uuid[])`); }
      if (batchFilter && isValidUuid(batchFilter)) { params.push(batchFilter); conds.push(`e.batch_id = $${params.length}`); }
      if (examFilter) { params.push(`%${examFilter}%`); conds.push(`coalesce(s.target_exam,'') ILIKE $${params.length}`); }
      if (statusFilter) { params.push(statusFilter); conds.push(`s.account_status = $${params.length}`); }

      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const q = await pool.query(
        `SELECT s.admission_number, s.student_code, s.full_name, s.email, s.phone,
                i.name AS institute_name, c.name AS course_name, b.name AS batch_name,
                s.class_standard, coalesce(s.target_exam, '') AS target_exam,
                s.account_status, s.status,
                coalesce(fa.net_payable, 0) AS net_payable,
                coalesce(fa.total_paid, 0) AS total_paid,
                coalesce(fa.balance_due, 0) AS balance_due
         FROM public.students s
         JOIN public.institutes i ON i.id = s.institute_id
         LEFT JOIN LATERAL (SELECT * FROM public.enrollments WHERE student_id = s.id ORDER BY enrolled_at DESC LIMIT 1) e ON true
         LEFT JOIN public.courses c ON c.id = e.course_id
         LEFT JOIN public.batches b ON b.id = e.batch_id
         LEFT JOIN LATERAL (SELECT * FROM public.student_fee_accounts WHERE student_id = s.id ORDER BY created_at DESC LIMIT 1) fa ON true
         ${where}
         ORDER BY i.name, s.full_name`,
        params
      );

      const headers = ['Admission No', 'Student ID', 'Full Name', 'Email', 'Phone', 'Institute', 'Course', 'Batch', 'Exams', 'Account Status', 'Net Fee', 'Paid', 'Balance'];
      const keys = ['admission_number', 'student_code', 'full_name', 'email', 'phone', 'institute_name', 'course_name', 'batch_name', 'target_exam', 'account_status', 'net_payable', 'total_paid', 'balance_due'];
      const dateStr = new Date().toISOString().slice(0, 10);

      if (format === 'xlsx') {
        const buf = await buildXlsxBuffer('Students', headers, keys, q.rows);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="eduvista_students_${dateStr}.xlsx"`);
        res.send(buf);
        return;
      }
      if (format === 'pdf') {
        const buf = await buildTablePdfBuffer('Student Directory Export', headers, keys, q.rows);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="eduvista_students_${dateStr}.pdf"`);
        res.send(buf);
        return;
      }
      const csv = buildSafeCsv(headers, q.rows, keys);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="eduvista_students_${dateStr}.csv"`);
      res.send(csv);
    })
  );

  apiApp.get(
    '/api/exports/staff',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const user = req.user!;
      const format = String(req.query.format || 'csv').toLowerCase();
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      const statusFilter = typeof req.query.accountStatus === 'string' && req.query.accountStatus !== 'all' ? req.query.accountStatus : null;

      if (instFilter && (!isValidUuid(instFilter) || !canAccessInstitute(user, instFilter))) {
        res.status(403).json({ error: 'Unauthorized institute export.' });
        return;
      }

      const q = await pool.query(
        `SELECT t.employee_code, t.full_name, t.email, t.phone, t.designation, t.department,
                t.qualification, t.specialization, t.employment_type, t.account_status, t.employment_status,
                coalesce((SELECT string_agg(distinct i.name, ', ')
                          FROM public.teacher_assignments ta
                          JOIN public.institutes i ON i.id = ta.institute_id
                          WHERE ta.teacher_id = t.id AND ta.is_active = true), '') AS institutes,
                coalesce((SELECT array_agg(distinct ta.institute_id)
                          FROM public.teacher_assignments ta
                          WHERE ta.teacher_id = t.id AND ta.is_active = true), '{}'::uuid[]) AS institute_ids
         FROM public.teachers t
         ORDER BY t.full_name`
      );

      let rows = q.rows;
      if (instFilter) rows = rows.filter((r) => Array.isArray(r.institute_ids) && r.institute_ids.includes(instFilter));
      else if (user.role !== 'superadmin') rows = rows.filter((r) => Array.isArray(r.institute_ids) && r.institute_ids.some((id: string) => user.institute_ids.includes(id)));
      if (statusFilter) rows = rows.filter((r) => r.account_status === statusFilter);

      const headers = ['Employee ID', 'Full Name', 'Email', 'Phone', 'Designation', 'Department', 'Qualification', 'Subjects', 'Type', 'Institutes', 'Account Status'];
      const keys = ['employee_code', 'full_name', 'email', 'phone', 'designation', 'department', 'qualification', 'specialization', 'employment_type', 'institutes', 'account_status'];
      const dateStr = new Date().toISOString().slice(0, 10);

      if (format === 'xlsx') {
        const buf = await buildXlsxBuffer('Staff', headers, keys, rows);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="eduvista_staff_${dateStr}.xlsx"`);
        res.send(buf);
        return;
      }
      if (format === 'pdf') {
        const buf = await buildTablePdfBuffer('Staff Directory Export', headers, keys, rows);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="eduvista_staff_${dateStr}.pdf"`);
        res.send(buf);
        return;
      }
      const csv = buildSafeCsv(headers, rows, keys);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="eduvista_staff_${dateStr}.csv"`);
      res.send(csv);
    })
  );
}
