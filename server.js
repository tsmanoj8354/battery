// server.ts
import crypto7 from "crypto";
import fs3 from "fs";
import path3 from "path";
import { fileURLToPath } from "url";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import multer from "multer";

// server/config.ts
import "dotenv/config";
import crypto from "crypto";
import fs from "fs";
import path from "path";
var isProduction = process.env.NODE_ENV === "production" || (process.env.ENVIRONMENT || "").toLowerCase() === "production";
var ephemeralJwtSecret = crypto.randomBytes(48).toString("base64url");
function resolveJwtSecret() {
  const fromEnv = (process.env.SECRET_KEY || process.env.JWT_SECRET_KEY || "").trim();
  if (fromEnv.length >= 32) return fromEnv;
  if (isProduction) {
    throw new Error(
      "SECRET_KEY (minimum 32 characters) must be configured in production environment secrets. Refusing to start with an ephemeral signing key."
    );
  }
  console.warn("[config] Development mode: SECRET_KEY not set (or < 32 chars); using ephemeral in-memory signing key.");
  return ephemeralJwtSecret;
}
function resolveStorageRoot() {
  const preferred = (process.env.STORAGE_ROOT || "").trim();
  if (preferred) {
    try {
      fs.mkdirSync(preferred, { recursive: true });
      return preferred;
    } catch {
    }
  }
  const fallback = path.resolve(process.cwd(), "data", "battguard");
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}
function normalizeNeonUrl(rawUrl) {
  let trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("postgresql+psycopg://")) {
    trimmed = "postgresql://" + trimmed.slice("postgresql+psycopg://".length);
  } else if (trimmed.startsWith("postgres://")) {
    trimmed = "postgresql://" + trimmed.slice("postgres://".length);
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host.includes("neon.tech")) {
      const mode = (parsed.searchParams.get("sslmode") || "").toLowerCase();
      if (!["require", "verify-ca", "verify-full"].includes(mode)) {
        parsed.searchParams.set("sslmode", "require");
      }
      return parsed.toString();
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}
var STORAGE_ROOT = resolveStorageRoot();
var config = {
  port: Number(process.env.PORT || 3e3),
  environment: process.env.ENVIRONMENT || process.env.NODE_ENV || "development",
  isProduction,
  jwtSecret: resolveJwtSecret(),
  jwtExpireMinutes: Math.max(5, Number(process.env.JWT_EXPIRE_MINUTES || 30)),
  refreshTokenExpireDays: Math.max(1, Number(process.env.REFRESH_TOKEN_EXPIRE_DAYS || 7)),
  rememberMeExpireDays: Math.max(1, Number(process.env.REMEMBER_ME_EXPIRE_DAYS || 30)),
  passwordResetExpireMinutes: Math.max(5, Number(process.env.PASSWORD_RESET_EXPIRE_MINUTES || 30)),
  enableSelfRegistration: (process.env.ENABLE_SELF_REGISTRATION || "true").toLowerCase() !== "false",
  allowPublicAdminBootstrap: (process.env.ALLOW_PUBLIC_ADMIN_BOOTSTRAP || "false").toLowerCase() === "true",
  adminMfaRequired: (process.env.ADMIN_MFA_REQUIRED || "false").toLowerCase() === "true",
  workerApiToken: (process.env.WORKER_API_TOKEN || "").trim(),
  workerOfflineAfterSeconds: Math.max(15, Number(process.env.WORKER_OFFLINE_AFTER_SECONDS || 120)),
  guestTempRetentionMinutes: Math.max(1, Number(process.env.GUEST_TEMP_RETENTION_MINUTES || 30)),
  guestCleanupIntervalSeconds: Math.max(60, Number(process.env.GUEST_CLEANUP_INTERVAL_SECONDS || 300)),
  maxImageUploadMb: Math.max(1, Number(process.env.MAX_IMAGE_UPLOAD_MB || 15)),
  maxAiImageUploadMb: Math.max(1, Number(process.env.MAX_AI_IMAGE_UPLOAD_MB || 4)),
  publicScanRateLimitPerMinute: Math.max(1, Number(process.env.PUBLIC_SCAN_RATE_LIMIT_PER_MINUTE || 30)),
  authRateLimitPerMinute: Math.max(1, Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE || 20)),
  cookieSecure: (() => {
    const raw = (process.env.COOKIE_SECURE || "").trim().toLowerCase();
    if (raw === "true") return true;
    if (raw === "false") return false;
    return isProduction;
  })(),
  cookieSameSite: (process.env.COOKIE_SAMESITE || (isProduction ? "none" : "lax")).toLowerCase(),
  storageRoot: STORAGE_ROOT,
  privatePhotosDir: process.env.PRIVATE_PHOTOS_DIR || path.join(STORAGE_ROOT, "private_photos"),
  privateReportsDir: process.env.PRIVATE_REPORTS_DIR || path.join(STORAGE_ROOT, "private_reports"),
  guestTempDir: process.env.GUEST_TEMP_DIR || path.join(STORAGE_ROOT, "guest_temp"),
  modelsDir: process.env.MODELS_DIR || path.join(STORAGE_ROOT, "models"),
  groqApiKey: (process.env.GROQ_API_KEY || "").trim(),
  groqVisionModel: (process.env.GROQ_VISION_MODEL || "").trim()
};
function getRawDatabaseUrl() {
  const noen = (process.env.noen_db || "").trim();
  if (noen) return noen;
  const std = (process.env.DATABASE_URL || "").trim();
  if (std) return std;
  return "";
}
function getNormalizedDatabaseUrl() {
  const raw = getRawDatabaseUrl();
  return raw ? normalizeNeonUrl(raw) : "";
}
function getDatabaseConfigStatus() {
  const noenPresent = Boolean((process.env.noen_db || "").trim());
  const dbUrlPresent = Boolean((process.env.DATABASE_URL || "").trim());
  const sourceEnv = noenPresent ? "noen_db" : dbUrlPresent ? "DATABASE_URL" : "unset";
  const norm = getNormalizedDatabaseUrl();
  const secretPresence = {
    noen_db: noenPresent ? "PRESENT" : "MISSING",
    DATABASE_URL: dbUrlPresent ? "PRESENT" : "MISSING",
    effective_config: norm ? "PRESENT" : "MISSING"
  };
  if (!norm) {
    return {
      configured: false,
      source_env: sourceEnv,
      secret_presence: secretPresence,
      scheme: "",
      is_neon: false,
      ssl_enforced: false,
      points_to_localhost: false
    };
  }
  try {
    const parsed = new URL(norm);
    const host = parsed.hostname.toLowerCase();
    const sslMode = (parsed.searchParams.get("sslmode") || "").toLowerCase();
    return {
      configured: true,
      source_env: sourceEnv,
      secret_presence: secretPresence,
      scheme: parsed.protocol.replace(/:$/, ""),
      is_neon: host.includes("neon.tech"),
      ssl_enforced: ["require", "verify-ca", "verify-full"].includes(sslMode) || host.includes("neon.tech"),
      points_to_localhost: ["localhost", "127.0.0.1", "::1"].includes(host)
    };
  } catch {
    return {
      configured: false,
      source_env: sourceEnv,
      secret_presence: secretPresence,
      scheme: "invalid",
      is_neon: false,
      ssl_enforced: false,
      points_to_localhost: false
    };
  }
}
function getCorsOrigins() {
  const origins = [];
  for (const raw of [process.env.FRONTEND_ORIGIN, process.env.ALLOWED_ORIGINS]) {
    if (!raw) continue;
    for (const part of raw.split(",")) {
      const clean = part.trim().replace(/\/+$/, "");
      if (!clean || clean === "*") continue;
      let normalized = clean.toLowerCase();
      try {
        normalized = new URL(clean).origin.toLowerCase();
      } catch {
        continue;
      }
      if (normalized && normalized !== "null" && !origins.includes(normalized)) {
        origins.push(normalized);
      }
    }
  }
  return origins;
}
function ensureStorageDirs() {
  for (const dir of [
    config.storageRoot,
    config.privatePhotosDir,
    config.privateReportsDir,
    config.guestTempDir,
    config.modelsDir
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
function validateEnvironmentConfig() {
  const missingRequired = [];
  const warnings = [];
  const dbStatus = getDatabaseConfigStatus();
  if (!dbStatus.configured) {
    missingRequired.push("noen_db (or DATABASE_URL)");
  } else if (dbStatus.scheme === "invalid") {
    warnings.push("Database URL in noen_db / DATABASE_URL could not be parsed cleanly.");
  }
  const groqPresent = Boolean((process.env.GROQ_API_KEY || config.groqApiKey || "").trim());
  if (!groqPresent) {
    missingRequired.push("GROQ_API_KEY");
  }
  const rawJwtSecret = (process.env.SECRET_KEY || process.env.JWT_SECRET_KEY || "").trim();
  const persistentJwtSecret = rawJwtSecret.length >= 32;
  if (!persistentJwtSecret) {
    const msg = rawJwtSecret.length === 0 ? "SECRET_KEY is not set (minimum 32 characters required in production)." : "SECRET_KEY is shorter than 32 characters (minimum 32 characters required in production).";
    if (isProduction) {
      missingRequired.push("SECRET_KEY (min 32 chars)");
    } else {
      warnings.push(`${msg} Using an ephemeral per-process dev key.`);
    }
  }
  if (!Number.isFinite(config.port) || config.port <= 0 || config.port > 65535) {
    warnings.push("PORT is out of valid range (1-65535).");
  }
  if (!["lax", "strict", "none"].includes(config.cookieSameSite)) {
    warnings.push("COOKIE_SAMESITE should be one of lax, strict, or none.");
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
      corsAllowlist: getCorsOrigins().length > 0
    }
  };
}

// server/db.ts
import crypto3 from "crypto";
import { Pool } from "pg";

// server/security.ts
import crypto2 from "crypto";
import jwt from "jsonwebtoken";
var REFRESH_COOKIE_NAME = "bg_refresh_token";
var GUEST_CLAIM_PURPOSE = "guest_scan_claim";
var ROLE_PERMISSIONS = {
  Administrator: [
    "admin:access",
    "audit:read",
    "datasets:manage",
    "inspection:run",
    "models:manage",
    "own:read",
    "own:write",
    "settings:manage",
    "sop:override",
    "training:manage",
    "users:manage"
  ],
  "AI Engineer": [
    "audit:read",
    "datasets:manage",
    "inspection:run",
    "models:manage",
    "own:read",
    "own:write",
    "training:manage"
  ],
  "Quality Inspector": ["audit:read", "inspection:run", "own:read", "own:write", "sop:override"],
  Technician: ["inspection:run", "own:read", "own:write"],
  Auditor: ["audit:read", "own:read"],
  User: ["inspection:run", "own:read", "own:write"]
};
function hashPassword(plain) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derived = crypto2.scryptSync(plain, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}
function verifyPassword(plain, storedHash) {
  if (!storedHash || !plain) return false;
  if (storedHash.startsWith("scrypt$")) {
    const parts = storedHash.split("$");
    if (parts.length !== 3) return false;
    const [, salt, hexHash] = parts;
    if (!salt || !hexHash || !/^[0-9a-fA-F]+$/.test(hexHash) || hexHash.length % 2 !== 0) {
      return false;
    }
    try {
      const expected = Buffer.from(hexHash, "hex");
      if (expected.length === 0) return false;
      const actual = crypto2.scryptSync(plain, salt, expected.length);
      return expected.length === actual.length && crypto2.timingSafeEqual(expected, actual);
    } catch {
      return false;
    }
  }
  const scheme = storedHash.split("$")[0]?.slice(0, 16) || "unknown";
  console.warn(`[auth] Unsupported password hash scheme "${scheme}" encountered; account requires password reset for Node.js scrypt auth.`);
  return false;
}
function hashToken(raw) {
  return crypto2.createHash("sha256").update(raw, "utf8").digest("hex");
}
function validatePasswordStrength(password) {
  const issues = [];
  if (password.length < 10) issues.push("at least 10 characters");
  if (!/[A-Z]/.test(password)) issues.push("one uppercase letter");
  if (!/[a-z]/.test(password)) issues.push("one lowercase letter");
  if (!/\d/.test(password)) issues.push("one number");
  if (!/[^A-Za-z0-9]/.test(password)) issues.push("one special symbol");
  return issues;
}
function createAccessToken(userId, roleName, sessionId) {
  const payload = {
    sub: userId,
    role: roleName,
    type: "access"
  };
  if (sessionId) payload.sid = sessionId;
  return jwt.sign(payload, config.jwtSecret, {
    algorithm: "HS256",
    expiresIn: `${config.jwtExpireMinutes}m`
  });
}
function verifyAccessToken(token) {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
    if (!decoded.sub || decoded.type !== "access") return null;
    return {
      sub: String(decoded.sub),
      role: typeof decoded.role === "string" ? decoded.role : void 0,
      sid: typeof decoded.sid === "string" ? decoded.sid : void 0
    };
  } catch {
    return null;
  }
}
function createGuestClaimToken(storageKey, scanSummary) {
  return jwt.sign(
    {
      purpose: GUEST_CLAIM_PURPOSE,
      storage_key: storageKey,
      summary: scanSummary
    },
    config.jwtSecret,
    {
      algorithm: "HS256",
      expiresIn: `${config.guestTempRetentionMinutes}m`
    }
  );
}
function decodeGuestClaimToken(token) {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
    if (decoded.purpose !== GUEST_CLAIM_PURPOSE || typeof decoded.storage_key !== "string" || !decoded.storage_key) {
      throw new Error("Invalid guest claim token");
    }
    return {
      storage_key: decoded.storage_key,
      summary: decoded.summary || {}
    };
  } catch {
    throw new Error("Guest scan reference has expired or is invalid.");
  }
}
var B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buf) {
    value = value << 8 | byte;
    bits += 8;
    while (bits >= 5) {
      output += B32_ALPHABET[value >>> bits - 5 & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += B32_ALPHABET[value << 5 - bits & 31];
  return output;
}
function base32Decode(str) {
  const clean = str.toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("Invalid base32 character");
    value = value << 5 | idx;
    bits += 5;
    if (bits >= 8) {
      out.push(value >>> bits - 8 & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function generateTotpSecret() {
  return base32Encode(crypto2.randomBytes(20));
}
function verifyTotpCode(secretB32, code, window = 1) {
  const clean = (code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean) || !secretB32) return false;
  let key;
  try {
    key = base32Decode(secretB32);
  } catch {
    return false;
  }
  const counter = Math.floor(Date.now() / 1e3 / 30);
  for (let offset = -window; offset <= window; offset++) {
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(counter + offset));
    const digest = crypto2.createHmac("sha1", key).update(msg).digest();
    const pos = digest[digest.length - 1] & 15;
    const truncated = digest.readUInt32BE(pos) & 2147483647;
    const candidate = String(truncated % 1e6).padStart(6, "0");
    if (crypto2.timingSafeEqual(Buffer.from(candidate), Buffer.from(clean))) {
      return true;
    }
  }
  return false;
}
function getPermissionsForRole(roleName) {
  if (!roleName) return [];
  return [...ROLE_PERMISSIONS[roleName] || []].sort();
}
var ADMIN_BOOTSTRAP_MFA_PURPOSE = "admin_bootstrap_mfa";
function createAdminBootstrapMfaToken(email, secret) {
  return jwt.sign(
    {
      purpose: ADMIN_BOOTSTRAP_MFA_PURPOSE,
      email: email.trim().toLowerCase(),
      secret
    },
    config.jwtSecret,
    { algorithm: "HS256", expiresIn: "15m" }
  );
}
function verifyAdminBootstrapMfaToken(token, email) {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
    if (decoded.purpose !== ADMIN_BOOTSTRAP_MFA_PURPOSE || typeof decoded.email !== "string" || typeof decoded.secret !== "string" || decoded.email !== email.trim().toLowerCase() || !decoded.secret) {
      return null;
    }
    return decoded.secret;
  } catch {
    return null;
  }
}
function resolveCookieFlags(req) {
  const fwdProto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  const requestIsHttps = req.secure || fwdProto.includes("https");
  const configured = config.cookieSameSite;
  const sameSite = configured === "strict" ? "Strict" : configured === "lax" ? "Lax" : configured === "none" ? "None" : requestIsHttps ? "None" : "Lax";
  const isHttps = requestIsHttps || config.cookieSecure || sameSite === "None";
  return { isHttps, sameSite };
}
function setRefreshCookie(req, res, rawToken, rememberMe) {
  const maxAgeMs = (rememberMe ? config.rememberMeExpireDays : config.refreshTokenExpireDays) * 86400 * 1e3;
  const { isHttps, sameSite } = resolveCookieFlags(req);
  const parts = [
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "HttpOnly",
    `Path=/api/auth`,
    `Max-Age=${Math.floor(maxAgeMs / 1e3)}`,
    `SameSite=${sameSite}`
  ];
  if (isHttps) {
    parts.push("Secure");
    if (sameSite === "None") parts.push("Partitioned");
  }
  res.append("Set-Cookie", parts.join("; "));
}
function clearRefreshCookie(req, res) {
  const { isHttps, sameSite } = resolveCookieFlags(req);
  const parts = [
    `${REFRESH_COOKIE_NAME}=`,
    "HttpOnly",
    "Path=/api/auth",
    "Max-Age=0",
    `SameSite=${sameSite}`
  ];
  if (isHttps) {
    parts.push("Secure");
    if (sameSite === "None") parts.push("Partitioned");
  }
  res.append("Set-Cookie", parts.join("; "));
}
function verifyCsrfHeaderIfCookieAuth(req, res) {
  const cookieToken = req.cookies?.[REFRESH_COOKIE_NAME];
  if (!cookieToken) return true;
  if (req.headers["x-requested-with"] === "BattGuardEdgeSPA") return true;
  const origin = req.headers.origin;
  const expectedHost = (req.headers["x-forwarded-host"] || req.headers.host || "").toString().split(",")[0].trim();
  if (origin) {
    try {
      const originUrl = new URL(origin);
      const normHost = expectedHost.toLowerCase();
      if (normHost && originUrl.host.toLowerCase() === normHost) return true;
      if (getCorsOrigins().includes(originUrl.origin.toLowerCase())) return true;
    } catch {
    }
  }
  res.status(403).json({ detail: "CSRF verification failed." });
  return false;
}
function extractBearerToken(req) {
  const auth = req.headers.authorization || "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    const tok = auth.slice(7).trim();
    return tok || null;
  }
  return null;
}
function extractClientIp(req) {
  const fwd = (req.headers["x-forwarded-for"] || "").toString();
  if (fwd) {
    const first = fwd.split(",")[0].trim();
    if (/^[0-9A-Fa-f:.]{3,45}$/.test(first)) return first;
  }
  return req.socket.remoteAddress || "unknown";
}
function rateLimitMiddleware(bucketMap, maxPerMin) {
  return (req, res, next) => {
    const ip = extractClientIp(req);
    const now = Date.now();
    if (bucketMap.size > 2e3) {
      for (const [k, arr] of bucketMap.entries()) {
        if (!arr.length || now - arr[arr.length - 1] > 6e4) bucketMap.delete(k);
      }
    }
    const existing = (bucketMap.get(ip) || []).filter((ts) => now - ts <= 6e4);
    if (existing.length >= maxPerMin) {
      res.status(429).json({ detail: "Rate limit exceeded. Please retry shortly." });
      return;
    }
    existing.push(now);
    bucketMap.set(ip, existing);
    next();
  };
}

// server/db.ts
var REQUIRED_CORE_TABLES = [
  "users",
  "roles",
  "inspections",
  "uploaded_photos",
  "reports",
  "audit_logs"
];
var poolInstance = null;
var poolSourceUrl = "";
function buildPoolConnectionConfig(normalizedUrl) {
  let isNeon = false;
  let sslRequired = false;
  let cleanUrl = normalizedUrl;
  try {
    const parsed = new URL(normalizedUrl);
    const host = parsed.hostname.toLowerCase();
    isNeon = host.includes("neon.tech");
    const sslMode = (parsed.searchParams.get("sslmode") || "").toLowerCase();
    sslRequired = isNeon || ["require", "verify-ca", "verify-full"].includes(sslMode);
    if (isNeon || sslRequired) {
      parsed.searchParams.delete("sslmode");
      parsed.searchParams.delete("channel_binding");
      cleanUrl = parsed.toString();
    }
  } catch {
  }
  return {
    connectionString: cleanUrl,
    max: 5,
    idleTimeoutMillis: 3e4,
    connectionTimeoutMillis: 1e4,
    ssl: sslRequired ? { rejectUnauthorized: true } : void 0
  };
}
function getPool() {
  const url = getNormalizedDatabaseUrl();
  if (!url) return null;
  if (poolInstance && poolSourceUrl === url) return poolInstance;
  if (poolInstance) {
    void poolInstance.end().catch(() => {
    });
  }
  poolSourceUrl = url;
  poolInstance = new Pool(buildPoolConnectionConfig(url));
  poolInstance.on("error", (err) => {
    console.error("[db] Idle PostgreSQL client error:", err instanceof Error ? err.name : "Error");
  });
  return poolInstance;
}
async function closePool() {
  if (!poolInstance) return;
  const active = poolInstance;
  poolInstance = null;
  poolSourceUrl = "";
  await active.end().catch(() => {
  });
}
async function inspectDatabaseHealth() {
  const dbCfg = getDatabaseConfigStatus();
  const emptyCore = {};
  for (const t of REQUIRED_CORE_TABLES) emptyCore[t] = false;
  const pool = getPool();
  if (!pool) {
    return {
      connected: false,
      status: "disconnected",
      migration_status: "not_configured",
      core_tables: emptyCore,
      missing_tables: [...REQUIRED_CORE_TABLES],
      total_tables: 0,
      error: "Database URL not configured (expected noen_db or DATABASE_URL secret in server environment).",
      database_config: dbCfg
    };
  }
  let client = null;
  try {
    client = await pool.connect();
    await client.query("SELECT 1");
    const tablesRes = await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
    );
    const existingSet = new Set(tablesRes.rows.map((r) => r.table_name));
    const coreTables = {};
    const missingTables = [];
    for (const t of REQUIRED_CORE_TABLES) {
      const ok = existingSet.has(t);
      coreTables[t] = ok;
      if (!ok) missingTables.push(t);
    }
    let migrationStatus = missingTables.length === 0 ? "applied" : "incomplete";
    if (existingSet.has("alembic_version")) {
      try {
        const revRes = await client.query("SELECT version_num FROM alembic_version LIMIT 1");
        if (revRes.rows[0]?.version_num) {
          migrationStatus = missingTables.length === 0 ? `alembic:${revRes.rows[0].version_num}` : `incomplete (alembic:${revRes.rows[0].version_num})`;
        }
      } catch {
      }
    } else if (missingTables.length === 0) {
      migrationStatus = "verified (schema ready)";
    }
    return {
      connected: true,
      status: "connected",
      migration_status: migrationStatus,
      core_tables: coreTables,
      missing_tables: missingTables,
      total_tables: existingSet.size,
      error: null,
      database_config: dbCfg
    };
  } catch (err) {
    const code = err?.code;
    const name = err instanceof Error ? err.name : "Error";
    return {
      connected: false,
      status: "disconnected",
      migration_status: "unreachable",
      core_tables: emptyCore,
      missing_tables: [...REQUIRED_CORE_TABLES],
      total_tables: 0,
      error: `Database query failed (${code ? `${name}:${code}` : name}).`,
      database_config: dbCfg
    };
  } finally {
    client?.release();
  }
}
var ROLE_DESCRIPTIONS = {
  Administrator: "Full system access, user & role governance, audit inspection, and configuration.",
  "AI Engineer": "Dataset, training job, and model lifecycle management.",
  "Quality Inspector": "Battery inspections, SOP override authorization, and audit viewing.",
  Technician: "Station inspection execution and personal history management.",
  Auditor: "Read-only access to tamper-evident audit trails and inspection history.",
  User: "Standard account with private scan history, photo storage, and PDF reports."
};
var SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS roles (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(64) UNIQUE NOT NULL,
    description TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS permissions (
    id VARCHAR(36) PRIMARY KEY,
    code VARCHAR(80) UNIQUE NOT NULL,
    description TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS role_permissions (
    role_id VARCHAR(36) NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id VARCHAR(36) NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(36) PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    full_name VARCHAR(160) NOT NULL,
    operator_code VARCHAR(40) UNIQUE NOT NULL,
    organization VARCHAR(160),
    employee_id VARCHAR(80),
    password_hash VARCHAR(255) NOT NULL,
    role_id VARCHAR(36) NOT NULL REFERENCES roles(id),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    mfa_secret VARCHAR(128),
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS user_roles (
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id VARCHAR(36) NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    assigned_by VARCHAR(36),
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, role_id)
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token_hash VARCHAR(64) UNIQUE NOT NULL,
    remember_me BOOLEAN NOT NULL DEFAULT FALSE,
    ip_address VARCHAR(64),
    user_agent VARCHAR(255),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS guest_sessions (
    id VARCHAR(36) PRIMARY KEY,
    session_token_hash VARCHAR(64) UNIQUE NOT NULL,
    scans_count INTEGER NOT NULL DEFAULT 0,
    temp_files_cleaned BOOLEAN NOT NULL DEFAULT FALSE,
    last_scan_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS stations (
    id VARCHAR(36) PRIMARY KEY,
    code VARCHAR(40) UNIQUE NOT NULL,
    name VARCHAR(160) NOT NULL,
    line VARCHAR(80) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS worker_devices (
    id VARCHAR(36) PRIMARY KEY,
    device_code VARCHAR(64) UNIQUE NOT NULL,
    name VARCHAR(160) NOT NULL,
    device_type VARCHAR(48) NOT NULL,
    station_id VARCHAR(36) REFERENCES stations(id),
    status VARCHAR(24) NOT NULL DEFAULT 'offline',
    capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_heartbeat_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS battery_units (
    id VARCHAR(36) PRIMARY KEY,
    serial_number VARCHAR(80) UNIQUE NOT NULL,
    part_number VARCHAR(80),
    status VARCHAR(32) NOT NULL DEFAULT 'in_assembly',
    current_step INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS datasets (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(160) NOT NULL,
    description TEXT,
    created_by VARCHAR(36) REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS dataset_versions (
    id VARCHAR(36) PRIMARY KEY,
    dataset_id VARCHAR(36) NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
    version VARCHAR(40) NOT NULL,
    storage_path TEXT NOT NULL,
    image_count INTEGER NOT NULL DEFAULT 0,
    annotated_count INTEGER NOT NULL DEFAULT 0,
    invalid_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    train_split_pct INTEGER NOT NULL DEFAULT 70,
    val_split_pct INTEGER NOT NULL DEFAULT 20,
    test_split_pct INTEGER NOT NULL DEFAULT 10,
    status VARCHAR(32) NOT NULL DEFAULT 'validating',
    classes JSONB NOT NULL DEFAULT '[]'::jsonb,
    validation_issues JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (dataset_id, version)
  )`,
  `CREATE TABLE IF NOT EXISTS dataset_images (
    id VARCHAR(36) PRIMARY KEY,
    dataset_version_id VARCHAR(36) NOT NULL REFERENCES dataset_versions(id) ON DELETE CASCADE,
    filename VARCHAR(255) NOT NULL,
    relative_path TEXT NOT NULL,
    split VARCHAR(16) NOT NULL DEFAULT 'train',
    sha256 VARCHAR(64) NOT NULL,
    annotation_count INTEGER NOT NULL DEFAULT 0,
    is_valid BOOLEAN NOT NULL DEFAULT TRUE,
    validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    raw_annotation TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS training_jobs (
    id VARCHAR(36) PRIMARY KEY,
    dataset_version_id VARCHAR(36) NOT NULL REFERENCES dataset_versions(id),
    celery_task_id VARCHAR(120),
    architecture VARCHAR(32) NOT NULL,
    model_size VARCHAR(8) NOT NULL,
    epochs INTEGER NOT NULL,
    current_epoch INTEGER NOT NULL DEFAULT 0,
    batch_size INTEGER NOT NULL,
    image_size INTEGER NOT NULL,
    learning_rate DOUBLE PRECISION NOT NULL,
    device VARCHAR(24) NOT NULL DEFAULT 'cpu',
    status VARCHAR(24) NOT NULL DEFAULT 'queued',
    artifact_path TEXT,
    error_message TEXT,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    created_by VARCHAR(36) REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS training_metrics (
    id VARCHAR(36) PRIMARY KEY,
    job_id VARCHAR(36) NOT NULL REFERENCES training_jobs(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    train_loss DOUBLE PRECISION,
    val_loss DOUBLE PRECISION,
    precision DOUBLE PRECISION,
    recall DOUBLE PRECISION,
    f1_score DOUBLE PRECISION,
    map50 DOUBLE PRECISION,
    map50_95 DOUBLE PRECISION,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS models (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(120) UNIQUE NOT NULL,
    architecture VARCHAR(32) NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS model_versions (
    id VARCHAR(36) PRIMARY KEY,
    model_id VARCHAR(36) NOT NULL REFERENCES models(id) ON DELETE CASCADE,
    training_job_id VARCHAR(36) REFERENCES training_jobs(id),
    version VARCHAR(48) NOT NULL,
    dataset_version VARCHAR(48) NOT NULL,
    artifact_path TEXT NOT NULL,
    onnx_path TEXT,
    onnx_validated BOOLEAN NOT NULL DEFAULT FALSE,
    deployment_status VARCHAR(24) NOT NULL DEFAULT 'staged',
    precision DOUBLE PRECISION,
    recall DOUBLE PRECISION,
    f1_score DOUBLE PRECISION,
    map50 DOUBLE PRECISION,
    map50_95 DOUBLE PRECISION,
    file_size_bytes INTEGER,
    avg_inference_ms DOUBLE PRECISION,
    confusion_matrix JSONB,
    per_class_metrics JSONB,
    training_config JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (model_id, version)
  )`,
  `CREATE TABLE IF NOT EXISTS deployments (
    id VARCHAR(36) PRIMARY KEY,
    model_version_id VARCHAR(36) NOT NULL REFERENCES model_versions(id),
    station_id VARCHAR(36) REFERENCES stations(id),
    deployed_by VARCHAR(36) REFERENCES users(id),
    status VARCHAR(24) NOT NULL,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS sop_definitions (
    id VARCHAR(36) PRIMARY KEY,
    code VARCHAR(48) NOT NULL,
    version VARCHAR(24) NOT NULL,
    title VARCHAR(180) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (code, version)
  )`,
  `CREATE TABLE IF NOT EXISTS sop_steps (
    id VARCHAR(36) PRIMARY KEY,
    sop_id VARCHAR(36) NOT NULL REFERENCES sop_definitions(id) ON DELETE CASCADE,
    step_number INTEGER NOT NULL,
    title VARCHAR(160) NOT NULL,
    description TEXT NOT NULL,
    expected_component VARCHAR(120) NOT NULL,
    expected_angle_deg DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    angle_tolerance_deg DOUBLE PRECISION NOT NULL DEFAULT 3.0,
    min_confidence DOUBLE PRECISION NOT NULL DEFAULT 0.80,
    corrective_action TEXT NOT NULL,
    UNIQUE (sop_id, step_number)
  )`,
  `CREATE TABLE IF NOT EXISTS uploaded_photos (
    id VARCHAR(36) PRIMARY KEY,
    owner_user_id VARCHAR(36) REFERENCES users(id) ON DELETE CASCADE,
    storage_key TEXT UNIQUE NOT NULL,
    original_filename VARCHAR(255) NOT NULL,
    content_type VARCHAR(80) NOT NULL,
    file_size_bytes INTEGER NOT NULL,
    sha256 VARCHAR(64) NOT NULL,
    is_temporary BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS inspections (
    id VARCHAR(36) PRIMARY KEY,
    owner_user_id VARCHAR(36) REFERENCES users(id) ON DELETE SET NULL,
    battery_unit_id VARCHAR(36) NOT NULL REFERENCES battery_units(id),
    battery_serial VARCHAR(80),
    station_id VARCHAR(36) REFERENCES stations(id),
    operator_id VARCHAR(36) REFERENCES users(id),
    model_version_id VARCHAR(36) REFERENCES model_versions(id),
    model_version_name VARCHAR(64),
    photo_id VARCHAR(36) REFERENCES uploaded_photos(id) ON DELETE SET NULL,
    sop_step_number INTEGER,
    keyframe_hash VARCHAR(64) NOT NULL,
    inference_ms DOUBLE PRECISION NOT NULL,
    aruco_markers_detected INTEGER NOT NULL DEFAULT 0,
    homography_calibrated BOOLEAN NOT NULL DEFAULT FALSE,
    polarity_status VARCHAR(32),
    orientation_summary TEXT,
    overall_status VARCHAR(16) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS detections (
    id VARCHAR(36) PRIMARY KEY,
    inspection_id VARCHAR(36) NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
    class_id INTEGER NOT NULL,
    class_name VARCHAR(80) NOT NULL,
    confidence DOUBLE PRECISION NOT NULL,
    bbox_xyxy JSONB NOT NULL,
    expected_position VARCHAR(80),
    detected_position VARCHAR(80),
    orientation_deg DOUBLE PRECISION,
    expected_angle_deg DOUBLE PRECISION,
    angle_error_deg DOUBLE PRECISION,
    verification_status VARCHAR(32) NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS battery_health_records (
    id VARCHAR(36) PRIMARY KEY,
    owner_user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    battery_unit_id VARCHAR(36) REFERENCES battery_units(id) ON DELETE SET NULL,
    inspection_id VARCHAR(36) REFERENCES inspections(id) ON DELETE SET NULL,
    battery_serial VARCHAR(80) NOT NULL,
    voltage_v DOUBLE PRECISION,
    temperature_c DOUBLE PRECISION,
    capacity_mah DOUBLE PRECISION,
    soc_pct DOUBLE PRECISION,
    soh_pct DOUBLE PRECISION,
    measurement_source VARCHAR(80) NOT NULL,
    notes TEXT,
    measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS reports (
    id VARCHAR(36) PRIMARY KEY,
    owner_user_id VARCHAR(36) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    inspection_id VARCHAR(36) NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
    report_number VARCHAR(64) UNIQUE NOT NULL,
    title VARCHAR(200) NOT NULL,
    storage_key TEXT UNIQUE NOT NULL,
    sha256 VARCHAR(64) NOT NULL,
    file_size_bytes INTEGER NOT NULL,
    overall_status VARCHAR(16) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS verification_records (
    id VARCHAR(36) PRIMARY KEY,
    battery_serial VARCHAR(80) NOT NULL,
    operator_id VARCHAR(48) NOT NULL,
    station_code VARCHAR(40) NOT NULL,
    sop_version VARCHAR(24) NOT NULL,
    step_number INTEGER NOT NULL,
    model_version VARCHAR(48) NOT NULL,
    inspection_id VARCHAR(36) REFERENCES inspections(id),
    overall_status VARCHAR(16) NOT NULL,
    detections_count INTEGER NOT NULL DEFAULT 0,
    avg_confidence DOUBLE PRECISION,
    inference_ms DOUBLE PRECISION,
    exception_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS alerts (
    id VARCHAR(36) PRIMARY KEY,
    severity VARCHAR(16) NOT NULL,
    alert_type VARCHAR(48) NOT NULL,
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    recommended_action TEXT NOT NULL,
    battery_serial VARCHAR(80),
    station_id VARCHAR(40),
    acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
    acknowledged_by VARCHAR(48),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id VARCHAR(36) PRIMARY KEY,
    sequence_number INTEGER UNIQUE NOT NULL,
    battery_serial VARCHAR(80) NOT NULL,
    operator_id VARCHAR(48) NOT NULL,
    station_id VARCHAR(40) NOT NULL,
    sop_version VARCHAR(24) NOT NULL,
    assembly_step VARCHAR(160) NOT NULL,
    detection_result TEXT NOT NULL,
    confidence_score DOUBLE PRECISION,
    model_version VARCHAR(48) NOT NULL,
    keyframe_hash VARCHAR(64) NOT NULL,
    previous_hash VARCHAR(64) NOT NULL,
    current_hash VARCHAR(64) UNIQUE NOT NULL,
    external_anchor_ref TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`
];
async function ensureDefaultRoles(client) {
  const allPermCodes = /* @__PURE__ */ new Set();
  for (const list of Object.values(ROLE_PERMISSIONS)) {
    for (const p of list) allPermCodes.add(p);
  }
  for (const code of allPermCodes) {
    await client.query(
      `INSERT INTO permissions (id, code, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (code) DO NOTHING`,
      [crypto3.randomUUID(), code, code]
    );
  }
  const permRows = await client.query("SELECT id, code FROM permissions");
  const permIdByCode = new Map(permRows.rows.map((r) => [r.code, r.id]));
  for (const [roleName, permCodes] of Object.entries(ROLE_PERMISSIONS)) {
    await client.query(
      `INSERT INTO roles (id, name, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (name) DO NOTHING`,
      [crypto3.randomUUID(), roleName, ROLE_DESCRIPTIONS[roleName] || roleName]
    );
    const roleRes = await client.query("SELECT id FROM roles WHERE name = $1", [roleName]);
    const roleId = roleRes.rows[0]?.id;
    if (!roleId) continue;
    for (const code of permCodes) {
      const permId = permIdByCode.get(code);
      if (!permId) continue;
      await client.query(
        `INSERT INTO role_permissions (role_id, permission_id)
         VALUES ($1, $2)
         ON CONFLICT (role_id, permission_id) DO NOTHING`,
        [roleId, permId]
      );
    }
  }
}
async function ensureSchema() {
  const pool = getPool();
  if (!pool) return { ok: false, error: "Database URL not configured." };
  let client = null;
  try {
    client = await pool.connect();
    await client.query("SELECT 1");
    for (const stmt of SCHEMA_STATEMENTS) {
      await client.query(stmt);
    }
    await ensureDefaultRoles(client);
    return { ok: true };
  } catch (err) {
    const code = err?.code;
    const name = err instanceof Error ? err.name : "Error";
    return { ok: false, error: `Schema initialization failed (${code ? `${name}:${code}` : name}).` };
  } finally {
    client?.release();
  }
}

// server/storage.ts
import crypto4 from "crypto";
import fs2 from "fs";
import path2 from "path";
var ALLOWED_IMAGE_TYPES = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp"
};
var SAFE_KEY_RE = /^[A-Za-z0-9/_\-.]+$/;
function validateImageUpload(raw, contentType, filename) {
  const maxBytes = config.maxImageUploadMb * 1024 * 1024;
  if (!raw || raw.length === 0) throw new Error("Uploaded image file is empty.");
  if (raw.length > maxBytes) throw new Error(`Image exceeds ${config.maxImageUploadMb} MB limit.`);
  let ct = (contentType || "").toLowerCase().split(";")[0].trim();
  if (ct === "image/jpg") ct = "image/jpeg";
  if (!(ct in ALLOWED_IMAGE_TYPES)) {
    const extGuess = path2.extname(filename || "").toLowerCase();
    if (extGuess === ".jpg" || extGuess === ".jpeg") ct = "image/jpeg";
    else if (extGuess === ".png") ct = "image/png";
    else if (extGuess === ".webp") ct = "image/webp";
    else throw new Error("Unsupported image format. Allowed: JPEG, PNG, WebP.");
  }
  if (ct === "image/jpeg" && !(raw.length >= 3 && raw[0] === 255 && raw[1] === 216 && raw[2] === 255)) {
    throw new Error("File bytes do not match JPEG signature.");
  }
  if (ct === "image/png" && !(raw.length >= 8 && raw[0] === 137 && raw[1] === 80 && raw[2] === 78 && raw[3] === 71 && raw[4] === 13 && raw[5] === 10 && raw[6] === 26 && raw[7] === 10)) {
    throw new Error("File bytes do not match PNG signature.");
  }
  if (ct === "image/webp" && !(raw.length >= 12 && raw.subarray(0, 4).toString("ascii") === "RIFF" && raw.subarray(8, 12).toString("ascii") === "WEBP")) {
    throw new Error("File bytes do not match WebP signature.");
  }
  return { contentType: ct, ext: ALLOWED_IMAGE_TYPES[ct] };
}
function readImageDimensions(raw, contentType) {
  try {
    if (contentType === "image/png") {
      if (raw.length < 24 || raw.subarray(12, 16).toString("ascii") !== "IHDR") return null;
      const width = raw.readUInt32BE(16);
      const height = raw.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (contentType === "image/jpeg") {
      let offset = 2;
      while (offset + 4 <= raw.length) {
        if (raw[offset] !== 255) {
          offset += 1;
          continue;
        }
        while (offset < raw.length && raw[offset] === 255) offset += 1;
        if (offset >= raw.length) break;
        const marker = raw[offset];
        offset += 1;
        if (marker === 216 || marker === 217 || marker === 1 || marker >= 208 && marker <= 215) {
          continue;
        }
        if (offset + 2 > raw.length) break;
        const segLen = raw.readUInt16BE(offset);
        if (segLen < 2 || offset + segLen > raw.length) break;
        if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204) {
          if (offset + 7 > raw.length) return null;
          const height = raw.readUInt16BE(offset + 3);
          const width = raw.readUInt16BE(offset + 5);
          return width > 0 && height > 0 ? { width, height } : null;
        }
        offset += segLen;
      }
      return null;
    }
    if (contentType === "image/webp") {
      if (raw.length < 30) return null;
      const chunk = raw.subarray(12, 16).toString("ascii");
      if (chunk === "VP8X") {
        const width = 1 + raw.readUIntLE(24, 3);
        const height = 1 + raw.readUIntLE(27, 3);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === "VP8 ") {
        if (raw.length < 30) return null;
        if (raw[23] !== 157 || raw[24] !== 1 || raw[25] !== 42) return null;
        const width = raw.readUInt16LE(26) & 16383;
        const height = raw.readUInt16LE(28) & 16383;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === "VP8L") {
        if (raw.length < 25 || raw[20] !== 47) return null;
        const b0 = raw[21];
        const b1 = raw[22];
        const b2 = raw[23];
        const b3 = raw[24];
        const width = 1 + ((b1 & 63) << 8 | b0);
        const height = 1 + ((b3 & 15) << 10 | b2 << 2 | (b1 & 192) >> 6);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}
function confinePath(baseDir, storageKey) {
  if (!storageKey || storageKey.includes("..") || storageKey.startsWith("/") || storageKey.includes("\\")) {
    throw new Error("Invalid storage key.");
  }
  if (!SAFE_KEY_RE.test(storageKey)) {
    throw new Error("Storage key contains disallowed characters.");
  }
  const resolvedBase = path2.resolve(baseDir);
  const resolvedTarget = path2.resolve(resolvedBase, storageKey);
  if (!resolvedTarget.startsWith(resolvedBase + path2.sep)) {
    throw new Error("Resolved path escapes authorized storage directory.");
  }
  return resolvedTarget;
}
function savePrivateUserPhoto(userId, raw, ext) {
  ensureStorageDirs();
  const safeUid = userId.replace(/[^A-Za-z0-9-]/g, "");
  const storageKey = `${safeUid}/${crypto4.randomUUID().replace(/-/g, "")}${ext}`;
  const fullPath = confinePath(config.privatePhotosDir, storageKey);
  fs2.mkdirSync(path2.dirname(fullPath), { recursive: true });
  fs2.writeFileSync(fullPath, raw);
  const sha256 = crypto4.createHash("sha256").update(raw).digest("hex");
  return { storageKey, sha256, sizeBytes: raw.length };
}
function readPrivateUserPhoto(storageKey) {
  const fullPath = confinePath(config.privatePhotosDir, storageKey);
  if (!fs2.existsSync(fullPath)) throw new Error("Private photo artifact missing on storage.");
  return fs2.readFileSync(fullPath);
}
function deletePrivateUserPhoto(storageKey) {
  try {
    const fullPath = confinePath(config.privatePhotosDir, storageKey);
    if (fs2.existsSync(fullPath)) fs2.unlinkSync(fullPath);
  } catch {
  }
}
function saveGuestTempPhoto(raw, ext) {
  ensureStorageDirs();
  const storageKey = `guest_${crypto4.randomUUID().replace(/-/g, "")}${ext}`;
  const fullPath = confinePath(config.guestTempDir, storageKey);
  fs2.writeFileSync(fullPath, raw);
  const expiresAt = new Date(Date.now() + config.guestTempRetentionMinutes * 6e4);
  return { storageKey, expiresAt };
}
function readGuestTempPhoto(storageKey) {
  const fullPath = confinePath(config.guestTempDir, storageKey);
  if (!fs2.existsSync(fullPath)) throw new Error("Temporary guest image has expired or been cleaned up.");
  return fs2.readFileSync(fullPath);
}
function deleteGuestTempPhoto(storageKey) {
  try {
    const fullPath = confinePath(config.guestTempDir, storageKey);
    if (fs2.existsSync(fullPath)) fs2.unlinkSync(fullPath);
  } catch {
  }
}
function cleanupExpiredGuestFiles() {
  ensureStorageDirs();
  const cutoffMs = Date.now() - config.guestTempRetentionMinutes * 6e4;
  let removed = 0;
  for (const name of fs2.readdirSync(config.guestTempDir)) {
    if (name.startsWith(".")) continue;
    const fullPath = path2.join(config.guestTempDir, name);
    try {
      const stat = fs2.statSync(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoffMs) {
        fs2.unlinkSync(fullPath);
        removed += 1;
      }
    } catch {
      continue;
    }
  }
  return removed;
}
function getGuestStorageStatus() {
  try {
    const removed = cleanupExpiredGuestFiles();
    const probe = path2.join(config.guestTempDir, `.health_probe_${crypto4.randomBytes(4).toString("hex")}`);
    fs2.writeFileSync(probe, "ok", "utf8");
    fs2.unlinkSync(probe);
    const active = fs2.readdirSync(config.guestTempDir).filter((name) => !name.startsWith(".") && fs2.statSync(path2.join(config.guestTempDir, name)).isFile()).length;
    return {
      ready: true,
      expired_files_removed: removed,
      active_temp_files: active,
      retention_minutes: config.guestTempRetentionMinutes,
      error: null
    };
  } catch (err) {
    return {
      ready: false,
      expired_files_removed: 0,
      active_temp_files: 0,
      retention_minutes: config.guestTempRetentionMinutes,
      error: `Guest temp storage error (${err instanceof Error ? err.name : "Error"})`
    };
  }
}
function savePrivateReportPdf(userId, pdfBytes) {
  ensureStorageDirs();
  const safeUid = userId.replace(/[^A-Za-z0-9-]/g, "");
  const storageKey = `${safeUid}/report_${crypto4.randomUUID().replace(/-/g, "")}.pdf`;
  const fullPath = confinePath(config.privateReportsDir, storageKey);
  fs2.mkdirSync(path2.dirname(fullPath), { recursive: true });
  fs2.writeFileSync(fullPath, pdfBytes);
  return {
    storageKey,
    sha256: crypto4.createHash("sha256").update(pdfBytes).digest("hex"),
    sizeBytes: pdfBytes.length
  };
}
function readPrivateReportPdf(storageKey) {
  const fullPath = confinePath(config.privateReportsDir, storageKey);
  if (!fs2.existsSync(fullPath)) throw new Error("PDF report file not found in private storage.");
  return fs2.readFileSync(fullPath);
}
function deletePrivateReportPdf(storageKey) {
  try {
    const fullPath = confinePath(config.privateReportsDir, storageKey);
    if (fs2.existsSync(fullPath)) fs2.unlinkSync(fullPath);
  } catch {
  }
}
function checkStorageWritable() {
  try {
    ensureStorageDirs();
    const probe = path2.join(config.storageRoot, `.write_probe_${crypto4.randomBytes(4).toString("hex")}`);
    fs2.writeFileSync(probe, "ok", "utf8");
    fs2.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

// server/audit.ts
import crypto5 from "crypto";
var GENESIS_HASH = "0".repeat(64);
function canonicalJson(payload) {
  const sortedKeys = Object.keys(payload).sort();
  const ordered = {};
  for (const k of sortedKeys) {
    ordered[k] = payload[k];
  }
  return JSON.stringify(ordered);
}
function computeSha256(content) {
  return crypto5.createHash("sha256").update(content).digest("hex");
}
function formatUtcIsoWithOffset(value) {
  const dt = value instanceof Date ? value : new Date(value);
  return dt.toISOString().replace(/Z$/, "+00:00");
}
function buildRecordPayload(rec, isoString) {
  return {
    assembly_step: rec.assembly_step,
    battery_serial: rec.battery_serial,
    confidence_score: rec.confidence_score === null || rec.confidence_score === void 0 ? null : Number(Number(rec.confidence_score).toFixed(4)),
    created_at: isoString ?? formatUtcIsoWithOffset(rec.created_at),
    detection_result: rec.detection_result,
    keyframe_hash: rec.keyframe_hash,
    model_version: rec.model_version,
    operator_id: rec.operator_id,
    previous_hash: rec.previous_hash,
    sequence_number: Number(rec.sequence_number),
    sop_version: rec.sop_version,
    station_id: rec.station_id
  };
}
async function appendAuditRecord(client, input) {
  const isTxClient = typeof client.release === "function";
  if (isTxClient) {
    await client.query("SELECT pg_advisory_xact_lock(90422)");
  }
  const maxAttempts = isTxClient ? 1 : 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const latestRes = await client.query(
      "SELECT sequence_number, current_hash FROM audit_logs ORDER BY sequence_number DESC LIMIT 1"
    );
    const latest = latestRes.rows[0] || null;
    const seq = latest ? Number(latest.sequence_number) + 1 : 1;
    const prevHash = latest ? latest.current_hash : GENESIS_HASH;
    const now = /* @__PURE__ */ new Date();
    const id = crypto5.randomUUID();
    const conf = input.confidence_score === null || input.confidence_score === void 0 ? null : Number(input.confidence_score);
    const currentHash = computeSha256(
      canonicalJson(
        buildRecordPayload({
          sequence_number: seq,
          battery_serial: input.battery_serial,
          operator_id: input.operator_id,
          station_id: input.station_id,
          sop_version: input.sop_version,
          assembly_step: input.assembly_step,
          detection_result: input.detection_result,
          confidence_score: conf,
          model_version: input.model_version,
          keyframe_hash: input.keyframe_hash,
          previous_hash: prevHash,
          created_at: now
        })
      )
    );
    try {
      const inserted = await client.query(
        `INSERT INTO audit_logs (
           id, sequence_number, battery_serial, operator_id, station_id,
           sop_version, assembly_step, detection_result, confidence_score,
           model_version, keyframe_hash, previous_hash, current_hash, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING *`,
        [
          id,
          seq,
          input.battery_serial,
          input.operator_id,
          input.station_id,
          input.sop_version,
          input.assembly_step,
          input.detection_result,
          conf,
          input.model_version,
          input.keyframe_hash,
          prevHash,
          currentHash,
          now.toISOString()
        ]
      );
      return inserted.rows[0];
    } catch (err) {
      const code = err?.code;
      if (!isTxClient && code === "23505" && attempt < maxAttempts) {
        continue;
      }
      throw err;
    }
  }
  throw new Error("Failed to append audit record after concurrent sequence retries.");
}
async function verifyAuditChain(pool) {
  const res = await pool.query(
    "SELECT * FROM audit_logs ORDER BY sequence_number ASC"
  );
  const records = res.rows;
  const verifiedAt = (/* @__PURE__ */ new Date()).toISOString();
  const note = "Hash chain verified against PostgreSQL records. For protection against privileged DB tampering, enable immutable WORM storage or external hash anchoring.";
  if (records.length === 0) {
    return {
      is_valid: true,
      checked_records: 0,
      broken_at_sequence: null,
      message: "Audit ledger is empty.",
      verified_at: verifiedAt,
      storage_note: note
    };
  }
  let expectedPrev = GENESIS_HASH;
  for (const rec of records) {
    if (rec.previous_hash !== expectedPrev) {
      return {
        is_valid: false,
        checked_records: records.length,
        broken_at_sequence: Number(rec.sequence_number),
        message: `Broken hash link at sequence #${rec.sequence_number}.`,
        verified_at: verifiedAt,
        storage_note: note
      };
    }
    const dt = rec.created_at instanceof Date ? rec.created_at : new Date(rec.created_at);
    const isoOffset = dt.toISOString().replace(/Z$/, "+00:00");
    const isoZ = dt.toISOString();
    const candidates = [isoOffset, isoZ, isoOffset.replace(/\.(\d{3})\+00:00$/, ".$1000+00:00")];
    let matched = false;
    for (const candidateIso of candidates) {
      const recomputed = computeSha256(canonicalJson(buildRecordPayload(rec, candidateIso)));
      if (recomputed === rec.current_hash) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      return {
        is_valid: false,
        checked_records: records.length,
        broken_at_sequence: Number(rec.sequence_number),
        message: `SHA-256 mismatch detected at sequence #${rec.sequence_number}.`,
        verified_at: verifiedAt,
        storage_note: note
      };
    }
    expectedPrev = rec.current_hash;
  }
  return {
    is_valid: true,
    checked_records: records.length,
    broken_at_sequence: null,
    message: `All ${records.length} server-side audit records verified cleanly.`,
    verified_at: verifiedAt,
    storage_note: note
  };
}

// server/pdf.ts
import PDFDocument from "pdfkit";
function safePdfText(value) {
  if (!value) return "";
  return String(value).replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/\u2022/g, "*").replace(/\u00B0/g, " deg").replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "");
}
function isPdfKitNativeImage(buf) {
  if (!buf || buf.length < 8) return false;
  const isJpeg = buf[0] === 255 && buf[1] === 216 && buf[2] === 255;
  const isPng = buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71 && buf[4] === 13 && buf[5] === 10 && buf[6] === 26 && buf[7] === 10;
  return isJpeg || isPng;
}
function generateInspectionPdf(input) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: "LETTER",
        margins: { top: 44, bottom: 44, left: 48, right: 48 },
        info: {
          Title: safePdfText(`BattGuard Edge Inspection Report - ${input.reportNumber}`),
          Author: "Smart Battery Assembly Guardian",
          Subject: "Battery Assembly Inspection Report"
        }
      });
      const chunks = [];
      doc.on("data", (chunk) => chunks.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", (err) => reject(err));
      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const startX = doc.page.margins.left;
      doc.rect(startX, 44, pageWidth, 64).fill("#0A101D");
      doc.fillColor("#E6EDF7").font("Helvetica-Bold").fontSize(15).text("BATTGUARD EDGE", startX + 14, 56);
      doc.fillColor("#38BDF8").font("Helvetica").fontSize(9.5).text("BATTERY INSPECTION REPORT", startX + 14, 76);
      doc.fillColor("#94A3B8").font("Helvetica").fontSize(8.5);
      doc.text(safePdfText(`Report: ${input.reportNumber}`), startX + 14, 56, { width: pageWidth - 28, align: "right" });
      doc.text(safePdfText(`Date (UTC): ${input.createdAt}`), startX + 14, 70, { width: pageWidth - 28, align: "right" });
      doc.text(safePdfText(`Model: ${input.modelVersion || "unknown"}`), startX + 14, 84, { width: pageWidth - 28, align: "right" });
      doc.y = 122;
      const statusColor = input.overallStatus === "PASS" ? "#059669" : input.overallStatus === "FAIL" ? "#DC2626" : "#D97706";
      doc.rect(startX, doc.y, pageWidth, 66).fillAndStroke("#F8FAFC", "#CBD5E1");
      const boxY = doc.y + 10;
      doc.fillColor("#475569").font("Helvetica").fontSize(7.5).text("FINAL STATUS", startX + 12, boxY);
      doc.fillColor(statusColor).font("Helvetica-Bold").fontSize(13).text(safePdfText(input.overallStatus), startX + 12, boxY + 12);
      doc.fillColor("#475569").font("Helvetica").fontSize(7.5).text("BATTERY SERIAL", startX + 150, boxY);
      doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(10).text(safePdfText(input.batterySerial || "N/A").slice(0, 28), startX + 150, boxY + 13);
      doc.fillColor("#475569").font("Helvetica").fontSize(7.5).text("INFERENCE TIME", startX + 350, boxY);
      doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(10).text(`${Number(input.inferenceMs || 0).toFixed(0)} ms`, startX + 350, boxY + 13);
      doc.fillColor("#475569").font("Helvetica").fontSize(8).text(
        safePdfText(`Inspection ID: ${input.inspectionId}  |  User: ${input.ownerName} (${input.ownerEmail})`),
        startX + 12,
        boxY + 38,
        { width: pageWidth - 24 }
      );
      doc.y = boxY + 68;
      if (input.polarityStatus) {
        doc.fillColor("#334155").font("Helvetica-Bold").fontSize(8.8).text(safePdfText(input.polarityStatus), startX, doc.y, { width: pageWidth });
        doc.y += 10;
      }
      if (input.imageBuffer && input.imageBuffer.length > 0) {
        ensureSpace(doc, 210);
        doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(10.5).text("INSPECTED PHOTOGRAPH", startX, doc.y);
        if (input.imageFilename) {
          doc.fillColor("#64748B").font("Helvetica").fontSize(8).text(safePdfText(`File: ${input.imageFilename}`), startX, doc.y + 1, { width: pageWidth, align: "right" });
        }
        doc.y += 16;
        const imgBoxHeight = 185;
        doc.rect(startX, doc.y, pageWidth, imgBoxHeight).fillAndStroke("#0F172A", "#334155");
        let embedded = false;
        if (isPdfKitNativeImage(input.imageBuffer)) {
          try {
            doc.image(input.imageBuffer, startX + 8, doc.y + 8, {
              fit: [pageWidth - 16, imgBoxHeight - 16],
              align: "center",
              valign: "center"
            });
            embedded = true;
          } catch {
            embedded = false;
          }
        }
        if (!embedded) {
          doc.fillColor("#CBD5E1").font("Helvetica").fontSize(9).text(
            "Image format (e.g., WebP) could not be embedded natively in PDF stream. Original image remains stored securely.",
            startX + 18,
            doc.y + 80,
            { width: pageWidth - 36, align: "center" }
          );
        }
        doc.y += imgBoxHeight + 14;
      }
      const writeHeading = (title) => {
        ensureSpace(doc, 38);
        doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(10.5).text(title, startX, doc.y);
        doc.moveTo(startX, doc.y + 14).lineTo(startX + pageWidth, doc.y + 14).stroke("#CBD5E1");
        doc.y += 20;
      };
      writeHeading("AI OBSERVATIONS & SUMMARY");
      doc.fillColor("#1E293B").font("Helvetica").fontSize(9.4).text(safePdfText(input.orientationSummary || "See detected anomalies and verification statuses below."), startX, doc.y, {
        width: pageWidth
      });
      doc.y += 12;
      writeHeading(`DETECTIONS & DEFECTS (${input.detections.length})`);
      if (input.detections.length === 0) {
        doc.fillColor("#065F46").font("Helvetica").fontSize(9.2).text("No defects or anomalies returned for this inspection.", startX, doc.y, { width: pageWidth });
        doc.y += 14;
      } else {
        for (const d of input.detections) {
          ensureSpace(doc, 26);
          const confLabel = Number.isFinite(d.confidence) && d.confidence > 0 ? `${(d.confidence * 100).toFixed(1)}%` : "N/A";
          const line = `${safePdfText(d.class_name)}  |  Status: ${safePdfText(d.verification_status)}  |  Confidence: ${confLabel}`;
          doc.rect(startX, doc.y, pageWidth, 22).fillAndStroke("#F8FAFC", "#E2E8F0");
          doc.fillColor("#0F172A").font("Helvetica").fontSize(8.8).text(line, startX + 10, doc.y + 7, { width: pageWidth - 20 });
          doc.y += 26;
        }
      }
      if (input.recommendations && input.recommendations.length > 0) {
        writeHeading("RECOMMENDATIONS");
        input.recommendations.forEach((rec, idx) => {
          const line = `${idx + 1}. ${safePdfText(rec)}`;
          const h = doc.heightOfString(line, { width: pageWidth });
          ensureSpace(doc, h + 6);
          doc.fillColor("#1E293B").font("Helvetica").fontSize(9).text(line, startX, doc.y, { width: pageWidth });
          doc.y += 5;
        });
      }
      if (input.batteryHealthRecords && input.batteryHealthRecords.length > 0) {
        writeHeading("MEASURED BATTERY PARAMETERS");
        for (const r of input.batteryHealthRecords.slice(0, 5)) {
          ensureSpace(doc, 18);
          doc.fillColor("#1E293B").font("Helvetica").fontSize(8.8).text(
            safePdfText(
              `Voltage: ${r.voltage_v ?? "N/A"} V  |  Temp: ${r.temperature_c ?? "N/A"} C  |  SOC: ${r.soc_pct ?? "N/A"}%  |  SOH: ${r.soh_pct ?? "N/A"}%  |  Source: ${r.measurement_source}`
            ),
            startX,
            doc.y,
            { width: pageWidth }
          );
          doc.y += 14;
        }
      }
      ensureSpace(doc, 30);
      doc.y += 8;
      doc.fillColor("#64748B").font("Helvetica").fontSize(7.8).text(
        "Advisory Notice: Automated vision inspection is a visual screening aid only and does not replace qualified physical, electrical, or polarity verification.",
        startX,
        doc.y,
        { width: pageWidth }
      );
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
function ensureSpace(doc, neededHeight) {
  if (doc.y + neededHeight > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
}
function readRasterDimensions(buf) {
  try {
    if (!buf || buf.length < 24) return null;
    if (buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71 && buf.subarray(12, 16).toString("ascii") === "IHDR") {
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (buf[0] === 255 && buf[1] === 216 && buf[2] === 255) {
      let offset = 2;
      while (offset + 4 <= buf.length) {
        if (rawByte(buf, offset) !== 255) {
          offset += 1;
          continue;
        }
        while (offset < buf.length && buf[offset] === 255) offset += 1;
        if (offset >= buf.length) break;
        const marker = buf[offset];
        offset += 1;
        if (marker === 216 || marker === 217 || marker === 1 || marker >= 208 && marker <= 215) {
          continue;
        }
        if (offset + 2 > buf.length) break;
        const segLen = buf.readUInt16BE(offset);
        if (segLen < 2 || offset + segLen > buf.length) break;
        if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204) {
          if (offset + 7 > buf.length) return null;
          const height = buf.readUInt16BE(offset + 3);
          const width = buf.readUInt16BE(offset + 5);
          return width > 0 && height > 0 ? { width, height } : null;
        }
        offset += segLen;
      }
    }
    return null;
  } catch {
    return null;
  }
}
function rawByte(buf, i) {
  return buf[i] ?? 0;
}
function computeFittedImageRect(boxX, boxY, boxW, boxH, mediaW, mediaH) {
  if (boxW <= 0 || boxH <= 0 || mediaW <= 0 || mediaH <= 0) {
    return { left: boxX, top: boxY, width: Math.max(0, boxW), height: Math.max(0, boxH) };
  }
  const boxRatio = boxW / boxH;
  const mediaRatio = mediaW / mediaH;
  if (mediaRatio > boxRatio) {
    const w2 = boxW;
    const h2 = boxW / mediaRatio;
    return { left: boxX, top: boxY + (boxH - h2) / 2, width: w2, height: h2 };
  }
  const h = boxH;
  const w = boxH * mediaRatio;
  return { left: boxX + (boxW - w) / 2, top: boxY, width: w, height: h };
}
function isLocalizedBoxCoords(box) {
  if (!box) return false;
  const { x, y, width, height } = box;
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return false;
  if (width < 0.02 || height < 0.02 || width > 1 || height > 1) return false;
  if (x < 0 || y < 0 || x >= 1 || y >= 1) return false;
  if (width > 0.96 && height > 0.96) return false;
  return true;
}
function generateGroqBatteryReportPdf(input) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: "LETTER",
        margins: { top: 44, bottom: 44, left: 48, right: 48 },
        info: {
          Title: `Smart Battery Assembly Guardian Report - ${input.analysis.analysis_id}`,
          Author: "Smart Battery Assembly Guardian",
          Subject: "Groq Vision AI Battery Inspection Report"
        }
      });
      const chunks = [];
      doc.on("data", (chunk) => chunks.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", (err) => reject(err));
      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const startX = doc.page.margins.left;
      const componentsList = Array.isArray(input.analysis.components) ? input.analysis.components : [];
      const a = {
        ...input.analysis,
        analysis_id: safePdfText(input.analysis.analysis_id),
        model: safePdfText(input.analysis.model),
        battery_serial: input.analysis.battery_serial ? safePdfText(input.analysis.battery_serial) : null,
        inspection_summary: safePdfText(input.analysis.inspection_summary),
        human_review_reason: safePdfText(input.analysis.human_review_reason),
        localization_note: safePdfText(
          input.analysis.localization_note || "VLM-assisted approximate visual localization via Groq Vision (not a calibrated YOLO/industrial detector)."
        ),
        detected_components: input.analysis.detected_components.map((c) => safePdfText(c)),
        components: componentsList.map((c) => ({
          ...c,
          name: safePdfText(c.name),
          defect_description: c.defect_description ? safePdfText(c.defect_description) : null
        })),
        detected_defects: input.analysis.detected_defects.map((d) => ({
          ...d,
          name: safePdfText(d.name),
          location: safePdfText(d.location),
          explanation: safePdfText(d.explanation)
        })),
        recommendations: input.analysis.recommendations.map((r) => safePdfText(r))
      };
      const overallCondition = a.overall_status === "OK" || a.overall_status === "DEFECT" || a.overall_status === "NEEDS_REVIEW" ? a.overall_status : a.inspection_status === "POTENTIALLY_OK" ? "OK" : a.inspection_status === "DEFECT_SUSPECTED" ? "DEFECT" : "NEEDS_REVIEW";
      doc.rect(startX, 44, pageWidth, 64).fill("#0A101D");
      doc.fillColor("#E6EDF7").font("Helvetica-Bold").fontSize(15).text("SMART BATTERY ASSEMBLY GUARDIAN", startX + 14, 56);
      doc.fillColor("#38BDF8").font("Helvetica").fontSize(9.5).text("GROQ VISION AI \u2014 BATTERY INSPECTION REPORT", startX + 14, 76);
      doc.fillColor("#94A3B8").font("Helvetica").fontSize(8.5).text(`Report ID: ${a.analysis_id}`, startX + 14, 56, {
        width: pageWidth - 28,
        align: "right"
      });
      doc.text(`Date (UTC): ${new Date(a.analyzed_at || Date.now()).toISOString()}`, startX + 14, 70, {
        width: pageWidth - 28,
        align: "right"
      });
      doc.text(`AI Model: ${a.model}`, startX + 14, 84, {
        width: pageWidth - 28,
        align: "right"
      });
      doc.y = 122;
      const statusColor = overallCondition === "OK" ? "#059669" : overallCondition === "DEFECT" ? "#DC2626" : "#D97706";
      doc.rect(startX, doc.y, pageWidth, 56).fillAndStroke("#F8FAFC", "#CBD5E1");
      const boxY = doc.y + 10;
      doc.fillColor("#475569").font("Helvetica").fontSize(8).text("OVERALL RESULT", startX + 12, boxY);
      doc.fillColor(statusColor).font("Helvetica-Bold").fontSize(12.5).text(overallCondition, startX + 12, boxY + 13);
      doc.fillColor("#475569").font("Helvetica").fontSize(8).text("IMAGE QUALITY", startX + 145, boxY);
      doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(11).text(a.image_quality, startX + 145, boxY + 13);
      doc.fillColor("#475569").font("Helvetica").fontSize(8).text("MODEL CONFIDENCE", startX + 250, boxY);
      doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(10.5).text(
        a.confidence !== null ? `${(a.confidence * 100).toFixed(1)}%` : "Not provided",
        startX + 250,
        boxY + 14
      );
      doc.fillColor("#475569").font("Helvetica").fontSize(8).text("BATTERY SERIAL", startX + 380, boxY);
      doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(9.5).text((a.battery_serial || "N/A").slice(0, 22), startX + 380, boxY + 14);
      doc.y = boxY + 56;
      const reviewTitle = a.human_review_required ? "HUMAN REVIEW REQUIRED BEFORE CLEARANCE" : "HUMAN VERIFICATION ADVISORY";
      const reviewBg = a.human_review_required ? "#FEF2F2" : "#FFFBEB";
      const reviewBorder = a.human_review_required ? "#EF4444" : "#F59E0B";
      const reviewText = a.human_review_required ? "#991B1B" : "#92400E";
      const reviewReasonHeight = doc.heightOfString(a.human_review_reason, { width: pageWidth - 24 });
      const reviewBoxHeight = Math.max(44, reviewReasonHeight + 26);
      doc.rect(startX, doc.y, pageWidth, reviewBoxHeight).fillAndStroke(reviewBg, reviewBorder);
      doc.fillColor(reviewText).font("Helvetica-Bold").fontSize(9.5).text(reviewTitle, startX + 12, doc.y + 8);
      doc.fillColor("#1E293B").font("Helvetica").fontSize(8.8).text(a.human_review_reason, startX + 12, doc.y + 22, { width: pageWidth - 24 });
      doc.y += reviewBoxHeight + 14;
      const localizedBoxes = [];
      const seenBoxNames = /* @__PURE__ */ new Set();
      for (const comp of a.components ?? []) {
        seenBoxNames.add(comp.name.toLowerCase());
        if (isLocalizedBoxCoords(comp.bounding_box)) {
          localizedBoxes.push({
            name: comp.name,
            status: comp.status,
            confidence: comp.confidence,
            box: comp.bounding_box
          });
        }
      }
      for (const defect of a.detected_defects) {
        if (seenBoxNames.has(defect.name.toLowerCase())) continue;
        const dBox = defect.bounding_box ?? (defect.bbox_xyxy && defect.bbox_xyxy.length === 4 ? {
          x: defect.bbox_xyxy[0],
          y: defect.bbox_xyxy[1],
          width: defect.bbox_xyxy[2] - defect.bbox_xyxy[0],
          height: defect.bbox_xyxy[3] - defect.bbox_xyxy[1]
        } : null);
        if (isLocalizedBoxCoords(dBox)) {
          localizedBoxes.push({
            name: defect.name,
            status: defect.severity === "HIGH" || defect.severity === "MEDIUM" ? "DEFECT" : "NEEDS_REVIEW",
            confidence: a.confidence,
            box: dBox
          });
        }
      }
      if (input.imageBuffer && input.imageBuffer.length > 0) {
        ensureSpace(doc, 224);
        const colGap = 12;
        const colWidth = (pageWidth - colGap) / 2;
        const imgBoxHeight = 178;
        const headerY = doc.y;
        doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(9.5).text("ORIGINAL BATTERY IMAGE", startX, headerY);
        doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(9.5).text("ANNOTATED DETECTION IMAGE", startX + colWidth + colGap, headerY);
        if (input.imageFilename) {
          doc.fillColor("#64748B").font("Helvetica").fontSize(7.5).text(`File: ${safePdfText(input.imageFilename)}`, startX, headerY + 1, {
            width: pageWidth,
            align: "right"
          });
        }
        const boxTop = headerY + 14;
        const leftX = startX;
        const rightX = startX + colWidth + colGap;
        doc.rect(leftX, boxTop, colWidth, imgBoxHeight).fillAndStroke("#0F172A", "#334155");
        doc.rect(rightX, boxTop, colWidth, imgBoxHeight).fillAndStroke("#0F172A", "#334155");
        let embedded = false;
        const pad = 6;
        if (isPdfKitNativeImage(input.imageBuffer)) {
          try {
            doc.image(input.imageBuffer, leftX + pad, boxTop + pad, {
              fit: [colWidth - pad * 2, imgBoxHeight - pad * 2],
              align: "center",
              valign: "center"
            });
            doc.image(input.imageBuffer, rightX + pad, boxTop + pad, {
              fit: [colWidth - pad * 2, imgBoxHeight - pad * 2],
              align: "center",
              valign: "center"
            });
            embedded = true;
          } catch {
            embedded = false;
          }
        }
        if (embedded) {
          const dims = readRasterDimensions(input.imageBuffer);
          if (dims && localizedBoxes.length > 0) {
            const fitted = computeFittedImageRect(
              rightX + pad,
              boxTop + pad,
              colWidth - pad * 2,
              imgBoxHeight - pad * 2,
              dims.width,
              dims.height
            );
            for (const item of localizedBoxes) {
              const bx = fitted.left + item.box.x * fitted.width;
              const by = fitted.top + item.box.y * fitted.height;
              const bw = Math.max(4, Math.min(fitted.width - item.box.x * fitted.width, item.box.width * fitted.width));
              const bh = Math.max(4, Math.min(fitted.height - item.box.y * fitted.height, item.box.height * fitted.height));
              const stroke = item.status === "OK" ? "#10B981" : item.status === "DEFECT" ? "#EF4444" : "#F59E0B";
              const tagBg = item.status === "OK" ? "#064E3B" : item.status === "DEFECT" ? "#7F1D1D" : "#78350F";
              doc.save();
              doc.lineWidth(1.4).strokeColor(stroke).rect(bx, by, bw, bh).stroke();
              const confLabel = typeof item.confidence === "number" && Number.isFinite(item.confidence) ? `${(item.confidence * 100).toFixed(1)}%` : "N/A";
              const tagText = `${item.name.slice(0, 22)} | ${confLabel} | ${item.status}`;
              doc.font("Helvetica-Bold").fontSize(5.8);
              const tagW = Math.min(colWidth - 8, doc.widthOfString(tagText) + 6);
              const tagH = 9;
              const tagY = by - tagH - 1 >= boxTop + 2 ? by - tagH - 1 : by + 1;
              const tagX = Math.max(rightX + 2, Math.min(bx, rightX + colWidth - tagW - 2));
              doc.rect(tagX, tagY, tagW, tagH).fill(tagBg);
              doc.fillColor("#F8FAFC").text(tagText, tagX + 3, tagY + 2, {
                width: tagW - 6,
                lineBreak: false
              });
              doc.restore();
            }
          } else {
            doc.fillColor("#94A3B8").font("Helvetica").fontSize(7.2).text(
              localizedBoxes.length === 0 ? "No bounding boxes localized for this frame." : "Annotation coordinates unavailable for image dimensions.",
              rightX + 8,
              boxTop + imgBoxHeight - 13,
              { width: colWidth - 16, align: "center" }
            );
          }
        } else {
          const fallbackMsg = "Uploaded image could not be rasterized natively inside PDF stream. Use JPEG or PNG for inline rendering.";
          doc.fillColor("#CBD5E1").font("Helvetica").fontSize(8.2).text(fallbackMsg, leftX + 12, boxTop + 72, {
            width: colWidth - 24,
            align: "center"
          });
          doc.fillColor("#CBD5E1").font("Helvetica").fontSize(8.2).text(fallbackMsg, rightX + 12, boxTop + 72, {
            width: colWidth - 24,
            align: "center"
          });
        }
        doc.y = boxTop + imgBoxHeight + 14;
      }
      const writeSectionHeading = (title) => {
        ensureSpace(doc, 40);
        doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(10.5).text(title, startX, doc.y);
        doc.moveTo(startX, doc.y + 14).lineTo(startX + pageWidth, doc.y + 14).stroke("#CBD5E1");
        doc.y += 20;
      };
      const comps = a.components ?? [];
      const okCount = comps.filter((c) => c.status === "OK").length;
      const defCount = comps.filter((c) => c.status === "DEFECT").length;
      const revCount = comps.filter((c) => c.status === "NEEDS_REVIEW").length;
      writeSectionHeading(`DETECTED COMPONENTS (${comps.length})`);
      doc.fillColor("#334155").font("Helvetica-Bold").fontSize(8.5).text(
        `Total Identified: ${comps.length}   |   Verified OK: ${okCount}   |   Defects: ${defCount}   |   Needs Review: ${revCount}`,
        startX,
        doc.y,
        { width: pageWidth }
      );
      doc.y += 14;
      if (comps.length === 0) {
        if (a.detected_components.length === 0) {
          doc.fillColor("#64748B").font("Helvetica-Oblique").fontSize(9).text("No components explicitly identified in this frame.", startX, doc.y);
          doc.y += 14;
        } else {
          doc.fillColor("#1E293B").font("Helvetica").fontSize(9).text(a.detected_components.join(", "), startX, doc.y, { width: pageWidth });
          doc.y += 14;
        }
      } else {
        for (const comp of comps) {
          const descLine = comp.defect_description ? `Note: ${comp.defect_description}` : "";
          const descH = descLine ? doc.heightOfString(descLine, { width: pageWidth - 20 }) : 0;
          const rowH = Math.max(24, descLine ? descH + 22 : 24);
          ensureSpace(doc, rowH + 5);
          const stColor = comp.status === "OK" ? "#059669" : comp.status === "DEFECT" ? "#DC2626" : "#D97706";
          const confTxt = typeof comp.confidence === "number" && Number.isFinite(comp.confidence) ? `${(comp.confidence * 100).toFixed(1)}%` : "Not provided";
          const boxTxt = isLocalizedBoxCoords(comp.bounding_box) ? "Localized bbox" : "Unlocalized";
          doc.rect(startX, doc.y, pageWidth, rowH).fillAndStroke("#F8FAFC", "#E2E8F0");
          doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(9).text(comp.name, startX + 10, doc.y + 6, { width: pageWidth - 190 });
          doc.fillColor(stColor).font("Helvetica-Bold").fontSize(8.2).text(`${comp.status}  |  Conf: ${confTxt}  |  ${boxTxt}`, startX + 10, doc.y + 6, {
            width: pageWidth - 20,
            align: "right"
          });
          if (descLine) {
            doc.fillColor("#334155").font("Helvetica").fontSize(8.2).text(descLine, startX + 10, doc.y + 18, { width: pageWidth - 20 });
          }
          doc.y += rowH + 4;
        }
        doc.y += 4;
      }
      writeSectionHeading("OBSERVATIONS & SUMMARY");
      doc.fillColor("#1E293B").font("Helvetica").fontSize(9.4).text(a.inspection_summary, startX, doc.y, { width: pageWidth });
      doc.y += 12;
      writeSectionHeading(`DETECTED DEFECTS (${a.detected_defects.length})`);
      if (a.detected_defects.length === 0) {
        doc.fillColor("#065F46").font("Helvetica").fontSize(9.2).text("No visible defects were reported in the analyzed photograph.", startX, doc.y, { width: pageWidth });
        doc.y += 18;
      } else {
        for (const defect of a.detected_defects) {
          const expHeight = doc.heightOfString(defect.explanation, { width: pageWidth - 20 });
          const rowHeight = Math.max(44, expHeight + 28);
          ensureSpace(doc, rowHeight + 8);
          const sevColor = defect.severity === "HIGH" ? "#DC2626" : defect.severity === "MEDIUM" ? "#D97706" : defect.severity === "LOW" ? "#2563EB" : "#475569";
          doc.rect(startX, doc.y, pageWidth, rowHeight).fillAndStroke("#F8FAFC", "#CBD5E1");
          doc.fillColor("#0F172A").font("Helvetica-Bold").fontSize(9.5).text(defect.name, startX + 10, doc.y + 8, { width: pageWidth - 110 });
          doc.fillColor(sevColor).font("Helvetica-Bold").fontSize(8.5).text(`SEVERITY: ${defect.severity}`, startX + 10, doc.y + 8, {
            width: pageWidth - 20,
            align: "right"
          });
          doc.fillColor("#475569").font("Helvetica").fontSize(8.2).text(`Location: ${defect.location}`, startX + 10, doc.y + 21, { width: pageWidth - 20 });
          doc.fillColor("#1E293B").font("Helvetica").fontSize(8.8).text(defect.explanation, startX + 10, doc.y + 33, { width: pageWidth - 20 });
          doc.y += rowHeight + 6;
        }
      }
      writeSectionHeading("AI RECOMMENDATIONS");
      a.recommendations.forEach((rec, idx) => {
        const line = `${idx + 1}. ${rec}`;
        const h = doc.heightOfString(line, { width: pageWidth });
        ensureSpace(doc, h + 6);
        doc.fillColor("#1E293B").font("Helvetica").fontSize(9.2).text(line, startX, doc.y, { width: pageWidth });
        doc.y += 6;
      });
      ensureSpace(doc, 32);
      doc.y += 6;
      doc.fillColor("#64748B").font("Helvetica").fontSize(7.8).text(
        "Advisory Notice: Automated Groq Vision analysis is a visual screening aid only and does not replace qualified physical, electrical, or polarity inspection.",
        startX,
        doc.y,
        { width: pageWidth }
      );
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

// server/ai.ts
import crypto6 from "crypto";

// server/groqVision.ts
var GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";
var GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
var PREFERRED_VISION_MODEL_ORDER = [
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "meta-llama/llama-4-maverick-17b-128e-instruct",
  "qwen/qwen3.8-27b",
  "llama-3.2-90b-vision-preview",
  "llama-3.2-11b-vision-preview"
];
function getGroqApiKey() {
  return (process.env.GROQ_API_KEY || config.groqApiKey || "").trim();
}
function isVisionCapableGroqModelId(modelId) {
  const id = modelId.toLowerCase();
  if (/(whisper|tts|orpheus|guard|safeguard|embed|rerank|playai|compound)/i.test(id)) {
    return false;
  }
  return /(llama-4-scout|llama-4-maverick|-vision|vision-preview|-vl\b|pixtral|qwen.*vl|qwen3\.8)/i.test(id);
}
var cachedModelsListing = null;
var GROQ_MODELS_CACHE_TTL_MS = 3e4;
async function fetchVerifiedGroqVisionModels(forceRefresh = false) {
  if (!forceRefresh && cachedModelsListing && cachedModelsListing.expiresAt > Date.now()) {
    return cachedModelsListing.value;
  }
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      models: [],
      allActiveModels: [],
      selectedModel: null,
      error: "GROQ_API_KEY is not configured in server environment secrets."
    };
  }
  let res;
  try {
    res = await fetch(GROQ_MODELS_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(1e4)
    });
  } catch {
    return {
      ok: false,
      status: 503,
      models: [],
      allActiveModels: [],
      selectedModel: null,
      error: "Unable to reach Groq official model listing API."
    };
  }
  let payload = {};
  try {
    payload = await res.json();
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const apiErr = payload.error?.message || `Groq API returned HTTP ${res.status}.`;
    const status = res.status === 401 || res.status === 403 ? 502 : res.status === 429 ? 429 : 502;
    return {
      ok: false,
      status,
      models: [],
      allActiveModels: [],
      selectedModel: null,
      error: res.status === 401 ? "Groq API rejected GROQ_API_KEY (invalid or revoked credential)." : `Failed to verify Groq models: ${apiErr}`
    };
  }
  const activeEntries = Array.isArray(payload.data) ? payload.data.filter((m) => typeof m?.id === "string" && m.active !== false) : [];
  const allActiveModels = activeEntries.map((m) => m.id).sort();
  const visionIds = allActiveModels.filter(isVisionCapableGroqModelId);
  if (visionIds.length === 0) {
    return {
      ok: false,
      status: 503,
      models: [],
      allActiveModels,
      selectedModel: null,
      error: `No image-capable Groq vision models matched in account model listing (${allActiveModels.length} active models found).`
    };
  }
  const requestedOverride = (process.env.GROQ_VISION_MODEL || config.groqVisionModel || "").trim();
  const ordered = [];
  if (requestedOverride && visionIds.includes(requestedOverride)) {
    ordered.push(requestedOverride);
  }
  for (const preferred of PREFERRED_VISION_MODEL_ORDER) {
    if (visionIds.includes(preferred) && !ordered.includes(preferred)) {
      ordered.push(preferred);
    }
  }
  for (const remaining of visionIds) {
    if (!ordered.includes(remaining)) ordered.push(remaining);
  }
  const result = {
    ok: true,
    status: 200,
    models: ordered,
    allActiveModels,
    selectedModel: ordered[0] ?? null,
    error: null
  };
  cachedModelsListing = { expiresAt: Date.now() + GROQ_MODELS_CACHE_TTL_MS, value: result };
  return result;
}
async function getGroqVisionServiceStatus(probeLive = true) {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    return {
      configured: false,
      provider: "groq",
      api_endpoint: GROQ_CHAT_URL,
      models_endpoint: GROQ_MODELS_URL,
      accessible: false,
      selected_model: null,
      available_vision_models: [],
      detail: "GROQ_API_KEY secret is not set on the server."
    };
  }
  if (!probeLive) {
    return {
      configured: true,
      provider: "groq",
      api_endpoint: GROQ_CHAT_URL,
      models_endpoint: GROQ_MODELS_URL,
      accessible: true,
      selected_model: null,
      available_vision_models: [],
      detail: "GROQ_API_KEY is present on the server."
    };
  }
  const listing = await fetchVerifiedGroqVisionModels();
  const requestedOverride = (process.env.GROQ_VISION_MODEL || config.groqVisionModel || "").trim();
  const overrideMismatch = listing.ok && requestedOverride && !listing.models.includes(requestedOverride) ? ` (configured GROQ_VISION_MODEL "${requestedOverride}" was not in accessible vision models)` : "";
  return {
    configured: true,
    provider: "groq",
    api_endpoint: GROQ_CHAT_URL,
    models_endpoint: GROQ_MODELS_URL,
    accessible: listing.ok,
    selected_model: listing.selectedModel,
    available_vision_models: listing.models,
    all_active_models: listing.allActiveModels,
    detail: listing.ok ? `Verified ${listing.models.length} accessible Groq vision model(s); active: ${listing.selectedModel}${overrideMismatch}.` : listing.error || "Unable to verify Groq vision models."
  };
}
var BATTERY_INSPECTION_SYSTEM_PROMPT = `You are a meticulous quality assurance vision inspector for Smart Battery Assembly Guardian.
Analyze ONLY what is visibly observable in the uploaded photograph.

Step 1 \u2014 Identify visible battery assembly components (ONLY those actually visible in the image):
Examples include BMS control board, battery cell matrix / nickel busbars, positive/negative terminals, locking connectors, thermal interface strip, wiring harness, protective casing, insulation wrap, labels. Do NOT list components that are not clearly visible.

Step 2 \u2014 Inspect for visible defects:
1. Positive or negative terminal damage
2. Terminal corrosion and rust
3. Cracks, leakage, swelling, or physical deformation
4. Missing visible components (never hidden/occluded ones)
5. Incorrect terminal orientation / polarity
6. Loose or damaged connectors / connections
7. Visible insulation damage
8. Abnormal assembly or manufacturing defects

Strict honesty rules:
- NEVER invent, guess, or exaggerate components or defects that are not clearly visible.
- NEVER mark an unrecognized, blurry, occluded, or ambiguous component as "OK" \u2014 use "NEEDS_REVIEW".
- If the image is blurry, poorly lit, obstructed, heavily cropped, blank, or does not clearly show a battery/assembly: return "components": [], set "overall_status": "NEEDS_REVIEW", "inspection_status": "NEEDS_REVIEW", "image_quality": "POOR" (or "GOOD" if sharp but off-subject), "needs_review": true, and "human_review_required": true.
- Set "confidence" to null unless you can honestly justify a value between 0.0 and 1.0; never fabricate arbitrary percentages.
- For "bounding_box", provide normalized coordinates { "x": 0..1, "y": 0..1, "width": 0..1, "height": 0..1 } relative to the full image (origin top-left) ONLY when the region can be genuinely localized. Otherwise set "bounding_box": null. NEVER invent fake boxes or return full-frame { x: 0, y: 0, width: 1, height: 1 }.
- Do not confuse component identification with defect detection. A component with no visible defect gets status "OK"; a component showing a visible defect gets status "DEFECT" and a concise "defect_description".

Respond strictly with a single valid JSON object matching this exact schema:
{
  "components": [
    {
      "name": "visibly identified component name",
      "confidence": null,
      "status": "OK" | "DEFECT" | "NEEDS_REVIEW",
      "defect_description": null,
      "bounding_box": { "x": 0.10, "y": 0.15, "width": 0.25, "height": 0.20 }
    }
  ],
  "overall_status": "OK" | "DEFECT" | "NEEDS_REVIEW",
  "needs_review": true,
  "inspection_status": "POTENTIALLY_OK" | "DEFECT_SUSPECTED" | "NEEDS_REVIEW",
  "inspection_summary": "concise factual description of what is visible in the battery assembly photo",
  "detected_components": ["list of visually identified parts/components"],
  "detected_defects": [
    {
      "name": "short defect label",
      "location": "where in the image (e.g. top-right positive terminal, lower casing seam, or 'Not localized')",
      "explanation": "factual visual explanation",
      "severity": "LOW" | "MEDIUM" | "HIGH" | "UNKNOWN",
      "bounding_box": { "x": 0.10, "y": 0.15, "width": 0.20, "height": 0.18 }
    }
  ],
  "recommendations": ["practical inspection / operator next steps"],
  "confidence": null,
  "image_quality": "GOOD" | "POOR",
  "human_review_required": true,
  "human_review_reason": "clear explanation of whether human inspection is required and why"
}`;
function extractJsonObject(rawText) {
  const cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/i, "").trim();
  const assertPlainObj = (val) => {
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      throw new Error("Groq vision response JSON must be an object.");
    }
    return val;
  };
  try {
    return assertPlainObj(JSON.parse(cleaned));
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return assertPlainObj(JSON.parse(cleaned.slice(start, end + 1)));
    }
    throw new Error("Groq vision response did not contain valid structured JSON.");
  }
}
function parseConfidenceValue(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw >= 0 && raw <= 1) return Number(raw.toFixed(4));
  if (raw > 1 && raw <= 100) return Number((raw / 100).toFixed(4));
  return null;
}
function xyxyToBoundingBox(xyxy) {
  if (!xyxy) return null;
  const [x1, y1, x2, y2] = xyxy;
  const width = x2 - x1;
  const height = y2 - y1;
  if (width < 0.02 || height < 0.02) return null;
  if (width > 0.96 && height > 0.96) return null;
  return {
    x: Number(x1.toFixed(4)),
    y: Number(y1.toFixed(4)),
    width: Number(width.toFixed(4)),
    height: Number(height.toFixed(4))
  };
}
function boundingBoxToXyxy(box) {
  if (!box) return null;
  return [
    Number(box.x.toFixed(4)),
    Number(box.y.toFixed(4)),
    Number(Math.min(1, box.x + box.width).toFixed(4)),
    Number(Math.min(1, box.y + box.height).toFixed(4))
  ];
}
function parseNormalizedBbox(rawBox) {
  if (!Array.isArray(rawBox) || rawBox.length !== 4) return null;
  const nums = rawBox.map((v) => Number(v));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const maxVal = Math.max(...nums);
  const scale = maxVal > 1.5 && maxVal <= 1e3 ? 1e3 : 1;
  const [rawX1, rawY1, rawX2, rawY2] = nums.map((n) => n / scale);
  const x1 = Math.max(0, Math.min(1, Math.min(rawX1, rawX2)));
  const y1 = Math.max(0, Math.min(1, Math.min(rawY1, rawY2)));
  const x2 = Math.max(0, Math.min(1, Math.max(rawX1, rawX2)));
  const y2 = Math.max(0, Math.min(1, Math.max(rawY1, rawY2)));
  const w = x2 - x1;
  const h = y2 - y1;
  if (w < 0.02 || h < 0.02) return null;
  if (w > 0.96 && h > 0.96) return null;
  return [
    Number(x1.toFixed(4)),
    Number(y1.toFixed(4)),
    Number(x2.toFixed(4)),
    Number(y2.toFixed(4))
  ];
}
function parseBoundingBoxObj(rawObj, fallbackXyxy) {
  if (rawObj && typeof rawObj === "object" && !Array.isArray(rawObj)) {
    const o = rawObj;
    const rx = Number(o.x);
    const ry = Number(o.y);
    const rw = Number(o.width);
    const rh = Number(o.height);
    if ([rx, ry, rw, rh].every((n) => Number.isFinite(n))) {
      const maxVal = Math.max(rx, ry, rx + rw, ry + rh);
      const scale = maxVal > 1.5 && maxVal <= 1e3 ? 1e3 : 1;
      const x = Math.max(0, Math.min(0.98, rx / scale));
      const y = Math.max(0, Math.min(0.98, ry / scale));
      const width = Math.max(0, Math.min(1 - x, rw / scale));
      const height = Math.max(0, Math.min(1 - y, rh / scale));
      if (width >= 0.02 && height >= 0.02 && !(width > 0.96 && height > 0.96)) {
        return {
          x: Number(x.toFixed(4)),
          y: Number(y.toFixed(4)),
          width: Number(width.toFixed(4)),
          height: Number(height.toFixed(4))
        };
      }
    }
  }
  return xyxyToBoundingBox(parseNormalizedBbox(fallbackXyxy ?? rawObj));
}
function normalizeAnalysisPayload(raw, model, verifiedModels, batterySerial, analysisId) {
  const rawQuality = String(raw.image_quality || "GOOD").trim().toUpperCase();
  const imageQuality = rawQuality === "POOR" ? "POOR" : "GOOD";
  const detectedDefects = Array.isArray(raw.detected_defects) ? raw.detected_defects.filter((d) => Boolean(d && typeof d === "object")).map((d) => {
    const sevRaw = String(d.severity || "UNKNOWN").trim().toUpperCase();
    const severity = sevRaw === "LOW" || sevRaw === "MEDIUM" || sevRaw === "HIGH" || sevRaw === "UNKNOWN" ? sevRaw : "UNKNOWN";
    const boxObj = parseBoundingBoxObj(d.bounding_box, d.bbox_xyxy);
    return {
      name: String(d.name || "Suspected visual anomaly").trim().slice(0, 120),
      location: String(d.location || "Not localized").trim().slice(0, 140),
      explanation: String(d.explanation || "Visual anomaly observed during inspection.").trim().slice(0, 500),
      severity,
      bounding_box: boxObj,
      bbox_xyxy: boundingBoxToXyxy(boxObj)
    };
  }).slice(0, 20) : [];
  const rawComponents = Array.isArray(raw.components) ? raw.components : [];
  const components = rawComponents.filter((c) => Boolean(c && typeof c === "object" && String(c.name || "").trim())).map((c) => {
    const stRaw = String(c.status || "NEEDS_REVIEW").trim().toUpperCase();
    let cStatus = stRaw === "OK" || stRaw === "DEFECT" || stRaw === "NEEDS_REVIEW" ? stRaw : "NEEDS_REVIEW";
    const defectDesc = c.defect_description !== null && c.defect_description !== void 0 ? String(c.defect_description).trim().slice(0, 400) || null : null;
    if (defectDesc && cStatus === "OK") cStatus = "DEFECT";
    if (imageQuality === "POOR" && cStatus === "OK") cStatus = "NEEDS_REVIEW";
    return {
      name: String(c.name).trim().slice(0, 100),
      confidence: parseConfidenceValue(c.confidence),
      status: cStatus,
      defect_description: defectDesc,
      bounding_box: parseBoundingBoxObj(c.bounding_box, c.bbox_xyxy)
    };
  }).slice(0, 25);
  const detectedComponents = Array.isArray(raw.detected_components) ? raw.detected_components.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 25) : components.map((c) => c.name);
  for (const name of detectedComponents) {
    if (!components.some((c) => c.name.toLowerCase() === name.toLowerCase()) && components.length < 25) {
      components.push({
        name: name.slice(0, 100),
        confidence: null,
        status: imageQuality === "POOR" ? "NEEDS_REVIEW" : "NEEDS_REVIEW",
        defect_description: null,
        bounding_box: null
      });
    }
  }
  const recommendations = Array.isArray(raw.recommendations) ? raw.recommendations.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 15) : [];
  const confidence = parseConfidenceValue(raw.confidence);
  const rawStatus = String(raw.inspection_status || "NEEDS_REVIEW").trim().toUpperCase();
  let status = rawStatus === "POTENTIALLY_OK" || rawStatus === "DEFECT_SUSPECTED" || rawStatus === "NEEDS_REVIEW" ? rawStatus : "NEEDS_REVIEW";
  const hasComponentDefect = components.some((c) => c.status === "DEFECT");
  const hasComponentReview = components.some((c) => c.status === "NEEDS_REVIEW");
  if (detectedDefects.length > 0 || hasComponentDefect) {
    status = "DEFECT_SUSPECTED";
  } else if (imageQuality === "POOR" || components.length === 0 || hasComponentReview) {
    if (status === "POTENTIALLY_OK") status = "NEEDS_REVIEW";
  }
  let overallStatus = status === "DEFECT_SUSPECTED" ? "DEFECT" : status === "POTENTIALLY_OK" ? "OK" : "NEEDS_REVIEW";
  const rawOverall = String(raw.overall_status || "").trim().toUpperCase();
  if (rawOverall === "DEFECT") {
    overallStatus = "DEFECT";
    status = "DEFECT_SUSPECTED";
  } else if (rawOverall === "NEEDS_REVIEW" && overallStatus === "OK") {
    overallStatus = "NEEDS_REVIEW";
    status = "NEEDS_REVIEW";
  }
  const needsReview = overallStatus !== "OK" || Boolean(raw.needs_review) || Boolean(raw.human_review_required);
  const humanReviewRequired = needsReview;
  const summary = String(raw.inspection_summary || "").trim().slice(0, 1e3) || "Visual review completed. Refer to component observations and human review guidance.";
  const humanReviewReason = String(raw.human_review_reason || "").trim().slice(0, 500) || (overallStatus === "DEFECT" ? "Visual anomalies or defects were suspected; physical human verification is required before clearance." : overallStatus === "NEEDS_REVIEW" ? "Image clarity, localization confidence, or subject visibility requires a human technician to inspect the battery assembly directly." : "Automated visual screening found no obvious defects, though standard operator verification remains advisable.");
  if (recommendations.length === 0) {
    recommendations.push(
      humanReviewRequired ? "Perform a hands-on visual and electrical check of the flagged assembly area before advancing." : "Proceed with standard station sign-off and physical polarity/torque check."
    );
  }
  return {
    analysis_id: analysisId,
    provider: "groq",
    model,
    verified_models: verifiedModels,
    battery_serial: batterySerial,
    inspection_status: status,
    overall_status: overallStatus,
    needs_review: needsReview,
    components,
    defects: detectedDefects,
    localization_note: "VLM-assisted approximate visual localization via Groq Vision (not a calibrated YOLO/industrial object detector). Verify bounding boxes and statuses manually.",
    inspection_summary: summary,
    detected_components: detectedComponents,
    detected_defects: detectedDefects,
    recommendations,
    confidence,
    image_quality: imageQuality,
    human_review_required: humanReviewRequired,
    human_review_reason: humanReviewReason
  };
}
async function analyzeBatteryWithGroq(params) {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      detail: "GROQ_API_KEY is not configured in server environment secrets."
    };
  }
  const listing = await fetchVerifiedGroqVisionModels();
  if (!listing.ok || listing.models.length === 0) {
    return {
      ok: false,
      status: listing.status,
      detail: listing.error || "No verified Groq vision model is accessible to this account."
    };
  }
  if (!params.imageBuffer || params.imageBuffer.length === 0) {
    return {
      ok: false,
      status: 400,
      detail: "Image payload is empty."
    };
  }
  const normalizedMime = params.contentType === "image/jpg" ? "image/jpeg" : params.contentType.toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(normalizedMime)) {
    return {
      ok: false,
      status: 400,
      detail: "Unsupported image MIME type for Groq Vision analysis. Allowed: JPEG, PNG, WebP."
    };
  }
  const base64 = params.imageBuffer.toString("base64");
  const dataUri = `data:${normalizedMime};base64,${base64}`;
  const contextParts = [];
  if (params.batterySerial) contextParts.push(`Battery Serial / Unit ID: ${params.batterySerial}.`);
  if (params.stationCode) contextParts.push(`Station: ${params.stationCode}.`);
  if (typeof params.sopStepNumber === "number" && Number.isFinite(params.sopStepNumber) && params.sopStepNumber > 0) {
    contextParts.push(`Assembly SOP Step: ${params.sopStepNumber}.`);
  }
  const serialContext = contextParts.length > 0 ? `${contextParts.join(" ")} ` : "";
  let lastErrorDetail = "Groq Vision API request failed.";
  let lastStatus = 502;
  for (const modelId of listing.models.slice(0, 3)) {
    const reqStartedAt = Date.now();
    let res;
    try {
      res = await fetch(GROQ_CHAT_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: modelId,
          temperature: 0.1,
          max_completion_tokens: 1400,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: BATTERY_INSPECTION_SYSTEM_PROMPT
            },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: `${serialContext}Inspect this battery assembly photograph for visible defects, terminal damage, corrosion, deformation, missing visible components, orientation errors, loose connectors, or insulation damage. Return strict JSON.`
                },
                {
                  type: "image_url",
                  image_url: { url: dataUri }
                }
              ]
            }
          ]
        }),
        signal: AbortSignal.timeout(45e3)
      });
    } catch (err) {
      lastStatus = 504;
      const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      lastErrorDetail = isTimeout ? `Groq Vision API timed out after 45s using model ${modelId}.` : "Lost connection while contacting Groq Vision API.";
      continue;
    }
    let body = {};
    try {
      body = await res.json();
    } catch {
      body = {};
    }
    if (!res.ok) {
      const msg = body.error?.message || `Groq API returned HTTP ${res.status}.`;
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: 502,
          detail: "Groq API authentication failed. Verify GROQ_API_KEY permissions and validity."
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          detail: `Groq API rate limit reached: ${msg}`
        };
      }
      lastStatus = res.status >= 400 && res.status < 500 ? 400 : 502;
      lastErrorDetail = `Groq model ${modelId} rejected request: ${msg}`;
      if (/model|vision|image|decommissioned|unsupported|not found/i.test(msg)) {
        continue;
      }
      return { ok: false, status: lastStatus, detail: lastErrorDetail };
    }
    const content = body.choices?.[0]?.message?.content;
    if (!content) {
      lastStatus = 502;
      lastErrorDetail = `Groq model ${modelId} returned an empty response.`;
      continue;
    }
    try {
      const parsed = extractJsonObject(content);
      const normalized = normalizeAnalysisPayload(
        parsed,
        modelId,
        listing.models,
        params.batterySerial ?? null,
        params.analysisId
      );
      return {
        ok: true,
        result: {
          ...normalized,
          analyzed_at: (/* @__PURE__ */ new Date()).toISOString(),
          inference_ms: Date.now() - reqStartedAt
        }
      };
    } catch (err) {
      lastStatus = 502;
      lastErrorDetail = err instanceof Error ? err.message : "Unable to parse Groq Vision JSON response.";
    }
  }
  return {
    ok: false,
    status: lastStatus,
    detail: lastErrorDetail
  };
}

// server/ai.ts
function getAiModelStatus() {
  const groqKeyPresent = Boolean((process.env.GROQ_API_KEY || config.groqApiKey || "").trim());
  if (!groqKeyPresent) {
    return {
      loaded: false,
      status: "not_configured",
      label: "GROQ API KEY MISSING",
      detail: "GROQ_API_KEY is not configured in server environment secrets.",
      backend: "groq_vision",
      active_model_version: null,
      onnx_runtime_available: false,
      ultralytics_available: false,
      weights_on_disk: false,
      groq_configured: false,
      groq_accessible: false
    };
  }
  return {
    loaded: true,
    status: "ready",
    label: "GROQ VISION READY",
    detail: "All image upload, live camera, and guest scans route through Node.js \u2192 Groq Vision API.",
    backend: "groq_vision",
    active_model_version: (process.env.GROQ_VISION_MODEL || config.groqVisionModel || "").trim() || "auto-verified",
    onnx_runtime_available: false,
    ultralytics_available: false,
    weights_on_disk: false,
    groq_configured: true,
    groq_accessible: void 0
  };
}
async function getEffectiveAiStatus() {
  const groq = await getGroqVisionServiceStatus(true);
  if (!groq.configured) {
    return {
      loaded: false,
      status: "not_configured",
      label: "GROQ API KEY MISSING",
      detail: groq.detail,
      backend: "groq_vision",
      active_model_version: null,
      onnx_runtime_available: false,
      ultralytics_available: false,
      weights_on_disk: false,
      groq_configured: false,
      groq_accessible: false
    };
  }
  if (!groq.accessible || !groq.selected_model) {
    return {
      loaded: false,
      status: "error",
      label: "GROQ VISION ERROR",
      detail: groq.detail,
      backend: "groq_vision",
      active_model_version: null,
      onnx_runtime_available: false,
      ultralytics_available: false,
      weights_on_disk: false,
      groq_configured: true,
      groq_accessible: false
    };
  }
  return {
    loaded: true,
    status: "ready",
    label: "GROQ VISION READY",
    detail: groq.detail,
    backend: "groq_vision",
    active_model_version: groq.selected_model,
    onnx_runtime_available: false,
    ultralytics_available: false,
    weights_on_disk: false,
    groq_configured: true,
    groq_accessible: true
  };
}
async function forwardImageToInferenceService(params) {
  const analysisId = `GVA-${Date.now().toString(36).toUpperCase()}-${crypto6.randomBytes(3).toString("hex").toUpperCase()}`;
  const outcome = await analyzeBatteryWithGroq({
    imageBuffer: params.fileBuffer,
    contentType: params.mimetype,
    batterySerial: params.batterySerial || null,
    stationCode: params.stationCode || null,
    sopStepNumber: params.sopStepNumber ?? null,
    analysisId
  });
  if (!outcome.ok) {
    return {
      ok: false,
      status: outcome.status,
      detail: outcome.detail,
      ai_model_status: outcome.status === 503 ? "not_configured" : "error",
      ai_model_label: "GROQ VISION ERROR"
    };
  }
  const a = outcome.result;
  const overallStatus = a.inspection_status === "POTENTIALLY_OK" ? "PASS" : a.inspection_status === "DEFECT_SUSPECTED" ? "FAIL" : "HOLD";
  const detections = a.detected_defects.map((defect, idx) => {
    const localized = Array.isArray(defect.bbox_xyxy) && defect.bbox_xyxy.length === 4;
    return {
      class_id: idx,
      class_name: defect.name,
      confidence: typeof a.confidence === "number" ? Math.max(0, Math.min(1, a.confidence)) : 0,
      bbox_xyxy: localized ? defect.bbox_xyxy : [0, 0, 1, 1],
      is_localized: localized,
      location: defect.location || "Not localized",
      explanation: defect.explanation || null,
      severity: defect.severity,
      verification_status: defect.severity === "HIGH" ? "DEFECT_HIGH" : defect.severity === "MEDIUM" ? "DEFECT_MEDIUM" : defect.severity === "LOW" ? "LOW_CONFIDENCE" : "NEEDS_REVIEW"
    };
  });
  return {
    ok: true,
    data: {
      model_version: a.model,
      inference_ms: typeof a.inference_ms === "number" ? a.inference_ms : 0,
      aruco_markers_detected: 0,
      homography_calibrated: false,
      overall_status: overallStatus,
      polarity_status: `Image Quality: ${a.image_quality}`,
      orientation_summary: a.inspection_summary,
      image_quality: a.image_quality,
      recommendations: a.recommendations,
      detected_components: a.detected_components,
      human_review_required: a.human_review_required,
      human_review_reason: a.human_review_reason,
      detections
    }
  };
}

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path3.dirname(__filename);
var APP_VERSION = "2.0.0-node";
function serializeUser(row, roleName) {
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
    created_at: row.created_at ? new Date(String(row.created_at)).toISOString() : (/* @__PURE__ */ new Date()).toISOString()
  };
}
function requireDb(req, res, next) {
  const pool = getPool();
  if (!pool) {
    res.status(503).json({
      detail: "DATABASE DISCONNECTED \u2014 Neon PostgreSQL secret (noen_db or DATABASE_URL) is not configured in this server process."
    });
    return;
  }
  req.db = pool;
  next();
}
async function loadUserById(pool, userId) {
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
    created_at: row.created_at ? new Date(String(row.created_at)).toISOString() : (/* @__PURE__ */ new Date()).toISOString()
  };
}
async function requireAuth(req, res, next) {
  const pool = getPool();
  if (!pool) {
    res.status(503).json({ detail: "DATABASE DISCONNECTED \u2014 Database is not configured." });
    return;
  }
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ detail: "Authentication required." });
    return;
  }
  const decoded = verifyAccessToken(token);
  if (!decoded) {
    res.status(401).json({ detail: "Invalid or expired access token." });
    return;
  }
  try {
    if (decoded.sid) {
      const sessRes = await pool.query(
        `SELECT revoked_at, expires_at FROM sessions WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [decoded.sid, decoded.sub]
      );
      const sess = sessRes.rows[0];
      if (!sess || sess.revoked_at || new Date(String(sess.expires_at)).getTime() <= Date.now()) {
        res.status(401).json({ detail: "Session has been revoked or expired. Please sign in again." });
        return;
      }
    }
    const user = await loadUserById(pool, decoded.sub);
    if (!user || !user.is_active) {
      res.status(401).json({ detail: "Account is inactive or no longer exists." });
      return;
    }
    req.user = user;
    req.db = pool;
    next();
  } catch (err) {
    console.error("[auth] requireAuth DB error:", err instanceof Error ? err.name : "Error");
    res.status(503).json({ detail: "Database temporarily unavailable during authentication." });
  }
}
function requireRole(allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ detail: "Authentication required." });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ detail: "Insufficient role privileges for this action." });
      return;
    }
    next();
  };
}
function requirePermission(perm) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ detail: "Authentication required." });
      return;
    }
    if (!req.user.permissions.includes(perm)) {
      res.status(403).json({ detail: `Missing required permission: ${perm}` });
      return;
    }
    next();
  };
}
async function generateUniqueOperatorCode(pool, fullName, requested) {
  const base = (requested || fullName.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6) || "USR").slice(0, 12);
  let candidate = requested ? base : `OP-${base}-${crypto7.randomBytes(2).toString("hex").toUpperCase()}`;
  for (let i = 0; i < 6; i++) {
    const check = await pool.query("SELECT 1 FROM users WHERE operator_code = $1 LIMIT 1", [candidate]);
    if (check.rowCount === 0) return candidate;
    candidate = `OP-${crypto7.randomBytes(4).toString("hex").toUpperCase()}`;
  }
  return `OP-${crypto7.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
}
async function issueSessionAndTokens(req, res, pool, user, rememberMe) {
  const rawRefresh = crypto7.randomBytes(40).toString("base64url");
  const refreshHash = hashToken(rawRefresh);
  const ttlDays = rememberMe ? config.rememberMeExpireDays : config.refreshTokenExpireDays;
  const expiresAt = new Date(Date.now() + ttlDays * 86400 * 1e3);
  const sessionId = crypto7.randomUUID();
  const ua = String(req.headers["user-agent"] || "").slice(0, 255) || null;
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
    user: serializeUser(user, user.role)
  };
}
function makeReportNumber() {
  const d = /* @__PURE__ */ new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `BGE-${ymd}-${crypto7.randomBytes(3).toString("hex").toUpperCase()}`;
}
async function resolveOrCreateBatteryUnit(client, serialRaw) {
  const serial = (serialRaw || "").trim().slice(0, 80) || `UNLABELED-${crypto7.randomBytes(3).toString("hex").toUpperCase()}`;
  const existing = await client.query(
    "SELECT id, serial_number FROM battery_units WHERE serial_number = $1 LIMIT 1",
    [serial]
  );
  if (existing.rows[0]) {
    return { id: existing.rows[0].id, serial: existing.rows[0].serial_number };
  }
  const id = crypto7.randomUUID();
  await client.query(
    `INSERT INTO battery_units (id, serial_number, status, current_step) VALUES ($1,$2,'in_assembly',1)`,
    [id, serial]
  );
  return { id, serial };
}
function buildDateSeries(days) {
  const out = [];
  const now = /* @__PURE__ */ new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}
var app = express();
app.set("trust proxy", 1);
function wrapAsyncHandler(fn) {
  if (typeof fn !== "function" || fn.length === 4) return fn;
  return function wrappedAsync(req, res, next) {
    try {
      const result = fn(req, res, next);
      if (result && typeof result.catch === "function") {
        result.catch(next);
      }
      return result;
    } catch (err) {
      next(err);
    }
  };
}
for (const method of ["get", "post", "put", "patch", "delete", "all"]) {
  const orig = app[method].bind(app);
  app[method] = (...args) => {
    if (method === "get" && args.length === 1) {
      return orig(args[0]);
    }
    const wrapped = args.map(
      (arg) => typeof arg === "function" ? wrapAsyncHandler(arg) : Array.isArray(arg) ? arg.map(wrapAsyncHandler) : arg
    );
    return orig(...wrapped);
  };
}
var allowedOrigins = getCorsOrigins();
var isOriginAllowed = (origin, expectedHost) => {
  const clean = origin.replace(/\/+$/, "");
  let normalizedOrigin = clean.toLowerCase();
  let parsedHost = "";
  try {
    const parsedOrigin = new URL(clean);
    normalizedOrigin = parsedOrigin.origin.toLowerCase();
    parsedHost = parsedOrigin.host.toLowerCase();
  } catch {
    return false;
  }
  if (allowedOrigins.includes(normalizedOrigin)) return true;
  if (expectedHost && parsedHost === expectedHost) return true;
  if (!config.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalizedOrigin)) {
    return true;
  }
  if (/^https:\/\/([a-z0-9-]+\.)+run\.app$/i.test(normalizedOrigin)) {
    return true;
  }
  return false;
};
app.use(
  cors((req, callback) => {
    const expectedHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
    callback(null, {
      origin: (origin, originCb) => {
        if (!origin) return originCb(null, true);
        if (isOriginAllowed(origin, expectedHost)) return originCb(null, true);
        return originCb(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Authorization", "Content-Type", "X-Requested-With", "X-Worker-Token"]
    });
  })
);
app.options("/api/*", (req, res) => {
  const origin = req.headers.origin;
  const expectedHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  if (origin && !isOriginAllowed(origin, expectedHost)) {
    console.warn(`[cors] Rejected preflight from unconfigured origin: ${origin}`);
    res.status(403).json({
      detail: "Origin is not permitted by CORS configuration. Add this frontend URL to FRONTEND_ORIGIN or ALLOWED_ORIGINS."
    });
    return;
  }
  res.status(204).end();
});
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
app.use(cookieParser());
app.use(express.json({ limit: "2mb" }));
var upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxImageUploadMb * 1024 * 1024 }
});
var authBuckets = /* @__PURE__ */ new Map();
var scanBuckets = /* @__PURE__ */ new Map();
var authRateLimit = rateLimitMiddleware(authBuckets, config.authRateLimitPerMinute);
var scanRateLimit = rateLimitMiddleware(scanBuckets, config.publicScanRateLimitPerMinute);
var observedDiagnostics = {
  database: {
    status: getDatabaseConfigStatus().configured ? "unknown" : "unconfigured",
    configured: getDatabaseConfigStatus().configured,
    last_checked_at: null,
    error: getDatabaseConfigStatus().configured ? null : "DATABASE_URL / noen_db not configured."
  },
  groq_vision: {
    status: (process.env.GROQ_API_KEY || config.groqApiKey || "").trim() ? "unknown" : "unconfigured",
    configured: Boolean((process.env.GROQ_API_KEY || config.groqApiKey || "").trim()),
    model: null,
    last_checked_at: null
  }
};
function recordDbHealthObservation(result) {
  observedDiagnostics.database = {
    status: !result.database_config.configured ? "unconfigured" : result.connected ? "connected" : "disconnected",
    configured: result.database_config.configured,
    last_checked_at: (/* @__PURE__ */ new Date()).toISOString(),
    error: result.connected ? null : result.error || "Database unreachable."
  };
}
function recordAiHealthObservation(ai) {
  observedDiagnostics.groq_vision = {
    status: !ai.groq_configured ? "unconfigured" : ai.loaded ? "ready" : "error",
    configured: Boolean(ai.groq_configured),
    model: ai.active_model_version,
    last_checked_at: (/* @__PURE__ */ new Date()).toISOString()
  };
}
var healthHandler = (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "BattGuard Edge API (Node.js)",
    version: APP_VERSION,
    environment: config.environment,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    api: { status: "ok" },
    database: observedDiagnostics.database,
    groq_vision: observedDiagnostics.groq_vision,
    cors_origins_configured: allowedOrigins.length
  });
};
app.get("/health", (req, res, next) => {
  if (req.headers.accept && req.headers.accept.includes("text/html")) {
    next();
    return;
  }
  healthHandler(req, res);
});
app.get("/api/health", healthHandler);
var dbHealthHandler = async (_req, res) => {
  const result = await inspectDatabaseHealth();
  recordDbHealthObservation(result);
  res.status(result.connected ? 200 : 503).json(result);
};
app.get("/health/db", dbHealthHandler);
app.get("/api/health/db", dbHealthHandler);
var readyHandler = async (_req, res) => {
  const dbHealth = await inspectDatabaseHealth();
  recordDbHealthObservation(dbHealth);
  const ai = await getEffectiveAiStatus();
  recordAiHealthObservation(ai);
  const storageWritable = checkStorageWritable();
  const details = [];
  if (!dbHealth.connected) {
    details.push(dbHealth.error || "Neon PostgreSQL database is disconnected.");
  } else if (dbHealth.missing_tables.length > 0) {
    details.push(`Missing core tables: ${dbHealth.missing_tables.join(", ")}`);
  }
  if (!ai.loaded) {
    details.push(ai.detail);
  }
  if (!storageWritable) {
    details.push("Private artifact storage directory is not writable.");
  }
  const ready = dbHealth.connected && dbHealth.missing_tables.length === 0 && storageWritable;
  res.status(ready ? 200 : 503).json({
    ready,
    database: dbHealth.connected ? "connected" : "disconnected",
    migration_status: dbHealth.migration_status,
    core_tables: dbHealth.core_tables,
    missing_tables: dbHealth.missing_tables,
    total_tables: dbHealth.total_tables,
    database_config: dbHealth.database_config,
    redis: "not_configured",
    celery_worker: "not_configured",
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
    details
  });
};
app.get("/ready", readyHandler);
app.get("/api/ready", readyHandler);
app.get("/api/system/status", async (_req, res) => {
  const dbHealth = await inspectDatabaseHealth();
  const ai = await getEffectiveAiStatus();
  const guestStorage = getGuestStorageStatus();
  const pool = getPool();
  let onlineCount = 0;
  let totalWorkers = 0;
  if (pool && dbHealth.connected) {
    try {
      const cutoff = new Date(Date.now() - config.workerOfflineAfterSeconds * 1e3).toISOString();
      const totalRes = await pool.query("SELECT COUNT(*)::text AS cnt FROM worker_devices");
      totalWorkers = Number(totalRes.rows[0]?.cnt || 0);
      const onRes = await pool.query(
        `SELECT COUNT(*)::text AS cnt FROM worker_devices WHERE status = 'online' AND last_heartbeat_at >= $1`,
        [cutoff]
      );
      onlineCount = Number(onRes.rows[0]?.cnt || 0);
    } catch {
    }
  }
  const details = [];
  if (!dbHealth.connected) {
    details.push(dbHealth.error || "Database disconnected.");
  } else {
    details.push(
      `Neon PostgreSQL connected via ${dbHealth.database_config.source_env} (SELECT 1 verified, ${dbHealth.total_tables} public tables).`
    );
  }
  details.push(`Runtime: Node.js ${process.version} (Express + Vite single-process server on port ${config.port}).`);
  details.push(`Secret presence \u2014 noen_db: ${dbHealth.database_config.secret_presence.noen_db}, DATABASE_URL: ${dbHealth.database_config.secret_presence.DATABASE_URL}.`);
  details.push(ai.detail);
  if (guestStorage.error) details.push(guestStorage.error);
  res.json({
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    api_label: "API ONLINE",
    database_label: dbHealth.connected ? dbHealth.missing_tables.length === 0 ? "DATABASE CONNECTED" : "SCHEMA INCOMPLETE" : "DATABASE DISCONNECTED",
    ai_model_label: ai.label,
    ai_model_status: ai.status,
    ai_model_detail: ai.detail,
    ai_worker_label: onlineCount > 0 ? "AI WORKER ONLINE" : "AI WORKER OFFLINE",
    guest_storage_label: guestStorage.ready ? "GUEST STORAGE READY" : "GUEST STORAGE ERROR",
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
    redis_status: "not_configured",
    details
  });
});
app.get("/api/workers/status", async (_req, res) => {
  const pool = getPool();
  if (!pool) {
    res.json({
      status_label: "AI WORKER OFFLINE",
      online_count: 0,
      total_count: 0,
      workers: [],
      database_error: true
    });
    return;
  }
  try {
    const rows = await pool.query("SELECT * FROM worker_devices ORDER BY created_at DESC");
    const cutoffMs = Date.now() - config.workerOfflineAfterSeconds * 1e3;
    const workers = rows.rows.map((w) => {
      const lastMs = w.last_heartbeat_at ? new Date(String(w.last_heartbeat_at)).getTime() : 0;
      const isOnline = lastMs >= cutoffMs;
      return {
        id: w.id,
        device_code: w.device_code,
        name: w.name,
        device_type: w.device_type,
        status: isOnline ? "online" : "offline",
        capabilities: w.capabilities || {},
        last_heartbeat_at: w.last_heartbeat_at ? new Date(String(w.last_heartbeat_at)).toISOString() : null
      };
    });
    const onlineCount = workers.filter((w) => w.status === "online").length;
    res.json({
      status_label: onlineCount > 0 ? "AI WORKER ONLINE" : "AI WORKER OFFLINE",
      online_count: onlineCount,
      total_count: workers.length,
      workers,
      database_error: false
    });
  } catch {
    res.json({
      status_label: "AI WORKER OFFLINE",
      online_count: 0,
      total_count: 0,
      workers: [],
      database_error: true
    });
  }
});
app.post("/api/workers/heartbeat", requireDb, async (req, res) => {
  const provided = String(req.headers["x-worker-token"] || "");
  if (!config.workerApiToken || !provided) {
    res.status(401).json({ detail: "Worker token authentication failed." });
    return;
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(config.workerApiToken);
  if (a.length !== b.length || !crypto7.timingSafeEqual(a, b)) {
    res.status(401).json({ detail: "Worker token authentication failed." });
    return;
  }
  const deviceCode = String(req.body?.device_code || "").trim().slice(0, 64);
  if (!deviceCode) {
    res.status(400).json({ detail: "device_code is required." });
    return;
  }
  const name = String(req.body?.name || deviceCode).slice(0, 160);
  const deviceType = String(req.body?.device_type || "cpu_node").slice(0, 48);
  const capabilities = typeof req.body?.capabilities === "object" && req.body.capabilities ? req.body.capabilities : {};
  await req.db.query(
    `INSERT INTO worker_devices (id, device_code, name, device_type, status, capabilities, last_heartbeat_at)
     VALUES ($1,$2,$3,$4,'online',$5,NOW())
     ON CONFLICT (device_code) DO UPDATE
     SET name = EXCLUDED.name,
         device_type = EXCLUDED.device_type,
         status = 'online',
         capabilities = EXCLUDED.capabilities,
         last_heartbeat_at = NOW()`,
    [crypto7.randomUUID(), deviceCode, name, deviceType, JSON.stringify(capabilities)]
  );
  res.json({ status: "ok", device_code: deviceCode });
});
app.get("/api/auth/status", async (_req, res) => {
  const pool = getPool();
  if (!pool) {
    res.status(503).json({
      detail: "DATABASE DISCONNECTED \u2014 Neon PostgreSQL connection is not configured.",
      database_connected: false,
      bootstrap_required: false,
      first_run_claim_available: false,
      admin_configured: false,
      self_registration_enabled: config.enableSelfRegistration,
      admin_mfa_required: config.adminMfaRequired
    });
    return;
  }
  try {
    const adminRes = await pool.query(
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
      admin_mfa_required: config.adminMfaRequired
    });
  } catch (err) {
    console.error("[auth/status] Database query failed:", err instanceof Error ? err.name : "Error");
    res.status(503).json({
      detail: "Database unavailable while verifying authentication status.",
      database_connected: false,
      bootstrap_required: false,
      first_run_claim_available: false,
      admin_configured: false,
      self_registration_enabled: config.enableSelfRegistration,
      admin_mfa_required: config.adminMfaRequired
    });
  }
});
app.post("/api/auth/bootstrap/setup-mfa", authRateLimit, requireDb, async (req, res) => {
  const pool = req.db;
  await ensureDefaultRoles(pool);
  const existingAdmin = await pool.query(
    `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'Administrator' LIMIT 1`
  );
  if ((existingAdmin.rowCount || 0) > 0) {
    res.status(409).json({ detail: "An Administrator account already exists." });
    return;
  }
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ detail: "Enter a valid administrator email first." });
    return;
  }
  const secret = generateTotpSecret();
  const otpauthUri = `otpauth://totp/BattGuard%20Edge:${encodeURIComponent(email)}?secret=${secret}&issuer=BattGuard%20Edge`;
  const enrollmentToken = createAdminBootstrapMfaToken(email, secret);
  res.json({
    secret,
    otpauth_uri: otpauthUri,
    enrollment_token: enrollmentToken
  });
});
app.post("/api/auth/bootstrap", authRateLimit, requireDb, async (req, res) => {
  const pool = req.db;
  await ensureDefaultRoles(pool);
  const email = String(req.body?.email || "").trim().toLowerCase();
  const fullName = String(req.body?.full_name || "").trim();
  const password = String(req.body?.password || "");
  const opReq = String(req.body?.operator_code || "").trim();
  const enrollmentToken = String(req.body?.enrollment_token || "").trim();
  const mfaCode = String(req.body?.mfa_code || "").trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !fullName || fullName.length < 2) {
    res.status(400).json({ detail: "Valid administrator email and full name are required." });
    return;
  }
  const pwIssues = validatePasswordStrength(password);
  if (pwIssues.length > 0) {
    res.status(400).json({ detail: `Password must include: ${pwIssues.join(", ")}.` });
    return;
  }
  let mfaSecret = null;
  let mfaEnabled = false;
  if (config.adminMfaRequired || enrollmentToken) {
    if (!enrollmentToken || !mfaCode) {
      res.status(400).json({
        detail: "Generate your authenticator key and enter the 6-digit MFA verification code to complete administrator setup."
      });
      return;
    }
    const decodedSecret = verifyAdminBootstrapMfaToken(enrollmentToken, email);
    if (!decodedSecret) {
      res.status(400).json({ detail: "MFA enrollment session expired or does not match email. Generate a new key." });
      return;
    }
    if (!verifyTotpCode(decodedSecret, mfaCode)) {
      res.status(400).json({ detail: "Invalid 6-digit MFA authenticator code." });
      return;
    }
    mfaSecret = decodedSecret;
    mfaEnabled = true;
  }
  const client = await pool.connect();
  let createdAdminId = null;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(90421)");
    const existingAdmin = await client.query(
      `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'Administrator' LIMIT 1`
    );
    if ((existingAdmin.rowCount || 0) > 0) {
      await client.query("ROLLBACK");
      res.status(409).json({ detail: "An Administrator account already exists." });
      return;
    }
    const emailTaken = await client.query("SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
    if ((emailTaken.rowCount || 0) > 0) {
      await client.query("ROLLBACK");
      res.status(409).json({ detail: "An account with this email already exists." });
      return;
    }
    const roleRes = await client.query(`SELECT id FROM roles WHERE name = 'Administrator' LIMIT 1`);
    const roleId = roleRes.rows[0]?.id;
    if (!roleId) {
      await client.query("ROLLBACK");
      res.status(500).json({ detail: "Administrator role missing." });
      return;
    }
    createdAdminId = crypto7.randomUUID();
    const opCode = await generateUniqueOperatorCode(client, fullName, opReq || void 0);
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
      battery_serial: "SYSTEM",
      operator_id: opCode,
      station_id: "AUTH",
      sop_version: "n/a",
      assembly_step: "admin_bootstrap",
      detection_result: mfaEnabled ? "ADMINISTRATOR_CREATED_MFA" : "ADMINISTRATOR_CREATED",
      confidence_score: null,
      model_version: "auth",
      keyframe_hash: computeSha256(`bootstrap:${createdAdminId}`)
    });
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
    }
    const pgCode = err?.code;
    if (pgCode === "23505") {
      res.status(409).json({ detail: "An Administrator account or email already exists." });
      return;
    }
    console.error("[auth/bootstrap] Transaction failed:", err instanceof Error ? err.name : "Error");
    res.status(503).json({ detail: "Database error while creating the administrator account. Please retry." });
    return;
  } finally {
    client.release();
  }
  try {
    const user = await loadUserById(pool, createdAdminId);
    if (!user) {
      res.status(503).json({ detail: "Administrator account was created, but loading the profile failed. Please sign in." });
      return;
    }
    const out = await issueSessionAndTokens(req, res, pool, user, false);
    res.status(201).json(out);
  } catch (err) {
    console.error("[auth/bootstrap] Post-commit session error:", err instanceof Error ? err.name : "Error");
    res.status(503).json({
      detail: "Administrator account was created, but session initialization failed. Please sign in on the Administrator Sign In page."
    });
  }
});
app.post("/api/auth/register", authRateLimit, requireDb, async (req, res) => {
  if (!config.enableSelfRegistration) {
    res.status(403).json({ detail: "Self-registration is currently disabled by administrator." });
    return;
  }
  const pool = req.db;
  const fullName = String(req.body?.full_name || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const confirmPassword = String(req.body?.confirm_password || "");
  const organization = req.body?.organization ? String(req.body.organization).trim().slice(0, 160) : null;
  const employeeId = req.body?.employee_id ? String(req.body.employee_id).trim().slice(0, 80) : null;
  const acceptTerms = Boolean(req.body?.accept_terms);
  if (!fullName || fullName.length < 2) {
    res.status(400).json({ detail: "Full name is required." });
    return;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ detail: "A valid email address is required." });
    return;
  }
  if (password !== confirmPassword) {
    res.status(400).json({ detail: "Passwords do not match." });
    return;
  }
  if (!acceptTerms) {
    res.status(400).json({ detail: "You must accept the terms of service." });
    return;
  }
  const pwIssues = validatePasswordStrength(password);
  if (pwIssues.length > 0) {
    res.status(400).json({ detail: `Password must include: ${pwIssues.join(", ")}.` });
    return;
  }
  await ensureDefaultRoles(pool);
  const exists = await pool.query("SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
  if ((exists.rowCount || 0) > 0) {
    res.status(409).json({ detail: "An account with this email already exists." });
    return;
  }
  const roleRes = await pool.query(`SELECT id FROM roles WHERE name = 'User' LIMIT 1`);
  const roleId = roleRes.rows[0]?.id;
  if (!roleId) {
    res.status(500).json({ detail: "Standard User role is missing." });
    return;
  }
  const id = crypto7.randomUUID();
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
    battery_serial: "SYSTEM",
    operator_id: opCode,
    station_id: "AUTH",
    sop_version: "n/a",
    assembly_step: "user_registration",
    detection_result: "USER_REGISTERED",
    confidence_score: null,
    model_version: "auth",
    keyframe_hash: computeSha256(`register:${id}:${email}`)
  });
  res.status(201).json({
    message: "Account created successfully. You can now sign in.",
    user: serializeUser(createdRes.rows[0], "User")
  });
});
app.post("/api/auth/login", authRateLimit, requireDb, async (req, res) => {
  const pool = req.db;
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const rememberMe = Boolean(req.body?.remember_me);
  if (!email || !password) {
    res.status(400).json({ detail: "Email and password are required." });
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
    res.status(401).json({ detail: "Invalid email or password." });
    return;
  }
  if (!row.is_active) {
    res.status(403).json({ detail: "This account has been deactivated by an administrator." });
    return;
  }
  await pool.query("UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1", [row.id]);
  const fullUser = await loadUserById(pool, String(row.id));
  await appendAuditRecord(pool, {
    battery_serial: "SYSTEM",
    operator_id: String(row.operator_code),
    station_id: "AUTH",
    sop_version: "n/a",
    assembly_step: "user_login",
    detection_result: "LOGIN_SUCCESS",
    confidence_score: null,
    model_version: "auth",
    keyframe_hash: computeSha256(`login:${row.id}:${Date.now()}`)
  });
  const out = await issueSessionAndTokens(req, res, pool, fullUser, rememberMe);
  res.json(out);
});
app.post("/api/auth/admin-login", authRateLimit, requireDb, async (req, res) => {
  const pool = req.db;
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const mfaCode = req.body?.mfa_code ? String(req.body.mfa_code).trim() : "";
  const rememberMe = Boolean(req.body?.remember_me);
  if (!email || !password) {
    res.status(400).json({ detail: "Administrator email and password are required." });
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
    res.status(401).json({ detail: "Invalid administrator credentials." });
    return;
  }
  if (!row.is_active) {
    res.status(403).json({ detail: "Account is disabled." });
    return;
  }
  if (String(row.role_name) !== "Administrator") {
    res.status(403).json({ detail: "Administrator role required for admin sign-in." });
    return;
  }
  if (row.mfa_enabled && row.mfa_secret) {
    if (!mfaCode || !verifyTotpCode(String(row.mfa_secret), mfaCode)) {
      res.status(401).json({
        detail: "Valid 6-digit MFA authenticator code required.",
        mfa_required: true
      });
      return;
    }
  } else if (config.adminMfaRequired) {
    res.status(403).json({
      detail: "Administrator MFA is required before signing in.",
      mfa_required: true
    });
    return;
  }
  await pool.query("UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1", [row.id]);
  const fullUser = await loadUserById(pool, String(row.id));
  await appendAuditRecord(pool, {
    battery_serial: "SYSTEM",
    operator_id: String(row.operator_code),
    station_id: "AUTH",
    sop_version: "n/a",
    assembly_step: "admin_login",
    detection_result: "ADMIN_LOGIN_SUCCESS",
    confidence_score: null,
    model_version: "auth",
    keyframe_hash: computeSha256(`admin_login:${row.id}:${Date.now()}`)
  });
  const out = await issueSessionAndTokens(req, res, pool, fullUser, rememberMe);
  res.json(out);
});
app.post("/api/auth/refresh", requireDb, async (req, res) => {
  if (!verifyCsrfHeaderIfCookieAuth(req, res)) return;
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  if (!rawToken) {
    res.status(401).json({ detail: "No active session cookie." });
    return;
  }
  const pool = req.db;
  const hashed = hashToken(String(rawToken));
  const sessRes = await pool.query(
    `SELECT * FROM sessions WHERE refresh_token_hash = $1 LIMIT 1`,
    [hashed]
  );
  const sess = sessRes.rows[0];
  if (!sess || sess.revoked_at || new Date(String(sess.expires_at)).getTime() < Date.now()) {
    clearRefreshCookie(req, res);
    res.status(401).json({ detail: "Session expired or revoked." });
    return;
  }
  const user = await loadUserById(pool, String(sess.user_id));
  if (!user || !user.is_active) {
    clearRefreshCookie(req, res);
    res.status(401).json({ detail: "User account is inactive." });
    return;
  }
  const rotated = await pool.query(
    "UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING id",
    [sess.id]
  );
  if ((rotated.rowCount || 0) === 0) {
    clearRefreshCookie(req, res);
    res.status(401).json({ detail: "Session token has already been used or revoked." });
    return;
  }
  const out = await issueSessionAndTokens(req, res, pool, user, Boolean(sess.remember_me));
  res.json(out);
});
app.post("/api/auth/logout", async (req, res) => {
  const pool = getPool();
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  const bearer = extractBearerToken(req);
  const decodedBearer = bearer ? verifyAccessToken(bearer) : null;
  if (pool) {
    if (rawToken) {
      try {
        await pool.query("UPDATE sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1", [hashToken(String(rawToken))]);
      } catch {
      }
    }
    if (decodedBearer?.sid) {
      try {
        await pool.query("UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND user_id = $2", [
          decodedBearer.sid,
          decodedBearer.sub
        ]);
      } catch {
      }
    }
  }
  clearRefreshCookie(req, res);
  res.json({ message: "Signed out." });
});
app.post("/api/auth/forgot-password", authRateLimit, requireDb, async (_req, res) => {
  res.json({
    message: "If an account matches that email, a password reset link would be sent once SMTP email delivery is configured.",
    smtp_configured: false,
    email_dispatched: false
  });
});
app.post("/api/auth/reset-password", authRateLimit, requireDb, async (req, res) => {
  const token = String(req.body?.token || "").trim();
  const newPassword = String(req.body?.new_password || "");
  const confirmPassword = String(req.body?.confirm_password || "");
  if (!token) {
    res.status(400).json({ detail: "Reset token is required." });
    return;
  }
  if (newPassword !== confirmPassword) {
    res.status(400).json({ detail: "Passwords do not match." });
    return;
  }
  const pwIssues = validatePasswordStrength(newPassword);
  if (pwIssues.length > 0) {
    res.status(400).json({ detail: `Password must include: ${pwIssues.join(", ")}.` });
    return;
  }
  const pool = req.db;
  const hashed = hashToken(token);
  const tokRes = await pool.query(
    `SELECT * FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL LIMIT 1`,
    [hashed]
  );
  const tok = tokRes.rows[0];
  if (!tok || new Date(String(tok.expires_at)).getTime() < Date.now()) {
    res.status(400).json({ detail: "Reset token is invalid or expired." });
    return;
  }
  await pool.query("UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2", [
    hashPassword(newPassword),
    tok.user_id
  ]);
  await pool.query("UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1", [tok.id]);
  await pool.query("UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL", [tok.user_id]);
  res.json({ message: "Password updated successfully." });
});
app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json(serializeUser(req.user, req.user.role));
});
app.post("/api/auth/mfa/setup", requireAuth, async (req, res) => {
  if (req.user.mfa_enabled) {
    res.status(409).json({
      detail: "MFA is already enabled on this account. Reset MFA through an authorized administrator before re-enrolling."
    });
    return;
  }
  const secret = generateTotpSecret();
  await req.db.query("UPDATE users SET mfa_secret = $1, mfa_enabled = FALSE, updated_at = NOW() WHERE id = $2", [
    secret,
    req.user.id
  ]);
  const otpauthUri = `otpauth://totp/BattGuard%20Edge:${encodeURIComponent(req.user.email)}?secret=${secret}&issuer=BattGuard%20Edge`;
  res.json({ secret, otpauth_uri: otpauthUri });
});
app.post("/api/auth/mfa/enable", requireAuth, async (req, res) => {
  const code = String(req.body?.code || "").trim();
  if (!req.user.mfa_secret) {
    res.status(400).json({ detail: "Run MFA setup first before enabling." });
    return;
  }
  if (!verifyTotpCode(req.user.mfa_secret, code)) {
    res.status(400).json({ detail: "Invalid 6-digit authenticator code." });
    return;
  }
  await req.db.query("UPDATE users SET mfa_enabled = TRUE, updated_at = NOW() WHERE id = $1", [req.user.id]);
  res.json({ mfa_enabled: true });
});
async function persistUserInspectionAndReport(pool, params) {
  const { user, raw, filename, contentType, ext, batterySerial, stationCode, sopStepNumber, inf } = params;
  const savedPhoto = savePrivateUserPhoto(user.id, raw, ext);
  let savedRep = null;
  const photoId = crypto7.randomUUID();
  const safeFilename = path3.basename(filename || `scan${ext}`).slice(0, 255);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO uploaded_photos (id, owner_user_id, storage_key, original_filename, content_type, file_size_bytes, sha256, is_temporary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE)`,
      [photoId, user.id, savedPhoto.storageKey, safeFilename, contentType, savedPhoto.sizeBytes, savedPhoto.sha256]
    );
    const unit = await resolveOrCreateBatteryUnit(client, batterySerial);
    const inspectionId = crypto7.randomUUID();
    const createdAt = /* @__PURE__ */ new Date();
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
        inf.model_version || "unknown",
        sopStepNumber,
        savedPhoto.sha256,
        inf.inference_ms,
        inf.aruco_markers_detected,
        inf.homography_calibrated,
        inf.polarity_status,
        inf.orientation_summary,
        inf.overall_status,
        createdAt.toISOString()
      ]
    );
    for (const det of inf.detections) {
      await client.query(
        `INSERT INTO detections (
           id, inspection_id, class_id, class_name, confidence, bbox_xyxy,
           orientation_deg, expected_angle_deg, angle_error_deg, verification_status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          crypto7.randomUUID(),
          inspectionId,
          det.class_id,
          det.class_name,
          det.confidence,
          JSON.stringify(det.bbox_xyxy),
          det.orientation_deg ?? null,
          det.expected_angle_deg ?? null,
          det.angle_error_deg ?? null,
          det.verification_status
        ]
      );
    }
    const avgConf = inf.detections.length > 0 ? inf.detections.reduce((acc, d) => acc + Number(d.confidence || 0), 0) / inf.detections.length : null;
    await client.query(
      `INSERT INTO verification_records (
         id, battery_serial, operator_id, station_code, sop_version, step_number,
         model_version, inspection_id, overall_status, detections_count, avg_confidence, inference_ms
       ) VALUES ($1,$2,$3,$4,'v1.0',$5,$6,$7,$8,$9,$10,$11)`,
      [
        crypto7.randomUUID(),
        unit.serial,
        user.operator_code,
        stationCode || "WEB-SCAN",
        sopStepNumber,
        inf.model_version || "unknown",
        inspectionId,
        inf.overall_status,
        inf.detections.length,
        avgConf,
        inf.inference_ms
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
      modelVersion: inf.model_version || "unknown",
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
        verification_status: d.verification_status
      })),
      batteryHealthRecords: bhRes.rows.map((r) => ({
        voltage_v: r.voltage_v !== null ? Number(r.voltage_v) : null,
        temperature_c: r.temperature_c !== null ? Number(r.temperature_c) : null,
        soc_pct: r.soc_pct !== null ? Number(r.soc_pct) : null,
        soh_pct: r.soh_pct !== null ? Number(r.soh_pct) : null,
        measurement_source: String(r.measurement_source)
      }))
    });
    savedRep = savePrivateReportPdf(user.id, pdfBytes);
    const reportId = crypto7.randomUUID();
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
        inf.overall_status
      ]
    );
    const audit = await appendAuditRecord(client, {
      battery_serial: unit.serial,
      operator_id: user.operator_code,
      station_id: stationCode || "WEB-SCAN",
      sop_version: "v1.0",
      assembly_step: `Scan Step ${sopStepNumber}`,
      detection_result: `${inf.overall_status} (${inf.detections.length} detections)`,
      confidence_score: avgConf,
      model_version: inf.model_version || "unknown",
      keyframe_hash: savedPhoto.sha256
    });
    await client.query("COMMIT");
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
      created_at: createdAt.toISOString()
    };
  } catch (err) {
    await client.query("ROLLBACK");
    deletePrivateUserPhoto(savedPhoto.storageKey);
    if (savedRep) deletePrivateReportPdf(savedRep.storageKey);
    throw err;
  } finally {
    client.release();
  }
}
app.post("/api/public/scan", scanRateLimit, upload.single("file"), async (req, res) => {
  cleanupExpiredGuestFiles();
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: "An image file upload is required." });
    return;
  }
  if (file.buffer.length > config.maxAiImageUploadMb * 1024 * 1024) {
    res.status(413).json({
      detail: `Image exceeds the ${config.maxAiImageUploadMb} MB limit for Groq Vision analysis.`
    });
    return;
  }
  let validated;
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Invalid image file." });
    return;
  }
  const batterySerial = String(req.body?.battery_serial || "").trim().slice(0, 80);
  const infRes = await forwardImageToInferenceService({
    fileBuffer: file.buffer,
    filename: file.originalname || `guest${validated.ext}`,
    mimetype: validated.contentType,
    batterySerial: batterySerial || void 0
  });
  if (!infRes.ok) {
    res.status(infRes.status).json({
      detail: infRes.detail,
      ai_model_status: infRes.ai_model_status,
      ai_model_label: infRes.ai_model_label
    });
    return;
  }
  const savedTemp = saveGuestTempPhoto(file.buffer, validated.ext);
  const rawGuestId = String(req.body?.guest_session_token || "").trim().slice(0, 128) || crypto7.randomUUID().replace(/-/g, "");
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
        [crypto7.randomUUID(), guestHash, savedTemp.expiresAt.toISOString()]
      );
    } catch {
    }
  }
  const scanSummary = {
    battery_serial: batterySerial,
    filename: path3.basename(file.originalname || `guest_capture${validated.ext}`).slice(0, 255),
    content_type: validated.contentType,
    ext: validated.ext,
    ...infRes.data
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
    ...infRes.data
  });
});
app.post("/api/public/discard", (req, res) => {
  const token = String(req.body?.guest_claim_token || "");
  if (!token) {
    res.status(400).json({ detail: "guest_claim_token is required." });
    return;
  }
  try {
    const payload = decodeGuestClaimToken(token);
    deleteGuestTempPhoto(payload.storage_key);
    res.json({ discarded: true });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Invalid guest token." });
  }
});
app.get("/api/user/dashboard", requireAuth, async (req, res) => {
  const pool = req.db;
  const uid = req.user.id;
  const statsRes = await pool.query(
    `SELECT
       COUNT(*)::text AS total,
       COUNT(*) FILTER (WHERE overall_status = 'PASS')::text AS passed,
       COUNT(*) FILTER (WHERE overall_status = 'FAIL')::text AS failed
     FROM inspections
     WHERE owner_user_id = $1`,
    [uid]
  );
  const photoRes = await pool.query(
    `SELECT COUNT(*)::text AS cnt FROM uploaded_photos WHERE owner_user_id = $1 AND deleted_at IS NULL AND is_temporary = FALSE`,
    [uid]
  );
  const repRes = await pool.query(
    `SELECT COUNT(*)::text AS cnt FROM reports WHERE owner_user_id = $1`,
    [uid]
  );
  const recentRes = await pool.query(
    `SELECT id, battery_serial, overall_status, model_version_name AS model_version, inference_ms, created_at
     FROM inspections
     WHERE owner_user_id = $1
     ORDER BY created_at DESC
     LIMIT 10`,
    [uid]
  );
  const dates = buildDateSeries(14);
  const trendMap = new Map(dates.map((d) => [d, { date: d, passed: 0, failed: 0, hold: 0 }]));
  const trendRows = await pool.query(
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
    if (r.overall_status === "PASS") slot.passed += c;
    else if (r.overall_status === "FAIL") slot.failed += c;
    else slot.hold += c;
  }
  res.json({
    total_scans: Number(statsRes.rows[0]?.total || 0),
    successful_inspections: Number(statsRes.rows[0]?.passed || 0),
    failed_inspections: Number(statsRes.rows[0]?.failed || 0),
    photos_count: Number(photoRes.rows[0]?.cnt || 0),
    reports_count: Number(repRes.rows[0]?.cnt || 0),
    trends: [...trendMap.values()],
    recent_scans: recentRes.rows.map((r) => ({
      id: r.id,
      battery_serial: r.battery_serial,
      overall_status: r.overall_status,
      model_version: r.model_version,
      inference_ms: Number(r.inference_ms || 0),
      created_at: new Date(String(r.created_at)).toISOString()
    }))
  });
});
app.get("/api/user/profile", requireAuth, (req, res) => {
  res.json(serializeUser(req.user, req.user.role));
});
app.put("/api/user/profile", requireAuth, async (req, res) => {
  const fullName = String(req.body?.full_name || "").trim();
  const organization = req.body?.organization !== void 0 ? String(req.body.organization || "").trim().slice(0, 160) || null : req.user.organization;
  const employeeId = req.body?.employee_id !== void 0 ? String(req.body.employee_id || "").trim().slice(0, 80) || null : req.user.employee_id;
  if (!fullName || fullName.length < 2) {
    res.status(400).json({ detail: "Full name must be at least 2 characters." });
    return;
  }
  await req.db.query(
    `UPDATE users SET full_name = $1, organization = $2, employee_id = $3, updated_at = NOW() WHERE id = $4`,
    [fullName, organization, employeeId, req.user.id]
  );
  const updated = await loadUserById(req.db, req.user.id);
  res.json(serializeUser(updated, updated.role));
});
app.post("/api/user/scan", requireAuth, upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: "An image file upload is required." });
    return;
  }
  if (file.buffer.length > config.maxAiImageUploadMb * 1024 * 1024) {
    res.status(413).json({
      detail: `Image exceeds the ${config.maxAiImageUploadMb} MB limit for Groq Vision analysis.`
    });
    return;
  }
  let validated;
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Invalid image upload." });
    return;
  }
  const batterySerial = String(req.body?.battery_serial || "").trim().slice(0, 80);
  const stationCode = String(req.body?.station_code || "WEB-SCAN").trim().slice(0, 40) || "WEB-SCAN";
  const sopStepNumber = Math.max(1, Number(req.body?.sop_step_number || 1));
  const infRes = await forwardImageToInferenceService({
    fileBuffer: file.buffer,
    filename: file.originalname || `scan${validated.ext}`,
    mimetype: validated.contentType,
    batterySerial: batterySerial || void 0
  });
  if (!infRes.ok) {
    res.status(infRes.status).json({
      detail: infRes.detail,
      ai_model_status: infRes.ai_model_status,
      ai_model_label: infRes.ai_model_label
    });
    return;
  }
  const saved = await persistUserInspectionAndReport(req.db, {
    user: req.user,
    raw: file.buffer,
    filename: file.originalname || `scan${validated.ext}`,
    contentType: validated.contentType,
    ext: validated.ext,
    batterySerial,
    stationCode,
    sopStepNumber,
    inf: infRes.data
  });
  res.json(saved);
});
app.post("/api/user/claim-guest-scan", requireAuth, async (req, res) => {
  if (!req.body?.confirm_save) {
    res.status(400).json({ detail: "Explicit confirmation (confirm_save: true) is required to save a guest scan." });
    return;
  }
  const token = String(req.body?.guest_claim_token || "");
  if (!token) {
    res.status(400).json({ detail: "guest_claim_token is required." });
    return;
  }
  let decoded;
  try {
    decoded = decodeGuestClaimToken(token);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Invalid or expired guest claim token." });
    return;
  }
  let raw;
  try {
    raw = readGuestTempPhoto(decoded.storage_key);
  } catch (err) {
    res.status(404).json({ detail: err instanceof Error ? err.message : "Temporary guest scan expired." });
    return;
  }
  const summary = decoded.summary;
  const infData = {
    model_version: String(summary.model_version || "unknown"),
    inference_ms: Number(summary.inference_ms || 0),
    aruco_markers_detected: Number(summary.aruco_markers_detected || 0),
    homography_calibrated: Boolean(summary.homography_calibrated),
    overall_status: summary.overall_status === "PASS" || summary.overall_status === "FAIL" ? summary.overall_status : "HOLD",
    polarity_status: String(summary.polarity_status || "UNKNOWN"),
    orientation_summary: String(summary.orientation_summary || ""),
    detections: Array.isArray(summary.detections) ? summary.detections : []
  };
  const saved = await persistUserInspectionAndReport(req.db, {
    user: req.user,
    raw,
    filename: String(summary.filename || "guest_capture.jpg"),
    contentType: String(summary.content_type || "image/jpeg"),
    ext: String(summary.ext || ".jpg"),
    batterySerial: String(req.body?.battery_serial || summary.battery_serial || ""),
    stationCode: "GUEST-CONVERT",
    sopStepNumber: 1,
    inf: infData
  });
  deleteGuestTempPhoto(decoded.storage_key);
  res.json(saved);
});
app.get("/api/user/inspections", requireAuth, async (req, res) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 20)));
  const offset = (page - 1) * pageSize;
  const uid = req.user.id;
  const search = String(req.query.search || "").trim();
  const status = String(req.query.status || "").trim().toUpperCase();
  const conds = ["i.owner_user_id = $1"];
  const params = [uid];
  if (search) {
    params.push(`%${search}%`);
    conds.push(`COALESCE(i.battery_serial, '') ILIKE $${params.length}`);
  }
  if (status && status !== "ALL" && ["PASS", "FAIL", "HOLD"].includes(status)) {
    params.push(status);
    conds.push(`i.overall_status = $${params.length}`);
  }
  const where = `WHERE ${conds.join(" AND ")}`;
  const totalRes = await req.db.query(
    `SELECT COUNT(*)::text AS cnt FROM inspections i ${where}`,
    params
  );
  const itemsRes = await req.db.query(
    `SELECT i.*,
       (SELECT r.id FROM reports r WHERE r.inspection_id = i.id AND r.owner_user_id = i.owner_user_id LIMIT 1) AS report_id,
       (SELECT COUNT(*)::int FROM detections d WHERE d.inspection_id = i.id) AS detections_count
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
      created_at: new Date(String(r.created_at)).toISOString()
    })),
    total: Number(totalRes.rows[0]?.cnt || 0),
    page,
    page_size: pageSize
  });
});
app.get("/api/user/inspections/:id", requireAuth, async (req, res) => {
  const rowRes = await req.db.query(
    `SELECT i.*,
       (SELECT r.id FROM reports r WHERE r.inspection_id = i.id AND r.owner_user_id = i.owner_user_id LIMIT 1) AS report_id
     FROM inspections i
     WHERE i.id = $1 AND i.owner_user_id = $2
     LIMIT 1`,
    [req.params.id, req.user.id]
  );
  const row = rowRes.rows[0];
  if (!row) {
    res.status(404).json({ detail: "Inspection not found." });
    return;
  }
  const dets = await req.db.query("SELECT * FROM detections WHERE inspection_id = $1", [row.id]);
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
    detections: dets.rows,
    created_at: new Date(String(row.created_at)).toISOString()
  });
});
app.get("/api/user/photos", requireAuth, async (req, res) => {
  const rows = await req.db.query(
    `SELECT p.*,
       (SELECT i.id FROM inspections i WHERE i.photo_id = p.id AND i.owner_user_id = p.owner_user_id LIMIT 1) AS inspection_id,
       (SELECT i.battery_serial FROM inspections i WHERE i.photo_id = p.id AND i.owner_user_id = p.owner_user_id LIMIT 1) AS battery_serial
     FROM uploaded_photos p
     WHERE p.owner_user_id = $1 AND p.deleted_at IS NULL AND p.is_temporary = FALSE
     ORDER BY p.created_at DESC`,
    [req.user.id]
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
      created_at: new Date(String(p.created_at)).toISOString()
    }))
  );
});
app.post("/api/user/photos", requireAuth, upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: "Image file is required." });
    return;
  }
  let validated;
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Invalid image upload." });
    return;
  }
  const saved = savePrivateUserPhoto(req.user.id, file.buffer, validated.ext);
  const photoId = crypto7.randomUUID();
  const safeName = path3.basename(file.originalname || `upload${validated.ext}`).slice(0, 255);
  const inserted = await req.db.query(
    `INSERT INTO uploaded_photos (id, owner_user_id, storage_key, original_filename, content_type, file_size_bytes, sha256, is_temporary)
     VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE)
     RETURNING *`,
    [photoId, req.user.id, saved.storageKey, safeName, validated.contentType, saved.sizeBytes, saved.sha256]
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
    created_at: new Date(String(row.created_at)).toISOString()
  });
});
app.get("/api/user/photos/:id/file", requireAuth, async (req, res) => {
  const photoRes = await req.db.query(
    `SELECT * FROM uploaded_photos WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
    [req.params.id]
  );
  const photo = photoRes.rows[0];
  if (!photo || photo.owner_user_id !== req.user.id && req.user.role !== "Administrator") {
    res.status(404).json({ detail: "Photo not found." });
    return;
  }
  try {
    const bytes = readPrivateUserPhoto(String(photo.storage_key));
    res.setHeader("Content-Type", String(photo.content_type));
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(bytes);
  } catch {
    res.status(404).json({ detail: "Photo file missing from storage." });
  }
});
app.delete("/api/user/photos/:id", requireAuth, async (req, res) => {
  const photoRes = await req.db.query(
    `SELECT * FROM uploaded_photos WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL LIMIT 1`,
    [req.params.id, req.user.id]
  );
  const photo = photoRes.rows[0];
  if (!photo) {
    res.status(404).json({ detail: "Photo not found." });
    return;
  }
  deletePrivateUserPhoto(String(photo.storage_key));
  await req.db.query("UPDATE uploaded_photos SET deleted_at = NOW() WHERE id = $1", [photo.id]);
  res.json({ deleted: true, id: photo.id });
});
app.get("/api/user/battery-health", requireAuth, async (req, res) => {
  const rows = await req.db.query(
    `SELECT * FROM battery_health_records WHERE owner_user_id = $1 ORDER BY measured_at DESC LIMIT 200`,
    [req.user.id]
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
      measured_at: new Date(String(r.measured_at)).toISOString()
    }))
  );
});
app.post("/api/user/battery-health", requireAuth, async (req, res) => {
  const batterySerial = String(req.body?.battery_serial || "").trim().slice(0, 80);
  const measurementSource = String(req.body?.measurement_source || "").trim().slice(0, 80);
  if (!batterySerial || !measurementSource) {
    res.status(400).json({ detail: "battery_serial and measurement_source are required." });
    return;
  }
  const numOrNull = (v) => {
    if (v === null || v === void 0 || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const unit = await resolveOrCreateBatteryUnit(req.db, batterySerial);
  const id = crypto7.randomUUID();
  const inserted = await req.db.query(
    `INSERT INTO battery_health_records (
       id, owner_user_id, battery_unit_id, battery_serial, voltage_v, temperature_c,
       capacity_mah, soc_pct, soh_pct, measurement_source, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      id,
      req.user.id,
      unit.id,
      batterySerial,
      numOrNull(req.body?.voltage_v),
      numOrNull(req.body?.temperature_c),
      numOrNull(req.body?.capacity_mah),
      numOrNull(req.body?.soc_pct),
      numOrNull(req.body?.soh_pct),
      measurementSource,
      req.body?.notes ? String(req.body.notes).slice(0, 1e3) : null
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
    measured_at: new Date(String(r.measured_at)).toISOString()
  });
});
app.get("/api/user/reports", requireAuth, async (req, res) => {
  const rows = await req.db.query(
    `SELECT * FROM reports WHERE owner_user_id = $1 ORDER BY created_at DESC LIMIT 200`,
    [req.user.id]
  );
  res.json(
    rows.rows.map((r) => ({
      id: r.id,
      inspection_id: r.inspection_id,
      report_number: r.report_number,
      title: r.title,
      overall_status: r.overall_status,
      file_size_bytes: Number(r.file_size_bytes),
      sha256: r.sha256,
      created_at: new Date(String(r.created_at)).toISOString()
    }))
  );
});
app.get("/api/user/reports/:id", requireAuth, async (req, res) => {
  const rRes = await req.db.query(
    `SELECT * FROM reports WHERE id = $1 AND (owner_user_id = $2 OR $3 = 'Administrator') LIMIT 1`,
    [req.params.id, req.user.id, req.user.role]
  );
  const r = rRes.rows[0];
  if (!r) {
    res.status(404).json({ detail: "Report not found." });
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
    created_at: new Date(String(r.created_at)).toISOString()
  });
});
app.get("/api/user/reports/:id/download", requireAuth, async (req, res) => {
  const rRes = await req.db.query(
    `SELECT * FROM reports WHERE id = $1 AND (owner_user_id = $2 OR $3 = 'Administrator') LIMIT 1`,
    [req.params.id, req.user.id, req.user.role]
  );
  const rep = rRes.rows[0];
  if (!rep) {
    res.status(404).json({ detail: "Report not found." });
    return;
  }
  let pdfBytes;
  try {
    pdfBytes = readPrivateReportPdf(String(rep.storage_key));
  } catch {
    const inspRes = await req.db.query("SELECT * FROM inspections WHERE id = $1 LIMIT 1", [rep.inspection_id]);
    const insp = inspRes.rows[0];
    if (!insp) {
      res.status(404).json({ detail: "Underlying inspection record not found." });
      return;
    }
    const dets = await req.db.query("SELECT class_name, confidence, verification_status FROM detections WHERE inspection_id = $1", [insp.id]);
    const ownerRes = await req.db.query("SELECT full_name, email FROM users WHERE id = $1 LIMIT 1", [rep.owner_user_id]);
    const owner = ownerRes.rows[0];
    let imgBuf = null;
    let imgFilename = null;
    if (insp.photo_id) {
      const photoRes = await req.db.query(
        "SELECT storage_key, original_filename FROM uploaded_photos WHERE id = $1 AND deleted_at IS NULL LIMIT 1",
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
      batterySerial: String(insp.battery_serial || "N/A"),
      ownerName: String(owner?.full_name || "User"),
      ownerEmail: String(owner?.email || "unknown"),
      modelVersion: String(insp.model_version_name || "unknown"),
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
        verification_status: String(d.verification_status)
      }))
    });
    const saved = savePrivateReportPdf(String(rep.owner_user_id), pdfBytes);
    await req.db.query(
      "UPDATE reports SET storage_key = $1, sha256 = $2, file_size_bytes = $3 WHERE id = $4",
      [saved.storageKey, saved.sha256, saved.sizeBytes, rep.id]
    );
  }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${String(rep.report_number)}.pdf"`);
  res.send(pdfBytes);
});
app.get("/api/admin/dashboard", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const pool = req.db;
  const ai = getAiModelStatus();
  const [users, guests, inspections, datasets, jobs, models, alerts, audits] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::text AS total, COUNT(*) FILTER (WHERE is_active = TRUE)::text AS active FROM users`
    ),
    pool.query(`SELECT COUNT(*)::text AS cnt FROM guest_sessions`),
    pool.query(
      `SELECT COUNT(*)::text AS cnt,
              COUNT(*) FILTER (WHERE overall_status = 'PASS')::text AS passed,
              COUNT(*) FILTER (WHERE overall_status = 'FAIL')::text AS failed
       FROM inspections`
    ),
    pool.query(`SELECT COUNT(*)::text AS cnt FROM datasets`),
    pool.query(`SELECT COUNT(*)::text AS cnt FROM training_jobs`),
    pool.query(`SELECT COUNT(*)::text AS cnt FROM model_versions`),
    pool.query(`SELECT COUNT(*)::text AS cnt FROM alerts WHERE acknowledged = FALSE`),
    pool.query(`SELECT COUNT(*)::text AS cnt FROM audit_logs`)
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
    model_loaded: ai.loaded
  });
});
app.get("/api/admin/users", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const search = String(req.query.search || "").trim();
  const rows = search ? await req.db.query(
    `SELECT u.*, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.email ILIKE $1 OR u.full_name ILIKE $1 OR u.operator_code ILIKE $1
         ORDER BY u.created_at DESC`,
    [`%${search}%`]
  ) : await req.db.query(
    `SELECT u.*, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id
         ORDER BY u.created_at DESC`
  );
  res.json(rows.rows.map((r) => serializeUser(r, String(r.role_name))));
});
app.patch("/api/admin/users/:id/status", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const isActive = Boolean(req.body?.is_active);
  const targetId = req.params.id;
  if (targetId === req.user.id && !isActive) {
    res.status(400).json({ detail: "Cannot deactivate your own Administrator account." });
    return;
  }
  const updated = await req.db.query(
    `UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING id`,
    [isActive, targetId]
  );
  if ((updated.rowCount || 0) === 0) {
    res.status(404).json({ detail: "User not found." });
    return;
  }
  if (!isActive) {
    await req.db.query("UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL", [targetId]);
  }
  const u = await loadUserById(req.db, targetId);
  res.json(serializeUser(u, u.role));
});
app.patch("/api/admin/users/:id/role", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const roleName = String(req.body?.role || "");
  if (!(roleName in ROLE_PERMISSIONS)) {
    res.status(400).json({ detail: "Invalid role name." });
    return;
  }
  await ensureDefaultRoles(req.db);
  const roleRes = await req.db.query("SELECT id FROM roles WHERE name = $1 LIMIT 1", [roleName]);
  const roleId = roleRes.rows[0]?.id;
  if (!roleId) {
    res.status(404).json({ detail: "Role not found." });
    return;
  }
  const upd = await req.db.query("UPDATE users SET role_id = $1, updated_at = NOW() WHERE id = $2 RETURNING id", [
    roleId,
    req.params.id
  ]);
  if ((upd.rowCount || 0) === 0) {
    res.status(404).json({ detail: "User not found." });
    return;
  }
  const u = await loadUserById(req.db, req.params.id);
  res.json(serializeUser(u, u.role));
});
app.get("/api/admin/guests", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const rows = await req.db.query("SELECT * FROM guest_sessions ORDER BY created_at DESC LIMIT 200");
  res.json(
    rows.rows.map((g) => ({
      id: g.id,
      scans_count: Number(g.scans_count),
      temp_files_cleaned: Boolean(g.temp_files_cleaned),
      last_scan_at: g.last_scan_at ? new Date(String(g.last_scan_at)).toISOString() : null,
      expires_at: new Date(String(g.expires_at)).toISOString(),
      created_at: new Date(String(g.created_at)).toISOString()
    }))
  );
});
app.get("/api/admin/inspections", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 25)));
  const offset = (page - 1) * pageSize;
  const search = String(req.query.search || "").trim();
  const status = String(req.query.status || "").trim().toUpperCase();
  const conds = [];
  const params = [];
  if (search) {
    params.push(`%${search}%`);
    conds.push(`COALESCE(i.battery_serial, '') ILIKE $${params.length}`);
  }
  if (status && status !== "ALL" && ["PASS", "FAIL", "HOLD"].includes(status)) {
    params.push(status);
    conds.push(`i.overall_status = $${params.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
  const totalRes = await req.db.query(
    `SELECT COUNT(*)::text AS cnt FROM inspections i ${where}`,
    params
  );
  const rows = await req.db.query(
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
      created_at: new Date(String(r.created_at)).toISOString()
    })),
    total: Number(totalRes.rows[0]?.cnt || 0),
    page,
    page_size: pageSize
  });
});
app.get("/api/admin/inspections/:id", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const rowRes = await req.db.query(`SELECT i.* FROM inspections i WHERE i.id = $1 LIMIT 1`, [req.params.id]);
  const row = rowRes.rows[0];
  if (!row) {
    res.status(404).json({ detail: "Inspection not found." });
    return;
  }
  const dets = await req.db.query("SELECT * FROM detections WHERE inspection_id = $1", [row.id]);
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
    created_at: new Date(String(row.created_at)).toISOString()
  });
});
app.get("/api/admin/analytics", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const dates = buildDateSeries(14);
  const map = new Map(dates.map((d) => [d, { date: d, passed: 0, failed: 0, hold: 0 }]));
  const rows = await req.db.query(
    `SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, overall_status, COUNT(*)::text AS cnt
     FROM inspections
     WHERE created_at >= NOW() - INTERVAL '14 days'
     GROUP BY day, overall_status`
  );
  for (const r of rows.rows) {
    const slot = map.get(r.day);
    if (!slot) continue;
    const c = Number(r.cnt);
    if (r.overall_status === "PASS") slot.passed += c;
    else if (r.overall_status === "FAIL") slot.failed += c;
    else slot.hold += c;
  }
  const [totalInsp, guestScans] = await Promise.all([
    req.db.query("SELECT COUNT(*)::text AS cnt FROM inspections"),
    req.db.query("SELECT COALESCE(SUM(scans_count), 0)::text AS cnt FROM guest_sessions")
  ]);
  res.json({
    daily_inspections: [...map.values()],
    total_inspections: Number(totalInsp.rows[0]?.cnt || 0),
    guest_scans_total: Number(guestScans.rows[0]?.cnt || 0)
  });
});
app.get("/api/admin/audit-logs", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size || 50)));
  const offset = (page - 1) * pageSize;
  const [totalRes, rows] = await Promise.all([
    req.db.query("SELECT COUNT(*)::text AS cnt FROM audit_logs"),
    req.db.query("SELECT * FROM audit_logs ORDER BY sequence_number DESC LIMIT $1 OFFSET $2", [pageSize, offset])
  ]);
  res.json({
    items: rows.rows.map((r) => ({
      ...r,
      created_at: new Date(String(r.created_at)).toISOString()
    })),
    total: Number(totalRes.rows[0]?.cnt || 0)
  });
});
app.get("/api/admin/roles", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  await ensureDefaultRoles(req.db);
  const [rolesRes, permCountRes] = await Promise.all([
    req.db.query("SELECT * FROM roles ORDER BY name ASC"),
    req.db.query("SELECT COUNT(*)::text AS cnt FROM permissions")
  ]);
  const totalSys = Number(permCountRes.rows[0]?.cnt || 0);
  res.json(
    rolesRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      permissions: getPermissionsForRole(String(r.name)),
      total_system_permissions: totalSys
    }))
  );
});
app.get("/api/admin/workers", requireAuth, requireRole(["Administrator"]), async (req, res) => {
  const rows = await req.db.query("SELECT * FROM worker_devices ORDER BY created_at DESC");
  res.json(
    rows.rows.map((w) => ({
      id: w.id,
      device_code: w.device_code,
      name: w.name,
      device_type: w.device_type,
      status: w.status,
      capabilities: w.capabilities || {},
      last_heartbeat_at: w.last_heartbeat_at ? new Date(String(w.last_heartbeat_at)).toISOString() : null
    }))
  );
});
app.get("/api/stations", requireAuth, async (req, res) => {
  const rows = await req.db.query("SELECT * FROM stations ORDER BY code ASC");
  res.json(rows.rows);
});
app.get("/api/dashboard/summary", requireAuth, async (req, res) => {
  const pool = req.db;
  const ai = await getEffectiveAiStatus();
  const [insp, dets, alerts, audits] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE overall_status = 'PASS')::text AS passed,
         COUNT(*) FILTER (WHERE overall_status = 'FAIL')::text AS failed,
         COUNT(*) FILTER (WHERE overall_status = 'HOLD')::text AS hold,
         AVG(inference_ms)::text AS avg_ms
       FROM inspections`
    ),
    pool.query("SELECT COUNT(*)::text AS cnt FROM detections"),
    pool.query("SELECT COUNT(*)::text AS cnt FROM alerts WHERE acknowledged = FALSE"),
    pool.query("SELECT COUNT(*)::text AS cnt FROM audit_logs")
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
    audit_record_count: Number(audits.rows[0]?.cnt || 0)
  });
});
app.get("/api/dashboard/analytics", requireAuth, async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days || 14)));
  const dates = buildDateSeries(days);
  const dailyMap = new Map(dates.map((d) => [d, { date: d, passed: 0, failed: 0, hold: 0 }]));
  const rows = await req.db.query(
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
    if (r.overall_status === "PASS") slot.passed += c;
    else if (r.overall_status === "FAIL") slot.failed += c;
    else slot.hold += c;
  }
  const errDist = await req.db.query(
    `SELECT verification_status, COUNT(*)::text AS cnt
     FROM detections
     WHERE verification_status <> 'VERIFIED'
     GROUP BY verification_status`
  );
  res.json({
    daily_verifications: [...dailyMap.values()],
    component_error_distribution: errDist.rows.map((r) => ({ error_type: r.verification_status, count: Number(r.cnt) })),
    hourly_activity: [],
    detection_performance: []
  });
});
app.get("/api/datasets", requireAuth, async (req, res) => {
  const rows = await req.db.query(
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
      version: r.version || "v1.0",
      description: r.description,
      image_count: Number(r.image_count || 0),
      annotated_count: Number(r.annotated_count || 0),
      invalid_count: Number(r.invalid_count || 0),
      duplicate_count: Number(r.duplicate_count || 0),
      train_split_pct: Number(r.train_split_pct || 70),
      val_split_pct: Number(r.val_split_pct || 20),
      test_split_pct: Number(r.test_split_pct || 10),
      storage_path: r.storage_path || "",
      status: r.status || "validating",
      classes: r.classes || [],
      validation_issues: r.validation_issues || [],
      created_at: new Date(String(r.created_at)).toISOString()
    }))
  );
});
app.post("/api/datasets/upload", requireAuth, requirePermission("datasets:manage"), (_req, res) => {
  res.status(501).json({ detail: "Dataset archive validation/training requires Python Ultralytics runtime (not available in AI Studio Node.js container)." });
});
app.get("/api/datasets/:id", requireAuth, async (req, res) => {
  const dsRes = await req.db.query(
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
    res.status(404).json({ detail: "Dataset not found." });
    return;
  }
  const imagesRes = r.version_id ? await req.db.query("SELECT * FROM dataset_images WHERE dataset_version_id = $1 ORDER BY created_at DESC LIMIT 500", [r.version_id]) : { rows: [] };
  res.json({
    dataset: {
      id: r.id,
      name: r.name,
      version: r.version || "v1.0",
      description: r.description,
      image_count: Number(r.image_count || 0),
      annotated_count: Number(r.annotated_count || 0),
      invalid_count: Number(r.invalid_count || 0),
      duplicate_count: Number(r.duplicate_count || 0),
      train_split_pct: Number(r.train_split_pct || 70),
      val_split_pct: Number(r.val_split_pct || 20),
      test_split_pct: Number(r.test_split_pct || 10),
      storage_path: r.storage_path || "",
      status: r.status || "validating",
      classes: r.classes || [],
      validation_issues: r.validation_issues || [],
      created_at: new Date(String(r.created_at)).toISOString()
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
      preview_url: "",
      raw_annotation: img.raw_annotation ?? null
    }))
  });
});
app.post("/api/datasets/:id/validate", requireAuth, requirePermission("datasets:manage"), async (req, res) => {
  const dsRes = await req.db.query(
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
    res.status(404).json({ detail: "Dataset not found." });
    return;
  }
  const issues = [];
  let status = "ready";
  if (r.version_id) {
    const counts = await req.db.query(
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
      issues.push("No image records found in this dataset version.");
      status = "invalid";
    }
    if (invalid > 0) {
      issues.push(`${invalid} image record(s) failed validation.`);
      status = "invalid";
    }
    await req.db.query(
      `UPDATE dataset_versions SET status = $1, image_count = $2, invalid_count = $3, annotated_count = $4, validation_issues = $5 WHERE id = $6`,
      [status, total, invalid, Number(counts.rows[0]?.annotated || 0), JSON.stringify(issues), r.version_id]
    );
  }
  res.json({
    id: r.id,
    name: r.name,
    version: r.version || "v1.0",
    description: r.description,
    image_count: Number(r.image_count || 0),
    annotated_count: Number(r.annotated_count || 0),
    invalid_count: Number(r.invalid_count || 0),
    duplicate_count: Number(r.duplicate_count || 0),
    train_split_pct: Number(r.train_split_pct || 70),
    val_split_pct: Number(r.val_split_pct || 20),
    test_split_pct: Number(r.test_split_pct || 10),
    storage_path: r.storage_path || "",
    status,
    classes: r.classes || [],
    validation_issues: issues,
    created_at: new Date(String(r.created_at)).toISOString()
  });
});
app.delete("/api/datasets/:id", requireAuth, requirePermission("datasets:manage"), async (req, res) => {
  const del = await req.db.query("DELETE FROM datasets WHERE id = $1 RETURNING id", [req.params.id]);
  if ((del.rowCount || 0) === 0) {
    res.status(404).json({ detail: "Dataset not found." });
    return;
  }
  res.json({ deleted: true, id: req.params.id });
});
app.get("/api/training/jobs", requireAuth, async (req, res) => {
  const rows = await req.db.query(
    `SELECT j.*, dv.dataset_id, dv.version AS dataset_version
     FROM training_jobs j
     LEFT JOIN dataset_versions dv ON dv.id = j.dataset_version_id
     ORDER BY j.created_at DESC`
  );
  res.json(
    rows.rows.map((j) => ({
      ...j,
      created_at: new Date(String(j.created_at)).toISOString(),
      updated_at: new Date(String(j.updated_at)).toISOString()
    }))
  );
});
app.get("/api/training/jobs/:id", requireAuth, async (req, res) => {
  const jobRes = await req.db.query(
    `SELECT j.*, dv.dataset_id, dv.version AS dataset_version
     FROM training_jobs j
     LEFT JOIN dataset_versions dv ON dv.id = j.dataset_version_id
     WHERE j.id = $1
     LIMIT 1`,
    [req.params.id]
  );
  const job = jobRes.rows[0];
  if (!job) {
    res.status(404).json({ detail: "Training job not found." });
    return;
  }
  const metricsRes = await req.db.query(
    `SELECT epoch, train_loss, val_loss, precision, recall, f1_score, map50, map50_95, recorded_at
     FROM training_metrics WHERE job_id = $1 ORDER BY epoch ASC`,
    [job.id]
  );
  res.json({
    job: {
      ...job,
      created_at: new Date(String(job.created_at)).toISOString(),
      updated_at: new Date(String(job.updated_at)).toISOString()
    },
    metrics: metricsRes.rows.map((m) => ({
      ...m,
      recorded_at: new Date(String(m.recorded_at)).toISOString()
    })),
    logs: job.error_message ? [String(job.error_message)] : []
  });
});
app.post("/api/training/jobs/:id/cancel", requireAuth, requirePermission("training:manage"), async (req, res) => {
  const upd = await req.db.query(
    `UPDATE training_jobs SET status = 'cancelled', updated_at = NOW() WHERE id = $1 RETURNING *`,
    [req.params.id]
  );
  if (!upd.rows[0]) {
    res.status(404).json({ detail: "Training job not found." });
    return;
  }
  const j = upd.rows[0];
  res.json({
    ...j,
    created_at: new Date(String(j.created_at)).toISOString(),
    updated_at: new Date(String(j.updated_at)).toISOString()
  });
});
app.post("/api/training/start", requireAuth, requirePermission("training:manage"), (_req, res) => {
  res.status(503).json({
    detail: "YOLO model training is unsupported inside AI Studio Node.js runtime (requires PyTorch + Ultralytics GPU/CPU worker)."
  });
});
app.get("/api/models", requireAuth, async (req, res) => {
  const rows = await req.db.query(
    `SELECT mv.*, m.name AS model_name, m.architecture
     FROM model_versions mv
     JOIN models m ON m.id = mv.model_id
     ORDER BY mv.created_at DESC`
  );
  res.json(
    rows.rows.map((m) => ({
      ...m,
      created_at: new Date(String(m.created_at)).toISOString()
    }))
  );
});
app.post("/api/models/:id/evaluate", requireAuth, requirePermission("models:manage"), async (req, res) => {
  const row = await req.db.query("SELECT id FROM model_versions WHERE id = $1 LIMIT 1", [req.params.id]);
  if ((row.rowCount || 0) === 0) {
    res.status(404).json({ detail: "Model version not found." });
    return;
  }
  res.status(503).json({
    detail: "Model evaluation requires PyTorch + Ultralytics or ONNX Runtime on a worker node (not available in AI Studio Node.js container)."
  });
});
app.post("/api/models/:id/export-onnx", requireAuth, requirePermission("models:manage"), async (req, res) => {
  const row = await req.db.query("SELECT id FROM model_versions WHERE id = $1 LIMIT 1", [req.params.id]);
  if ((row.rowCount || 0) === 0) {
    res.status(404).json({ detail: "Model version not found." });
    return;
  }
  res.status(503).json({
    detail: "ONNX export requires Python Ultralytics runtime on an external worker node."
  });
});
app.post("/api/models/:id/activate", requireAuth, requirePermission("models:manage"), async (req, res) => {
  const rowRes = await req.db.query(
    `SELECT mv.*, m.name AS model_name, m.architecture
     FROM model_versions mv JOIN models m ON m.id = mv.model_id
     WHERE mv.id = $1 LIMIT 1`,
    [req.params.id]
  );
  const m = rowRes.rows[0];
  if (!m) {
    res.status(404).json({ detail: "Model version not found." });
    return;
  }
  const ai = getAiModelStatus();
  if (!ai.weights_on_disk && !m.onnx_path && !m.artifact_path) {
    res.status(400).json({ detail: "Cannot activate model version without deployed weight files on disk." });
    return;
  }
  const client = await req.db.connect();
  try {
    await client.query("BEGIN");
    await client.query(`UPDATE model_versions SET deployment_status = 'staged' WHERE deployment_status = 'active'`);
    const upd = await client.query(
      `UPDATE model_versions SET deployment_status = 'active' WHERE id = $1 RETURNING *`,
      [m.id]
    );
    await client.query("COMMIT");
    res.json({
      ...upd.rows[0],
      model_name: m.model_name,
      architecture: m.architecture,
      created_at: new Date(String(upd.rows[0].created_at)).toISOString()
    });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
});
app.post("/api/models/:id/rollback", requireAuth, requirePermission("models:manage"), async (req, res) => {
  const rowRes = await req.db.query(
    `SELECT mv.*, m.name AS model_name, m.architecture
     FROM model_versions mv JOIN models m ON m.id = mv.model_id
     WHERE mv.id = $1 LIMIT 1`,
    [req.params.id]
  );
  const m = rowRes.rows[0];
  if (!m) {
    res.status(404).json({ detail: "Model version not found." });
    return;
  }
  const client = await req.db.connect();
  try {
    await client.query("BEGIN");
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
    await client.query("COMMIT");
    res.json({
      ...m,
      deployment_status: "archived",
      created_at: new Date(String(m.created_at)).toISOString()
    });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
});
app.post("/api/inspection/image", requireAuth, requirePermission("inspection:run"), upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: "An image file upload is required." });
    return;
  }
  if (file.buffer.length > config.maxAiImageUploadMb * 1024 * 1024) {
    res.status(413).json({
      detail: `Image exceeds the ${config.maxAiImageUploadMb} MB limit for Groq Vision analysis.`
    });
    return;
  }
  let validated;
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Invalid image upload." });
    return;
  }
  const batterySerial = String(req.body?.battery_serial || "").trim().slice(0, 80);
  if (!batterySerial) {
    res.status(400).json({ detail: "battery_serial is required." });
    return;
  }
  const stationCode = String(req.body?.station_code || "STN-A01").trim().slice(0, 40) || "STN-A01";
  const sopStepNumber = Math.max(1, Number(req.body?.sop_step_number || 1));
  const infRes = await forwardImageToInferenceService({
    fileBuffer: file.buffer,
    filename: file.originalname || `frame${validated.ext}`,
    mimetype: validated.contentType,
    batterySerial,
    stationCode,
    sopStepNumber
  });
  if (!infRes.ok) {
    res.status(infRes.status).json({
      detail: infRes.detail,
      ai_model_status: infRes.ai_model_status,
      ai_model_label: infRes.ai_model_label
    });
    return;
  }
  const saved = await persistUserInspectionAndReport(req.db, {
    user: req.user,
    raw: file.buffer,
    filename: file.originalname || `frame${validated.ext}`,
    contentType: validated.contentType,
    ext: validated.ext,
    batterySerial,
    stationCode,
    sopStepNumber,
    inf: infRes.data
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
      verification_status: d.verification_status
    }))
  });
});
app.post("/api/inspection/start", requireAuth, async (req, res) => {
  const unit = await resolveOrCreateBatteryUnit(req.db, req.body?.battery_serial);
  res.json({
    session_id: crypto7.randomUUID(),
    battery_serial: unit.serial,
    status: "active"
  });
});
app.post("/api/inspection/stop", requireAuth, (req, res) => {
  res.json({
    session_id: String(req.body?.session_id || ""),
    status: "stopped"
  });
});
var listInspectionsHandler = async (req, res) => {
  const search = String(req.query.search || "").trim();
  const status = String(req.query.status || "").trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size || 20)));
  const offset = (page - 1) * pageSize;
  const conds = [];
  const params = [];
  if (req.user.role !== "Administrator" && req.user.role !== "Auditor" && req.user.role !== "Quality Inspector") {
    params.push(req.user.operator_code);
    conds.push(`operator_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conds.push(`battery_serial ILIKE $${params.length}`);
  }
  if (status && status !== "ALL") {
    params.push(status);
    conds.push(`overall_status = $${params.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
  const totalRes = await req.db.query(`SELECT COUNT(*)::text AS cnt FROM verification_records ${where}`, params);
  const rows = await req.db.query(
    `SELECT * FROM verification_records ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );
  res.json({
    items: rows.rows.map((r) => ({
      ...r,
      created_at: new Date(String(r.created_at)).toISOString()
    })),
    total: Number(totalRes.rows[0]?.cnt || 0),
    page,
    page_size: pageSize
  });
};
app.get("/api/inspections", requireAuth, listInspectionsHandler);
app.get("/api/inspection/history", requireAuth, listInspectionsHandler);
app.get("/api/sop", requireAuth, async (req, res) => {
  const sops = await req.db.query("SELECT * FROM sop_definitions ORDER BY created_at DESC");
  const results = [];
  for (const sop of sops.rows) {
    const steps = await req.db.query("SELECT * FROM sop_steps WHERE sop_id = $1 ORDER BY step_number ASC", [sop.id]);
    results.push({
      ...sop,
      steps: steps.rows,
      created_at: new Date(String(sop.created_at)).toISOString()
    });
  }
  res.json(results);
});
app.get("/api/sop/:id", requireAuth, async (req, res) => {
  const sopRes = await req.db.query("SELECT * FROM sop_definitions WHERE id = $1 LIMIT 1", [req.params.id]);
  const sop = sopRes.rows[0];
  if (!sop) {
    res.status(404).json({ detail: "SOP definition not found." });
    return;
  }
  const steps = await req.db.query("SELECT * FROM sop_steps WHERE sop_id = $1 ORDER BY step_number ASC", [sop.id]);
  res.json({
    ...sop,
    steps: steps.rows,
    created_at: new Date(String(sop.created_at)).toISOString()
  });
});
app.post("/api/sop/verify-step", requireAuth, async (req, res) => {
  const sopId = String(req.body?.sop_id || "");
  const stepNumber = Number(req.body?.step_number || 0);
  const batterySerial = String(req.body?.battery_serial || "").trim();
  const overrideReason = req.body?.override_reason ? String(req.body.override_reason).trim() : null;
  if (!sopId || !stepNumber || !batterySerial) {
    res.status(400).json({ detail: "sop_id, step_number, and battery_serial are required." });
    return;
  }
  if (overrideReason && !req.user.permissions.includes("sop:override")) {
    res.status(403).json({ detail: "Role does not have sop:override permission." });
    return;
  }
  const sopRes = await req.db.query("SELECT * FROM sop_definitions WHERE id = $1 LIMIT 1", [sopId]);
  const sop = sopRes.rows[0];
  if (!sop) {
    res.status(404).json({ detail: "SOP definition not found." });
    return;
  }
  const audit = await appendAuditRecord(req.db, {
    battery_serial: batterySerial,
    operator_id: req.user.operator_code,
    station_id: "STN-01",
    sop_version: String(sop.version),
    assembly_step: `step_${stepNumber}`,
    detection_result: overrideReason ? `OVERRIDDEN: ${overrideReason}` : "STEP_VERIFIED",
    confidence_score: null,
    model_version: "manual",
    keyframe_hash: computeSha256(`sop:${sopId}:${stepNumber}:${batterySerial}:${Date.now()}`)
  });
  res.json({ status: overrideReason ? "overridden" : "verified", audit_hash: audit.current_hash });
});
app.get("/api/alerts", requireAuth, async (req, res) => {
  const rows = await req.db.query("SELECT * FROM alerts ORDER BY created_at DESC LIMIT 200");
  res.json(
    rows.rows.map((a) => ({
      ...a,
      created_at: new Date(String(a.created_at)).toISOString()
    }))
  );
});
app.post("/api/alerts/:id/acknowledge", requireAuth, async (req, res) => {
  const upd = await req.db.query(
    `UPDATE alerts SET acknowledged = TRUE, acknowledged_by = $1 WHERE id = $2 RETURNING *`,
    [req.user.operator_code, req.params.id]
  );
  if (!upd.rows[0]) {
    res.status(404).json({ detail: "Alert not found." });
    return;
  }
  res.json({ ...upd.rows[0], created_at: new Date(String(upd.rows[0].created_at)).toISOString() });
});
app.get("/api/audit", requireAuth, requirePermission("audit:read"), async (req, res) => {
  const serial = String(req.query.serial || "").trim();
  const operator = String(req.query.operator || "").trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size || 50)));
  const offset = (page - 1) * pageSize;
  const conds = [];
  const params = [];
  if (serial) {
    params.push(`%${serial}%`);
    conds.push(`battery_serial ILIKE $${params.length}`);
  }
  if (operator) {
    params.push(`%${operator}%`);
    conds.push(`operator_id ILIKE $${params.length}`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
  const [totalRes, rows] = await Promise.all([
    req.db.query(`SELECT COUNT(*)::text AS cnt FROM audit_logs ${where}`, params),
    req.db.query(
      `SELECT * FROM audit_logs ${where} ORDER BY sequence_number DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    )
  ]);
  res.json({
    items: rows.rows.map((r) => ({ ...r, created_at: new Date(String(r.created_at)).toISOString() })),
    total: Number(totalRes.rows[0]?.cnt || 0)
  });
});
app.post("/api/audit/verify", requireAuth, requirePermission("audit:read"), async (req, res) => {
  const report = await verifyAuditChain(req.db);
  res.json(report);
});
app.get("/api/users", requireAuth, requirePermission("users:manage"), async (req, res) => {
  const rows = await req.db.query(
    `SELECT u.*, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.created_at DESC`
  );
  res.json(rows.rows.map((r) => serializeUser(r, String(r.role_name))));
});
app.post("/api/users", requireAuth, requirePermission("users:manage"), async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const fullName = String(req.body?.full_name || "").trim();
  const roleName = String(req.body?.role || "User");
  const password = String(req.body?.password || "");
  const opReq = String(req.body?.operator_code || "").trim();
  if (!fullName || fullName.length < 2) {
    res.status(400).json({ detail: "Full name is required." });
    return;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ detail: "A valid email address is required." });
    return;
  }
  if (!(roleName in ROLE_PERMISSIONS)) {
    res.status(400).json({ detail: "Invalid role." });
    return;
  }
  const issues = validatePasswordStrength(password);
  if (issues.length > 0) {
    res.status(400).json({ detail: `Password must include: ${issues.join(", ")}.` });
    return;
  }
  await ensureDefaultRoles(req.db);
  const dup = await req.db.query("SELECT 1 FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
  if ((dup.rowCount || 0) > 0) {
    res.status(409).json({ detail: "An account with this email already exists." });
    return;
  }
  const roleRes = await req.db.query("SELECT id FROM roles WHERE name = $1 LIMIT 1", [roleName]);
  const roleId = roleRes.rows[0]?.id;
  if (!roleId) {
    res.status(404).json({ detail: "Role not found." });
    return;
  }
  const id = crypto7.randomUUID();
  const opCode = await generateUniqueOperatorCode(req.db, fullName, opReq || void 0);
  const created = await req.db.query(
    `INSERT INTO users (id, email, full_name, operator_code, password_hash, role_id, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,TRUE) RETURNING *`,
    [id, email, fullName, opCode, hashPassword(password), roleId]
  );
  res.status(201).json(serializeUser(created.rows[0], roleName));
});
app.patch("/api/users/:id", requireAuth, requirePermission("users:manage"), async (req, res) => {
  const targetId = req.params.id;
  if (req.body?.role !== void 0) {
    const roleName = String(req.body.role);
    if (!(roleName in ROLE_PERMISSIONS)) {
      res.status(400).json({ detail: "Invalid role." });
      return;
    }
    const roleRes = await req.db.query("SELECT id FROM roles WHERE name = $1 LIMIT 1", [roleName]);
    if (roleRes.rows[0]?.id) {
      await req.db.query("UPDATE users SET role_id = $1, updated_at = NOW() WHERE id = $2", [
        roleRes.rows[0].id,
        targetId
      ]);
    }
  }
  if (req.body?.is_active !== void 0) {
    const active = Boolean(req.body.is_active);
    if (targetId === req.user.id && !active) {
      res.status(400).json({ detail: "Cannot deactivate your own account." });
      return;
    }
    await req.db.query("UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2", [active, targetId]);
    if (!active) {
      await req.db.query("UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL", [targetId]);
    }
  }
  const u = await loadUserById(req.db, targetId);
  if (!u) {
    res.status(404).json({ detail: "User not found." });
    return;
  }
  res.json(serializeUser(u, u.role));
});
var groqReportCache = /* @__PURE__ */ new Map();
var GROQ_REPORT_CACHE_TTL_MS = Math.min(60, Math.max(1, config.guestTempRetentionMinutes)) * 60 * 1e3;
function pruneGroqReportCache() {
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
var visionStatusHandler = async (req, res) => {
  const probe = req.query.probe !== "false";
  const status = await getGroqVisionServiceStatus(probe);
  res.json(status);
};
app.get("/api/ai/vision-status", visionStatusHandler);
app.get("/api/ai/status", visionStatusHandler);
app.get("/api/ai/models", async (_req, res) => {
  const listing = await fetchVerifiedGroqVisionModels();
  if (!listing.ok) {
    res.status(listing.status).json({
      ok: false,
      models: [],
      selected_model: null,
      detail: listing.error
    });
    return;
  }
  res.json({
    ok: true,
    models: listing.models,
    selected_model: listing.selectedModel,
    detail: `Verified ${listing.models.length} accessible Groq vision model(s).`
  });
});
app.get("/api/ai/analyze-battery", async (_req, res) => {
  const status = await getGroqVisionServiceStatus(true);
  res.json({
    endpoint: "/api/ai/analyze-battery",
    method: "POST",
    max_file_size_mb: config.maxAiImageUploadMb,
    allowed_formats: ["image/jpeg", "image/png", "image/webp"],
    ...status
  });
});
async function resolveOptionalAuthedUser(req) {
  const pool = getPool();
  if (!pool) return null;
  const token = extractBearerToken(req);
  if (!token) return null;
  const decoded = verifyAccessToken(token);
  if (!decoded) return null;
  try {
    if (decoded.sid) {
      const sessRes = await pool.query(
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
async function persistUserGroqInspectionAndReport(pool, params) {
  const { user, raw, filename, contentType, ext, analysis } = params;
  const savedPhoto = savePrivateUserPhoto(user.id, raw, ext);
  const photoId = crypto7.randomUUID();
  const safeFilename = path3.basename(filename || `groq_scan${ext}`).slice(0, 255);
  const mappedStatus = analysis.inspection_status === "POTENTIALLY_OK" ? "PASS" : analysis.inspection_status === "DEFECT_SUSPECTED" ? "FAIL" : "HOLD";
  const pdfBytes = await generateGroqBatteryReportPdf({
    analysis,
    imageBuffer: raw,
    imageFilename: safeFilename
  });
  const savedRep = savePrivateReportPdf(user.id, pdfBytes);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO uploaded_photos (id, owner_user_id, storage_key, original_filename, content_type, file_size_bytes, sha256, is_temporary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE)`,
      [photoId, user.id, savedPhoto.storageKey, safeFilename, contentType, savedPhoto.sizeBytes, savedPhoto.sha256]
    );
    const unit = await resolveOrCreateBatteryUnit(client, analysis.battery_serial);
    const inspectionId = crypto7.randomUUID();
    const createdAt = new Date(analysis.analyzed_at || Date.now());
    const inferenceMs = typeof analysis.inference_ms === "number" ? analysis.inference_ms : 0;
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
        createdAt.toISOString()
      ]
    );
    const components = Array.isArray(analysis.components) ? analysis.components : [];
    const seenNames = /* @__PURE__ */ new Set();
    let detIdx = 0;
    for (const comp of components) {
      const box = comp.bounding_box;
      const hasValidBox = box && Number.isFinite(box.x) && Number.isFinite(box.y) && Number.isFinite(box.width) && Number.isFinite(box.height) && box.width >= 0.02 && box.height >= 0.02 && !(box.width > 0.96 && box.height > 0.96);
      const xyxy = hasValidBox ? [
        Number(Math.max(0, Math.min(1, box.x)).toFixed(4)),
        Number(Math.max(0, Math.min(1, box.y)).toFixed(4)),
        Number(Math.max(0, Math.min(1, box.x + box.width)).toFixed(4)),
        Number(Math.max(0, Math.min(1, box.y + box.height)).toFixed(4))
      ] : [0, 0, 1, 1];
      const safeName = (comp.name || "Component").slice(0, 80);
      seenNames.add(safeName.toLowerCase());
      const desc = (comp.defect_description || (hasValidBox ? "Localized region" : "Not localized")).slice(0, 80);
      const conf = typeof comp.confidence === "number" && Number.isFinite(comp.confidence) ? Math.max(0, Math.min(1, comp.confidence)) : 0;
      await client.query(
        `INSERT INTO detections (
           id, inspection_id, class_id, class_name, confidence, bbox_xyxy,
           expected_position, detected_position, verification_status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          crypto7.randomUUID(),
          inspectionId,
          detIdx++,
          safeName,
          conf,
          JSON.stringify(xyxy),
          hasValidBox ? "VLM bbox" : "Unlocalized",
          desc,
          comp.status
        ]
      );
    }
    for (const defect of analysis.detected_defects) {
      const safeDefectName = (defect.name || "Defect").slice(0, 80);
      if (seenNames.has(safeDefectName.toLowerCase())) continue;
      const box = defect.bounding_box;
      const xyxyFromDefect = Array.isArray(defect.bbox_xyxy) && defect.bbox_xyxy.length === 4 && defect.bbox_xyxy.every((n) => Number.isFinite(n)) ? defect.bbox_xyxy : box && Number.isFinite(box.x) && Number.isFinite(box.y) && Number.isFinite(box.width) && Number.isFinite(box.height) ? [box.x, box.y, box.x + box.width, box.y + box.height] : [0, 0, 1, 1];
      const clamped = [
        Number(Math.max(0, Math.min(1, xyxyFromDefect[0])).toFixed(4)),
        Number(Math.max(0, Math.min(1, xyxyFromDefect[1])).toFixed(4)),
        Number(Math.max(0, Math.min(1, xyxyFromDefect[2])).toFixed(4)),
        Number(Math.max(0, Math.min(1, xyxyFromDefect[3])).toFixed(4))
      ];
      await client.query(
        `INSERT INTO detections (
           id, inspection_id, class_id, class_name, confidence, bbox_xyxy,
           expected_position, detected_position, verification_status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          crypto7.randomUUID(),
          inspectionId,
          detIdx++,
          safeDefectName,
          typeof analysis.confidence === "number" && Number.isFinite(analysis.confidence) ? Math.max(0, Math.min(1, analysis.confidence)) : 0,
          JSON.stringify(clamped),
          (defect.location || "Defect").slice(0, 80),
          (defect.explanation || defect.location || "Defect suspected").slice(0, 80),
          defect.severity
        ]
      );
    }
    await client.query(
      `INSERT INTO verification_records (
         id, battery_serial, operator_id, station_code, sop_version, step_number,
         model_version, inspection_id, overall_status, detections_count, avg_confidence, inference_ms, exception_reason
       ) VALUES ($1,$2,$3,'GROQ-VISION','vision-v1',1,$4,$5,$6,$7,$8,$9,$10)`,
      [
        crypto7.randomUUID(),
        unit.serial,
        user.operator_code,
        analysis.model.slice(0, 48),
        inspectionId,
        mappedStatus,
        detIdx,
        analysis.confidence,
        inferenceMs,
        analysis.human_review_required ? analysis.human_review_reason.slice(0, 300) : null
      ]
    );
    const reportId = crypto7.randomUUID();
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
        mappedStatus
      ]
    );
    await appendAuditRecord(client, {
      battery_serial: unit.serial,
      operator_id: user.operator_code,
      station_id: "GROQ-VISION",
      sop_version: "vision-v1",
      assembly_step: "Groq Vision Inspection",
      detection_result: `${analysis.inspection_status} (${analysis.detected_defects.length} suspected defects)`,
      confidence_score: analysis.confidence,
      model_version: analysis.model.slice(0, 48),
      keyframe_hash: savedPhoto.sha256
    });
    await client.query("COMMIT");
    return { inspectionId, reportId, photoId };
  } catch (err) {
    await client.query("ROLLBACK");
    deletePrivateUserPhoto(savedPhoto.storageKey);
    deletePrivateReportPdf(savedRep.storageKey);
    throw err;
  } finally {
    client.release();
  }
}
app.post("/api/ai/analyze-battery", scanRateLimit, upload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ detail: "An image file upload (JPG, JPEG, PNG, or WEBP) is required." });
    return;
  }
  const maxAiBytes = config.maxAiImageUploadMb * 1024 * 1024;
  if (file.buffer.length > maxAiBytes) {
    res.status(400).json({
      detail: `Image exceeds the ${config.maxAiImageUploadMb} MB limit for Groq Vision analysis.`
    });
    return;
  }
  let validated;
  try {
    validated = validateImageUpload(file.buffer, file.mimetype, file.originalname);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Invalid image file." });
    return;
  }
  const dims = readImageDimensions(file.buffer, validated.contentType);
  if (!dims) {
    res.status(400).json({
      detail: "Unable to read image dimensions. The image file may be corrupted or truncated."
    });
    return;
  }
  if (dims.width < 32 || dims.height < 32) {
    res.status(400).json({
      detail: `Image dimensions (${dims.width}\xD7${dims.height}px) are too small. Minimum required size is 32\xD732 pixels.`
    });
    return;
  }
  const batterySerial = String(req.body?.battery_serial || "").trim().slice(0, 80) || null;
  const analysisId = `GVA-${Date.now().toString(36).toUpperCase()}-${crypto7.randomBytes(3).toString("hex").toUpperCase()}`;
  const outcome = await analyzeBatteryWithGroq({
    imageBuffer: file.buffer,
    contentType: validated.contentType,
    batterySerial,
    analysisId
  });
  if (!outcome.ok) {
    res.status(outcome.status).json({ detail: outcome.detail });
    return;
  }
  const authed = await resolveOptionalAuthedUser(req);
  pruneGroqReportCache();
  const safeName = path3.basename(file.originalname || `battery${validated.ext}`).slice(0, 120);
  groqReportCache.set(outcome.result.analysis_id, {
    result: outcome.result,
    imageBuffer: file.buffer,
    filename: safeName,
    contentType: validated.contentType,
    ownerUserId: authed?.user.id ?? null,
    expiresAt: Date.now() + GROQ_REPORT_CACHE_TTL_MS
  });
  let savedToAccount = false;
  let persistenceError = null;
  let savedMeta = null;
  if (authed) {
    try {
      savedMeta = await persistUserGroqInspectionAndReport(authed.pool, {
        user: authed.user,
        raw: file.buffer,
        filename: safeName,
        contentType: validated.contentType,
        ext: validated.ext,
        analysis: outcome.result
      });
      savedToAccount = true;
    } catch (err) {
      persistenceError = "Inspection completed, but saving to your account database history failed.";
      console.error("[ai-analyze-battery] Logged-in persistence error:", err instanceof Error ? err.message : err);
    }
  }
  res.json({
    ...outcome.result,
    saved_to_account: savedToAccount,
    ...persistenceError ? { persistence_error: persistenceError } : {},
    inspection_id: savedMeta?.inspectionId,
    report_id: savedMeta?.reportId,
    photo_id: savedMeta?.photoId,
    report_pdf_url: `/api/ai/reports/${outcome.result.analysis_id}/pdf`
  });
});
app.get("/api/ai/reports/:id/pdf", async (req, res) => {
  pruneGroqReportCache();
  const reportId = String(req.params.id || "").trim();
  const cached = groqReportCache.get(reportId);
  if (!cached || cached.expiresAt <= Date.now()) {
    groqReportCache.delete(reportId);
    res.status(404).json({ detail: "Inspection report not found or expired from temporary cache." });
    return;
  }
  if (cached.ownerUserId) {
    const authed = await resolveOptionalAuthedUser(req);
    if (!authed || authed.user.id !== cached.ownerUserId && authed.user.role !== "Administrator") {
      res.status(403).json({ detail: "You do not have permission to access this report." });
      return;
    }
  }
  try {
    const pdfBuffer = await generateGroqBatteryReportPdf({
      analysis: cached.result,
      imageBuffer: cached.imageBuffer,
      imageFilename: cached.filename
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="battguard-ai-report-${reportId}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    console.error("[ai-report-pdf] Error generating cached PDF:", err instanceof Error ? err.message : err);
    res.status(500).json({ detail: "Unable to generate PDF inspection report." });
  }
});
app.post("/api/ai/report-pdf", scanRateLimit, upload.single("file"), async (req, res) => {
  const rawAnalysis = req.body?.analysis;
  if (!rawAnalysis || typeof rawAnalysis !== "string") {
    res.status(400).json({ detail: "Structured analysis payload is required to generate the PDF report." });
    return;
  }
  let parsed;
  try {
    const obj = JSON.parse(rawAnalysis);
    if (!obj || typeof obj !== "object" || !obj.model || !obj.inspection_status) {
      res.status(400).json({ detail: "Invalid analysis report structure." });
      return;
    }
    const status = obj.inspection_status === "POTENTIALLY_OK" || obj.inspection_status === "DEFECT_SUSPECTED" || obj.inspection_status === "NEEDS_REVIEW" ? obj.inspection_status : "NEEDS_REVIEW";
    const mappedDefects = Array.isArray(obj.detected_defects) ? obj.detected_defects.filter((d) => d && typeof d === "object").slice(0, 25).map((d) => ({
      name: String(d.name || "Visual anomaly").slice(0, 120),
      location: String(d.location || "Not localized").slice(0, 140),
      explanation: String(d.explanation || "").slice(0, 600),
      severity: d.severity === "LOW" || d.severity === "MEDIUM" || d.severity === "HIGH" || d.severity === "UNKNOWN" ? d.severity : "UNKNOWN",
      bounding_box: d.bounding_box && typeof d.bounding_box === "object" && Number.isFinite(d.bounding_box.x) && Number.isFinite(d.bounding_box.y) && Number.isFinite(d.bounding_box.width) && Number.isFinite(d.bounding_box.height) ? {
        x: d.bounding_box.x,
        y: d.bounding_box.y,
        width: d.bounding_box.width,
        height: d.bounding_box.height
      } : null,
      bbox_xyxy: Array.isArray(d.bbox_xyxy) && d.bbox_xyxy.length === 4 && d.bbox_xyxy.every((n) => typeof n === "number" && Number.isFinite(n)) ? d.bbox_xyxy : null
    })) : [];
    const mappedOverall = obj.overall_status === "OK" || obj.overall_status === "DEFECT" || obj.overall_status === "NEEDS_REVIEW" ? obj.overall_status : status === "POTENTIALLY_OK" ? "OK" : status === "DEFECT_SUSPECTED" ? "DEFECT" : "NEEDS_REVIEW";
    parsed = {
      analysis_id: String(obj.analysis_id || `GVA-${crypto7.randomBytes(4).toString("hex").toUpperCase()}`).slice(0, 64),
      provider: "groq",
      model: String(obj.model).slice(0, 120),
      verified_models: Array.isArray(obj.verified_models) ? obj.verified_models.map(String).slice(0, 10) : [],
      analyzed_at: String(obj.analyzed_at || (/* @__PURE__ */ new Date()).toISOString()),
      battery_serial: obj.battery_serial ? String(obj.battery_serial).slice(0, 80) : null,
      inspection_status: status,
      overall_status: mappedOverall,
      needs_review: Boolean(obj.needs_review ?? (mappedOverall === "NEEDS_REVIEW" || obj.human_review_required)),
      components: Array.isArray(obj.components) ? obj.components.filter((c) => c && typeof c === "object").slice(0, 30).map((c) => ({
        name: String(c.name || "Component").slice(0, 120),
        confidence: typeof c.confidence === "number" && Number.isFinite(c.confidence) ? Math.max(0, Math.min(1, c.confidence)) : null,
        status: c.status === "OK" || c.status === "DEFECT" || c.status === "NEEDS_REVIEW" ? c.status : "NEEDS_REVIEW",
        defect_description: c.defect_description ? String(c.defect_description).slice(0, 400) : null,
        bounding_box: c.bounding_box && typeof c.bounding_box === "object" && Number.isFinite(c.bounding_box.x) && Number.isFinite(c.bounding_box.y) && Number.isFinite(c.bounding_box.width) && Number.isFinite(c.bounding_box.height) ? {
          x: c.bounding_box.x,
          y: c.bounding_box.y,
          width: c.bounding_box.width,
          height: c.bounding_box.height
        } : null
      })) : [],
      defects: mappedDefects,
      localization_note: String(
        obj.localization_note || "Approximate VLM-assisted localization from Groq Vision \u2014 not a calibrated object detector."
      ).slice(0, 400),
      inspection_summary: String(obj.inspection_summary || "").slice(0, 1500),
      detected_components: Array.isArray(obj.detected_components) ? obj.detected_components.map((x) => String(x).slice(0, 120)).slice(0, 30) : [],
      detected_defects: mappedDefects,
      recommendations: Array.isArray(obj.recommendations) ? obj.recommendations.map((x) => String(x).slice(0, 300)).slice(0, 20) : [],
      confidence: typeof obj.confidence === "number" && Number.isFinite(obj.confidence) ? obj.confidence : null,
      image_quality: obj.image_quality === "POOR" ? "POOR" : "GOOD",
      human_review_required: Boolean(obj.human_review_required),
      human_review_reason: String(obj.human_review_reason || "Human review recommended before clearance.").slice(0, 600)
    };
  } catch {
    res.status(400).json({ detail: "Malformed JSON in analysis payload." });
    return;
  }
  let imgBuf = null;
  let imgFilename = null;
  if (req.file) {
    try {
      validateImageUpload(req.file.buffer, req.file.mimetype, req.file.originalname);
      imgBuf = req.file.buffer;
      imgFilename = path3.basename(req.file.originalname || "battery-image.png").slice(0, 120);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Invalid uploaded image for PDF." });
      return;
    }
  } else {
    pruneGroqReportCache();
    const cached = groqReportCache.get(parsed.analysis_id);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.ownerUserId) {
        const authed = await resolveOptionalAuthedUser(req);
        if (authed && (authed.user.id === cached.ownerUserId || authed.user.role === "Administrator")) {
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
      imageFilename: imgFilename
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="battguard-ai-report-${parsed.analysis_id.replace(/[^A-Za-z0-9_-]/g, "")}.pdf"`
    );
    res.send(pdfBuffer);
  } catch (err) {
    console.error("[ai-report-pdf] Failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ detail: "Unable to generate PDF inspection report." });
  }
});
app.all("/api/*", (_req, res) => {
  res.status(404).json({ detail: "API endpoint not found." });
});
app.use((err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ detail: `Uploaded file exceeds maximum allowed size (${config.maxImageUploadMb} MB).` });
      return;
    }
    res.status(400).json({ detail: `Upload error: ${err.message}` });
    return;
  }
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({ detail: "Malformed JSON request body." });
    return;
  }
  console.error(`[api-error] ${req.method} ${req.originalUrl}:`, err instanceof Error ? err.message : err);
  if (req.originalUrl.startsWith("/api")) {
    res.status(500).json({ detail: "Internal server error while processing your request." });
    return;
  }
  res.status(500).send("Internal Server Error");
});
var serverBooted = false;
async function startServer() {
  if (serverBooted) {
    console.warn("[battguard] startServer() ignored because HTTP server is already booting/running.");
    return;
  }
  serverBooted = true;
  ensureStorageDirs();
  const cfgStatus = getDatabaseConfigStatus();
  console.log(
    `[battguard] Booting Node.js API (${APP_VERSION}) \xB7 noen_db=${cfgStatus.secret_presence.noen_db} \xB7 DATABASE_URL=${cfgStatus.secret_presence.DATABASE_URL}`
  );
  const cleanupTimer = setInterval(() => {
    try {
      cleanupExpiredGuestFiles();
      pruneGroqReportCache();
    } catch {
    }
  }, config.guestCleanupIntervalSeconds * 1e3);
  cleanupTimer.unref();
  const envValidation = validateEnvironmentConfig();
  console.log(
    `[battguard] Env validation: valid=${envValidation.valid} \xB7 db=${envValidation.configuredFeatures.database} \xB7 groq=${envValidation.configuredFeatures.groqVision} \xB7 persistent_jwt=${envValidation.configuredFeatures.persistentJwtSecret} \xB7 cors_origins=${allowedOrigins.length}`
  );
  if (envValidation.missingRequired.length > 0) {
    console.warn(`[battguard] Missing required env vars: ${envValidation.missingRequired.join(", ")}`);
  }
  for (const w of envValidation.warnings) {
    console.warn(`[battguard] Config note: ${w}`);
  }
  const ai = getAiModelStatus();
  console.log(`[battguard] AI status: ${ai.label}`);
  const distDir = path3.resolve(__dirname, "dist");
  const distIndexPath = path3.join(distDir, "index.html");
  const hasBuiltDist = fs3.existsSync(distIndexPath);
  if (config.isProduction && hasBuiltDist) {
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(distIndexPath);
    });
  } else if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    app.get("*", (_req, res) => {
      res.status(503).send("Frontend build not found. Run npm run build first.");
    });
  }
  const httpServer = app.listen(config.port, "0.0.0.0", () => {
    console.log(`[battguard] Listening on http://0.0.0.0:${config.port}`);
  });
  httpServer.on("error", (err) => {
    console.error(`[battguard] HTTP server bind error on port ${config.port}: ${err.code || err.message}`);
    process.exit(1);
  });
  httpServer.requestTimeout = 9e4;
  httpServer.headersTimeout = 95e3;
  void (async () => {
    if (cfgStatus.configured) {
      observedDiagnostics.database = {
        ...observedDiagnostics.database,
        status: "initializing"
      };
      try {
        const schemaRes = await ensureSchema();
        const dbHealth = await inspectDatabaseHealth();
        recordDbHealthObservation(dbHealth);
        if (schemaRes.ok && dbHealth.connected) {
          console.log(
            `[battguard] Neon PostgreSQL SELECT 1 OK \xB7 tables=${dbHealth.total_tables} \xB7 ssl=${dbHealth.database_config.ssl_enforced} \xB7 source=${dbHealth.database_config.source_env}`
          );
        } else {
          console.warn(`[battguard] Startup DB warning: ${schemaRes.error || dbHealth.error || "Database unreachable"}`);
        }
      } catch (err) {
        observedDiagnostics.database = {
          status: "disconnected",
          configured: true,
          last_checked_at: (/* @__PURE__ */ new Date()).toISOString(),
          error: err instanceof Error ? err.message : "Database initialization failed."
        };
        console.warn("[battguard] Startup DB init error:", err instanceof Error ? err.message : err);
      }
    } else {
      console.warn("[battguard] No database secret configured (noen_db / DATABASE_URL are MISSING in process env).");
    }
    try {
      const effectiveAi = await getEffectiveAiStatus();
      recordAiHealthObservation(effectiveAi);
      console.log(`[battguard] Groq Vision check: ${effectiveAi.label}`);
    } catch (err) {
      console.warn("[battguard] Startup Groq Vision probe error:", err instanceof Error ? err.message : err);
    }
  })();
  let shuttingDown = false;
  const gracefulShutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[battguard] Received ${signal}; closing HTTP server and database pool...`);
    clearInterval(cleanupTimer);
    const forceTimer = setTimeout(() => {
      console.error("[battguard] Forced exit after shutdown timeout.");
      process.exit(1);
    }, 1e4);
    forceTimer.unref();
    httpServer.close(async () => {
      await closePool();
      clearTimeout(forceTimer);
      console.log("[battguard] Clean shutdown complete.");
      process.exit(0);
    });
  };
  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => {
    console.error("[battguard] Unhandled promise rejection:", reason instanceof Error ? reason.message : String(reason));
  });
}
startServer().catch((err) => {
  console.error("[battguard] Fatal startup error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
