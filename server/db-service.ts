import crypto from 'crypto';
import type { Pool } from 'pg';
import { createClient } from '@supabase/supabase-js';
import { getPgPool } from './pg.js';
import type { AppRole, AuthUser } from '../src/types/erp.js';

export function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { salt: actualSalt, hash };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const computed = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function requirePool(): Pool {
  const p = getPgPool();
  if (!p) {
    const err = new Error('Supabase PostgreSQL is not configured. Set SUPABASE_DB_URL in your server environment variables.');
    (err as Error & { status?: number }).status = 503;
    throw err;
  }
  return p;
}

export function getSupabasePublicConfig(): { url: string; key: string } | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const key = (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (
    !url ||
    !key ||
    url.includes('your-project-ref') ||
    key.includes('your-supabase-anon') ||
    key.includes('your-supabase-publishable')
  ) {
    return null;
  }
  return { url, key };
}

export function isSupabaseAuthConfiguredServer(): boolean {
  return getSupabasePublicConfig() !== null;
}

/**
 * Verifies a Supabase Auth JWT server-side using the public project key
 * (never requires the service-role key) and loads authoritative role and
 * institute memberships strictly from PostgreSQL.
 */
export async function resolveSupabaseJwtUser(pool: Pool, jwt: string): Promise<AuthUser | null> {
  const cfg = getSupabasePublicConfig();
  if (!cfg) return null;

  // Quick structural check before calling Supabase Auth verification endpoint
  if (jwt.split('.').length !== 3) return null;

  try {
    const client = createClient(cfg.url, cfg.key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client.auth.getUser(jwt);
    if (error || !data?.user?.id) return null;

    const uid = data.user.id;
    const [profRes, roleRes, memRes, stuRes, tchRes] = await Promise.all([
      pool.query('SELECT full_name, email, phone, status FROM profiles WHERE id = $1 LIMIT 1', [uid]),
      pool.query('SELECT role FROM user_roles WHERE user_id = $1 ORDER BY is_primary DESC LIMIT 1', [uid]),
      pool.query('SELECT institute_id FROM institute_memberships WHERE user_id = $1 AND is_active = true', [uid]),
      pool.query('SELECT id FROM students WHERE user_id = $1 LIMIT 1', [uid]),
      pool.query('SELECT id FROM teachers WHERE user_id = $1 LIMIT 1', [uid]),
    ]);

    const prof = profRes.rows[0];
    if (prof?.status && prof.status !== 'active') {
      const err = new Error('Account has been deactivated. Contact your administrator.');
      (err as Error & { status?: number }).status = 403;
      throw err;
    }

    const userEmail = (prof?.email || data.user.email || '').toLowerCase();
    if (userEmail) {
      const accCheck = await pool
        .query(`SELECT account_status, status FROM public.app_accounts WHERE email = $1 OR supabase_auth_id = $2 LIMIT 1`, [userEmail, uid])
        .catch(() => ({ rows: [] }));
      if (accCheck.rows[0]?.account_status === 'revoked') {
        const err = new Error('This account has been revoked by an administrator. Access is blocked.');
        (err as Error & { status?: number }).status = 403;
        throw err;
      }
    }

    const role = (roleRes.rows[0]?.role as AppRole | undefined) || 'student';
    const instituteIds = memRes.rows.map((r) => String(r.institute_id));

    return {
      id: uid,
      email: prof?.email || data.user.email || '',
      full_name: prof?.full_name || data.user.user_metadata?.full_name || data.user.email || 'User',
      phone: prof?.phone || undefined,
      role,
      status: prof?.status || 'active',
      institute_ids: instituteIds,
      teacher_id: tchRes.rows[0]?.id ?? null,
      student_id: stuRes.rows[0]?.id ?? null,
    };
  } catch (err) {
    if ((err as { status?: number })?.status === 403) throw err;
    return null;
  }
}

export async function getCurrentAcademicYearId(pool: Pool): Promise<string> {
  const existing = await pool.query('SELECT id FROM academic_years WHERE is_current = true ORDER BY start_date DESC LIMIT 1');
  if (existing.rows[0]?.id) return existing.rows[0].id;
  const fallback = await pool.query(
    `INSERT INTO academic_years (label, start_date, end_date, is_current)
     VALUES ('2026-27', '2026-06-01', '2027-05-31', true)
     ON CONFLICT (label) DO UPDATE SET is_current = true
     RETURNING id`
  );
  return fallback.rows[0].id;
}

export async function logAuditPg(
  pool: Pool,
  actor: { id?: string | null; role?: string | null } | undefined,
  action: string,
  entityType: string,
  entityId?: string | null,
  instituteId?: string | null,
  metadata: Record<string, unknown> = {}
) {
  try {
    await pool.query(
      `INSERT INTO audit_logs (actor_role, institute_id, action, entity_type, entity_id, metadata)
       VALUES ($1::app_role, $2, $3, $4, $5, $6::jsonb)`,
      [
        actor?.role && ['superadmin', 'owner', 'teacher', 'student'].includes(actor.role) ? actor.role : null,
        instituteId || null,
        action,
        entityType,
        entityId || null,
        JSON.stringify({ ...metadata, actor_account_id: actor?.id ?? null }),
      ]
    );
  } catch {
    // Audit write must never crash primary transaction if optional FK fails
  }
}
