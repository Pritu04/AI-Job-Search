import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { getDb, toBool } from '../db/database.ts';
import {
  clearRefreshCookie,
  hashPassword,
  hashToken,
  recordAuditLog,
  REFRESH_COOKIE_NAME,
  requireAuth,
  setRefreshCookie,
  signAccessToken,
  signRefreshToken,
  verifyPassword,
  verifyRefreshToken,
  type AuthRequest,
} from '../middleware/auth.ts';
import type { UserRole } from '../../shared/types.ts';

const router = express.Router();

const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(100),
  email: z.string().trim().email('Valid email address is required').toLowerCase(),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128),
  careerGoal: z
    .enum(['FRESHER', 'STUDENT', 'EXPERIENCED', 'GOVERNMENT_ASPIRANT'])
    .optional()
    .default('FRESHER'),
  aiConsentGiven: z.boolean().refine((v) => v === true, {
    message: 'AI processing consent is required to use resume analysis and matching',
  }),
});

const loginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1),
});

const bootstrapAdminSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(10, 'Admin password must be at least 10 characters').max(128),
  bootstrapSecret: z.string().optional(),
});

async function issueSession(
  req: express.Request,
  res: express.Response,
  user: { id: string; email: string; fullName: string; role: UserRole },
) {
  const db = getDb();
  const payload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    fullName: user.fullName,
  };
  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await db.execute(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [crypto.randomUUID(), user.id, hashToken(refreshToken), expiresAt, new Date().toISOString()],
  );
  setRefreshCookie(res, refreshToken, req);
  return accessToken;
}

router.get('/bootstrap-status', async (_req, res) => {
  try {
    const db = getDb();
    const adminRow = await db.queryOne<{ count: number | string }>(
      "SELECT COUNT(*) as count FROM users WHERE role = 'SUPER_ADMIN'",
    );
    const count = Number(adminRow?.count ?? 0);
    res.json({
      hasSuperAdmin: count > 0,
      requiresSecret: Boolean(process.env.ADMIN_BOOTSTRAP_SECRET?.trim()),
    });
  } catch (error) {
    console.error('[Auth] bootstrap-status error:', error);
    res.status(500).json({ error: 'Unable to verify setup status' });
  }
});

router.post('/bootstrap-admin', async (req, res) => {
  try {
    const parsed = bootstrapAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
      return;
    }
    const db = getDb();
    const adminRow = await db.queryOne<{ count: number | string }>(
      "SELECT COUNT(*) as count FROM users WHERE role = 'SUPER_ADMIN'",
    );
    const adminCount = Number(adminRow?.count ?? 0);
    const envSecret = process.env.ADMIN_BOOTSTRAP_SECRET?.trim();

    if (adminCount > 0) {
      res.status(403).json({ error: 'Super Admin account already claimed. Please sign in.' });
      return;
    }
    if (envSecret && parsed.data.bootstrapSecret !== envSecret) {
      res.status(403).json({ error: 'Invalid admin setup passcode.' });
      return;
    }

    const existingUser = await db.queryOne<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [parsed.data.email],
    );
    if (existingUser) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO users (id, email, password_hash, full_name, role, is_active, ai_consent_given, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'SUPER_ADMIN', $5, $6, $7, $8)`,
      [
        userId,
        parsed.data.email,
        hashPassword(parsed.data.password),
        parsed.data.fullName,
        true,
        true,
        now,
        now,
      ],
    );

    const accessToken = await issueSession(req, res, {
      id: userId,
      email: parsed.data.email,
      fullName: parsed.data.fullName,
      role: 'SUPER_ADMIN',
    });

    await recordAuditLog(userId, 'ADMIN_BOOTSTRAP', 'user', userId, { email: parsed.data.email }, req.ip);

    res.status(201).json({
      accessToken,
      user: {
        id: userId,
        email: parsed.data.email,
        fullName: parsed.data.fullName,
        role: 'SUPER_ADMIN',
        isActive: true,
        aiConsentGiven: true,
        createdAt: now,
      },
    });
  } catch (error) {
    console.error('[Auth] bootstrap-admin error:', error);
    res.status(500).json({ error: 'Failed to create Super Admin account' });
  }
});

router.post('/register', async (req, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid registration data' });
      return;
    }
    const db = getDb();
    const existing = await db.queryOne<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [parsed.data.email],
    );
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO users (id, email, password_hash, full_name, role, is_active, ai_consent_given, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'CANDIDATE', $5, $6, $7, $8)`,
      [
        userId,
        parsed.data.email,
        hashPassword(parsed.data.password),
        parsed.data.fullName,
        true,
        true,
        now,
        now,
      ],
    );

    await db.execute(
      `INSERT INTO candidate_profiles (id, user_id, career_goal, completion_percent, created_at, updated_at)
       VALUES ($1, $2, $3, 15, $4, $5)`,
      [crypto.randomUUID(), userId, parsed.data.careerGoal, now, now],
    );

    await db.execute(
      `INSERT INTO search_preferences (id, user_id, updated_at)
       VALUES ($1, $2, $3)`,
      [crypto.randomUUID(), userId, now],
    );

    await db.execute(
      `INSERT INTO notifications (id, user_id, type, title, message, link_view, is_read, created_at)
       VALUES ($1, $2, 'RESUME_TIP', $3, $4, 'resume', $5, $6)`,
      [
        crypto.randomUUID(),
        userId,
        'Welcome to AI JobSearch India',
        'Upload your resume to check your ATS-friendly percentage, upgrade your resume, and find jobs on LinkedIn, Naukri, and Indian portals.',
        false,
        now,
      ],
    );

    const accessToken = await issueSession(req, res, {
      id: userId,
      email: parsed.data.email,
      fullName: parsed.data.fullName,
      role: 'CANDIDATE',
    });

    await recordAuditLog(userId, 'USER_REGISTER', 'user', userId, { email: parsed.data.email }, req.ip);

    res.status(201).json({
      accessToken,
      user: {
        id: userId,
        email: parsed.data.email,
        fullName: parsed.data.fullName,
        role: 'CANDIDATE',
        isActive: true,
        aiConsentGiven: true,
        createdAt: now,
      },
    });
  } catch (error) {
    console.error('[Auth] register error:', error);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const db = getDb();
    const user = await db.queryOne<{
      id: string;
      email: string;
      password_hash: string;
      full_name: string;
      role: UserRole;
      is_active: unknown;
      ai_consent_given: unknown;
      created_at: string;
    }>('SELECT * FROM users WHERE email = $1', [parsed.data.email]);

    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    if (!toBool(user.is_active)) {
      res.status(403).json({ error: 'This account has been deactivated by an administrator' });
      return;
    }

    const accessToken = await issueSession(req, res, {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      role: user.role,
    });

    await recordAuditLog(user.id, 'USER_LOGIN', 'user', user.id, { role: user.role }, req.ip);

    res.json({
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        isActive: toBool(user.is_active),
        aiConsentGiven: toBool(user.ai_consent_given),
        createdAt: user.created_at,
      },
    });
  } catch (error) {
    console.error('[Auth] login error:', error);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

router.post('/refresh', async (req, res) => {
  try {
    const rawCookie = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    if (!rawCookie) {
      res.status(401).json({ error: 'No active session' });
      return;
    }

    const decoded = verifyRefreshToken(rawCookie);
    const db = getDb();
    const tokenRow = await db.queryOne<{
      id: string;
      user_id: string;
      revoked_at: string | null;
      expires_at: string;
    }>('SELECT * FROM refresh_tokens WHERE token_hash = $1', [hashToken(rawCookie)]);

    if (!tokenRow || tokenRow.revoked_at || new Date(tokenRow.expires_at) < new Date()) {
      clearRefreshCookie(res, req);
      res.status(401).json({ error: 'Refresh token expired or revoked' });
      return;
    }

    const user = await db.queryOne<{
      id: string;
      email: string;
      full_name: string;
      role: UserRole;
      is_active: unknown;
      ai_consent_given: unknown;
      created_at: string;
    }>('SELECT * FROM users WHERE id = $1', [decoded.sub]);

    if (!user || !toBool(user.is_active)) {
      clearRefreshCookie(res, req);
      res.status(401).json({ error: 'User account unavailable' });
      return;
    }

    // Rotate refresh token
    await db.execute('UPDATE refresh_tokens SET revoked_at = $1 WHERE id = $2', [
      new Date().toISOString(),
      tokenRow.id,
    ]);

    const accessToken = await issueSession(req, res, {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      role: user.role,
    });

    res.json({
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        isActive: toBool(user.is_active),
        aiConsentGiven: toBool(user.ai_consent_given),
        createdAt: user.created_at,
      },
    });
  } catch {
    clearRefreshCookie(res, req);
    res.status(401).json({ error: 'Invalid refresh session' });
  }
});

router.post('/logout', async (req, res) => {
  try {
    const rawCookie = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    if (rawCookie) {
      const db = getDb();
      await db.execute('UPDATE refresh_tokens SET revoked_at = $1 WHERE token_hash = $2', [
        new Date().toISOString(),
        hashToken(rawCookie),
      ]);
    }
    clearRefreshCookie(res, req);
    res.json({ ok: true });
  } catch {
    clearRefreshCookie(res, req);
    res.json({ ok: true });
  }
});

router.get('/me', requireAuth, async (req: AuthRequest, res) => {
  const db = getDb();
  const user = await db.queryOne<{
    id: string;
    email: string;
    full_name: string;
    role: UserRole;
    is_active: unknown;
    ai_consent_given: unknown;
    created_at: string;
  }>('SELECT * FROM users WHERE id = $1', [req.authUser!.id]);

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  res.json({
    user: {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      role: user.role,
      isActive: toBool(user.is_active),
      aiConsentGiven: toBool(user.ai_consent_given),
      createdAt: user.created_at,
    },
  });
});

router.delete('/account', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const db = getDb();
    await recordAuditLog(userId, 'USER_DELETE_ACCOUNT', 'user', userId, {}, req.ip);
    await db.execute('DELETE FROM users WHERE id = $1', [userId]);
    clearRefreshCookie(res, req);
    res.json({ ok: true });
  } catch (error) {
    console.error('[Auth] delete account error:', error);
    res.status(500).json({ error: 'Failed to delete account' });
  }
});

export default router;
