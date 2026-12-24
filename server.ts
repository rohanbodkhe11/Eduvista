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

const PORT = Number(process.env.PORT || 3000);
const app = express();

app.set('trust proxy', 1);

// Mount all EduVista API routes (shared identically with Vercel /api/index.ts)
app.use(apiApp);

async function startServer() {
  if (isPgConfigured()) {
    try {
      const pool = requirePool();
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
  }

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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EduVista – Coaching ERP + LMS running on http://localhost:${PORT} (pg_configured: ${isPgConfigured()})`);
    if (isPgConfigured()) {
      const pool = requirePool();
      void ensurePerformanceIndexes(pool);
      void ensureMhtCet2026PcmBankImported(pool).catch((err) => {
        console.warn('[EduVista PCM Bank] Startup auto-import skipped:', err instanceof Error ? err.message : err);
      });
      void ensureMhtCet2026PcbBankImported(pool).catch((err) => {
        console.warn('[EduVista PCB Bank] Startup auto-import skipped:', err instanceof Error ? err.message : err);
      });
    }
  });
}

startServer();
