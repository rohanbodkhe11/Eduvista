import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { apiApp } from './server/app.js';
import { isPgConfigured } from './server/pg.js';
import { requirePool } from './server/db-service.js';
import { ensureStandardCourses } from './server/courses-seed.js';
import { ensureMhtCet2026PcmBankImported } from './server/mhtcet-pcm-2026-importer.js';
import { ensureMhtCet2026PcbBankImported } from './server/mhtcet-pcb-2026-importer.js';
import { ensurePerformanceIndexes } from './server/perf-indexes.js';
import { sanitizePgError } from './server/pg.js';

const PORT = Number(process.env.PORT || 3000);
const app = express();

app.set('trust proxy', 1);

process.on('unhandledRejection', (reason) => {
  console.warn('[EduVista Server] Unhandled promise rejection:', sanitizePgError(reason));
});

// Mount all EduVista API routes (shared identically with Vercel /api/index.ts)
app.use(apiApp);

async function runDeferredStartupTasks() {
  if (!isPgConfigured()) return;
  const pool = requirePool();

  try {
    await pool.query(
      `UPDATE platform_settings
       SET app_name = 'EduVista',
           brand_tagline = 'Learn • Practice • Excel',
           primary_color = '#2563EB',
           updated_at = now()
       WHERE app_name IN ('Coaching ERP + LMS', '') OR brand_tagline LIKE 'Centralized Multi-Institute%'`
    );
    await ensureStandardCourses(pool, { onlyIfEmpty: true });
  } catch {
    // ignore if tables are not yet initialized
  }

  await ensurePerformanceIndexes(pool).catch((err) => {
    console.warn('[EduVista Perf] Index bootstrap skipped:', sanitizePgError(err));
  });
  await ensureMhtCet2026PcmBankImported(pool).catch((err) => {
    console.warn('[EduVista PCM Bank] Startup auto-import skipped:', sanitizePgError(err));
  });
  await ensureMhtCet2026PcbBankImported(pool).catch((err) => {
    console.warn('[EduVista PCB Bank] Startup auto-import skipped:', sanitizePgError(err));
  });
}

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), {
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(express.static(distPath, { maxAge: '1h', index: false }));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`EduVista – Coaching ERP + LMS running on http://localhost:${PORT} (pg_configured: ${isPgConfigured()})`);
    const timer = setTimeout(() => {
      void runDeferredStartupTasks().catch((err) => {
        console.warn('[EduVista Server] Deferred startup skipped:', sanitizePgError(err));
      });
    }, 1500);
    timer.unref();
  });

  server.on('error', (err) => {
    console.error('[EduVista Server] Listen error:', sanitizePgError(err));
  });
}

startServer().catch((err) => {
  console.error('[EduVista Server] Failed to start:', sanitizePgError(err));
  process.exitCode = 1;
});

