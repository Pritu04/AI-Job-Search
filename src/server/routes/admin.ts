import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { getDb, toBool } from '../db/database.ts';
import { recordAuditLog, requireAuth, requireRole, type AuthRequest } from '../middleware/auth.ts';
import {
  runAllEnabledJobCollectors,
  runJobCollectionForSource,
  validateExternalUrlSafe,
} from '../services/jobCollectorService.ts';

const router = express.Router();

router.use(requireAuth, requireRole('SUPER_ADMIN'));

router.get('/analytics', async (_req: AuthRequest, res) => {
  try {
    const db = getDb();
    const totalUsers = Number((await db.queryOne<{ c: number | string }>('SELECT COUNT(*) as c FROM users'))?.c ?? 0);
    const activeCandidates = Number(
      (await db.queryOne<{ c: number | string }>("SELECT COUNT(*) as c FROM users WHERE role = 'CANDIDATE' AND is_active = $1", [true]))?.c ?? 0,
    );
    const totalJobs = Number((await db.queryOne<{ c: number | string }>('SELECT COUNT(*) as c FROM jobs'))?.c ?? 0);
    const activeJobs = Number((await db.queryOne<{ c: number | string }>('SELECT COUNT(*) as c FROM jobs WHERE is_active = $1', [true]))?.c ?? 0);
    const expiredJobs = totalJobs - activeJobs;

    const jobsBySource = await db.queryAll<{ name: string; count: number | string }>(
      'SELECT source_name as name, COUNT(*) as count FROM jobs GROUP BY source_name ORDER BY count DESC',
    );
    const jobsByState = await db.queryAll<{ state: string; count: number | string }>(
      'SELECT state, COUNT(*) as count FROM jobs GROUP BY state ORDER BY count DESC LIMIT 10',
    );
    const jobsByCategory = await db.queryAll<{ category: string; count: number | string }>(
      'SELECT category, COUNT(*) as count FROM jobs GROUP BY category',
    );

    const aiSummary = await db.queryOne<{
      total_calls: number | string;
      total_cost: number | string;
      failed_calls: number | string;
    }>(
      `SELECT COUNT(*) as total_calls,
              COALESCE(SUM(estimated_cost_usd), 0) as total_cost,
              SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) as failed_calls
       FROM ai_usage_logs`,
    );

    const recentRuns = await db.queryAll<Record<string, unknown>>(
      `SELECT r.*, s.name as source_name
       FROM job_search_runs r
       JOIN job_sources s ON s.id = r.source_id
       ORDER BY r.started_at DESC
       LIMIT 25`,
    );

    const aiLogs = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM ai_usage_logs ORDER BY created_at DESC LIMIT 30',
    );

    const auditLogs = await db.queryAll<Record<string, unknown>>(
      'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 30',
    );

    res.json({
      kpis: {
        totalUsers,
        activeCandidates,
        totalJobs,
        activeJobs,
        expiredJobs,
        aiTotalCalls: Number(aiSummary?.total_calls ?? 0),
        aiTotalCostUsd: Number(Number(aiSummary?.total_cost ?? 0).toFixed(4)),
        aiFailedCalls: Number(aiSummary?.failed_calls ?? 0),
      },
      jobsBySource: jobsBySource.map((r) => ({ name: r.name, count: Number(r.count) })),
      jobsByState: jobsByState.map((r) => ({ state: r.state, count: Number(r.count) })),
      jobsByCategory: jobsByCategory.map((r) => ({ category: r.category, count: Number(r.count) })),
      recentRuns,
      aiLogs,
      auditLogs,
    });
  } catch (error) {
    console.error('[Admin] analytics error:', error);
    res.status(500).json({ error: 'Failed to load admin analytics' });
  }
});

router.get('/users', async (_req: AuthRequest, res) => {
  const db = getDb();
  const rows = await db.queryAll<Record<string, unknown>>(
    'SELECT id, email, full_name, role, is_active, ai_consent_given, created_at FROM users ORDER BY created_at DESC',
  );
  res.json({
    users: rows.map((u) => ({
      id: String(u.id),
      email: String(u.email),
      fullName: String(u.full_name),
      role: String(u.role),
      isActive: toBool(u.is_active),
      aiConsentGiven: toBool(u.ai_consent_given),
      createdAt: String(u.created_at),
    })),
  });
});

router.patch('/users/:id', async (req: AuthRequest, res) => {
  const schema = z.object({
    isActive: z.boolean().optional(),
    role: z.enum(['CANDIDATE', 'SUPER_ADMIN']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user update' });
    return;
  }
  const db = getDb();
  const target = await db.queryOne<{ id: string; is_active: unknown; role: string }>(
    'SELECT id, is_active, role FROM users WHERE id = $1',
    [req.params.id],
  );
  if (!target) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (target.id === req.authUser!.id && parsed.data.isActive === false) {
    res.status(400).json({ error: 'Cannot deactivate your own Super Admin account' });
    return;
  }
  await db.execute('UPDATE users SET is_active = $1, role = $2, updated_at = $3 WHERE id = $4', [
    parsed.data.isActive ?? toBool(target.is_active),
    parsed.data.role ?? target.role,
    new Date().toISOString(),
    target.id,
  ]);
  await recordAuditLog(req.authUser!.id, 'ADMIN_UPDATE_USER', 'user', target.id, parsed.data, req.ip);
  res.json({ ok: true });
});

router.get('/sources', async (_req: AuthRequest, res) => {
  const db = getDb();
  const rows = await db.queryAll<Record<string, unknown>>('SELECT * FROM job_sources ORDER BY name ASC');
  res.json({
    sources: rows.map((s) => ({
      id: String(s.id),
      name: String(s.name),
      connectorType: String(s.connector_type),
      baseUrl: String(s.base_url),
      isEnabled: toBool(s.is_enabled),
      scheduleCron: String(s.schedule_cron),
      requiresApiKey: toBool(s.requires_api_key),
      hasCredentials:
        s.connector_type === 'ADZUNA_IN'
          ? Boolean(process.env.ADZUNA_APP_ID && process.env.ADZUNA_APP_KEY)
          : s.connector_type === 'JOOBLE_IN'
            ? Boolean(process.env.JOOBLE_API_KEY)
            : true,
      lastRunAt: s.last_run_at ? String(s.last_run_at) : null,
      lastStatus: s.last_status ? String(s.last_status) : null,
      totalJobsCollected: Number(s.total_jobs_collected ?? 0),
    })),
  });
});

router.post('/sources', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(100),
      baseUrl: z.string().url(),
      scheduleCron: z.string().trim().default('0 */6 * * *'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid RSS feed source' });
      return;
    }
    validateExternalUrlSafe(parsed.data.baseUrl);
    const db = getDb();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO job_sources (id, name, connector_type, base_url, is_enabled, schedule_cron, requires_api_key, created_at, updated_at)
       VALUES ($1, $2, 'RSS_FEED', $3, $4, $5, $6, $7, $8)`,
      [id, parsed.data.name, parsed.data.baseUrl, true, parsed.data.scheduleCron, false, now, now],
    );
    await recordAuditLog(req.authUser!.id, 'ADMIN_ADD_SOURCE', 'job_source', id, parsed.data, req.ip);
    res.status(201).json({ id, ok: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid source URL' });
  }
});

router.patch('/sources/:id', async (req: AuthRequest, res) => {
  const schema = z.object({ isEnabled: z.boolean() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'isEnabled boolean required' });
    return;
  }
  const db = getDb();
  await db.execute('UPDATE job_sources SET is_enabled = $1, updated_at = $2 WHERE id = $3', [
    parsed.data.isEnabled,
    new Date().toISOString(),
    req.params.id,
  ]);
  res.json({ ok: true });
});

router.post('/sources/:id/run', async (req: AuthRequest, res) => {
  try {
    const result = await runJobCollectionForSource(req.params.id);
    await recordAuditLog(req.authUser!.id, 'ADMIN_RUN_SOURCE', 'job_source', req.params.id, result, req.ip);
    res.json({ result });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Run failed' });
  }
});

router.post('/sources/run-all', async (req: AuthRequest, res) => {
  const results = await runAllEnabledJobCollectors();
  await recordAuditLog(req.authUser!.id, 'ADMIN_RUN_ALL_SOURCES', 'job_source', null, { results }, req.ip);
  res.json({ results });
});

router.patch('/jobs/:id/status', async (req: AuthRequest, res) => {
  const schema = z.object({ isActive: z.boolean() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'isActive required' });
    return;
  }
  const db = getDb();
  await db.execute('UPDATE jobs SET is_active = $1, updated_at = $2 WHERE id = $3', [
    parsed.data.isActive,
    new Date().toISOString(),
    req.params.id,
  ]);
  res.json({ ok: true });
});

router.post('/notifications/broadcast', async (req: AuthRequest, res) => {
  const schema = z.object({
    title: z.string().trim().min(3).max(140),
    message: z.string().trim().min(5).max(1000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Title and message are required' });
    return;
  }
  const db = getDb();
  const candidates = await db.queryAll<{ id: string }>(
    "SELECT id FROM users WHERE role = 'CANDIDATE' AND is_active = $1",
    [true],
  );
  const now = new Date().toISOString();
  for (const c of candidates) {
    await db.execute(
      `INSERT INTO notifications (id, user_id, type, title, message, is_read, created_at)
       VALUES ($1, $2, 'SYSTEM', $3, $4, $5, $6)`,
      [crypto.randomUUID(), c.id, parsed.data.title, parsed.data.message, false, now],
    );
  }
  await recordAuditLog(req.authUser!.id, 'ADMIN_BROADCAST', 'notification', null, { count: candidates.length }, req.ip);
  res.json({ ok: true, sentTo: candidates.length });
});

router.get('/settings', async (_req: AuthRequest, res) => {
  const db = getDb();
  const rows = await db.queryAll<{ key: string; value: string }>('SELECT key, value FROM system_settings');
  const settings: Record<string, string> = {};
  for (const r of rows) settings[r.key] = r.value;
  res.json({ settings });
});

router.put('/settings', async (req: AuthRequest, res) => {
  const schema = z.record(z.string(), z.string());
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings map' });
    return;
  }
  const db = getDb();
  const now = new Date().toISOString();
  for (const [k, v] of Object.entries(parsed.data)) {
    const existing = await db.queryOne<{ key: string }>('SELECT key FROM system_settings WHERE key = $1', [k]);
    if (existing) {
      await db.execute('UPDATE system_settings SET value = $1, updated_at = $2 WHERE key = $3', [v, now, k]);
    } else {
      await db.execute('INSERT INTO system_settings (key, value, updated_at) VALUES ($1, $2, $3)', [k, v, now]);
    }
  }
  await recordAuditLog(req.authUser!.id, 'ADMIN_UPDATE_SETTINGS', 'system_settings', null, parsed.data, req.ip);
  res.json({ ok: true });
});

export default router;
