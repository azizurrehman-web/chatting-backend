import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  CallLogEntry,
  ChatMessage,
  Room,
  RoomKind,
  StoreSchema,
} from './types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const MAX_MESSAGES_PER_ROOM = 500;
const MAX_CALL_LOGS = 200;

const DEFAULT_ROOMS: Room[] = [
  {
    id: 'general',
    name: 'general',
    description: 'Team-wide text chat, voice notes, and shared audio/video clips',
    kind: 'text',
    createdBy: 'system',
    createdAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
  },
  {
    id: 'voice-lounge',
    name: 'voice-lounge',
    description: 'Drop-in voice channel for quick audio huddles and async memos',
    kind: 'voice',
    createdBy: 'system',
    createdAt: new Date('2026-01-01T00:05:00.000Z').toISOString(),
  },
  {
    id: 'video-room',
    name: 'video-room',
    description: 'Group video conferencing and screen-sharing room',
    kind: 'video',
    createdBy: 'system',
    createdAt: new Date('2026-01-01T00:10:00.000Z').toISOString(),
  },
];

function createEmptyStore(): StoreSchema {
  return {
    rooms: DEFAULT_ROOMS.map((room) => ({ ...room })),
    messages: {
      general: [],
      'voice-lounge': [],
      'video-room': [],
    },
    calls: [],
  };
}

class ChatStore {
  private data: StoreSchema;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.data = this.loadFromDisk();
  }

  private ensureDataDir(): void {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  }

  private loadFromDisk(): StoreSchema {
    this.ensureDataDir();
    if (!fs.existsSync(STORE_PATH)) {
      const initial = createEmptyStore();
      this.writeSync(initial);
      return initial;
    }

    try {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreSchema>;
      const rooms = Array.isArray(parsed.rooms) && parsed.rooms.length > 0
        ? parsed.rooms
        : DEFAULT_ROOMS.map((room) => ({ ...room }));
      const messages = parsed.messages && typeof parsed.messages === 'object'
        ? parsed.messages
        : {};
      for (const room of rooms) {
        if (!Array.isArray(messages[room.id])) {
          messages[room.id] = [];
        }
      }
      const calls = Array.isArray(parsed.calls) ? parsed.calls : [];
      return { rooms, messages, calls };
    } catch {
      return createEmptyStore();
    }
  }

  private writeSync(snapshot: StoreSchema): void {
    this.ensureDataDir();
    const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        this.writeSync(this.data);
      } catch (err) {
        console.error('Failed to persist store:', err);
      }
    }, 250);
  }

  getRooms(): Room[] {
    return this.data.rooms;
  }

  getRoom(roomId: string): Room | undefined {
    return this.data.rooms.find((room) => room.id === roomId);
  }

  slugifyRoomName(name: string): string {
    return name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 40);
  }

  createRoom(input: {
    name: string;
    description?: string;
    kind?: RoomKind;
    createdBy: string;
    memberIds?: string[];
  }): Room {
    const cleanName = input.name.trim().slice(0, 48);
    if (cleanName.length < 2) {
      throw new Error('Room name must be at least 2 characters.');
    }

    const kind: RoomKind =
      input.kind === 'voice' || input.kind === 'video' || input.kind === 'direct'
        ? input.kind
        : 'text';

    const baseId = this.slugifyRoomName(cleanName) || `room-${crypto.randomBytes(3).toString('hex')}`;
    let id = baseId;
    if (this.data.rooms.some((r) => r.id === id)) {
      id = `${baseId}-${crypto.randomBytes(2).toString('hex')}`;
    }

    const room: Room = {
      id,
      name: cleanName,
      description: (input.description ?? '').trim().slice(0, 140),
      kind,
      createdBy: input.createdBy,
      createdAt: new Date().toISOString(),
      memberIds: input.memberIds,
    };

    this.data.rooms.push(room);
    this.data.messages[room.id] = [];
    this.scheduleSave();
    return room;
  }

  getOrCreateDirectRoom(userA: { id: string; name: string }, userB: { id: string; name: string }): Room {
    const pair = [userA.id, userB.id].sort();
    const dmId = `dm_${pair[0]}_${pair[1]}`;
    const existing = this.data.rooms.find((room) => room.id === dmId);
    if (existing) return existing;

    const room: Room = {
      id: dmId,
      name: `${userA.name} & ${userB.name}`,
      description: 'Private direct conversation',
      kind: 'direct',
      createdBy: userA.id,
      createdAt: new Date().toISOString(),
      memberIds: pair,
    };

    this.data.rooms.push(room);
    this.data.messages[room.id] = [];
    this.scheduleSave();
    return room;
  }

  canUserAccessRoom(room: Room, userId: string): boolean {
    if (room.kind !== 'direct') return true;
    return Array.isArray(room.memberIds) && room.memberIds.includes(userId);
  }

  getMessages(roomId: string, options?: { limit?: number; before?: string }): ChatMessage[] {
    const list = this.data.messages[roomId] ?? [];
    const limit = Math.min(Math.max(options?.limit ?? 80, 1), 200);
    if (!options?.before) {
      return list.slice(-limit);
    }
    const idx = list.findIndex((m) => m.id === options.before);
    if (idx === -1) {
      return list.slice(-limit);
    }
    return list.slice(Math.max(0, idx - limit), idx);
  }

  getMessageCount(roomId: string): number {
    return (this.data.messages[roomId] ?? []).length;
  }

  getLastMessage(roomId: string): ChatMessage | undefined {
    const list = this.data.messages[roomId];
    if (!list || list.length === 0) return undefined;
    return list[list.length - 1];
  }

  findMessageByNonce(roomId: string, clientNonce: string): ChatMessage | undefined {
    const list = this.data.messages[roomId];
    if (!list) return undefined;
    return list.find((m) => m.clientNonce === clientNonce);
  }

  addMessage(message: ChatMessage): { message: ChatMessage; duplicate: boolean } {
    if (!Array.isArray(this.data.messages[message.roomId])) {
      this.data.messages[message.roomId] = [];
    }
    const list = this.data.messages[message.roomId];

    // Idempotency guard against reconnect retries / duplicate emits
    if (message.clientNonce) {
      const existing = list.find((m) => m.clientNonce === message.clientNonce && m.senderId === message.senderId);
      if (existing) {
        return { message: existing, duplicate: true };
      }
    }
    const existingById = list.find((m) => m.id === message.id);
    if (existingById) {
      return { message: existingById, duplicate: true };
    }

    list.push(message);
    if (list.length > MAX_MESSAGES_PER_ROOM) {
      this.data.messages[message.roomId] = list.slice(-MAX_MESSAGES_PER_ROOM);
    }
    this.scheduleSave();
    return { message, duplicate: false };
  }

  editMessage(roomId: string, messageId: string, userId: string, newText: string): ChatMessage | null {
    const list = this.data.messages[roomId];
    if (!list) return null;
    const msg = list.find((m) => m.id === messageId);
    if (!msg || msg.deletedAt || msg.senderId !== userId || msg.kind !== 'text') {
      return null;
    }
    msg.text = newText;
    msg.editedAt = new Date().toISOString();
    this.scheduleSave();
    return msg;
  }

  deleteMessage(roomId: string, messageId: string, userId: string): ChatMessage | null {
    const list = this.data.messages[roomId];
    if (!list) return null;
    const msg = list.find((m) => m.id === messageId);
    if (!msg || msg.senderId !== userId) {
      return null;
    }
    msg.text = '';
    msg.media = undefined;
    msg.deletedAt = new Date().toISOString();
    this.scheduleSave();
    return msg;
  }

  toggleReaction(roomId: string, messageId: string, userId: string, emoji: string): ChatMessage | null {
    const list = this.data.messages[roomId];
    if (!list) return null;
    const msg = list.find((m) => m.id === messageId);
    if (!msg || msg.deletedAt) return null;

    const cleanEmoji = emoji.trim().slice(0, 8);
    if (!cleanEmoji) return null;

    const existing = msg.reactions.find((r) => r.emoji === cleanEmoji);
    if (existing) {
      if (existing.userIds.includes(userId)) {
        existing.userIds = existing.userIds.filter((id) => id !== userId);
        if (existing.userIds.length === 0) {
          msg.reactions = msg.reactions.filter((r) => r.emoji !== cleanEmoji);
        }
      } else {
        existing.userIds.push(userId);
      }
    } else {
      msg.reactions.push({ emoji: cleanEmoji, userIds: [userId] });
    }

    this.scheduleSave();
    return msg;
  }

  markRead(roomId: string, userId: string, messageIds: string[]): string[] {
    const list = this.data.messages[roomId];
    if (!list || messageIds.length === 0) return [];
    const targetSet = new Set(messageIds);
    const updated: string[] = [];

    for (const msg of list) {
      if (targetSet.has(msg.id) && !msg.readBy.includes(userId)) {
        msg.readBy.push(userId);
        updated.push(msg.id);
      }
    }
    if (updated.length > 0) {
      this.scheduleSave();
    }
    return updated;
  }

  getCallLogs(limit = 100): CallLogEntry[] {
    return this.data.calls.slice(0, Math.min(Math.max(limit, 1), MAX_CALL_LOGS));
  }

  addCallLog(entry: CallLogEntry): CallLogEntry {
    this.data.calls.unshift(entry);
    if (this.data.calls.length > MAX_CALL_LOGS) {
      this.data.calls = this.data.calls.slice(0, MAX_CALL_LOGS);
    }
    this.scheduleSave();
    return entry;
  }

  updateCallLog(callId: string, patch: Partial<CallLogEntry>): CallLogEntry | null {
    const entry = this.data.calls.find((c) => c.id === callId);
    if (!entry) return null;
    Object.assign(entry, patch);
    this.scheduleSave();
    return entry;
  }
}

export const chatStore = new ChatStore();
