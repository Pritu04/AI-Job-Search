import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { getDb, toBool } from '../db/database.ts';
import type { UserRole } from '../../shared/types.ts';

const EPHEMERAL_ACCESS_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_REFRESH_SECRET = crypto.randomBytes(32).toString('hex');

function getAccessSecret(): string {
  return process.env.JWT_SECRET?.trim() || EPHEMERAL_ACCESS_SECRET;
}

function getRefreshSecret(): string {
  return process.env.JWT_REFRESH_SECRET?.trim() || EPHEMERAL_REFRESH_SECRET;
}

export const REFRESH_COOKIE_NAME = 'cm_refresh_token';

export interface JwtPayload {
  sub: string;
  email: string;
  role: UserRole;
  fullName: string;
}

export interface AuthRequest extends Request {
  authUser?: {
    id: string;
    email: string;
    role: UserRole;
    fullName: string;
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function signAccessToken(payload: JwtPayload): string {
  return jwt.sign(payload, getAccessSecret(), { expiresIn: '15m' });
}

export function signRefreshToken(payload: JwtPayload): string {
  return jwt.sign({ ...payload, jti: crypto.randomUUID() }, getRefreshSecret(), { expiresIn: '7d' });
}

export function verifyAccessToken(token: string): JwtPayload {
  return jwt.verify(token, getAccessSecret()) as JwtPayload;
}

export function verifyRefreshToken(token: string): JwtPayload {
  return jwt.verify(token, getRefreshSecret()) as JwtPayload;
}

function isHttpsRequest(req?: Request): boolean {
  const forwardedProto = req?.headers['x-forwarded-proto'];
  const protoStr = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  return (
    Boolean(req?.secure) ||
    Boolean(protoStr?.includes('https')) ||
    process.env.NODE_ENV === 'production' ||
    Boolean(process.env.APP_URL?.startsWith('https://'))
  );
}

export function setRefreshCookie(res: Response, refreshToken: string, req?: Request): void {
  const isHttps = isHttpsRequest(req);
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    partitioned: isHttps,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/api/auth',
  });
}

export function clearRefreshCookie(res: Response, req?: Request): void {
  const isHttps = isHttpsRequest(req);
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    partitioned: isHttps,
    path: '/api/auth',
  });
}

export async function recordAuditLog(
  userId: string | null,
  action: string,
  entityType: string,
  entityId: string | null,
  details: Record<string, unknown> = {},
  ipAddress?: string,
): Promise<void> {
  try {
    const db = getDb();
    await db.execute(
      `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, details, ip_address, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        crypto.randomUUID(),
        userId,
        action,
        entityType,
        entityId,
        JSON.stringify(details),
        ipAddress ?? null,
        new Date().toISOString(),
      ],
    );
  } catch (err) {
    console.error('[AuditLog] Failed to record:', err);
  }
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token missing' });
    return;
  }
  try {
    const decoded = verifyAccessToken(token);
    const db = getDb();
    const user = await db.queryOne<{
      id: string;
      email: string;
      role: UserRole;
      full_name: string;
      is_active: unknown;
    }>('SELECT id, email, role, full_name, is_active FROM users WHERE id = $1', [decoded.sub]);
    if (!user || !toBool(user.is_active)) {
      res.status(401).json({ error: 'Account inactive or not found' });
      return;
    }
    req.authUser = {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: user.full_name,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Session expired or invalid token' });
  }
}

export async function optionalAuth(
  req: AuthRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next();
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    next();
    return;
  }
  try {
    const decoded = verifyAccessToken(token);
    req.authUser = {
      id: decoded.sub,
      email: decoded.email,
      role: decoded.role,
      fullName: decoded.fullName,
    };
  } catch {
    // Guest fallback when optional token is expired
  }
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this resource' });
      return;
    }
    next();
  };
}
