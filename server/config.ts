import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const isProduction =
  process.env.NODE_ENV === 'production' || (process.env.ENVIRONMENT || '').toLowerCase() === 'production';

// In-memory ephemeral fallback secret strictly for non-production local development only
const ephemeralJwtSecret = crypto.randomBytes(48).toString('base64url');

function resolveJwtSecret(): string {
  const fromEnv = (process.env.SECRET_KEY || process.env.JWT_SECRET_KEY || '').trim();
  if (fromEnv.length >= 32) return fromEnv;
  if (isProduction) {
    throw new Error(
      'SECRET_KEY (minimum 32 characters) must be configured in production environment secrets. Refusing to start with an ephemeral signing key.'
    );
  }
  console.warn('[config] Development mode: SECRET_KEY not set (or < 32 chars); using ephemeral in-memory signing key.');
  return ephemeralJwtSecret;
}

function resolveStorageRoot(): string {
  const preferred = (process.env.STORAGE_ROOT || '').trim();
  if (preferred) {
    try {
      fs.mkdirSync(preferred, { recursive: true });
      return preferred;
    } catch {
      // fall through to local workspace directory
    }
  }
  const fallback = path.resolve(process.cwd(), 'data', 'battguard');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

export function normalizeNeonUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('postgresql+psycopg://')) {
    trimmed = 'postgresql://' + trimmed.slice('postgresql+psycopg://'.length);
  } else if (trimmed.startsWith('postgres://')) {
    trimmed = 'postgresql://' + trimmed.slice('postgres://'.length);
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('neon.tech')) {
      const mode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
      if (!['require', 'verify-ca', 'verify-full'].includes(mode)) {
        parsed.searchParams.set('sslmode', 'require');
      }
      return parsed.toString();
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

export const STORAGE_ROOT = resolveStorageRoot();

export const config = {
  port: Number(process.env.PORT || 3000),
  environment: process.env.ENVIRONMENT || process.env.NODE_ENV || 'development',
  isProduction,
  jwtSecret: resolveJwtSecret(),
  jwtExpireMinutes: Math.max(5, Number(process.env.JWT_EXPIRE_MINUTES || 30)),
  refreshTokenExpireDays: Math.max(1, Number(process.env.REFRESH_TOKEN_EXPIRE_DAYS || 7)),
  rememberMeExpireDays: Math.max(1, Number(process.env.REMEMBER_ME_EXPIRE_DAYS || 30)),
  passwordResetExpireMinutes: Math.max(5, Number(process.env.PASSWORD_RESET_EXPIRE_MINUTES || 30)),
  enableSelfRegistration: (process.env.ENABLE_SELF_REGISTRATION || 'true').toLowerCase() !== 'false',
  allowPublicAdminBootstrap: (process.env.ALLOW_PUBLIC_ADMIN_BOOTSTRAP || 'false').toLowerCase() === 'true',
  adminMfaRequired: (process.env.ADMIN_MFA_REQUIRED || 'false').toLowerCase() === 'true',
  workerApiToken: (process.env.WORKER_API_TOKEN || '').trim(),
  workerOfflineAfterSeconds: Math.max(15, Number(process.env.WORKER_OFFLINE_AFTER_SECONDS || 120)),
  guestTempRetentionMinutes: Math.max(1, Number(process.env.GUEST_TEMP_RETENTION_MINUTES || 30)),
  guestCleanupIntervalSeconds: Math.max(60, Number(process.env.GUEST_CLEANUP_INTERVAL_SECONDS || 300)),
  maxImageUploadMb: Math.max(1, Number(process.env.MAX_IMAGE_UPLOAD_MB || 15)),
  maxAiImageUploadMb: Math.max(1, Number(process.env.MAX_AI_IMAGE_UPLOAD_MB || 4)),
  publicScanRateLimitPerMinute: Math.max(1, Number(process.env.PUBLIC_SCAN_RATE_LIMIT_PER_MINUTE || 30)),
  authRateLimitPerMinute: Math.max(1, Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE || 20)),
  cookieSecure: (() => {
    const raw = (process.env.COOKIE_SECURE || '').trim().toLowerCase();
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return isProduction;
  })(),
  cookieSameSite: ((process.env.COOKIE_SAMESITE || (isProduction ? 'none' : 'lax')).toLowerCase() as
    | 'lax'
    | 'strict'
    | 'none'),
  storageRoot: STORAGE_ROOT,
  privatePhotosDir: process.env.PRIVATE_PHOTOS_DIR || path.join(STORAGE_ROOT, 'private_photos'),
  privateReportsDir: process.env.PRIVATE_REPORTS_DIR || path.join(STORAGE_ROOT, 'private_reports'),
  guestTempDir: process.env.GUEST_TEMP_DIR || path.join(STORAGE_ROOT, 'guest_temp'),
  modelsDir: process.env.MODELS_DIR || path.join(STORAGE_ROOT, 'models'),
  groqApiKey: (process.env.GROQ_API_KEY || '').trim(),
  groqVisionModel: (process.env.GROQ_VISION_MODEL || '').trim(),
};

export function getRawDatabaseUrl(): string {
  // Always prioritize existing AI Studio secret `noen_db`, fallback to standard `DATABASE_URL`
  const noen = (process.env.noen_db || '').trim();
  if (noen) return noen;
  const std = (process.env.DATABASE_URL || '').trim();
  if (std) return std;
  return '';
}

export function getNormalizedDatabaseUrl(): string {
  const raw = getRawDatabaseUrl();
  return raw ? normalizeNeonUrl(raw) : '';
}

export function getDatabaseConfigStatus(): {
  configured: boolean;
  source_env: 'noen_db' | 'DATABASE_URL' | 'unset';
  secret_presence: {
    noen_db: 'PRESENT' | 'MISSING';
    DATABASE_URL: 'PRESENT' | 'MISSING';
    effective_config: 'PRESENT' | 'MISSING';
  };
  scheme: string;
  is_neon: boolean;
  ssl_enforced: boolean;
  points_to_localhost: boolean;
} {
  const noenPresent = Boolean((process.env.noen_db || '').trim());
  const dbUrlPresent = Boolean((process.env.DATABASE_URL || '').trim());
  const sourceEnv: 'noen_db' | 'DATABASE_URL' | 'unset' = noenPresent
    ? 'noen_db'
    : dbUrlPresent
      ? 'DATABASE_URL'
      : 'unset';
  const norm = getNormalizedDatabaseUrl();
  const secretPresence = {
    noen_db: (noenPresent ? 'PRESENT' : 'MISSING') as 'PRESENT' | 'MISSING',
    DATABASE_URL: (dbUrlPresent ? 'PRESENT' : 'MISSING') as 'PRESENT' | 'MISSING',
    effective_config: (norm ? 'PRESENT' : 'MISSING') as 'PRESENT' | 'MISSING',
  };
  if (!norm) {
    return {
      configured: false,
      source_env: sourceEnv,
      secret_presence: secretPresence,
      scheme: '',
      is_neon: false,
      ssl_enforced: false,
      points_to_localhost: false,
    };
  }
  try {
    const parsed = new URL(norm);
    const host = parsed.hostname.toLowerCase();
    const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    return {
      configured: true,
      source_env: sourceEnv,
      secret_presence: secretPresence,
      scheme: parsed.protocol.replace(/:$/, ''),
      is_neon: host.includes('neon.tech'),
      ssl_enforced: ['require', 'verify-ca', 'verify-full'].includes(sslMode) || host.includes('neon.tech'),
      points_to_localhost: ['localhost', '127.0.0.1', '::1'].includes(host),
    };
  } catch {
    return {
      configured: false,
      source_env: sourceEnv,
      secret_presence: secretPresence,
      scheme: 'invalid',
      is_neon: false,
      ssl_enforced: false,
      points_to_localhost: false,
    };
  }
}

export function getCorsOrigins(): string[] {
  const origins: string[] = [];
  for (const raw of [process.env.FRONTEND_ORIGIN, process.env.ALLOWED_ORIGINS]) {
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const clean = part.trim().replace(/\/+$/, '');
      if (!clean || clean === '*') continue;
      let normalized = clean.toLowerCase();
      try {
        normalized = new URL(clean).origin.toLowerCase();
      } catch {
        // Skip malformed non-URL origin values
        continue;
      }
      if (normalized && normalized !== 'null' && !origins.includes(normalized)) {
        origins.push(normalized);
      }
    }
  }
  return origins;
}

export function ensureStorageDirs(): void {
  for (const dir of [
    config.storageRoot,
    config.privatePhotosDir,
    config.privateReportsDir,
    config.guestTempDir,
    config.modelsDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export interface ConfigValidationSummary {
  valid: boolean;
  missingRequired: string[];
  warnings: string[];
  configuredFeatures: {
    database: boolean;
    groqVision: boolean;
    persistentJwtSecret: boolean;
    workerToken: boolean;
    corsAllowlist: boolean;
  };
}

export function validateEnvironmentConfig(): ConfigValidationSummary {
  const missingRequired: string[] = [];
  const warnings: string[] = [];

  const dbStatus = getDatabaseConfigStatus();
  if (!dbStatus.configured) {
    missingRequired.push('noen_db (or DATABASE_URL)');
  } else if (dbStatus.scheme === 'invalid') {
    warnings.push('Database URL in noen_db / DATABASE_URL could not be parsed cleanly.');
  }

  const groqPresent = Boolean((process.env.GROQ_API_KEY || config.groqApiKey || '').trim());
  if (!groqPresent) {
    missingRequired.push('GROQ_API_KEY');
  }

  const rawJwtSecret = (process.env.SECRET_KEY || process.env.JWT_SECRET_KEY || '').trim();
  const persistentJwtSecret = rawJwtSecret.length >= 32;
  if (!persistentJwtSecret) {
    const msg =
      rawJwtSecret.length === 0
        ? 'SECRET_KEY is not set (minimum 32 characters required in production).'
        : 'SECRET_KEY is shorter than 32 characters (minimum 32 characters required in production).';
    if (isProduction) {
      missingRequired.push('SECRET_KEY (min 32 chars)');
    } else {
      warnings.push(`${msg} Using an ephemeral per-process dev key.`);
    }
  }

  if (!Number.isFinite(config.port) || config.port <= 0 || config.port > 65535) {
    warnings.push('PORT is out of valid range (1-65535).');
  }

  if (!['lax', 'strict', 'none'].includes(config.cookieSameSite)) {
    warnings.push('COOKIE_SAMESITE should be one of lax, strict, or none.');
  }

  return {
    valid: missingRequired.length === 0,
    missingRequired,
    warnings,
    configuredFeatures: {
      database: dbStatus.configured,
      groqVision: groqPresent,
      persistentJwtSecret,
      workerToken: Boolean(config.workerApiToken),
      corsAllowlist: getCorsOrigins().length > 0,
    },
  };
}
