import pg from 'pg';

const { Pool } = pg;

let pool: pg.Pool | null = null;

export function isPgConfigured(): boolean {
  const url = process.env.SUPABASE_DB_URL;
  return Boolean(url && !url.includes('[YOUR-PASSWORD]') && url.startsWith('postgres'));
}

export function getPgPool(): pg.Pool | null {
  if (!isPgConfigured()) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.SUPABASE_DB_URL,
      ssl: { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
  }
  return pool;
}

export async function testPgConnection(): Promise<{ ok: boolean; tableCount: number; error?: string }> {
  const p = getPgPool();
  if (!p) return { ok: false, tableCount: 0, error: 'SUPABASE_DB_URL not set' };
  try {
    const res = await p.query(
      "SELECT count(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public'"
    );
    return { ok: true, tableCount: res.rows[0]?.cnt ?? 0 };
  } catch (err) {
    return { ok: false, tableCount: 0, error: err instanceof Error ? err.message : 'Connection failed' };
  }
}
