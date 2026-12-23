import { Resend } from 'resend';
import type { Pool } from 'pg';
import { ensureUpgradeSchema } from './upgrade-schema.js';

export type EmailTemplateType =
  | 'student_welcome'
  | 'staff_welcome'
  | 'payment_confirmation'
  | 'fee_reminder'
  | 'password_reset'
  | 'admission_confirmation'
  | 'test_email';

export interface EmailConfig {
  configured: boolean;
  provider: 'resend';
  from: string;
  appBaseUrl: string;
  testMode: boolean;
  testRecipients: string[];
  dailySoftLimit: number;
  monthlySoftLimit: number;
}

export function getEmailConfig(): EmailConfig {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const from = (
    process.env.EMAIL_FROM ||
    process.env.NOTIFICATION_FROM_EMAIL ||
    'EduVista <onboarding@resend.dev>'
  ).trim();
  const appBaseUrl = (process.env.APP_BASE_URL || process.env.APP_URL || 'https://eduvista1.vercel.app')
    .trim()
    .replace(/\/+$/, '');
  const rawAllowed = (process.env.EMAIL_TEST_RECIPIENTS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const testMode = from.toLowerCase().includes('onboarding@resend.dev');

  return {
    configured: Boolean(apiKey),
    provider: 'resend',
    from,
    appBaseUrl,
    testMode,
    testRecipients: rawAllowed,
    dailySoftLimit: 100,
    monthlySoftLimit: 3000,
  };
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(url: string): string {
  const trimmed = String(url || '').trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return escapeHtml(trimmed);
  return '#';
}

function formatInrText(amount: number): string {
  const val = Number.isFinite(amount) ? amount : 0;
  return `₹${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface InstituteBrandInfo {
  id?: string | null;
  name: string;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
}

function wrapEmailLayout(params: {
  institute: InstituteBrandInfo;
  preheader: string;
  heading: string;
  badgeText?: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}): string {
  const instName = escapeHtml(params.institute.name || 'EduVista');
  const contact = [
    params.institute.address ? escapeHtml(params.institute.address) : '',
    params.institute.phone ? `Phone: ${escapeHtml(params.institute.phone)}` : '',
    params.institute.email ? `Email: ${escapeHtml(params.institute.email)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const ctaHtml =
    params.ctaLabel && params.ctaUrl
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 18px 0;">
           <tr>
             <td align="center" bgcolor="#2563EB" style="border-radius:8px;">
               <a href="${safeHref(params.ctaUrl)}" target="_blank" rel="noopener noreferrer"
                  style="display:inline-block;padding:13px 26px;font-family:Inter,Arial,sans-serif;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">
                 ${escapeHtml(params.ctaLabel)}
               </a>
             </td>
           </tr>
         </table>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(params.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F7FC;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#101B3D;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(params.preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F5F7FC;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E2E8F0;box-shadow:0 8px 24px rgba(16,27,61,0.06);">
          <tr>
            <td style="background:linear-gradient(135deg,#101B3D 0%,#2563EB 70%,#7C3AED 100%);padding:26px 28px;border-bottom:3px solid #F5B942;">
              <div style="font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#F5B942;">EduVista · Learn • Practice • Excel</div>
              <div style="margin-top:6px;font-size:21px;font-weight:800;color:#FFFFFF;line-height:1.25;">${instName}</div>
              ${params.badgeText ? `<div style="display:inline-block;margin-top:10px;padding:4px 10px;border-radius:999px;background-color:rgba(255,255,255,0.16);font-size:11px;font-weight:600;color:#FFFFFF;">${escapeHtml(params.badgeText)}</div>` : ''}
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 20px 28px;">
              <h1 style="margin:0 0 14px 0;font-size:19px;font-weight:800;color:#101B3D;line-height:1.3;">${escapeHtml(params.heading)}</h1>
              <div style="font-size:14px;line-height:1.65;color:#334155;">
                ${params.bodyHtml}
              </div>
              ${ctaHtml}
              ${params.footerNote ? `<p style="margin:14px 0 0 0;font-size:12px;line-height:1.55;color:#64748B;">${escapeHtml(params.footerNote)}</p>` : ''}
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFC;border-top:1px solid #E2E8F0;padding:18px 28px;font-size:12px;line-height:1.55;color:#64748B;">
              <div style="font-weight:700;color:#101B3D;">${instName}</div>
              ${contact ? `<div style="margin-top:3px;">${contact}</div>` : ''}
              <div style="margin-top:8px;font-size:11px;color:#94A3B8;">This is an automated message from EduVista Coaching ERP + LMS. For security, passwords are never sent by email.</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function detailsTable(rows: Array<[string, string | null | undefined]>): string {
  const filtered = rows.filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
  if (!filtered.length) return '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0;border:1px solid #E2E8F0;border-radius:10px;overflow:hidden;">
    ${filtered
      .map(
        ([k, v], i) => `<tr>
          <td style="padding:9px 14px;font-size:12.5px;color:#64748B;background-color:${i % 2 === 0 ? '#F8FAFC' : '#FFFFFF'};border-bottom:${i === filtered.length - 1 ? 'none' : '1px solid #E2E8F0'};width:42%;">${escapeHtml(k)}</td>
          <td style="padding:9px 14px;font-size:12.5px;font-weight:700;color:#101B3D;background-color:${i % 2 === 0 ? '#F8FAFC' : '#FFFFFF'};border-bottom:${i === filtered.length - 1 ? 'none' : '1px solid #E2E8F0'};">${escapeHtml(v)}</td>
        </tr>`
      )
      .join('')}
  </table>`;
}

// ---------------------------------------------------------------------------
// 6 PROFESSIONAL HTML EMAIL TEMPLATES
// ---------------------------------------------------------------------------
export function buildStudentWelcomeEmail(p: {
  institute: InstituteBrandInfo;
  studentName: string;
  studentCode: string;
  admissionNumber: string;
  courseName?: string;
  batchName?: string;
  academicYear?: string;
  examPreferences?: string[];
  loginEmail: string;
  activationUrl: string;
}) {
  const subject = `Welcome to ${p.institute.name} – Your Student Account Details`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;">Dear <strong>${escapeHtml(p.studentName)}</strong>,</p>
    <p style="margin:0 0 12px 0;">Congratulations! Your admission at <strong>${escapeHtml(p.institute.name)}</strong> is confirmed and your EduVista Student Portal account is ready for activation.</p>
    ${detailsTable([
      ['Student ID', p.studentCode],
      ['Admission Number', p.admissionNumber],
      ['Login Email', p.loginEmail],
      ['Course', p.courseName],
      ['Batch', p.batchName],
      ['Academic Year', p.academicYear],
      ['Competitive Exams', p.examPreferences?.length ? p.examPreferences.join(', ') : undefined],
    ])}
    <p style="margin:12px 0 0 0;">Click the button below to securely set your own password and activate your student dashboard. This one-time link expires in <strong>48 hours</strong>.</p>
  `;
  return {
    subject,
    html: wrapEmailLayout({
      institute: p.institute,
      preheader: `Activate your student portal account at ${p.institute.name}`,
      heading: 'Welcome to Your Student Portal',
      badgeText: 'Student Account Created',
      bodyHtml,
      ctaLabel: 'Activate Your Account',
      ctaUrl: p.activationUrl,
      footerNote: 'If you did not expect this admission email, please contact your institute office immediately.',
    }),
  };
}

export function buildAdmissionConfirmationEmail(p: {
  institute: InstituteBrandInfo;
  studentName: string;
  studentCode: string;
  admissionNumber: string;
  courseName?: string;
  batchName?: string;
  academicYear?: string;
  totalPayable: number;
  examPreferences?: string[];
  activationUrl?: string;
}) {
  const subject = `Admission Confirmation – ${p.institute.name} (${p.admissionNumber})`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;">Dear <strong>${escapeHtml(p.studentName)}</strong>,</p>
    <p style="margin:0 0 12px 0;">We are pleased to confirm your enrollment at <strong>${escapeHtml(p.institute.name)}</strong>. Please retain these details for future reference.</p>
    ${detailsTable([
      ['Admission Number', p.admissionNumber],
      ['Student ID', p.studentCode],
      ['Course', p.courseName],
      ['Batch', p.batchName],
      ['Academic Year', p.academicYear],
      ['Target Exams', p.examPreferences?.length ? p.examPreferences.join(', ') : undefined],
      ['Net Payable Fee', formatInrText(p.totalPayable)],
    ])}
  `;
  return {
    subject,
    html: wrapEmailLayout({
      institute: p.institute,
      preheader: `Admission ${p.admissionNumber} confirmed at ${p.institute.name}`,
      heading: 'Admission Confirmed',
      badgeText: `Ref: ${p.admissionNumber}`,
      bodyHtml,
      ctaLabel: p.activationUrl ? 'Activate Student Account' : undefined,
      ctaUrl: p.activationUrl,
      footerNote: 'Official fee receipts are automatically emailed after every verified Razorpay or Cash payment.',
    }),
  };
}

export function buildStaffWelcomeEmail(p: {
  institute: InstituteBrandInfo;
  staffName: string;
  employeeCode: string;
  designation?: string;
  department?: string;
  assignedInstitutes?: string[];
  loginEmail: string;
  activationUrl: string;
}) {
  const subject = `Welcome to ${p.institute.name} – Staff Account Created`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;">Dear <strong>${escapeHtml(p.staffName)}</strong>,</p>
    <p style="margin:0 0 12px 0;">Welcome to the faculty &amp; staff team at <strong>${escapeHtml(p.institute.name)}</strong>. Your EduVista account has been created and assigned to your authorized institutes.</p>
    ${detailsTable([
      ['Employee ID', p.employeeCode],
      ['Login Email', p.loginEmail],
      ['Designation', p.designation],
      ['Department', p.department],
      ['Assigned Institute(s)', p.assignedInstitutes?.length ? p.assignedInstitutes.join(', ') : p.institute.name],
    ])}
    <p style="margin:12px 0 0 0;">Set up your password using the secure single-use link below. It expires in <strong>48 hours</strong>.</p>
  `;
  return {
    subject,
    html: wrapEmailLayout({
      institute: p.institute,
      preheader: `Set up your EduVista staff account for ${p.institute.name}`,
      heading: 'Your Staff Account Is Ready',
      badgeText: 'Faculty / Staff Onboarding',
      bodyHtml,
      ctaLabel: 'Set Up Password',
      ctaUrl: p.activationUrl,
      footerNote: 'For security reasons, please never share your login credentials or activation link.',
    }),
  };
}

export function buildPaymentConfirmationEmail(p: {
  institute: InstituteBrandInfo;
  studentName: string;
  receiptNumber: string;
  amountPaid: number;
  remainingBalance: number;
  paymentMethod: string;
  paymentReference?: string | null;
  paymentDate: string;
  courseName?: string | null;
  receiptDownloadUrl?: string;
}) {
  const subject = `Fee Payment Confirmation – ${p.institute.name} (${p.receiptNumber})`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;">Dear <strong>${escapeHtml(p.studentName)}</strong>,</p>
    <p style="margin:0 0 12px 0;">Thank you! We have verified and recorded your fee payment at <strong>${escapeHtml(p.institute.name)}</strong>.</p>
    ${detailsTable([
      ['Receipt Number', p.receiptNumber],
      ['Course', p.courseName || undefined],
      ['Amount Paid', formatInrText(p.amountPaid)],
      ['Remaining Balance', formatInrText(p.remainingBalance)],
      ['Payment Method', p.paymentMethod.toUpperCase()],
      ['Reference / ID', p.paymentReference || undefined],
      ['Payment Date', p.paymentDate],
    ])}
    <p style="margin:12px 0 0 0;">${
      p.receiptDownloadUrl
        ? 'Download your official A4 PDF receipt using the secure link below (valid for 7 days). You can also download receipts anytime from your EduVista Student Portal.'
        : 'You can view and download your official A4 PDF receipt anytime from your EduVista Student Portal.'
    }</p>
  `;
  return {
    subject,
    html: wrapEmailLayout({
      institute: p.institute,
      preheader: `Payment of ${formatInrText(p.amountPaid)} received — Receipt ${p.receiptNumber}`,
      heading: 'Fee Payment Verified',
      badgeText: `Receipt ${p.receiptNumber}`,
      bodyHtml,
      ctaLabel: p.receiptDownloadUrl ? 'Download PDF Receipt' : undefined,
      ctaUrl: p.receiptDownloadUrl,
      footerNote: 'Please keep this confirmation email and PDF receipt for your academic records.',
    }),
  };
}

export function buildFeeReminderEmail(p: {
  institute: InstituteBrandInfo;
  studentName: string;
  studentCode?: string | null;
  installmentLabel: string;
  amountDue: number;
  totalOutstanding: number;
  dueDate: string;
  reminderType: 'upcoming' | 'due_today' | 'overdue' | 'manual';
  portalUrl: string;
}) {
  const statusLabel =
    p.reminderType === 'overdue'
      ? 'Overdue Fee Reminder'
      : p.reminderType === 'due_today'
      ? 'Fee Due Today'
      : p.reminderType === 'upcoming'
      ? 'Upcoming Fee Reminder'
      : 'Fee Payment Reminder';
  const subject = `Fee Payment Reminder – ${p.institute.name}`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;">Dear <strong>${escapeHtml(p.studentName)}</strong>,</p>
    <p style="margin:0 0 12px 0;">This is a friendly reminder regarding your fee payment at <strong>${escapeHtml(p.institute.name)}</strong>.</p>
    ${detailsTable([
      ['Student ID', p.studentCode || undefined],
      ['Installment', p.installmentLabel],
      ['Amount Due (Installment)', formatInrText(p.amountDue)],
      ['Total Outstanding Balance', formatInrText(p.totalOutstanding)],
      ['Due Date', p.dueDate],
    ])}
    <p style="margin:12px 0 0 0;">Please pay online via Razorpay or submit a Cash Payment Request through your EduVista Student Portal. Ignore this reminder if you have already completed payment today.</p>
  `;
  return {
    subject,
    html: wrapEmailLayout({
      institute: p.institute,
      preheader: `${statusLabel}: ${formatInrText(p.amountDue)} due ${p.dueDate}`,
      heading: statusLabel,
      badgeText: p.reminderType === 'overdue' ? 'Action Required' : 'Friendly Reminder',
      bodyHtml,
      ctaLabel: 'Open Student Fee Portal',
      ctaUrl: p.portalUrl,
      footerNote: 'For fee assistance or installment queries, please contact your institute office.',
    }),
  };
}

export function buildPasswordResetEmail(p: {
  institute: InstituteBrandInfo;
  userName: string;
  resetUrl: string;
  expiresMinutes?: number;
}) {
  const subject = `Reset Your EduVista Password – ${p.institute.name}`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;">Hello <strong>${escapeHtml(p.userName)}</strong>,</p>
    <p style="margin:0 0 12px 0;">We received a request to reset the password for your EduVista account. Click the button below to choose a new secure password.</p>
    <p style="margin:12px 0 0 0;">This single-use link expires in <strong>${p.expiresMinutes ?? 60} minutes</strong>. If you did not request a password reset, you can safely ignore this email—your existing password will remain unchanged.</p>
  `;
  return {
    subject,
    html: wrapEmailLayout({
      institute: p.institute,
      preheader: 'Reset your EduVista password securely',
      heading: 'Password Reset Request',
      badgeText: 'Security Notice',
      bodyHtml,
      ctaLabel: 'Reset Password',
      ctaUrl: p.resetUrl,
      footerNote: 'For your protection, never forward this reset link to anyone.',
    }),
  };
}

// ---------------------------------------------------------------------------
// SEND EMAIL VIA RESEND SDK + HONEST DATABASE LOGGING
// ---------------------------------------------------------------------------
export interface SendEmailResult {
  logged_id: string | null;
  status: 'sent' | 'failed' | 'blocked_test_mode' | 'skipped';
  provider_message_id: string | null;
  error: string | null;
  test_mode: boolean;
}

export async function sendAppEmail(
  pool: Pool,
  params: {
    instituteId?: string | null;
    to: string;
    recipientName?: string | null;
    templateType: EmailTemplateType;
    subject: string;
    html: string;
    relatedEntityType?: string | null;
    relatedEntityId?: string | null;
    metadata?: Record<string, unknown>;
    existingLogId?: string | null;
  }
): Promise<SendEmailResult> {
  await ensureUpgradeSchema(pool);
  const cfg = getEmailConfig();
  const recipient = String(params.to || '').trim().toLowerCase();

  const writeLog = async (
    status: SendEmailResult['status'],
    providerMessageId: string | null,
    errorMessage: string | null
  ): Promise<string | null> => {
    try {
      if (params.existingLogId) {
        const upd = await pool.query(
          `UPDATE public.email_logs
           SET status = $1, provider_message_id = $2, error_message = $3,
               attempt_count = attempt_count + 1,
               sent_at = CASE WHEN $1 = 'sent' THEN now() ELSE sent_at END
           WHERE id = $4
           RETURNING id`,
          [status, providerMessageId, errorMessage, params.existingLogId]
        );
        return upd.rows[0]?.id ? String(upd.rows[0].id) : params.existingLogId;
      }
      const ins = await pool.query(
        `INSERT INTO public.email_logs (
           institute_id, recipient_email, recipient_name, template_type, subject,
           provider, sender_address, test_mode, status, provider_message_id, error_message,
           related_entity_type, related_entity_id, metadata, sent_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)
         RETURNING id`,
        [
          params.instituteId || null,
          recipient || 'unknown',
          params.recipientName || null,
          params.templateType,
          params.subject,
          cfg.provider,
          cfg.from,
          cfg.testMode,
          status,
          providerMessageId,
          errorMessage,
          params.relatedEntityType || null,
          params.relatedEntityId || null,
          JSON.stringify({ ...(params.metadata || {}), html_retry_safe: false }),
          status === 'sent' ? new Date().toISOString() : null,
        ]
      );
      return ins.rows[0]?.id ? String(ins.rows[0].id) : null;
    } catch {
      return null;
    }
  };

  if (!recipient || !recipient.includes('@')) {
    const id = await writeLog('skipped', null, 'Recipient email address is missing or invalid.');
    return {
      logged_id: id,
      status: 'skipped',
      provider_message_id: null,
      error: 'Recipient email address is missing or invalid.',
      test_mode: cfg.testMode,
    };
  }

  if (!cfg.configured) {
    const msg = 'RESEND_API_KEY is not configured on the server. Add it to your environment secrets to send real emails.';
    const id = await writeLog('failed', null, msg);
    return {
      logged_id: id,
      status: 'failed',
      provider_message_id: null,
      error: msg,
      test_mode: cfg.testMode,
    };
  }

  // Test-mode allowlist safeguard (only enforced when EMAIL_TEST_RECIPIENTS is explicitly configured)
  if (cfg.testMode && cfg.testRecipients.length > 0 && !cfg.testRecipients.includes(recipient)) {
    const msg = `Resend test mode safeguard: recipient ${recipient} is not in EMAIL_TEST_RECIPIENTS. Add the permitted Resend test address or verify a custom sending domain.`;
    const id = await writeLog('blocked_test_mode', null, msg);
    return {
      logged_id: id,
      status: 'blocked_test_mode',
      provider_message_id: null,
      error: msg,
      test_mode: true,
    };
  }

  try {
    const resend = new Resend((process.env.RESEND_API_KEY || '').trim());
    const response = await resend.emails.send({
      from: cfg.from,
      to: [recipient],
      subject: params.subject,
      html: params.html,
    });

    if (response.error) {
      const errText = response.error.message || 'Resend rejected the email send request.';
      const id = await writeLog('failed', null, errText);
      return {
        logged_id: id,
        status: 'failed',
        provider_message_id: null,
        error: errText,
        test_mode: cfg.testMode,
      };
    }

    const messageId = response.data?.id || null;
    const id = await writeLog('sent', messageId, null);
    return {
      logged_id: id,
      status: 'sent',
      provider_message_id: messageId,
      error: null,
      test_mode: cfg.testMode,
    };
  } catch (err) {
    const errText = err instanceof Error ? err.message : 'Unexpected Resend transport error.';
    const id = await writeLog('failed', null, errText);
    return {
      logged_id: id,
      status: 'failed',
      provider_message_id: null,
      error: errText,
      test_mode: cfg.testMode,
    };
  }
}

export async function loadInstituteBrand(pool: Pool, instituteId: string | null | undefined): Promise<InstituteBrandInfo> {
  if (!instituteId) {
    return { id: null, name: 'EduVista Coaching ERP' };
  }
  try {
    const r = await pool.query(
      `SELECT id, name, address, location, contact_phone, email FROM public.institutes WHERE id = $1 LIMIT 1`,
      [instituteId]
    );
    const row = r.rows[0];
    if (!row) return { id: instituteId, name: 'EduVista Coaching ERP' };
    return {
      id: String(row.id),
      name: String(row.name || 'EduVista Coaching ERP'),
      address: [row.address, row.location].filter(Boolean).join(', ') || null,
      phone: row.contact_phone || null,
      email: row.email || null,
    };
  } catch {
    return { id: instituteId, name: 'EduVista Coaching ERP' };
  }
}
