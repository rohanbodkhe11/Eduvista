import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { ensureReceiptSystemSchema } from './receipt-schema.js';
import {
  generateFeeReceiptPdfBuffer,
  generateRefundReceiptPdfBuffer,
  type FeeReceiptSnapshot,
  type RefundReceiptSnapshot,
} from './receipt-pdf.js';
import {
  createPrivateSignedUrl,
  downloadFromSupabaseStorage,
  uploadPrivateReceiptPdf,
} from './storage.js';
import { logAuditPg } from './db-service.js';
import { invalidateServerCache } from './perf-indexes.js';
import { sendPaymentConfirmationEmailIfPossible } from './fee-upgrade-routes.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

interface AuthedRequest extends Request {
  user?: AuthUser;
  rawBody?: Buffer;
}

interface ReceiptRoutesDeps {
  requirePool: () => Pool;
  requireAuth: (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  requireRole: (...roles: AppRole[]) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (val: unknown) => val is string;
  asyncHandler: (fn: (req: AuthedRequest, res: Response) => Promise<void>) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
}

function getRazorpayConfig() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  return {
    keyId,
    keySecret,
    webhookSecret,
    configured: Boolean(keyId && keySecret),
    webhookConfigured: Boolean(webhookSecret),
  };
}

function sanitizePrefix(raw: string | null | undefined, fallbackCode: string): string {
  const cleaned = (raw || fallbackCode || 'RCP')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  return cleaned || 'RCP';
}

function deriveYearCode(academicYear: string | null | undefined): string {
  const match = String(academicYear || '').match(/(20\d{2})/);
  if (match) return match[1];
  return String(new Date().getFullYear());
}

function safeEqualHex(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

async function nextSequence(client: PoolClient, instituteId: string, yearCode: string): Promise<number> {
  const res = await client.query(
    `INSERT INTO public.receipt_sequences (institute_id, academic_year_code, last_number, updated_at)
     VALUES ($1, $2, 1, now())
     ON CONFLICT (institute_id, academic_year_code)
     DO UPDATE SET
       last_number = public.receipt_sequences.last_number + 1,
       updated_at = now()
     RETURNING last_number`,
    [instituteId, yearCode]
  );
  return Number(res.rows[0].last_number);
}

async function persistReceiptPdf(pool: Pool, receiptId: string, instituteId: string, yearCode: string, receiptNo: string, buffer: Buffer) {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const safeNo = receiptNo.replace(/[^A-Z0-9_-]/gi, '_');
  const storagePath = `receipts/${instituteId}/${yearCode}/${safeNo}.pdf`;
  const uploadRes = await uploadPrivateReceiptPdf({ storagePath, buffer });

  if (uploadRes.uploaded) {
    await pool.query(
      `UPDATE receipts
       SET storage_bucket = $1, storage_path = $2, pdf_size_bytes = $3, pdf_sha256 = $4
       WHERE id = $5`,
      [uploadRes.bucket, uploadRes.path, buffer.length, sha256, receiptId]
    );
    return { storage_mode: 'supabase_storage' as const, storage_path: uploadRes.path };
  }

  // Fallback durable storage inside private PostgreSQL bytea table
  await pool.query(
    `INSERT INTO receipt_pdf_blobs (receipt_id, content_bytea, mime_type)
     VALUES ($1, $2, 'application/pdf')
     ON CONFLICT (receipt_id) DO UPDATE SET content_bytea = EXCLUDED.content_bytea`,
    [receiptId, buffer]
  );
  await pool.query(
    `UPDATE receipts
     SET pdf_size_bytes = $1, pdf_sha256 = $2
     WHERE id = $3`,
    [buffer.length, sha256, receiptId]
  );
  return { storage_mode: 'postgres_blob_fallback' as const, storage_path: null };
}

/**
 * Core idempotent transaction + sequential receipt creation engine.
 * Used by Cash/Offline payments, Razorpay verification callback, AND Razorpay webhook.
 */
export async function issueFeePaymentAndReceipt(
  pool: Pool,
  params: {
    idempotencyKey: string;
    feeAccountId: string;
    amount: number;
    paymentMethod: 'cash' | 'upi' | 'bank_transfer' | 'cheque' | 'other' | 'razorpay';
    referenceNumber?: string | null;
    razorpayOrderId?: string | null;
    razorpayPaymentId?: string | null;
    installmentLabel?: string | null;
    notes?: string | null;
    collectedByAccountId?: string | null;
    collectedByName?: string | null;
    allowExceedIfGatewayCaptured?: boolean;
  }
): Promise<{ duplicate: boolean; receipt: Record<string, unknown>; transaction: Record<string, unknown> }> {
  await ensureReceiptSystemSchema(pool);
  const client = await pool.connect();
  let snapshot: FeeReceiptSnapshot | null = null;
  let receiptRow: Record<string, unknown> | null = null;
  let txRow: Record<string, unknown> | null = null;
  let yearCode = '';

  try {
    await client.query('BEGIN');

    // Idempotency guard 1: idempotency_key
    const dupKey = await client.query(
      `SELECT t.*, r.id AS receipt_id, r.receipt_number
       FROM fee_transactions t
       LEFT JOIN receipts r ON r.transaction_id = t.id
       WHERE t.idempotency_key = $1 LIMIT 1`,
      [params.idempotencyKey]
    );
    if (dupKey.rows[0]) {
      const rRow = dupKey.rows[0].receipt_id
        ? (await client.query(`SELECT * FROM receipts WHERE id = $1`, [dupKey.rows[0].receipt_id])).rows[0]
        : null;
      await client.query('COMMIT');
      return { duplicate: true, receipt: rRow || {}, transaction: dupKey.rows[0] };
    }

    // Idempotency guard 2: razorpay_payment_id
    if (params.razorpayPaymentId) {
      const dupRzp = await client.query(
        `SELECT t.*, r.id AS receipt_id
         FROM fee_transactions t
         LEFT JOIN receipts r ON r.transaction_id = t.id
         WHERE t.razorpay_payment_id = $1 LIMIT 1`,
        [params.razorpayPaymentId]
      );
      if (dupRzp.rows[0]) {
        const rRow = dupRzp.rows[0].receipt_id
          ? (await client.query(`SELECT * FROM receipts WHERE id = $1`, [dupRzp.rows[0].receipt_id])).rows[0]
          : null;
        await client.query('COMMIT');
        return { duplicate: true, receipt: rRow || {}, transaction: dupRzp.rows[0] };
      }
    }

    // Lock fee account row to guarantee accurate previous_paid / remaining_balance math
    const accRes = await client.query(`SELECT * FROM student_fee_accounts WHERE id = $1 FOR UPDATE`, [params.feeAccountId]);
    const acc = accRes.rows[0];
    if (!acc) {
      throw Object.assign(new Error('Fee account not found.'), { status: 404 });
    }

    const totalCourseFee = Number(acc.net_payable ?? acc.total_fee ?? 0);
    const previousPaid = Number(acc.total_paid ?? 0);
    const balanceDue = Number(acc.balance_due ?? Math.max(0, totalCourseFee - previousPaid));

    if (!params.allowExceedIfGatewayCaptured && params.amount > balanceDue + 0.01) {
      throw Object.assign(new Error(`Amount exceeds remaining balance due of Rs. ${balanceDue.toFixed(2)}.`), { status: 400 });
    }

    // Fetch live institute, student, academic year, and enrollment (course + batch) details from DB
    const [instRes, stuRes, ayRes, enrRes] = await Promise.all([
      client.query(
        `SELECT id, code, name, location, address, contact_phone, email, gstin, logo_url, academic_year, receipt_prefix
         FROM institutes WHERE id = $1`,
        [acc.institute_id]
      ),
      client.query(
        `SELECT id, full_name, admission_number FROM students WHERE id = $1`,
        [acc.student_id]
      ),
      client.query(`SELECT label FROM academic_years WHERE id = $1`, [acc.academic_year_id]).catch(() => ({ rows: [] })),
      client.query(
        `SELECT c.name AS course_name, c.category AS class_category, b.name AS batch_name
         FROM enrollments e
         LEFT JOIN courses c ON c.id = e.course_id
         LEFT JOIN batches b ON b.id = e.batch_id
         WHERE e.student_id = $1 AND e.institute_id = $2
         ORDER BY (e.status = 'active') DESC, e.created_at DESC
         LIMIT 1`,
        [acc.student_id, acc.institute_id]
      ).catch(() => ({ rows: [] })),
    ]);

    const inst = instRes.rows[0];
    const stu = stuRes.rows[0];
    const ayLabel = String(ayRes.rows[0]?.label || inst?.academic_year || `${new Date().getFullYear()}-${String((new Date().getFullYear() + 1) % 100).padStart(2, '0')}`);
    const enr = enrRes.rows[0] || {};
    const prefix = sanitizePrefix(inst?.receipt_prefix, inst?.code || 'RCP');
    yearCode = deriveYearCode(ayLabel);
    const seq = await nextSequence(client, String(acc.institute_id), yearCode);
    const receiptNo = `${prefix}-${yearCode}-${String(seq).padStart(6, '0')}`;

    const remainingBalance = Math.max(0, Math.round((totalCourseFee - (previousPaid + params.amount)) * 100) / 100);
    const paymentTs = new Date().toISOString();
    const methodLabel = params.paymentMethod.toUpperCase();
    const refText = params.razorpayPaymentId || params.referenceNumber || null;

    const txIns = await client.query(
      `INSERT INTO fee_transactions (
         idempotency_key, fee_account_id, institute_id, student_id, amount,
         payment_method, reference_number, notes, payment_status,
         installment_label, razorpay_order_id, razorpay_payment_id,
         collected_by_name, collected_by_account_id
       ) VALUES ($1,$2,$3,$4,$5,$6::payment_method,$7,$8,'paid',$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        params.idempotencyKey,
        acc.id,
        acc.institute_id,
        acc.student_id,
        params.amount,
        params.paymentMethod,
        refText,
        params.notes || null,
        params.installmentLabel || null,
        params.razorpayOrderId || null,
        params.razorpayPaymentId || null,
        params.collectedByName || (params.paymentMethod === 'razorpay' ? 'Online Gateway (Razorpay)' : 'Authorized Staff'),
        params.collectedByAccountId || null,
      ]
    );
    txRow = txIns.rows[0];

    await client.query(`UPDATE student_fee_accounts SET total_paid = total_paid + $1, updated_at = now() WHERE id = $2`, [
      params.amount,
      acc.id,
    ]);

    const instituteAddress = [inst?.address, inst?.location].filter(Boolean).join(', ') || null;
    const className = enr.class_category || enr.course_name || null;
    const courseName = enr.course_name || null;
    const batchName = enr.batch_name || null;
    const collectedBy =
      params.paymentMethod === 'razorpay'
        ? 'Digital Payment (Razorpay)'
        : params.collectedByName || 'Authorized Staff';

    const rcptIns = await client.query(
      `INSERT INTO receipts (
         receipt_number, transaction_id, institute_id, student_id, amount,
         academic_year, academic_year_code, sequence_number, receipt_prefix,
         student_name, admission_number, class_name, course_name, batch_name,
         institute_name, institute_address, institute_phone, institute_email, institute_gstin, institute_logo_url,
         installment_label, total_course_fee, previous_amount_paid, amount_received, remaining_balance,
         payment_method, payment_reference, razorpay_payment_id, razorpay_order_id,
         payment_status, collected_by_name, payment_timestamp
       ) VALUES (
         $1,$2,$3,$4,$5,
         $6,$7,$8,$9,
         $10,$11,$12,$13,$14,
         $15,$16,$17,$18,$19,$20,
         $21,$22,$23,$24,$25,
         $26,$27,$28,$29,
         'PAID',$30,$31
       ) RETURNING *`,
      [
        receiptNo,
        txRow!.id,
        acc.institute_id,
        acc.student_id,
        params.amount,
        ayLabel,
        yearCode,
        seq,
        prefix,
        stu?.full_name || 'Student',
        stu?.admission_number || null,
        className,
        courseName,
        batchName,
        inst?.name || 'Institute',
        instituteAddress,
        inst?.contact_phone || null,
        inst?.email || null,
        inst?.gstin || null,
        inst?.logo_url || null,
        params.installmentLabel || 'Fee Payment',
        totalCourseFee,
        previousPaid,
        params.amount,
        remainingBalance,
        methodLabel,
        refText,
        params.razorpayPaymentId || null,
        params.razorpayOrderId || null,
        collectedBy,
        paymentTs,
      ]
    );
    receiptRow = rcptIns.rows[0];

    snapshot = {
      receipt_number: receiptNo,
      institute_name: String(inst?.name || 'Institute'),
      institute_address: instituteAddress,
      institute_phone: inst?.contact_phone || null,
      institute_email: inst?.email || null,
      institute_gstin: inst?.gstin || null,
      institute_logo_url: inst?.logo_url || null,
      student_name: String(stu?.full_name || 'Student'),
      admission_number: stu?.admission_number || null,
      class_name: className,
      course_name: courseName,
      batch_name: batchName,
      academic_year: ayLabel,
      payment_timestamp: paymentTs,
      installment_label: params.installmentLabel || 'Fee Payment',
      total_course_fee: totalCourseFee,
      previous_amount_paid: previousPaid,
      amount_received: params.amount,
      remaining_balance: remainingBalance,
      payment_method: methodLabel,
      payment_reference: refText,
      razorpay_payment_id: params.razorpayPaymentId || null,
      razorpay_order_id: params.razorpayOrderId || null,
      payment_status: 'PAID',
      collected_by_name: collectedBy,
    };

    if (params.razorpayOrderId) {
      await client.query(
        `UPDATE razorpay_orders
         SET status = 'captured',
             razorpay_payment_id = COALESCE($1, razorpay_payment_id),
             transaction_id = $2,
             receipt_id = $3,
             verified_at = now(),
             updated_at = now()
         WHERE razorpay_order_id = $4`,
        [params.razorpayPaymentId || null, txRow!.id, receiptRow!.id, params.razorpayOrderId]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  invalidateServerCache('dashboard:');

  // Generate & persist PDF outside DB lock (if storage transiently fails, download route regenerates from immutable snapshot!)
  if (snapshot && receiptRow) {
    try {
      const pdfBuf = await generateFeeReceiptPdfBuffer(snapshot);
      await persistReceiptPdf(pool, String(receiptRow.id), String(receiptRow.institute_id), yearCode, snapshot.receipt_number, pdfBuf);
    } catch (err) {
      console.warn('[EduVista Receipt PDF] Deferred PDF generation for receipt', receiptRow.receipt_number, err);
    }
  }

  return {
    duplicate: false,
    receipt: receiptRow || {},
    transaction: {
      ...(txRow || {}),
      amount: Number(txRow?.amount || params.amount),
      receipt_number: receiptRow?.receipt_number || '',
      receipt_id: receiptRow?.id || '',
      recorded_by: snapshot?.collected_by_name || '',
    },
  };
}

function rowToSnapshot(r: Record<string, unknown>): FeeReceiptSnapshot {
  const prevPaid = Number(r.previous_amount_paid ?? 0);
  const received = Number(r.amount_received ?? r.amount ?? 0);
  return {
    receipt_number: String(r.receipt_number),
    institute_name: String(r.institute_name || 'Institute'),
    institute_address: (r.institute_address as string) || null,
    institute_phone: (r.institute_phone as string) || null,
    institute_email: (r.institute_email as string) || null,
    institute_gstin: (r.institute_gstin as string) || null,
    institute_logo_url: (r.institute_logo_url as string) || null,
    student_name: String(r.student_name || 'Student'),
    admission_number: (r.admission_number as string) || null,
    student_phone: (r.student_phone as string) || null,
    guardian_name: (r.guardian_name as string) || null,
    guardian_phone: (r.guardian_phone as string) || null,
    class_name: (r.class_name as string) || null,
    course_name: (r.course_name as string) || null,
    batch_name: (r.batch_name as string) || null,
    academic_year: String(r.academic_year || ''),
    payment_timestamp: r.payment_timestamp ? new Date(String(r.payment_timestamp)).toISOString() : new Date().toISOString(),
    installment_label: (r.installment_label as string) || null,
    gross_course_fee: r.gross_course_fee != null ? Number(r.gross_course_fee) : null,
    discount_amount: r.discount_amount != null ? Number(r.discount_amount) : null,
    scholarship_amount: r.scholarship_amount != null ? Number(r.scholarship_amount) : null,
    total_course_fee: Number(r.total_course_fee ?? r.amount ?? 0),
    previous_amount_paid: prevPaid,
    amount_received: received,
    total_paid_to_date: prevPaid + received,
    remaining_balance: Number(r.remaining_balance ?? 0),
    payment_method: String(r.payment_method || 'CASH'),
    payment_reference: (r.payment_reference as string) || null,
    razorpay_payment_id: (r.razorpay_payment_id as string) || null,
    razorpay_order_id: (r.razorpay_order_id as string) || null,
    payment_status: String(r.payment_status || 'PAID'),
    collected_by_name: (r.collected_by_name as string) || null,
    notes: (r.notes as string) || null,
    refund_amount: Number(r.refund_amount ?? 0),
    refund_reason: (r.refund_reason as string) || null,
  };
}

export function registerReceiptRoutes(apiApp: Express, deps: ReceiptRoutesDeps) {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler } = deps;

  // 1. Live payment/gateway configuration status (no secrets exposed)
  apiApp.get(
    '/api/fees/status',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const rzp = getRazorpayConfig();
      const storageConfigured = Boolean(
        (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL) && process.env.SUPABASE_SERVICE_ROLE_KEY
      );
      res.json({
        razorpay_configured: rzp.configured,
        razorpay_key_id: rzp.configured ? rzp.keyId : null,
        razorpay_webhook_configured: rzp.webhookConfigured,
        storage_mode: storageConfigured ? 'supabase_storage' : 'postgres_blob_fallback',
      });
    })
  );

  // 2. List receipts with strict RBAC (student sees own only; owner sees authorized institutes only)
  apiApp.get(
    '/api/receipts',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);
      const user = req.user!;
      const instFilter = typeof req.query.instituteId === 'string' && req.query.instituteId !== 'all' ? req.query.instituteId : null;
      if (instFilter) {
        if (!isValidUuid(instFilter)) {
          res.status(400).json({ error: 'Invalid institute ID.' });
          return;
        }
        if (!canAccessInstitute(user, instFilter)) {
          res.status(403).json({ error: 'Unauthorized institute access.' });
          return;
        }
      }

      const selectCols = `
        r.id, r.receipt_number, r.transaction_id, r.institute_id, r.student_id, r.amount,
        r.academic_year, r.student_name, r.admission_number, r.class_name, r.course_name, r.batch_name,
        COALESCE(NULLIF(r.institute_name, ''), i.name) AS institute_name,
        COALESCE(NULLIF(r.institute_address, ''), NULLIF(concat_ws(', ', i.address, i.location), '')) AS institute_address,
        COALESCE(NULLIF(r.institute_phone, ''), i.contact_phone) AS institute_phone,
        COALESCE(NULLIF(r.institute_email, ''), i.email) AS institute_email,
        COALESCE(NULLIF(r.institute_gstin, ''), i.gstin) AS institute_gstin,
        COALESCE(NULLIF(r.institute_logo_url, ''), i.logo_url) AS institute_logo_url,
        s.phone AS student_phone,
        g.full_name AS guardian_name,
        g.phone AS guardian_phone,
        fa.total_fee AS gross_course_fee,
        fa.discount_amount AS discount_amount,
        fa.scholarship_amount AS scholarship_amount,
        t.notes AS notes,
        r.installment_label, r.total_course_fee, r.previous_amount_paid, r.amount_received, r.remaining_balance,
        r.payment_method, r.payment_reference, r.razorpay_payment_id, r.razorpay_order_id,
        r.payment_status, r.collected_by_name, r.payment_timestamp, r.issued_at,
        r.refund_amount, r.refunded_at, r.refund_reason, r.storage_path, r.pdf_size_bytes
      `;
      const richJoins = `
        FROM receipts r
        LEFT JOIN public.institutes i ON i.id = r.institute_id
        LEFT JOIN public.students s ON s.id = r.student_id
        LEFT JOIN LATERAL (
          SELECT full_name, phone FROM public.guardians
          WHERE student_id = r.student_id
          ORDER BY is_primary DESC, created_at ASC LIMIT 1
        ) g ON true
        LEFT JOIN public.fee_transactions t ON t.id = r.transaction_id
        LEFT JOIN public.student_fee_accounts fa ON fa.id = t.fee_account_id
      `;
      const includeHidden = String(req.query.includeHidden || '') === 'true';
      const activeStuFilter = includeHidden ? '' : `AND (s.id IS NULL OR (s.status = 'active' AND COALESCE(s.is_hidden, false) = false))`;

      const rows =
        user.role === 'student'
          ? await pool.query(
              `SELECT ${selectCols} ${richJoins} WHERE r.student_id = $1 ORDER BY r.issued_at DESC`,
              [user.student_id || '00000000-0000-0000-0000-000000000000']
            )
          : instFilter
          ? await pool.query(
              `SELECT ${selectCols} ${richJoins} WHERE r.institute_id = $1 ${activeStuFilter} ORDER BY r.issued_at DESC`,
              [instFilter]
            )
          : user.role === 'superadmin'
          ? await pool.query(`SELECT ${selectCols} ${richJoins} WHERE 1=1 ${activeStuFilter} ORDER BY r.issued_at DESC`)
          : await pool.query(
              `SELECT ${selectCols} ${richJoins} WHERE r.institute_id = ANY($1::uuid[]) ${activeStuFilter} ORDER BY r.issued_at DESC`,
              [user.institute_ids]
            );

      const rIds = rows.rows.map((r) => String(r.id));
      const refundsByReceipt = new Map<string, Array<Record<string, unknown>>>();
      if (rIds.length > 0) {
        const refRes = await pool.query(
          `SELECT id, refund_number, original_receipt_id, amount, reason, reference_number, processed_by_name, created_at
           FROM fee_refunds WHERE original_receipt_id = ANY($1::uuid[]) ORDER BY created_at DESC`,
          [rIds]
        );
        for (const rf of refRes.rows) {
          const k = String(rf.original_receipt_id);
          const list = refundsByReceipt.get(k) || [];
          list.push({ ...rf, amount: Number(rf.amount) });
          refundsByReceipt.set(k, list);
        }
      }

      res.json({
        items: rows.rows.map((r) => ({
          ...r,
          amount: Number(r.amount),
          gross_course_fee: r.gross_course_fee != null ? Number(r.gross_course_fee) : Number(r.total_course_fee ?? r.amount),
          discount_amount: Number(r.discount_amount ?? 0),
          scholarship_amount: Number(r.scholarship_amount ?? 0),
          total_course_fee: Number(r.total_course_fee ?? r.amount),
          previous_amount_paid: Number(r.previous_amount_paid ?? 0),
          amount_received: Number(r.amount_received ?? r.amount),
          remaining_balance: Number(r.remaining_balance ?? 0),
          refund_amount: Number(r.refund_amount ?? 0),
          refunds: refundsByReceipt.get(String(r.id)) || [],
        })),
      });
    })
  );

  // 3. Single receipt metadata
  apiApp.get(
    '/api/receipts/:receiptId',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.receiptId)) {
        res.status(400).json({ error: 'Invalid receipt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);
      const r = (
        await pool.query(
          `SELECT r.*,
                  COALESCE(NULLIF(r.institute_name, ''), i.name) AS institute_name,
                  COALESCE(NULLIF(r.institute_address, ''), NULLIF(concat_ws(', ', i.address, i.location), '')) AS institute_address,
                  COALESCE(NULLIF(r.institute_phone, ''), i.contact_phone) AS institute_phone,
                  COALESCE(NULLIF(r.institute_email, ''), i.email) AS institute_email,
                  COALESCE(NULLIF(r.institute_gstin, ''), i.gstin) AS institute_gstin,
                  COALESCE(NULLIF(r.institute_logo_url, ''), i.logo_url) AS institute_logo_url,
                  s.phone AS student_phone,
                  g.full_name AS guardian_name,
                  g.phone AS guardian_phone,
                  fa.total_fee AS gross_course_fee,
                  fa.discount_amount,
                  fa.scholarship_amount,
                  t.notes
           FROM receipts r
           LEFT JOIN public.institutes i ON i.id = r.institute_id
           LEFT JOIN public.students s ON s.id = r.student_id
           LEFT JOIN LATERAL (
             SELECT full_name, phone FROM public.guardians
             WHERE student_id = r.student_id
             ORDER BY is_primary DESC, created_at ASC LIMIT 1
           ) g ON true
           LEFT JOIN public.fee_transactions t ON t.id = r.transaction_id
           LEFT JOIN public.student_fee_accounts fa ON fa.id = t.fee_account_id
           WHERE r.id = $1`,
          [req.params.receiptId]
        )
      ).rows[0];
      if (!r) {
        res.status(404).json({ error: 'Receipt not found.' });
        return;
      }
      const user = req.user!;
      if (user.role === 'student' && r.student_id !== user.student_id) {
        res.status(403).json({ error: 'Unauthorized receipt access.' });
        return;
      }
      if (user.role !== 'student' && !canAccessInstitute(user, String(r.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute receipt access.' });
        return;
      }
      res.json({ receipt: { ...r, amount: Number(r.amount), amount_received: Number(r.amount_received ?? r.amount) } });
    })
  );

  // 3b. Edit an existing payment / receipt (keeps fee account totals & receipt snapshot in sync)
  apiApp.patch(
    '/api/fees/receipts/:receiptId',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.receiptId)) {
        res.status(400).json({ error: 'Invalid receipt ID.' });
        return;
      }
      const schema = z.object({
        amount: z.coerce.number().positive().max(50_000_000).optional(),
        payment_method: z.enum(['cash', 'upi', 'bank_transfer', 'cheque', 'razorpay', 'other']).optional(),
        installment_label: z.string().max(120).optional().nullable(),
        reference_number: z.string().max(120).optional().nullable(),
        notes: z.string().max(500).optional().nullable(),
        payment_date: z.string().max(40).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please provide valid payment details.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);
      const client = await pool.connect();
      let updatedReceipt: Record<string, unknown> | null = null;
      let instId = '';
      try {
        await client.query('BEGIN');
        const rRes = await client.query(`SELECT * FROM receipts WHERE id = $1 FOR UPDATE`, [req.params.receiptId]);
        const r = rRes.rows[0];
        if (!r) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Receipt not found.' });
          return;
        }
        instId = String(r.institute_id);
        if (!canAccessInstitute(req.user!, instId)) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'Unauthorized institute receipt access.' });
          return;
        }
        const txRes = await client.query(`SELECT * FROM fee_transactions WHERE id = $1 FOR UPDATE`, [r.transaction_id]);
        const tx = txRes.rows[0];
        const oldAmount = Number(r.amount_received ?? r.amount ?? 0);
        const newAmount = d.amount ?? oldAmount;
        const delta = Math.round((newAmount - oldAmount) * 100) / 100;

        let newRemaining = Number(r.remaining_balance ?? 0);
        let newPrevPaid = Number(r.previous_amount_paid ?? 0);
        let newTotalFee = Number(r.total_course_fee ?? 0);

        if (tx?.fee_account_id) {
          const faRes = await client.query(`SELECT * FROM student_fee_accounts WHERE id = $1 FOR UPDATE`, [tx.fee_account_id]);
          const fa = faRes.rows[0];
          if (fa) {
            const netPayable = Number(fa.net_payable ?? fa.total_fee ?? 0);
            const nextTotalPaid = Math.round((Number(fa.total_paid || 0) + delta) * 100) / 100;
            if (nextTotalPaid < -0.01) {
              await client.query('ROLLBACK');
              res.status(400).json({ error: 'Edited amount would make total paid negative.' });
              return;
            }
            if (nextTotalPaid > netPayable + 0.01) {
              await client.query('ROLLBACK');
              res.status(400).json({ error: `Edited amount would exceed net payable fee of Rs. ${netPayable.toFixed(2)}.` });
              return;
            }
            await client.query(
              `UPDATE student_fee_accounts SET total_paid = GREATEST(0, $1), updated_at = now() WHERE id = $2`,
              [nextTotalPaid, fa.id]
            );
            newTotalFee = netPayable;
            newPrevPaid = Math.max(0, Math.round((nextTotalPaid - newAmount) * 100) / 100);
            newRemaining = Math.max(0, Math.round((netPayable - nextTotalPaid) * 100) / 100);
          }
        }

        const nextMethod = d.payment_method ? d.payment_method.toUpperCase() : String(r.payment_method || 'CASH');
        const nextTs = d.payment_date && !Number.isNaN(new Date(d.payment_date).getTime())
          ? new Date(d.payment_date).toISOString()
          : r.payment_timestamp;

        if (tx) {
          await client.query(
            `UPDATE fee_transactions
             SET amount = $1,
                 payment_method = $2::payment_method,
                 installment_label = $3,
                 reference_number = $4,
                 notes = $5,
                 payment_date = $6::date
             WHERE id = $7`,
            [
              newAmount,
              nextMethod.toLowerCase(),
              d.installment_label !== undefined ? d.installment_label : tx.installment_label,
              d.reference_number !== undefined ? d.reference_number : tx.reference_number,
              d.notes !== undefined ? d.notes : tx.notes,
              new Date(String(nextTs)).toISOString().slice(0, 10),
              tx.id,
            ]
          );
        }

        const rcptUpd = await client.query(
          `UPDATE receipts
           SET amount = $1,
               amount_received = $1,
               total_course_fee = $2,
               previous_amount_paid = $3,
               remaining_balance = $4,
               payment_method = $5,
               installment_label = $6,
               payment_reference = $7,
               payment_timestamp = $8,
               storage_bucket = NULL,
               storage_path = NULL,
               pdf_size_bytes = NULL,
               pdf_sha256 = NULL
           WHERE id = $9
           RETURNING *`,
          [
            newAmount,
            newTotalFee,
            newPrevPaid,
            newRemaining,
            nextMethod,
            d.installment_label !== undefined ? d.installment_label : r.installment_label,
            d.reference_number !== undefined ? d.reference_number : r.payment_reference,
            nextTs,
            r.id,
          ]
        );
        updatedReceipt = rcptUpd.rows[0];
        await client.query(`DELETE FROM receipt_pdf_blobs WHERE receipt_id = $1`, [r.id]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      invalidateServerCache('dashboard:');
      await logAuditPg(pool, req.user, 'FEE_RECEIPT_UPDATED', 'receipts', req.params.receiptId, instId, {
        amount: d.amount,
        payment_method: d.payment_method,
        installment_label: d.installment_label,
      });
      res.json({
        receipt: updatedReceipt
          ? {
              ...updatedReceipt,
              amount: Number(updatedReceipt.amount),
              amount_received: Number(updatedReceipt.amount_received),
              previous_amount_paid: Number(updatedReceipt.previous_amount_paid),
              remaining_balance: Number(updatedReceipt.remaining_balance),
            }
          : null,
      });
    })
  );

  // 4. Secure A4 PDF Download (returns time-limited signed URL for Supabase Storage, or streams private PDF bytes)
  apiApp.get(
    '/api/receipts/:receiptId/download',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.receiptId)) {
        res.status(400).json({ error: 'Invalid receipt ID.' });
        return;
      }
      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);
      const r = (
        await pool.query(
          `SELECT r.*,
                  COALESCE(NULLIF(r.institute_name, ''), i.name) AS institute_name,
                  COALESCE(NULLIF(r.institute_address, ''), NULLIF(concat_ws(', ', i.address, i.location), '')) AS institute_address,
                  COALESCE(NULLIF(r.institute_phone, ''), i.contact_phone) AS institute_phone,
                  COALESCE(NULLIF(r.institute_email, ''), i.email) AS institute_email,
                  COALESCE(NULLIF(r.institute_gstin, ''), i.gstin) AS institute_gstin,
                  COALESCE(NULLIF(r.institute_logo_url, ''), i.logo_url) AS institute_logo_url,
                  s.phone AS student_phone,
                  g.full_name AS guardian_name,
                  g.phone AS guardian_phone,
                  fa.total_fee AS gross_course_fee,
                  fa.discount_amount,
                  fa.scholarship_amount,
                  t.notes
           FROM receipts r
           LEFT JOIN public.institutes i ON i.id = r.institute_id
           LEFT JOIN public.students s ON s.id = r.student_id
           LEFT JOIN LATERAL (
             SELECT full_name, phone FROM public.guardians
             WHERE student_id = r.student_id
             ORDER BY is_primary DESC, created_at ASC LIMIT 1
           ) g ON true
           LEFT JOIN public.fee_transactions t ON t.id = r.transaction_id
           LEFT JOIN public.student_fee_accounts fa ON fa.id = t.fee_account_id
           WHERE r.id = $1`,
          [req.params.receiptId]
        )
      ).rows[0];
      if (!r) {
        res.status(404).json({ error: 'Receipt not found.' });
        return;
      }
      const user = req.user!;
      if (user.role === 'student' && r.student_id !== user.student_id) {
        res.status(403).json({ error: 'Unauthorized receipt access.' });
        return;
      }
      if (user.role !== 'student' && !canAccessInstitute(user, String(r.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute receipt access.' });
        return;
      }

      const fresh = String(req.query.refresh || '') === 'true';
      const mode = String(req.query.mode || 'stream');
      if (!fresh && mode === 'signed' && r.storage_bucket && r.storage_path) {
        const signedUrl = await createPrivateSignedUrl(String(r.storage_bucket), String(r.storage_path), 300);
        if (signedUrl) {
          res.json({ signed_url: signedUrl, expires_in: 300, filename: `${r.receipt_number}.pdf` });
          return;
        }
      }

      let pdfBuffer: Buffer | null = null;
      if (!fresh && r.storage_bucket && r.storage_path) {
        pdfBuffer = await downloadFromSupabaseStorage(String(r.storage_bucket), String(r.storage_path));
      }
      if (!fresh && !pdfBuffer) {
        const blobRes = await pool.query(`SELECT content_bytea FROM receipt_pdf_blobs WHERE receipt_id = $1`, [r.id]);
        if (blobRes.rows[0]?.content_bytea) {
          pdfBuffer = blobRes.rows[0].content_bytea as Buffer;
        }
      }
      if (!pdfBuffer) {
        // Regenerate reliably from DB snapshot + live logo/details
        pdfBuffer = await generateFeeReceiptPdfBuffer(rowToSnapshot(r));
        const yr = String(r.academic_year_code || deriveYearCode(r.academic_year));
        await persistReceiptPdf(pool, String(r.id), String(r.institute_id), yr, String(r.receipt_number), pdfBuffer);
      }

      const safeFilename = `${String(r.receipt_number).replace(/[^A-Z0-9_-]/gi, '_')}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdfBuffer);
    })
  );

  // 5. Cash / Offline Payment endpoint (atomic + sequential A4 PDF receipt)
  apiApp.post(
    '/api/fees/cash-payment',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      const schema = z.object({
        idempotency_key: z.string().min(6),
        fee_account_id: z.string().uuid(),
        amount: z.coerce.number().positive(),
        payment_method: z.enum(['cash', 'upi', 'bank_transfer', 'cheque', 'other']).default('cash'),
        installment_label: z.string().max(120).optional(),
        reference_number: z.string().max(120).optional(),
        notes: z.string().max(500).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid payment payload.' });
        return;
      }
      const d = parsed.data;
      const acc = (await pool.query(`SELECT institute_id FROM student_fee_accounts WHERE id = $1`, [d.fee_account_id])).rows[0];
      if (!acc) {
        res.status(404).json({ error: 'Fee account not found.' });
        return;
      }
      if (!canAccessInstitute(req.user!, String(acc.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }

      const result = await issueFeePaymentAndReceipt(pool, {
        idempotencyKey: d.idempotency_key,
        feeAccountId: d.fee_account_id,
        amount: d.amount,
        paymentMethod: d.payment_method,
        installmentLabel: d.installment_label || null,
        referenceNumber: d.reference_number || null,
        notes: d.notes || null,
        collectedByAccountId: req.user!.id,
        collectedByName: req.user!.full_name,
      });

      if (!result.duplicate) {
        if (result.receipt?.id) {
          sendPaymentConfirmationEmailIfPossible(pool, result.receipt).catch(() => {});
        }
        await logAuditPg(pool, req.user, 'FEE_PAYMENT_RECORDED', 'fee_transactions', String(result.transaction.id), String(acc.institute_id), {
          amount: d.amount,
          method: d.payment_method,
          receipt_number: result.receipt.receipt_number,
        });
      }

      res.status(result.duplicate ? 200 : 201).json(result);
    })
  );

  // 6. Razorpay: Create Order (server-only secret, never fakes payments)
  apiApp.post(
    '/api/fees/razorpay/create-order',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      const rzp = getRazorpayConfig();
      if (!rzp.configured) {
        res.status(503).json({
          error: 'Razorpay is not configured yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings → Secrets or Vercel Environment Variables.',
        });
        return;
      }

      const schema = z.object({
        fee_account_id: z.string().uuid(),
        amount: z.coerce.number().positive(),
        installment_label: z.string().max(120).optional(),
        notes: z.string().max(500).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid payment amount.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);

      const acc = (await pool.query(`SELECT * FROM student_fee_accounts WHERE id = $1`, [d.fee_account_id])).rows[0];
      if (!acc) {
        res.status(404).json({ error: 'Fee account not found.' });
        return;
      }
      const user = req.user!;
      if (user.role === 'student' && acc.student_id !== user.student_id) {
        res.status(403).json({ error: 'You can only pay fees for your own account.' });
        return;
      }
      if (user.role !== 'student' && !canAccessInstitute(user, String(acc.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }
      const balanceDue = Number(acc.balance_due || 0);
      if (d.amount > balanceDue + 0.01) {
        res.status(400).json({ error: `Amount exceeds remaining balance due of Rs. ${balanceDue.toFixed(2)}.` });
        return;
      }

      const amountPaise = Math.round(d.amount * 100);
      const authHeader = Buffer.from(`${rzp.keyId}:${rzp.keySecret}`).toString('base64');
      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: 'INR',
          receipt: `edu_${String(acc.id).slice(0, 8)}_${Date.now().toString(36)}`,
          notes: {
            fee_account_id: String(acc.id),
            student_id: String(acc.student_id),
            institute_id: String(acc.institute_id),
          },
        }),
      });
      const orderJson = (await rzpRes.json()) as { id?: string; amount?: number; currency?: string; error?: { description?: string } };
      if (!rzpRes.ok || !orderJson.id) {
        res.status(502).json({ error: orderJson.error?.description || 'Failed to create Razorpay order.' });
        return;
      }

      await pool.query(
        `INSERT INTO razorpay_orders (
           razorpay_order_id, fee_account_id, institute_id, student_id,
           amount, currency, installment_label, notes, status, created_by_account_id
         ) VALUES ($1,$2,$3,$4,$5,'INR',$6,$7,'created',$8)`,
        [orderJson.id, acc.id, acc.institute_id, acc.student_id, d.amount, d.installment_label || null, d.notes || null, user.id]
      );

      res.status(201).json({
        order_id: orderJson.id,
        amount: amountPaise,
        amount_inr: d.amount,
        currency: 'INR',
        key_id: rzp.keyId,
      });
    })
  );

  // 7. Razorpay: Verify Signature + Confirm Captured + Save Transaction & Generate Receipt ONCE
  apiApp.post(
    '/api/fees/razorpay/verify',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      const rzp = getRazorpayConfig();
      if (!rzp.configured) {
        res.status(503).json({ error: 'Razorpay credentials are not configured on the server.' });
        return;
      }
      const schema = z.object({
        razorpay_order_id: z.string().min(4),
        razorpay_payment_id: z.string().min(4),
        razorpay_signature: z.string().min(10),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid Razorpay verification payload.' });
        return;
      }
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;
      const expectedSig = crypto
        .createHmac('sha256', rzp.keySecret)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest('hex');

      if (!safeEqualHex(expectedSig, razorpay_signature)) {
        res.status(400).json({ error: 'Payment signature verification failed. No receipt was issued.' });
        return;
      }

      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);
      const orderRow = (await pool.query(`SELECT * FROM razorpay_orders WHERE razorpay_order_id = $1`, [razorpay_order_id])).rows[0];
      if (!orderRow) {
        res.status(404).json({ error: 'Razorpay order not found.' });
        return;
      }
      const user = req.user!;
      if (user.role === 'student' && orderRow.student_id !== user.student_id) {
        res.status(403).json({ error: 'Unauthorized order verification.' });
        return;
      }

      // Confirm payment status, exact amount, and currency directly with Razorpay REST API (must be captured!)
      const authHeader = Buffer.from(`${rzp.keyId}:${rzp.keySecret}`).toString('base64');
      const payRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpay_payment_id)}`, {
        headers: { Authorization: `Basic ${authHeader}` },
      });
      const payJson = (await payRes.json()) as { status?: string; amount?: number; currency?: string; order_id?: string };
      const expectedPaise = Math.round(Number(orderRow.amount) * 100);
      if (
        !payRes.ok ||
        payJson.order_id !== razorpay_order_id ||
        payJson.status !== 'captured' ||
        payJson.currency !== 'INR' ||
        Number(payJson.amount) !== expectedPaise
      ) {
        await pool.query(
          `UPDATE razorpay_orders SET status = 'failed', failure_reason = $1, updated_at = now() WHERE razorpay_order_id = $2 AND status = 'created'`,
          [
            `Gateway verification mismatch (status: ${payJson.status || 'unknown'}, currency: ${payJson.currency || 'unknown'}, amount: ${payJson.amount ?? 'n/a'})`,
            razorpay_order_id,
          ]
        );
        res.status(409).json({
          error: `Payment could not be confirmed (status: ${payJson.status || 'pending'}, currency/amount mismatch). No receipt issued.`,
        });
        return;
      }

      const result = await issueFeePaymentAndReceipt(pool, {
        idempotencyKey: `rzp_${razorpay_payment_id}`,
        feeAccountId: String(orderRow.fee_account_id),
        amount: Number(orderRow.amount),
        paymentMethod: 'razorpay',
        referenceNumber: razorpay_payment_id,
        razorpayOrderId: razorpay_order_id,
        razorpayPaymentId: razorpay_payment_id,
        installmentLabel: (orderRow.installment_label as string) || 'Online Fee Payment',
        notes: (orderRow.notes as string) || null,
        collectedByName: 'Digital Payment (Razorpay)',
        allowExceedIfGatewayCaptured: true,
      });

      if (!result.duplicate && result.receipt?.id) {
        sendPaymentConfirmationEmailIfPossible(pool, result.receipt).catch(() => {});
      }

      res.json(result);
    })
  );

  // 7b. Razorpay: Record Cancelled Checkout Attempt (no receipt issued)
  apiApp.post(
    '/api/fees/razorpay/cancel',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      const orderId = String(req.body?.razorpay_order_id || '').trim();
      if (!orderId) {
        res.status(400).json({ error: 'Order ID is required.' });
        return;
      }
      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);
      const orderRow = (await pool.query(`SELECT student_id, institute_id FROM razorpay_orders WHERE razorpay_order_id = $1`, [orderId])).rows[0];
      if (!orderRow) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      const user = req.user!;
      if (user.role === 'student' && orderRow.student_id !== user.student_id) {
        res.status(403).json({ error: 'Unauthorized order update.' });
        return;
      }
      await pool.query(
        `UPDATE razorpay_orders SET status = 'cancelled', failure_reason = 'Cancelled by user', updated_at = now()
         WHERE razorpay_order_id = $1 AND status = 'created'`,
        [orderId]
      );
      res.json({ ok: true, status: 'cancelled' });
    })
  );

  // 8. Razorpay Webhook (HMAC verified on rawBody, idempotent across replays & browser-close recovery)
  apiApp.post(
    '/api/fees/razorpay/webhook',
    asyncHandler(async (req, res) => {
      const rzp = getRazorpayConfig();
      if (!rzp.webhookSecret) {
        res.status(503).json({ error: 'Webhook secret not configured.' });
        return;
      }
      const signature = String(req.headers['x-razorpay-signature'] || '');
      const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
      const expected = crypto.createHmac('sha256', rzp.webhookSecret).update(rawBody).digest('hex');
      if (!signature || !safeEqualHex(expected, signature)) {
        res.status(400).json({ error: 'Invalid webhook signature.' });
        return;
      }

      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);

      const eventId = String(req.headers['x-razorpay-event-id'] || req.body?.payload?.payment?.entity?.id || '');
      const eventType = String(req.body?.event || '');
      if (eventId) {
        const ins = await pool.query(
          `INSERT INTO razorpay_webhook_events (event_id, event_type, payload_json)
           VALUES ($1,$2,$3::jsonb) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
          [eventId, eventType, JSON.stringify(req.body || {})]
        );
        if (!ins.rows[0]) {
          res.json({ ok: true, duplicate_webhook: true });
          return;
        }
      }

      if (eventType === 'payment.captured') {
        const entity = req.body?.payload?.payment?.entity;
        const orderId = String(entity?.order_id || '');
        const paymentId = String(entity?.id || '');
        const paidPaise = Number(entity?.amount || 0);
        const currency = String(entity?.currency || '');
        if (orderId && paymentId) {
          const orderRow = (await pool.query(`SELECT * FROM razorpay_orders WHERE razorpay_order_id = $1`, [orderId])).rows[0];
          if (orderRow && currency === 'INR' && paidPaise === Math.round(Number(orderRow.amount) * 100)) {
            const issued = await issueFeePaymentAndReceipt(pool, {
              idempotencyKey: `rzp_${paymentId}`,
              feeAccountId: String(orderRow.fee_account_id),
              amount: Number(orderRow.amount),
              paymentMethod: 'razorpay',
              referenceNumber: paymentId,
              razorpayOrderId: orderId,
              razorpayPaymentId: paymentId,
              installmentLabel: (orderRow.installment_label as string) || 'Online Fee Payment',
              notes: (orderRow.notes as string) || null,
              collectedByName: 'Digital Payment (Razorpay)',
              allowExceedIfGatewayCaptured: true,
            });
            if (!issued.duplicate && issued.receipt?.id) {
              sendPaymentConfirmationEmailIfPossible(pool, issued.receipt).catch(() => {});
            }
          }
        }
      } else if (eventType === 'payment.failed') {
        const entity = req.body?.payload?.payment?.entity;
        const orderId = String(entity?.order_id || '');
        if (orderId) {
          await pool.query(
            `UPDATE razorpay_orders SET status = 'failed', failure_reason = $1, updated_at = now()
             WHERE razorpay_order_id = $2 AND status = 'created'`,
            [String(entity?.error_description || 'Payment failed'), orderId]
          );
        }
      }

      res.json({ ok: true });
    })
  );

  // 9. Issue Refund / Credit Note (preserves original receipt permanently!)
  apiApp.post(
    '/api/fees/receipts/:receiptId/refund',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.receiptId)) {
        res.status(400).json({ error: 'Invalid receipt ID.' });
        return;
      }
      const schema = z.object({
        amount: z.coerce.number().positive(),
        reason: z.string().min(3).max(400),
        reference_number: z.string().max(120).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid refund amount and reason.' });
        return;
      }
      const d = parsed.data;
      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);

      const client = await pool.connect();
      let refundRow: Record<string, unknown> | null = null;
      let snap: RefundReceiptSnapshot | null = null;

      try {
        await client.query('BEGIN');
        const rRes = await client.query(`SELECT * FROM receipts WHERE id = $1 FOR UPDATE`, [req.params.receiptId]);
        const r = rRes.rows[0];
        if (!r) throw Object.assign(new Error('Original receipt not found.'), { status: 404 });
        if (!canAccessInstitute(req.user!, String(r.institute_id))) {
          throw Object.assign(new Error('Unauthorized institute access.'), { status: 403 });
        }

        const originalAmt = Number(r.amount_received ?? r.amount ?? 0);
        const alreadyRefunded = Number(r.refund_amount ?? 0);
        const refundable = Math.round((originalAmt - alreadyRefunded) * 100) / 100;
        if (d.amount > refundable + 0.01) {
          throw Object.assign(new Error(`Refund exceeds refundable amount of Rs. ${refundable.toFixed(2)}.`), { status: 400 });
        }

        const newRefundTotal = Math.round((alreadyRefunded + d.amount) * 100) / 100;
        const newStatus = newRefundTotal >= originalAmt - 0.01 ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
        const yr = String(r.academic_year_code || deriveYearCode(r.academic_year));
        const prefix = sanitizePrefix(r.receipt_prefix, 'RCP');
        const seq = await nextSequence(client, String(r.institute_id), `${yr}-REF`);
        const refundNo = `${prefix}-REF-${yr}-${String(seq).padStart(6, '0')}`;

        const txRes = await client.query(`SELECT fee_account_id FROM fee_transactions WHERE id = $1`, [r.transaction_id]);
        if (txRes.rows[0]?.fee_account_id) {
          await client.query(
            `UPDATE student_fee_accounts SET total_paid = GREATEST(0, total_paid - $1), updated_at = now() WHERE id = $2`,
            [d.amount, txRes.rows[0].fee_account_id]
          );
        }

        await client.query(
          `UPDATE receipts
           SET payment_status = $1, refund_amount = $2, refunded_at = now(), refund_reason = $3
           WHERE id = $4`,
          [newStatus, newRefundTotal, d.reason.trim(), r.id]
        );
        await client.query(
          `UPDATE fee_transactions SET payment_status = $1 WHERE id = $2`,
          [newStatus.toLowerCase(), r.transaction_id]
        );

        const rfIns = await client.query(
          `INSERT INTO fee_refunds (
             refund_number, original_receipt_id, transaction_id, institute_id, student_id,
             amount, reason, reference_number, processed_by_account_id, processed_by_name
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
          [
            refundNo,
            r.id,
            r.transaction_id,
            r.institute_id,
            r.student_id,
            d.amount,
            d.reason.trim(),
            d.reference_number || null,
            req.user!.id,
            req.user!.full_name,
          ]
        );
        refundRow = rfIns.rows[0];

        snap = {
          refund_number: refundNo,
          original_receipt_number: String(r.receipt_number),
          institute_name: String(r.institute_name || 'Institute'),
          institute_address: (r.institute_address as string) || null,
          institute_phone: (r.institute_phone as string) || null,
          institute_email: (r.institute_email as string) || null,
          institute_gstin: (r.institute_gstin as string) || null,
          student_name: String(r.student_name || 'Student'),
          admission_number: (r.admission_number as string) || null,
          class_name: (r.class_name as string) || null,
          course_name: (r.course_name as string) || null,
          academic_year: String(r.academic_year || ''),
          refund_amount: d.amount,
          original_amount_received: originalAmt,
          reason: d.reason.trim(),
          reference_number: d.reference_number || null,
          processed_by_name: req.user!.full_name,
          created_at: new Date().toISOString(),
        };

        await client.query('COMMIT');
        invalidateServerCache('dashboard:');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      if (refundRow && snap) {
        try {
          const pdfBuf = await generateRefundReceiptPdfBuffer(snap);
          const pathName = `refunds/${refundRow.institute_id}/${snap.refund_number}.pdf`;
          const up = await uploadPrivateReceiptPdf({ storagePath: pathName, buffer: pdfBuf });
          if (up.uploaded) {
            await pool.query(`UPDATE fee_refunds SET storage_bucket = $1, storage_path = $2 WHERE id = $3`, [
              up.bucket,
              up.path,
              refundRow.id,
            ]);
          } else {
            await pool.query(
              `INSERT INTO fee_refund_pdf_blobs (refund_id, content_bytea, mime_type) VALUES ($1,$2,'application/pdf') ON CONFLICT DO NOTHING`,
              [refundRow.id, pdfBuf]
            );
          }
        } catch (err) {
          console.warn('[EduVista Refund PDF] Deferred refund PDF generation:', err);
        }
      }

      res.status(201).json({ ok: true, refund: refundRow });
    })
  );

  // 10. Download Refund / Credit Note PDF
  apiApp.get(
    '/api/fees/refunds/:refundId/download',
    requireAuth,
    requireRole('superadmin', 'owner', 'student'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.refundId)) {
        res.status(400).json({ error: 'Invalid refund ID.' });
        return;
      }
      const pool = requirePool();
      const rf = (
        await pool.query(
          `SELECT fr.*, r.receipt_number AS original_receipt_number, r.institute_name, r.institute_address,
                  r.institute_phone, r.institute_email, r.institute_gstin, r.student_name, r.admission_number,
                  r.class_name, r.course_name, r.academic_year, r.amount_received, r.amount AS orig_amount
           FROM fee_refunds fr
           JOIN receipts r ON r.id = fr.original_receipt_id
           WHERE fr.id = $1`,
          [req.params.refundId]
        )
      ).rows[0];
      if (!rf) {
        res.status(404).json({ error: 'Refund document not found.' });
        return;
      }
      const user = req.user!;
      if (user.role === 'student' && rf.student_id !== user.student_id) {
        res.status(403).json({ error: 'Unauthorized refund access.' });
        return;
      }
      if (user.role !== 'student' && !canAccessInstitute(user, String(rf.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute refund access.' });
        return;
      }

      let pdfBuf: Buffer | null = null;
      if (rf.storage_bucket && rf.storage_path) {
        pdfBuf = await downloadFromSupabaseStorage(String(rf.storage_bucket), String(rf.storage_path));
      }
      if (!pdfBuf) {
        const blob = await pool.query(`SELECT content_bytea FROM fee_refund_pdf_blobs WHERE refund_id = $1`, [rf.id]);
        if (blob.rows[0]?.content_bytea) pdfBuf = blob.rows[0].content_bytea as Buffer;
      }
      if (!pdfBuf) {
        pdfBuf = await generateRefundReceiptPdfBuffer({
          refund_number: String(rf.refund_number),
          original_receipt_number: String(rf.original_receipt_number),
          institute_name: String(rf.institute_name || 'Institute'),
          institute_address: rf.institute_address || null,
          institute_phone: rf.institute_phone || null,
          institute_email: rf.institute_email || null,
          institute_gstin: rf.institute_gstin || null,
          student_name: String(rf.student_name || 'Student'),
          admission_number: rf.admission_number || null,
          class_name: rf.class_name || null,
          course_name: rf.course_name || null,
          academic_year: String(rf.academic_year || ''),
          refund_amount: Number(rf.amount),
          original_amount_received: Number(rf.amount_received ?? rf.orig_amount ?? 0),
          reason: String(rf.reason || ''),
          reference_number: rf.reference_number || null,
          processed_by_name: rf.processed_by_name || null,
          created_at: new Date(String(rf.created_at)).toISOString(),
        });
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${String(rf.refund_number).replace(/[^A-Z0-9_-]/gi, '_')}.pdf"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdfBuf);
    })
  );

  // 11. Configure Institute Receipt Prefix, GSTIN, Address, Contact & Logo URL
  apiApp.patch(
    '/api/institutes/:id/receipt-settings',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid institute ID.' });
        return;
      }
      if (!canAccessInstitute(req.user!, req.params.id)) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }
      const schema = z.object({
        receipt_prefix: z.string().min(2).max(10),
        academic_year: z.string().min(4).max(20).optional(),
        address: z.string().max(300).optional().nullable(),
        contact_phone: z.string().max(40).optional().nullable(),
        email: z.string().max(120).optional().nullable(),
        gstin: z.string().max(30).optional().nullable(),
        logo_url: z.string().max(300).optional().nullable(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please provide a valid receipt prefix (2–10 alphanumeric characters).' });
        return;
      }
      const d = parsed.data;
      const prefix = sanitizePrefix(d.receipt_prefix, 'RCP');
      if (d.logo_url && !d.logo_url.startsWith('https://') && !d.logo_url.startsWith('/assets/')) {
        res.status(400).json({ error: 'Logo URL must start with https:// or /assets/.' });
        return;
      }
      const pool = requirePool();
      await ensureReceiptSystemSchema(pool);
      const upd = await pool.query(
        `UPDATE institutes
         SET receipt_prefix = $1,
             academic_year = COALESCE($2, academic_year),
             address = $3,
             contact_phone = $4,
             email = $5,
             gstin = $6,
             logo_url = $7,
             updated_at = now()
         WHERE id = $8
         RETURNING id, code, name, location, address, contact_phone, email, gstin, logo_url, academic_year, receipt_prefix`,
        [
          prefix,
          d.academic_year || null,
          d.address ?? null,
          d.contact_phone ?? null,
          d.email ?? null,
          d.gstin ? d.gstin.trim().toUpperCase() : null,
          d.logo_url || null,
          req.params.id,
        ]
      );
      if (!upd.rows[0]) {
        res.status(404).json({ error: 'Institute not found.' });
        return;
      }
      res.json({ institute: upd.rows[0] });
    })
  );
}
