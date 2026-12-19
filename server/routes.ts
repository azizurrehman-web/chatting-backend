import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import {
  createSessionToken,
  requireSession,
  type AuthenticatedRequest,
} from './auth.ts';
import { chatStore } from './store.ts';
import {
  getMediaMetaForMime,
  getSafeContentTypeForFilename,
  mediaUpload,
  resolveSafeUploadPath,
} from './upload.ts';
import type { ChatRealtimeController } from './socket.ts';
import type { IceServerConfig, RoomKind } from './types.ts';

const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

function getIceServers(): IceServerConfig[] {
  const raw = process.env.ICE_SERVERS_JSON?.trim();
  if (!raw) return DEFAULT_ICE_SERVERS;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch {
    // Fallback cleanly to default public STUN servers
  }
  return DEFAULT_ICE_SERVERS;
}

export function createApiRouter(getRealtime: () => ChatRealtimeController) {
  const router = express.Router();
  const startedAt = Date.now();

  // Health & runtime diagnostics
  router.get('/health', (_req: Request, res: Response) => {
    const rt = getRealtime();
    res.json({
      status: 'ok',
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      onlineUsers: rt.getOnlineUsers().length,
      rooms: chatStore.getRooms().filter((r) => r.kind !== 'direct').length,
      timestamp: new Date().toISOString(),
    });
  });

  // WebRTC ICE server config (STUN/TURN)
  router.get('/webrtc/config', (_req: Request, res: Response) => {
    res.json({ iceServers: getIceServers() });
  });

  // Create or refresh signed chat session
  router.post('/session', (req: Request, res: Response) => {
    try {
      const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName : '';
      const userId = typeof req.body?.userId === 'string' ? req.body.userId : undefined;
      const session = createSessionToken(displayName, userId);
      res.status(201).json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid session request.' });
    }
  });

  // Online users directory
  router.get('/users', requireSession, (_req: AuthenticatedRequest, res: Response) => {
    res.json({ users: getRealtime().getOnlineUsers() });
  });

  // List accessible rooms with summary metadata
  router.get('/rooms', requireSession, (req: AuthenticatedRequest, res: Response) => {
    const user = req.sessionUser!;
    const rt = getRealtime();
    const rooms = chatStore
      .getRooms()
      .filter((r) => chatStore.canUserAccessRoom(r, user.userId))
      .map((r) => {
        const last = chatStore.getLastMessage(r.id);
        return {
          ...r,
          onlineCount: rt.getRoomOnlineCount(r.id),
          messageCount: chatStore.getMessageCount(r.id),
          activeCallParticipants: rt.getRoomCallParticipantCount(r.id),
          lastMessage: last
            ? {
                id: last.id,
                senderName: last.senderName,
                kind: last.kind,
                text: last.deletedAt ? 'Message deleted' : last.text,
                createdAt: last.createdAt,
              }
            : undefined,
        };
      });
    res.json({ rooms });
  });

  // Create a room via REST
  router.post('/rooms', requireSession, (req: AuthenticatedRequest, res: Response) => {
    try {
      const user = req.sessionUser!;
      const rawKind = req.body?.kind;
      const kind: RoomKind = rawKind === 'voice' || rawKind === 'video' ? rawKind : 'text';
      const room = chatStore.createRoom({
        name: typeof req.body?.name === 'string' ? req.body.name : '',
        description: typeof req.body?.description === 'string' ? req.body.description : '',
        kind,
        createdBy: user.userId,
      });
      getRealtime().broadcastRoomCreated(room.id);
      res.status(201).json({ room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create room.' });
    }
  });

  // Paginated message history for a room
  router.get('/rooms/:roomId/messages', requireSession, (req: AuthenticatedRequest, res: Response) => {
    const user = req.sessionUser!;
    const roomId = req.params.roomId;
    const room = chatStore.getRoom(roomId);
    if (!room || !chatStore.canUserAccessRoom(room, user.userId)) {
      res.status(404).json({ error: 'Room not found or access denied.' });
      return;
    }

    const limit = Number(req.query.limit) || 80;
    const before = typeof req.query.before === 'string' ? req.query.before : undefined;
    const messages = chatStore.getMessages(roomId, { limit, before });
    res.json({ roomId, messages });
  });

  // Delete a message (author-only)
  router.delete(
    '/rooms/:roomId/messages/:messageId',
    requireSession,
    (req: AuthenticatedRequest, res: Response) => {
      const user = req.sessionUser!;
      const { roomId, messageId } = req.params;
      const deleted = chatStore.deleteMessage(roomId, messageId, user.userId);
      if (!deleted) {
        res.status(403).json({ error: 'Message not found or you are not the author.' });
        return;
      }
      getRealtime().broadcastMessageDeleted(roomId, messageId, deleted.deletedAt!);
      res.json({ ok: true, messageId, deletedAt: deleted.deletedAt });
    }
  );

  // Recent call history logs
  router.get('/calls', requireSession, (req: AuthenticatedRequest, res: Response) => {
    const limit = Number(req.query.limit) || 100;
    res.json({ calls: chatStore.getCallLogs(limit) });
  });

  // Upload voice note, audio clip, or video message
  router.post(
    '/media/upload',
    requireSession,
    (req: AuthenticatedRequest, res: Response) => {
      mediaUpload.single('file')(req, res, (err: unknown) => {
        if (err) {
          const message = err instanceof Error ? err.message : 'Media upload failed.';
          res.status(400).json({ error: message });
          return;
        }
        const file = req.file;
        if (!file) {
          res.status(400).json({ error: 'No media file provided. Send multipart form field "file".' });
          return;
        }

        const meta = getMediaMetaForMime(file.mimetype);
        const requestedKind = req.body?.kind;
        const kind: 'voice' | 'audio' | 'video' =
          requestedKind === 'voice'
            ? 'voice'
            : meta?.category === 'video'
              ? 'video'
              : 'audio';

        const durationRaw = Number(req.body?.durationSec);
        const durationSec =
          Number.isFinite(durationRaw) && durationRaw >= 0
            ? Math.min(Number(durationRaw.toFixed(2)), 36000)
            : undefined;

        let waveform: number[] | undefined;
        if (typeof req.body?.waveform === 'string') {
          try {
            const parsed = JSON.parse(req.body.waveform);
            if (Array.isArray(parsed)) {
              waveform = parsed
                .slice(0, 64)
                .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
                .map((n) => Math.max(0.05, Math.min(1, Number(n.toFixed(2)))));
            }
          } catch {
            // ignore malformed optional waveform metadata
          }
        }

        const safeOriginal = path
          .basename(file.originalname || 'attachment')
          .replace(/[\u0000-\u001F\u007F]/g, '')
          .slice(0, 140);

        res.status(201).json({
          media: {
            id: `med_${crypto.randomBytes(6).toString('hex')}`,
            filename: file.filename,
            originalName: safeOriginal,
            url: `/api/media/${encodeURIComponent(file.filename)}`,
            mimeType: meta?.mime ?? file.mimetype,
            size: file.size,
            kind,
            durationSec,
            waveform,
          },
        });
      });
    }
  );

  // Stream uploaded media with HTTP Range support for audio/video seeking
  router.get('/media/:filename', (req: Request, res: Response) => {
    const filePath = resolveSafeUploadPath(req.params.filename);
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Media file not found.' });
      return;
    }

    const stat = fs.statSync(filePath);
    const totalSize = stat.size;
    const contentType = getSafeContentTypeForFilename(req.params.filename);

    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');

    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      const clampedEnd = Math.min(end, totalSize - 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${clampedEnd}/${totalSize}`);
      res.setHeader('Content-Length', clampedEnd - start + 1);
      fs.createReadStream(filePath, { start, end: clampedEnd }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', totalSize);
    fs.createReadStream(filePath).pipe(res);
  });

  // Expose README.md for the in-app Integration Docs viewer
  router.get('/docs/readme', (_req: Request, res: Response) => {
    const readmePath = path.resolve(process.cwd(), 'README.md');
    if (!fs.existsSync(readmePath)) {
      res.status(404).json({ error: 'README.md not found.' });
      return;
    }
    const content = fs.readFileSync(readmePath, 'utf8');
    res.json({ content });
  });

  return router;
}
