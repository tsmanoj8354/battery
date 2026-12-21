import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config, getCorsOrigins } from './config';

export const REFRESH_COOKIE_NAME = 'bg_refresh_token';
export const GUEST_CLAIM_PURPOSE = 'guest_scan_claim';

export const ROLE_PERMISSIONS: Record<string, string[]> = {
  Administrator: [
    'admin:access',
    'audit:read',
    'datasets:manage',
    'inspection:run',
    'models:manage',
    'own:read',
    'own:write',
    'settings:manage',
    'sop:override',
    'training:manage',
    'users:manage',
  ],
  'AI Engineer': [
    'audit:read',
    'datasets:manage',
    'inspection:run',
    'models:manage',
    'own:read',
    'own:write',
    'training:manage',
  ],
  'Quality Inspector': ['audit:read', 'inspection:run', 'own:read', 'own:write', 'sop:override'],
  Technician: ['inspection:run', 'own:read', 'own:write'],
  Auditor: ['audit:read', 'own:read'],
  User: ['inspection:run', 'own:read', 'own:write'],
};

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(plain: string, storedHash: string): boolean {
  if (!storedHash || !plain) return false;
  if (storedHash.startsWith('scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hexHash] = parts;
    if (!salt || !hexHash || !/^[0-9a-fA-F]+$/.test(hexHash) || hexHash.length % 2 !== 0) {
      return false;
    }
    try {
      const expected = Buffer.from(hexHash, 'hex');
      if (expected.length === 0) return false;
      const actual = crypto.scryptSync(plain, salt, expected.length);
      return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    } catch {
      return false;
    }
  }
  // Legacy hashes from other hashers (e.g. argon2/bcrypt from Python FastAPI) cannot be verified via scrypt
  const scheme = storedHash.split('$')[0]?.slice(0, 16) || 'unknown';
  console.warn(`[auth] Unsupported password hash scheme "${scheme}" encountered; account requires password reset for Node.js scrypt auth.`);
  return false;
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function validatePasswordStrength(password: string): string[] {
  const issues: string[] = [];
  if (password.length < 10) issues.push('at least 10 characters');
  if (!/[A-Z]/.test(password)) issues.push('one uppercase letter');
  if (!/[a-z]/.test(password)) issues.push('one lowercase letter');
  if (!/\d/.test(password)) issues.push('one number');
  if (!/[^A-Za-z0-9]/.test(password)) issues.push('one special symbol');
  return issues;
}

export function createAccessToken(userId: string, roleName: string, sessionId?: string): string {
  const payload: Record<string, unknown> = {
    sub: userId,
    role: roleName,
    type: 'access',
  };
  if (sessionId) payload.sid = sessionId;
  return jwt.sign(payload, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.jwtExpireMinutes}m`,
  });
}

export function verifyAccessToken(token: string): { sub: string; role?: string; sid?: string } | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (!decoded.sub || decoded.type !== 'access') return null;
    return {
      sub: String(decoded.sub),
      role: typeof decoded.role === 'string' ? decoded.role : undefined,
      sid: typeof decoded.sid === 'string' ? decoded.sid : undefined,
    };
  } catch {
    return null;
  }
}

export function createGuestClaimToken(storageKey: string, scanSummary: Record<string, unknown>): string {
  return jwt.sign(
    {
      purpose: GUEST_CLAIM_PURPOSE,
      storage_key: storageKey,
      summary: scanSummary,
    },
    config.jwtSecret,
    {
      algorithm: 'HS256',
      expiresIn: `${config.guestTempRetentionMinutes}m`,
    }
  );
}

export function decodeGuestClaimToken(token: string): { storage_key: string; summary: Record<string, unknown> } {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (decoded.purpose !== GUEST_CLAIM_PURPOSE || typeof decoded.storage_key !== 'string' || !decoded.storage_key) {
      throw new Error('Invalid guest claim token');
    }
    return {
      storage_key: decoded.storage_key,
      summary: (decoded.summary as Record<string, unknown>) || {},
    };
  } catch {
    throw new Error('Guest scan reference has expired or is invalid.');
  }
}

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += B32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(str: string): Buffer {
  const clean = str.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function verifyTotpCode(secretB32: string, code: string, window = 1): boolean {
  const clean = (code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean) || !secretB32) return false;
  let key: Buffer;
  try {
    key = base32Decode(secretB32);
  } catch {
    return false;
  }
  const counter = Math.floor(Date.now() / 1000 / 30);
  for (let offset = -window; offset <= window; offset++) {
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(counter + offset));
    const digest = crypto.createHmac('sha1', key).update(msg).digest();
    const pos = digest[digest.length - 1] & 0x0f;
    const truncated = digest.readUInt32BE(pos) & 0x7fffffff;
    const candidate = String(truncated % 1_000_000).padStart(6, '0');
    if (crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(clean))) {
      return true;
    }
  }
  return false;
}

export function getPermissionsForRole(roleName: string | null | undefined): string[] {
  if (!roleName) return [];
  return [...(ROLE_PERMISSIONS[roleName] || [])].sort();
}

export const ADMIN_BOOTSTRAP_MFA_PURPOSE = 'admin_bootstrap_mfa';

export function createAdminBootstrapMfaToken(email: string, secret: string): string {
  return jwt.sign(
    {
      purpose: ADMIN_BOOTSTRAP_MFA_PURPOSE,
      email: email.trim().toLowerCase(),
      secret,
    },
    config.jwtSecret,
    { algorithm: 'HS256', expiresIn: '15m' }
  );
}

export function verifyAdminBootstrapMfaToken(token: string, email: string): string | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (
      decoded.purpose !== ADMIN_BOOTSTRAP_MFA_PURPOSE ||
      typeof decoded.email !== 'string' ||
      typeof decoded.secret !== 'string' ||
      decoded.email !== email.trim().toLowerCase() ||
      !decoded.secret
    ) {
      return null;
    }
    return decoded.secret;
  } catch {
    return null;
  }
}

function resolveCookieFlags(req: Request): { isHttps: boolean; sameSite: 'None' | 'Lax' | 'Strict' } {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const requestIsHttps = req.secure || fwdProto.includes('https');
  const configured = config.cookieSameSite;
  const sameSite: 'None' | 'Lax' | 'Strict' =
    configured === 'strict' ? 'Strict' : configured === 'lax' ? 'Lax' : configured === 'none' ? 'None' : requestIsHttps ? 'None' : 'Lax';
  // Browsers reject SameSite=None without Secure; also set Secure whenever request is HTTPS or COOKIE_SECURE=true
  const isHttps = requestIsHttps || config.cookieSecure || sameSite === 'None';
  return { isHttps, sameSite };
}

export function setRefreshCookie(req: Request, res: Response, rawToken: string, rememberMe: boolean): void {
  const maxAgeMs = (rememberMe ? config.rememberMeExpireDays : config.refreshTokenExpireDays) * 86400 * 1000;
  const { isHttps, sameSite } = resolveCookieFlags(req);
  const parts = [
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    `Path=/api/auth`,
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    `SameSite=${sameSite}`,
  ];
  if (isHttps) {
    parts.push('Secure');
    if (sameSite === 'None') parts.push('Partitioned');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearRefreshCookie(req: Request, res: Response): void {
  const { isHttps, sameSite } = resolveCookieFlags(req);
  const parts = [
    `${REFRESH_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/api/auth',
    'Max-Age=0',
    `SameSite=${sameSite}`,
  ];
  if (isHttps) {
    parts.push('Secure');
    if (sameSite === 'None') parts.push('Partitioned');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function verifyCsrfHeaderIfCookieAuth(req: Request, res: Response): boolean {
  const cookieToken = req.cookies?.[REFRESH_COOKIE_NAME];
  if (!cookieToken) return true;
  if (req.headers['x-requested-with'] === 'BattGuardEdgeSPA') return true;
  const origin = req.headers.origin;
  const expectedHost = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const normHost = expectedHost.toLowerCase();
      if (normHost && originUrl.host.toLowerCase() === normHost) return true;
      if (getCorsOrigins().includes(originUrl.origin.toLowerCase())) return true;
    } catch {
      // fall through to reject
    }
  }
  res.status(403).json({ detail: 'CSRF verification failed.' });
  return false;
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    const tok = auth.slice(7).trim();
    return tok || null;
  }
  return null;
}

export function extractClientIp(req: Request): string {
  const fwd = (req.headers['x-forwarded-for'] || '').toString();
  if (fwd) {
    const first = fwd.split(',')[0].trim();
    if (/^[0-9A-Fa-f:.]{3,45}$/.test(first)) return first;
  }
  return req.socket.remoteAddress || 'unknown';
}

export function rateLimitMiddleware(bucketMap: Map<string, number[]>, maxPerMin: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = extractClientIp(req);
    const now = Date.now();
    if (bucketMap.size > 2000) {
      for (const [k, arr] of bucketMap.entries()) {
        if (!arr.length || now - arr[arr.length - 1] > 60_000) bucketMap.delete(k);
      }
    }
    const existing = (bucketMap.get(ip) || []).filter((ts) => now - ts <= 60_000);
    if (existing.length >= maxPerMin) {
      res.status(429).json({ detail: 'Rate limit exceeded. Please retry shortly.' });
      return;
    }
    existing.push(now);
    bucketMap.set(ip, existing);
    next();
  };
}
