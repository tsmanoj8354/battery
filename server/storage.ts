import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { config, ensureStorageDirs } from './config';

const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const SAFE_KEY_RE = /^[A-Za-z0-9/_\-.]+$/;

export function validateImageUpload(raw: Buffer, contentType?: string, filename?: string): { contentType: string; ext: string } {
  const maxBytes = config.maxImageUploadMb * 1024 * 1024;
  if (!raw || raw.length === 0) throw new Error('Uploaded image file is empty.');
  if (raw.length > maxBytes) throw new Error(`Image exceeds ${config.maxImageUploadMb} MB limit.`);

  let ct = (contentType || '').toLowerCase().split(';')[0].trim();
  if (ct === 'image/jpg') ct = 'image/jpeg';
  if (!(ct in ALLOWED_IMAGE_TYPES)) {
    const extGuess = path.extname(filename || '').toLowerCase();
    if (extGuess === '.jpg' || extGuess === '.jpeg') ct = 'image/jpeg';
    else if (extGuess === '.png') ct = 'image/png';
    else if (extGuess === '.webp') ct = 'image/webp';
    else throw new Error('Unsupported image format. Allowed: JPEG, PNG, WebP.');
  }

  if (ct === 'image/jpeg' && !(raw.length >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff)) {
    throw new Error('File bytes do not match JPEG signature.');
  }
  if (
    ct === 'image/png' &&
    !(
      raw.length >= 8 &&
      raw[0] === 0x89 &&
      raw[1] === 0x50 &&
      raw[2] === 0x4e &&
      raw[3] === 0x47 &&
      raw[4] === 0x0d &&
      raw[5] === 0x0a &&
      raw[6] === 0x1a &&
      raw[7] === 0x0a
    )
  ) {
    throw new Error('File bytes do not match PNG signature.');
  }
  if (ct === 'image/webp' && !(raw.length >= 12 && raw.subarray(0, 4).toString('ascii') === 'RIFF' && raw.subarray(8, 12).toString('ascii') === 'WEBP')) {
    throw new Error('File bytes do not match WebP signature.');
  }
  return { contentType: ct, ext: ALLOWED_IMAGE_TYPES[ct] };
}

function confinePath(baseDir: string, storageKey: string): string {
  if (!storageKey || storageKey.includes('..') || storageKey.startsWith('/') || storageKey.includes('\\')) {
    throw new Error('Invalid storage key.');
  }
  if (!SAFE_KEY_RE.test(storageKey)) {
    throw new Error('Storage key contains disallowed characters.');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, storageKey);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Resolved path escapes authorized storage directory.');
  }
  return resolvedTarget;
}

export function savePrivateUserPhoto(userId: string, raw: Buffer, ext: string): { storageKey: string; sha256: string; sizeBytes: number } {
  ensureStorageDirs();
  const safeUid = userId.replace(/[^A-Za-z0-9-]/g, '');
  const storageKey = `${safeUid}/${crypto.randomUUID().replace(/-/g, '')}${ext}`;
  const fullPath = confinePath(config.privatePhotosDir, storageKey);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, raw);
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
  return { storageKey, sha256, sizeBytes: raw.length };
}

export function readPrivateUserPhoto(storageKey: string): Buffer {
  const fullPath = confinePath(config.privatePhotosDir, storageKey);
  if (!fs.existsSync(fullPath)) throw new Error('Private photo artifact missing on storage.');
  return fs.readFileSync(fullPath);
}

export function deletePrivateUserPhoto(storageKey: string): void {
  try {
    const fullPath = confinePath(config.privatePhotosDir, storageKey);
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch {
    // ignore invalid/missing key on delete
  }
}

export function saveGuestTempPhoto(raw: Buffer, ext: string): { storageKey: string; expiresAt: Date } {
  ensureStorageDirs();
  const storageKey = `guest_${crypto.randomUUID().replace(/-/g, '')}${ext}`;
  const fullPath = confinePath(config.guestTempDir, storageKey);
  fs.writeFileSync(fullPath, raw);
  const expiresAt = new Date(Date.now() + config.guestTempRetentionMinutes * 60_000);
  return { storageKey, expiresAt };
}

export function readGuestTempPhoto(storageKey: string): Buffer {
  const fullPath = confinePath(config.guestTempDir, storageKey);
  if (!fs.existsSync(fullPath)) throw new Error('Temporary guest image has expired or been cleaned up.');
  return fs.readFileSync(fullPath);
}

export function deleteGuestTempPhoto(storageKey: string): void {
  try {
    const fullPath = confinePath(config.guestTempDir, storageKey);
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch {
    // ignore invalid/missing key
  }
}

export function cleanupExpiredGuestFiles(): number {
  ensureStorageDirs();
  const cutoffMs = Date.now() - config.guestTempRetentionMinutes * 60_000;
  let removed = 0;
  for (const name of fs.readdirSync(config.guestTempDir)) {
    if (name.startsWith('.')) continue;
    const fullPath = path.join(config.guestTempDir, name);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
        removed += 1;
      }
    } catch {
      continue;
    }
  }
  return removed;
}

export function getGuestStorageStatus(): {
  ready: boolean;
  expired_files_removed: number;
  active_temp_files: number;
  retention_minutes: number;
  error: string | null;
} {
  try {
    const removed = cleanupExpiredGuestFiles();
    const probe = path.join(config.guestTempDir, `.health_probe_${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    const active = fs
      .readdirSync(config.guestTempDir)
      .filter((name) => !name.startsWith('.') && fs.statSync(path.join(config.guestTempDir, name)).isFile()).length;
    return {
      ready: true,
      expired_files_removed: removed,
      active_temp_files: active,
      retention_minutes: config.guestTempRetentionMinutes,
      error: null,
    };
  } catch (err) {
    return {
      ready: false,
      expired_files_removed: 0,
      active_temp_files: 0,
      retention_minutes: config.guestTempRetentionMinutes,
      error: `Guest temp storage error (${err instanceof Error ? err.name : 'Error'})`,
    };
  }
}

export function savePrivateReportPdf(userId: string, pdfBytes: Buffer): { storageKey: string; sha256: string; sizeBytes: number } {
  ensureStorageDirs();
  const safeUid = userId.replace(/[^A-Za-z0-9-]/g, '');
  const storageKey = `${safeUid}/report_${crypto.randomUUID().replace(/-/g, '')}.pdf`;
  const fullPath = confinePath(config.privateReportsDir, storageKey);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, pdfBytes);
  return {
    storageKey,
    sha256: crypto.createHash('sha256').update(pdfBytes).digest('hex'),
    sizeBytes: pdfBytes.length,
  };
}

export function readPrivateReportPdf(storageKey: string): Buffer {
  const fullPath = confinePath(config.privateReportsDir, storageKey);
  if (!fs.existsSync(fullPath)) throw new Error('PDF report file not found in private storage.');
  return fs.readFileSync(fullPath);
}

export function deletePrivateReportPdf(storageKey: string): void {
  try {
    const fullPath = confinePath(config.privateReportsDir, storageKey);
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch {
    // ignore invalid/missing key on delete
  }
}

export function checkStorageWritable(): boolean {
  try {
    ensureStorageDirs();
    const probe = path.join(config.storageRoot, `.write_probe_${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}
