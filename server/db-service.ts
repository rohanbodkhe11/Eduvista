import crypto from 'crypto';
import type { Pool } from 'pg';
import { getPgPool } from './pg.js';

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
    const err = new Error('Supabase PostgreSQL is not configured. Add SUPABASE_DB_URL in Settings → Secrets.');
    (err as Error & { status?: number }).status = 503;
    throw err;
  }
  return p;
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
