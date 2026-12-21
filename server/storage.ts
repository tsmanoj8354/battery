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

/**
 * Reads pixel dimensions from validated PNG, JPEG, or WebP headers without external native deps.
 * Returns null if the header is truncated or unreadable.
 */
export function readImageDimensions(
  raw: Buffer,
  contentType: string
): { width: number; height: number } | null {
  try {
    if (contentType === 'image/png') {
      // Standard PNG IHDR chunk starts at byte 16 (width uint32be, height uint32be)
      if (raw.length < 24 || raw.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
      const width = raw.readUInt32BE(16);
      const height = raw.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }

    if (contentType === 'image/jpeg') {
      let offset = 2; // skip SOI (FF D8)
      while (offset + 4 <= raw.length) {
        if (raw[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        // Skip fill bytes (FF FF ...)
        while (offset < raw.length && raw[offset] === 0xff) offset += 1;
        if (offset >= raw.length) break;
        const marker = raw[offset];
        offset += 1;
        // Standalone markers without length
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          continue;
        }
        if (offset + 2 > raw.length) break;
        const segLen = raw.readUInt16BE(offset);
        if (segLen < 2 || offset + segLen > raw.length) break;
        // SOF markers containing image dimensions (exclude DHT 0xC4, JPG 0xC8, DAC 0xCC)
        if (
          marker >= 0xc0 &&
          marker <= 0xcf &&
          marker !== 0xc4 &&
          marker !== 0xc8 &&
          marker !== 0xcc
        ) {
          if (offset + 7 > raw.length) return null;
          const height = raw.readUInt16BE(offset + 3);
          const width = raw.readUInt16BE(offset + 5);
          return width > 0 && height > 0 ? { width, height } : null;
        }
        offset += segLen;
      }
      return null;
    }

    if (contentType === 'image/webp') {
      if (raw.length < 30) return null;
      const chunk = raw.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X') {
        const width = 1 + raw.readUIntLE(24, 3);
        const height = 1 + raw.readUIntLE(27, 3);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === 'VP8 ') {
        if (raw.length < 30) return null;
        // Verify VP8 frame start code 9D 01 2A at offset 23
        if (raw[23] !== 0x9d || raw[24] !== 0x01 || raw[25] !== 0x2a) return null;
        const width = raw.readUInt16LE(26) & 0x3fff;
        const height = raw.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === 'VP8L') {
        if (raw.length < 25 || raw[20] !== 0x2f) return null;
        const b0 = raw[21];
        const b1 = raw[22];
        const b2 = raw[23];
        const b3 = raw[24];
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return width > 0 && height > 0 ? { width, height } : null;
      }
      return null;
    }

    return null;
  } catch {
    return null;
  }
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
