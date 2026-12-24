import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ensureUpgradeSchema } from './upgrade-schema.js';
import { hashPassword, hashToken, logAuditPg } from './db-service.js';
import {
  buildAdmissionConfirmationEmail,
  buildPasswordResetEmail,
  buildStaffWelcomeEmail,
  buildStudentWelcomeEmail,
  getEmailConfig,
  loadInstituteBrand,
  sendAppEmail,
} from './email-service.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

export interface UpgradeRoutesDeps {
  requirePool: () => Pool;
  requireAuth: (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  requireRole: (...roles: AppRole[]) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  canAccessInstitute: (user: AuthUser, instituteId: string) => boolean;
  isValidUuid: (val: unknown) => val is string;
  asyncHandler: (fn: (req: AuthedRequest, res: Response) => Promise<void>) => (req: AuthedRequest, res: Response, next: (err?: unknown) => void) => void;
  getCurrentAcademicYearId: (pool: Pool) => Promise<string>;
  invalidateSessionCacheForAccount?: (accountId: string) => void;
}

function getSupabaseAdminClient() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey || url.includes('your-project-ref')) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function deriveYearCode(academicYear?: string | null): string {
  const match = String(academicYear || '').match(/(20\d{2})/);
  return match ? match[1] : String(new Date().getFullYear());
}

async function nextAdmissionSeq(client: PoolClient, instituteId: string, yearCode: string): Promise<number> {
  const res = await client.query(
    `INSERT INTO public.admission_sequences (institute_id, year_code, last_number, updated_at)
     VALUES ($1, $2, 1, now())
     ON CONFLICT (institute_id, year_code)
     DO UPDATE SET last_number = public.admission_sequences.last_number + 1, updated_at = now()
     RETURNING last_number`,
    [instituteId, yearCode]
  );
  return Number(res.rows[0].last_number);
}

async function nextEmployeeSeq(client: PoolClient, yearCode: string): Promise<number> {
  const res = await client.query(
    `INSERT INTO public.employee_sequences (year_code, last_number, updated_at)
     VALUES ($1, 1, now())
     ON CONFLICT (year_code)
     DO UPDATE SET last_number = public.employee_sequences.last_number + 1, updated_at = now()
     RETURNING last_number`,
    [yearCode]
  );
  return Number(res.rows[0].last_number);
}

function buildRandomLockedPassword(): { salt: string; hash: string } {
  // Cryptographically unguessable placeholder so pending accounts cannot sign in until activated
  const unguessable = crypto.randomBytes(48).toString('base64url');
  return hashPassword(unguessable);
}

export async function createActivationToken(
  pool: Pool,
  accountId: string,
  purpose: 'activation' | 'password_setup' | 'password_reset',
  expiresHours: number,
  createdByAccountId?: string | null
): Promise<{ rawToken: string; expiresAt: Date }> {
  await ensureUpgradeSchema(pool);
  // Invalidate prior unused tokens of the same purpose
  await pool.query(
    `UPDATE public.account_activation_tokens
     SET used_at = now()
     WHERE account_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [accountId, purpose]
  );
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + expiresHours * 60 * 60 * 1000);
  await pool.query(
    `INSERT INTO public.account_activation_tokens (account_id, token_hash, purpose, expires_at, created_by_account_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [accountId, tokenHash, purpose, expiresAt.toISOString(), createdByAccountId || null]
  );
  return { rawToken, expiresAt };
}

function resolveBaseUrl(req: Request): string {
  const configured = (process.env.APP_BASE_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured && configured.startsWith('http')) return configured;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'eduvista1.vercel.app').split(',')[0].trim();
  return `${proto}://${host}`;
}

export function registerProvisioningRoutes(apiApp: Express, deps: UpgradeRoutesDeps) {
  const { requirePool, requireAuth, requireRole, canAccessInstitute, isValidUuid, asyncHandler, getCurrentAcademicYearId } = deps;

  // ---------------------------------------------------------------------------
  // 1. PUBLIC: ACCOUNT ACTIVATION / FIRST-TIME PASSWORD SETUP / RESET CONFIRM
  // ---------------------------------------------------------------------------
  apiApp.post(
    '/api/auth/activate',
    asyncHandler(async (req, res) => {
      const schema = z.object({
        token: z.string().min(16).max(200),
        password: z.string().min(8).max(128),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid link token and a password of at least 8 characters.' });
        return;
      }

      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const tHash = hashToken(parsed.data.token.trim());

      const client = await pool.connect();
      let accountRow: Record<string, unknown> | null = null;
      try {
        await client.query('BEGIN');
        const tokRes = await client.query(
          `SELECT t.*, a.id AS acc_id, a.email, a.full_name, a.status, a.account_status,
                  a.student_id, a.teacher_id, a.supabase_auth_id, a.role
           FROM public.account_activation_tokens t
           JOIN public.app_accounts a ON a.id = t.account_id
           WHERE t.token_hash = $1
           FOR UPDATE`,
          [tHash]
        );
        const tok = tokRes.rows[0];
        if (!tok) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'This activation or reset link is invalid.' });
          return;
        }
        if (tok.used_at) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'This link has already been used. Please sign in or request a new link.' });
          return;
        }
        if (new Date(String(tok.expires_at)).getTime() < Date.now()) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'This link has expired. Ask your administrator to resend the invitation or request a new reset link.' });
          return;
        }
        if (tok.account_status === 'revoked') {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'This account has been revoked by an administrator and cannot be activated or reset.' });
          return;
        }

        const { salt, hash } = hashPassword(parsed.data.password);
        await client.query(
          `UPDATE public.app_accounts
           SET password_salt = $1, password_hash = $2, status = 'active', account_status = 'active'
           WHERE id = $3`,
          [salt, hash, tok.acc_id]
        );
        await client.query(`UPDATE public.account_activation_tokens SET used_at = now() WHERE id = $1`, [tok.id]);
        if (tok.student_id) {
          await client.query(`UPDATE public.students SET account_status = 'active', updated_at = now() WHERE id = $1`, [tok.student_id]);
        }
        if (tok.teacher_id) {
          await client.query(`UPDATE public.teachers SET account_status = 'active', updated_at = now() WHERE id = $1`, [tok.teacher_id]);
        }
        accountRow = tok;
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      // Best-effort sync to Supabase Auth user password if linked
      if (accountRow?.supabase_auth_id) {
        const supaAdmin = getSupabaseAdminClient();
        if (supaAdmin) {
          await supaAdmin.auth.admin
            .updateUserById(String(accountRow.supabase_auth_id), { password: parsed.data.password, email_confirm: true })
            .catch(() => {});
        }
      }

      await logAuditPg(pool, { id: String(accountRow?.acc_id), role: String(accountRow?.role) }, 'ACCOUNT_ACTIVATED_OR_RESET', 'app_accounts', String(accountRow?.acc_id));
      res.json({ ok: true, message: 'Your password has been saved and your account is now active. You can sign in now.' });
    })
  );

  // ---------------------------------------------------------------------------
  // 2. FORGOT PASSWORD & RECOVERY ELIGIBILITY (REVOKED ACCOUNTS BLOCKED!)
  // ---------------------------------------------------------------------------
  apiApp.post(
    '/api/auth/check-recovery-eligibility',
    asyncHandler(async (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        res.status(400).json({ error: 'Enter a valid email address.' });
        return;
      }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const r = await pool.query(`SELECT account_status, status FROM public.app_accounts WHERE email = $1 LIMIT 1`, [email]);
      if (r.rows[0]?.account_status === 'revoked') {
        res.status(403).json({
          eligible: false,
          error: 'This account has been revoked by an administrator. Password recovery is disabled.',
        });
        return;
      }
      res.json({ eligible: true });
    })
  );

  apiApp.post(
    '/api/auth/forgot-password',
    asyncHandler(async (req, res) => {
      const schema = z.object({ email: z.string().email() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid registered email address.' });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      const pool = requirePool();
      await ensureUpgradeSchema(pool);

      const accRes = await pool.query(
        `SELECT id, email, full_name, status, account_status, institute_ids
         FROM public.app_accounts WHERE email = $1 LIMIT 1`,
        [email]
      );
      const acc = accRes.rows[0];

      // Block revoked accounts explicitly from ever recovering access
      if (acc && acc.account_status === 'revoked') {
        await logAuditPg(pool, undefined, 'PASSWORD_RESET_BLOCKED_REVOKED', 'app_accounts', String(acc.id), null, { email });
        res.status(403).json({
          error: 'This account has been revoked by an administrator and cannot regain access through password reset.',
        });
        return;
      }

      const emailCfg = getEmailConfig();
      const genericMsg =
        'If an active account matches that email, password reset instructions have been processed.';

      if (!acc) {
        res.json({ ok: true, message: genericMsg, delivery_status: 'skipped' });
        return;
      }

      if (!emailCfg.configured) {
        res.json({
          ok: true,
          message:
            'Resend email is not configured on the server yet. If your institute uses Supabase Auth, use Supabase password recovery or contact your administrator.',
          delivery_status: 'not_configured',
        });
        return;
      }

      const { rawToken } = await createActivationToken(pool, String(acc.id), 'password_reset', 1, null);
      const baseUrl = resolveBaseUrl(req);
      const resetUrl = `${baseUrl}/?reset-token=${encodeURIComponent(rawToken)}`;
      const primaryInst = Array.isArray(acc.institute_ids) && acc.institute_ids[0] ? String(acc.institute_ids[0]) : null;
      const instBrand = await loadInstituteBrand(pool, primaryInst);
      const tpl = buildPasswordResetEmail({
        institute: instBrand,
        userName: String(acc.full_name || 'User'),
        resetUrl,
        expiresMinutes: 60,
      });
      const sent = await sendAppEmail(pool, {
        instituteId: primaryInst,
        to: email,
        recipientName: String(acc.full_name || 'User'),
        templateType: 'password_reset',
        subject: tpl.subject,
        html: tpl.html,
        relatedEntityType: 'app_accounts',
        relatedEntityId: String(acc.id),
      });

      await logAuditPg(pool, undefined, 'PASSWORD_RESET_REQUESTED', 'app_accounts', String(acc.id), primaryInst, {
        delivery_status: sent.status,
      });

      if (sent.status !== 'sent') {
        res.status(200).json({
          ok: true,
          delivery_status: sent.status,
          test_mode: sent.test_mode,
          message: sent.error || genericMsg,
        });
        return;
      }

      res.json({
        ok: true,
        delivery_status: 'sent',
        test_mode: sent.test_mode,
        message: sent.test_mode
          ? 'Password reset email dispatched via Resend (Test Mode). Note: Resend free test mode only delivers to verified test recipients.'
          : 'Password reset link has been sent to your registered email address.',
      });
    })
  );

  // ---------------------------------------------------------------------------
  // 3. COMPLETE STUDENT ADMISSION + AUTO ACCOUNT PROVISIONING + EMAIL
  // ---------------------------------------------------------------------------
  apiApp.post(
    '/api/admissions/enroll',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        idempotency_key: z.string().min(6).max(120).optional(),
        institute_id: z.string().uuid(),
        course_id: z.string().uuid(),
        batch_id: z.string().uuid(),
        fee_structure_id: z.string().uuid().optional().nullable(),
        full_name: z.string().min(2).max(160),
        phone: z.string().min(8).max(24),
        email: z.string().email().max(180).optional().or(z.literal('')),
        date_of_birth: z.string().optional().or(z.literal('')),
        gender: z.enum(['male', 'female', 'other']).optional(),
        address: z.string().max(400).optional(),
        class_standard: z.string().max(80).optional(),
        roll_number: z.string().max(40).optional(),
        assigned_teacher_id: z.string().uuid().optional().nullable(),
        exam_preferences: z.array(z.string().max(80)).default([]),
        custom_exam_preferences: z.array(z.string().max(80)).default([]),
        subject_preferences: z.array(z.string().max(80)).default([]),
        previous_school: z.string().max(200).optional(),
        previous_academic_details: z.string().max(500).optional(),
        admission_remarks: z.string().max(500).optional(),
        guardian_name: z.string().min(2).max(160),
        guardian_relationship: z.string().default('Father'),
        guardian_phone: z.string().min(8).max(24),
        admission_fee: z.coerce.number().min(0).default(0),
        tuition_fee: z.coerce.number().min(0).default(0),
        study_material_fee: z.coerce.number().min(0).default(0),
        exam_fee: z.coerce.number().min(0).default(0),
        other_charges: z.coerce.number().min(0).default(0),
        total_fee: z.coerce.number().min(0),
        discount_amount: z.coerce.number().min(0).default(0),
        scholarship_amount: z.coerce.number().min(0).default(0),
        create_login_account: z.boolean().default(true),
        installments: z
          .array(
            z.object({
              label: z.string().min(1).max(120),
              amount: z.coerce.number().positive(),
              due_date: z.string().min(8),
            })
          )
          .optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please complete all required admission fields (institute, course, batch, student, guardian).' });
        return;
      }

      const d = parsed.data;
      if (!canAccessInstitute(req.user!, d.institute_id)) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }

      const pool = requirePool();
      await ensureUpgradeSchema(pool);

      const cleanEmail = (d.email || '').trim().toLowerCase() || null;
      if (d.create_login_account && !cleanEmail) {
        res.status(400).json({ error: 'Student email address is required to automatically create a student portal login account.' });
        return;
      }

      // Idempotency guard for double-click protection
      if (d.idempotency_key) {
        const dup = await pool.query(`SELECT * FROM public.students WHERE idempotency_key = $1 LIMIT 1`, [d.idempotency_key]);
        if (dup.rows[0]) {
          res.status(200).json({ duplicate: true, item: dup.rows[0], message: 'Admission already processed (duplicate submit prevented).' });
          return;
        }
      }

      const client = await pool.connect();
      let student: Record<string, unknown> | null = null;
      let feeAccount: Record<string, unknown> | null = null;
      let accountId: string | null = null;
      let studentCode = '';
      let admNo = '';
      let instName = '';
      let courseName = '';
      let batchName = '';
      let ayLabel = '2026-27';

      try {
        await client.query('BEGIN');

        // Duplicate prevention: email already in app_accounts OR same name+phone in same institute
        if (cleanEmail) {
          const existingAcc = await client.query(`SELECT id FROM public.app_accounts WHERE email = $1 LIMIT 1`, [cleanEmail]);
          if (existingAcc.rows[0]) {
            throw Object.assign(new Error(`An account with email ${cleanEmail} already exists.`), { status: 409 });
          }
        }
        const dupStu = await client.query(
          `SELECT id, admission_number FROM public.students
           WHERE institute_id = $1 AND lower(full_name) = lower($2) AND phone = $3 LIMIT 1`,
          [d.institute_id, d.full_name.trim(), d.phone.trim()]
        );
        if (dupStu.rows[0]) {
          throw Object.assign(
            new Error(`Duplicate student detected: ${d.full_name.trim()} is already admitted (${dupStu.rows[0].admission_number}).`),
            { status: 409 }
          );
        }

        const ayId = await getCurrentAcademicYearId(client as unknown as Pool);
        const [instRes, courseRes, batchRes, ayRes] = await Promise.all([
          client.query(`SELECT id, code, name, admission_prefix, academic_year FROM public.institutes WHERE id = $1`, [d.institute_id]),
          client.query(`SELECT id, name FROM public.courses WHERE id = $1`, [d.course_id]),
          client.query(`SELECT id, institute_id, name FROM public.batches WHERE id = $1`, [d.batch_id]),
          client.query(`SELECT label FROM public.academic_years WHERE id = $1`, [ayId]),
        ]);

        const inst = instRes.rows[0];
        if (!inst) throw Object.assign(new Error('Selected institute not found.'), { status: 404 });
        if (!courseRes.rows[0]) throw Object.assign(new Error('Selected course not found.'), { status: 404 });
        if (!batchRes.rows[0] || batchRes.rows[0].institute_id !== d.institute_id) {
          throw Object.assign(new Error('Selected batch does not belong to the chosen institute.'), { status: 400 });
        }

        instName = String(inst.name);
        courseName = String(courseRes.rows[0].name);
        batchName = String(batchRes.rows[0].name);
        ayLabel = String(ayRes.rows[0]?.label || inst.academic_year || '2026-27');

        const yearCode = deriveYearCode(ayLabel);
        const seq = await nextAdmissionSeq(client, d.institute_id, yearCode);
        const prefix = String(inst.admission_prefix || inst.code || 'ADM')
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '')
          .slice(0, 6);
        admNo = `${prefix}-${yearCode}-${String(seq).padStart(4, '0')}`;
        studentCode = `STU-${prefix}-${String(seq).padStart(4, '0')}`;

        const allExams = Array.from(
          new Set(
            [...d.exam_preferences, ...d.custom_exam_preferences]
              .map((s) => s.trim())
              .filter(Boolean)
          )
        );
        const targetExamSummary = allExams.join(', ');

        // Calculate component total safely
        const componentSum = d.admission_fee + d.tuition_fee + d.study_material_fee + d.exam_fee + d.other_charges;
        const effectiveTotalFee = componentSum > 0 ? componentSum : d.total_fee;

        const stuRes = await client.query(
          `INSERT INTO public.students (
             institute_id, admission_number, student_code, full_name, date_of_birth, gender,
             phone, email, address, previous_school, previous_academic_details, admission_remarks,
             class_standard, roll_number, assigned_teacher_id,
             exam_preferences, custom_exam_preferences, subject_preferences,
             target_exam, account_status, status, idempotency_key
           ) VALUES (
             $1,$2,$3,$4,$5,$6,
             $7,$8,$9,$10,$11,$12,
             $13,$14,$15,
             $16::text[],$17::text[],$18::text[],
             $19,$20,'active',$21
           ) RETURNING *`,
          [
            d.institute_id,
            admNo,
            studentCode,
            d.full_name.trim(),
            d.date_of_birth || null,
            d.gender || null,
            d.phone.trim(),
            cleanEmail,
            d.address || null,
            d.previous_school || null,
            d.previous_academic_details || null,
            d.admission_remarks || null,
            d.class_standard || null,
            d.roll_number || null,
            d.assigned_teacher_id || null,
            d.exam_preferences,
            d.custom_exam_preferences,
            d.subject_preferences,
            targetExamSummary || null,
            d.create_login_account ? 'pending_activation' : 'no_account',
            d.idempotency_key || null,
          ]
        );
        student = stuRes.rows[0];

        await client.query(
          `INSERT INTO public.guardians (student_id, full_name, relationship, phone, is_primary)
           VALUES ($1,$2,$3,$4,true)`,
          [student!.id, d.guardian_name.trim(), d.guardian_relationship, d.guardian_phone.trim()]
        );

        const admRes = await client.query(
          `INSERT INTO public.admissions (
             student_id, institute_id, course_id, batch_id, academic_year_id,
             admission_number, class_standard, exam_preferences, custom_exam_preferences,
             subject_preferences, assigned_teacher_id, remarks,
             total_course_fee, discount_amount, scholarship_amount, status, idempotency_key
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text[],$9::text[],$10::text[],$11,$12,$13,$14,$15,'approved',$16)
           RETURNING id`,
          [
            student!.id,
            d.institute_id,
            d.course_id,
            d.batch_id,
            ayId,
            admNo,
            d.class_standard || null,
            d.exam_preferences,
            d.custom_exam_preferences,
            d.subject_preferences,
            d.assigned_teacher_id || null,
            d.admission_remarks || null,
            effectiveTotalFee,
            d.discount_amount,
            d.scholarship_amount,
            d.idempotency_key || null,
          ]
        );

        await client.query(
          `INSERT INTO public.enrollments (student_id, institute_id, course_id, batch_id, academic_year_id, status)
           VALUES ($1,$2,$3,$4,$5,'active')`,
          [student!.id, d.institute_id, d.course_id, d.batch_id, ayId]
        );

        const faRes = await client.query(
          `INSERT INTO public.student_fee_accounts (
             student_id, institute_id, admission_id, academic_year_id, fee_structure_id,
             admission_fee, tuition_fee, study_material_fee, exam_fee, other_charges,
             total_fee, discount_amount, scholarship_amount
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
          [
            student!.id,
            d.institute_id,
            admRes.rows[0].id,
            ayId,
            d.fee_structure_id || null,
            d.admission_fee,
            d.tuition_fee,
            d.study_material_fee,
            d.exam_fee,
            d.other_charges,
            effectiveTotalFee,
            d.discount_amount,
            d.scholarship_amount,
          ]
        );
        feeAccount = faRes.rows[0];

        if (d.installments && d.installments.length > 0) {
          for (let i = 0; i < d.installments.length; i++) {
            const instItem = d.installments[i];
            await client.query(
              `INSERT INTO public.fee_installments (fee_account_id, student_id, institute_id, installment_number, label, amount, due_date, status)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'pending')`,
              [feeAccount!.id, student!.id, d.institute_id, i + 1, instItem.label, instItem.amount, instItem.due_date]
            );
          }
        }

        if (d.create_login_account && cleanEmail) {
          const { salt, hash } = buildRandomLockedPassword();
          const accIns = await client.query(
            `INSERT INTO public.app_accounts (
               email, full_name, phone, role, status, account_status,
               institute_ids, student_id, student_code, password_salt, password_hash, auth_provider
             ) VALUES ($1,$2,$3,'student','inactive','pending_activation',$4::uuid[],$5,$6,$7,$8,'local')
             RETURNING id`,
            [cleanEmail, d.full_name.trim(), d.phone.trim(), [d.institute_id], student!.id, studentCode, salt, hash]
          );
          accountId = String(accIns.rows[0].id);
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      // Post-commit best-effort Supabase Auth admin user creation (only when service role key is set)
      let supaAuthStatus: 'created' | 'skipped' | 'failed' = 'skipped';
      if (accountId && cleanEmail) {
        const supaAdmin = getSupabaseAdminClient();
        if (supaAdmin) {
          try {
            const created = await supaAdmin.auth.admin.createUser({
              email: cleanEmail,
              email_confirm: true,
              user_metadata: { full_name: d.full_name.trim(), role: 'student', student_code: studentCode },
            });
            if (created.data?.user?.id) {
              supaAuthStatus = 'created';
              await pool.query(`UPDATE public.app_accounts SET supabase_auth_id = $1, auth_provider = 'supabase' WHERE id = $2`, [
                created.data.user.id,
                accountId,
              ]);
              await pool.query(`UPDATE public.students SET auth_user_id = $1 WHERE id = $2`, [created.data.user.id, student!.id]);
            } else {
              supaAuthStatus = 'failed';
            }
          } catch {
            supaAuthStatus = 'failed';
          }
        }
      }

      // Post-commit activation token + Welcome / Admission Confirmation emails
      let emailResult: { status: string; error?: string | null; test_mode?: boolean; provider_message_id?: string | null } = {
        status: 'skipped',
        error: null,
      };
      if (cleanEmail) {
        const baseUrl = resolveBaseUrl(req);
        let activationUrl = baseUrl;
        if (accountId) {
          const tok = await createActivationToken(pool, accountId, 'activation', 48, req.user!.id);
          activationUrl = `${baseUrl}/?activate=${encodeURIComponent(tok.rawToken)}`;
        }
        const brand = await loadInstituteBrand(pool, d.institute_id);
        const allExams = Array.from(new Set([...d.exam_preferences, ...d.custom_exam_preferences].filter(Boolean)));
        const welcomeTpl = buildStudentWelcomeEmail({
          institute: brand,
          studentName: d.full_name.trim(),
          studentCode,
          admissionNumber: admNo,
          courseName,
          batchName,
          academicYear: ayLabel,
          examPreferences: allExams,
          loginEmail: cleanEmail,
          activationUrl,
        });
        const sendRes = await sendAppEmail(pool, {
          instituteId: d.institute_id,
          to: cleanEmail,
          recipientName: d.full_name.trim(),
          templateType: 'student_welcome',
          subject: welcomeTpl.subject,
          html: welcomeTpl.html,
          relatedEntityType: 'students',
          relatedEntityId: String(student!.id),
        });
        emailResult = {
          status: sendRes.status,
          error: sendRes.error,
          test_mode: sendRes.test_mode,
          provider_message_id: sendRes.provider_message_id,
        };

        // Also send Admission Confirmation email log
        const netPayable = Math.max(0, Number(feeAccount?.net_payable ?? feeAccount?.total_fee ?? d.total_fee));
        const confTpl = buildAdmissionConfirmationEmail({
          institute: brand,
          studentName: d.full_name.trim(),
          studentCode,
          admissionNumber: admNo,
          courseName,
          batchName,
          academicYear: ayLabel,
          totalPayable: netPayable,
          examPreferences: allExams,
          activationUrl: accountId ? activationUrl : undefined,
        });
        await sendAppEmail(pool, {
          instituteId: d.institute_id,
          to: cleanEmail,
          recipientName: d.full_name.trim(),
          templateType: 'admission_confirmation',
          subject: confTpl.subject,
          html: confTpl.html,
          relatedEntityType: 'admissions',
          relatedEntityId: String(student!.id),
        });
      }

      await logAuditPg(pool, req.user, 'STUDENT_ADMITTED_FULL', 'students', String(student!.id), d.institute_id, {
        admission_number: admNo,
        student_code: studentCode,
        account_id: accountId,
        supabase_auth_status: supaAuthStatus,
        email_status: emailResult.status,
      });

      res.status(201).json({
        duplicate: false,
        item: student,
        feeAccount,
        account_id: accountId,
        account_status: accountId ? 'pending_activation' : 'no_account',
        student_code: studentCode,
        admission_number: admNo,
        institute_name: instName,
        supabase_auth_status: supaAuthStatus,
        email_result: emailResult,
      });
    })
  );

  // ---------------------------------------------------------------------------
  // 4. COMPLETE STAFF ONBOARDING + AUTO ACCOUNT PROVISIONING + EMAIL
  // ---------------------------------------------------------------------------
  apiApp.post(
    '/api/staff/onboard',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const schema = z.object({
        idempotency_key: z.string().min(6).max(120).optional(),
        full_name: z.string().min(2).max(160),
        email: z.string().email().max(180),
        phone: z.string().max(24).optional(),
        date_of_birth: z.string().optional().or(z.literal('')),
        address: z.string().max(400).optional(),
        designation: z.string().max(120).optional(),
        department: z.string().max(120).optional(),
        specialization: z.string().max(240).optional(),
        qualification: z.string().max(240).optional(),
        joining_date: z.string().optional().or(z.literal('')),
        employment_type: z.enum(['full_time', 'part_time', 'visiting', 'contract']).optional(),
        experience_years: z.coerce.number().min(0).max(60).optional(),
        subjects: z.array(z.string()).default([]),
        institute_ids: z.array(z.string().uuid()).min(1),
        batch_ids: z.array(z.string().uuid()).default([]),
        assigned_classes: z.array(z.string().max(80)).default([]),
        role: z.enum(['teacher', 'owner']).default('teacher'),
        create_login_account: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please complete all required staff onboarding fields (name, email, institute).' });
        return;
      }

      const d = parsed.data;
      const allowedInsts = req.user!.role === 'superadmin'
        ? d.institute_ids
        : d.institute_ids.filter((id) => canAccessInstitute(req.user!, id));
      if (allowedInsts.length !== d.institute_ids.length) {
        res.status(403).json({ error: 'Unauthorized institute assignment.' });
        return;
      }
      if (d.role === 'owner' && req.user!.role !== 'superadmin') {
        res.status(403).json({ error: 'Only Superadmin can provision Class Owner accounts.' });
        return;
      }

      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const cleanEmail = d.email.trim().toLowerCase();

      if (d.idempotency_key) {
        const dup = await pool.query(`SELECT * FROM public.teachers WHERE idempotency_key = $1 LIMIT 1`, [d.idempotency_key]);
        if (dup.rows[0]) {
          res.status(200).json({ duplicate: true, item: dup.rows[0] });
          return;
        }
      }

      const client = await pool.connect();
      let teacher: Record<string, unknown> | null = null;
      let accountId: string | null = null;
      let empCode = '';

      try {
        await client.query('BEGIN');
        const existingEmail = await client.query(`SELECT id FROM public.app_accounts WHERE email = $1 LIMIT 1`, [cleanEmail]);
        if (d.create_login_account && existingEmail.rows[0]) {
          throw Object.assign(new Error(`An account with email ${cleanEmail} already exists.`), { status: 409 });
        }

        const yearCode = String(new Date().getFullYear());
        const seq = await nextEmployeeSeq(client, yearCode);
        empCode = `EMP-${yearCode}-${String(seq).padStart(4, '0')}`;
        const specText = d.subjects.length ? d.subjects.join(', ') : d.specialization || '';

        const ins = await client.query(
          `INSERT INTO public.teachers (
             employee_code, full_name, email, phone, date_of_birth, address,
             designation, department, specialization, qualification, joining_date,
             employment_type, experience_years, assigned_classes,
             employment_status, account_status, idempotency_key
           ) VALUES (
             $1,$2,$3,$4,$5,$6,
             $7,$8,$9,$10,$11,
             $12,$13,$14::text[],
             'active',$15,$16
           ) RETURNING *`,
          [
            empCode,
            d.full_name.trim(),
            cleanEmail,
            d.phone || null,
            d.date_of_birth || null,
            d.address || null,
            d.designation || null,
            d.department || null,
            specText || null,
            d.qualification || null,
            d.joining_date || null,
            d.employment_type || 'full_time',
            d.experience_years ?? 0,
            d.assigned_classes,
            d.create_login_account ? 'pending_activation' : 'no_account',
            d.idempotency_key || null,
          ]
        );
        teacher = ins.rows[0];

        for (const instId of allowedInsts) {
          await client.query(
            `INSERT INTO public.teacher_assignments (teacher_id, institute_id, is_active) VALUES ($1,$2,true)`,
            [teacher!.id, instId]
          );
        }
        for (const batchId of d.batch_ids) {
          await client.query(
            `INSERT INTO public.teacher_batch_assignments (teacher_id, batch_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
            [teacher!.id, batchId]
          );
        }

        if (d.create_login_account) {
          const { salt, hash } = buildRandomLockedPassword();
          const accIns = await client.query(
            `INSERT INTO public.app_accounts (
               email, full_name, phone, role, status, account_status,
               institute_ids, teacher_id, employee_code, password_salt, password_hash, auth_provider
             ) VALUES ($1,$2,$3,$4::app_role,'inactive','pending_activation',$5::uuid[],$6,$7,$8,$9,'local')
             RETURNING id`,
            [cleanEmail, d.full_name.trim(), d.phone || null, d.role, allowedInsts, teacher!.id, empCode, salt, hash]
          );
          accountId = String(accIns.rows[0].id);
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      // Send Staff Welcome Email with single-use setup link
      let emailResult: { status: string; error?: string | null; test_mode?: boolean } = { status: 'skipped', error: null };
      if (accountId) {
        const tok = await createActivationToken(pool, accountId, 'password_setup', 48, req.user!.id);
        const baseUrl = resolveBaseUrl(req);
        const activationUrl = `${baseUrl}/?activate=${encodeURIComponent(tok.rawToken)}`;
        const brand = await loadInstituteBrand(pool, allowedInsts[0]);
        const instNamesRes = await pool.query(`SELECT name FROM public.institutes WHERE id = ANY($1::uuid[])`, [allowedInsts]);
        const instNames = instNamesRes.rows.map((r) => String(r.name));
        const tpl = buildStaffWelcomeEmail({
          institute: brand,
          staffName: d.full_name.trim(),
          employeeCode: empCode,
          designation: d.designation,
          department: d.department,
          assignedInstitutes: instNames,
          loginEmail: cleanEmail,
          activationUrl,
        });
        const sendRes = await sendAppEmail(pool, {
          instituteId: allowedInsts[0],
          to: cleanEmail,
          recipientName: d.full_name.trim(),
          templateType: 'staff_welcome',
          subject: tpl.subject,
          html: tpl.html,
          relatedEntityType: 'teachers',
          relatedEntityId: String(teacher!.id),
        });
        emailResult = { status: sendRes.status, error: sendRes.error, test_mode: sendRes.test_mode };
      }

      await logAuditPg(pool, req.user, 'STAFF_ONBOARDED', 'teachers', String(teacher!.id), allowedInsts[0], {
        employee_code: empCode,
        account_id: accountId,
        email_status: emailResult.status,
      });

      res.status(201).json({
        duplicate: false,
        item: teacher,
        employee_code: empCode,
        account_id: accountId,
        account_status: accountId ? 'pending_activation' : 'no_account',
        email_result: emailResult,
      });
    })
  );

  // ---------------------------------------------------------------------------
  // 5. ACCOUNT LIFECYCLE: REVOKE, RESTORE, RESEND INVITATION, RESET PASSWORD
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/admin/accounts',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const user = req.user!;
      const q =
        user.role === 'superadmin'
          ? await pool.query(
              `SELECT id, email, full_name, phone, role, status, account_status, institute_ids,
                      student_id, teacher_id, student_code, employee_code, last_login_at,
                      revoked_at, revoked_by_name, revocation_reason, restored_at, auth_provider, created_at
               FROM public.app_accounts ORDER BY created_at DESC`
            )
          : await pool.query(
              `SELECT id, email, full_name, phone, role, status, account_status, institute_ids,
                      student_id, teacher_id, student_code, employee_code, last_login_at,
                      revoked_at, revoked_by_name, revocation_reason, restored_at, auth_provider, created_at
               FROM public.app_accounts
               WHERE role IN ('student','teacher') AND institute_ids && $1::uuid[]
               ORDER BY created_at DESC`,
              [user.institute_ids]
            );
      res.json({ items: q.rows });
    })
  );

  apiApp.post(
    '/api/admin/accounts/:id/revoke',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid account ID.' });
        return;
      }
      const schema = z.object({ reason: z.string().min(3).max(400) });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please provide a clear reason for revoking this account.' });
        return;
      }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);

      const acc = (await pool.query(`SELECT * FROM public.app_accounts WHERE id = $1`, [req.params.id])).rows[0];
      if (!acc) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (acc.id === req.user!.id) {
        res.status(400).json({ error: 'You cannot revoke your own active administrator account.' });
        return;
      }
      if (req.user!.role !== 'superadmin') {
        const insts: string[] = Array.isArray(acc.institute_ids) ? acc.institute_ids : [];
        if (acc.role === 'superadmin' || acc.role === 'owner' || !insts.some((id) => canAccessInstitute(req.user!, id))) {
          res.status(403).json({ error: 'You are not authorized to revoke this account.' });
          return;
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE public.app_accounts
           SET status = 'inactive', account_status = 'revoked',
               revoked_at = now(), revoked_by_account_id = $1, revoked_by_name = $2, revocation_reason = $3
           WHERE id = $4`,
          [req.user!.id, req.user!.full_name, parsed.data.reason.trim(), acc.id]
        );
        // Immediately invalidate all active sessions & pending activation/reset tokens
        await client.query(`DELETE FROM public.app_sessions WHERE account_id = $1`, [acc.id]);
        await client.query(`UPDATE public.account_activation_tokens SET used_at = now() WHERE account_id = $1 AND used_at IS NULL`, [acc.id]);
        if (acc.student_id) {
          await client.query(`UPDATE public.students SET account_status = 'revoked', updated_at = now() WHERE id = $1`, [acc.student_id]);
        }
        if (acc.teacher_id) {
          await client.query(`UPDATE public.teachers SET account_status = 'revoked', updated_at = now() WHERE id = $1`, [acc.teacher_id]);
        }
        await client.query('COMMIT');
        deps.invalidateSessionCacheForAccount?.(String(acc.id));
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      if (acc.supabase_auth_id) {
        const supaAdmin = getSupabaseAdminClient();
        if (supaAdmin) {
          await supaAdmin.auth.admin.updateUserById(String(acc.supabase_auth_id), { ban_duration: '876000h' }).catch(() => {});
        }
      }

      await logAuditPg(pool, req.user, 'ACCOUNT_REVOKED', 'app_accounts', String(acc.id), acc.institute_ids?.[0] || null, {
        reason: parsed.data.reason.trim(),
        target_email: acc.email,
      });

      res.json({ ok: true, account_status: 'revoked' });
    })
  );

  apiApp.post(
    '/api/admin/accounts/:id/restore',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid account ID.' });
        return;
      }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const acc = (await pool.query(`SELECT * FROM public.app_accounts WHERE id = $1`, [req.params.id])).rows[0];
      if (!acc) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (req.user!.role !== 'superadmin') {
        const insts: string[] = Array.isArray(acc.institute_ids) ? acc.institute_ids : [];
        if (acc.role === 'superadmin' || acc.role === 'owner' || !insts.some((id) => canAccessInstitute(req.user!, id))) {
          res.status(403).json({ error: 'You are not authorized to restore this account.' });
          return;
        }
      }

      await pool.query(
        `UPDATE public.app_accounts
         SET status = 'active', account_status = 'active', restored_at = now()
         WHERE id = $1`,
        [acc.id]
      );
      if (acc.student_id) {
        await pool.query(`UPDATE public.students SET account_status = 'active', updated_at = now() WHERE id = $1`, [acc.student_id]);
      }
      if (acc.teacher_id) {
        await pool.query(`UPDATE public.teachers SET account_status = 'active', updated_at = now() WHERE id = $1`, [acc.teacher_id]);
      }
      if (acc.supabase_auth_id) {
        const supaAdmin = getSupabaseAdminClient();
        if (supaAdmin) {
          await supaAdmin.auth.admin.updateUserById(String(acc.supabase_auth_id), { ban_duration: 'none' }).catch(() => {});
        }
      }
      await logAuditPg(pool, req.user, 'ACCOUNT_RESTORED', 'app_accounts', String(acc.id), acc.institute_ids?.[0] || null, {
        target_email: acc.email,
      });
      res.json({ ok: true, account_status: 'active' });
    })
  );

  apiApp.post(
    '/api/admin/accounts/:id/resend-invitation',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid account ID.' });
        return;
      }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const acc = (await pool.query(`SELECT * FROM public.app_accounts WHERE id = $1`, [req.params.id])).rows[0];
      if (!acc) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (acc.account_status === 'revoked') {
        res.status(400).json({ error: 'Cannot send an invitation to a revoked account. Restore the account first.' });
        return;
      }
      const instId = Array.isArray(acc.institute_ids) && acc.institute_ids[0] ? String(acc.institute_ids[0]) : null;
      if (req.user!.role !== 'superadmin' && instId && !canAccessInstitute(req.user!, instId)) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }

      const purpose = acc.role === 'student' ? 'activation' : 'password_setup';
      const tok = await createActivationToken(pool, String(acc.id), purpose, 48, req.user!.id);
      const baseUrl = resolveBaseUrl(req);
      const activationUrl = `${baseUrl}/?activate=${encodeURIComponent(tok.rawToken)}`;
      const brand = await loadInstituteBrand(pool, instId);

      const tpl =
        acc.role === 'student'
          ? buildStudentWelcomeEmail({
              institute: brand,
              studentName: String(acc.full_name),
              studentCode: String(acc.student_code || '-'),
              admissionNumber: String(acc.student_code || '-'),
              loginEmail: String(acc.email),
              activationUrl,
            })
          : buildStaffWelcomeEmail({
              institute: brand,
              staffName: String(acc.full_name),
              employeeCode: String(acc.employee_code || '-'),
              loginEmail: String(acc.email),
              activationUrl,
            });

      const sendRes = await sendAppEmail(pool, {
        instituteId: instId,
        to: String(acc.email),
        recipientName: String(acc.full_name),
        templateType: acc.role === 'student' ? 'student_welcome' : 'staff_welcome',
        subject: tpl.subject,
        html: tpl.html,
        relatedEntityType: 'app_accounts',
        relatedEntityId: String(acc.id),
      });

      await logAuditPg(pool, req.user, 'INVITATION_RESENT', 'app_accounts', String(acc.id), instId, {
        email_status: sendRes.status,
      });

      res.json({ ok: sendRes.status === 'sent', email_result: sendRes });
    })
  );

  apiApp.post(
    '/api/admin/accounts/:id/reset-password',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid account ID.' });
        return;
      }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const acc = (await pool.query(`SELECT * FROM public.app_accounts WHERE id = $1`, [req.params.id])).rows[0];
      if (!acc) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (acc.account_status === 'revoked') {
        res.status(403).json({ error: 'Cannot trigger password reset for a revoked account.' });
        return;
      }
      const instId = Array.isArray(acc.institute_ids) && acc.institute_ids[0] ? String(acc.institute_ids[0]) : null;
      const tok = await createActivationToken(pool, String(acc.id), 'password_reset', 1, req.user!.id);
      const baseUrl = resolveBaseUrl(req);
      const resetUrl = `${baseUrl}/?reset-token=${encodeURIComponent(tok.rawToken)}`;
      const brand = await loadInstituteBrand(pool, instId);
      const tpl = buildPasswordResetEmail({ institute: brand, userName: String(acc.full_name), resetUrl, expiresMinutes: 60 });
      const sendRes = await sendAppEmail(pool, {
        instituteId: instId,
        to: String(acc.email),
        recipientName: String(acc.full_name),
        templateType: 'password_reset',
        subject: tpl.subject,
        html: tpl.html,
        relatedEntityType: 'app_accounts',
        relatedEntityId: String(acc.id),
      });
      await logAuditPg(pool, req.user, 'ADMIN_PASSWORD_RESET_SENT', 'app_accounts', String(acc.id), instId, { status: sendRes.status });
      res.json({ ok: sendRes.status === 'sent', email_result: sendRes });
    })
  );

  // ---------------------------------------------------------------------------
  // 6. SUPERADMIN EMAIL SETTINGS & LOGS (NEVER RETURNS RESEND_API_KEY!)
  // ---------------------------------------------------------------------------
  apiApp.get(
    '/api/admin/email/settings',
    requireAuth,
    requireRole('superadmin'),
    asyncHandler(async (_req, res) => {
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const cfg = getEmailConfig();
      const [statsRes, logsRes, failedRes] = await Promise.all([
        pool.query(`
          SELECT
            count(*) FILTER (WHERE status = 'sent')::int AS sent_total,
            count(*) FILTER (WHERE status = 'failed')::int AS failed_total,
            count(*) FILTER (WHERE status = 'blocked_test_mode')::int AS blocked_total,
            count(*) FILTER (WHERE status = 'sent' AND created_at >= date_trunc('day', now()))::int AS sent_today,
            count(*) FILTER (WHERE status = 'sent' AND created_at >= date_trunc('month', now()))::int AS sent_month
          FROM public.email_logs
        `),
        pool.query(
          `SELECT id, institute_id, recipient_email, recipient_name, template_type, subject,
                  provider, sender_address, test_mode, status, provider_message_id, error_message,
                  related_entity_type, related_entity_id, attempt_count, created_at, sent_at
           FROM public.email_logs ORDER BY created_at DESC LIMIT 80`
        ),
        pool.query(
          `SELECT id, recipient_email, template_type, subject, status, error_message, attempt_count, created_at
           FROM public.email_logs WHERE status IN ('failed', 'blocked_test_mode') ORDER BY created_at DESC LIMIT 40`
        ),
      ]);

      res.json({
        config: {
          configured: cfg.configured,
          provider: cfg.provider,
          sender_address: cfg.from,
          app_base_url: cfg.appBaseUrl,
          test_mode: cfg.testMode,
          test_recipients_configured: cfg.testRecipients.length > 0,
          daily_soft_limit: cfg.dailySoftLimit,
          monthly_soft_limit: cfg.monthlySoftLimit,
        },
        stats: statsRes.rows[0] || {
          sent_total: 0,
          failed_total: 0,
          blocked_total: 0,
          sent_today: 0,
          sent_month: 0,
        },
        logs: logsRes.rows,
        failed_logs: failedRes.rows,
      });
    })
  );

  apiApp.post(
    '/api/admin/email/test',
    requireAuth,
    requireRole('superadmin'),
    asyncHandler(async (req, res) => {
      const schema = z.object({ to: z.string().email() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid test recipient email address.' });
        return;
      }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const cfg = getEmailConfig();
      const sendRes = await sendAppEmail(pool, {
        to: parsed.data.to,
        recipientName: 'Superadmin Test',
        templateType: 'test_email',
        subject: 'EduVista Email Configuration Test (Resend)',
        html: `<div style="font-family:Inter,Arial,sans-serif;padding:24px;color:#101B3D;background:#F5F7FC;">
          <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;border:1px solid #E2E8F0;">
            <h2 style="margin:0 0 10px;color:#101B3D;">EduVista Resend Test Email</h2>
            <p style="margin:0 0 8px;color:#334155;">This message verifies your server-side Resend email integration.</p>
            <p style="margin:0;font-size:12px;color:#64748B;">Mode: ${cfg.testMode ? 'Testing Mode (onboarding@resend.dev)' : 'Custom Verified Domain'}</p>
          </div>
        </div>`,
      });
      await logAuditPg(pool, req.user, 'EMAIL_TEST_SENT', 'email_logs', sendRes.logged_id, null, {
        to: parsed.data.to,
        status: sendRes.status,
      });
      res.status(sendRes.status === 'sent' ? 200 : 502).json({ ok: sendRes.status === 'sent', result: sendRes });
    })
  );

  apiApp.post(
    '/api/admin/email/logs/:id/retry',
    requireAuth,
    requireRole('superadmin'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid email log ID.' });
        return;
      }
      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const log = (await pool.query(`SELECT * FROM public.email_logs WHERE id = $1`, [req.params.id])).rows[0];
      if (!log) {
        res.status(404).json({ error: 'Email log not found.' });
        return;
      }
      if (log.template_type === 'test_email') {
        const result = await sendAppEmail(pool, {
          to: String(log.recipient_email),
          templateType: 'test_email',
          subject: String(log.subject),
          html: '<p>EduVista test email retry.</p>',
          existingLogId: String(log.id),
        });
        res.json({ ok: result.status === 'sent', result });
        return;
      }
      if (log.related_entity_type === 'app_accounts' && log.related_entity_id && isValidUuid(log.related_entity_id)) {
        const acc = (await pool.query(`SELECT * FROM public.app_accounts WHERE id = $1`, [log.related_entity_id])).rows[0];
        if (acc && acc.account_status !== 'revoked') {
          const tok = await createActivationToken(pool, String(acc.id), acc.role === 'student' ? 'activation' : 'password_setup', 48, req.user!.id);
          const url = `${resolveBaseUrl(req)}/?activate=${encodeURIComponent(tok.rawToken)}`;
          const brand = await loadInstituteBrand(pool, log.institute_id);
          const tpl =
            acc.role === 'student'
              ? buildStudentWelcomeEmail({
                  institute: brand,
                  studentName: String(acc.full_name),
                  studentCode: String(acc.student_code || '-'),
                  admissionNumber: String(acc.student_code || '-'),
                  loginEmail: String(acc.email),
                  activationUrl: url,
                })
              : buildStaffWelcomeEmail({
                  institute: brand,
                  staffName: String(acc.full_name),
                  employeeCode: String(acc.employee_code || '-'),
                  loginEmail: String(acc.email),
                  activationUrl: url,
                });
          const result = await sendAppEmail(pool, {
            instituteId: log.institute_id,
            to: String(acc.email),
            recipientName: String(acc.full_name),
            templateType: log.template_type,
            subject: tpl.subject,
            html: tpl.html,
            existingLogId: String(log.id),
          });
          res.json({ ok: result.status === 'sent', result });
          return;
        }
      }
      res.status(400).json({ error: 'This email cannot be automatically retried. Please trigger it from the related student, staff, or reminder screen.' });
    })
  );

  // ---------------------------------------------------------------------------
  // 8. ADMIN: PROVISION & ACTIVATE STUDENT ACCOUNT FROM STUDENTS REGISTRY
  // ---------------------------------------------------------------------------
  apiApp.post(
    '/api/admin/students/:id/provision-account',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid student ID.' });
        return;
      }
      const schema = z.object({
        mode: z.enum(['set_password', 'generate_link', 'send_invite']),
        email: z.string().email().max(254).optional(),
        password: z.string().min(8).max(128).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid activation mode, email address, and password (at least 8 characters when setting directly).' });
        return;
      }
      const d = parsed.data;
      if (d.mode === 'set_password' && !d.password) {
        res.status(400).json({ error: 'A password of at least 8 characters is required to activate immediately.' });
        return;
      }

      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const student = (
        await pool.query(
          `SELECT id, institute_id, admission_number, student_code, full_name, email, phone, account_status
           FROM public.students WHERE id = $1 LIMIT 1`,
          [req.params.id]
        )
      ).rows[0];
      if (!student) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      if (!canAccessInstitute(req.user!, String(student.institute_id))) {
        res.status(403).json({ error: 'Unauthorized institute access.' });
        return;
      }

      const existingAcc = (
        await pool.query(`SELECT * FROM public.app_accounts WHERE student_id = $1 LIMIT 1`, [student.id])
      ).rows[0];
      if (existingAcc && existingAcc.account_status === 'revoked') {
        res.status(400).json({ error: 'This student account is revoked. Please restore the account before activating it.' });
        return;
      }

      const cleanEmail = String(d.email || existingAcc?.email || student.email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        res.status(400).json({ error: 'A valid student email address is required to provision this account.' });
        return;
      }

      // Ensure email is not already bound to another account
      const dup = (
        await pool.query(
          `SELECT id, student_id FROM public.app_accounts WHERE lower(email) = lower($1) LIMIT 1`,
          [cleanEmail]
        )
      ).rows[0];
      if (dup && (!existingAcc || String(dup.id) !== String(existingAcc.id))) {
        res.status(409).json({ error: 'That email address is already linked to another login account.' });
        return;
      }

      const studentCode = String(student.student_code || student.admission_number || '-');
      let accountId: string;
      let accountStatus: string;

      if (!existingAcc) {
        const creds = d.mode === 'set_password' ? hashPassword(d.password!) : buildRandomLockedPassword();
        const statusVal = d.mode === 'set_password' ? 'active' : 'inactive';
        accountStatus = d.mode === 'set_password' ? 'active' : 'pending_activation';
        const ins = await pool.query(
          `INSERT INTO public.app_accounts (
             email, full_name, phone, role, status, account_status,
             institute_ids, student_id, student_code, password_salt, password_hash, auth_provider
           ) VALUES ($1,$2,$3,'student',$4,$5,$6::uuid[],$7,$8,$9,$10,'local')
           RETURNING id`,
          [
            cleanEmail,
            String(student.full_name).trim(),
            student.phone ? String(student.phone).trim() : null,
            statusVal,
            accountStatus,
            [student.institute_id],
            student.id,
            studentCode,
            creds.salt,
            creds.hash,
          ]
        );
        accountId = String(ins.rows[0].id);
      } else {
        accountId = String(existingAcc.id);
        if (d.mode === 'set_password') {
          const creds = hashPassword(d.password!);
          accountStatus = 'active';
          await pool.query(
            `UPDATE public.app_accounts
             SET email = $1, password_salt = $2, password_hash = $3,
                 status = 'active', account_status = 'active', student_code = COALESCE(student_code, $4)
             WHERE id = $5`,
            [cleanEmail, creds.salt, creds.hash, studentCode, accountId]
          );
          await pool.query(
            `UPDATE public.account_activation_tokens SET used_at = now()
             WHERE account_id = $1 AND used_at IS NULL`,
            [accountId]
          );
        } else {
          accountStatus = String(existingAcc.account_status || 'pending_activation');
          await pool.query(`UPDATE public.app_accounts SET email = $1 WHERE id = $2`, [cleanEmail, accountId]);
        }
      }

      // Sync student email (when changed/missing) and account_status
      await pool.query(
        `UPDATE public.students
         SET email = COALESCE(NULLIF(trim(email), ''), $1),
             account_status = $2,
             updated_at = now()
         WHERE id = $3`,
        [cleanEmail, accountStatus, student.id]
      );

      // Sync Supabase Auth user if configured
      if (d.mode === 'set_password') {
        const supaAdmin = getSupabaseAdminClient();
        if (supaAdmin) {
          try {
            const existingSupaId = existingAcc?.supabase_auth_id ? String(existingAcc.supabase_auth_id) : null;
            if (existingSupaId) {
              await supaAdmin.auth.admin.updateUserById(existingSupaId, {
                email: cleanEmail,
                password: d.password!,
                email_confirm: true,
                ban_duration: 'none',
              });
            } else {
              const created = await supaAdmin.auth.admin.createUser({
                email: cleanEmail,
                password: d.password!,
                email_confirm: true,
                user_metadata: { full_name: student.full_name, role: 'student' },
              });
              if (created.data?.user?.id) {
                await pool.query(`UPDATE public.app_accounts SET supabase_auth_id = $1 WHERE id = $2`, [created.data.user.id, accountId]);
                await pool.query(`UPDATE public.students SET auth_user_id = $1 WHERE id = $2`, [created.data.user.id, student.id]);
              }
            }
          } catch {
            // Local PostgreSQL session auth remains active
          }
        }

        await logAuditPg(pool, req.user, 'STUDENT_ACCOUNT_ACTIVATED', 'app_accounts', accountId, String(student.institute_id), {
          student_id: student.id,
          email: cleanEmail,
          mode: d.mode,
        });

        res.json({
          ok: true,
          account_id: accountId,
          email: cleanEmail,
          account_status: 'active',
          mode: d.mode,
        });
        return;
      }

      const tok = await createActivationToken(pool, accountId, 'activation', 48, req.user!.id);
      const baseUrl = resolveBaseUrl(req);
      const activationUrl = `${baseUrl}/?activate=${encodeURIComponent(tok.rawToken)}`;

      if (d.mode === 'generate_link') {
        await logAuditPg(pool, req.user, 'STUDENT_ACTIVATION_LINK_CREATED', 'app_accounts', accountId, String(student.institute_id), {
          student_id: student.id,
          email: cleanEmail,
        });
        res.json({
          ok: true,
          account_id: accountId,
          email: cleanEmail,
          account_status: accountStatus,
          activation_url: activationUrl,
          expires_at: tok.expiresAt.toISOString(),
          mode: d.mode,
        });
        return;
      }

      const brand = await loadInstituteBrand(pool, String(student.institute_id));
      const tpl = buildStudentWelcomeEmail({
        institute: brand,
        studentName: String(student.full_name),
        studentCode,
        admissionNumber: String(student.admission_number || '-'),
        loginEmail: cleanEmail,
        activationUrl,
      });
      const emailResult = await sendAppEmail(pool, {
        instituteId: String(student.institute_id),
        to: cleanEmail,
        recipientName: String(student.full_name),
        templateType: 'student_welcome',
        subject: tpl.subject,
        html: tpl.html,
        relatedEntityType: 'app_accounts',
        relatedEntityId: accountId,
      });
      await logAuditPg(pool, req.user, 'STUDENT_ACCOUNT_PROVISIONED', 'app_accounts', accountId, String(student.institute_id), {
        student_id: student.id,
        email: cleanEmail,
        email_status: emailResult.status,
      });
      res.json({
        ok: emailResult.status === 'sent',
        account_id: accountId,
        email: cleanEmail,
        account_status: accountStatus,
        activation_url: activationUrl,
        email_result: emailResult,
        mode: d.mode,
      });
    })
  );

  // ---------------------------------------------------------------------------
  // 9. ADMIN: PROVISION & ACTIVATE FACULTY / STAFF ACCOUNT FROM STAFF DIRECTORY
  // ---------------------------------------------------------------------------
  apiApp.post(
    '/api/admin/teachers/:id/provision-account',
    requireAuth,
    requireRole('superadmin', 'owner'),
    asyncHandler(async (req, res) => {
      if (!isValidUuid(req.params.id)) {
        res.status(400).json({ error: 'Invalid staff member ID.' });
        return;
      }
      const schema = z.object({
        mode: z.enum(['set_password', 'generate_link', 'send_invite']),
        email: z.string().email().max(254).optional(),
        password: z.string().min(8).max(128).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid activation mode, email address, and password (at least 8 characters when setting directly).' });
        return;
      }
      const d = parsed.data;
      if (d.mode === 'set_password' && !d.password) {
        res.status(400).json({ error: 'A password of at least 8 characters is required to activate immediately.' });
        return;
      }

      const pool = requirePool();
      await ensureUpgradeSchema(pool);
      const teacher = (
        await pool.query(
          `SELECT id, employee_code, full_name, email, phone, designation, department, account_status
           FROM public.teachers WHERE id = $1 LIMIT 1`,
          [req.params.id]
        )
      ).rows[0];
      if (!teacher) {
        res.status(404).json({ error: 'Staff member not found.' });
        return;
      }

      const assignRows = (
        await pool.query(
          `SELECT institute_id FROM public.teacher_assignments WHERE teacher_id = $1`,
          [teacher.id]
        )
      ).rows;
      const assignedInstIds = assignRows.map((r) => String(r.institute_id));

      const existingAcc = (
        await pool.query(`SELECT * FROM public.app_accounts WHERE teacher_id = $1 LIMIT 1`, [teacher.id])
      ).rows[0];

      if (existingAcc && req.user!.role !== 'superadmin' && (existingAcc.role === 'superadmin' || existingAcc.role === 'owner')) {
        res.status(403).json({ error: 'Only Superadmin can manage Owner or Superadmin login accounts.' });
        return;
      }

      const accInstIds: string[] = Array.isArray(existingAcc?.institute_ids)
        ? existingAcc.institute_ids.map((id: unknown) => String(id))
        : [];
      const scopeInstIds = Array.from(new Set([...assignedInstIds, ...accInstIds]));
      if (req.user!.role !== 'superadmin') {
        if (scopeInstIds.length === 0 || !scopeInstIds.some((id) => canAccessInstitute(req.user!, id))) {
          res.status(403).json({ error: 'Unauthorized institute access.' });
          return;
        }
      }

      if ((existingAcc && existingAcc.account_status === 'revoked') || teacher.account_status === 'revoked') {
        res.status(400).json({ error: 'This staff account is revoked. Please restore the account before activating it.' });
        return;
      }

      const cleanEmail = String(d.email || existingAcc?.email || teacher.email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        res.status(400).json({ error: 'A valid staff email address is required to provision this account.' });
        return;
      }

      const dup = (
        await pool.query(
          `SELECT id, teacher_id FROM public.app_accounts WHERE lower(email) = lower($1) LIMIT 1`,
          [cleanEmail]
        )
      ).rows[0];
      if (dup && (!existingAcc || String(dup.id) !== String(existingAcc.id))) {
        res.status(409).json({ error: 'That email address is already linked to another login account.' });
        return;
      }

      const employeeCode = String(teacher.employee_code || '-');
      const targetInstIds = assignedInstIds.length > 0
        ? assignedInstIds
        : accInstIds.length > 0
        ? accInstIds
        : req.user!.institute_ids;
      const primaryInstId = targetInstIds[0] || null;

      let accountId: string;
      let accountStatus: string;

      if (!existingAcc) {
        const creds = d.mode === 'set_password' ? hashPassword(d.password!) : buildRandomLockedPassword();
        const statusVal = d.mode === 'set_password' ? 'active' : 'inactive';
        accountStatus = d.mode === 'set_password' ? 'active' : 'pending_activation';
        const ins = await pool.query(
          `INSERT INTO public.app_accounts (
             email, full_name, phone, role, status, account_status,
             institute_ids, teacher_id, employee_code, password_salt, password_hash, auth_provider
           ) VALUES ($1,$2,$3,'teacher'::app_role,$4,$5,$6::uuid[],$7,$8,$9,$10,'local')
           RETURNING id`,
          [
            cleanEmail,
            String(teacher.full_name).trim(),
            teacher.phone ? String(teacher.phone).trim() : null,
            statusVal,
            accountStatus,
            targetInstIds,
            teacher.id,
            employeeCode,
            creds.salt,
            creds.hash,
          ]
        );
        accountId = String(ins.rows[0].id);
      } else {
        accountId = String(existingAcc.id);
        if (d.mode === 'set_password') {
          const creds = hashPassword(d.password!);
          accountStatus = 'active';
          await pool.query(
            `UPDATE public.app_accounts
             SET email = $1, password_salt = $2, password_hash = $3,
                 status = 'active', account_status = 'active', employee_code = COALESCE(employee_code, $4)
             WHERE id = $5`,
            [cleanEmail, creds.salt, creds.hash, employeeCode, accountId]
          );
          await pool.query(
            `UPDATE public.account_activation_tokens SET used_at = now()
             WHERE account_id = $1 AND used_at IS NULL`,
            [accountId]
          );
        } else {
          accountStatus = String(existingAcc.account_status || 'pending_activation');
          await pool.query(`UPDATE public.app_accounts SET email = $1 WHERE id = $2`, [cleanEmail, accountId]);
        }
      }

      await pool.query(
        `UPDATE public.teachers
         SET email = COALESCE(NULLIF(trim(email), ''), $1),
             account_status = $2,
             updated_at = now()
         WHERE id = $3`,
        [cleanEmail, accountStatus, teacher.id]
      );

      if (d.mode === 'set_password') {
        const supaAdmin = getSupabaseAdminClient();
        if (supaAdmin) {
          try {
            const existingSupaId = existingAcc?.supabase_auth_id ? String(existingAcc.supabase_auth_id) : null;
            if (existingSupaId) {
              await supaAdmin.auth.admin.updateUserById(existingSupaId, {
                email: cleanEmail,
                password: d.password!,
                email_confirm: true,
                ban_duration: 'none',
              });
            } else {
              const created = await supaAdmin.auth.admin.createUser({
                email: cleanEmail,
                password: d.password!,
                email_confirm: true,
                user_metadata: { full_name: teacher.full_name, role: 'teacher' },
              });
              if (created.data?.user?.id) {
                await pool.query(`UPDATE public.app_accounts SET supabase_auth_id = $1 WHERE id = $2`, [created.data.user.id, accountId]);
                await pool.query(`UPDATE public.teachers SET auth_user_id = $1 WHERE id = $2`, [created.data.user.id, teacher.id]);
              }
            }
          } catch {
            // Local PostgreSQL session auth remains active
          }
        }

        await logAuditPg(pool, req.user, 'STAFF_ACCOUNT_ACTIVATED', 'app_accounts', accountId, primaryInstId, {
          teacher_id: teacher.id,
          email: cleanEmail,
          mode: d.mode,
        });

        res.json({
          ok: true,
          account_id: accountId,
          email: cleanEmail,
          account_status: 'active',
          mode: d.mode,
        });
        return;
      }

      const tok = await createActivationToken(pool, accountId, 'password_setup', 48, req.user!.id);
      const baseUrl = resolveBaseUrl(req);
      const activationUrl = `${baseUrl}/?activate=${encodeURIComponent(tok.rawToken)}`;

      if (d.mode === 'generate_link') {
        await logAuditPg(pool, req.user, 'STAFF_ACTIVATION_LINK_CREATED', 'app_accounts', accountId, primaryInstId, {
          teacher_id: teacher.id,
          email: cleanEmail,
        });
        res.json({
          ok: true,
          account_id: accountId,
          email: cleanEmail,
          account_status: accountStatus,
          activation_url: activationUrl,
          expires_at: tok.expiresAt.toISOString(),
          mode: d.mode,
        });
        return;
      }

      const brand = await loadInstituteBrand(pool, primaryInstId);
      const instNames = targetInstIds.length
        ? (await pool.query(`SELECT name FROM public.institutes WHERE id = ANY($1::uuid[])`, [targetInstIds])).rows.map((r) => String(r.name))
        : [];
      const tpl = buildStaffWelcomeEmail({
        institute: brand,
        staffName: String(teacher.full_name),
        employeeCode,
        designation: teacher.designation ? String(teacher.designation) : undefined,
        department: teacher.department ? String(teacher.department) : undefined,
        assignedInstitutes: instNames,
        loginEmail: cleanEmail,
        activationUrl,
      });
      const emailResult = await sendAppEmail(pool, {
        instituteId: primaryInstId,
        to: cleanEmail,
        recipientName: String(teacher.full_name),
        templateType: 'staff_welcome',
        subject: tpl.subject,
        html: tpl.html,
        relatedEntityType: 'app_accounts',
        relatedEntityId: accountId,
      });
      await logAuditPg(pool, req.user, 'STAFF_ACCOUNT_PROVISIONED', 'app_accounts', accountId, primaryInstId, {
        teacher_id: teacher.id,
        email: cleanEmail,
        email_status: emailResult.status,
      });
      res.json({
        ok: emailResult.status === 'sent',
        account_id: accountId,
        email: cleanEmail,
        account_status: accountStatus,
        activation_url: activationUrl,
        email_result: emailResult,
        mode: d.mode,
      });
    })
  );
}
