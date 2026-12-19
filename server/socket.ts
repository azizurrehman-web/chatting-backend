import crypto from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { verifySessionToken } from './auth.ts';
import { chatStore } from './store.ts';
import type {
  CallKind,
  ChatMessage,
  MediaAttachment,
  PresenceStatus,
  PublicUser,
  RoomKind,
  SessionPayload,
} from './types.ts';

interface ConnectedUserRecord {
  userId: string;
  displayName: string;
  avatarColor: string;
  status: PresenceStatus;
  activeCallId: string | null;
  connectedAt: string;
  socketIds: Set<string>;
}

interface ActiveDirectCall {
  callId: string;
  kind: CallKind;
  callerId: string;
  callerName: string;
  calleeId: string;
  calleeName: string;
  status: 'ringing' | 'active';
  startedAt: number;
  answeredAt?: number;
}

interface SocketData {
  user: SessionPayload;
}

export interface ChatRealtimeController {
  io: SocketIOServer;
  getOnlineUsers: () => PublicUser[];
  getRoomOnlineCount: (roomId: string) => number;
  getRoomCallParticipantCount: (roomId: string) => number;
  broadcastRoomCreated: (roomId: string) => void;
  broadcastMessageDeleted: (roomId: string, messageId: string, deletedAt: string) => void;
}

const onlineUsers = new Map<string, ConnectedUserRecord>();
const activeDirectCalls = new Map<string, ActiveDirectCall>();
const roomCallParticipants = new Map<string, Map<string, { socketId: string; userId: string; displayName: string; avatarColor: string; kind: CallKind; audioMuted: boolean; videoEnabled: boolean }>>();
const typingTimers = new Map<string, NodeJS.Timeout>();

function toPublicUser(rec: ConnectedUserRecord): PublicUser {
  return {
    id: rec.userId,
    displayName: rec.displayName,
    avatarColor: rec.avatarColor,
    status: rec.status,
    activeCallId: rec.activeCallId,
    connectedAt: rec.connectedAt,
  };
}

function getOnlineUsersList(): PublicUser[] {
  return Array.from(onlineUsers.values()).map(toPublicUser);
}

function sanitizeText(raw: unknown, maxLen = 4000): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\u0000/g, '').trim().slice(0, maxLen);
}

function validateMediaPayload(raw: unknown): MediaAttachment | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.id !== 'string' ||
    typeof obj.filename !== 'string' ||
    typeof obj.url !== 'string' ||
    typeof obj.mimeType !== 'string' ||
    typeof obj.size !== 'number'
  ) {
    return undefined;
  }
  // Only permit local server media paths to prevent injection of arbitrary schemes
  if (!obj.url.startsWith('/api/media/')) return undefined;
  const kind = obj.kind === 'voice' || obj.kind === 'audio' || obj.kind === 'video' ? obj.kind : 'audio';
  const durationSec =
    typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec) && obj.durationSec >= 0
      ? Math.min(obj.durationSec, 36000)
      : undefined;
  const waveform = Array.isArray(obj.waveform)
    ? obj.waveform
        .slice(0, 64)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .map((v) => Math.max(0.05, Math.min(1, v)))
    : undefined;

  return {
    id: obj.id.slice(0, 80),
    filename: obj.filename.slice(0, 120),
    originalName: typeof obj.originalName === 'string' ? obj.originalName.slice(0, 160) : 'attachment',
    url: obj.url.slice(0, 200),
    mimeType: obj.mimeType.slice(0, 80),
    size: Math.max(0, Math.floor(obj.size)),
    kind,
    durationSec,
    waveform,
  };
}

export function attachSocketServer(
  httpServer: HttpServer,
  allowedOrigins: string[] | true
): ChatRealtimeController {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins,
      methods: ['GET', 'POST', 'DELETE'],
      credentials: true,
    },
    maxHttpBufferSize: 1e6, // 1 MB for signaling/text; media uploads go through Express Multer
    pingInterval: 20000,
    pingTimeout: 20000,
  });

  // Handshake session verification
  io.use((socket, next) => {
    const token =
      typeof socket.handshake.auth?.token === 'string'
        ? socket.handshake.auth.token
        : typeof socket.handshake.headers.authorization === 'string' &&
            socket.handshake.headers.authorization.startsWith('Bearer ')
          ? socket.handshake.headers.authorization.slice(7).trim()
          : null;

    const payload = verifySessionToken(token);
    if (!payload) {
      next(new Error('Authentication required: pass a valid session token in auth.token.'));
      return;
    }
    (socket.data as SocketData).user = payload;
    next();
  });

  function emitOnlineUsers(): void {
    io.emit('users:online', getOnlineUsersList());
  }

  function emitRoomCallPeers(roomId: string): void {
    const peersMap = roomCallParticipants.get(roomId);
    const peers = peersMap ? Array.from(peersMap.values()) : [];
    io.to(`room:${roomId}`).emit('room:call-peers', { roomId, peers });
    io.emit('room:call-count', { roomId, count: peers.length });
  }

  function endDirectCall(
    callId: string,
    endStatus: 'ended' | 'missed' | 'rejected' | 'cancelled',
    endedByUserId: string
  ): void {
    const call = activeDirectCalls.get(callId);
    if (!call) return;
    activeDirectCalls.delete(callId);

    const now = Date.now();
    const durationSec = call.answeredAt ? Math.max(0, Math.round((now - call.answeredAt) / 1000)) : 0;

    const callerRec = onlineUsers.get(call.callerId);
    if (callerRec && callerRec.activeCallId === callId) {
      callerRec.activeCallId = null;
      callerRec.status = 'online';
    }
    const calleeRec = onlineUsers.get(call.calleeId);
    if (calleeRec && calleeRec.activeCallId === callId) {
      calleeRec.activeCallId = null;
      calleeRec.status = 'online';
    }

    const updatedLog = chatStore.updateCallLog(callId, {
      status: endStatus,
      endedAt: new Date(now).toISOString(),
      durationSec,
    });

    const payload = {
      callId,
      status: endStatus,
      endedBy: endedByUserId,
      durationSec,
      log: updatedLog,
    };

    io.to(`user:${call.callerId}`).emit('call:ended', payload);
    io.to(`user:${call.calleeId}`).emit('call:ended', payload);
    emitOnlineUsers();
  }

  function leaveAllRoomCalls(socket: Socket, userId: string): void {
    for (const [roomId, peers] of roomCallParticipants.entries()) {
      const existing = peers.get(userId);
      if (existing && existing.socketId === socket.id) {
        peers.delete(userId);
        io.to(`room:${roomId}`).emit('room:call-peer-left', {
          roomId,
          userId,
          socketId: socket.id,
        });
        emitRoomCallPeers(roomId);
        if (peers.size === 0) {
          roomCallParticipants.delete(roomId);
        }
        const userRec = onlineUsers.get(userId);
        if (userRec && userRec.activeCallId === `roomcall:${roomId}`) {
          userRec.activeCallId = null;
          userRec.status = 'online';
          emitOnlineUsers();
        }
      }
    }
  }

  io.on('connection', (socket: Socket) => {
    const user = (socket.data as SocketData).user;

    // Personal channel for direct calls & notifications across multiple tabs
    socket.join(`user:${user.userId}`);

    let record = onlineUsers.get(user.userId);
    if (!record) {
      record = {
        userId: user.userId,
        displayName: user.displayName,
        avatarColor: user.avatarColor,
        status: 'online',
        activeCallId: null,
        connectedAt: new Date().toISOString(),
        socketIds: new Set<string>(),
      };
      onlineUsers.set(user.userId, record);
    } else {
      record.displayName = user.displayName;
      record.avatarColor = user.avatarColor;
    }
    record.socketIds.add(socket.id);

    // Send initial authoritative bootstrap state
    const accessibleRooms = chatStore
      .getRooms()
      .filter((r) => chatStore.canUserAccessRoom(r, user.userId))
      .map((r) => ({
        ...r,
        onlineCount: io.sockets.adapter.rooms.get(`room:${r.id}`)?.size ?? 0,
        messageCount: chatStore.getMessageCount(r.id),
        lastMessage: (() => {
          const last = chatStore.getLastMessage(r.id);
          if (!last) return undefined;
          return {
            id: last.id,
            senderName: last.senderName,
            kind: last.kind,
            text: last.deletedAt ? 'Message deleted' : last.text,
            createdAt: last.createdAt,
          };
        })(),
        activeCallParticipants: roomCallParticipants.get(r.id)?.size ?? 0,
      }));

    socket.emit('session:ready', {
      user: toPublicUser(record),
      rooms: accessibleRooms,
      onlineUsers: getOnlineUsersList(),
    });
    emitOnlineUsers();

    // Update presence status
    socket.on('presence:update', (payload: { status?: PresenceStatus }) => {
      const rec = onlineUsers.get(user.userId);
      if (!rec) return;
      if (rec.activeCallId) return; // keep in-call state authoritative
      if (payload?.status === 'online' || payload?.status === 'away') {
        rec.status = payload.status;
        emitOnlineUsers();
      }
    });

    // Room join + sync recent history
    socket.on(
      'room:join',
      (
        payload: { roomId?: string },
        ack?: (res: { ok: boolean; error?: string; messages?: ChatMessage[]; callPeers?: unknown[] }) => void
      ) => {
        const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
        const room = chatStore.getRoom(roomId);
        if (!room || !chatStore.canUserAccessRoom(room, user.userId)) {
          ack?.({ ok: false, error: 'Room not found or access denied.' });
          return;
        }

        socket.join(`room:${room.id}`);
        const messages = chatStore.getMessages(room.id, { limit: 100 });
        const callPeers = Array.from(roomCallParticipants.get(room.id)?.values() ?? []);

        io.to(`room:${room.id}`).emit('room:presence', {
          roomId: room.id,
          onlineCount: io.sockets.adapter.rooms.get(`room:${room.id}`)?.size ?? 0,
        });

        ack?.({ ok: true, messages, callPeers });
      }
    );

    socket.on('room:leave', (payload: { roomId?: string }) => {
      const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
      if (!roomId) return;
      socket.leave(`room:${roomId}`);
      io.to(`room:${roomId}`).emit('room:presence', {
        roomId,
        onlineCount: io.sockets.adapter.rooms.get(`room:${roomId}`)?.size ?? 0,
      });
    });

    socket.on(
      'room:create',
      (
        payload: { name?: string; description?: string; kind?: RoomKind },
        ack?: (res: { ok: boolean; error?: string; room?: unknown }) => void
      ) => {
        try {
          const room = chatStore.createRoom({
            name: payload?.name ?? '',
            description: payload?.description,
            kind: payload?.kind === 'voice' || payload?.kind === 'video' ? payload.kind : 'text',
            createdBy: user.userId,
          });
          const summary = {
            ...room,
            onlineCount: 0,
            messageCount: 0,
            activeCallParticipants: 0,
          };
          io.emit('room:created', summary);
          ack?.({ ok: true, room: summary });
        } catch (err) {
          ack?.({ ok: false, error: err instanceof Error ? err.message : 'Unable to create room.' });
        }
      }
    );

    socket.on(
      'room:dm',
      (
        payload: { targetUserId?: string; targetDisplayName?: string },
        ack?: (res: { ok: boolean; error?: string; room?: unknown }) => void
      ) => {
        const targetId = typeof payload?.targetUserId === 'string' ? payload.targetUserId.trim() : '';
        if (!targetId || targetId === user.userId) {
          ack?.({ ok: false, error: 'Select another user to start a direct chat.' });
          return;
        }
        const targetOnline = onlineUsers.get(targetId);
        const targetName = targetOnline?.displayName ?? sanitizeText(payload?.targetDisplayName, 32);
        if (!targetName) {
          ack?.({ ok: false, error: 'Target user is unavailable.' });
          return;
        }
        const dmRoom = chatStore.getOrCreateDirectRoom(
          { id: user.userId, name: user.displayName },
          { id: targetId, name: targetName }
        );
        const summary = {
          ...dmRoom,
          onlineCount: io.sockets.adapter.rooms.get(`room:${dmRoom.id}`)?.size ?? 0,
          messageCount: chatStore.getMessageCount(dmRoom.id),
          activeCallParticipants: roomCallParticipants.get(dmRoom.id)?.size ?? 0,
        };
        io.to(`user:${user.userId}`).emit('room:created', summary);
        io.to(`user:${targetId}`).emit('room:created', summary);
        ack?.({ ok: true, room: summary });
      }
    );

    // Send message (text, voice, audio, video)
    socket.on(
      'message:send',
      (
        payload: {
          roomId?: string;
          kind?: string;
          text?: string;
          media?: unknown;
          replyToId?: string;
          clientNonce?: string;
        },
        ack?: (res: { ok: boolean; error?: string; message?: ChatMessage }) => void
      ) => {
        const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
        const room = chatStore.getRoom(roomId);
        if (!room || !chatStore.canUserAccessRoom(room, user.userId)) {
          ack?.({ ok: false, error: 'Room not found or access denied.' });
          return;
        }

        const media = validateMediaPayload(payload?.media);
        const text = sanitizeText(payload?.text, 4000);
        const requestedKind = payload?.kind;

        let kind: ChatMessage['kind'] = 'text';
        if (media) {
          kind = requestedKind === 'voice' ? 'voice' : media.kind;
        } else if (text.length === 0) {
          ack?.({ ok: false, error: 'Message text or media attachment is required.' });
          return;
        }

        const message: ChatMessage = {
          id: `msg_${crypto.randomBytes(8).toString('hex')}`,
          roomId: room.id,
          senderId: user.userId,
          senderName: user.displayName,
          senderColor: user.avatarColor,
          kind,
          text,
          media,
          replyToId: typeof payload?.replyToId === 'string' ? payload.replyToId.slice(0, 80) : undefined,
          reactions: [],
          readBy: [user.userId],
          clientNonce:
            typeof payload?.clientNonce === 'string' ? payload.clientNonce.slice(0, 80) : undefined,
          createdAt: new Date().toISOString(),
        };

        const { message: stored, duplicate } = chatStore.addMessage(message);
        if (!duplicate) {
          // Clear typing state on send
          const typingKey = `${room.id}:${user.userId}`;
          const timer = typingTimers.get(typingKey);
          if (timer) {
            clearTimeout(timer);
            typingTimers.delete(typingKey);
          }
          io.to(`room:${room.id}`).emit('typing:update', {
            roomId: room.id,
            userId: user.userId,
            displayName: user.displayName,
            isTyping: false,
          });
          io.to(`room:${room.id}`).emit('message:created', stored);
        }
        ack?.({ ok: true, message: stored });
      }
    );

    socket.on(
      'message:edit',
      (
        payload: { roomId?: string; messageId?: string; text?: string },
        ack?: (res: { ok: boolean; error?: string; message?: ChatMessage }) => void
      ) => {
        const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : '';
        const text = sanitizeText(payload?.text, 4000);
        if (!roomId || !messageId || !text) {
          ack?.({ ok: false, error: 'Room, message ID, and updated text are required.' });
          return;
        }
        const updated = chatStore.editMessage(roomId, messageId, user.userId, text);
        if (!updated) {
          ack?.({ ok: false, error: 'Message not found or you do not have permission to edit it.' });
          return;
        }
        io.to(`room:${roomId}`).emit('message:updated', updated);
        ack?.({ ok: true, message: updated });
      }
    );

    socket.on(
      'message:delete',
      (
        payload: { roomId?: string; messageId?: string },
        ack?: (res: { ok: boolean; error?: string }) => void
      ) => {
        const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : '';
        const deleted = chatStore.deleteMessage(roomId, messageId, user.userId);
        if (!deleted) {
          ack?.({ ok: false, error: 'Message not found or you do not have permission to delete it.' });
          return;
        }
        io.to(`room:${roomId}`).emit('message:deleted', {
          roomId,
          messageId,
          deletedAt: deleted.deletedAt,
        });
        ack?.({ ok: true });
      }
    );

    socket.on(
      'message:react',
      (payload: { roomId?: string; messageId?: string; emoji?: string }) => {
        const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : '';
        const emoji = typeof payload?.emoji === 'string' ? payload.emoji : '';
        if (!roomId || !messageId || !emoji) return;
        const room = chatStore.getRoom(roomId);
        if (!room || !chatStore.canUserAccessRoom(room, user.userId)) return;
        const updated = chatStore.toggleReaction(roomId, messageId, user.userId, emoji);
        if (updated) {
          io.to(`room:${roomId}`).emit('message:updated', updated);
        }
      }
    );

    socket.on('message:read', (payload: { roomId?: string; messageIds?: string[] }) => {
      const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
      const messageIds = Array.isArray(payload?.messageIds)
        ? payload.messageIds.filter((id): id is string => typeof id === 'string').slice(0, 100)
        : [];
      if (!roomId || messageIds.length === 0) return;
      const room = chatStore.getRoom(roomId);
      if (!room || !chatStore.canUserAccessRoom(room, user.userId)) return;
      const updated = chatStore.markRead(roomId, user.userId, messageIds);
      if (updated.length > 0) {
        io.to(`room:${roomId}`).emit('message:read-receipt', {
          roomId,
          userId: user.userId,
          messageIds: updated,
        });
      }
    });

    // Typing indicators with server-side timeout safety
    socket.on('typing:start', (payload: { roomId?: string }) => {
      const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
      const room = chatStore.getRoom(roomId);
      if (!room || !chatStore.canUserAccessRoom(room, user.userId)) return;

      const key = `${roomId}:${user.userId}`;
      const existing = typingTimers.get(key);
      if (existing) clearTimeout(existing);

      socket.to(`room:${roomId}`).emit('typing:update', {
        roomId,
        userId: user.userId,
        displayName: user.displayName,
        isTyping: true,
      });

      const timer = setTimeout(() => {
        typingTimers.delete(key);
        socket.to(`room:${roomId}`).emit('typing:update', {
          roomId,
          userId: user.userId,
          displayName: user.displayName,
          isTyping: false,
        });
      }, 5000);
      typingTimers.set(key, timer);
    });

    socket.on('typing:stop', (payload: { roomId?: string }) => {
      const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
      if (!roomId) return;
      const key = `${roomId}:${user.userId}`;
      const existing = typingTimers.get(key);
      if (existing) {
        clearTimeout(existing);
        typingTimers.delete(key);
      }
      socket.to(`room:${roomId}`).emit('typing:update', {
        roomId,
        userId: user.userId,
        displayName: user.displayName,
        isTyping: false,
      });
    });

    // =========================================================================
    // 1-on-1 Audio & Video Call Signaling (WebRTC)
    // =========================================================================
    socket.on(
      'call:invite',
      (
        payload: { targetUserId?: string; kind?: CallKind; roomId?: string },
        ack?: (res: { ok: boolean; error?: string; callId?: string }) => void
      ) => {
        const targetUserId = typeof payload?.targetUserId === 'string' ? payload.targetUserId.trim() : '';
        const kind: CallKind = payload?.kind === 'video' ? 'video' : 'audio';

        if (!targetUserId || targetUserId === user.userId) {
          ack?.({ ok: false, error: 'Select another online user to call.' });
          return;
        }

        const targetRec = onlineUsers.get(targetUserId);
        if (!targetRec) {
          ack?.({ ok: false, error: 'User is currently offline.' });
          return;
        }

        const callerRec = onlineUsers.get(user.userId);
        if (callerRec?.activeCallId) {
          ack?.({ ok: false, error: 'You are already in an active call.' });
          return;
        }

        if (targetRec.activeCallId) {
          ack?.({ ok: false, error: `${targetRec.displayName} is busy on another call.` });
          socket.emit('call:busy', { targetUserId, displayName: targetRec.displayName });
          return;
        }

        const callId = `call_${crypto.randomBytes(8).toString('hex')}`;
        const now = Date.now();
        const call: ActiveDirectCall = {
          callId,
          kind,
          callerId: user.userId,
          callerName: user.displayName,
          calleeId: targetUserId,
          calleeName: targetRec.displayName,
          status: 'ringing',
          startedAt: now,
        };
        activeDirectCalls.set(callId, call);

        if (callerRec) {
          callerRec.activeCallId = callId;
          callerRec.status = 'in-call';
        }
        targetRec.activeCallId = callId;
        targetRec.status = 'in-call';

        chatStore.addCallLog({
          id: callId,
          kind,
          mode: 'direct',
          roomId: typeof payload?.roomId === 'string' ? payload.roomId : undefined,
          callerId: user.userId,
          callerName: user.displayName,
          targetUserId,
          targetUserName: targetRec.displayName,
          status: 'ringing',
          startedAt: new Date(now).toISOString(),
          durationSec: 0,
        });

        io.to(`user:${targetUserId}`).emit('call:incoming', {
          callId,
          kind,
          fromUser: {
            id: user.userId,
            displayName: user.displayName,
            avatarColor: user.avatarColor,
          },
          roomId: payload?.roomId,
        });

        emitOnlineUsers();
        ack?.({ ok: true, callId });
      }
    );

    socket.on('call:ringing', (payload: { callId?: string }) => {
      const call = typeof payload?.callId === 'string' ? activeDirectCalls.get(payload.callId) : undefined;
      if (!call || call.calleeId !== user.userId) return;
      io.to(`user:${call.callerId}`).emit('call:ringing', { callId: call.callId });
    });

    socket.on('call:accept', (payload: { callId?: string; kind?: CallKind }) => {
      const call = typeof payload?.callId === 'string' ? activeDirectCalls.get(payload.callId) : undefined;
      if (!call || call.calleeId !== user.userId) return;

      call.status = 'active';
      call.answeredAt = Date.now();
      chatStore.updateCallLog(call.callId, {
        status: 'active',
        answeredAt: new Date(call.answeredAt).toISOString(),
      });

      io.to(`user:${call.callerId}`).emit('call:accepted', {
        callId: call.callId,
        kind: payload?.kind === 'audio' ? 'audio' : call.kind,
        acceptedBy: {
          id: user.userId,
          displayName: user.displayName,
          avatarColor: user.avatarColor,
        },
      });
    });

    socket.on('call:reject', (payload: { callId?: string }) => {
      const call = typeof payload?.callId === 'string' ? activeDirectCalls.get(payload.callId) : undefined;
      if (!call || call.calleeId !== user.userId) return;
      endDirectCall(call.callId, 'rejected', user.userId);
    });

    socket.on('call:cancel', (payload: { callId?: string }) => {
      const call = typeof payload?.callId === 'string' ? activeDirectCalls.get(payload.callId) : undefined;
      if (!call || call.callerId !== user.userId) return;
      endDirectCall(call.callId, 'cancelled', user.userId);
    });

    socket.on('call:end', (payload: { callId?: string }) => {
      const call = typeof payload?.callId === 'string' ? activeDirectCalls.get(payload.callId) : undefined;
      if (!call || (call.callerId !== user.userId && call.calleeId !== user.userId)) return;
      endDirectCall(call.callId, 'ended', user.userId);
    });

    socket.on(
      'call:media-state',
      (payload: { callId?: string; roomId?: string; audioMuted?: boolean; videoEnabled?: boolean; screenSharing?: boolean }) => {
        if (payload?.callId) {
          const call = activeDirectCalls.get(payload.callId);
          if (!call || (call.callerId !== user.userId && call.calleeId !== user.userId)) return;
          const peerId = call.callerId === user.userId ? call.calleeId : call.callerId;
          io.to(`user:${peerId}`).emit('call:media-state', {
            callId: call.callId,
            userId: user.userId,
            audioMuted: Boolean(payload.audioMuted),
            videoEnabled: Boolean(payload.videoEnabled),
            screenSharing: Boolean(payload.screenSharing),
          });
        } else if (payload?.roomId) {
          const peers = roomCallParticipants.get(payload.roomId);
          const peer = peers?.get(user.userId);
          if (peer) {
            peer.audioMuted = Boolean(payload.audioMuted);
            peer.videoEnabled = Boolean(payload.videoEnabled);
            emitRoomCallPeers(payload.roomId);
          }
        }
      }
    );

    // WebRTC SDP / ICE relays (supports both 1-on-1 callId and mesh roomId targeting)
    socket.on(
      'webrtc:offer',
      (payload: { callId?: string; roomId?: string; targetUserId?: string; sdp?: unknown }) => {
        if (!payload?.sdp || !payload?.targetUserId) return;
        if (payload.callId) {
          const call = activeDirectCalls.get(payload.callId);
          if (!call || (call.callerId !== user.userId && call.calleeId !== user.userId)) return;
        }
        io.to(`user:${payload.targetUserId}`).emit('webrtc:offer', {
          callId: payload.callId,
          roomId: payload.roomId,
          fromUserId: user.userId,
          sdp: payload.sdp,
        });
      }
    );

    socket.on(
      'webrtc:answer',
      (payload: { callId?: string; roomId?: string; targetUserId?: string; sdp?: unknown }) => {
        if (!payload?.sdp || !payload?.targetUserId) return;
        if (payload.callId) {
          const call = activeDirectCalls.get(payload.callId);
          if (!call || (call.callerId !== user.userId && call.calleeId !== user.userId)) return;
        }
        io.to(`user:${payload.targetUserId}`).emit('webrtc:answer', {
          callId: payload.callId,
          roomId: payload.roomId,
          fromUserId: user.userId,
          sdp: payload.sdp,
        });
      }
    );

    socket.on(
      'webrtc:ice-candidate',
      (payload: { callId?: string; roomId?: string; targetUserId?: string; candidate?: unknown }) => {
        if (!payload?.candidate || !payload?.targetUserId) return;
        if (payload.callId) {
          const call = activeDirectCalls.get(payload.callId);
          if (!call || (call.callerId !== user.userId && call.calleeId !== user.userId)) return;
        }
        io.to(`user:${payload.targetUserId}`).emit('webrtc:ice-candidate', {
          callId: payload.callId,
          roomId: payload.roomId,
          fromUserId: user.userId,
          candidate: payload.candidate,
        });
      }
    );

    // =========================================================================
    // Group Room Mesh Call Signaling
    // =========================================================================
    socket.on(
      'room:call-join',
      (
        payload: { roomId?: string; kind?: CallKind },
        ack?: (res: { ok: boolean; error?: string; peers?: unknown[] }) => void
      ) => {
        const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
        const room = chatStore.getRoom(roomId);
        if (!room || !chatStore.canUserAccessRoom(room, user.userId)) {
          ack?.({ ok: false, error: 'Room not found or access denied.' });
          return;
        }
        const kind: CallKind = payload?.kind === 'video' ? 'video' : 'audio';

        if (!roomCallParticipants.has(roomId)) {
          roomCallParticipants.set(roomId, new Map());
        }
        const peersMap = roomCallParticipants.get(roomId)!;
        const existingPeers = Array.from(peersMap.values()).filter((p) => p.userId !== user.userId);

        peersMap.set(user.userId, {
          socketId: socket.id,
          userId: user.userId,
          displayName: user.displayName,
          avatarColor: user.avatarColor,
          kind,
          audioMuted: false,
          videoEnabled: kind === 'video',
        });

        const userRec = onlineUsers.get(user.userId);
        if (userRec) {
          userRec.activeCallId = `roomcall:${roomId}`;
          userRec.status = 'in-call';
        }

        socket.join(`room:${roomId}`);
        emitRoomCallPeers(roomId);
        emitOnlineUsers();

        chatStore.addCallLog({
          id: `rcall_${crypto.randomBytes(6).toString('hex')}`,
          kind,
          mode: 'room',
          roomId: room.id,
          roomName: room.name,
          callerId: user.userId,
          callerName: user.displayName,
          status: 'active',
          startedAt: new Date().toISOString(),
          answeredAt: new Date().toISOString(),
          durationSec: 0,
        });

        socket.to(`room:${roomId}`).emit('room:call-peer-joined', {
          roomId,
          peer: peersMap.get(user.userId),
        });

        ack?.({ ok: true, peers: existingPeers });
      }
    );

    socket.on('room:call-leave', (payload: { roomId?: string }) => {
      const roomId = typeof payload?.roomId === 'string' ? payload.roomId.trim() : '';
      if (!roomId) return;
      const peersMap = roomCallParticipants.get(roomId);
      if (peersMap?.has(user.userId)) {
        peersMap.delete(user.userId);
        io.to(`room:${roomId}`).emit('room:call-peer-left', { roomId, userId: user.userId });
        if (peersMap.size === 0) roomCallParticipants.delete(roomId);
        emitRoomCallPeers(roomId);
      }
      const userRec = onlineUsers.get(user.userId);
      if (userRec && userRec.activeCallId === `roomcall:${roomId}`) {
        userRec.activeCallId = null;
        userRec.status = 'online';
        emitOnlineUsers();
      }
    });

    socket.on('disconnect', () => {
      leaveAllRoomCalls(socket, user.userId);

      const rec = onlineUsers.get(user.userId);
      if (rec) {
        rec.socketIds.delete(socket.id);
        if (rec.socketIds.size === 0) {
          // End any active direct call if user fully disconnected
          if (rec.activeCallId && activeDirectCalls.has(rec.activeCallId)) {
            endDirectCall(rec.activeCallId, 'ended', user.userId);
          }
          onlineUsers.delete(user.userId);
        }
      }
      emitOnlineUsers();
    });
  });

  return {
    io,
    getOnlineUsers: getOnlineUsersList,
    getRoomOnlineCount: (roomId: string) => io.sockets.adapter.rooms.get(`room:${roomId}`)?.size ?? 0,
    getRoomCallParticipantCount: (roomId: string) => roomCallParticipants.get(roomId)?.size ?? 0,
    broadcastRoomCreated: (roomId: string) => {
      const room = chatStore.getRoom(roomId);
      if (!room) return;
      const summary = {
        ...room,
        onlineCount: io.sockets.adapter.rooms.get(`room:${room.id}`)?.size ?? 0,
        messageCount: chatStore.getMessageCount(room.id),
        activeCallParticipants: roomCallParticipants.get(room.id)?.size ?? 0,
      };
      if (room.kind === 'direct' && room.memberIds) {
        for (const memberId of room.memberIds) {
          io.to(`user:${memberId}`).emit('room:created', summary);
        }
      } else {
        io.emit('room:created', summary);
      }
    },
    broadcastMessageDeleted: (roomId: string, messageId: string, deletedAt: string) => {
      io.to(`room:${roomId}`).emit('message:deleted', { roomId, messageId, deletedAt });
    },
  };
}
