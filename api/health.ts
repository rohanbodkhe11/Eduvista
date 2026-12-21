import type { IncomingMessage, ServerResponse } from 'http';
import { getConnectionMode, isPgConfigured, testPgConnection } from '../server/pg.js';
import { isSupabaseAuthConfiguredServer } from '../server/db-service.js';

export default async function handler(_req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');

  const configured = isPgConfigured();
  const status = configured
    ? await testPgConnection()
    : {
        ok: false,
        tableCount: 0,
        poolMode: getConnectionMode(),
        error: 'SUPABASE_DB_URL is not configured on the server.',
      };

  const body = {
    status: status.ok ? 'ok' : 'error',
    runtime: process.env.VERCEL ? 'vercel-serverless' : 'node-server',
    database: {
      configured,
      connected: status.ok,
      table_count: status.tableCount,
      pool_mode: status.poolMode,
      latency_ms: status.latencyMs ?? null,
      error: status.ok ? undefined : status.error,
    },
    auth: {
      supabase_auth_configured: isSupabaseAuthConfiguredServer(),
      pg_session_auth_enabled: status.ok,
    },
    timestamp: new Date().toISOString(),
  };

  res.statusCode = status.ok ? 200 : 503;
  res.end(JSON.stringify(body));
}
