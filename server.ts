import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { createServer as createViteServer } from 'vite';
import { getDb } from './src/server/db/database.ts';
import { ensureSeedData } from './src/server/db/seed.ts';
import adminRoutes from './src/server/routes/admin.ts';
import applicationRoutes from './src/server/routes/applications.ts';
import authRoutes from './src/server/routes/auth.ts';
import candidateRoutes from './src/server/routes/candidate.ts';
import jobRoutes from './src/server/routes/jobs.ts';
import resumeRoutes from './src/server/routes/resumes.ts';
import studioRoutes from './src/server/routes/studio.ts';
import { runAllEnabledJobCollectors } from './src/server/services/jobCollectorService.ts';

async function bootstrapServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const port = Number(process.env.PORT || 3000);

  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: false,
      frameguard: false,
    }),
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 400,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use('/api', apiLimiter);

  // Initialize DB schema and default authorized Indian job connectors
  const db = getDb();
  await db.initSchema();
  await ensureSeedData();

  app.get('/api/health', async (_req, res) => {
    try {
      const dbOk = await db.healthCheck();
      res.json({
        status: 'ok',
        database: db.dialect,
        dbConnected: dbOk,
        aiProvider:
          process.env.AI_PROVIDER?.toLowerCase() === 'openai' && process.env.OPENAI_API_KEY
            ? 'openai'
            : process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
              ? 'gemini'
              : 'unconfigured',
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(503).json({
        status: 'degraded',
        error: error instanceof Error ? error.message : 'Database check failed',
      });
    }
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/candidate', candidateRoutes);
  app.use('/api/resumes', resumeRoutes);
  app.use('/api/jobs', jobRoutes);
  app.use('/api/studio', studioRoutes);
  app.use('/api/applications', applicationRoutes);
  app.use('/api/admin', adminRoutes);

  // Mount Vite middleware in development or static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(process.env.DISABLE_HMR !== 'true' ? { ws: { server: httpServer } } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`[AI JobSearch India] Server running on http://0.0.0.0:${port}`);

    // Initial background sync if jobs table is empty so real jobs are ready for users
    setTimeout(async () => {
      try {
        const countRow = await db.queryOne<{ c: number | string }>('SELECT COUNT(*) as c FROM jobs');
        if (Number(countRow?.c ?? 0) === 0) {
          console.log('[JobCollector] Initial India/Remote job sync starting...');
          const results = await runAllEnabledJobCollectors();
          console.log('[JobCollector] Initial sync complete:', results);
        }
      } catch (err) {
        console.error('[JobCollector] Initial sync warning:', err);
      }
    }, 1500);
  });
}

bootstrapServer().catch((err) => {
  console.error('[Server] Startup failed:', err);
  process.exit(1);
});
