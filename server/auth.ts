import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { SessionPayload } from './types.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

const AVATAR_PALETTE = [
  '#2563EB',
  '#0F766E',
  '#4F46E5',
  '#B45309',
  '#BE123C',
  '#0369A1',
  '#4338CA',
  '#15803D',
  '#6D28D9',
  '#C2410C',
] as const;

function getSecret(): string {
  return process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length > 0
    ? process.env.SESSION_SECRET.trim()
    : EPHEMERAL_SECRET;
}

export function pickAvatarColor(seed: string): string {
  const digest = crypto.createHash('sha256').update(seed).digest();
  return AVATAR_PALETTE[digest[0] % AVATAR_PALETTE.length];
}

export function sanitizeDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 32);
}

export function createSessionToken(displayNameInput: string, existingUserId?: string): {
  token: string;
  user: { id: string; displayName: string; avatarColor: string };
} {
  const displayName = sanitizeDisplayName(displayNameInput);
  if (displayName.length < 2) {
    throw new Error('Display name must be at least 2 characters.');
  }

  const validExistingId =
    typeof existingUserId === 'string' && /^usr_[a-f0-9]{16}$/.test(existingUserId)
      ? existingUserId
      : `usr_${crypto.randomBytes(8).toString('hex')}`;

  const avatarColor = pickAvatarColor(validExistingId);
  const now = Date.now();
  const payload: SessionPayload = {
    userId: validExistingId,
    displayName,
    avatarColor,
    iat: now,
    exp: now + TOKEN_TTL_MS,
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSecret())
    .update(encodedPayload)
    .digest('base64url');

  return {
    token: `${encodedPayload}.${signature}`,
    user: {
      id: validExistingId,
      displayName,
      avatarColor,
    },
  };
}

export function verifySessionToken(token: string | undefined | null): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [encodedPayload, receivedSig] = parts;
  if (!encodedPayload || !receivedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSecret())
    .update(encodedPayload)
    .digest('base64url');

  const receivedBuf = Buffer.from(receivedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (receivedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(receivedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as SessionPayload;
    if (
      !parsed ||
      typeof parsed.userId !== 'string' ||
      typeof parsed.displayName !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export interface AuthenticatedRequest extends Request {
  sessionUser?: SessionPayload;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim();
    if (token.length > 0) return token;
  }
  return null;
}

export function requireSession(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Valid session token required. Call POST /api/session first.' });
    return;
  }
  req.sessionUser = payload;
  next();
}
