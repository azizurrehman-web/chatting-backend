export type RoomKind = 'text' | 'voice' | 'video' | 'direct';
export type MessageKind = 'text' | 'voice' | 'audio' | 'video' | 'system';
export type CallKind = 'audio' | 'video';
export type PresenceStatus = 'online' | 'away' | 'in-call';
export type CallStatus =
  | 'ringing'
  | 'active'
  | 'ended'
  | 'missed'
  | 'rejected'
  | 'cancelled'
  | 'busy';

export interface SessionUser {
  id: string;
  displayName: string;
  avatarColor: string;
}

export interface OnlineUser extends SessionUser {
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

export interface RoomSummary {
  id: string;
  name: string;
  description: string;
  kind: RoomKind;
  createdBy: string;
  createdAt: string;
  memberIds?: string[];
  onlineCount: number;
  messageCount: number;
  activeCallParticipants: number;
  lastMessage?: {
    id: string;
    senderName: string;
    kind: MessageKind;
    text: string;
    createdAt: string;
  };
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

export interface RoomCallPeer {
  socketId: string;
  userId: string;
  displayName: string;
  avatarColor: string;
  kind: CallKind;
  audioMuted: boolean;
  videoEnabled: boolean;
}

export interface IncomingCallState {
  callId: string;
  kind: CallKind;
  fromUser: SessionUser;
  roomId?: string;
}

export interface ActiveCallState {
  mode: 'direct' | 'room';
  callId?: string;
  roomId?: string;
  roomName?: string;
  kind: CallKind;
  phase: 'outgoing' | 'connecting' | 'connected';
  peerUser?: SessionUser;
  startedAt: number;
  audioMuted: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  remoteAudioMuted?: boolean;
  remoteVideoEnabled?: boolean;
}
