import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express, { type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import multer from 'multer';
import type { Pool, PoolClient } from 'pg';
import {
  config,
  ensureStorageDirs,
  getCorsOrigins,
  getDatabaseConfigStatus,
  validateEnvironmentConfig,
} from './server/config';
import { closePool, ensureDefaultRoles, ensureSchema, getPool, inspectDatabaseHealth } from './server/db';
import {
  REFRESH_COOKIE_NAME,
  ROLE_PERMISSIONS,
  clearRefreshCookie,
  createAccessToken,
  createAdminBootstrapMfaToken,
  createGuestClaimToken,
  decodeGuestClaimToken,
  extractBearerToken,
  extractClientIp,
  generateTotpSecret,
  getPermissionsForRole,
  hashPassword,
  hashToken,
  rateLimitMiddleware,
  setRefreshCookie,
  validatePasswordStrength,
  verifyAccessToken,
  verifyAdminBootstrapMfaToken,
  verifyCsrfHeaderIfCookieAuth,
  verifyPassword,
  verifyTotpCode,
} from './server/security';
import {
  checkStorageWritable,
  cleanupExpiredGuestFiles,
  deleteGuestTempPhoto,
  deletePrivateReportPdf,
  deletePrivateUserPhoto,
  getGuestStorageStatus,
  readGuestTempPhoto,
  readImageDimensions,
  readPrivateReportPdf,
  readPrivateUserPhoto,
  saveGuestTempPhoto,
  savePrivateReportPdf,
  savePrivateUserPhoto,
  validateImageUpload,
} from './server/storage';
import { appendAuditRecord, computeSha256, verifyAuditChain } from './server/audit';
import { generateInspectionPdf, generateGroqBatteryReportPdf } from './server/pdf';
import {
  forwardImageToInferenceService,
  getAiModelStatus,
  getEffectiveAiStatus,
  type RemoteInferenceData,
} from './server/ai';
import {
  analyzeBatteryWithGroq,
  fetchVerifiedGroqVisionModels,
  getGroqVisionServiceStatus,
  type GroqBatteryAnalysisResult,
} from './server/groqVision';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_VERSION = '2.0.0-node';

interface AuthedUser {
  id: string;
  email: string;
  full_name: string;
  operator_code: string;
  organization: string | null;
  employee_id: string | null;
  role: string;
  role_id: string;
  permissions: string[];
  is_active: boolean;
  mfa_enabled: boolean;
  mfa_secret: string | null;
  last_login_at: string | null;
  created_at: string;
}

interface AuthedRequest extends Request {
  user?: AuthedUser;
  db?: Pool;
}

function serializeUser(row: Record<string, unknown>, roleName: string): Record<string, unknown> {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    operator_code: row.operator_code,
    organization: row.organization ?? null,
    employee_id: row.employee_id ?? null,
    role: roleName,
    permissions: getPermissionsForRole(roleName),
    is_active: Boolean(row.is_active),
    mfa_enabled: Boolean(row.mfa_enabled),
    last_login_at: row.last_login_at ? new Date(String(row.last_login_at)).toISOString() : null,
    created_at: row.created_at ? new Date(String(row.created_at)).toISOString() : new Date().toISOString(),
  };
}

function requireDb(req: AuthedRequest, res: Response, next: NextFunction): void {
  const pool = getPool();
  if (!pool) {
    res.status(503).json({
      detail: 'DATABASE DISCONNECTED — Neon PostgreSQL secret (noen_db or DATABASE_URL) is not configured in this server process.',
    });
    return;
  }
  req.db = pool;
  next();
}

async function loadUserById(pool: Pool | PoolClient, userId: string): Promise<AuthedUser | null> {
  const res = await pool.query(
    `SELECT u.*, r.name AS role_name
     FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1
     LIMIT 1`,
    [userId]
  );
  const row = res.rows[0];
  if (!row) return null;
  const roleName = String(row.role_name);
  return {
    id: String(row.id),
    email: String(row.email),
    full_name: String(row.full_name),
    operator_code: String(row.operator_code),
    organization: row.organization ? String(row.organization) : null,
    employee_id: row.employee_id ? String(row.employee_id) : null,
    role: roleName,
    role_id: String(row.role_id),
    permissions: getPermissionsForRole(roleName),
    is_active: Boolean(row.is_active),
    mfa_enabled: Boolean(row.mfa_enabled),
    mfa_secret: row.mfa_secret ? String(row.mfa_secret) : null,
    last_login_at: row.last_login_at ? new Date(String(row.last_login_at)).toISOString() : null,
    created_at: row.created_at ? new Date(String(row.created_at)).toISOString() : new Date().toISOString(),
  };
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const pool = getPool();
  if (!pool) {
    res.status(503).json({ detail: 'DATABASE DISCONNECTED — Database is not configured.' });
    return;
  }
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ detail: 'Authentication required.' });
    return;
  }
  const decoded = verifyAccessToken(token);
  if (!decoded) {
    res.status(401).json({ detail: 'Invalid or expired access token.' });
    return;
  }
  try {
    if (decoded.sid) {
      const sessRes = await pool.query<{ revoked_at: unknown; expires_at: unknown }>(
        `SELECT revoked_at, expires_at FROM sessions WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [decoded.sid, decoded.sub]
      );
      const sess = sessRes.rows[0];
      if (!sess || sess.revoked_at || new Date(String(sess.expires_at)).getTime() <= Date.now()) {
        res.status(401).json({ detail: 'Session has been revoked or expired. Please sign in again.' });
        return;
      }
    }
    const user = await loadUserById(pool, decoded.sub);
    if (!user || !user.is_active) {
      res.status(401).json({ detail: 'Account is inactive or no longer exists.' });
      return;
    }
    req.user = user;
    req.db = pool;
    next();
  } catch (err) {
    console.error('[auth] requireAuth DB error:', err instanceof Error ? err.name : 'Error');
    res.status(503).json({ detail: 'Database temporarily unavailable during authentication.' });
  }
}

function requireRole(allowedRoles: string[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ detail: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ detail: 'Insufficient role privileges for this action.' });
      return;
    }
    next();
  };
}

function requirePermission(perm: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ detail: 'Authentication required.' });
      return;
    }
    if (!req.user.permissions.includes(perm)) {
      res.status(403).json({ detail: `Missing required permission: ${perm}` });
      return;
    }
    next();
  };
}

async function generateUniqueOperatorCode(pool: Pool | PoolClient, fullName: string, requested?: string): Promise<string> {
  const base = (requested || fullName.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 6) || 'USR').slice(0, 12);
  let candidate = requested ? base : `OP-${base}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  for (let i = 0; i < 6; i++) {
    const check = await pool.query('SELECT 1 FROM users WHERE operator_code = $1 LIMIT 1', [candidate]);
    if (check.rowCount === 0) return candidate;
    candidate = `OP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }
  return `OP-${crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
}

async function issueSessionAndTokens(
  req: Request,
  res: Response,
  pool: Pool,
  user: AuthedUser,
  rememberMe: boolean
): Promise<{ access_token: string; user: Record<string, unknown> }> {
  const rawRefresh = crypto.randomBytes(40).toString('base64url');
  const refreshHash = hashToken(rawRefresh);
  const ttlDays = rememberMe ? config.rememberMeExpireDays : config.refreshTokenExpireDays;
  const expiresAt = new Date(Date.now() + ttlDays * 86400 * 1000);
  const sessionId = crypto.randomUUID();
  const ua = String(req.headers['user-agent'] || '').slice(0, 255) || null;
  const ip = extractClientIp(req);

  await pool.query(
    `INSERT INTO sessions (id, user_id, refresh_token_hash, remember_me, ip_address, user_agent, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [sessionId, user.id, refreshHash, rememberMe, ip, ua, expiresAt.toISOString()]
  );

  setRefreshCookie(req, res, rawRefresh, rememberMe);
  const accessToken = createAccessToken(user.id, user.role, sessionId);
  return {
    access_token: accessToken,
    user: serializeUser(user as unknown as Record<string, unknown>, user.role),
  };
}

function makeReportNumber(): string {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `BGE-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

async function resolveOrCreateBatteryUnit(client: Pool | PoolClient, serialRaw: string | null | undefined): Promise<{ id: string; serial: string }> {
  const serial = (serialRaw || '').trim().slice(0, 80) || `UNLABELED-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const existing = await client.query<{ id: string; serial_number: string }>(
    'SELECT id, serial_number FROM battery_units WHERE serial_number = $1 LIMIT 1',
    [serial]
  );
  if (existing.rows[0]) {
    return { id: existing.rows[0].id, serial: existing.rows[0].serial_number };
  }
  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO battery_units (id, serial_number, status, current_step) VALUES ($1,$2,'in_assembly',1)`,
    [id, serial]
  );
  return { id, serial };
}

function buildDateSeries(days: number): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const app = express();
app.set('trust proxy', 1);

function wrapAsyncHandler(fn: unknown) {
  if (typeof fn !== 'function' || fn.length === 4) return fn;
  return function wrappedAsync(req: Request, res: Response, next: NextFunction) {
    try {
      const result = (fn as (req: Request, res: Response, next: NextFunction) => unknown)(req, res, next);
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        (result as Promise<unknown>).catch(next);
      }
      return result;
    } catch (err) {
      next(err);
    }
  };
}

for (const method of ['get', 'post', 'put', 'patch', 'delete', 'all'] as const) {
  const orig = app[method].bind(app);
  (app as unknown as Record<string, (...a: unknown[]) => unknown>)[method] = (...args: unknown[]) => {
    if (method === 'get' && args.length === 1) {
      return orig(args[0] as string);
    }
    const wrapped = args.map((arg) =>
      typeof arg === 'function' ? wrapAsyncHandler(arg) : Array.isArray(arg) ? arg.map(wrapAsyncHandler) : arg
    );
    return (orig as (...a: unknown[]) => unknown)(...wrapped);
  };
}

const allowedOrigins = getCorsOrigins();
const isOriginAllowed = (origin: string, expectedHost: string): boolean => {
  const clean = origin.replace(/\/+$/, '');
  let normalizedOrigin = clean.toLowerCase();
  let parsedHost = '';
  try {
    const parsedOrigin = new URL(clean);
    normalizedOrigin = parsedOrigin.origin.toLowerCase();
    parsedHost = parsedOrigin.host.toLowerCase();
  } catch {
    return false;
  }
  if (allowedOrigins.includes(normalizedOrigin)) return true;
  // Allow same-origin browser requests (e.g. single-service Render deploys)
  if (expectedHost && parsedHost === expectedHost) return true;
  // Allow localhost dev origins when not in production
  if (!config.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalizedOrigin)) {
    return true;
  }
  // Allow AI Studio preview origins (*.run.app including multi-label regions like .asia-southeast1.run.app)
  if (/^https:\/\/([a-z0-9-]+\.)+run\.app$/i.test(normalizedOrigin)) {
    return true;
  }
  return false;
};

app.use(
  cors((req, callback) => {
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    callback(null, {
      origin: (origin, originCb) => {
        // Allow same-origin / server-to-server requests with no Origin header
        if (!origin) return originCb(null, true);
        if (isOriginAllowed(origin, expectedHost)) return originCb(null, true);
        return originCb(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Requested-With', 'X-Worker-Token'],
    });
  })
);

// Reject unapproved cross-origin preflights explicitly with 403 instead of falling through to 404
app.options('/api/*', (req: Request, res: Response) => {
  const origin = req.headers.origin;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (origin && !isOriginAllowed(origin, expectedHost)) {
    console.warn(`[cors] Rejected preflight from unconfigured origin: ${origin}`);
    res.status(403).json({
      detail: 'Origin is not permitted by CORS configuration. Add this frontend URL to FRONTEND_ORIGIN or ALLOWED_ORIGINS.',
    });
    return;
  }
  res.status(204).end();
});

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxImageUploadMb * 1024 * 1024 },
});

const authBuckets = new Map<string, number[]>();
const scanBuckets = new Map<string, number[]>();
const authRateLimit = rateLimitMiddleware(authBuckets, config.authRateLimitPerMinute);
const scanRateLimit = rateLimitMiddleware(scanBuckets, config.publicScanRateLimitPerMinute);

// =========================================================================
// HEALTH, READINESS, SYSTEM STATUS & WORKERS
// =========================================================================

// Track independent, genuinely observed status for /api/health (never assumes DB/AI are healthy)
const observedDiagnostics: {
  database: {
    status: 'connected' | 'disconnected' | 'initializing' | 'unconfigured' | 'unknown';
    configured: boolean;
    last_checked_at: string | null;
    error: string | null;
  };
  groq_vision: {
    status: 'ready' | 'error' | 'unconfigured' | 'unknown';
    configured: boolean;
    model: string | null;
    last_checked_at: string | null;
  };
} = {
  database: {
    status: getDatabaseConfigStatus().configured ? 'unknown' : 'unconfigured',
    configured: getDatabaseConfigStatus().configured,
    last_checked_at: null,
    error: getDatabaseConfigStatus().configured ? null : 'DATABASE_URL / noen_db not configured.',
  },
  groq_vision: {
    status: (process.env.GROQ_API_KEY || config.groqApiKey || '').trim() ? 'unknown' : 'unconfigured',
    configured: Boolean((process.env.GROQ_API_KEY || config.groqApiKey || '').trim()),
    model: null,
    last_checked_at: null,
  },
};

function recordDbHealthObservation(result: { connected: boolean; error: string | null; database_config: { configured: boolean } }) {
  observedDiagnostics.database = {
    status: !result.database_config.configured ? 'unconfigured' : result.connected ? 'connected' : 'disconnected',
    configured: result.database_config.configured,
    last_checked_at: new Date().toISOString(),
    error: result.connected ? null : result.error || 'Database unreachable.',
  };
}

function recordAiHealthObservation(ai: { status: string; loaded: boolean; groq_configured?: boolean; active_model_version: string | null }) {
  observedDiagnostics.groq_vision = {
    status: !ai.groq_configured ? 'unconfigured' : ai.loaded ? 'ready' : 'error',
    configured: Boolean(ai.groq_configured),
    model: ai.active_model_version,
    last_checked_at: new Date().toISOString(),
  };
}

const healthHandler = (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    service: 'BattGuard Edge API (Node.js)',
    version: APP_VERSION,
    environment: config.environment,
    timestamp: new Date().toISOString(),
    api: { status: 'ok' },
    database: observedDiagnostics.database,
    groq_vision: observedDiagnostics.groq_vision,
    cors_origins_configured: allowedOrigins.length,
  });
};

app.get('/health', (req: Request, res: Response, next: NextFunction) => {
  if (req.headers.accept && req.headers.accept.includes('text/html')) {
    next();
    return;
  }
  healthHandler(req, res);
});
app.get('/api/health', healthHandler);

const dbHealthHandler = async (_req: Request, res: Response) => {
  const result = await inspectDatabaseHealth();
  recordDbHealthObservation(result);
  res.status(result.connected ? 200 : 503).json(result);
};

app.get('/health/db', dbHealthHandler);
app.get('/api/health/db', dbHealthHandler);

const readyHandler = async (_req: Request, res: Response) => {
  const dbHealth = await inspectDatabaseHealth();
  recordDbHealthObservation(dbHealth);
  const ai = await getEffectiveAiStatus();
  recordAiHealthObservation(ai);
  const storageWritable = checkStorageWritable();
  const details: string[] = [];

  if (!dbHealth.connected) {
    details.push(dbHealth.error || 'Neon PostgreSQL database is disconnected.');
  } else if (dbHealth.missing_tables.length > 0) {
    details.push(`Missing core tables: ${dbHealth.missing_tables.join(', ')}`);
  }
  if (!ai.loaded) {
    details.push(ai.detail);
  }
  if (!storageWritable) {
    details.push('Private artifact storage directory is not writable.');
  }

  const ready = dbHealth.connected && dbHealth.missing_tables.length === 0 && storageWritable;
  res.status(ready ? 200 : 503).json({
    ready,
    database: dbHealth.connected ? 'connected' : 'disconnected',
    migration_status: dbHealth.migration_status,
    core_tables: dbHealth.core_tables,
    missing_tables: dbHealth.missing_tables,
    total_tables: dbHealth.total_tables,
    database_config: dbHealth.database_config,
    redis: 'not_configured',
    celery_worker: 'not_configured',
    yolo_model_loaded: ai.loaded,
    ai_model_status: ai.status,
    ai_model_label: ai.label,
    active_model_version: ai.active_model_version,
    groq_vision_configured: Boolean(ai.groq_configured),
    groq_vision_accessible: Boolean(ai.groq_accessible),
    groq_vision_model: ai.active_model_version,
    onnx_runtime_available: ai.onnx_runtime_available,
    ultralytics_available: ai.ultralytics_available,
    cuda_available: false,
    storage_writable: storageWritable,
    cors_origins_configured: allowedOrigins.length,
    details,
  });
};

app.get('/ready', readyHandler);
app.get('/api/ready', readyHandler);

app.get('/api/system/status', async (_req: Request, res: Response) => {
  const dbHealth = await inspectDatabaseHealth();
  const ai = await getEffectiveAiStatus();
  const guestStorage = getGuestStorageStatus();
  const pool = getPool();

  let onlineCount = 0;
  let totalWorkers = 0;
  if (pool && dbHealth.connected) {
    try {
      const cutoff = new Date(Date.now() - config.workerOfflineAfterSeconds * 1000).toISOString();
      const totalRes = await pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM worker_devices');
      totalWorkers = Number(totalRes.rows[0]?.cnt || 0);
      const onRes = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM worker_devices WHERE status = 'online' AND last_heartbeat_at >= $1`,
        [cutoff]
      );
      onlineCount = Number(onRes.rows[0]?.cnt || 0);
    } catch {
      // ignore if table not yet queried
    }
  }

  const details: string[] = [];
  if (!dbHealth.connected) {
    details.push(dbHealth.error || 'Database disconnected.');
  } else {
    details.push(
      `Neon PostgreSQL connected via ${dbHealth.database_config.source_env} (SELECT 1 verified, ${dbHealth.total_tables} public tables).`
    );
  }
  details.push(`Runtime: Node.js ${process.version} (Express + Vite single-process server on port ${config.port}).`);
  details.push(`Secret presence — noen_db: ${dbHealth.database_config.secret_presence.noen_db}, DATABASE_URL: ${dbHealth.database_config.secret_presence.DATABASE_URL}.`);
  details.push(ai.detail);
  if (guestStorage.error) details.push(guestStorage.error);

  res.json({
    timestamp: new Date().toISOString(),
    api_label: 'API ONLINE',
    database_label: dbHealth.connected
      ? dbHealth.missing_tables.length === 0
        ? 'DATABASE CONNECTED'
        : 'SCHEMA INCOMPLETE'
      : 'DATABASE DISCONNECTED',
    ai_model_label: ai.label,
    ai_model_status: ai.status,
    ai_model_detail: ai.detail,
    ai_worker_label: onlineCount > 0 ? 'AI WORKER ONLINE' : 'AI WORKER OFFLINE',
    guest_storage_label: guestStorage.ready ? 'GUEST STORAGE READY' : 'GUEST STORAGE ERROR',
    database_connected: dbHealth.connected,
    migration_status: dbHealth.migration_status,
    core_tables: dbHealth.core_tables,
    missing_tables: dbHealth.missing_tables,
    total_tables: dbHealth.total_tables,
    database_config: dbHealth.database_config,
    ai_model_ready: ai.loaded,
    active_model_version: ai.active_model_version,
    groq_vision_configured: Boolean(ai.groq_configured),
    groq_vision_accessible: Boolean(ai.groq_accessible),
    groq_vision_model: ai.active_model_version,
    onnx_runtime_available: ai.onnx_runtime_available,
    ultralytics_available: ai.ultralytics_available,
    ai_worker_online: onlineCount > 0,
    workers_online_count: onlineCount,
    workers_total_count: totalWorkers,
    guest_storage_ready: guestStorage.ready,
    guest_temp_retention_minutes: guestStorage.retention_minutes,
    guest_expired_cleaned: guestStorage.expired_files_removed,
    guest_active_temp_files: guestStorage.active_temp_files,
    worker_token_configured: Boolean(config.workerApiToken),
    jwt_secret_persistent: validateEnvironmentConfig().configuredFeatures.persistentJwtSecret,
    cors_origins_configured: allowedOrigins.length,
    redis_status: 'not_configured',
    details,
  });
});

app.get('/api/workers/status', async (_req: Request, res: Response) => {
  const pool = getPool();
  if (!pool) {
    res.json({
      status_label: 'AI WORKER OFFLINE',
      online_count: 0,
      total_count: 0,
      workers: [],
      database_error: true,
    });
    return;
  }
  try {
    const rows = await pool.query('SELECT * FROM worker_devices ORDER BY created_at DESC');
    const cutoffMs = Date.now() - config.workerOfflineAfterSeconds * 1000;
    const workers = rows.rows.map((w) => {
      const lastMs = w.last_heartbeat_at ? new Date(String(w.last_heartbeat_at)).getTime() : 0;
      const isOnline = lastMs >= cutoffMs;
      return {
        id: w.id,
        device_code: w.device_code,
        name: w.name,
        device_type: w.device_type,
        status: isOnline ? 'online' : 'offline',
        capabilities: w.capabilities || {},
        last_heartbeat_at: w.last_heartbeat_at ? new Date(String(w.last_heartbeat_at)).toISOString() : null,
      };
    });
    const onlineCount = workers.filter((w) => w.status === 'online').length;
    res.json({
      status_label: onlineCount > 0 ? 'AI WORKER ONLINE' : 'AI WORKER OFFLINE',
      online_count: onlineCount,
      total_count: workers.length,
      workers,
      database_error: false,
    });
  } catch {
    res.json({
      status_label: 'AI WORKER OFFLINE',
      online_count: 0,
      total_count: 0,
      workers: [],
      database_error: true,
    });
  }
});

app.post('/api/workers/heartbeat', requireDb, async (req: AuthedRequest, res: Response) => {
  const provided = String(req.headers['x-worker-token'] || '');
  if (!config.workerApiToken || !provided) {
    res.status(401).json({ detail: 'Worker token authentication failed.' });
    return;
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(config.workerApiToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({ detail: 'Worker token authentication failed.' });
    return;
  }

  const deviceCode = String(req.body?.device_code || '').trim().slice(0, 64);
  if (!deviceCode) {
    res.status(400).json({ detail: 'device_code is required.' });
    return;
  }
  const name = String(req.body?.name || deviceCode).slice(0, 160);
  const deviceType = String(req.body?.device_type || 'cpu_node').slice(0, 48);
  const capabilities = typeof req.body?.capabilities === 'object' && req.body.capabilities ? req.body.capabilities : {};

  await req.db!.query(
    `INSERT INTO worker_devices (id, device_code, name, device_type, status, capabilities, last_heartbeat_at)
     VALUES ($1,$2,$3,$4,'online',$5,NOW())
     ON CONFLICT (device_code) DO UPDATE
     SET name = EXCLUDED.name,
         device_type = EXCLUDED.device_type,
         status = 'online',
         capabilities = EXCLUDED.capabilities,
         last_heartbeat_at = NOW()`,
    [crypto.randomUUID(), deviceCode, name, deviceType, JSON.stringify(capabilities)]
  );
  res.json({ status: 'ok', device_code: deviceCode });
});

// =========================================================================
// AUTHENTICATION & MFA
// =========================================================================

app.get('/api/auth/status', async (_req: Request, res: Response) => {
  const pool = getPool();
  if (!pool) {
    res.status(503).json({
      detail: 'DATABASE DISCONNECTED — Neon PostgreSQL connection is not configured.',
      database_connected: false,
      bootstrap_required: false,
      first_run_claim_available: false,
      admin_configured: false,
      self_registration_enabled: config.enableSelfRegistration,
      admin_mfa_required: config.adminMfaRequired,
    });
    return;
  }
  try {
    const adminRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE r.name = 'Administrator'`
    );
    const adminExists = Number(adminRes.rows[0]?.cnt || 0) > 0;
    res.json({
      database_connected: true,
      bootstrap_required: !adminExists,
      first_run_claim_available: !adminExists,
      admin_configured: adminExists,
      self_registration_enabled: config.enableSelfRegistration,
      admin_mfa_required: config.adminMfaRequired,
    });
  } catch (err) {
    console.error('[auth/status] Database query failed:', err instanceof Error ? err.name : 'Error');
    res.status(503).json({
      detail: 'Database unavailable while verifying authentication status.',
      database_connected: false,
      bootstrap_required: false,
      first_run_claim_available: false,
      admin_configured: false,
      self_registration_enabled: config.enableSelfRegistration,
      admin_mfa_required: config.adminMfaRequired,
    });
  }
});

app.post('/api/auth/bootstrap/setup-mfa', authRateLimit, requireDb, async (req: AuthedRequest, res: Response) => {
  const pool = req.db!;
  await ensureDefaultRoles(pool);
  const existingAdmin = await pool.query(
    `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'Administrator' LIMIT 1`
  );
  if ((existingAdmin.rowCount || 0) > 0) {
    res.status(409).json({ detail: 'An Administrator account already exists.' });
    return;
  }
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ detail: 'Enter a valid administrator email first.' });
    return;
  }
  const secret = generateTotpSecret();
  const otpauthUri = `otpauth://totp/BattGuard%20Edge:${encodeURIComponent(email)}?secret=${secret}&issuer=BattGuard%20Edge`;
  const enrollmentToken = createAdminBootstrapMfaToken(email, secret);
  res.json({
    secret,
    otpauth_uri: otpauthUri,
    enrollment_token: enrollmentToken,
  });
});

app.post('/api/auth/bootstrap', authRateLimit, requireDb, async (req: AuthedRequest, res: Response) => {
  const pool = req.db!;
  await ensureDefaultRoles(pool);

  const email = String(req.body?.email || '').trim().toLowerCase();
  const fullName = String(req.body?.full_name || '').trim();
  const password = String(req.body?.password || '');
  const opReq = String(req.body?.operator_code || '').trim();
  const enrollmentToken = String(req.body?.enrollment_token || '').trim();
  const mfaCode = String(req.body?.mfa_code || '').trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !fullName || fullName.length < 2) {
    res.status(400).json({ detail: 'Valid administrator email and full name are required.' });
    return;
  }
  const pwIssues = validatePasswordStrength(password);
  if (pwIssues.length > 0) {
    res.status(400).json({ detail: `Password must include: ${pwIssues.join(', ')}.` });
    return;
  }

  let mfaSecret: string | null = null;
  let mfaEnabled = false;
  if (config.adminMfaRequired || enrollmentToken) {
    if (!enrollmentToken || !mfaCode) {
      res.status(400).json({
        detail: 'Generate your authenticator key and enter the 6-digit MFA verification code to complete administrator setup.',
      });
      return;
    }
    const decodedSecret = verifyAdminBootstrapMfaToken(enrollmentToken, email);
    if (!decodedSecret) {
      res.status(400).json({ detail: 'MFA enrollment session expired or does not match email. Generate a new key.' });
      return;
    }
    if (!verifyTotpCode(decodedSecret, mfaCode)) {
      res.status(400).json({ detail: 'Invalid 6-digit MFA authenticator code.' });
      return;
    }
    mfaSecret = decodedSecret;
    mfaEnabled = true;
  }

  const client = await pool.connect();
  let createdAdminId: string | null = null;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(90421)');

    const existingAdmin = await client.query(
      `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'Administrator' LIMIT 1`
    );
    if ((existingAdmin.rowCount || 0) > 0) {
      await client.query('ROLLBACK');
      res.status(409).json({ detail: 'An Administrator account already exists.' });
      return;
    }

    const emailTaken = await client.query('SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1', [email]);
    if ((emailTaken.rowCount || 0) > 0) {
      await client.query('ROLLBACK');
      res.status(409).json({ detail: 'An account with this email already exists.' });
      return;
    }

    const roleRes = await client.query<{ id: string }>(`SELECT id FROM roles WHERE name = 'Administrator' LIMIT 1`);
    const roleId = roleRes.rows[0]?.id;
    if (!roleId) {
      await client.query('ROLLBACK');
      res.status(500).json({ detail: 'Administrator role missing.' });
      return;
    }

    createdAdminId = crypto.randomUUID();
    const opCode = await generateUniqueOperatorCode(client, fullName, opReq || undefined);
    await client.query(
      `INSERT INTO users (id, email, full_name, operator_code, password_hash, role_id, is_active, mfa_enabled, mfa_secret)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,$8)`,
      [createdAdminId, email, fullName, opCode, hashPassword(password), roleId, mfaEnabled, mfaSecret]
    );
    await client.query(
      `INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [createdAdminId, roleId]
    );
    await appendAuditRecord(client, {
      battery_serial: 'SYSTEM',
      operator_id: opCode,
      station_id: 'AUTH',
      sop_version: 'n/a',
      assembly_step: 'admin_bootstrap',
      detection_result: mfaEnabled ? 'ADMINISTRATOR_CREATED_MFA' : 'ADMINISTRATOR_CREATED',
      confidence_score: null,
      model_version: 'auth',
      keyframe_hash: computeSha256(`bootstrap:${createdAdminId}`),
    });
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error if connection dropped
    }
    const pgCode = (err as { code?: string } | null)?.code;
    if (pgCode === '23505') {
      res.status(409).json({ detail: 'An Administrator account or email already exists.' });
      return;
    }
    console.error('[auth/bootstrap] Transaction failed:', err instanceof Error ? err.name : 'Error');
    res.status(503).json({ detail: 'Database error while creating the administrator account. Please retry.' });
    return;
  } finally {
    client.release();
  }

  try {
    const user = await loadUserById(pool, createdAdminId!);
    if (!user) {
      res.status(503).json({ detail: 'Administrator account was created, but loading the profile failed. Please sign in.' });
      return;
    }
    const out = await issueSessionAndTokens(req, res, pool, user, false);
    res.status(201).json(out);
  } catch (err) {
    console.error('[auth/bootstrap] Post-commit session error:', err instanceof Error ? err.name : 'Error');
    res.status(503).json({
      detail: 'Administrator account was created, but session initialization failed. Please sign in on the Administrator Sign In page.',
    });
  }
});

app.post('/api/auth/register', authRateLimit, requireDb, async (req: AuthedRequest, res: Response) => {
  if (!config.enableSelfRegistration) {
    res.status(403).json({ detail: 'Self-registration is currently disabled by administrator.' });
    return;
  }
  const pool = req.db!;
  const fullName = String(req.body?.full_name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const confirmPassword = String(req.body?.confirm_password || '');
  const organization = req.body?.organization ? String(req.body.organization).trim().slice(0, 160) : null;
  const employeeId = req.body?.employee_id ? String(req.body.employee_id).trim().slice(0, 80) : null;
  const acceptTerms = Boolean(req.body?.accept_terms);

  if (!fullName || fullName.length < 2) {
    res.status(400).json({ detail: 'Full name is required.' });
    return;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ detail: 'A valid email address is required.' });
    return;
  }
  if (password !== confirmPassword) {
    res.status(400).json({ detail: 'Passwords do not match.' });
    return;
  }
  if (!acceptTerms) {
    res.status(400).json({ detail: 'You must accept the terms of service.' });
    return;
  }
  const pwIssues = validatePasswordStrength(password);
  if (pwIssues.length > 0) {
    res.status(400).json({ detail: `Password must include: ${pwIssues.join(', ')}.` });
    return;
  }

  await ensureDefaultRoles(pool);
  const exists = await pool.query('SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1', [email]);
  if ((exists.rowCount || 0) > 0) {
    res.status(409).json({ detail: 'An account with this email already exists.' });
    return;
  }

  // Strictly assign standard 'User' role — never allow self-registering as Administrator
  const roleRes = await pool.query<{ id: string }>(`SELECT id FROM roles WHERE name = 'User' LIMIT 1`);
  const roleId = roleRes.rows[0]?.id;
  if (!roleId) {
    res.status(500).json({ detail: 'Standard User role is missing.' });
    return;
  }

  const id = crypto.randomUUID();
  const opCode = await generateUniqueOperatorCode(pool, fullName);
  const createdRes = await pool.query(
    `INSERT INTO users (id, email, full_name, operator_code, organization, employee_id, password_hash, role_id, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE)
     RETURNING *`,
    [id, email, fullName, opCode, organization, employeeId, hashPassword(password), roleId]
  );
  await pool.query(
    `INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
    [id, roleId]
  );

  await appendAuditRecord(pool, {
    battery_serial: 'SYSTEM',
    operator_id: opCode,
    station_id: 'AUTH',
    sop_version: 'n/a',
    assembly_step: 'user_registration',
    detection_result: 'USER_REGISTERED',
    confidence_score: null,
    model_version: 'auth',
    keyframe_hash: computeSha256(`register:${id}:${email}`),
  });

  res.status(201).json({
    message: 'Account created successfully. You can now sign in.',
    user: serializeUser(createdRes.rows[0], 'User'),
  });
});

app.post('/api/auth/login', authRateLimit, requireDb, async (req: AuthedRequest, res: Response) => {
  const pool = req.db!;
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const rememberMe = Boolean(req.body?.remember_me);

  if (!email || !password) {
    res.status(400).json({ detail: 'Email and password are required.' });
    return;
  }

  const userRes = await pool.query(
    `SELECT u.id, u.password_hash, u.is_active, u.operator_code, r.name AS role_name
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE LOWER(u.email) = $1 LIMIT 1`,
    [email]
  );
  const row = userRes.rows[0];
  if (!row || !verifyPassword(password, String(row.password_hash))) {
    res.status(401).json({ detail: 'Invalid email or password.' });
    return;
  }
  if (!row.is_active) {
    res.status(403).json({ detail: 'This account has been deactivated by an administrator.' });
    return;
  }

  await pool.query('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [row.id]);
  const fullUser = await loadUserById(pool, String(row.id));

  await appendAuditRecord(pool, {
    battery_serial: 'SYSTEM',
    operator_id: String(row.operator_code),
    station_id: 'AUTH',
    sop_version: 'n/a',
    assembly_step: 'user_login',
    detection_result: 'LOGIN_SUCCESS',
    confidence_score: null,
    model_version: 'auth',
    keyframe_hash: computeSha256(`login:${row.id}:${Date.now()}`),
  });

  const out = await issueSessionAndTokens(req, res, pool, fullUser!, rememberMe);
  res.json(out);
});

app.post('/api/auth/admin-login', authRateLimit, requireDb, async (req: AuthedRequest, res: Response) => {
  const pool = req.db!;
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const mfaCode = req.body?.mfa_code ? String(req.body.mfa_code).trim() : '';
  const rememberMe = Boolean(req.body?.remember_me);

  if (!email || !password) {
    res.status(400).json({ detail: 'Administrator email and password are required.' });
    return;
  }

  const userRes = await pool.query(
    `SELECT u.id, u.password_hash, u.is_active, u.mfa_enabled, u.mfa_secret, u.operator_code, r.name AS role_name
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE LOWER(u.email) = $1 LIMIT 1`,
    [email]
  );
  const row = userRes.rows[0];
  if (!row || !verifyPassword(password, String(row.password_hash))) {
    res.status(401).json({ detail: 'Invalid administrator credentials.' });
    return;
  }
  if (!row.is_active) {
    res.status(403).json({ detail: 'Account is disabled.' });
    return;
  }
  if (String(row.role_name) !== 'Administrator') {
    res.status(403).json({ detail: 'Administrator role required for admin sign-in.' });
    return;
  }
  if (row.mfa_enabled && row.mfa_secret) {
    if (!mfaCode || !verifyTotpCode(String(row.mfa_secret), mfaCode)) {
      res.status(401).json({
        detail: 'Valid 6-digit MFA authenticator code required.',
        mfa_required: true,
      });
      return;
    }
  } else if (config.adminMfaRequired) {
    res.status(403).json({
      detail: 'Administrator MFA is required before signing in.',
      mfa_required: true,
    });
    return;
  }

  await pool.query('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [row.id]);
  const fullUser = await loadUserById(pool, String(row.id));

  await appendAuditRecord(pool, {
    battery_serial: 'SYSTEM',
    operator_id: String(row.operator_code),
    station_id: 'AUTH',
    sop_version: 'n/a',
    assembly_step: 'admin_login',
    detection_result: 'ADMIN_LOGIN_SUCCESS',
    confidence_score: null,
    model_version: 'auth',
    keyframe_hash: computeSha256(`admin_login:${row.id}:${Date.now()}`),
  });

  const out = await issueSessionAndTokens(req, res, pool, fullUser!, rememberMe);
  res.json(out);
});

app.post('/api/auth/refresh', requireDb, async (req: AuthedRequest, res: Response) => {
  if (!verifyCsrfHeaderIfCookieAuth(req, res)) return;
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  if (!rawToken) {
    res.status(401).json({ detail: 'No active session cookie.' });
    return;
  }
  const pool = req.db!;
  const hashed = hashToken(String(rawToken));
  const sessRes = await pool.query(
    `SELECT * FROM sessions WHERE refresh_token_hash = $1 LIMIT 1`,
    [hashed]
  );
  const sess = sessRes.rows[0];
  if (!sess || sess.revoked_at || new Date(String(sess.expires_at)).getTime() < Date.now()) {
    clearRefreshCookie(req, res);
    res.status(401).json({ detail: 'Session expired or revoked.' });
    return;
  }
  const user = await loadUserById(pool, String(sess.user_id));
  if (!user || !user.is_active) {
    clearRefreshCookie(req, res);
    res.status(401).json({ detail: 'User account is inactive.' });
    return;
  }

  // Atomic single-use refresh token rotation
  const rotated = await pool.query(
    'UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING id',
    [sess.id]
  );
  if ((rotated.rowCount || 0) === 0) {
    clearRefreshCookie(req, res);
    res.status(401).json({ detail: 'Session token has already been used or revoked.' });
    return;
  }
  const out = await issueSessionAndTokens(req, res, pool, user, Boolean(sess.remember_me));
  res.json(out);
});

app.post('/api/auth/logout', async (req: Request, res: Response) => {
  const pool = getPool();
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  const bearer = extractBearerToken(req);
  const decodedBearer = bearer ? verifyAccessToken(bearer) : null;
  if (pool) {
    if (rawToken) {
      try {
        await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1', [hashToken(String(rawToken))]);
      } catch {
        // ignore
      }
    }
    if (decodedBearer?.sid) {
      try {
        await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND user_id = $2', [
          decodedBearer.sid,
          decodedBearer.sub,
        ]);
      } catch {
        // ignore
      }
    }
  }
  clearRefreshCookie(req, res);
  res.json({ message: 'Signed out.' });
});

app.post('/api/auth/forgot-password', authRateLimit, requireDb, async (_req: AuthedRequest, res: Response) => {
  // SMTP is not configured in this Node.js runtime; never leak whether email exists or return reset tokens in HTTP responses
  res.json({
    message:
      'If an account matches that email, a password reset link would be sent once SMTP email delivery is configured.',
    smtp_configured: false,
    email_dispatched: false,
  });
});

app.post('/api/auth/reset-password', authRateLimit, requireDb, async (req: AuthedRequest, res: Response) => {
  const token = String(req.body?.token || '').trim();
  const newPassword = String(req.body?.new_password || '');
  const confirmPassword = String(req.body?.confirm_password || '');
  if (!token) {
    res.status(400).json({ detail: 'Reset token is required.' });
    return;
  }
  if (newPassword !== confirmPassword) {
    res.status(400).json({ detail: 'Passwords do not match.' });
    return;
  }
  const pwIssues = validatePasswordStrength(newPassword);
  if (pwIssues.length > 0) {
    res.status(400).json({ detail: `Password must include: ${pwIssues.join(', ')}.` });
    return;
  }
  const pool = req.db!;
  const hashed = hashToken(token);
  const tokRes = await pool.query(
    `SELECT * FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL LIMIT 1`,
    [hashed]
  );
  const tok = tokRes.rows[0];
  if (!tok || new Date(String(tok.expires_at)).getTime() < Date.now()) {
    res.status(400).json({ detail: 'Reset token is invalid or expired.' });
    return;
  }
  await pool.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [
    hashPassword(newPassword),
    tok.user_id,
  ]);
  await pool.query('UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1', [tok.id]);
  await pool.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [tok.user_id]);
  res.json({ message: 'Password updated successfully.' });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
  res.json(serializeUser(req.user! as unknown as Record<string, unknown>, req.user!.role));
});

app.post('/api/auth/mfa/setup', requireAuth, async (req: AuthedRequest, res: Response) => {
  // Never silently disable or overwrite already-enabled MFA
  if (req.user!.mfa_enabled) {
    res.status(409).json({
      detail: 'MFA is already enabled on this account. Reset MFA through an authorized administrator before re-enrolling.',
    });
    return;
  }
  const secret = generateTotpSecret();
  await req.db!.query('UPDATE users SET mfa_secret = $1, mfa_enabled = FALSE, updated_at = NOW() WHERE id = $2', [
    secret,
    req.user!.id,
  ]);
  const otpauthUri = `otpauth://totp/BattGuard%20Edge:${encodeURIComponent(req.user!.email)}?secret=${secret}&issuer=BattGuard%20Edge`;
  res.json({ secret, otpauth_uri: otpauthUri });
});

app.post('/api/auth/mfa/enable', requireAuth, async (req: AuthedRequest, res: Response) => {
  const code = String(req.body?.code || '').trim();
  if (!req.user!.mfa_secret) {
    res.status(400).json({ detail: 'Run MFA setup first before enabling.' });
    return;
  }
  if (!verifyTotpCode(req.user!.mfa_secret, code)) {
    res.status(400).json({ detail: 'Invalid 6-digit authenticator code.' });
    return;
  }
  await req.db!.query('UPDATE users SET mfa_enabled = TRUE, updated_at = NOW() WHERE id = $1', [req.user!.id]);
  res.json({ mfa_enabled: true });
});

// =========================================================================
// PUBLIC GUEST SCANNING & PERSISTENCE HELPERS (zero fake predictions)
// =========================================================================

async function persistUserInspectionAndReport(
  pool: Pool,
  params: {
    user: AuthedUser;
    raw: Buffer;
    filename: string;
    contentType: string;
    ext: string;
    batterySerial: string;
    stationCode: string;
    sopStepNumber: number;
    inf: RemoteInferenceData;
  }
) {
  const { user, raw, filename, contentType, ext, batterySerial, stationCode, sopStepNumber, inf } = params;
  const savedPhoto = savePrivateUserPhoto(user.id, raw, ext);
  let savedRep: { storageKey: string; sha256: string; sizeBytes: number } | null = null;
  const photoId = crypto.randomUUID();
  const safeFilename = path.basename(filename || `scan${ext}`).slice(0, 255);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO uploaded_photos (id, owner_user_id, storage_key, original_filename, content_type, file_size_bytes, sha256, is_temporary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE)`,
      [photoId, user.id, savedPhoto.storageKey, safeFilename, contentType, savedPhoto.sizeBytes, savedPhoto.sha256]
    );

    const unit = await resolveOrCreateBatteryUnit(client, batterySerial);
    const inspectionId = crypto.randomUUID();
    const createdAt = new Date();

    await client.query(
      `INSERT INTO inspections (
         id, owner_user_id, battery_unit_id, battery_serial, operator_id, photo_id, model_version_name,
         sop_step_number, keyframe_hash, inference_ms, aruco_markers_detected, homography_calibrated,
         polarity_status, orientation_summary, overall_status, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        inspectionId,
        user.id,
        unit.id,
        unit.serial,
        user.id,
        photoId,
        inf.model_version || 'unknown',
        sopStepNumber,
        savedPhoto.sha256,
        inf.inference_ms,
        inf.aruco_markers_detected,
        inf.homography_calibrated,
        inf.polarity_status,
        inf.orientation_summary,
        inf.overall_status,
        createdAt.toISOString(),
      ]
    );

    for (const det of inf.detections) {
      await client.query(
        `INSERT INTO detections (
           id, inspection_id, class_id, class_name, confidence, bbox_xyxy,
           orientation_deg, expected_angle_deg, angle_error_deg, verification_status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          crypto.randomUUID(),
          inspectionId,
          det.class_id,
          det.class_name,
          det.confidence,
          JSON.stringify(det.bbox_xyxy),
          det.orientation_deg ?? null,
          det.expected_angle_deg ?? null,
          det.angle_error_deg ?? null,
          det.verification_status,
        ]
      );
    }

    const avgConf =
      inf.detections.length > 0
        ? inf.detections.reduce((acc, d) => acc + Number(d.confidence || 0), 0) / inf.detections.length
        : null;

    await client.query(
      `INSERT INTO verification_records (
         id, battery_serial, operator_id, station_code, sop_version, step_number,
         model_version, inspection_id, overall_status, detections_count, avg_confidence, inference_ms
       ) VALUES ($1,$2,$3,$4,'v1.0',$5,$6,$7,$8,$9,$10,$11)`,
      [
        crypto.randomUUID(),
        unit.serial,
        user.operator_code,
        stationCode || 'WEB-SCAN',
        sopStepNumber,
        inf.model_version || 'unknown',
        inspectionId,
        inf.overall_status,
        inf.detections.length,
        avgConf,
        inf.inference_ms,
      ]
    );

    const bhRes = await client.query(
      `SELECT voltage_v, temperature_c, soc_pct, soh_pct, measurement_source
       FROM battery_health_records
       WHERE owner_user_id = $1 AND battery_serial = $2
       ORDER BY measured_at DESC LIMIT 5`,
      [user.id, unit.serial]
    );

    const reportNumber = makeReportNumber();
    const pdfBytes = await generateInspectionPdf({
      reportNumber,
      inspectionId,
      batterySerial: unit.serial,
      ownerName: user.full_name,
      ownerEmail: user.email,
      modelVersion: inf.model_version || 'unknown',
      overallStatus: inf.overall_status,
      polarityStatus: inf.polarity_status,
      orientationSummary: inf.orientation_summary,
      inferenceMs: inf.inference_ms,
      createdAt: createdAt.toISOString(),
      imageBuffer: raw,
      imageFilename: safeFilename,
      detections: inf.detections.map((d) => ({
        class_name: d.class_name,
        confidence: d.confidence,
        verification_status: d.verification_status,
      })),
      batteryHealthRecords: bhRes.rows.map((r) => ({
        voltage_v: r.voltage_v !== null ? Number(r.voltage_v) : null,
        temperature_c: r.temperature_c !== null ? Number(r.temperature_c) : null,
        soc_pct: r.soc_pct !== null ? Number(r.soc_pct) : null,
        soh_pct: r.soh_pct !== null ? Number(r.soh_pct) : null,
        measurement_source: String(r.measurement_source),
      })),
    });
    savedRep = savePrivateReportPdf(user.id, pdfBytes);
    const reportId = crypto.randomUUID();
    await client.query(
      `INSERT INTO reports (id, owner_user_id, inspection_id, report_number, title, storage_key, sha256, file_size_bytes, overall_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        reportId,
        user.id,
        inspectionId,
        reportNumber,
        `Inspection Report - ${unit.serial}`,
        savedRep.storageKey,
        savedRep.sha256,
        savedRep.sizeBytes,
        inf.overall_status,
      ]
    );

    const audit = await appendAuditRecord(client, {
      battery_serial: unit.serial,
      operator_id: user.operator_code,
      station_id: stationCode || 'WEB-SCAN',
      sop_version: 'v1.0',
      assembly_step: `Scan Step ${sopStepNumber}`,
      detection_result: `${inf.overall_status} (${inf.detections.length} detections)`,
      confidence_score: avgConf,
      model_version: inf.model_version || 'unknown',
      keyframe_hash: savedPhoto.sha256,
    });

    await client.query('COMMIT');
    return {
      id: inspectionId,
      battery_serial: unit.serial,
      photo_id: photoId,
      report_id: reportId,
      report_number: reportNumber,
      model_version: inf.model_version,
      sop_step_number: sopStepNumber,
      inference_ms: inf.inference_ms,
      aruco_markers_detected: inf.aruco_markers_detected,
      homography_calibrated: inf.homography_calibrated,
      polarity_status: inf.polarity_status,
      orientation_summary: inf.orientation_summary,
      overall_status: inf.overall_status,
      detections: inf.detections,
      audit_hash: audit.current_hash,
      saved_to_account: true,
      created_at: createdAt.toISOString(),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    deletePrivateUserPhoto(savedPhoto.storageKey);
    if (savedRep) deletePrivateReportPdf(savedRep.storageKey);
    throw err;
  } finally {
    client.release();
  }
}

app.post('/api/public/scan', scanRateLimit, upload.single('file'), async (req: Request, res: Response) => {
  cleanupExpiredGuestFiles();
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: 'An image file upload is required.' });
    return;
  }
  if (file.buffer.length > config.maxAiImageUploadMb * 1024 * 1024) {
    res.status(413).json({
      detail: `Image exceeds the ${config.maxAiImageUploadMb} MB limit for Groq Vision analysis.`,
    });
    return;
  }
  let validated: { contentType: string; ext: string };
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'Invalid image file.' });
    return;
  }

  const batterySerial = String(req.body?.battery_serial || '').trim().slice(0, 80);
  const infRes = await forwardImageToInferenceService({
    fileBuffer: file.buffer,
    filename: file.originalname || `guest${validated.ext}`,
    mimetype: validated.contentType,
    batterySerial: batterySerial || undefined,
  });

  if (!infRes.ok) {
    res.status(infRes.status).json({
      detail: infRes.detail,
      ai_model_status: infRes.ai_model_status,
      ai_model_label: infRes.ai_model_label,
    });
    return;
  }

  const savedTemp = saveGuestTempPhoto(file.buffer, validated.ext);
  const rawGuestId = String(req.body?.guest_session_token || '').trim().slice(0, 128) || crypto.randomUUID().replace(/-/g, '');
  const guestHash = hashToken(rawGuestId);
  const pool = getPool();
  if (pool) {
    try {
      await pool.query(
        `INSERT INTO guest_sessions (id, session_token_hash, scans_count, temp_files_cleaned, last_scan_at, expires_at)
         VALUES ($1,$2,1,FALSE,NOW(),$3)
         ON CONFLICT (session_token_hash) DO UPDATE
         SET scans_count = guest_sessions.scans_count + 1,
             last_scan_at = NOW(),
             expires_at = EXCLUDED.expires_at,
             temp_files_cleaned = FALSE`,
        [crypto.randomUUID(), guestHash, savedTemp.expiresAt.toISOString()]
      );
    } catch {
      // Do not fail guest preview if optional guest tracking insert fails
    }
  }

  const scanSummary: Record<string, unknown> = {
    battery_serial: batterySerial,
    filename: path.basename(file.originalname || `guest_capture${validated.ext}`).slice(0, 255),
    content_type: validated.contentType,
    ext: validated.ext,
    ...infRes.data,
  };
  const claimToken = createGuestClaimToken(savedTemp.storageKey, scanSummary);

  res.json({
    guest_mode: true,
    saved_to_account: false,
    guest_session_token: rawGuestId,
    guest_claim_token: claimToken,
    temp_expires_at: savedTemp.expiresAt.toISOString(),
    retention_minutes: config.guestTempRetentionMinutes,
    battery_serial: batterySerial || null,
    ...infRes.data,
  });
});

app.post('/api/public/discard', (req: Request, res: Response) => {
  const token = String(req.body?.guest_claim_token || '');
  if (!token) {
    res.status(400).json({ detail: 'guest_claim_token is required.' });
    return;
  }
  try {
    const payload = decodeGuestClaimToken(token);
    deleteGuestTempPhoto(payload.storage_key);
    res.json({ discarded: true });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'Invalid guest token.' });
  }
});

// =========================================================================
// USER PORTAL (strict owner_user_id isolation)
// =========================================================================

app.get('/api/user/dashboard', requireAuth, async (req: AuthedRequest, res: Response) => {
  const pool = req.db!;
  const uid = req.user!.id;

  const statsRes = await pool.query<{
    total: string;
    passed: string;
    failed: string;
    hold: string;
  }>(
    `SELECT
       COUNT(*)::text AS total,
       COUNT(*) FILTER (WHERE overall_status = 'PASS')::text AS passed,
       COUNT(*) FILTER (WHERE overall_status = 'FAIL')::text AS failed,
       COUNT(*) FILTER (WHERE overall_status NOT IN ('PASS', 'FAIL'))::text AS hold
     FROM inspections
     WHERE owner_user_id = $1`,
    [uid]
  );
  const photoRes = await pool.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM uploaded_photos WHERE owner_user_id = $1 AND deleted_at IS NULL AND is_temporary = FALSE`,
    [uid]
  );
  const repRes = await pool.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM reports WHERE owner_user_id = $1`,
    [uid]
  );
  const recentRes = await pool.query(
    `SELECT i.id, i.battery_serial, i.photo_id, i.overall_status, i.model_version_name AS model_version, i.inference_ms, i.created_at,
       (SELECT COUNT(*)::int FROM detections d WHERE d.inspection_id = i.id) AS detections_count,
       (SELECT COUNT(*)::int FROM detections d WHERE d.inspection_id = i.id AND d.verification_status IN ('DEFECT', 'DEFECT_HIGH', 'DEFECT_MEDIUM', 'HIGH', 'MEDIUM', 'INCORRECT_ORIENTATION', 'MISSING_COMPONENT', 'OUT_OF_ZONE')) AS defect_count,
       (SELECT AVG(d.confidence) FILTER (WHERE d.confidence > 0) FROM detections d WHERE d.inspection_id = i.id) AS avg_confidence,
       (SELECT CASE WHEN p.original_filename LIKE 'live-frame-%' THEN 'Live Scan' ELSE 'Upload & Scan' END FROM uploaded_photos p WHERE p.id = i.photo_id LIMIT 1) AS source_mode
     FROM inspections i
     WHERE i.owner_user_id = $1
     ORDER BY i.created_at DESC
     LIMIT 12`,
    [uid]
  );

  const dates = buildDateSeries(14);
  const trendMap = new Map(dates.map((d) => [d, { date: d, passed: 0, failed: 0, hold: 0 }]));
  const trendRows = await pool.query<{ day: string; overall_status: string; cnt: string }>(
    `SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, overall_status, COUNT(*)::text AS cnt
     FROM inspections
     WHERE owner_user_id = $1 AND created_at >= NOW() - INTERVAL '14 days'
     GROUP BY day, overall_status`,
    [uid]
  );
  for (const r of trendRows.rows) {
    const slot = trendMap.get(r.day);
    if (!slot) continue;
    const c = Number(r.cnt);
    if (r.overall_status === 'PASS') slot.passed += c;
    else if (r.overall_status === 'FAIL') slot.failed += c;
    else slot.hold += c;
  }

  res.json({
    total_scans: Number(statsRes.rows[0]?.total || 0),
    successful_inspections: Number(statsRes.rows[0]?.passed || 0),
    failed_inspections: Number(statsRes.rows[0]?.failed || 0),
    hold_inspections: Number(statsRes.rows[0]?.hold || 0),
    photos_count: Number(photoRes.rows[0]?.cnt || 0),
    reports_count: Number(repRes.rows[0]?.cnt || 0),
    trends: [...trendMap.values()],
    recent_scans: recentRes.rows.map((r) => ({
      id: r.id,
      battery_serial: r.battery_serial,
      photo_id: r.photo_id ?? null,
      overall_status: r.overall_status,
      model_version: r.model_version,
      inference_ms: Number(r.inference_ms || 0),
      detections_count: Number(r.detections_count || 0),
      defect_count: Number(r.defect_count || 0),
      avg_confidence: r.avg_confidence !== null && r.avg_confidence !== undefined ? Number(r.avg_confidence) : null,
      source_mode: r.source_mode ?? null,
      created_at: new Date(String(r.created_at)).toISOString(),
    })),
  });
});

app.get('/api/user/profile', requireAuth, (req: AuthedRequest, res: Response) => {
  res.json(serializeUser(req.user! as unknown as Record<string, unknown>, req.user!.role));
});

app.put('/api/user/profile', requireAuth, async (req: AuthedRequest, res: Response) => {
  const fullName = String(req.body?.full_name || '').trim();
  const organization = req.body?.organization !== undefined ? String(req.body.organization || '').trim().slice(0, 160) || null : req.user!.organization;
  const employeeId = req.body?.employee_id !== undefined ? String(req.body.employee_id || '').trim().slice(0, 80) || null : req.user!.employee_id;

  if (!fullName || fullName.length < 2) {
    res.status(400).json({ detail: 'Full name must be at least 2 characters.' });
    return;
  }
  await req.db!.query(
    `UPDATE users SET full_name = $1, organization = $2, employee_id = $3, updated_at = NOW() WHERE id = $4`,
    [fullName, organization, employeeId, req.user!.id]
  );
  const updated = await loadUserById(req.db!, req.user!.id);
  res.json(serializeUser(updated! as unknown as Record<string, unknown>, updated!.role));
});

app.post('/api/user/scan', requireAuth, upload.single('file'), async (req: AuthedRequest, res: Response) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: 'An image file upload is required.' });
    return;
  }
  if (file.buffer.length > config.maxAiImageUploadMb * 1024 * 1024) {
    res.status(413).json({
      detail: `Image exceeds the ${config.maxAiImageUploadMb} MB limit for Groq Vision analysis.`,
    });
    return;
  }
  let validated: { contentType: string; ext: string };
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'Invalid image upload.' });
    return;
  }

  const batterySerial = String(req.body?.battery_serial || '').trim().slice(0, 80);
  const stationCode = String(req.body?.station_code || 'WEB-SCAN').trim().slice(0, 40) || 'WEB-SCAN';
  const sopStepNumber = Math.max(1, Number(req.body?.sop_step_number || 1));

  const infRes = await forwardImageToInferenceService({
    fileBuffer: file.buffer,
    filename: file.originalname || `scan${validated.ext}`,
    mimetype: validated.contentType,
    batterySerial: batterySerial || undefined,
  });
  if (!infRes.ok) {
    res.status(infRes.status).json({
      detail: infRes.detail,
      ai_model_status: infRes.ai_model_status,
      ai_model_label: infRes.ai_model_label,
    });
    return;
  }

  const saved = await persistUserInspectionAndReport(req.db!, {
    user: req.user!,
    raw: file.buffer,
    filename: file.originalname || `scan${validated.ext}`,
    contentType: validated.contentType,
    ext: validated.ext,
    batterySerial,
    stationCode,
    sopStepNumber,
    inf: infRes.data,
  });
  res.json(saved);
});

app.post('/api/user/claim-guest-scan', requireAuth, async (req: AuthedRequest, res: Response) => {
  if (!req.body?.confirm_save) {
    res.status(400).json({ detail: 'Explicit confirmation (confirm_save: true) is required to save a guest scan.' });
    return;
  }
  const token = String(req.body?.guest_claim_token || '');
  if (!token) {
    res.status(400).json({ detail: 'guest_claim_token is required.' });
    return;
  }

  let decoded: { storage_key: string; summary: Record<string, unknown> };
  try {
    decoded = decodeGuestClaimToken(token);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'Invalid or expired guest claim token.' });
    return;
  }

  let raw: Buffer;
  try {
    raw = readGuestTempPhoto(decoded.storage_key);
  } catch (err) {
    res.status(404).json({ detail: err instanceof Error ? err.message : 'Temporary guest scan expired.' });
    return;
  }

  const summary = decoded.summary;
  const infData: RemoteInferenceData = {
    model_version: String(summary.model_version || 'unknown'),
    inference_ms: Number(summary.inference_ms || 0),
    aruco_markers_detected: Number(summary.aruco_markers_detected || 0),
    homography_calibrated: Boolean(summary.homography_calibrated),
    overall_status:
      summary.overall_status === 'PASS' || summary.overall_status === 'FAIL'
        ? summary.overall_status
        : 'HOLD',
    polarity_status: String(summary.polarity_status || 'UNKNOWN'),
    orientation_summary: String(summary.orientation_summary || ''),
    detections: Array.isArray(summary.detections) ? (summary.detections as RemoteInferenceData['detections']) : [],
  };

  const saved = await persistUserInspectionAndReport(req.db!, {
    user: req.user!,
    raw,
    filename: String(summary.filename || 'guest_capture.jpg'),
    contentType: String(summary.content_type || 'image/jpeg'),
    ext: String(summary.ext || '.jpg'),
    batterySerial: String(req.body?.battery_serial || summary.battery_serial || ''),
    stationCode: 'GUEST-CONVERT',
    sopStepNumber: 1,
    inf: infData,
  });
  deleteGuestTempPhoto(decoded.storage_key);
  res.json(saved);
});

app.get('/api/user/inspections', requireAuth, async (req: AuthedRequest, res: Response) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 20)));
  const offset = (page - 1) * pageSize;
  const uid = req.user!.id;
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '').trim().toUpperCase();

  const conds: string[] = ['i.owner_user_id = $1'];
  const params: unknown[] = [uid];
  if (search) {
    params.push(`%${search}%`);
    conds.push(`COALESCE(i.battery_serial, '') ILIKE $${params.length}`);
  }
  if (status && status !== 'ALL' && ['PASS', 'FAIL', 'HOLD'].includes(status)) {
    params.push(status);
    conds.push(`i.overall_status = $${params.length}`);
  }
  const where = `WHERE ${conds.join(' AND ')}`;

  const totalRes = await req.db!.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM inspections i ${where}`,
    params
  );
  const itemsRes = await req.db!.query(
    `SELECT i.*,
       (SELECT r.id FROM reports r WHERE r.inspection_id = i.id AND r.owner_user_id = i.owner_user_id LIMIT 1) AS report_id,
       (SELECT COUNT(*)::int FROM detections d WHERE d.inspection_id = i.id) AS detections_count,
       (SELECT COUNT(*)::int FROM detections d WHERE d.inspection_id = i.id AND d.verification_status IN ('DEFECT', 'DEFECT_HIGH', 'DEFECT_MEDIUM', 'HIGH', 'MEDIUM', 'INCORRECT_ORIENTATION', 'MISSING_COMPONENT', 'OUT_OF_ZONE')) AS defect_count,
       (SELECT AVG(d.confidence) FILTER (WHERE d.confidence > 0) FROM detections d WHERE d.inspection_id = i.id) AS avg_confidence,
       (SELECT CASE WHEN p.original_filename LIKE 'live-frame-%' THEN 'Live Scan' ELSE 'Upload & Scan' END FROM uploaded_photos p WHERE p.id = i.photo_id LIMIT 1) AS source_mode
     FROM inspections i
     ${where}
     ORDER BY i.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );

  res.json({
    items: itemsRes.rows.map((r) => ({
      id: r.id,
      battery_serial: r.battery_serial,
      photo_id: r.photo_id,
      report_id: r.report_id,
      model_version: r.model_version_name,
      overall_status: r.overall_status,
      polarity_status: r.polarity_status,
      orientation_summary: r.orientation_summary,
      inference_ms: Number(r.inference_ms || 0),
      detections_count: Number(r.detections_count || 0),
      defect_count: Number(r.defect_count || 0),
      avg_confidence: r.avg_confidence !== null && r.avg_confidence !== undefined ? Number(r.avg_confidence) : null,
      source_mode: r.source_mode ?? null,
      created_at: new Date(String(r.created_at)).toISOString(),
    })),
    total: Number(totalRes.rows[0]?.cnt || 0),
    page,
    page_size: pageSize,
  });
});

app.get('/api/user/inspections/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rowRes = await req.db!.query(
    `SELECT i.*,
       (SELECT r.id FROM reports r WHERE r.inspection_id = i.id AND r.owner_user_id = i.owner_user_id LIMIT 1) AS report_id,
       (SELECT CASE WHEN p.original_filename LIKE 'live-frame-%' THEN 'Live Scan' ELSE 'Upload & Scan' END FROM uploaded_photos p WHERE p.id = i.photo_id LIMIT 1) AS source_mode
     FROM inspections i
     WHERE i.id = $1 AND i.owner_user_id = $2
     LIMIT 1`,
    [req.params.id, req.user!.id]
  );
  const row = rowRes.rows[0];
  if (!row) {
    res.status(404).json({ detail: 'Inspection not found.' });
    return;
  }
  const dets = await req.db!.query('SELECT * FROM detections WHERE inspection_id = $1', [row.id]);
  const confVals = dets.rows
    .map((d) => Number(d.confidence))
    .filter((c) => Number.isFinite(c) && c > 0);
  const avgConfidence = confVals.length > 0 ? confVals.reduce((a, b) => a + b, 0) / confVals.length : null;
  const defectCount = dets.rows.filter((d) =>
    ['DEFECT', 'DEFECT_HIGH', 'DEFECT_MEDIUM', 'HIGH', 'MEDIUM', 'INCORRECT_ORIENTATION', 'MISSING_COMPONENT', 'OUT_OF_ZONE'].includes(
      String(d.verification_status || '')
    )
  ).length;

  res.json({
    id: row.id,
    battery_serial: row.battery_serial,
    photo_id: row.photo_id,
    report_id: row.report_id,
    model_version: row.model_version_name,
    overall_status: row.overall_status,
    polarity_status: row.polarity_status,
    orientation_summary: row.orientation_summary,
    inference_ms: Number(row.inference_ms || 0),
    detections_count: dets.rows.length,
    defect_count: defectCount,
    avg_confidence: avgConfidence,
    source_mode: row.source_mode ?? null,
    detections: dets.rows,
    created_at: new Date(String(row.created_at)).toISOString(),
  });
});

app.get('/api/user/photos', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query(
    `SELECT p.*,
       (SELECT i.id FROM inspections i WHERE i.photo_id = p.id AND i.owner_user_id = p.owner_user_id LIMIT 1) AS inspection_id,
       (SELECT i.battery_serial FROM inspections i WHERE i.photo_id = p.id AND i.owner_user_id = p.owner_user_id LIMIT 1) AS battery_serial
     FROM uploaded_photos p
     WHERE p.owner_user_id = $1 AND p.deleted_at IS NULL AND p.is_temporary = FALSE
     ORDER BY p.created_at DESC`,
    [req.user!.id]
  );
  res.json(
    rows.rows.map((p) => ({
      id: p.id,
      inspection_id: p.inspection_id,
      battery_serial: p.battery_serial,
      original_filename: p.original_filename,
      content_type: p.content_type,
      file_size_bytes: Number(p.file_size_bytes),
      sha256: p.sha256,
      created_at: new Date(String(p.created_at)).toISOString(),
    }))
  );
});

app.post('/api/user/photos', requireAuth, upload.single('file'), async (req: AuthedRequest, res: Response) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: 'Image file is required.' });
    return;
  }
  let validated: { contentType: string; ext: string };
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'Invalid image upload.' });
    return;
  }

  const saved = savePrivateUserPhoto(req.user!.id, file.buffer, validated.ext);
  const photoId = crypto.randomUUID();
  const safeName = path.basename(file.originalname || `upload${validated.ext}`).slice(0, 255);

  const inserted = await req.db!.query(
    `INSERT INTO uploaded_photos (id, owner_user_id, storage_key, original_filename, content_type, file_size_bytes, sha256, is_temporary)
     VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE)
     RETURNING *`,
    [photoId, req.user!.id, saved.storageKey, safeName, validated.contentType, saved.sizeBytes, saved.sha256]
  );
  const row = inserted.rows[0];
  res.status(201).json({
    id: row.id,
    inspection_id: null,
    battery_serial: null,
    original_filename: row.original_filename,
    content_type: row.content_type,
    file_size_bytes: Number(row.file_size_bytes),
    sha256: row.sha256,
    created_at: new Date(String(row.created_at)).toISOString(),
  });
});

app.get('/api/user/photos/:id/file', requireAuth, async (req: AuthedRequest, res: Response) => {
  const photoRes = await req.db!.query(
    `SELECT * FROM uploaded_photos WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
    [req.params.id]
  );
  const photo = photoRes.rows[0];
  if (!photo || (photo.owner_user_id !== req.user!.id && req.user!.role !== 'Administrator')) {
    res.status(404).json({ detail: 'Photo not found.' });
    return;
  }
  try {
    const bytes = readPrivateUserPhoto(String(photo.storage_key));
    res.setHeader('Content-Type', String(photo.content_type));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(bytes);
  } catch {
    res.status(404).json({ detail: 'Photo file missing from storage.' });
  }
});

app.delete('/api/user/photos/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const photoRes = await req.db!.query(
    `SELECT * FROM uploaded_photos WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL LIMIT 1`,
    [req.params.id, req.user!.id]
  );
  const photo = photoRes.rows[0];
  if (!photo) {
    res.status(404).json({ detail: 'Photo not found.' });
    return;
  }
  deletePrivateUserPhoto(String(photo.storage_key));
  await req.db!.query('UPDATE uploaded_photos SET deleted_at = NOW() WHERE id = $1', [photo.id]);
  res.json({ deleted: true, id: photo.id });
});

app.get('/api/user/battery-health', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query(
    `SELECT * FROM battery_health_records WHERE owner_user_id = $1 ORDER BY measured_at DESC LIMIT 200`,
    [req.user!.id]
  );
  res.json(
    rows.rows.map((r) => ({
      id: r.id,
      battery_serial: r.battery_serial,
      voltage_v: r.voltage_v !== null ? Number(r.voltage_v) : null,
      temperature_c: r.temperature_c !== null ? Number(r.temperature_c) : null,
      capacity_mah: r.capacity_mah !== null ? Number(r.capacity_mah) : null,
      soc_pct: r.soc_pct !== null ? Number(r.soc_pct) : null,
      soh_pct: r.soh_pct !== null ? Number(r.soh_pct) : null,
      measurement_source: r.measurement_source,
      notes: r.notes,
      measured_at: new Date(String(r.measured_at)).toISOString(),
    }))
  );
});

app.post('/api/user/battery-health', requireAuth, async (req: AuthedRequest, res: Response) => {
  const batterySerial = String(req.body?.battery_serial || '').trim().slice(0, 80);
  const measurementSource = String(req.body?.measurement_source || '').trim().slice(0, 80);
  if (!batterySerial || !measurementSource) {
    res.status(400).json({ detail: 'battery_serial and measurement_source are required.' });
    return;
  }
  const numOrNull = (v: unknown) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const unit = await resolveOrCreateBatteryUnit(req.db!, batterySerial);
  const id = crypto.randomUUID();
  const inserted = await req.db!.query(
    `INSERT INTO battery_health_records (
       id, owner_user_id, battery_unit_id, battery_serial, voltage_v, temperature_c,
       capacity_mah, soc_pct, soh_pct, measurement_source, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      id,
      req.user!.id,
      unit.id,
      batterySerial,
      numOrNull(req.body?.voltage_v),
      numOrNull(req.body?.temperature_c),
      numOrNull(req.body?.capacity_mah),
      numOrNull(req.body?.soc_pct),
      numOrNull(req.body?.soh_pct),
      measurementSource,
      req.body?.notes ? String(req.body.notes).slice(0, 1000) : null,
    ]
  );
  const r = inserted.rows[0];
  res.status(201).json({
    id: r.id,
    battery_serial: r.battery_serial,
    voltage_v: r.voltage_v !== null ? Number(r.voltage_v) : null,
    temperature_c: r.temperature_c !== null ? Number(r.temperature_c) : null,
    capacity_mah: r.capacity_mah !== null ? Number(r.capacity_mah) : null,
    soc_pct: r.soc_pct !== null ? Number(r.soc_pct) : null,
    soh_pct: r.soh_pct !== null ? Number(r.soh_pct) : null,
    measurement_source: r.measurement_source,
    notes: r.notes,
    measured_at: new Date(String(r.measured_at)).toISOString(),
  });
});

app.get('/api/user/reports', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query(
    `SELECT r.*, i.battery_serial, i.photo_id
     FROM reports r
     LEFT JOIN inspections i ON i.id = r.inspection_id
     WHERE r.owner_user_id = $1
     ORDER BY r.created_at DESC
     LIMIT 200`,
    [req.user!.id]
  );
  res.json(
    rows.rows.map((r) => ({
      id: r.id,
      inspection_id: r.inspection_id,
      battery_serial: r.battery_serial ?? null,
      photo_id: r.photo_id ?? null,
      report_number: r.report_number,
      title: r.title,
      overall_status: r.overall_status,
      file_size_bytes: Number(r.file_size_bytes),
      sha256: r.sha256,
      created_at: new Date(String(r.created_at)).toISOString(),
    }))
  );
});

app.get('/api/user/reports/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rRes = await req.db!.query(
    `SELECT * FROM reports WHERE id = $1 AND (owner_user_id = $2 OR $3 = 'Administrator') LIMIT 1`,
    [req.params.id, req.user!.id, req.user!.role]
  );
  const r = rRes.rows[0];
  if (!r) {
    res.status(404).json({ detail: 'Report not found.' });
    return;
  }
  res.json({
    id: r.id,
    inspection_id: r.inspection_id,
    report_number: r.report_number,
    title: r.title,
    overall_status: r.overall_status,
    file_size_bytes: Number(r.file_size_bytes),
    sha256: r.sha256,
    created_at: new Date(String(r.created_at)).toISOString(),
  });
});

app.get('/api/user/reports/:id/download', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rRes = await req.db!.query(
    `SELECT * FROM reports WHERE id = $1 AND (owner_user_id = $2 OR $3 = 'Administrator') LIMIT 1`,
    [req.params.id, req.user!.id, req.user!.role]
  );
  const rep = rRes.rows[0];
  if (!rep) {
    res.status(404).json({ detail: 'Report not found.' });
    return;
  }

  let pdfBytes: Buffer;
  try {
    pdfBytes = readPrivateReportPdf(String(rep.storage_key));
  } catch {
    // Regenerate valid PDF on demand from database record if local file was cleared
    const inspRes = await req.db!.query('SELECT * FROM inspections WHERE id = $1 LIMIT 1', [rep.inspection_id]);
    const insp = inspRes.rows[0];
    if (!insp) {
      res.status(404).json({ detail: 'Underlying inspection record not found.' });
      return;
    }
    const dets = await req.db!.query('SELECT class_name, confidence, verification_status FROM detections WHERE inspection_id = $1', [insp.id]);
    const ownerRes = await req.db!.query('SELECT full_name, email FROM users WHERE id = $1 LIMIT 1', [rep.owner_user_id]);
    const owner = ownerRes.rows[0];
    let imgBuf: Buffer | null = null;
    let imgFilename: string | null = null;
    if (insp.photo_id) {
      const photoRes = await req.db!.query<{ storage_key: string; original_filename: string }>(
        'SELECT storage_key, original_filename FROM uploaded_photos WHERE id = $1 AND deleted_at IS NULL LIMIT 1',
        [insp.photo_id]
      );
      if (photoRes.rows[0]) {
        try {
          imgBuf = readPrivateUserPhoto(photoRes.rows[0].storage_key);
          imgFilename = photoRes.rows[0].original_filename;
        } catch {
          imgBuf = null;
        }
      }
    }
    pdfBytes = await generateInspectionPdf({
      reportNumber: String(rep.report_number),
      inspectionId: String(insp.id),
      batterySerial: String(insp.battery_serial || 'N/A'),
      ownerName: String(owner?.full_name || 'User'),
      ownerEmail: String(owner?.email || 'unknown'),
      modelVersion: String(insp.model_version_name || 'unknown'),
      overallStatus: String(insp.overall_status),
      polarityStatus: insp.polarity_status ? String(insp.polarity_status) : null,
      orientationSummary: insp.orientation_summary ? String(insp.orientation_summary) : null,
      inferenceMs: Number(insp.inference_ms || 0),
      createdAt: new Date(String(insp.created_at)).toISOString(),
      imageBuffer: imgBuf,
      imageFilename: imgFilename,
      detections: dets.rows.map((d) => ({
        class_name: String(d.class_name),
        confidence: Number(d.confidence),
        verification_status: String(d.verification_status),
      })),
    });
    const saved = savePrivateReportPdf(String(rep.owner_user_id), pdfBytes);
    await req.db!.query(
      'UPDATE reports SET storage_key = $1, sha256 = $2, file_size_bytes = $3 WHERE id = $4',
      [saved.storageKey, saved.sha256, saved.sizeBytes, rep.id]
    );
  }

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${String(rep.report_number)}.pdf"`);
  res.send(pdfBytes);
});

// =========================================================================
// ADMIN PORTAL (strict Administrator RBAC)
// =========================================================================

app.get('/api/admin/dashboard', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const pool = req.db!;
  const ai = getAiModelStatus();
  const [users, guests, inspections, datasets, jobs, models, alerts, audits] = await Promise.all([
    pool.query<{ total: string; active: string }>(
      `SELECT COUNT(*)::text AS total, COUNT(*) FILTER (WHERE is_active = TRUE)::text AS active FROM users`
    ),
    pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM guest_sessions`),
    pool.query<{ cnt: string; passed: string; failed: string }>(
      `SELECT COUNT(*)::text AS cnt,
              COUNT(*) FILTER (WHERE overall_status = 'PASS')::text AS passed,
              COUNT(*) FILTER (WHERE overall_status = 'FAIL')::text AS failed
       FROM inspections`
    ),
    pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM datasets`),
    pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM training_jobs`),
    pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM model_versions`),
    pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM alerts WHERE acknowledged = FALSE`),
    pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM audit_logs`),
  ]);

  res.json({
    total_users: Number(users.rows[0]?.total || 0),
    active_users: Number(users.rows[0]?.active || 0),
    guest_sessions: Number(guests.rows[0]?.cnt || 0),
    total_inspections: Number(inspections.rows[0]?.cnt || 0),
    passed_inspections: Number(inspections.rows[0]?.passed || 0),
    failed_inspections: Number(inspections.rows[0]?.failed || 0),
    total_datasets: Number(datasets.rows[0]?.cnt || 0),
    training_jobs: Number(jobs.rows[0]?.cnt || 0),
    models_count: Number(models.rows[0]?.cnt || 0),
    open_alerts: Number(alerts.rows[0]?.cnt || 0),
    audit_logs: Number(audits.rows[0]?.cnt || 0),
    active_model_version: ai.active_model_version,
    model_loaded: ai.loaded,
  });
});

app.get('/api/admin/users', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const search = String(req.query.search || '').trim();
  const rows = search
    ? await req.db!.query(
        `SELECT u.*, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.email ILIKE $1 OR u.full_name ILIKE $1 OR u.operator_code ILIKE $1
         ORDER BY u.created_at DESC`,
        [`%${search}%`]
      )
    : await req.db!.query(
        `SELECT u.*, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id
         ORDER BY u.created_at DESC`
      );
  res.json(rows.rows.map((r) => serializeUser(r, String(r.role_name))));
});

app.patch('/api/admin/users/:id/status', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const isActive = Boolean(req.body?.is_active);
  const targetId = req.params.id;
  if (targetId === req.user!.id && !isActive) {
    res.status(400).json({ detail: 'Cannot deactivate your own Administrator account.' });
    return;
  }
  const updated = await req.db!.query(
    `UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING id`,
    [isActive, targetId]
  );
  if ((updated.rowCount || 0) === 0) {
    res.status(404).json({ detail: 'User not found.' });
    return;
  }
  if (!isActive) {
    await req.db!.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [targetId]);
  }
  const u = await loadUserById(req.db!, targetId);
  res.json(serializeUser(u! as unknown as Record<string, unknown>, u!.role));
});

app.patch('/api/admin/users/:id/role', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const roleName = String(req.body?.role || '');
  if (!(roleName in ROLE_PERMISSIONS)) {
    res.status(400).json({ detail: 'Invalid role name.' });
    return;
  }
  await ensureDefaultRoles(req.db!);
  const roleRes = await req.db!.query<{ id: string }>('SELECT id FROM roles WHERE name = $1 LIMIT 1', [roleName]);
  const roleId = roleRes.rows[0]?.id;
  if (!roleId) {
    res.status(404).json({ detail: 'Role not found.' });
    return;
  }
  const upd = await req.db!.query('UPDATE users SET role_id = $1, updated_at = NOW() WHERE id = $2 RETURNING id', [
    roleId,
    req.params.id,
  ]);
  if ((upd.rowCount || 0) === 0) {
    res.status(404).json({ detail: 'User not found.' });
    return;
  }
  const u = await loadUserById(req.db!, req.params.id);
  res.json(serializeUser(u! as unknown as Record<string, unknown>, u!.role));
});

app.get('/api/admin/guests', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query('SELECT * FROM guest_sessions ORDER BY created_at DESC LIMIT 200');
  res.json(
    rows.rows.map((g) => ({
      id: g.id,
      scans_count: Number(g.scans_count),
      temp_files_cleaned: Boolean(g.temp_files_cleaned),
      last_scan_at: g.last_scan_at ? new Date(String(g.last_scan_at)).toISOString() : null,
      expires_at: new Date(String(g.expires_at)).toISOString(),
      created_at: new Date(String(g.created_at)).toISOString(),
    }))
  );
});

app.get('/api/admin/inspections', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 25)));
  const offset = (page - 1) * pageSize;
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '').trim().toUpperCase();

  const conds: string[] = [];
  const params: unknown[] = [];
  if (search) {
    params.push(`%${search}%`);
    conds.push(`COALESCE(i.battery_serial, '') ILIKE $${params.length}`);
  }
  if (status && status !== 'ALL' && ['PASS', 'FAIL', 'HOLD'].includes(status)) {
    params.push(status);
    conds.push(`i.overall_status = $${params.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

  const totalRes = await req.db!.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM inspections i ${where}`,
    params
  );
  const rows = await req.db!.query(
    `SELECT i.*,
       (SELECT COUNT(*)::int FROM detections d WHERE d.inspection_id = i.id) AS detections_count
     FROM inspections i
     ${where}
     ORDER BY i.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );
  res.json({
    items: rows.rows.map((r) => ({
      id: r.id,
      battery_serial: r.battery_serial,
      photo_id: r.photo_id,
      model_version: r.model_version_name,
      overall_status: r.overall_status,
      polarity_status: r.polarity_status,
      orientation_summary: r.orientation_summary,
      inference_ms: Number(r.inference_ms || 0),
      detections_count: Number(r.detections_count || 0),
      created_at: new Date(String(r.created_at)).toISOString(),
    })),
    total: Number(totalRes.rows[0]?.cnt || 0),
    page,
    page_size: pageSize,
  });
});

app.get('/api/admin/inspections/:id', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const rowRes = await req.db!.query(`SELECT i.* FROM inspections i WHERE i.id = $1 LIMIT 1`, [req.params.id]);
  const row = rowRes.rows[0];
  if (!row) {
    res.status(404).json({ detail: 'Inspection not found.' });
    return;
  }
  const dets = await req.db!.query('SELECT * FROM detections WHERE inspection_id = $1', [row.id]);
  res.json({
    id: row.id,
    battery_serial: row.battery_serial,
    photo_id: row.photo_id,
    model_version: row.model_version_name,
    overall_status: row.overall_status,
    polarity_status: row.polarity_status,
    orientation_summary: row.orientation_summary,
    inference_ms: Number(row.inference_ms || 0),
    detections_count: dets.rows.length,
    detections: dets.rows,
    created_at: new Date(String(row.created_at)).toISOString(),
  });
});

app.get('/api/admin/analytics', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const dates = buildDateSeries(14);
  const map = new Map(dates.map((d) => [d, { date: d, passed: 0, failed: 0, hold: 0 }]));
  const rows = await req.db!.query<{ day: string; overall_status: string; cnt: string }>(
    `SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, overall_status, COUNT(*)::text AS cnt
     FROM inspections
     WHERE created_at >= NOW() - INTERVAL '14 days'
     GROUP BY day, overall_status`
  );
  for (const r of rows.rows) {
    const slot = map.get(r.day);
    if (!slot) continue;
    const c = Number(r.cnt);
    if (r.overall_status === 'PASS') slot.passed += c;
    else if (r.overall_status === 'FAIL') slot.failed += c;
    else slot.hold += c;
  }
  const [totalInsp, guestScans] = await Promise.all([
    req.db!.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM inspections'),
    req.db!.query<{ cnt: string }>('SELECT COALESCE(SUM(scans_count), 0)::text AS cnt FROM guest_sessions'),
  ]);
  res.json({
    daily_inspections: [...map.values()],
    total_inspections: Number(totalInsp.rows[0]?.cnt || 0),
    guest_scans_total: Number(guestScans.rows[0]?.cnt || 0),
  });
});

app.get('/api/admin/audit-logs', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size || 50)));
  const offset = (page - 1) * pageSize;
  const [totalRes, rows] = await Promise.all([
    req.db!.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM audit_logs'),
    req.db!.query('SELECT * FROM audit_logs ORDER BY sequence_number DESC LIMIT $1 OFFSET $2', [pageSize, offset]),
  ]);
  res.json({
    items: rows.rows.map((r) => ({
      ...r,
      created_at: new Date(String(r.created_at)).toISOString(),
    })),
    total: Number(totalRes.rows[0]?.cnt || 0),
  });
});

app.get('/api/admin/roles', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  await ensureDefaultRoles(req.db!);
  const [rolesRes, permCountRes] = await Promise.all([
    req.db!.query('SELECT * FROM roles ORDER BY name ASC'),
    req.db!.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM permissions'),
  ]);
  const totalSys = Number(permCountRes.rows[0]?.cnt || 0);
  res.json(
    rolesRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      permissions: getPermissionsForRole(String(r.name)),
      total_system_permissions: totalSys,
    }))
  );
});

app.get('/api/admin/workers', requireAuth, requireRole(['Administrator']), async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query('SELECT * FROM worker_devices ORDER BY created_at DESC');
  res.json(
    rows.rows.map((w) => ({
      id: w.id,
      device_code: w.device_code,
      name: w.name,
      device_type: w.device_type,
      status: w.status,
      capabilities: w.capabilities || {},
      last_heartbeat_at: w.last_heartbeat_at ? new Date(String(w.last_heartbeat_at)).toISOString() : null,
    }))
  );
});

// =========================================================================
// DASHBOARD, STATIONS, DATASETS, TRAINING, MODELS, SOP, ALERTS, AUDIT, USERS
// =========================================================================

app.get('/api/stations', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query('SELECT * FROM stations ORDER BY code ASC');
  res.json(rows.rows);
});

app.get('/api/dashboard/summary', requireAuth, async (req: AuthedRequest, res: Response) => {
  const pool = req.db!;
  const ai = await getEffectiveAiStatus();
  const [insp, dets, alerts, audits] = await Promise.all([
    pool.query<{
      total: string;
      passed: string;
      failed: string;
      hold: string;
      avg_ms: string | null;
    }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE overall_status = 'PASS')::text AS passed,
         COUNT(*) FILTER (WHERE overall_status = 'FAIL')::text AS failed,
         COUNT(*) FILTER (WHERE overall_status = 'HOLD')::text AS hold,
         AVG(inference_ms)::text AS avg_ms
       FROM inspections`
    ),
    pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM detections'),
    pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM alerts WHERE acknowledged = FALSE'),
    pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM audit_logs'),
  ]);

  res.json({
    total_assemblies: Number(insp.rows[0]?.total || 0),
    successful_assemblies: Number(insp.rows[0]?.passed || 0),
    failed_assemblies: Number(insp.rows[0]?.failed || 0),
    hold_assemblies: Number(insp.rows[0]?.hold || 0),
    components_detected: Number(dets.rows[0]?.cnt || 0),
    active_model_version: ai.active_model_version,
    model_available: ai.loaded,
    average_inspection_ms: insp.rows[0]?.avg_ms !== null ? Number(insp.rows[0].avg_ms) : null,
    open_alerts: Number(alerts.rows[0]?.cnt || 0),
    audit_record_count: Number(audits.rows[0]?.cnt || 0),
  });
});

app.get('/api/dashboard/analytics', requireAuth, async (req: AuthedRequest, res: Response) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days || 14)));
  const dates = buildDateSeries(days);
  const dailyMap = new Map(dates.map((d) => [d, { date: d, passed: 0, failed: 0, hold: 0 }]));
  const rows = await req.db!.query<{ day: string; overall_status: string; cnt: string }>(
    `SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, overall_status, COUNT(*)::text AS cnt
     FROM inspections
     WHERE created_at >= NOW() - ($1::text || ' days')::interval
     GROUP BY day, overall_status`,
    [days]
  );
  for (const r of rows.rows) {
    const slot = dailyMap.get(r.day);
    if (!slot) continue;
    const c = Number(r.cnt);
    if (r.overall_status === 'PASS') slot.passed += c;
    else if (r.overall_status === 'FAIL') slot.failed += c;
    else slot.hold += c;
  }

  const errDist = await req.db!.query<{ verification_status: string; cnt: string }>(
    `SELECT verification_status, COUNT(*)::text AS cnt
     FROM detections
     WHERE verification_status <> 'VERIFIED'
     GROUP BY verification_status`
  );

  res.json({
    daily_verifications: [...dailyMap.values()],
    component_error_distribution: errDist.rows.map((r) => ({ error_type: r.verification_status, count: Number(r.cnt) })),
    hourly_activity: [],
    detection_performance: [],
  });
});

app.get('/api/datasets', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query(
    `SELECT d.id, d.name, d.description, d.created_at,
       v.version, v.image_count, v.annotated_count, v.invalid_count, v.duplicate_count,
       v.train_split_pct, v.val_split_pct, v.test_split_pct, v.storage_path, v.status,
       v.classes, v.validation_issues
     FROM datasets d
     LEFT JOIN LATERAL (
       SELECT * FROM dataset_versions dv WHERE dv.dataset_id = d.id ORDER BY dv.created_at DESC LIMIT 1
     ) v ON TRUE
     ORDER BY d.created_at DESC`
  );
  res.json(
    rows.rows.map((r) => ({
      id: r.id,
      name: r.name,
      version: r.version || 'v1.0',
      description: r.description,
      image_count: Number(r.image_count || 0),
      annotated_count: Number(r.annotated_count || 0),
      invalid_count: Number(r.invalid_count || 0),
      duplicate_count: Number(r.duplicate_count || 0),
      train_split_pct: Number(r.train_split_pct || 70),
      val_split_pct: Number(r.val_split_pct || 20),
      test_split_pct: Number(r.test_split_pct || 10),
      storage_path: r.storage_path || '',
      status: r.status || 'validating',
      classes: r.classes || [],
      validation_issues: r.validation_issues || [],
      created_at: new Date(String(r.created_at)).toISOString(),
    }))
  );
});

app.post('/api/datasets/upload', requireAuth, requirePermission('datasets:manage'), (_req, res) => {
  res.status(501).json({ detail: 'Dataset archive validation/training requires Python Ultralytics runtime (not available in AI Studio Node.js container).' });
});

app.get('/api/datasets/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const dsRes = await req.db!.query(
    `SELECT d.id, d.name, d.description, d.created_at,
       v.id AS version_id, v.version, v.image_count, v.annotated_count, v.invalid_count, v.duplicate_count,
       v.train_split_pct, v.val_split_pct, v.test_split_pct, v.storage_path, v.status,
       v.classes, v.validation_issues
     FROM datasets d
     LEFT JOIN LATERAL (
       SELECT * FROM dataset_versions dv WHERE dv.dataset_id = d.id ORDER BY dv.created_at DESC LIMIT 1
     ) v ON TRUE
     WHERE d.id = $1
     LIMIT 1`,
    [req.params.id]
  );
  const r = dsRes.rows[0];
  if (!r) {
    res.status(404).json({ detail: 'Dataset not found.' });
    return;
  }
  const imagesRes = r.version_id
    ? await req.db!.query('SELECT * FROM dataset_images WHERE dataset_version_id = $1 ORDER BY created_at DESC LIMIT 500', [r.version_id])
    : { rows: [] as Record<string, unknown>[] };

  res.json({
    dataset: {
      id: r.id,
      name: r.name,
      version: r.version || 'v1.0',
      description: r.description,
      image_count: Number(r.image_count || 0),
      annotated_count: Number(r.annotated_count || 0),
      invalid_count: Number(r.invalid_count || 0),
      duplicate_count: Number(r.duplicate_count || 0),
      train_split_pct: Number(r.train_split_pct || 70),
      val_split_pct: Number(r.val_split_pct || 20),
      test_split_pct: Number(r.test_split_pct || 10),
      storage_path: r.storage_path || '',
      status: r.status || 'validating',
      classes: r.classes || [],
      validation_issues: r.validation_issues || [],
      created_at: new Date(String(r.created_at)).toISOString(),
    },
    images: imagesRes.rows.map((img) => ({
      id: img.id,
      dataset_id: r.id,
      filename: img.filename,
      split: img.split,
      sha256: img.sha256,
      annotation_count: Number(img.annotation_count || 0),
      is_valid: Boolean(img.is_valid),
      validation_errors: img.validation_errors || [],
      preview_url: '',
      raw_annotation: img.raw_annotation ?? null,
    })),
  });
});

app.post('/api/datasets/:id/validate', requireAuth, requirePermission('datasets:manage'), async (req: AuthedRequest, res: Response) => {
  const dsRes = await req.db!.query(
    `SELECT d.id, d.name, d.description, d.created_at,
       v.id AS version_id, v.version, v.image_count, v.annotated_count, v.invalid_count, v.duplicate_count,
       v.train_split_pct, v.val_split_pct, v.test_split_pct, v.storage_path, v.status,
       v.classes, v.validation_issues
     FROM datasets d
     LEFT JOIN LATERAL (
       SELECT * FROM dataset_versions dv WHERE dv.dataset_id = d.id ORDER BY dv.created_at DESC LIMIT 1
     ) v ON TRUE
     WHERE d.id = $1
     LIMIT 1`,
    [req.params.id]
  );
  const r = dsRes.rows[0];
  if (!r) {
    res.status(404).json({ detail: 'Dataset not found.' });
    return;
  }
  const issues: string[] = [];
  let status = 'ready';
  if (r.version_id) {
    const counts = await req.db!.query<{ total: string; invalid: string; annotated: string }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE is_valid = FALSE)::text AS invalid,
         COUNT(*) FILTER (WHERE annotation_count > 0)::text AS annotated
       FROM dataset_images WHERE dataset_version_id = $1`,
      [r.version_id]
    );
    const total = Number(counts.rows[0]?.total || 0);
    const invalid = Number(counts.rows[0]?.invalid || 0);
    if (total === 0) {
      issues.push('No image records found in this dataset version.');
      status = 'invalid';
    }
    if (invalid > 0) {
      issues.push(`${invalid} image record(s) failed validation.`);
      status = 'invalid';
    }
    await req.db!.query(
      `UPDATE dataset_versions SET status = $1, image_count = $2, invalid_count = $3, annotated_count = $4, validation_issues = $5 WHERE id = $6`,
      [status, total, invalid, Number(counts.rows[0]?.annotated || 0), JSON.stringify(issues), r.version_id]
    );
  }
  res.json({
    id: r.id,
    name: r.name,
    version: r.version || 'v1.0',
    description: r.description,
    image_count: Number(r.image_count || 0),
    annotated_count: Number(r.annotated_count || 0),
    invalid_count: Number(r.invalid_count || 0),
    duplicate_count: Number(r.duplicate_count || 0),
    train_split_pct: Number(r.train_split_pct || 70),
    val_split_pct: Number(r.val_split_pct || 20),
    test_split_pct: Number(r.test_split_pct || 10),
    storage_path: r.storage_path || '',
    status,
    classes: r.classes || [],
    validation_issues: issues,
    created_at: new Date(String(r.created_at)).toISOString(),
  });
});

app.delete('/api/datasets/:id', requireAuth, requirePermission('datasets:manage'), async (req: AuthedRequest, res: Response) => {
  const del = await req.db!.query('DELETE FROM datasets WHERE id = $1 RETURNING id', [req.params.id]);
  if ((del.rowCount || 0) === 0) {
    res.status(404).json({ detail: 'Dataset not found.' });
    return;
  }
  res.json({ deleted: true, id: req.params.id });
});

app.get('/api/training/jobs', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query(
    `SELECT j.*, dv.dataset_id, dv.version AS dataset_version
     FROM training_jobs j
     LEFT JOIN dataset_versions dv ON dv.id = j.dataset_version_id
     ORDER BY j.created_at DESC`
  );
  res.json(
    rows.rows.map((j) => ({
      ...j,
      created_at: new Date(String(j.created_at)).toISOString(),
      updated_at: new Date(String(j.updated_at)).toISOString(),
    }))
  );
});

app.get('/api/training/jobs/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const jobRes = await req.db!.query(
    `SELECT j.*, dv.dataset_id, dv.version AS dataset_version
     FROM training_jobs j
     LEFT JOIN dataset_versions dv ON dv.id = j.dataset_version_id
     WHERE j.id = $1
     LIMIT 1`,
    [req.params.id]
  );
  const job = jobRes.rows[0];
  if (!job) {
    res.status(404).json({ detail: 'Training job not found.' });
    return;
  }
  const metricsRes = await req.db!.query(
    `SELECT epoch, train_loss, val_loss, precision, recall, f1_score, map50, map50_95, recorded_at
     FROM training_metrics WHERE job_id = $1 ORDER BY epoch ASC`,
    [job.id]
  );
  res.json({
    job: {
      ...job,
      created_at: new Date(String(job.created_at)).toISOString(),
      updated_at: new Date(String(job.updated_at)).toISOString(),
    },
    metrics: metricsRes.rows.map((m) => ({
      ...m,
      recorded_at: new Date(String(m.recorded_at)).toISOString(),
    })),
    logs: job.error_message ? [String(job.error_message)] : [],
  });
});

app.post('/api/training/jobs/:id/cancel', requireAuth, requirePermission('training:manage'), async (req: AuthedRequest, res: Response) => {
  const upd = await req.db!.query(
    `UPDATE training_jobs SET status = 'cancelled', updated_at = NOW() WHERE id = $1 RETURNING *`,
    [req.params.id]
  );
  if (!upd.rows[0]) {
    res.status(404).json({ detail: 'Training job not found.' });
    return;
  }
  const j = upd.rows[0];
  res.json({
    ...j,
    created_at: new Date(String(j.created_at)).toISOString(),
    updated_at: new Date(String(j.updated_at)).toISOString(),
  });
});

app.post('/api/training/start', requireAuth, requirePermission('training:manage'), (_req, res) => {
  res.status(503).json({
    detail: 'YOLO model training is unsupported inside AI Studio Node.js runtime (requires PyTorch + Ultralytics GPU/CPU worker).',
  });
});

app.get('/api/models', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query(
    `SELECT mv.*, m.name AS model_name, m.architecture
     FROM model_versions mv
     JOIN models m ON m.id = mv.model_id
     ORDER BY mv.created_at DESC`
  );
  res.json(
    rows.rows.map((m) => ({
      ...m,
      created_at: new Date(String(m.created_at)).toISOString(),
    }))
  );
});

app.post('/api/models/:id/evaluate', requireAuth, requirePermission('models:manage'), async (req: AuthedRequest, res: Response) => {
  const row = await req.db!.query('SELECT id FROM model_versions WHERE id = $1 LIMIT 1', [req.params.id]);
  if ((row.rowCount || 0) === 0) {
    res.status(404).json({ detail: 'Model version not found.' });
    return;
  }
  res.status(503).json({
    detail: 'Model evaluation requires PyTorch + Ultralytics or ONNX Runtime on a worker node (not available in AI Studio Node.js container).',
  });
});

app.post('/api/models/:id/export-onnx', requireAuth, requirePermission('models:manage'), async (req: AuthedRequest, res: Response) => {
  const row = await req.db!.query('SELECT id FROM model_versions WHERE id = $1 LIMIT 1', [req.params.id]);
  if ((row.rowCount || 0) === 0) {
    res.status(404).json({ detail: 'Model version not found.' });
    return;
  }
  res.status(503).json({
    detail: 'ONNX export requires Python Ultralytics runtime on an external worker node.',
  });
});

app.post('/api/models/:id/activate', requireAuth, requirePermission('models:manage'), async (req: AuthedRequest, res: Response) => {
  const rowRes = await req.db!.query(
    `SELECT mv.*, m.name AS model_name, m.architecture
     FROM model_versions mv JOIN models m ON m.id = mv.model_id
     WHERE mv.id = $1 LIMIT 1`,
    [req.params.id]
  );
  const m = rowRes.rows[0];
  if (!m) {
    res.status(404).json({ detail: 'Model version not found.' });
    return;
  }
  const ai = getAiModelStatus();
  if (!ai.weights_on_disk && !m.onnx_path && !m.artifact_path) {
    res.status(400).json({ detail: 'Cannot activate model version without deployed weight files on disk.' });
    return;
  }
  const client = await req.db!.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE model_versions SET deployment_status = 'staged' WHERE deployment_status = 'active'`);
    const upd = await client.query(
      `UPDATE model_versions SET deployment_status = 'active' WHERE id = $1 RETURNING *`,
      [m.id]
    );
    await client.query('COMMIT');
    res.json({
      ...upd.rows[0],
      model_name: m.model_name,
      architecture: m.architecture,
      created_at: new Date(String(upd.rows[0].created_at)).toISOString(),
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

app.post('/api/models/:id/rollback', requireAuth, requirePermission('models:manage'), async (req: AuthedRequest, res: Response) => {
  const rowRes = await req.db!.query(
    `SELECT mv.*, m.name AS model_name, m.architecture
     FROM model_versions mv JOIN models m ON m.id = mv.model_id
     WHERE mv.id = $1 LIMIT 1`,
    [req.params.id]
  );
  const m = rowRes.rows[0];
  if (!m) {
    res.status(404).json({ detail: 'Model version not found.' });
    return;
  }
  const client = await req.db!.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE model_versions SET deployment_status = 'archived' WHERE id = $1`, [m.id]);
    const prev = await client.query(
      `SELECT mv.*, m2.name AS model_name, m2.architecture
       FROM model_versions mv JOIN models m2 ON m2.id = mv.model_id
       WHERE mv.id <> $1 AND mv.deployment_status IN ('validated', 'staged', 'archived')
       ORDER BY mv.created_at DESC LIMIT 1`,
      [m.id]
    );
    if (prev.rows[0]) {
      await client.query(`UPDATE model_versions SET deployment_status = 'active' WHERE id = $1`, [prev.rows[0].id]);
    }
    await client.query('COMMIT');
    res.json({
      ...m,
      deployment_status: 'archived',
      created_at: new Date(String(m.created_at)).toISOString(),
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

app.post('/api/inspection/image', requireAuth, requirePermission('inspection:run'), upload.single('file'), async (req: AuthedRequest, res: Response) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: 'An image file upload is required.' });
    return;
  }
  if (file.buffer.length > config.maxAiImageUploadMb * 1024 * 1024) {
    res.status(413).json({
      detail: `Image exceeds the ${config.maxAiImageUploadMb} MB limit for Groq Vision analysis.`,
    });
    return;
  }
  let validated: { contentType: string; ext: string };
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'Invalid image upload.' });
    return;
  }

  const batterySerial = String(req.body?.battery_serial || '').trim().slice(0, 80);
  if (!batterySerial) {
    res.status(400).json({ detail: 'battery_serial is required.' });
    return;
  }
  const stationCode = String(req.body?.station_code || 'STN-A01').trim().slice(0, 40) || 'STN-A01';
  const sopStepNumber = Math.max(1, Number(req.body?.sop_step_number || 1));

  const infRes = await forwardImageToInferenceService({
    fileBuffer: file.buffer,
    filename: file.originalname || `frame${validated.ext}`,
    mimetype: validated.contentType,
    batterySerial,
    stationCode,
    sopStepNumber,
  });
  if (!infRes.ok) {
    res.status(infRes.status).json({
      detail: infRes.detail,
      ai_model_status: infRes.ai_model_status,
      ai_model_label: infRes.ai_model_label,
    });
    return;
  }

  const saved = await persistUserInspectionAndReport(req.db!, {
    user: req.user!,
    raw: file.buffer,
    filename: file.originalname || `frame${validated.ext}`,
    contentType: validated.contentType,
    ext: validated.ext,
    batterySerial,
    stationCode,
    sopStepNumber,
    inf: infRes.data,
  });
  res.json({
    ...saved,
    station_id: stationCode,
    image_quality: infRes.data.image_quality ?? null,
    recommendations: infRes.data.recommendations ?? [],
    detected_components: infRes.data.detected_components ?? [],
    human_review_required: infRes.data.human_review_required ?? false,
    human_review_reason: infRes.data.human_review_reason ?? null,
    detections: infRes.data.detections.map((d) => ({
      class_id: d.class_id,
      class_name: d.class_name,
      confidence: d.confidence,
      bbox_xyxy: d.bbox_xyxy,
      is_localized: Boolean(d.is_localized),
      location: d.location ?? null,
      explanation: d.explanation ?? null,
      severity: d.severity ?? null,
      expected_position: null,
      detected_position: d.location ?? null,
      orientation_deg: d.orientation_deg ?? null,
      expected_angle_deg: d.expected_angle_deg ?? null,
      angle_error_deg: d.angle_error_deg ?? null,
      verification_status: d.verification_status,
    })),
  });
});

app.post('/api/inspection/start', requireAuth, async (req: AuthedRequest, res: Response) => {
  const unit = await resolveOrCreateBatteryUnit(req.db!, req.body?.battery_serial);
  res.json({
    session_id: crypto.randomUUID(),
    battery_serial: unit.serial,
    status: 'active',
  });
});

app.post('/api/inspection/stop', requireAuth, (req: AuthedRequest, res: Response) => {
  res.json({
    session_id: String(req.body?.session_id || ''),
    status: 'stopped',
  });
});

const listInspectionsHandler = async (req: AuthedRequest, res: Response) => {
  const search = String(req.query.search || '').trim();
  const status = String(req.query.status || '').trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 20)));
  const offset = (page - 1) * pageSize;

  const conds: string[] = [];
  const params: unknown[] = [];
  if (req.user!.role !== 'Administrator' && req.user!.role !== 'Auditor' && req.user!.role !== 'Quality Inspector') {
    params.push(req.user!.operator_code);
    conds.push(`operator_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conds.push(`battery_serial ILIKE $${params.length}`);
  }
  if (status && status !== 'ALL') {
    params.push(status);
    conds.push(`overall_status = $${params.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const totalRes = await req.db!.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM verification_records ${where}`, params);
  const rows = await req.db!.query(
    `SELECT * FROM verification_records ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );

  res.json({
    items: rows.rows.map((r) => ({
      ...r,
      created_at: new Date(String(r.created_at)).toISOString(),
    })),
    total: Number(totalRes.rows[0]?.cnt || 0),
    page,
    page_size: pageSize,
  });
};

app.get('/api/inspections', requireAuth, listInspectionsHandler);
app.get('/api/inspection/history', requireAuth, listInspectionsHandler);

app.get('/api/sop', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sops = await req.db!.query('SELECT * FROM sop_definitions ORDER BY created_at DESC');
  const results = [];
  for (const sop of sops.rows) {
    const steps = await req.db!.query('SELECT * FROM sop_steps WHERE sop_id = $1 ORDER BY step_number ASC', [sop.id]);
    results.push({
      ...sop,
      steps: steps.rows,
      created_at: new Date(String(sop.created_at)).toISOString(),
    });
  }
  res.json(results);
});

app.get('/api/sop/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sopRes = await req.db!.query('SELECT * FROM sop_definitions WHERE id = $1 LIMIT 1', [req.params.id]);
  const sop = sopRes.rows[0];
  if (!sop) {
    res.status(404).json({ detail: 'SOP definition not found.' });
    return;
  }
  const steps = await req.db!.query('SELECT * FROM sop_steps WHERE sop_id = $1 ORDER BY step_number ASC', [sop.id]);
  res.json({
    ...sop,
    steps: steps.rows,
    created_at: new Date(String(sop.created_at)).toISOString(),
  });
});

app.post('/api/sop/verify-step', requireAuth, async (req: AuthedRequest, res: Response) => {
  const sopId = String(req.body?.sop_id || '');
  const stepNumber = Number(req.body?.step_number || 0);
  const batterySerial = String(req.body?.battery_serial || '').trim();
  const overrideReason = req.body?.override_reason ? String(req.body.override_reason).trim() : null;

  if (!sopId || !stepNumber || !batterySerial) {
    res.status(400).json({ detail: 'sop_id, step_number, and battery_serial are required.' });
    return;
  }
  if (overrideReason && !req.user!.permissions.includes('sop:override')) {
    res.status(403).json({ detail: 'Role does not have sop:override permission.' });
    return;
  }
  const sopRes = await req.db!.query('SELECT * FROM sop_definitions WHERE id = $1 LIMIT 1', [sopId]);
  const sop = sopRes.rows[0];
  if (!sop) {
    res.status(404).json({ detail: 'SOP definition not found.' });
    return;
  }

  const audit = await appendAuditRecord(req.db!, {
    battery_serial: batterySerial,
    operator_id: req.user!.operator_code,
    station_id: 'STN-01',
    sop_version: String(sop.version),
    assembly_step: `step_${stepNumber}`,
    detection_result: overrideReason ? `OVERRIDDEN: ${overrideReason}` : 'STEP_VERIFIED',
    confidence_score: null,
    model_version: 'manual',
    keyframe_hash: computeSha256(`sop:${sopId}:${stepNumber}:${batterySerial}:${Date.now()}`),
  });
  res.json({ status: overrideReason ? 'overridden' : 'verified', audit_hash: audit.current_hash });
});

app.get('/api/alerts', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query('SELECT * FROM alerts ORDER BY created_at DESC LIMIT 200');
  res.json(
    rows.rows.map((a) => ({
      ...a,
      created_at: new Date(String(a.created_at)).toISOString(),
    }))
  );
});

app.post('/api/alerts/:id/acknowledge', requireAuth, async (req: AuthedRequest, res: Response) => {
  const upd = await req.db!.query(
    `UPDATE alerts SET acknowledged = TRUE, acknowledged_by = $1 WHERE id = $2 RETURNING *`,
    [req.user!.operator_code, req.params.id]
  );
  if (!upd.rows[0]) {
    res.status(404).json({ detail: 'Alert not found.' });
    return;
  }
  res.json({ ...upd.rows[0], created_at: new Date(String(upd.rows[0].created_at)).toISOString() });
});

app.get('/api/audit', requireAuth, requirePermission('audit:read'), async (req: AuthedRequest, res: Response) => {
  const serial = String(req.query.serial || '').trim();
  const operator = String(req.query.operator || '').trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size || 50)));
  const offset = (page - 1) * pageSize;

  const conds: string[] = [];
  const params: unknown[] = [];
  if (serial) {
    params.push(`%${serial}%`);
    conds.push(`battery_serial ILIKE $${params.length}`);
  }
  if (operator) {
    params.push(`%${operator}%`);
    conds.push(`operator_id ILIKE $${params.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const [totalRes, rows] = await Promise.all([
    req.db!.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM audit_logs ${where}`, params),
    req.db!.query(
      `SELECT * FROM audit_logs ${where} ORDER BY sequence_number DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    ),
  ]);
  res.json({
    items: rows.rows.map((r) => ({ ...r, created_at: new Date(String(r.created_at)).toISOString() })),
    total: Number(totalRes.rows[0]?.cnt || 0),
  });
});

app.post('/api/audit/verify', requireAuth, requirePermission('audit:read'), async (req: AuthedRequest, res: Response) => {
  const report = await verifyAuditChain(req.db!);
  res.json(report);
});

app.get('/api/users', requireAuth, requirePermission('users:manage'), async (req: AuthedRequest, res: Response) => {
  const rows = await req.db!.query(
    `SELECT u.*, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.created_at DESC`
  );
  res.json(rows.rows.map((r) => serializeUser(r, String(r.role_name))));
});

app.post('/api/users', requireAuth, requirePermission('users:manage'), async (req: AuthedRequest, res: Response) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const fullName = String(req.body?.full_name || '').trim();
  const roleName = String(req.body?.role || 'User');
  const password = String(req.body?.password || '');
  const opReq = String(req.body?.operator_code || '').trim();

  if (!fullName || fullName.length < 2) {
    res.status(400).json({ detail: 'Full name is required.' });
    return;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ detail: 'A valid email address is required.' });
    return;
  }
  if (!(roleName in ROLE_PERMISSIONS)) {
    res.status(400).json({ detail: 'Invalid role.' });
    return;
  }
  const issues = validatePasswordStrength(password);
  if (issues.length > 0) {
    res.status(400).json({ detail: `Password must include: ${issues.join(', ')}.` });
    return;
  }
  await ensureDefaultRoles(req.db!);
  const dup = await req.db!.query('SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1', [email]);
  if ((dup.rowCount || 0) > 0) {
    res.status(409).json({ detail: 'An account with this email already exists.' });
    return;
  }
  const roleRes = await req.db!.query<{ id: string }>('SELECT id FROM roles WHERE name = $1 LIMIT 1', [roleName]);
  const roleId = roleRes.rows[0]?.id;
  if (!roleId) {
    res.status(404).json({ detail: 'Role not found.' });
    return;
  }
  const id = crypto.randomUUID();
  const opCode = await generateUniqueOperatorCode(req.db!, fullName, opReq || undefined);
  const created = await req.db!.query(
    `INSERT INTO users (id, email, full_name, operator_code, password_hash, role_id, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,TRUE) RETURNING *`,
    [id, email, fullName, opCode, hashPassword(password), roleId]
  );
  res.status(201).json(serializeUser(created.rows[0], roleName));
});

app.patch('/api/users/:id', requireAuth, requirePermission('users:manage'), async (req: AuthedRequest, res: Response) => {
  const targetId = req.params.id;
  if (req.body?.role !== undefined) {
    const roleName = String(req.body.role);
    if (!(roleName in ROLE_PERMISSIONS)) {
      res.status(400).json({ detail: 'Invalid role.' });
      return;
    }
    const roleRes = await req.db!.query<{ id: string }>('SELECT id FROM roles WHERE name = $1 LIMIT 1', [roleName]);
    if (roleRes.rows[0]?.id) {
      await req.db!.query('UPDATE users SET role_id = $1, updated_at = NOW() WHERE id = $2', [
        roleRes.rows[0].id,
        targetId,
      ]);
    }
  }
  if (req.body?.is_active !== undefined) {
    const active = Boolean(req.body.is_active);
    if (targetId === req.user!.id && !active) {
      res.status(400).json({ detail: 'Cannot deactivate your own account.' });
      return;
    }
    await req.db!.query('UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2', [active, targetId]);
    if (!active) {
      await req.db!.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [targetId]);
    }
  }
  const u = await loadUserById(req.db!, targetId);
  if (!u) {
    res.status(404).json({ detail: 'User not found.' });
    return;
  }
  res.json(serializeUser(u as unknown as Record<string, unknown>, u.role));
});

// =========================================================================
// GROQ VISION AI — BATTERY IMAGE INSPECTION & PDF REPORT
// =========================================================================

interface CachedGroqReportEntry {
  result: GroqBatteryAnalysisResult;
  imageBuffer: Buffer;
  filename: string;
  contentType: string;
  ownerUserId: string | null;
  expiresAt: number;
}

const groqReportCache = new Map<string, CachedGroqReportEntry>();
const GROQ_REPORT_CACHE_TTL_MS = Math.min(60, Math.max(1, config.guestTempRetentionMinutes)) * 60 * 1000;

function pruneGroqReportCache(): void {
  const now = Date.now();
  for (const [key, entry] of groqReportCache.entries()) {
    if (entry.expiresAt <= now) groqReportCache.delete(key);
  }
  while (groqReportCache.size > 50) {
    const oldestKey = groqReportCache.keys().next().value;
    if (!oldestKey) break;
    groqReportCache.delete(oldestKey);
  }
}

const visionStatusHandler = async (req: Request, res: Response) => {
  const probe = req.query.probe !== 'false';
  const status = await getGroqVisionServiceStatus(probe);
  res.json(status);
};

app.get('/api/ai/vision-status', visionStatusHandler);
app.get('/api/ai/status', visionStatusHandler);

app.get('/api/ai/models', async (_req: Request, res: Response) => {
  const listing = await fetchVerifiedGroqVisionModels();
  if (!listing.ok) {
    res.status(listing.status).json({
      ok: false,
      models: [],
      selected_model: null,
      detail: listing.error,
    });
    return;
  }
  res.json({
    ok: true,
    models: listing.models,
    selected_model: listing.selectedModel,
    detail: `Verified ${listing.models.length} accessible Groq vision model(s).`,
  });
});

app.get('/api/ai/analyze-battery', async (_req: Request, res: Response) => {
  const status = await getGroqVisionServiceStatus(true);
  res.json({
    endpoint: '/api/ai/analyze-battery',
    method: 'POST',
    max_file_size_mb: config.maxAiImageUploadMb,
    allowed_formats: ['image/jpeg', 'image/png', 'image/webp'],
    ...status,
  });
});

async function resolveOptionalAuthedUser(req: Request): Promise<{ user: AuthedUser; pool: Pool } | null> {
  const pool = getPool();
  if (!pool) return null;
  const token = extractBearerToken(req);
  if (!token) return null;
  const decoded = verifyAccessToken(token);
  if (!decoded) return null;
  try {
    if (decoded.sid) {
      const sessRes = await pool.query<{ revoked_at: unknown; expires_at: unknown }>(
        `SELECT revoked_at, expires_at FROM sessions WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [decoded.sid, decoded.sub]
      );
      const sess = sessRes.rows[0];
      if (!sess || sess.revoked_at || new Date(String(sess.expires_at)).getTime() <= Date.now()) {
        return null;
      }
    }
    const user = await loadUserById(pool, decoded.sub);
    if (!user || !user.is_active) return null;
    return { user, pool };
  } catch {
    return null;
  }
}

async function persistUserGroqInspectionAndReport(
  pool: Pool,
  params: {
    user: AuthedUser;
    raw: Buffer;
    filename: string;
    contentType: string;
    ext: string;
    analysis: GroqBatteryAnalysisResult;
  }
): Promise<{ inspectionId: string; reportId: string; photoId: string }> {
  const { user, raw, filename, contentType, ext, analysis } = params;
  const savedPhoto = savePrivateUserPhoto(user.id, raw, ext);
  const photoId = crypto.randomUUID();
  const safeFilename = path.basename(filename || `groq_scan${ext}`).slice(0, 255);
  const mappedStatus: 'PASS' | 'FAIL' | 'HOLD' =
    analysis.inspection_status === 'POTENTIALLY_OK'
      ? 'PASS'
      : analysis.inspection_status === 'DEFECT_SUSPECTED'
        ? 'FAIL'
        : 'HOLD';

  const pdfBytes = await generateGroqBatteryReportPdf({
    analysis,
    imageBuffer: raw,
    imageFilename: safeFilename,
  });
  const savedRep = savePrivateReportPdf(user.id, pdfBytes);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO uploaded_photos (id, owner_user_id, storage_key, original_filename, content_type, file_size_bytes, sha256, is_temporary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE)`,
      [photoId, user.id, savedPhoto.storageKey, safeFilename, contentType, savedPhoto.sizeBytes, savedPhoto.sha256]
    );

    const unit = await resolveOrCreateBatteryUnit(client, analysis.battery_serial);
    const inspectionId = crypto.randomUUID();
    const createdAt = new Date(analysis.analyzed_at || Date.now());
    const inferenceMs = typeof analysis.inference_ms === 'number' ? analysis.inference_ms : 0;

    await client.query(
      `INSERT INTO inspections (
         id, owner_user_id, battery_unit_id, battery_serial, operator_id, photo_id, model_version_name,
         sop_step_number, keyframe_hash, inference_ms, aruco_markers_detected, homography_calibrated,
         polarity_status, orientation_summary, overall_status, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,FALSE,$11,$12,$13,$14)`,
      [
        inspectionId,
        user.id,
        unit.id,
        unit.serial,
        user.id,
        photoId,
        analysis.model.slice(0, 64),
        1,
        savedPhoto.sha256,
        inferenceMs,
        analysis.image_quality,
        analysis.inspection_summary.slice(0, 500),
        mappedStatus,
        createdAt.toISOString(),
      ]
    );

    const components = Array.isArray(analysis.components) ? analysis.components : [];
    const seenNames = new Set<string>();
    let detIdx = 0;

    for (const comp of components) {
      const box = comp.bounding_box;
      const hasValidBox =
        box &&
        Number.isFinite(box.x) &&
        Number.isFinite(box.y) &&
        Number.isFinite(box.width) &&
        Number.isFinite(box.height) &&
        box.width >= 0.02 &&
        box.height >= 0.02 &&
        !(box.width > 0.96 && box.height > 0.96);
      const xyxy: [number, number, number, number] = hasValidBox
        ? [
            Number(Math.max(0, Math.min(1, box.x)).toFixed(4)),
            Number(Math.max(0, Math.min(1, box.y)).toFixed(4)),
            Number(Math.max(0, Math.min(1, box.x + box.width)).toFixed(4)),
            Number(Math.max(0, Math.min(1, box.y + box.height)).toFixed(4)),
          ]
        : [0, 0, 1, 1];
      const safeName = (comp.name || 'Component').slice(0, 80);
      seenNames.add(safeName.toLowerCase());
      const desc = (comp.defect_description || (hasValidBox ? 'Localized region' : 'Not localized')).slice(0, 80);
      const conf =
        typeof comp.confidence === 'number' && Number.isFinite(comp.confidence)
          ? Math.max(0, Math.min(1, comp.confidence))
          : 0;
      await client.query(
        `INSERT INTO detections (
           id, inspection_id, class_id, class_name, confidence, bbox_xyxy,
           expected_position, detected_position, verification_status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          crypto.randomUUID(),
          inspectionId,
          detIdx++,
          safeName,
          conf,
          JSON.stringify(xyxy),
          hasValidBox ? 'VLM bbox' : 'Unlocalized',
          desc,
          comp.status,
        ]
      );
    }

    for (const defect of analysis.detected_defects) {
      const safeDefectName = (defect.name || 'Defect').slice(0, 80);
      if (seenNames.has(safeDefectName.toLowerCase())) continue;
      const box = defect.bounding_box;
      const xyxyFromDefect =
        Array.isArray(defect.bbox_xyxy) &&
        defect.bbox_xyxy.length === 4 &&
        defect.bbox_xyxy.every((n) => Number.isFinite(n))
          ? defect.bbox_xyxy
          : box &&
              Number.isFinite(box.x) &&
              Number.isFinite(box.y) &&
              Number.isFinite(box.width) &&
              Number.isFinite(box.height)
            ? ([box.x, box.y, box.x + box.width, box.y + box.height] as [number, number, number, number])
            : ([0, 0, 1, 1] as [number, number, number, number]);
      const clamped: [number, number, number, number] = [
        Number(Math.max(0, Math.min(1, xyxyFromDefect[0])).toFixed(4)),
        Number(Math.max(0, Math.min(1, xyxyFromDefect[1])).toFixed(4)),
        Number(Math.max(0, Math.min(1, xyxyFromDefect[2])).toFixed(4)),
        Number(Math.max(0, Math.min(1, xyxyFromDefect[3])).toFixed(4)),
      ];
      await client.query(
        `INSERT INTO detections (
           id, inspection_id, class_id, class_name, confidence, bbox_xyxy,
           expected_position, detected_position, verification_status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          crypto.randomUUID(),
          inspectionId,
          detIdx++,
          safeDefectName,
          typeof analysis.confidence === 'number' && Number.isFinite(analysis.confidence)
            ? Math.max(0, Math.min(1, analysis.confidence))
            : 0,
          JSON.stringify(clamped),
          (defect.location || 'Defect').slice(0, 80),
          (defect.explanation || defect.location || 'Defect suspected').slice(0, 80),
          defect.severity,
        ]
      );
    }

    await client.query(
      `INSERT INTO verification_records (
         id, battery_serial, operator_id, station_code, sop_version, step_number,
         model_version, inspection_id, overall_status, detections_count, avg_confidence, inference_ms, exception_reason
       ) VALUES ($1,$2,$3,'GROQ-VISION','vision-v1',1,$4,$5,$6,$7,$8,$9,$10)`,
      [
        crypto.randomUUID(),
        unit.serial,
        user.operator_code,
        analysis.model.slice(0, 48),
        inspectionId,
        mappedStatus,
        detIdx,
        analysis.confidence,
        inferenceMs,
        analysis.human_review_required ? analysis.human_review_reason.slice(0, 300) : null,
      ]
    );

    const reportId = crypto.randomUUID();
    await client.query(
      `INSERT INTO reports (id, owner_user_id, inspection_id, report_number, title, storage_key, sha256, file_size_bytes, overall_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        reportId,
        user.id,
        inspectionId,
        analysis.analysis_id,
        `Groq Vision Inspection - ${unit.serial}`,
        savedRep.storageKey,
        savedRep.sha256,
        savedRep.sizeBytes,
        mappedStatus,
      ]
    );

    await appendAuditRecord(client, {
      battery_serial: unit.serial,
      operator_id: user.operator_code,
      station_id: 'GROQ-VISION',
      sop_version: 'vision-v1',
      assembly_step: 'Groq Vision Inspection',
      detection_result: `${analysis.inspection_status} (${analysis.detected_defects.length} suspected defects)`,
      confidence_score: analysis.confidence,
      model_version: analysis.model.slice(0, 48),
      keyframe_hash: savedPhoto.sha256,
    });

    await client.query('COMMIT');
    return { inspectionId, reportId, photoId };
  } catch (err) {
    await client.query('ROLLBACK');
    deletePrivateUserPhoto(savedPhoto.storageKey);
    deletePrivateReportPdf(savedRep.storageKey);
    throw err;
  } finally {
    client.release();
  }
}

app.post('/api/ai/analyze-battery', scanRateLimit, upload.single('file'), async (req: Request, res: Response) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: 'An image file upload (JPG, JPEG, PNG, or WEBP) is required.' });
    return;
  }

  const maxAiBytes = config.maxAiImageUploadMb * 1024 * 1024;
  if (file.buffer.length > maxAiBytes) {
    res.status(400).json({
      detail: `Image exceeds the ${config.maxAiImageUploadMb} MB limit for Groq Vision analysis.`,
    });
    return;
  }

  let validated: { contentType: string; ext: string };
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : 'Invalid image file.' });
    return;
  }

  const dims = readImageDimensions(file.buffer, validated.contentType);
  if (!dims) {
    res.status(400).json({
      detail: 'Unable to read image dimensions. The image file may be corrupted or truncated.',
    });
    return;
  }
  if (dims.width < 32 || dims.height < 32) {
    res.status(400).json({
      detail: `Image dimensions (${dims.width}×${dims.height}px) are too small. Minimum required size is 32×32 pixels.`,
    });
    return;
  }

  const batterySerial = String(req.body?.battery_serial || '').trim().slice(0, 80) || null;
  const analysisId = `GVA-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const outcome = await analyzeBatteryWithGroq({
    imageBuffer: file.buffer,
    contentType: validated.contentType,
    batterySerial,
    analysisId,
  });

  if (!outcome.ok) {
    res.status(outcome.status).json({ detail: outcome.detail });
    return;
  }

  const authed = await resolveOptionalAuthedUser(req);

  pruneGroqReportCache();
  const safeName = path.basename(file.originalname || `battery${validated.ext}`).slice(0, 120);
  groqReportCache.set(outcome.result.analysis_id, {
    result: outcome.result,
    imageBuffer: file.buffer,
    filename: safeName,
    contentType: validated.contentType,
    ownerUserId: authed?.user.id ?? null,
    expiresAt: Date.now() + GROQ_REPORT_CACHE_TTL_MS,
  });

  let savedToAccount = false;
  let persistenceError: string | null = null;
  let savedMeta: { inspectionId: string; reportId: string; photoId: string } | null = null;
  if (authed) {
    try {
      savedMeta = await persistUserGroqInspectionAndReport(authed.pool, {
        user: authed.user,
        raw: file.buffer,
        filename: safeName,
        contentType: validated.contentType,
        ext: validated.ext,
        analysis: outcome.result,
      });
      savedToAccount = true;
    } catch (err) {
      persistenceError = 'Inspection completed, but saving to your account database history failed.';
      console.error('[ai-analyze-battery] Logged-in persistence error:', err instanceof Error ? err.message : err);
    }
  }

  res.json({
    ...outcome.result,
    saved_to_account: savedToAccount,
    ...(persistenceError ? { persistence_error: persistenceError } : {}),
    inspection_id: savedMeta?.inspectionId,
    report_id: savedMeta?.reportId,
    photo_id: savedMeta?.photoId,
    report_pdf_url: `/api/ai/reports/${outcome.result.analysis_id}/pdf`,
  });
});

app.get('/api/ai/reports/:id/pdf', async (req: Request, res: Response) => {
  pruneGroqReportCache();
  const reportId = String(req.params.id || '').trim();
  const cached = groqReportCache.get(reportId);
  if (!cached || cached.expiresAt <= Date.now()) {
    groqReportCache.delete(reportId);
    res.status(404).json({ detail: 'Inspection report not found or expired from temporary cache.' });
    return;
  }
  if (cached.ownerUserId) {
    const authed = await resolveOptionalAuthedUser(req);
    if (!authed || (authed.user.id !== cached.ownerUserId && authed.user.role !== 'Administrator')) {
      res.status(403).json({ detail: 'You do not have permission to access this report.' });
      return;
    }
  }
  try {
    const pdfBuffer = await generateGroqBatteryReportPdf({
      analysis: cached.result,
      imageBuffer: cached.imageBuffer,
      imageFilename: cached.filename,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="battguard-ai-report-${reportId}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    console.error('[ai-report-pdf] Error generating cached PDF:', err instanceof Error ? err.message : err);
    res.status(500).json({ detail: 'Unable to generate PDF inspection report.' });
  }
});

app.post('/api/ai/report-pdf', scanRateLimit, upload.single('file'), async (req: Request, res: Response) => {
  const rawAnalysis = req.body?.analysis;
  if (!rawAnalysis || typeof rawAnalysis !== 'string') {
    res.status(400).json({ detail: 'Structured analysis payload is required to generate the PDF report.' });
    return;
  }

  let parsed: GroqBatteryAnalysisResult;
  try {
    const obj = JSON.parse(rawAnalysis) as Partial<GroqBatteryAnalysisResult>;
    if (!obj || typeof obj !== 'object' || !obj.model || !obj.inspection_status) {
      res.status(400).json({ detail: 'Invalid analysis report structure.' });
      return;
    }
    const status =
      obj.inspection_status === 'POTENTIALLY_OK' ||
      obj.inspection_status === 'DEFECT_SUSPECTED' ||
      obj.inspection_status === 'NEEDS_REVIEW'
        ? obj.inspection_status
        : 'NEEDS_REVIEW';
    const mappedDefects = Array.isArray(obj.detected_defects)
      ? obj.detected_defects
          .filter((d) => d && typeof d === 'object')
          .slice(0, 25)
          .map((d) => ({
            name: String(d.name || 'Visual anomaly').slice(0, 120),
            location: String(d.location || 'Not localized').slice(0, 140),
            explanation: String(d.explanation || '').slice(0, 600),
            severity:
              d.severity === 'LOW' || d.severity === 'MEDIUM' || d.severity === 'HIGH' || d.severity === 'UNKNOWN'
                ? d.severity
                : ('UNKNOWN' as const),
            bounding_box:
              d.bounding_box &&
              typeof d.bounding_box === 'object' &&
              Number.isFinite(d.bounding_box.x) &&
              Number.isFinite(d.bounding_box.y) &&
              Number.isFinite(d.bounding_box.width) &&
              Number.isFinite(d.bounding_box.height)
                ? {
                    x: d.bounding_box.x,
                    y: d.bounding_box.y,
                    width: d.bounding_box.width,
                    height: d.bounding_box.height,
                  }
                : null,
            bbox_xyxy:
              Array.isArray(d.bbox_xyxy) &&
              d.bbox_xyxy.length === 4 &&
              d.bbox_xyxy.every((n) => typeof n === 'number' && Number.isFinite(n))
                ? (d.bbox_xyxy as [number, number, number, number])
                : null,
          }))
      : [];
    const mappedOverall =
      obj.overall_status === 'OK' || obj.overall_status === 'DEFECT' || obj.overall_status === 'NEEDS_REVIEW'
        ? obj.overall_status
        : status === 'POTENTIALLY_OK'
          ? 'OK'
          : status === 'DEFECT_SUSPECTED'
            ? 'DEFECT'
            : 'NEEDS_REVIEW';
    parsed = {
      analysis_id: String(obj.analysis_id || `GVA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`).slice(0, 64),
      provider: 'groq',
      model: String(obj.model).slice(0, 120),
      verified_models: Array.isArray(obj.verified_models) ? obj.verified_models.map(String).slice(0, 10) : [],
      analyzed_at: String(obj.analyzed_at || new Date().toISOString()),
      battery_serial: obj.battery_serial ? String(obj.battery_serial).slice(0, 80) : null,
      inspection_status: status,
      overall_status: mappedOverall,
      needs_review: Boolean(obj.needs_review ?? (mappedOverall === 'NEEDS_REVIEW' || obj.human_review_required)),
      components: Array.isArray(obj.components)
        ? obj.components
            .filter((c) => c && typeof c === 'object')
            .slice(0, 30)
            .map((c) => ({
              name: String(c.name || 'Component').slice(0, 120),
              confidence:
                typeof c.confidence === 'number' && Number.isFinite(c.confidence)
                  ? Math.max(0, Math.min(1, c.confidence))
                  : null,
              status:
                c.status === 'OK' || c.status === 'DEFECT' || c.status === 'NEEDS_REVIEW'
                  ? c.status
                  : ('NEEDS_REVIEW' as const),
              defect_description: c.defect_description ? String(c.defect_description).slice(0, 400) : null,
              bounding_box:
                c.bounding_box &&
                typeof c.bounding_box === 'object' &&
                Number.isFinite(c.bounding_box.x) &&
                Number.isFinite(c.bounding_box.y) &&
                Number.isFinite(c.bounding_box.width) &&
                Number.isFinite(c.bounding_box.height)
                  ? {
                      x: c.bounding_box.x,
                      y: c.bounding_box.y,
                      width: c.bounding_box.width,
                      height: c.bounding_box.height,
                    }
                  : null,
            }))
        : [],
      defects: mappedDefects,
      localization_note: String(
        obj.localization_note ||
          'Approximate VLM-assisted localization from Groq Vision — not a calibrated object detector.'
      ).slice(0, 400),
      inspection_summary: String(obj.inspection_summary || '').slice(0, 1500),
      detected_components: Array.isArray(obj.detected_components)
        ? obj.detected_components.map((x) => String(x).slice(0, 120)).slice(0, 30)
        : [],
      detected_defects: mappedDefects,
      recommendations: Array.isArray(obj.recommendations)
        ? obj.recommendations.map((x) => String(x).slice(0, 300)).slice(0, 20)
        : [],
      confidence: typeof obj.confidence === 'number' && Number.isFinite(obj.confidence) ? obj.confidence : null,
      image_quality: obj.image_quality === 'POOR' ? 'POOR' : 'GOOD',
      human_review_required: Boolean(obj.human_review_required),
      human_review_reason: String(obj.human_review_reason || 'Human review recommended before clearance.').slice(0, 600),
    };
  } catch {
    res.status(400).json({ detail: 'Malformed JSON in analysis payload.' });
    return;
  }

  let imgBuf: Buffer | null = null;
  let imgFilename: string | null = null;
  if (req.file) {
    try {
      validateImageUpload(req.file.buffer, req.file.mimetype, req.file.originalname);
      imgBuf = req.file.buffer;
      imgFilename = path.basename(req.file.originalname || 'battery-image.png').slice(0, 120);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Invalid uploaded image for PDF.' });
      return;
    }
  } else {
    pruneGroqReportCache();
    const cached = groqReportCache.get(parsed.analysis_id);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.ownerUserId) {
        const authed = await resolveOptionalAuthedUser(req);
        if (authed && (authed.user.id === cached.ownerUserId || authed.user.role === 'Administrator')) {
          imgBuf = cached.imageBuffer;
          imgFilename = cached.filename;
        }
      } else {
        imgBuf = cached.imageBuffer;
        imgFilename = cached.filename;
      }
    }
  }

  try {
    const pdfBuffer = await generateGroqBatteryReportPdf({
      analysis: parsed,
      imageBuffer: imgBuf,
      imageFilename: imgFilename,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="battguard-ai-report-${parsed.analysis_id.replace(/[^A-Za-z0-9_-]/g, '')}.pdf"`
    );
    res.send(pdfBuffer);
  } catch (err) {
    console.error('[ai-report-pdf] Failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ detail: 'Unable to generate PDF inspection report.' });
  }
});

// Unknown API routes return clean JSON 404 (never fall through to index.html)
app.all('/api/*', (_req, res) => {
  res.status(404).json({ detail: 'API endpoint not found.' });
});

// Global Express JSON error handler for malformed payloads, upload limit errors, and unhandled async failures
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ detail: `Uploaded file exceeds maximum allowed size (${config.maxImageUploadMb} MB).` });
      return;
    }
    res.status(400).json({ detail: `Upload error: ${err.message}` });
    return;
  }
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ detail: 'Malformed JSON request body.' });
    return;
  }
  console.error(`[api-error] ${req.method} ${req.originalUrl}:`, err instanceof Error ? err.message : err);
  if (req.originalUrl.startsWith('/api')) {
    res.status(500).json({ detail: 'Internal server error while processing your request.' });
    return;
  }
  res.status(500).send('Internal Server Error');
});

let serverBooted = false;

async function startServer() {
  if (serverBooted) {
    console.warn('[battguard] startServer() ignored because HTTP server is already booting/running.');
    return;
  }
  serverBooted = true;
  ensureStorageDirs();

  const cfgStatus = getDatabaseConfigStatus();
  console.log(
    `[battguard] Booting Node.js API (${APP_VERSION}) · noen_db=${cfgStatus.secret_presence.noen_db} · DATABASE_URL=${cfgStatus.secret_presence.DATABASE_URL}`
  );

  // Background guest temp file & temporary report cache cleanup
  const cleanupTimer = setInterval(() => {
    try {
      cleanupExpiredGuestFiles();
      pruneGroqReportCache();
    } catch {
      // ignore cleanup ticks
    }
  }, config.guestCleanupIntervalSeconds * 1000);
  cleanupTimer.unref();

  const envValidation = validateEnvironmentConfig();
  console.log(
    `[battguard] Env validation: valid=${envValidation.valid} · db=${envValidation.configuredFeatures.database} · groq=${envValidation.configuredFeatures.groqVision} · persistent_jwt=${envValidation.configuredFeatures.persistentJwtSecret} · cors_origins=${allowedOrigins.length}`
  );
  if (envValidation.missingRequired.length > 0) {
    console.warn(`[battguard] Missing required env vars: ${envValidation.missingRequired.join(', ')}`);
  }
  for (const w of envValidation.warnings) {
    console.warn(`[battguard] Config note: ${w}`);
  }

  const ai = getAiModelStatus();
  console.log(`[battguard] AI status: ${ai.label}`);

  // Serve built static dist/ whenever dist/index.html exists in production;
  // mount Vite middleware in non-NODE_ENV=production runs (prevents 503 if ENVIRONMENT=production is set in dev secrets without dist/)
  const distDir = path.resolve(__dirname, 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  const hasBuiltDist = fs.existsSync(distIndexPath);

  if (config.isProduction && hasBuiltDist) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(distIndexPath);
    });
  } else if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.get('*', (_req, res) => {
      res.status(503).send('Frontend build not found. Run npm run build first.');
    });
  }

  // Open HTTP port immediately so /api/health responds even while Neon cold-starts or Groq is unavailable
  const httpServer = app.listen(config.port, '0.0.0.0', () => {
    console.log(`[battguard] Listening on http://0.0.0.0:${config.port}`);
  });
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[battguard] HTTP server bind error on port ${config.port}: ${err.code || err.message}`);
    process.exit(1);
  });
  httpServer.requestTimeout = 90_000;
  httpServer.headersTimeout = 95_000;

  // Non-blocking startup initialization for Neon PostgreSQL and Groq Vision diagnostics
  void (async () => {
    if (cfgStatus.configured) {
      observedDiagnostics.database = {
        ...observedDiagnostics.database,
        status: 'initializing',
      };
      try {
        const schemaRes = await ensureSchema();
        const dbHealth = await inspectDatabaseHealth();
        recordDbHealthObservation(dbHealth);
        if (schemaRes.ok && dbHealth.connected) {
          console.log(
            `[battguard] Neon PostgreSQL SELECT 1 OK · tables=${dbHealth.total_tables} · ssl=${dbHealth.database_config.ssl_enforced} · source=${dbHealth.database_config.source_env}`
          );
        } else {
          console.warn(`[battguard] Startup DB warning: ${schemaRes.error || dbHealth.error || 'Database unreachable'}`);
        }
      } catch (err) {
        observedDiagnostics.database = {
          status: 'disconnected',
          configured: true,
          last_checked_at: new Date().toISOString(),
          error: err instanceof Error ? err.message : 'Database initialization failed.',
        };
        console.warn('[battguard] Startup DB init error:', err instanceof Error ? err.message : err);
      }
    } else {
      console.warn('[battguard] No database secret configured (noen_db / DATABASE_URL are MISSING in process env).');
    }

    try {
      const effectiveAi = await getEffectiveAiStatus();
      recordAiHealthObservation(effectiveAi);
      console.log(`[battguard] Groq Vision check: ${effectiveAi.label}`);
    } catch (err) {
      console.warn('[battguard] Startup Groq Vision probe error:', err instanceof Error ? err.message : err);
    }
  })();

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[battguard] Received ${signal}; closing HTTP server and database pool...`);
    clearInterval(cleanupTimer);
    const forceTimer = setTimeout(() => {
      console.error('[battguard] Forced exit after shutdown timeout.');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    httpServer.close(async () => {
      await closePool();
      clearTimeout(forceTimer);
      console.log('[battguard] Clean shutdown complete.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    console.error('[battguard] Unhandled promise rejection:', reason instanceof Error ? reason.message : String(reason));
  });
}

startServer().catch((err) => {
  console.error('[battguard] Fatal startup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
