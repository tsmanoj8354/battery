import crypto from 'crypto';
import { Pool, type PoolClient } from 'pg';
import { getDatabaseConfigStatus, getNormalizedDatabaseUrl } from './config';
import { ROLE_PERMISSIONS } from './security';

export const REQUIRED_CORE_TABLES = [
  'users',
  'roles',
  'inspections',
  'uploaded_photos',
  'reports',
  'audit_logs',
] as const;

let poolInstance: Pool | null = null;
let poolSourceUrl = '';

function buildPoolConnectionConfig(normalizedUrl: string) {
  let isNeon = false;
  let sslRequired = false;
  let cleanUrl = normalizedUrl;
  try {
    const parsed = new URL(normalizedUrl);
    const host = parsed.hostname.toLowerCase();
    isNeon = host.includes('neon.tech');
    const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    sslRequired = isNeon || ['require', 'verify-ca', 'verify-full'].includes(sslMode);
    if (isNeon || sslRequired) {
      // Let node-postgres explicit ssl object handle TLS cleanly without sslmode warnings
      parsed.searchParams.delete('sslmode');
      parsed.searchParams.delete('channel_binding');
      cleanUrl = parsed.toString();
    }
  } catch {
    // Keep original url so connection attempt returns a clean error class
  }

  return {
    connectionString: cleanUrl,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: sslRequired ? { rejectUnauthorized: true } : undefined,
  };
}

export function getPool(): Pool | null {
  const url = getNormalizedDatabaseUrl();
  if (!url) return null;
  if (poolInstance && poolSourceUrl === url) return poolInstance;

  if (poolInstance) {
    void poolInstance.end().catch(() => {});
  }
  poolSourceUrl = url;
  poolInstance = new Pool(buildPoolConnectionConfig(url));
  poolInstance.on('error', (err) => {
    console.error('[db] Idle PostgreSQL client error:', err instanceof Error ? err.name : 'Error');
  });
  return poolInstance;
}

export async function closePool(): Promise<void> {
  if (!poolInstance) return;
  const active = poolInstance;
  poolInstance = null;
  poolSourceUrl = '';
  await active.end().catch(() => {});
}

export interface DatabaseHealthResult {
  connected: boolean;
  status: 'connected' | 'disconnected';
  migration_status: string;
  core_tables: Record<string, boolean>;
  missing_tables: string[];
  total_tables: number;
  error: string | null;
  database_config: ReturnType<typeof getDatabaseConfigStatus>;
}

export async function inspectDatabaseHealth(): Promise<DatabaseHealthResult> {
  const dbCfg = getDatabaseConfigStatus();
  const emptyCore: Record<string, boolean> = {};
  for (const t of REQUIRED_CORE_TABLES) emptyCore[t] = false;

  const pool = getPool();
  if (!pool) {
    return {
      connected: false,
      status: 'disconnected',
      migration_status: 'not_configured',
      core_tables: emptyCore,
      missing_tables: [...REQUIRED_CORE_TABLES],
      total_tables: 0,
      error: 'Database URL not configured (expected noen_db or DATABASE_URL secret in server environment).',
      database_config: dbCfg,
    };
  }

  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    await client.query('SELECT 1');

    const tablesRes = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
    );
    const existingSet = new Set(tablesRes.rows.map((r) => r.table_name));
    const coreTables: Record<string, boolean> = {};
    const missingTables: string[] = [];
    for (const t of REQUIRED_CORE_TABLES) {
      const ok = existingSet.has(t);
      coreTables[t] = ok;
      if (!ok) missingTables.push(t);
    }

    let migrationStatus = missingTables.length === 0 ? 'applied' : 'incomplete';
    if (existingSet.has('alembic_version')) {
      try {
        const revRes = await client.query<{ version_num: string }>('SELECT version_num FROM alembic_version LIMIT 1');
        if (revRes.rows[0]?.version_num) {
          migrationStatus = missingTables.length === 0
            ? `alembic:${revRes.rows[0].version_num}`
            : `incomplete (alembic:${revRes.rows[0].version_num})`;
        }
      } catch {
        // leave default status
      }
    } else if (missingTables.length === 0) {
      migrationStatus = 'verified (schema ready)';
    }

    return {
      connected: true,
      status: 'connected',
      migration_status: migrationStatus,
      core_tables: coreTables,
      missing_tables: missingTables,
      total_tables: existingSet.size,
      error: null,
      database_config: dbCfg,
    };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const name = err instanceof Error ? err.name : 'Error';
    return {
      connected: false,
      status: 'disconnected',
      migration_status: 'unreachable',
      core_tables: emptyCore,
      missing_tables: [...REQUIRED_CORE_TABLES],
      total_tables: 0,
      error: `Database query failed (${code ? `${name}:${code}` : name}).`,
      database_config: dbCfg,
    };
  } finally {
    client?.release();
  }
}

const ROLE_DESCRIPTIONS: Record<string, string> = {
  Administrator: 'Full system access, user & role governance, audit inspection, and configuration.',
  'AI Engineer': 'Dataset, training job, and model lifecycle management.',
  'Quality Inspector': 'Battery inspections, SOP override authorization, and audit viewing.',
  Technician: 'Station inspection execution and personal history management.',
  Auditor: 'Read-only access to tamper-evident audit trails and inspection history.',
  User: 'Standard account with private scan history, photo storage, and PDF reports.',
};

const SCHEMA_STATEMENTS = [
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
  )`,
];

export async function ensureDefaultRoles(client: Pool | PoolClient): Promise<void> {
  const allPermCodes = new Set<string>();
  for (const list of Object.values(ROLE_PERMISSIONS)) {
    for (const p of list) allPermCodes.add(p);
  }

  for (const code of allPermCodes) {
    await client.query(
      `INSERT INTO permissions (id, code, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (code) DO NOTHING`,
      [crypto.randomUUID(), code, code]
    );
  }

  const permRows = await client.query<{ id: string; code: string }>('SELECT id, code FROM permissions');
  const permIdByCode = new Map(permRows.rows.map((r) => [r.code, r.id]));

  for (const [roleName, permCodes] of Object.entries(ROLE_PERMISSIONS)) {
    await client.query(
      `INSERT INTO roles (id, name, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (name) DO NOTHING`,
      [crypto.randomUUID(), roleName, ROLE_DESCRIPTIONS[roleName] || roleName]
    );
    const roleRes = await client.query<{ id: string }>('SELECT id FROM roles WHERE name = $1', [roleName]);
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

export async function ensureSchema(): Promise<{ ok: boolean; error?: string }> {
  const pool = getPool();
  if (!pool) return { ok: false, error: 'Database URL not configured.' };
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    await client.query('SELECT 1');
    for (const stmt of SCHEMA_STATEMENTS) {
      await client.query(stmt);
    }
    await ensureDefaultRoles(client);
    return { ok: true };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const name = err instanceof Error ? err.name : 'Error';
    return { ok: false, error: `Schema initialization failed (${code ? `${name}:${code}` : name}).` };
  } finally {
    client?.release();
  }
}
