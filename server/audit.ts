import crypto from 'crypto';
import type { Pool, PoolClient } from 'pg';

export const GENESIS_HASH = '0'.repeat(64);

export interface AuditRecordRow {
  id: string;
  sequence_number: number;
  battery_serial: string;
  operator_id: string;
  station_id: string;
  sop_version: string;
  assembly_step: string;
  detection_result: string;
  confidence_score: number | null;
  model_version: string;
  keyframe_hash: string;
  previous_hash: string;
  current_hash: string;
  external_anchor_ref: string | null;
  created_at: Date | string;
}

export interface AppendAuditInput {
  battery_serial: string;
  operator_id: string;
  station_id: string;
  sop_version: string;
  assembly_step: string;
  detection_result: string;
  confidence_score: number | null;
  model_version: string;
  keyframe_hash: string;
}

export function canonicalJson(payload: Record<string, unknown>): string {
  const sortedKeys = Object.keys(payload).sort();
  const ordered: Record<string, unknown> = {};
  for (const k of sortedKeys) {
    ordered[k] = payload[k];
  }
  return JSON.stringify(ordered);
}

export function computeSha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function formatUtcIsoWithOffset(value: Date | string): string {
  const dt = value instanceof Date ? value : new Date(value);
  return dt.toISOString().replace(/Z$/, '+00:00');
}

function buildRecordPayload(rec: {
  sequence_number: number;
  battery_serial: string;
  operator_id: string;
  station_id: string;
  sop_version: string;
  assembly_step: string;
  detection_result: string;
  confidence_score: number | null;
  model_version: string;
  keyframe_hash: string;
  previous_hash: string;
  created_at: Date | string;
}, isoString?: string): Record<string, unknown> {
  return {
    assembly_step: rec.assembly_step,
    battery_serial: rec.battery_serial,
    confidence_score: rec.confidence_score === null || rec.confidence_score === undefined
      ? null
      : Number(Number(rec.confidence_score).toFixed(4)),
    created_at: isoString ?? formatUtcIsoWithOffset(rec.created_at),
    detection_result: rec.detection_result,
    keyframe_hash: rec.keyframe_hash,
    model_version: rec.model_version,
    operator_id: rec.operator_id,
    previous_hash: rec.previous_hash,
    sequence_number: Number(rec.sequence_number),
    sop_version: rec.sop_version,
    station_id: rec.station_id,
  };
}

export async function appendAuditRecord(
  client: Pool | PoolClient,
  input: AppendAuditInput
): Promise<AuditRecordRow> {
  const isTxClient = typeof (client as PoolClient).release === 'function';
  if (isTxClient) {
    await client.query('SELECT pg_advisory_xact_lock(90422)');
  }

  const maxAttempts = isTxClient ? 1 : 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const latestRes = await client.query<{ sequence_number: number; current_hash: string }>(
      'SELECT sequence_number, current_hash FROM audit_logs ORDER BY sequence_number DESC LIMIT 1'
    );
    const latest = latestRes.rows[0] || null;
    const seq = latest ? Number(latest.sequence_number) + 1 : 1;
    const prevHash = latest ? latest.current_hash : GENESIS_HASH;
    const now = new Date();
    const id = crypto.randomUUID();
    const conf =
      input.confidence_score === null || input.confidence_score === undefined
        ? null
        : Number(input.confidence_score);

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
          created_at: now,
        })
      )
    );

    try {
      const inserted = await client.query<AuditRecordRow>(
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
          now.toISOString(),
        ]
      );
      return inserted.rows[0];
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (!isTxClient && code === '23505' && attempt < maxAttempts) {
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to append audit record after concurrent sequence retries.');
}

export async function verifyAuditChain(pool: Pool): Promise<{
  is_valid: boolean;
  checked_records: number;
  broken_at_sequence: number | null;
  message: string;
  verified_at: string;
  storage_note: string;
}> {
  const res = await pool.query<AuditRecordRow>(
    'SELECT * FROM audit_logs ORDER BY sequence_number ASC'
  );
  const records = res.rows;
  const verifiedAt = new Date().toISOString();
  const note =
    'Hash chain verified against PostgreSQL records. ' +
    'For protection against privileged DB tampering, enable immutable WORM storage or external hash anchoring.';

  if (records.length === 0) {
    return {
      is_valid: true,
      checked_records: 0,
      broken_at_sequence: null,
      message: 'Audit ledger is empty.',
      verified_at: verifiedAt,
      storage_note: note,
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
        storage_note: note,
      };
    }

    const dt = rec.created_at instanceof Date ? rec.created_at : new Date(rec.created_at);
    const isoOffset = dt.toISOString().replace(/Z$/, '+00:00');
    const isoZ = dt.toISOString();
    // Match both millisecond precision (Node.js) and microsecond-padded zero variants if Python wrote .000000
    const candidates = [isoOffset, isoZ, isoOffset.replace(/\.(\d{3})\+00:00$/, '.$1000+00:00')];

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
        storage_note: note,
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
    storage_note: note,
  };
}
