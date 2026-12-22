import type { Express, Request, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { ensureReceiptSystemSchema } from './receipt-schema.js';
import { downloadFromSupabaseStorage, uploadPrivateReceiptPdf } from './storage.js';
import { logAuditPg } from './db-service.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

interface PayrollRoutesDeps {
  requirePool: () => Pool;
  requireAuth: (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  requireRole: (...roles: AppRole[]) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (val: unknown) => val is string;
  asyncHandler: (fn: (req: AuthedRequest, res: Response) => Promise<void>) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
}

let payrollSchemaPromise: Promise<void> | null = null;

export function ensureStaffPayrollSchema(pool: Pool): Promise<void> {
  if (!payrollSchemaPromise) {
    payrollSchemaPromise = (async () => {
      await ensureReceiptSystemSchema(pool);
      const alters = [
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS subject_name text`,
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS chapter_name text`,
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS description text`,
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS payment_mode text`,
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS receipt_number text`,
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS paid_by_account_id uuid`,
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS paid_by_name text`,
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS storage_bucket text`,
        `ALTER TABLE public.staff_payment_records ADD COLUMN IF NOT EXISTS storage_path text`,
      ];
      for (const sql of alters) {
        await pool.query(sql).catch((err) => {
          console.warn('[EduVista Payroll Schema] Skipping alter:', err?.message || err);
        });
      }
      // Drop old unique(teacher_id, institute_id, period_label) so multiple chapters can be paid per month
      await pool
        .query(`
          DO $$
          DECLARE
            c_name text;
          BEGIN
            FOR c_name IN
              SELECT conname FROM pg_constraint
              WHERE conrelid = 'public.staff_payment_records'::regclass
                AND contype = 'u'
                AND pg_get_constraintdef(oid) LIKE '%teacher_id%'
                AND pg_get_constraintdef(oid) LIKE '%period_label%'
            LOOP
              EXECUTE format('ALTER TABLE public.staff_payment_records DROP CONSTRAINT %I', c_name);
            END LOOP;
          EXCEPTION WHEN others THEN NULL;
          END $$;
        `)
        .catch(() => {});
      await pool
        .query(
          `CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_payroll_receipt_unique ON public.staff_payment_records(receipt_number) WHERE receipt_number IS NOT NULL`
        )
        .catch(() => {});
      await pool.query(`
        CREATE TABLE IF NOT EXISTS public.staff_payment_receipt_blobs (
          payment_id uuid PRIMARY KEY REFERENCES public.staff_payment_records(id) ON DELETE CASCADE,
          content_bytea bytea NOT NULL,
          mime_type text NOT NULL DEFAULT 'application/pdf',
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    })().catch((err) => {
      payrollSchemaPromise = null;
      throw err;
    });
  }
  return payrollSchemaPromise;
}

function sanitizePrefix(raw: string | null | undefined, fallback: string): string {
  return (raw || fallback || 'PAY').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'PAY';
}

function fmtMoney(n: number): string {
  return `Rs. ${(Number.isFinite(n) ? n : 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(val: string | null | undefined): string {
  if (!val) return '-';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

interface StaffVoucherData {
  receipt_number: string;
  institute_name: string;
  institute_address: string | null;
  institute_phone: string | null;
  institute_email: string | null;
  teacher_name: string;
  period_label: string;
  model_label: string;
  subject_name: string | null;
  chapter_name: string | null;
  description: string | null;
  units_count: number;
  base_amount: number;
  amount_paid: number;
  balance_due: number;
  payment_mode: string;
  reference_number: string | null;
  payment_date: string | null;
  status: string;
  paid_by_name: string | null;
}

function generateStaffVoucherPdf(data: StaffVoucherData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 42, info: { Title: 'Staff Payment Receipt', Author: 'EduVista' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 42;
    const width = 595.28 - 84;
    const right = left + width;

    doc.rect(left, 34, width, 6).fill('#0F766E');

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(17).text(data.institute_name, left, 52, { width: 330 });
    const contact = [data.institute_address, data.institute_phone ? `Ph: ${data.institute_phone}` : '', data.institute_email || '']
      .filter(Boolean)
      .join(' | ');
    if (contact) {
      doc.fillColor('#475569').font('Helvetica').fontSize(8.8).text(contact, left, doc.y + 3, { width: 330, lineGap: 2 });
    }

    const bx = right - 165;
    doc.roundedRect(bx, 50, 165, 58, 6).fillAndStroke('#F0FDFA', '#99F6E4');
    doc.fillColor('#0F766E').font('Helvetica-Bold').fontSize(9).text('STAFF PAYMENT RECEIPT', bx, 60, { width: 165, align: 'center' });
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(data.receipt_number, bx, 76, { width: 165, align: 'center' });
    doc.fillColor(data.status === 'paid' ? '#047857' : '#B45309').font('Helvetica-Bold').fontSize(8.5).text(data.status.toUpperCase(), bx, 92, {
      width: 165,
      align: 'center',
    });

    let y = Math.max(doc.y + 18, 128);
    doc.moveTo(left, y).lineTo(right, y).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    y += 16;

    doc.fillColor('#0F766E').font('Helvetica-Bold').fontSize(10).text('FACULTY & CHAPTER DETAILS', left, y);
    y += 16;

    doc.roundedRect(left, y, width, 108, 6).strokeColor('#E2E8F0').lineWidth(0.9).stroke();
    const c1 = left + 14;
    const c2 = left + width / 2 + 10;
    const hw = width / 2 - 28;
    const field = (label: string, val: string, x: number, fy: number, w: number) => {
      doc.fillColor('#64748B').font('Helvetica').fontSize(8).text(label, x, fy, { width: w });
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text(val || '-', x, fy + 10, { width: w });
    };

    field('Faculty Name', data.teacher_name, c1, y + 10, hw);
    field('Period', data.period_label, c2, y + 10, hw);
    field('Subject', data.subject_name || '-', c1, y + 40, hw);
    field('Chapter', data.chapter_name || '-', c2, y + 40, hw);
    field('Payout Basis', `${data.model_label} (Units: ${data.units_count})`, c1, y + 70, hw);
    field('Payment Date', fmtDate(data.payment_date), c2, y + 70, hw);

    y += 128;

    if (data.description) {
      doc.fillColor('#0F766E').font('Helvetica-Bold').fontSize(9.5).text('DESCRIPTION / WORK NOTES', left, y);
      y += 14;
      doc.roundedRect(left, y, width, 46, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
      doc.fillColor('#1E293B').font('Helvetica').fontSize(9).text(data.description, left + 12, y + 10, { width: width - 24 });
      y += 62;
    }

    // Payment Summary
    doc.fillColor('#0F766E').font('Helvetica-Bold').fontSize(10).text('PAYMENT SUMMARY', left, y);
    y += 16;

    doc.rect(left, y, width, 24).fill('#F1F5F9');
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(8.8);
    doc.text('DESCRIPTION', left + 14, y + 7, { width: 320 });
    doc.text('AMOUNT (INR)', right - 154, y + 7, { width: 140, align: 'right' });
    y += 24;

    const addRow = (label: string, val: string, highlight = false, color = '#1E293B') => {
      if (highlight) doc.rect(left, y, width, 26).fill('#ECFDF5');
      doc.moveTo(left, y + (highlight ? 26 : 24)).lineTo(right, y + (highlight ? 26 : 24)).strokeColor('#E2E8F0').lineWidth(0.6).stroke();
      doc.fillColor(color).font(highlight ? 'Helvetica-Bold' : 'Helvetica').fontSize(highlight ? 10 : 9.2);
      doc.text(label, left + 14, y + 7, { width: 320 });
      doc.text(val, right - 154, y + 7, { width: 140, align: 'right' });
      y += highlight ? 26 : 24;
    };

    addRow('Total Payable Amount', fmtMoney(data.base_amount));
    addRow('Amount Paid', fmtMoney(data.amount_paid), true, '#065F46');
    addRow('Remaining Balance', fmtMoney(data.balance_due), false, data.balance_due > 0 ? '#B45309' : '#047857');

    y += 18;
    doc.roundedRect(left, y, width, 54, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
    field('Payment Mode', data.payment_mode.toUpperCase(), c1, y + 12, hw);
    field('Reference / UTR ID', data.reference_number || (data.payment_mode.toLowerCase() === 'cash' ? 'Cash Voucher' : '-'), c2, y + 12, hw);

    y += 88;
    doc.moveTo(left, y + 36).lineTo(left + 190, y + 36).strokeColor('#475569').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9).text('Faculty / Receiver Signature', left, y + 42, { width: 190, align: 'center' });

    const sigX = right - 190;
    doc.moveTo(sigX, y + 36).lineTo(right, y + 36).strokeColor('#475569').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9).text('Authorized Signatory', sigX, y + 42, { width: 190, align: 'center' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(8).text(`Paid by: ${data.paid_by_name || 'Authorized Staff'}`, sigX, y + 54, { width: 190, align: 'center' });

    doc.fillColor('#64748B').font('Helvetica').fontSize(7.8).text(
      `Computer-generated staff payment voucher issued by ${data.institute_name}. Receipt No: ${data.receipt_number}.`,
      left,
      772,
      { width, align: 'center' }
    );

    doc.end();
  });
}

async function nextStaffReceiptNo(client: PoolClient, instituteId: string, prefix: string): Promise<string> {
  const year = String(new Date().getFullYear());
  const seqKey = `${year}-PAY`;
  const res = await client.query(
    `INSERT INTO public.receipt_sequences (institute_id, academic_year_code, last_number, updated_at)
     VALUES ($1, $2, 1, now())
     ON CONFLICT (institute_id, academic_year_code)
     DO UPDATE SET last_number = public.receipt_sequences.last_number + 1, updated_at = now()
     RETURNING last_number`,
    [instituteId, seqKey]
  );
  return `${prefix}-PAY-${year}-${String(res.rows[0].last_number).padStart(6, '0')}`;
}

export function registerPayrollRoutes(apiApp: Express, deps: PayrollRoutesDeps) {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler } = deps;

  // Create chapter-wise (or standard) staff payout with optional immediate payment + receipt
  apiApp.post(
    '/api/payroll/chapter-payment',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        teacher_id: z.string().uuid(),
        institute_id: z.string().uuid(),
        period_label: z.string().min(3).max(30),
        model: z.enum(['monthly_fixed', 'per_lecture', 'per_hour', 'custom']).default('custom'),
        subject_name: z.string().max(120).optional().nullable(),
        chapter_name: z.string().max(200).optional().nullable(),
        description: z.string().max(500).optional().nullable(),
        units_count: z.coerce.number().min(0.5).max(500).default(1),
        base_amount: z.coerce.number().positive(),
        amount_paid: z.coerce.number().min(0),
        payment_mode: z.enum(['cash', 'online']).default('cash'),
        reference_number: z.string().max(120).optional().nullable(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please fill teacher, institute, chapter/description, and a valid amount.' });
        return;
      }
      const d = parsed.data;
      if (!canAccessInstitute(req.user!, d.institute_id)) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }

      const pool = requirePool();
      await ensureStaffPayrollSchema(pool);

      const base = Math.round(d.base_amount * 100) / 100;
      const paid = Math.min(base, Math.max(0, Math.round(d.amount_paid * 100) / 100));
      const status = paid >= base && base > 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
      const dbMethod = d.payment_mode === 'online' ? 'upi' : 'cash';

      const client = await pool.connect();
      let row: Record<string, unknown> | null = null;
      let instInfo: Record<string, unknown> | null = null;
      let teacherName = '';
      try {
        await client.query('BEGIN');
        const [instRes, tRes] = await Promise.all([
          client.query(`SELECT id, code, name, location, address, contact_phone, email, receipt_prefix FROM institutes WHERE id = $1`, [d.institute_id]),
          client.query(`SELECT full_name FROM teachers WHERE id = $1`, [d.teacher_id]),
        ]);
        instInfo = instRes.rows[0] || null;
        teacherName = String(tRes.rows[0]?.full_name || 'Faculty');
        const prefix = sanitizePrefix(instInfo?.receipt_prefix as string | null, (instInfo?.code as string) || 'PAY');
        const receiptNo = paid > 0 ? await nextStaffReceiptNo(client, d.institute_id, prefix) : null;

        const ins = await client.query(
          `INSERT INTO staff_payment_records (
             teacher_id, institute_id, period_label, model, units_count,
             base_amount, amount_paid, payment_method, payment_mode, reference_number,
             status, payment_date, subject_name, chapter_name, description,
             receipt_number, paid_by_account_id, paid_by_name
           ) VALUES (
             $1,$2,$3,$4::salary_model,$5::numeric,
             $6::numeric,$7::numeric,$8::payment_method,$9,$10,
             $11,CASE WHEN $7::numeric > 0 THEN current_date ELSE NULL END,$12,$13,$14,
             $15,$16,$17
           ) RETURNING *`,
          [
            d.teacher_id,
            d.institute_id,
            d.period_label.trim(),
            d.model,
            d.units_count,
            base,
            paid,
            paid > 0 ? dbMethod : null,
            paid > 0 ? d.payment_mode : null,
            d.reference_number?.trim() || null,
            status,
            d.subject_name?.trim() || null,
            d.chapter_name?.trim() || null,
            d.description?.trim() || null,
            receiptNo,
            paid > 0 ? req.user!.id : null,
            paid > 0 ? req.user!.full_name : null,
          ]
        );
        row = ins.rows[0];
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      if (row && row.receipt_number && paid > 0) {
        try {
          const pdfBuf = await generateStaffVoucherPdf({
            receipt_number: String(row.receipt_number),
            institute_name: String(instInfo?.name || 'Institute'),
            institute_address: [instInfo?.address, instInfo?.location].filter(Boolean).join(', ') || null,
            institute_phone: (instInfo?.contact_phone as string) || null,
            institute_email: (instInfo?.email as string) || null,
            teacher_name: teacherName,
            period_label: String(row.period_label),
            model_label: d.model === 'custom' ? 'Chapter Wise' : d.model.replace('_', ' '),
            subject_name: (row.subject_name as string) || null,
            chapter_name: (row.chapter_name as string) || null,
            description: (row.description as string) || null,
            units_count: Number(row.units_count || 1),
            base_amount: base,
            amount_paid: paid,
            balance_due: Math.max(0, base - paid),
            payment_mode: d.payment_mode,
            reference_number: (row.reference_number as string) || null,
            payment_date: row.payment_date ? String(row.payment_date) : new Date().toISOString(),
            status,
            paid_by_name: req.user!.full_name,
          });
          const up = await uploadPrivateReceiptPdf({
            storagePath: `staff-receipts/${d.institute_id}/${row.receipt_number}.pdf`,
            buffer: pdfBuf,
          });
          if (up.uploaded) {
            await pool.query(`UPDATE staff_payment_records SET storage_bucket = $1, storage_path = $2 WHERE id = $3`, [
              up.bucket,
              up.path,
              row.id,
            ]);
          } else {
            await pool.query(
              `INSERT INTO staff_payment_receipt_blobs (payment_id, content_bytea, mime_type) VALUES ($1,$2,'application/pdf') ON CONFLICT (payment_id) DO UPDATE SET content_bytea = EXCLUDED.content_bytea`,
              [row.id, pdfBuf]
            );
          }
        } catch (err) {
          console.warn('[EduVista Staff Voucher PDF] Deferred:', err);
        }
      }

      if (row) {
        await logAuditPg(pool, req.user, 'STAFF_PAYMENT_RECORDED', 'staff_payment_records', String(row.id), d.institute_id, {
          amount_paid: paid,
          chapter: d.chapter_name || null,
          mode: d.payment_mode,
          receipt_number: row.receipt_number || null,
        });
      }

      res.status(201).json({
        item: {
          ...row,
          teacher_name: teacherName,
          institute_name: String(instInfo?.name || ''),
          base_amount: base,
          net_payable: Number(row?.net_payable ?? base),
          amount_paid: paid,
        },
      });
    })
  );

  // Pay remaining/partial balance on an existing staff payroll record & issue receipt
  apiApp.post(
    '/api/payroll/:id/pay',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid payroll record ID.' });
        return;
      }
      const schema = z.object({
        amount: z.coerce.number().positive(),
        payment_mode: z.enum(['cash', 'online']).default('cash'),
        reference_number: z.string().max(120).optional().nullable(),
        description: z.string().max(500).optional().nullable(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid payment amount.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureStaffPayrollSchema(pool);

      const client = await pool.connect();
      let updated: Record<string, unknown> | null = null;
      let instInfo: Record<string, unknown> | null = null;
      let teacherName = '';
      try {
        await client.query('BEGIN');
        const cur = (await client.query(`SELECT * FROM staff_payment_records WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
        if (!cur) throw Object.assign(new Error('Payroll record not found.'), { status: 404 });
        if (!canAccessInstitute(req.user!, String(cur.institute_id))) {
          throw Object.assign(new Error('Unauthorized institute access.'), { status: 403 });
        }

        const net = Number(cur.net_payable ?? cur.base_amount ?? 0);
        const prevPaid = Number(cur.amount_paid ?? 0);
        const due = Math.max(0, net - prevPaid);
        if (d.amount > due + 0.01) {
          throw Object.assign(new Error(`Amount exceeds remaining balance due of Rs. ${due.toFixed(2)}.`), { status: 400 });
        }
        const newPaid = Math.min(net, Math.round((prevPaid + d.amount) * 100) / 100);
        const newStatus = newPaid >= net - 0.01 ? 'paid' : 'partial';

        const [instRes, tRes] = await Promise.all([
          client.query(`SELECT id, code, name, location, address, contact_phone, email, receipt_prefix FROM institutes WHERE id = $1`, [cur.institute_id]),
          client.query(`SELECT full_name FROM teachers WHERE id = $1`, [cur.teacher_id]),
        ]);
        instInfo = instRes.rows[0] || null;
        teacherName = String(tRes.rows[0]?.full_name || 'Faculty');
        const prefix = sanitizePrefix(instInfo?.receipt_prefix as string | null, (instInfo?.code as string) || 'PAY');
        const receiptNo = cur.receipt_number ? String(cur.receipt_number) : await nextStaffReceiptNo(client, String(cur.institute_id), prefix);

        const updRes = await client.query(
          `UPDATE staff_payment_records
           SET amount_paid = $1::numeric,
               status = $2,
               payment_mode = $3,
               payment_method = $4::payment_method,
               reference_number = COALESCE($5, reference_number),
               description = COALESCE($6, description),
               payment_date = current_date,
               receipt_number = $7,
               paid_by_account_id = $8,
               paid_by_name = $9,
               updated_at = now()
           WHERE id = $10
           RETURNING *`,
          [
            newPaid,
            newStatus,
            d.payment_mode,
            d.payment_mode === 'online' ? 'upi' : 'cash',
            d.reference_number?.trim() || null,
            d.description?.trim() || null,
            receiptNo,
            req.user!.id,
            req.user!.full_name,
            req.params.id,
          ]
        );
        updated = updRes.rows[0];
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      if (updated?.receipt_number) {
        try {
          const baseAmt = Number(updated.net_payable ?? updated.base_amount ?? 0);
          const paidAmt = Number(updated.amount_paid ?? 0);
          const pdfBuf = await generateStaffVoucherPdf({
            receipt_number: String(updated.receipt_number),
            institute_name: String(instInfo?.name || 'Institute'),
            institute_address: [instInfo?.address, instInfo?.location].filter(Boolean).join(', ') || null,
            institute_phone: (instInfo?.contact_phone as string) || null,
            institute_email: (instInfo?.email as string) || null,
            teacher_name: teacherName,
            period_label: String(updated.period_label),
            model_label: updated.model === 'custom' ? 'Chapter Wise' : String(updated.model).replace('_', ' '),
            subject_name: (updated.subject_name as string) || null,
            chapter_name: (updated.chapter_name as string) || null,
            description: (updated.description as string) || null,
            units_count: Number(updated.units_count || 1),
            base_amount: baseAmt,
            amount_paid: paidAmt,
            balance_due: Math.max(0, baseAmt - paidAmt),
            payment_mode: String(updated.payment_mode || d.payment_mode),
            reference_number: (updated.reference_number as string) || null,
            payment_date: updated.payment_date ? String(updated.payment_date) : new Date().toISOString(),
            status: String(updated.status),
            paid_by_name: req.user!.full_name,
          });
          const up = await uploadPrivateReceiptPdf({
            storagePath: `staff-receipts/${updated.institute_id}/${updated.receipt_number}.pdf`,
            buffer: pdfBuf,
          });
          if (up.uploaded) {
            await pool.query(`UPDATE staff_payment_records SET storage_bucket = $1, storage_path = $2 WHERE id = $3`, [
              up.bucket,
              up.path,
              updated.id,
            ]);
          } else {
            await pool.query(`UPDATE staff_payment_records SET storage_bucket = NULL, storage_path = NULL WHERE id = $1`, [updated.id]);
            await pool.query(
              `INSERT INTO staff_payment_receipt_blobs (payment_id, content_bytea, mime_type) VALUES ($1,$2,'application/pdf') ON CONFLICT (payment_id) DO UPDATE SET content_bytea = EXCLUDED.content_bytea`,
              [updated.id, pdfBuf]
            );
          }
        } catch (err) {
          console.warn('[EduVista Staff Voucher PDF] Update deferred:', err);
        }
      }

      if (updated) {
        await logAuditPg(pool, req.user, 'STAFF_PAYMENT_DISBURSED', 'staff_payment_records', String(updated.id), String(updated.institute_id), {
          amount_added: d.amount,
          total_paid: Number(updated.amount_paid ?? 0),
          mode: d.payment_mode,
          receipt_number: updated.receipt_number || null,
        });
      }

      res.json({
        item: {
          ...updated,
          teacher_name: teacherName,
          institute_name: String(instInfo?.name || ''),
          base_amount: Number(updated?.base_amount ?? 0),
          net_payable: Number(updated?.net_payable ?? 0),
          amount_paid: Number(updated?.amount_paid ?? 0),
        },
      });
    })
  );

  // Download A4 Staff Payment Receipt PDF
  apiApp.get(
    '/api/payroll/:id/receipt',
    requireAuth,
    requireRole('superadmin', 'owner', 'teacher'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid payroll record ID.' });
        return;
      }
      const pool = requirePool();
      await ensureStaffPayrollSchema(pool);
      const r = (
        await pool.query(
          `SELECT p.*, t.full_name AS teacher_name, i.name AS institute_name, i.location, i.address, i.contact_phone, i.email
           FROM staff_payment_records p
           LEFT JOIN teachers t ON t.id = p.teacher_id
           LEFT JOIN institutes i ON i.id = p.institute_id
           WHERE p.id = $1`,
          [req.params.id]
        )
      ).rows[0];
      if (!r) {
        res.status(404).json({ error: 'Payroll record not found.' });
        return;
      }
      const user = req.user!;
      if (user.role === 'teacher' && r.teacher_id !== user.teacher_id) {
        res.status(403).json({ error: 'Unauthorized receipt access.' });
        return;
      }
      if (user.role !== 'teacher' && !canAccessInstitute(user, String(r.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }
      if (!r.receipt_number && Number(r.amount_paid || 0) <= 0) {
        res.status(400).json({ error: 'No payment has been recorded for this allocation yet.' });
        return;
      }

      const receiptNo = String(r.receipt_number || `PAY-${String(r.id).slice(0, 8).toUpperCase()}`);
      let pdfBuf: Buffer | null = null;
      if (r.storage_bucket && r.storage_path) {
        pdfBuf = await downloadFromSupabaseStorage(String(r.storage_bucket), String(r.storage_path));
      }
      if (!pdfBuf) {
        const blob = await pool.query(`SELECT content_bytea FROM staff_payment_receipt_blobs WHERE payment_id = $1`, [r.id]);
        if (blob.rows[0]?.content_bytea) pdfBuf = blob.rows[0].content_bytea as Buffer;
      }
      if (!pdfBuf) {
        const net = Number(r.net_payable ?? r.base_amount ?? 0);
        const paid = Number(r.amount_paid ?? 0);
        pdfBuf = await generateStaffVoucherPdf({
          receipt_number: receiptNo,
          institute_name: String(r.institute_name || 'Institute'),
          institute_address: [r.address, r.location].filter(Boolean).join(', ') || null,
          institute_phone: r.contact_phone || null,
          institute_email: r.email || null,
          teacher_name: String(r.teacher_name || 'Faculty'),
          period_label: String(r.period_label),
          model_label: r.model === 'custom' ? 'Chapter Wise' : String(r.model).replace('_', ' '),
          subject_name: r.subject_name || null,
          chapter_name: r.chapter_name || null,
          description: r.description || null,
          units_count: Number(r.units_count || 1),
          base_amount: net,
          amount_paid: paid,
          balance_due: Math.max(0, net - paid),
          payment_mode: String(r.payment_mode || r.payment_method || 'cash'),
          reference_number: r.reference_number || null,
          payment_date: r.payment_date ? String(r.payment_date) : null,
          status: String(r.status || 'paid'),
          paid_by_name: r.paid_by_name || 'Authorized Staff',
        });
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${receiptNo.replace(/[^A-Z0-9_-]/gi, '_')}.pdf"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdfBuf);
    })
  );
}
