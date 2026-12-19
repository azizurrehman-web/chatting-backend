import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';

export const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const MIME_TO_EXT: Record<string, { ext: string; category: 'audio' | 'video' }> = {
  'audio/webm': { ext: '.webm', category: 'audio' },
  'audio/ogg': { ext: '.ogg', category: 'audio' },
  'audio/mpeg': { ext: '.mp3', category: 'audio' },
  'audio/mp3': { ext: '.mp3', category: 'audio' },
  'audio/wav': { ext: '.wav', category: 'audio' },
  'audio/x-wav': { ext: '.wav', category: 'audio' },
  'audio/mp4': { ext: '.m4a', category: 'audio' },
  'audio/x-m4a': { ext: '.m4a', category: 'audio' },
  'audio/aac': { ext: '.aac', category: 'audio' },
  'audio/flac': { ext: '.flac', category: 'audio' },
  'video/webm': { ext: '.webm', category: 'video' },
  'video/mp4': { ext: '.mp4', category: 'video' },
  'video/ogg': { ext: '.ogv', category: 'video' },
  'video/quicktime': { ext: '.mov', category: 'video' },
};

const EXT_TO_MIME: Record<string, string> = {
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
};

export function normalizeMimeType(rawMime: string): string {
  return rawMime.split(';')[0].trim().toLowerCase();
}

export function getMediaMetaForMime(rawMime: string): { ext: string; category: 'audio' | 'video'; mime: string } | null {
  const mime = normalizeMimeType(rawMime);
  const found = MIME_TO_EXT[mime];
  if (!found) return null;
  return { ...found, mime };
}

export function getSafeContentTypeForFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (filename.startsWith('voice_') && ext === '.webm') {
    return 'audio/webm';
  }
  if (filename.startsWith('audio_') && ext === '.webm') {
    return 'audio/webm';
  }
  return EXT_TO_MIME[ext] ?? 'application/octet-stream';
}

export function resolveSafeUploadPath(filename: string): string | null {
  if (!/^[a-zA-Z0-9_-]+\.[a-z0-9]{2,5}$/.test(filename)) {
    return null;
  }
  const resolved = path.resolve(UPLOADS_DIR, filename);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

const maxSizeMb = Math.min(Math.max(Number(process.env.MAX_MEDIA_SIZE_MB) || 50, 5), 100);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    if (!fs.existsSync(UPLOADS_DIR)) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    }
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const meta = getMediaMetaForMime(file.mimetype);
    if (!meta) {
      cb(new Error('Unsupported media format.'), '');
      return;
    }
    const kindParam =
      typeof req.body?.kind === 'string' && req.body.kind === 'voice'
        ? 'voice'
        : meta.category;
    const unique = `${kindParam}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${meta.ext}`;
    cb(null, unique);
  },
});

export const mediaUpload = multer({
  storage,
  limits: {
    fileSize: maxSizeMb * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const meta = getMediaMetaForMime(file.mimetype);
    if (!meta) {
      cb(new Error(`Unsupported file type: ${normalizeMimeType(file.mimetype)}. Allowed: audio and video formats.`));
      return;
    }
    cb(null, true);
  },
});
