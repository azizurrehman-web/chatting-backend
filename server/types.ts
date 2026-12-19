export type RoomKind = 'text' | 'voice' | 'video' | 'direct';

export type MessageKind = 'text' | 'voice' | 'audio' | 'video' | 'system';

export type CallKind = 'audio' | 'video';

export type CallStatus =
  | 'ringing'
  | 'active'
  | 'ended'
  | 'missed'
  | 'rejected'
  | 'cancelled'
  | 'busy';

export type PresenceStatus = 'online' | 'away' | 'in-call';

export interface SessionPayload {
  userId: string;
  displayName: string;
  avatarColor: string;
  iat: number;
  exp: number;
}

export interface PublicUser {
  id: string;
  displayName: string;
  avatarColor: string;
  status: PresenceStatus;
  activeCallId: string | null;
  connectedAt: string;
}

export interface MediaAttachment {
  id: string;
  filename: string;
  originalName: string;
  url: string;
  mimeType: string;
  size: number;
  kind: 'voice' | 'audio' | 'video';
  durationSec?: number;
  waveform?: number[];
}

export interface ChatReaction {
  emoji: string;
  userIds: string[];
}

export interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  kind: MessageKind;
  text: string;
  media?: MediaAttachment;
  replyToId?: string;
  reactions: ChatReaction[];
  readBy: string[];
  editedAt?: string;
  deletedAt?: string;
  clientNonce?: string;
  createdAt: string;
}

export interface Room {
  id: string;
  name: string;
  description: string;
  kind: RoomKind;
  createdBy: string;
  createdAt: string;
  memberIds?: string[];
}

export interface RoomSummary extends Room {
  onlineCount: number;
  messageCount: number;
  lastMessage?: {
    id: string;
    senderName: string;
    kind: MessageKind;
    text: string;
    createdAt: string;
  };
  activeCallParticipants: number;
}

export interface CallLogEntry {
  id: string;
  kind: CallKind;
  mode: 'direct' | 'room';
  roomId?: string;
  roomName?: string;
  callerId: string;
  callerName: string;
  targetUserId?: string;
  targetUserName?: string;
  status: CallStatus;
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
  durationSec: number;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface StoreSchema {
  rooms: Room[];
  messages: Record<string, ChatMessage[]>;
  calls: CallLogEntry[];
}
