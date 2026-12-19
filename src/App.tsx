import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  Hash,
  Volume2,
  Video,
  MessageSquare,
  Phone,
  Mic,
  Square,
  Send,
  Plus,
  Paperclip,
  Trash2,
  Pencil,
  Check,
  X,
  Menu,
  LogOut,
  FileAudio,
  Film,
  Smile,
  CheckCheck,
} from 'lucide-react';
import type {
  ActiveCallState,
  CallKind,
  CallLogEntry,
  ChatMessage,
  IncomingCallState,
  OnlineUser,
  RoomCallPeer,
  RoomKind,
  RoomSummary,
  SessionUser,
} from './types.ts';
import {
  createSession,
  fetchCallLogs,
  fetchIceServers,
  uploadMediaFile,
} from './lib/api.ts';
import {
  downsampleWaveform,
  extensionForMime,
  formatBytes,
  formatDuration,
  formatTimestamp,
  getInitials,
  pickSupportedAudioMime,
} from './lib/media.ts';
import { JoinModal } from './components/JoinModal.tsx';
import { NewRoomModal } from './components/NewRoomModal.tsx';
import { AudioMessagePlayer } from './components/AudioMessagePlayer.tsx';
import { VideoRecorderModal } from './components/VideoRecorderModal.tsx';
import { CallOverlay } from './components/CallOverlay.tsx';
import { CallsHistoryView } from './components/CallsHistoryView.tsx';
import { IntegrationDocsView } from './components/IntegrationDocsView.tsx';

type NavTab = 'chat' | 'calls' | 'docs';

const QUICK_REACTIONS = ['👍', '❤️', '🔥', '👏', '😂'];

function roomDisplayLabel(room: RoomSummary, currentUserId: string): string {
  if (room.kind !== 'direct') return room.name;
  const parts = room.name.split(' & ');
  if (parts.length !== 2) return room.name;
  if (room.memberIds && room.memberIds.length === 2) {
    // fallback cleanly if caller name equals one side
    return room.name;
  }
  return currentUserId ? room.name : room.name;
}

export default function App() {
  // Session & navigation (token strictly in JS memory, never localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('chat');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Realtime chat state
  const [connectionState, setConnectionState] = useState<'disconnected' | 'connecting' | 'connected'>(
    'disconnected'
  );
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string>('general');
  const [onlineUsers, setOnlineUsers] = useState<OnlineUser[]>([]);
  const [messagesByRoom, setMessagesByRoom] = useState<Record<string, ChatMessage[]>>({});
  const [typingByRoom, setTypingByRoom] = useState<Record<string, Record<string, string>>>({});
  const [roomCallPeersByRoom, setRoomCallPeersByRoom] = useState<Record<string, RoomCallPeer[]>>({});
  const [callLogs, setCallLogs] = useState<CallLogEntry[]>([]);
  const [callsLoading, setCallsLoading] = useState(false);

  // Composer & upload state
  const [draft, setDraft] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [reactPickerMsgId, setReactPickerMsgId] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadLabel, setUploadLabel] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [showNewRoomModal, setShowNewRoomModal] = useState(false);
  const [showVideoRecorder, setShowVideoRecorder] = useState(false);

  // Voice note recording state
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceElapsedSec, setVoiceElapsedSec] = useState(0);
  const [liveWaveBars, setLiveWaveBars] = useState<number[]>(Array.from({ length: 20 }, () => 0.2));

  // WebRTC call state
  const [incomingCall, setIncomingCall] = useState<IncomingCallState | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});

  // Refs
  const socketRef = useRef<Socket | null>(null);
  const activeRoomIdRef = useRef<string>(activeRoomId);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const audioFileInputRef = useRef<HTMLInputElement | null>(null);
  const videoFileInputRef = useRef<HTMLInputElement | null>(null);

  // Voice recorder refs
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceSamplesRef = useRef<number[]>([]);
  const voiceAudioCtxRef = useRef<AudioContext | null>(null);
  const voiceTimerRef = useRef<number | null>(null);
  const voiceRafRef = useRef<number | null>(null);
  const voiceStartRef = useRef<number>(0);
  const voiceCancelFlagRef = useRef<boolean>(false);

  // WebRTC refs
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  const activeCallRef = useRef<ActiveCallState | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>([
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ]);

  activeRoomIdRef.current = activeRoomId;
  activeCallRef.current = activeCall;
  localStreamRef.current = localStream;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const currentRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) ?? rooms[0] ?? null,
    [rooms, activeRoomId]
  );

  const currentMessages = useMemo(
    () => messagesByRoom[activeRoomId] ?? [],
    [messagesByRoom, activeRoomId]
  );

  const currentTypingNames = useMemo(() => {
    const map = typingByRoom[activeRoomId];
    if (!map) return [];
    return Object.entries(map)
      .filter(([uid]) => uid !== user?.id)
      .map(([, name]) => name);
  }, [typingByRoom, activeRoomId, user?.id]);

  const currentRoomCallPeers = useMemo(
    () => roomCallPeersByRoom[activeRoomId] ?? [],
    [roomCallPeersByRoom, activeRoomId]
  );

  const activeCallRoomPeers = useMemo(() => {
    if (activeCall?.mode === 'room' && activeCall.roomId) {
      return roomCallPeersByRoom[activeCall.roomId] ?? [];
    }
    return [];
  }, [activeCall, roomCallPeersByRoom]);

  // Auto-scroll on new messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [currentMessages.length, activeRoomId]);

  // Load ICE servers on boot
  useEffect(() => {
    fetchIceServers().then((servers) => {
      iceServersRef.current = servers;
    });
  }, []);

  // Refresh call logs when switching to Calls tab
  const loadCallLogs = useCallback(async () => {
    if (!token) return;
    setCallsLoading(true);
    try {
      const list = await fetchCallLogs(token);
      setCallLogs(list);
    } catch {
      // keep existing list
    } finally {
      setCallsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (activeTab === 'calls' && token) {
      void loadCallLogs();
    }
  }, [activeTab, token, loadCallLogs]);

  // ===========================================================================
  // WebRTC PeerConnection Helpers
  // ===========================================================================
  const cleanupAllPeersAndMedia = useCallback(() => {
    for (const pc of peerConnectionsRef.current.values()) {
      try {
        pc.onicecandidate = null;
        pc.ontrack = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch {
        // ignore close errors
      }
    }
    peerConnectionsRef.current.clear();
    pendingIceRef.current.clear();

    if (screenTrackRef.current) {
      screenTrackRef.current.stop();
      screenTrackRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    setLocalStream(null);
    setRemoteStreams({});
    setActiveCall(null);
  }, []);

  const acquireUserMedia = useCallback(async (wantVideo: boolean): Promise<MediaStream> => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: wantVideo
        ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }
        : false,
    });
    localStreamRef.current = stream;
    setLocalStream(stream);
    return stream;
  }, []);

  const getOrCreatePeerConnection = useCallback(
    (targetUserId: string, context: { callId?: string; roomId?: string }): RTCPeerConnection => {
      const existing = peerConnectionsRef.current.get(targetUserId);
      if (existing) return existing;

      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      peerConnectionsRef.current.set(targetUserId, pc);

      const stream = localStreamRef.current;
      if (stream) {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      }

      pc.onicecandidate = (event) => {
        if (event.candidate && socketRef.current) {
          socketRef.current.emit('webrtc:ice-candidate', {
            callId: context.callId,
            roomId: context.roomId,
            targetUserId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (event) => {
        const [remoteStream] = event.streams;
        if (remoteStream) {
          setRemoteStreams((prev) => ({ ...prev, [targetUserId]: remoteStream }));
        } else {
          setRemoteStreams((prev) => {
            const current = prev[targetUserId] ?? new MediaStream();
            current.addTrack(event.track);
            return { ...prev, [targetUserId]: new MediaStream(current.getTracks()) };
          });
        }
        setActiveCall((prev) =>
          prev && prev.phase !== 'connected'
            ? { ...prev, phase: 'connected', startedAt: Date.now() }
            : prev
        );
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          setActiveCall((prev) =>
            prev && prev.phase !== 'connected'
              ? { ...prev, phase: 'connected', startedAt: Date.now() }
              : prev
          );
        }
      };

      return pc;
    },
    []
  );

  const flushPendingIce = useCallback(async (targetUserId: string, pc: RTCPeerConnection) => {
    const queued = pendingIceRef.current.get(targetUserId);
    if (!queued || queued.length === 0) return;
    pendingIceRef.current.delete(targetUserId);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // ignore stale ICE candidates
      }
    }
  }, []);

  // ===========================================================================
  // Socket.io Lifecycle & Event Handlers
  // ===========================================================================
  const joinRoomOnSocket = useCallback((roomId: string) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) return;
    socket.emit(
      'room:join',
      { roomId },
      (ack: { ok: boolean; error?: string; messages?: ChatMessage[]; callPeers?: RoomCallPeer[] }) => {
        if (ack?.ok) {
          if (Array.isArray(ack.messages)) {
            setMessagesByRoom((prev) => ({ ...prev, [roomId]: ack.messages! }));
          }
          if (Array.isArray(ack.callPeers)) {
            setRoomCallPeersByRoom((prev) => ({ ...prev, [roomId]: ack.callPeers! }));
          }
        }
      }
    );
  }, []);

  useEffect(() => {
    if (!token || !user) return;

    setConnectionState('connecting');
    const socket = io({
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnectionState('connected');
    });

    socket.on('disconnect', () => {
      setConnectionState('disconnected');
    });

    socket.on('connect_error', (err) => {
      setConnectionState('disconnected');
      showToast(err.message || 'Socket connection failed.');
    });

    socket.on(
      'session:ready',
      (payload: { user: OnlineUser; rooms: RoomSummary[]; onlineUsers: OnlineUser[] }) => {
        setRooms(payload.rooms);
        setOnlineUsers(payload.onlineUsers);
        const preferred =
          payload.rooms.find((r) => r.id === activeRoomIdRef.current)?.id ??
          payload.rooms[0]?.id ??
          'general';
        setActiveRoomId(preferred);
        joinRoomOnSocket(preferred);
      }
    );

    socket.on('users:online', (list: OnlineUser[]) => {
      setOnlineUsers(list);
    });

    socket.on('room:created', (room: RoomSummary) => {
      setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [...prev, room]));
    });

    socket.on('room:presence', (payload: { roomId: string; onlineCount: number }) => {
      setRooms((prev) =>
        prev.map((r) => (r.id === payload.roomId ? { ...r, onlineCount: payload.onlineCount } : r))
      );
    });

    socket.on('room:call-count', (payload: { roomId: string; count: number }) => {
      setRooms((prev) =>
        prev.map((r) =>
          r.id === payload.roomId ? { ...r, activeCallParticipants: payload.count } : r
        )
      );
    });

    socket.on('room:call-peers', (payload: { roomId: string; peers: RoomCallPeer[] }) => {
      setRoomCallPeersByRoom((prev) => ({ ...prev, [payload.roomId]: payload.peers }));
    });

    socket.on('room:call-peer-joined', async (payload: { roomId: string; peer: RoomCallPeer }) => {
      const currentCall = activeCallRef.current;
      if (
        !currentCall ||
        currentCall.mode !== 'room' ||
        currentCall.roomId !== payload.roomId ||
        payload.peer.userId === user.id
      ) {
        return;
      }
      const pc = getOrCreatePeerConnection(payload.peer.userId, { roomId: payload.roomId });
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit('webrtc:offer', {
          roomId: payload.roomId,
          targetUserId: payload.peer.userId,
          sdp: offer,
        });
      } catch {
        showToast('Could not establish WebRTC connection with new participant.');
      }
    });

    socket.on('room:call-peer-left', (payload: { roomId: string; userId: string }) => {
      const pc = peerConnectionsRef.current.get(payload.userId);
      if (pc) {
        pc.close();
        peerConnectionsRef.current.delete(payload.userId);
      }
      setRemoteStreams((prev) => {
        if (!(payload.userId in prev)) return prev;
        const next = { ...prev };
        delete next[payload.userId];
        return next;
      });
    });

    // Idempotent message events
    socket.on('message:created', (msg: ChatMessage) => {
      setMessagesByRoom((prev) => {
        const list = prev[msg.roomId] ?? [];
        if (list.some((m) => m.id === msg.id)) return prev;
        return { ...prev, [msg.roomId]: [...list, msg] };
      });
      setRooms((prev) =>
        prev.map((r) =>
          r.id === msg.roomId
            ? {
                ...r,
                messageCount: r.messageCount + 1,
                lastMessage: {
                  id: msg.id,
                  senderName: msg.senderName,
                  kind: msg.kind,
                  text: msg.text,
                  createdAt: msg.createdAt,
                },
              }
            : r
        )
      );
      if (msg.roomId === activeRoomIdRef.current && msg.senderId !== user.id) {
        socket.emit('message:read', { roomId: msg.roomId, messageIds: [msg.id] });
      }
    });

    socket.on('message:updated', (msg: ChatMessage) => {
      setMessagesByRoom((prev) => {
        const list = prev[msg.roomId] ?? [];
        return { ...prev, [msg.roomId]: list.map((m) => (m.id === msg.id ? msg : m)) };
      });
    });

    socket.on(
      'message:deleted',
      (payload: { roomId: string; messageId: string; deletedAt: string }) => {
        setMessagesByRoom((prev) => {
          const list = prev[payload.roomId] ?? [];
          return {
            ...prev,
            [payload.roomId]: list.map((m) =>
              m.id === payload.messageId
                ? { ...m, text: '', media: undefined, deletedAt: payload.deletedAt }
                : m
            ),
          };
        });
      }
    );

    socket.on(
      'message:read-receipt',
      (payload: { roomId: string; userId: string; messageIds: string[] }) => {
        const setIds = new Set(payload.messageIds);
        setMessagesByRoom((prev) => {
          const list = prev[payload.roomId] ?? [];
          return {
            ...prev,
            [payload.roomId]: list.map((m) =>
              setIds.has(m.id) && !m.readBy.includes(payload.userId)
                ? { ...m, readBy: [...m.readBy, payload.userId] }
                : m
            ),
          };
        });
      }
    );

    socket.on(
      'typing:update',
      (payload: { roomId: string; userId: string; displayName: string; isTyping: boolean }) => {
        setTypingByRoom((prev) => {
          const roomMap = { ...(prev[payload.roomId] ?? {}) };
          if (payload.isTyping) {
            roomMap[payload.userId] = payload.displayName;
          } else {
            delete roomMap[payload.userId];
          }
          return { ...prev, [payload.roomId]: roomMap };
        });
      }
    );

    // 1-on-1 Call Signaling Listeners
    socket.on('call:incoming', (payload: IncomingCallState) => {
      if (activeCallRef.current) {
        socket.emit('call:reject', { callId: payload.callId });
        return;
      }
      setIncomingCall(payload);
      socket.emit('call:ringing', { callId: payload.callId });
    });

    socket.on(
      'call:accepted',
      async (payload: { callId: string; kind: CallKind; acceptedBy: SessionUser }) => {
        const current = activeCallRef.current;
        if (!current || current.callId !== payload.callId) return;

        setActiveCall((prev) => (prev ? { ...prev, phase: 'connecting' } : prev));
        const pc = getOrCreatePeerConnection(payload.acceptedBy.id, { callId: payload.callId });
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socket.emit('webrtc:offer', {
            callId: payload.callId,
            targetUserId: payload.acceptedBy.id,
            sdp: offer,
          });
        } catch {
          showToast('Failed to negotiate call audio/video.');
        }
      }
    );

    socket.on(
      'call:media-state',
      (payload: {
        callId: string;
        userId: string;
        audioMuted: boolean;
        videoEnabled: boolean;
        screenSharing: boolean;
      }) => {
        setActiveCall((prev) =>
          prev && prev.callId === payload.callId
            ? {
                ...prev,
                remoteAudioMuted: payload.audioMuted,
                remoteVideoEnabled: payload.videoEnabled || payload.screenSharing,
              }
            : prev
        );
      }
    );

    socket.on('call:ended', (payload: { callId: string; status: string }) => {
      setIncomingCall((prev) => (prev?.callId === payload.callId ? null : prev));
      if (activeCallRef.current?.callId === payload.callId) {
        cleanupAllPeersAndMedia();
        const label =
          payload.status === 'rejected'
            ? 'Call declined.'
            : payload.status === 'cancelled'
              ? 'Call cancelled.'
              : 'Call ended.';
        showToast(label);
      }
    });

    socket.on('call:busy', (payload: { displayName: string }) => {
      showToast(`${payload.displayName} is on another call.`);
    });

    // WebRTC SDP / ICE handlers
    socket.on(
      'webrtc:offer',
      async (payload: {
        callId?: string;
        roomId?: string;
        fromUserId: string;
        sdp: RTCSessionDescriptionInit;
      }) => {
        const pc = getOrCreatePeerConnection(payload.fromUserId, {
          callId: payload.callId,
          roomId: payload.roomId,
        });
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          await flushPendingIce(payload.fromUserId, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('webrtc:answer', {
            callId: payload.callId,
            roomId: payload.roomId,
            targetUserId: payload.fromUserId,
            sdp: answer,
          });
        } catch {
          showToast('Error handling incoming WebRTC offer.');
        }
      }
    );

    socket.on(
      'webrtc:answer',
      async (payload: {
        callId?: string;
        roomId?: string;
        fromUserId: string;
        sdp: RTCSessionDescriptionInit;
      }) => {
        const pc = peerConnectionsRef.current.get(payload.fromUserId);
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          await flushPendingIce(payload.fromUserId, pc);
        } catch {
          // ignore duplicate answer
        }
      }
    );

    socket.on(
      'webrtc:ice-candidate',
      async (payload: { fromUserId: string; candidate: RTCIceCandidateInit }) => {
        const pc = peerConnectionsRef.current.get(payload.fromUserId);
        if (pc && pc.remoteDescription) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
          } catch {
            // ignore stale candidate
          }
        } else {
          const existing = pendingIceRef.current.get(payload.fromUserId) ?? [];
          existing.push(payload.candidate);
          pendingIceRef.current.set(payload.fromUserId, existing);
        }
      }
    );

    return () => {
      cleanupAllPeersAndMedia();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [token, user, joinRoomOnSocket, getOrCreatePeerConnection, flushPendingIce, cleanupAllPeersAndMedia, showToast]);

  // ===========================================================================
  // Session Handlers
  // ===========================================================================
  const handleJoinWorkspace = async (displayName: string) => {
    setJoinLoading(true);
    setJoinError(null);
    try {
      const session = await createSession(displayName);
      setToken(session.token);
      setUser(session.user);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : 'Unable to start session.');
    } finally {
      setJoinLoading(false);
    }
  };

  const handleLeaveWorkspace = () => {
    cleanupAllPeersAndMedia();
    socketRef.current?.disconnect();
    setToken(null);
    setUser(null);
    setRooms([]);
    setOnlineUsers([]);
    setMessagesByRoom({});
    setIncomingCall(null);
    setConnectionState('disconnected');
  };

  // ===========================================================================
  // Room & Message Actions
  // ===========================================================================
  const handleSelectRoom = (roomId: string) => {
    setActiveRoomId(roomId);
    setActiveTab('chat');
    setMobileSidebarOpen(false);
    joinRoomOnSocket(roomId);
  };

  const handleCreateRoom = async (input: { name: string; description: string; kind: RoomKind }) => {
    const socket = socketRef.current;
    if (!socket) throw new Error('Not connected.');
    await new Promise<void>((resolve, reject) => {
      socket.emit('room:create', input, (ack: { ok: boolean; error?: string; room?: RoomSummary }) => {
        if (ack?.ok && ack.room) {
          setRooms((prev) => (prev.some((r) => r.id === ack.room!.id) ? prev : [...prev, ack.room!]));
          setActiveRoomId(ack.room.id);
          setActiveTab('chat');
          joinRoomOnSocket(ack.room.id);
          resolve();
        } else {
          reject(new Error(ack?.error || 'Could not create room.'));
        }
      });
    });
  };

  const handleOpenDirectChat = (target: OnlineUser) => {
    const socket = socketRef.current;
    if (!socket || target.id === user?.id) return;
    socket.emit(
      'room:dm',
      { targetUserId: target.id, targetDisplayName: target.displayName },
      (ack: { ok: boolean; error?: string; room?: RoomSummary }) => {
        if (ack?.ok && ack.room) {
          setRooms((prev) => (prev.some((r) => r.id === ack.room!.id) ? prev : [...prev, ack.room!]));
          setActiveRoomId(ack.room.id);
          setActiveTab('chat');
          setMobileSidebarOpen(false);
          joinRoomOnSocket(ack.room.id);
        } else {
          showToast(ack?.error || 'Unable to open direct chat.');
        }
      }
    );
  };

  const handleSendText = (e?: FormEvent) => {
    if (e) e.preventDefault();
    const socket = socketRef.current;
    const text = draft.trim();
    if (!socket || !text) return;

    const clientNonce = `n_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setDraft('');
    socket.emit('typing:stop', { roomId: activeRoomId });
    socket.emit(
      'message:send',
      { roomId: activeRoomId, kind: 'text', text, clientNonce },
      (ack: { ok: boolean; error?: string }) => {
        if (!ack?.ok) showToast(ack?.error || 'Message failed to send.');
      }
    );
  };

  const handleDraftChange = (value: string) => {
    setDraft(value);
    const socket = socketRef.current;
    if (!socket) return;
    if (value.trim().length > 0) {
      socket.emit('typing:start', { roomId: activeRoomId });
      if (typingTimeoutRef.current !== null) window.clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = window.setTimeout(() => {
        socket.emit('typing:stop', { roomId: activeRoomId });
      }, 2200);
    } else {
      socket.emit('typing:stop', { roomId: activeRoomId });
    }
  };

  const handleSaveEdit = (messageId: string) => {
    const socket = socketRef.current;
    const text = editDraft.trim();
    if (!socket || !text) return;
    socket.emit(
      'message:edit',
      { roomId: activeRoomId, messageId, text },
      (ack: { ok: boolean; error?: string }) => {
        if (ack?.ok) {
          setEditingMsgId(null);
          setEditDraft('');
        } else {
          showToast(ack?.error || 'Could not edit message.');
        }
      }
    );
  };

  const handleDeleteMessage = (messageId: string) => {
    const socket = socketRef.current;
    if (!socket) return;
    socket.emit(
      'message:delete',
      { roomId: activeRoomId, messageId },
      (ack: { ok: boolean; error?: string }) => {
        if (!ack?.ok) showToast(ack?.error || 'Could not delete message.');
      }
    );
  };

  const handleReact = (messageId: string, emoji: string) => {
    socketRef.current?.emit('message:react', { roomId: activeRoomId, messageId, emoji });
    setReactPickerMsgId(null);
  };

  // ===========================================================================
  // Media Uploads & Voice / Video Recording
  // ===========================================================================
  const uploadAndSendMedia = useCallback(
    async (params: {
      file: File | Blob;
      filename: string;
      kind: 'voice' | 'audio' | 'video';
      durationSec?: number;
      waveform?: number[];
      caption?: string;
    }) => {
      if (!token || !socketRef.current) return;
      setUploadProgress(0);
      setUploadLabel(
        params.kind === 'voice'
          ? 'Uploading voice note…'
          : params.kind === 'video'
            ? 'Uploading video clip…'
            : 'Uploading audio file…'
      );
      try {
        const media = await uploadMediaFile({
          token,
          file: params.file,
          filename: params.filename,
          kind: params.kind,
          durationSec: params.durationSec,
          waveform: params.waveform,
          onProgress: setUploadProgress,
        });
        socketRef.current.emit('message:send', {
          roomId: activeRoomIdRef.current,
          kind: params.kind,
          text: params.caption ?? '',
          media,
          clientNonce: `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Media upload failed.');
      } finally {
        setUploadProgress(null);
        setUploadLabel(null);
      }
    },
    [token, showToast]
  );

  const handleFilePick = async (file: File | undefined, kind: 'audio' | 'video') => {
    if (!file) return;
    await uploadAndSendMedia({
      file,
      filename: file.name,
      kind,
    });
  };

  const cleanupVoiceRecorder = useCallback(() => {
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    if (voiceRafRef.current !== null) {
      cancelAnimationFrame(voiceRafRef.current);
      voiceRafRef.current = null;
    }
    if (voiceAudioCtxRef.current) {
      void voiceAudioCtxRef.current.close().catch(() => {});
      voiceAudioCtxRef.current = null;
    }
    if (voiceStreamRef.current) {
      voiceStreamRef.current.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    }
    setIsRecordingVoice(false);
    setVoiceElapsedSec(0);
  }, []);

  const startVoiceRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];
      voiceSamplesRef.current = [];
      voiceCancelFlagRef.current = false;

      // Live audio waveform analysis
      const audioCtx = new AudioContext();
      voiceAudioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const sampleLoop = () => {
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
        const normalized = Math.max(0.12, Math.min(1, sum / (dataArray.length * 180)));
        voiceSamplesRef.current.push(normalized);
        setLiveWaveBars((prev) => [...prev.slice(1), normalized]);
        voiceRafRef.current = requestAnimationFrame(sampleLoop);
      };
      sampleLoop();

      const chosenMime = pickSupportedAudioMime();
      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          voiceChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const cancelled = voiceCancelFlagRef.current;
        const durationSec = Math.max(0.5, (Date.now() - voiceStartRef.current) / 1000);
        const finalMime = recorder.mimeType || chosenMime || 'audio/webm';
        const waveform = downsampleWaveform(voiceSamplesRef.current, 28);
        const blob = new Blob(voiceChunksRef.current, { type: finalMime });
        cleanupVoiceRecorder();

        if (!cancelled && blob.size > 0) {
          const ext = extensionForMime(finalMime, 'webm');
          void uploadAndSendMedia({
            file: blob,
            filename: `voice-note-${Date.now()}.${ext}`,
            kind: 'voice',
            durationSec,
            waveform,
          });
        }
      };

      voiceRecorderRef.current = recorder;
      voiceStartRef.current = Date.now();
      recorder.start(150);
      setIsRecordingVoice(true);
      setVoiceElapsedSec(0);
      voiceTimerRef.current = window.setInterval(() => {
        setVoiceElapsedSec((Date.now() - voiceStartRef.current) / 1000);
      }, 200);
    } catch {
      cleanupVoiceRecorder();
      showToast('Microphone access was denied. Enable mic permission to record voice notes.');
    }
  };

  const stopVoiceRecording = (cancel: boolean) => {
    voiceCancelFlagRef.current = cancel;
    const rec = voiceRecorderRef.current;
    if (rec && rec.state === 'recording') {
      rec.stop();
    } else {
      cleanupVoiceRecorder();
    }
  };

  // ===========================================================================
  // Audio / Video Call Actions
  // ===========================================================================
  const startDirectCall = async (target: OnlineUser, kind: CallKind) => {
    const socket = socketRef.current;
    if (!socket || target.id === user?.id) return;
    if (activeCallRef.current) {
      showToast('End your current call before starting a new one.');
      return;
    }

    try {
      await acquireUserMedia(kind === 'video');
    } catch {
      showToast(
        kind === 'video'
          ? 'Camera or microphone permission is required for video calls.'
          : 'Microphone permission is required for audio calls.'
      );
      return;
    }

    socket.emit(
      'call:invite',
      { targetUserId: target.id, kind, roomId: activeRoomId },
      (ack: { ok: boolean; error?: string; callId?: string }) => {
        if (!ack?.ok || !ack.callId) {
          cleanupAllPeersAndMedia();
          showToast(ack?.error || 'Could not start call.');
          return;
        }
        setActiveCall({
          mode: 'direct',
          callId: ack.callId,
          kind,
          phase: 'outgoing',
          peerUser: target,
          startedAt: Date.now(),
          audioMuted: false,
          videoEnabled: kind === 'video',
          screenSharing: false,
        });
      }
    );
  };

  const acceptIncomingCall = async (asVideo: boolean) => {
    const socket = socketRef.current;
    const call = incomingCall;
    if (!socket || !call) return;

    try {
      await acquireUserMedia(asVideo);
    } catch {
      showToast('Could not access microphone/camera to answer the call.');
      socket.emit('call:reject', { callId: call.callId });
      setIncomingCall(null);
      return;
    }

    setIncomingCall(null);
    setActiveCall({
      mode: 'direct',
      callId: call.callId,
      kind: asVideo ? 'video' : 'audio',
      phase: 'connecting',
      peerUser: call.fromUser,
      startedAt: Date.now(),
      audioMuted: false,
      videoEnabled: asVideo,
      screenSharing: false,
    });

    socket.emit('call:accept', { callId: call.callId, kind: asVideo ? 'video' : 'audio' });
  };

  const rejectIncomingCall = () => {
    if (!incomingCall) return;
    socketRef.current?.emit('call:reject', { callId: incomingCall.callId });
    setIncomingCall(null);
  };

  const joinRoomCall = async (roomId: string, roomName: string, kind: CallKind) => {
    const socket = socketRef.current;
    if (!socket) return;
    if (activeCallRef.current) {
      showToast('End your current call before joining a room call.');
      return;
    }

    try {
      await acquireUserMedia(kind === 'video');
    } catch {
      showToast('Microphone/camera permission is required to join the call.');
      return;
    }

    setActiveCall({
      mode: 'room',
      roomId,
      roomName,
      kind,
      phase: 'connected',
      startedAt: Date.now(),
      audioMuted: false,
      videoEnabled: kind === 'video',
      screenSharing: false,
    });

    socket.emit('room:call-join', { roomId, kind }, (ack: { ok: boolean; error?: string }) => {
      if (!ack?.ok) {
        cleanupAllPeersAndMedia();
        showToast(ack?.error || 'Could not join room call.');
      }
    });
  };

  const emitMediaState = (audioMuted: boolean, videoEnabled: boolean, screenSharing: boolean) => {
    const call = activeCallRef.current;
    if (!call || !socketRef.current) return;
    socketRef.current.emit('call:media-state', {
      callId: call.callId,
      roomId: call.roomId,
      audioMuted,
      videoEnabled,
      screenSharing,
    });
  };

  const handleToggleAudio = () => {
    const stream = localStreamRef.current;
    if (!stream || !activeCall) return;
    const nextMuted = !activeCall.audioMuted;
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setActiveCall((prev) => (prev ? { ...prev, audioMuted: nextMuted } : prev));
    emitMediaState(nextMuted, activeCall.videoEnabled, activeCall.screenSharing);
  };

  const handleToggleVideo = async () => {
    const call = activeCallRef.current;
    if (!call) return;

    const stream = localStreamRef.current;
    if (!stream) return;

    const existingVideoTracks = stream.getVideoTracks();
    if (existingVideoTracks.length === 0) {
      // Upgrade audio call to video dynamically
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({ video: true });
        const [videoTrack] = camStream.getVideoTracks();
        if (videoTrack) {
          stream.addTrack(videoTrack);
          for (const pc of peerConnectionsRef.current.values()) {
            const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
            if (sender) {
              await sender.replaceTrack(videoTrack);
            } else {
              pc.addTrack(videoTrack, stream);
            }
          }
          setLocalStream(new MediaStream(stream.getTracks()));
          setActiveCall((prev) => (prev ? { ...prev, videoEnabled: true, kind: 'video' } : prev));
          emitMediaState(call.audioMuted, true, call.screenSharing);
        }
      } catch {
        showToast('Could not access camera.');
      }
      return;
    }

    const nextEnabled = !call.videoEnabled;
    existingVideoTracks.forEach((track) => {
      track.enabled = nextEnabled;
    });
    setActiveCall((prev) => (prev ? { ...prev, videoEnabled: nextEnabled } : prev));
    emitMediaState(call.audioMuted, nextEnabled, call.screenSharing);
  };

  const handleToggleScreenShare = async () => {
    const call = activeCallRef.current;
    const stream = localStreamRef.current;
    if (!call || !stream) return;

    if (call.screenSharing && screenTrackRef.current) {
      screenTrackRef.current.stop();
      screenTrackRef.current = null;
      const camTrack = stream.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
      for (const pc of peerConnectionsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) await sender.replaceTrack(camTrack);
      }
      setActiveCall((prev) => (prev ? { ...prev, screenSharing: false } : prev));
      emitMediaState(call.audioMuted, call.videoEnabled, false);
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const [screenTrack] = displayStream.getVideoTracks();
      if (!screenTrack) return;
      screenTrackRef.current = screenTrack;

      screenTrack.onended = () => {
        void handleToggleScreenShare();
      };

      for (const pc of peerConnectionsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (sender) {
          await sender.replaceTrack(screenTrack);
        } else {
          pc.addTrack(screenTrack, displayStream);
        }
      }
      setActiveCall((prev) => (prev ? { ...prev, screenSharing: true } : prev));
      emitMediaState(call.audioMuted, call.videoEnabled, true);
    } catch {
      showToast('Screen sharing was cancelled.');
    }
  };

  const handleHangup = () => {
    const call = activeCallRef.current;
    const socket = socketRef.current;
    if (call && socket) {
      if (call.mode === 'direct' && call.callId) {
        if (call.phase === 'outgoing') {
          socket.emit('call:cancel', { callId: call.callId });
        } else {
          socket.emit('call:end', { callId: call.callId });
        }
      } else if (call.mode === 'room' && call.roomId) {
        socket.emit('room:call-leave', { roomId: call.roomId });
      }
    }
    cleanupAllPeersAndMedia();
  };

  // ===========================================================================
  // Render
  // ===========================================================================
  if (!token || !user) {
    return (
      <JoinModal
        onJoin={handleJoinWorkspace}
        error={joinError}
        loading={joinLoading}
      />
    );
  }

  const publicRooms = rooms.filter((r) => r.kind !== 'direct');
  const dmRooms = rooms.filter((r) => r.kind === 'direct');
  const otherOnlineUsers = onlineUsers.filter((u) => u.id !== user.id);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50 text-slate-900">
      {/* Top bar: strict 3-zone contract */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-8 border-b border-slate-200 bg-white px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen((v) => !v)}
            aria-label="Toggle sidebar"
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 md:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            PulseWire
          </span>
        </div>

        <nav className="flex items-center gap-6 text-sm font-medium">
          {(
            [
              { id: 'chat', label: 'Chat' },
              { id: 'calls', label: 'Calls' },
              { id: 'docs', label: 'Integration Docs' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`border-b-2 py-4 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === item.id
                  ? 'border-blue-600 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleLeaveWorkspace}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {activeTab === 'calls' && (
          <CallsHistoryView
            calls={callLogs}
            loading={callsLoading}
            currentUserId={user.id}
            onlineUsers={onlineUsers}
            onRefresh={() => void loadCallLogs()}
            onStartDirectCall={(peer, kind) => void startDirectCall(peer, kind)}
            onJoinRoomCall={(rid, rname, kind) => void joinRoomCall(rid, rname, kind)}
          />
        )}

        {activeTab === 'docs' && <IntegrationDocsView />}

        {activeTab === 'chat' && (
          <>
            {/* Mobile backdrop */}
            {mobileSidebarOpen && (
              <div
                className="fixed inset-0 z-30 bg-slate-900/30 md:hidden"
                onClick={() => setMobileSidebarOpen(false)}
              />
            )}

            {/* Left Sidebar */}
            <aside
              className={`${
                mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full'
              } fixed inset-y-14 left-0 z-40 flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white transition-transform md:static md:translate-x-0`}
            >
              <div className="flex-1 overflow-y-auto scroll-thin p-4 space-y-6">
                {/* Rooms */}
                <div>
                  <div className="mb-2 flex items-center justify-between px-2">
                    <span className="text-xs font-semibold text-slate-500">Rooms</span>
                    <button
                      type="button"
                      onClick={() => setShowNewRoomModal(true)}
                      aria-label="Create new room"
                      className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="space-y-0.5">
                    {publicRooms.map((room) => {
                      const active = room.id === activeRoomId;
                      const Icon =
                        room.kind === 'voice'
                          ? Volume2
                          : room.kind === 'video'
                            ? Video
                            : Hash;
                      return (
                        <button
                          key={room.id}
                          type="button"
                          onClick={() => handleSelectRoom(room.id)}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                            active
                              ? 'bg-blue-50 font-semibold text-blue-700'
                              : 'text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <Icon className="h-4 w-4 shrink-0 opacity-70" />
                            <span className="truncate">{room.name}</span>
                          </span>
                          {room.activeCallParticipants > 0 && (
                            <span className="font-mono text-[11px] text-emerald-700 tabular-nums shrink-0">
                              {room.activeCallParticipants} live
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Direct Conversations */}
                {dmRooms.length > 0 && (
                  <div>
                    <div className="mb-2 px-2 text-xs font-semibold text-slate-500">
                      Direct messages
                    </div>
                    <div className="space-y-0.5">
                      {dmRooms.map((room) => {
                        const active = room.id === activeRoomId;
                        return (
                          <button
                            key={room.id}
                            type="button"
                            onClick={() => handleSelectRoom(room.id)}
                            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                              active
                                ? 'bg-blue-50 font-semibold text-blue-700'
                                : 'text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <MessageSquare className="h-4 w-4 shrink-0 opacity-70" />
                            <span className="truncate">{roomDisplayLabel(room, user.id)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Online Users */}
                <div>
                  <div className="mb-2 flex items-center justify-between px-2">
                    <span className="text-xs font-semibold text-slate-500">Online users</span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {onlineUsers.length}
                    </span>
                  </div>

                  {otherOnlineUsers.length === 0 ? (
                    <p className="px-2 text-xs leading-relaxed text-slate-500">
                      Open this app in another tab or browser window to test live chat and audio/video calls.
                    </p>
                  ) : (
                    <div className="space-y-1">
                      {otherOnlineUsers.map((peer) => (
                        <div
                          key={peer.id}
                          className="group flex items-center justify-between rounded-lg px-2 py-1.5 hover:bg-slate-100"
                        >
                          <button
                            type="button"
                            onClick={() => handleOpenDirectChat(peer)}
                            className="flex flex-1 items-center gap-2.5 min-w-0 text-left"
                          >
                            <span
                              style={{ backgroundColor: peer.avatarColor }}
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white"
                            >
                              {getInitials(peer.displayName)}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-medium text-slate-800">
                                {peer.displayName}
                              </span>
                              <span className="block text-[11px] text-slate-500">
                                {peer.status === 'in-call' ? 'In a call' : 'Online'}
                              </span>
                            </span>
                          </button>

                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => void startDirectCall(peer, 'audio')}
                              aria-label={`Audio call ${peer.displayName}`}
                              className="rounded p-1.5 text-slate-500 hover:bg-white hover:text-blue-600"
                            >
                              <Phone className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void startDirectCall(peer, 'video')}
                              aria-label={`Video call ${peer.displayName}`}
                              className="rounded p-1.5 text-slate-500 hover:bg-white hover:text-blue-600"
                            >
                              <Video className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Current user footer */}
              <div className="flex items-center gap-2.5 border-t border-slate-200 px-4 py-3">
                <div
                  style={{ backgroundColor: user.avatarColor }}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                >
                  {getInitials(user.displayName)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-slate-900">
                    {user.displayName}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        connectionState === 'connected'
                          ? 'bg-emerald-500'
                          : connectionState === 'connecting'
                            ? 'bg-amber-500'
                            : 'bg-rose-500'
                      }`}
                    />
                    <span>
                      {connectionState === 'connected'
                        ? 'Connected'
                        : connectionState === 'connecting'
                          ? 'Connecting'
                          : 'Reconnecting'}
                    </span>
                  </div>
                </div>
              </div>
            </aside>

            {/* Chat Stage */}
            <main className="flex flex-1 min-w-0 flex-col bg-slate-50">
              {/* Room Header */}
              <div className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h1 className="truncate text-base font-semibold text-slate-900">
                      {currentRoom?.kind === 'direct'
                        ? roomDisplayLabel(currentRoom, user.id)
                        : `#${currentRoom?.name ?? activeRoomId}`}
                    </h1>
                    {currentRoom && (
                      <span className="hidden sm:inline text-xs text-slate-400">·</span>
                    )}
                    {currentRoom && (
                      <span className="hidden sm:inline font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {currentRoom.onlineCount} in room
                      </span>
                    )}
                  </div>
                  {currentRoom?.description && (
                    <p className="truncate text-xs text-slate-500">{currentRoom.description}</p>
                  )}
                </div>

                {currentRoom && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void joinRoomCall(currentRoom.id, currentRoom.name, 'audio')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Audio call</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void joinRoomCall(currentRoom.id, currentRoom.name, 'video')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap"
                    >
                      <Video className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Video call</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Active room call banner */}
              {currentRoomCallPeers.length > 0 && !activeCall && currentRoom && (
                <div className="flex items-center justify-between border-b border-emerald-200 bg-emerald-50 px-5 py-2 text-xs text-emerald-900">
                  <span>
                    {currentRoomCallPeers.length}{' '}
                    {currentRoomCallPeers.length === 1 ? 'person is' : 'people are'} in a live call here.
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void joinRoomCall(
                        currentRoom.id,
                        currentRoom.name,
                        currentRoomCallPeers.some((p) => p.videoEnabled) ? 'video' : 'audio'
                      )
                    }
                    className="font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-950"
                  >
                    Join call
                  </button>
                </div>
              )}

              {/* Message Stream */}
              <div className="flex-1 overflow-y-auto scroll-thin px-5 py-6">
                {currentMessages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center">
                    <p className="text-sm font-medium text-slate-900">
                      No messages in {currentRoom?.kind === 'direct' ? 'this conversation' : `#${activeRoomId}`} yet
                    </p>
                    <p className="mt-1 max-w-sm text-sm text-slate-500">
                      Send a text message, record a voice note, upload audio or video clips, or start a live call above.
                    </p>
                  </div>
                ) : (
                  <div className="mx-auto flex max-w-4xl flex-col gap-4">
                    {currentMessages.map((msg) => {
                      const isOwn = msg.senderId === user.id;
                      const isEditing = editingMsgId === msg.id;
                      const readByOthers = msg.readBy.filter((id) => id !== msg.senderId).length;

                      return (
                        <div
                          key={msg.id}
                          className={`group flex items-start gap-3 ${isOwn ? 'flex-row-reverse' : ''}`}
                        >
                          <div
                            style={{ backgroundColor: msg.senderColor }}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white mt-0.5"
                          >
                            {getInitials(msg.senderName)}
                          </div>

                          <div className={`flex max-w-[78%] flex-col ${isOwn ? 'items-end' : 'items-start'}`}>
                            <div className="mb-1 flex items-center gap-2 text-xs text-slate-500">
                              <span className="font-medium text-slate-800">
                                {isOwn ? 'You' : msg.senderName}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-[11px] tabular-nums">
                                {formatTimestamp(msg.createdAt)}
                              </span>
                              {msg.editedAt && !msg.deletedAt && (
                                <span className="text-[11px] text-slate-400">edited</span>
                              )}
                              {isOwn && !msg.deletedAt && readByOthers > 0 && (
                                <span
                                  className="inline-flex items-center gap-0.5 text-blue-600"
                                  title={`Read by ${readByOthers}`}
                                >
                                  <CheckCheck className="h-3.5 w-3.5" />
                                </span>
                              )}
                            </div>

                            {msg.deletedAt ? (
                              <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm italic text-slate-400">
                                Message deleted
                              </div>
                            ) : isEditing ? (
                              <div className="flex w-full min-w-[260px] flex-col gap-2 rounded-xl border border-blue-300 bg-white p-2.5">
                                <input
                                  type="text"
                                  autoFocus
                                  value={editDraft}
                                  onChange={(e) => setEditDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleSaveEdit(msg.id);
                                    if (e.key === 'Escape') setEditingMsgId(null);
                                  }}
                                  className="w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-sm focus:border-blue-600 focus:outline-none"
                                />
                                <div className="flex justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingMsgId(null)}
                                    className="rounded p-1 text-slate-500 hover:bg-slate-100"
                                  >
                                    <X className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveEdit(msg.id)}
                                    className="rounded bg-blue-600 p-1 text-white hover:bg-blue-700"
                                  >
                                    <Check className="h-4 w-4" />
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="relative flex items-center gap-1.5">
                                {!isOwn && (
                                  <div className="order-2 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setReactPickerMsgId(
                                          reactPickerMsgId === msg.id ? null : msg.id
                                        )
                                      }
                                      aria-label="Add reaction"
                                      className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                    >
                                      <Smile className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                )}

                                {isOwn && (
                                  <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setReactPickerMsgId(
                                          reactPickerMsgId === msg.id ? null : msg.id
                                        )
                                      }
                                      aria-label="Add reaction"
                                      className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                    >
                                      <Smile className="h-3.5 w-3.5" />
                                    </button>
                                    {msg.kind === 'text' && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingMsgId(msg.id);
                                          setEditDraft(msg.text);
                                        }}
                                        aria-label="Edit message"
                                        className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                                      >
                                        <Pencil className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteMessage(msg.id)}
                                      aria-label="Delete message"
                                      className="rounded p-1 text-slate-400 hover:bg-rose-100 hover:text-rose-600"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                )}

                                <div
                                  className={`rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                                    isOwn
                                      ? 'bg-blue-600 text-white'
                                      : 'border border-slate-200 bg-white text-slate-900'
                                  }`}
                                >
                                  {msg.media && (msg.media.kind === 'voice' || msg.media.kind === 'audio') && (
                                    <AudioMessagePlayer media={msg.media} isOwn={isOwn} />
                                  )}

                                  {msg.media && msg.media.kind === 'video' && (
                                    <div className="w-[260px] sm:w-[340px] overflow-hidden rounded-lg bg-slate-950">
                                      <video
                                        src={msg.media.url}
                                        controls
                                        preload="metadata"
                                        className="max-h-72 w-full object-contain"
                                      />
                                      <div
                                        className={`flex items-center justify-between px-2.5 py-1.5 text-[11px] font-mono ${
                                          isOwn ? 'bg-blue-700/50 text-blue-100' : 'bg-slate-900 text-slate-300'
                                        }`}
                                      >
                                        <span className="truncate">{msg.media.originalName}</span>
                                        <span className="ml-2 shrink-0 tabular-nums">
                                          {formatBytes(msg.media.size)}
                                        </span>
                                      </div>
                                    </div>
                                  )}

                                  {msg.text && (
                                    <p className={`whitespace-pre-wrap break-words ${msg.media ? 'mt-2' : ''}`}>
                                      {msg.text}
                                    </p>
                                  )}
                                </div>

                                {reactPickerMsgId === msg.id && (
                                  <div
                                    className={`absolute -top-9 z-20 flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-1 shadow-md ${
                                      isOwn ? 'right-0' : 'left-0'
                                    }`}
                                  >
                                    {QUICK_REACTIONS.map((emoji) => (
                                      <button
                                        key={emoji}
                                        type="button"
                                        onClick={() => handleReact(msg.id, emoji)}
                                        className="rounded px-1.5 py-0.5 text-sm hover:bg-slate-100"
                                      >
                                        {emoji}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Reactions row */}
                            {msg.reactions.length > 0 && !msg.deletedAt && (
                              <div className="mt-1.5 flex flex-wrap gap-1">
                                {msg.reactions.map((r) => {
                                  const reacted = r.userIds.includes(user.id);
                                  return (
                                    <button
                                      key={r.emoji}
                                      type="button"
                                      onClick={() => handleReact(msg.id, r.emoji)}
                                      className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs transition-colors ${
                                        reacted
                                          ? 'border-blue-300 bg-blue-50 text-blue-700'
                                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      <span>{r.emoji}</span>
                                      <span className="font-mono text-[11px] tabular-nums">
                                        {r.userIds.length}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>

              {/* Typing indicator & Upload progress */}
              <div className="shrink-0 bg-white px-5">
                {uploadProgress !== null && (
                  <div className="border-t border-slate-100 py-2">
                    <div className="flex items-center justify-between text-xs text-slate-600">
                      <span>{uploadLabel}</span>
                      <span className="font-mono tabular-nums">{uploadProgress}%</span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full bg-blue-600 transition-all"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  </div>
                )}

                {currentTypingNames.length > 0 && (
                  <div className="pt-2 text-xs text-slate-500">
                    {currentTypingNames.join(', ')}{' '}
                    {currentTypingNames.length === 1 ? 'is' : 'are'} typing…
                  </div>
                )}
              </div>

              {/* Composer */}
              <div className="shrink-0 border-t border-slate-200 bg-white px-4 py-3 sm:px-5">
                {/* Hidden file pickers */}
                <input
                  ref={audioFileInputRef}
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleFilePick(e.target.files?.[0], 'audio');
                    e.target.value = '';
                  }}
                />
                <input
                  ref={videoFileInputRef}
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleFilePick(e.target.files?.[0], 'video');
                    e.target.value = '';
                  }}
                />

                {isRecordingVoice ? (
                  <div className="mx-auto flex max-w-4xl items-center gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5">
                    <span className="font-mono text-xs font-semibold text-rose-700 tabular-nums whitespace-nowrap">
                      REC {formatDuration(voiceElapsedSec)}
                    </span>
                    <div className="flex h-7 flex-1 items-center gap-1 overflow-hidden">
                      {liveWaveBars.map((amp, idx) => (
                        <span
                          key={idx}
                          style={{ height: `${Math.round(Math.max(0.16, amp) * 100)}%` }}
                          className="w-1 rounded-full bg-rose-500 transition-all"
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => stopVoiceRecording(true)}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => stopVoiceRecording(false)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      <span>Send voice</span>
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleSendText} className="mx-auto flex max-w-4xl items-end gap-2">
                    <div className="flex items-center gap-0.5 shrink-0 pb-1">
                      <button
                        type="button"
                        onClick={() => void startVoiceRecording()}
                        title="Record voice note"
                        aria-label="Record voice note"
                        className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-blue-600"
                      >
                        <Mic className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => audioFileInputRef.current?.click()}
                        title="Upload audio file"
                        aria-label="Upload audio file"
                        className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-blue-600"
                      >
                        <FileAudio className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowVideoRecorder(true)}
                        title="Record video message"
                        aria-label="Record video message"
                        className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-blue-600"
                      >
                        <Film className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => videoFileInputRef.current?.click()}
                        title="Upload video file"
                        aria-label="Upload video file"
                        className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-blue-600"
                      >
                        <Paperclip className="h-5 w-5" />
                      </button>
                    </div>

                    <textarea
                      rows={1}
                      value={draft}
                      onChange={(e) => handleDraftChange(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSendText();
                        }
                      }}
                      placeholder={`Message ${currentRoom?.kind === 'direct' ? 'conversation' : `#${activeRoomId}`}…`}
                      className="max-h-32 flex-1 resize-none rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                    />

                    <button
                      type="submit"
                      disabled={!draft.trim()}
                      aria-label="Send message"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Send className="h-4 w-4" />
                    </button>
                  </form>
                )}
              </div>
            </main>
          </>
        )}
      </div>

      {/* Modals & Call Overlay */}
      {showNewRoomModal && (
        <NewRoomModal
          onClose={() => setShowNewRoomModal(false)}
          onCreate={handleCreateRoom}
        />
      )}

      {showVideoRecorder && (
        <VideoRecorderModal
          onClose={() => setShowVideoRecorder(false)}
          onSend={async (blob, filename, durationSec) => {
            await uploadAndSendMedia({
              file: blob,
              filename,
              kind: 'video',
              durationSec,
            });
          }}
        />
      )}

      <CallOverlay
        incomingCall={incomingCall}
        activeCall={activeCall}
        localStream={localStream}
        remoteStreams={remoteStreams}
        roomPeers={activeCallRoomPeers}
        onAcceptIncoming={(asVideo) => void acceptIncomingCall(asVideo)}
        onRejectIncoming={rejectIncomingCall}
        onToggleAudio={handleToggleAudio}
        onToggleVideo={() => void handleToggleVideo()}
        onToggleScreenShare={() => void handleToggleScreenShare()}
        onHangup={handleHangup}
      />

      {/* Lightweight toast notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 rounded-lg border border-slate-800 bg-slate-900 px-4 py-2.5 text-sm text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
