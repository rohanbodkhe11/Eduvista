import pg from 'pg';

const { Pool } = pg;

declare global {
  // eslint-disable-next-line no-var
  var __eduvistaPgPool: pg.Pool | undefined;
  // eslint-disable-next-line no-var
  var __eduvistaPgPoolKey: string | undefined;
}

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

function normalizeDbUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let url = raw.trim();
  if ((url.startsWith('"') && url.endsWith('"')) || (url.startsWith("'") && url.endsWith("'"))) {
    url = url.slice(1, -1).trim();
  }
  return url || null;
}

export function getPoolConnectionString(): string | null {
  const candidates = [
    process.env.SUPABASE_DB_URL,
    process.env.POSTGRES_URL,
    process.env.DATABASE_URL,
  ];
  for (const raw of candidates) {
    const url = normalizeDbUrl(raw);
    if (!url) continue;
    if (url.includes('[YOUR-PASSWORD]') || url.includes('[PROJECT-REF]')) continue;
    if (!url.startsWith('postgres://') && !url.startsWith('postgresql://')) continue;
    return url;
  }
  return null;
}

export function getPoolConfigError(): string {
  const raw = normalizeDbUrl(
    process.env.SUPABASE_DB_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL
  );
  if (!raw) {
    return 'SUPABASE_DB_URL is not configured on the server.';
  }
  if (raw.includes('[YOUR-PASSWORD]') || raw.includes('[PROJECT-REF]')) {
    return 'SUPABASE_DB_URL still contains placeholder text ([YOUR-PASSWORD] or [PROJECT-REF]).';
  }
  if (!raw.startsWith('postgres://') && !raw.startsWith('postgresql://')) {
    return 'SUPABASE_DB_URL must start with postgresql:// or postgres://.';
  }
  return 'Database connection could not be initialized.';
}

export function isPgConfigured(): boolean {
  return getPoolConnectionString() !== null;
}

export function getConnectionMode(): 'transaction_pooler' | 'session_pooler' | 'direct' | 'unknown' | 'unconfigured' {
  const url = getPoolConnectionString();
  if (!url) return 'unconfigured';
  try {
    const parsed = new URL(url);
    const isPoolerHost = parsed.hostname.endsWith('.pooler.supabase.com');
    const port = parsed.port || '5432';
    if (port === '6543') return 'transaction_pooler';
    if (isPoolerHost && port === '5432') return 'session_pooler';
    if (!isPoolerHost) return 'direct';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export function sanitizePgError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Database connection error';
  // Strip any accidental credentials or connection URLs from error text
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[redacted-db-url]')
    .replace(/password=[^\s&;'"]+/gi, 'password=[redacted]');
}

export function getPgPool(): pg.Pool | null {
  const connString = getPoolConnectionString();
  if (!connString) return null;

  // Reuse existing pool across warm Vercel serverless invocations unless env rotated
  if (globalThis.__eduvistaPgPool && globalThis.__eduvistaPgPoolKey === connString) {
    return globalThis.__eduvistaPgPool;
  }

  // Close previous pool if connection string changed
  if (globalThis.__eduvistaPgPool) {
    globalThis.__eduvistaPgPool.end().catch(() => {});
    globalThis.__eduvistaPgPool = undefined;
  }

  const caCert = process.env.SUPABASE_DB_CA_CERT?.replace(/\\n/g, '\n');
  const sslConfig: pg.ConnectionConfig['ssl'] = caCert
    ? { ca: caCert, rejectUnauthorized: true }
    : { rejectUnauthorized: false };

  const pool = new Pool({
    connectionString: connString,
    ssl: sslConfig,
    max: isServerless ? 3 : 12,
    min: isServerless ? 0 : 2,
    idleTimeoutMillis: isServerless ? 10000 : 60000,
    connectionTimeoutMillis: 10000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
    allowExitOnIdle: isServerless,
    statement_timeout: 15000,
  });

  pool.on('error', (err) => {
    console.error('[EduVista DB Pool Error]', sanitizePgError(err));
  });

  globalThis.__eduvistaPgPool = pool;
  globalThis.__eduvistaPgPoolKey = connString;
  return pool;
}

export async function testPgConnection(): Promise<{
  ok: boolean;
  tableCount: number;
  poolMode: string;
  latencyMs?: number;
  error?: string;
}> {
  const poolMode = getConnectionMode();
  const p = getPgPool();
  if (!p) {
    return {
      ok: false,
      tableCount: 0,
      poolMode,
      error: 'SUPABASE_DB_URL is not configured on the server.',
    };
  }
  const start = Date.now();
  try {
    const res = await p.query(
      "SELECT count(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public'"
    );
    return {
      ok: true,
      tableCount: res.rows[0]?.cnt ?? 0,
      poolMode,
      latencyMs: Date.now() - start,
    };
  } catch (err) {
    return {
      ok: false,
      tableCount: 0,
      poolMode,
      latencyMs: Date.now() - start,
      error: sanitizePgError(err),
    };
  }
}
