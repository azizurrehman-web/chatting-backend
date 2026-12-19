# PulseWire — Real-Time Chat, Media & Calling Server

A production-ready real-time communication backend built with **Node.js**, **Express.js**, **Socket.io**, and **WebRTC signaling**, paired with an interactive web client and Range-streamable audio/video upload pipeline.

## Capabilities

- **Text Chat & Rooms**: Public channels (`text`, `voice`, `video`), private 1-on-1 direct conversations, typing indicators, emoji reactions, read receipts, inline edit, and soft delete.
- **Voice Notes**: Live microphone recording (`MediaRecorder` + waveform peak metadata) uploaded via multipart REST and streamed back with byte-range seeking.
- **Audio & Video Messaging**: Secure disk uploads for audio (`.mp3`, `.wav`, `.m4a`, `.ogg`, `.webm`, `.aac`, `.flac`) and video (`.mp4`, `.webm`, `.mov`, `.ogv`) clips with strict MIME allowlisting and random UUID filenames.
- **Audio & Video Calling (WebRTC)**:
  - 1-on-1 direct calls (`invite`, `ringing`, `accept`, `reject`, `cancel`, `busy`, `end`)
  - Group mesh room calls (`room:call-join`, `room:call-leave`, peer sync)
  - Live mute/camera state sync and screen sharing
  - Persisted call history with duration tracking
- **Session Auth**: HMAC-SHA256 signed Bearer tokens issued by `POST /api/session` and validated on both protected REST routes and Socket.io handshakes.

---

## Project Structure

```text
.
├── server.ts                  # Express + HTTP + Socket.io entry point (port 3000)
├── server/
│   ├── types.ts               # Shared backend protocol types
│   ├── auth.ts                # HMAC session token issuance & Bearer middleware
│   ├── store.ts               # Atomic JSON persistence (data/store.json)
│   ├── upload.ts              # Multer disk storage, MIME allowlist & safe path checks
│   ├── socket.ts              # Socket.io rooms, chat events, presence & WebRTC signaling
│   └── routes.ts              # Express REST API (/api/*) + Range media streaming
├── src/
│   ├── App.tsx                # Reference React client integrated with the server
│   ├── lib/api.ts             # Typed REST helpers & upload progress client
│   ├── lib/media.ts           # MediaRecorder MIME detection & waveform utilities
│   └── components/            # Players, video recorder, call overlay, docs & call log
├── data/                      # Created at runtime: store.json
├── uploads/                   # Created at runtime: uploaded voice/audio/video files
└── .env.example               # Environment variable reference
```

---

## Quick Start

```bash
npm install
cp .env.example .env
npm run dev
```

For production builds:

```bash
npm run build
NODE_ENV=production npm start
```

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP and WebSocket port |
| `CORS_ORIGINS` | *(same-origin)* | Comma-separated allowed origins for external frontends (e.g. `https://app.example.com,http://localhost:5173`) |
| `SESSION_SECRET` | *(ephemeral random)* | Secret used to sign session tokens. Set a stable value in production so tokens survive restarts |
| `ICE_SERVERS_JSON` | Google STUN | JSON array of `RTCIceServer` objects including your **TURN** server for NAT traversal in production |
| `MAX_MEDIA_SIZE_MB` | `50` | Maximum allowed upload size for audio/video messages (5–100 MB) |

---

## Architecture Overview

```text
┌────────────────────┐        REST (HTTPS / JSON / Multipart)       ┌─────────────────────┐
│                    │ ───────────────────────────────────────────► │                     │
│   Frontend Client  │                                              │  Node.js / Express  │
│ (React / Vue / RN) │ ◄──────────────────────────────────────────► │   + Socket.io Hub   │
│                    │     WebSocket (chat, presence, signaling)    │                     │
└─────────┬──────────┘                                              └──────────┬──────────┘
          │                                                                    │
          │          Peer-to-Peer WebRTC Media (SRTP Audio / Video)            │
          └────────────────────────────────────────────────────────────────────┘
                             (uses STUN / TURN ICE servers)
```

- **Express** handles session creation, room/message history pagination, call logs, and binary voice/audio/video upload & HTTP Range streaming.
- **Socket.io** attaches to the same `http.Server` and handles instant chat delivery, typing indicators, presence, and WebRTC signaling.
- **WebRTC** carries live audio, video, and screen-share streams directly between browsers/devices so the Node server never has to relay heavy live media packets.

---

## REST API Reference

All protected routes require:

```http
Authorization: Bearer <SESSION_TOKEN>
```

### 1. Health & WebRTC Config

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Server status, uptime, online users count, room count |
| `GET` | `/api/webrtc/config` | Public | Returns `{ iceServers: RTCIceServer[] }` |
| `GET` | `/api/docs/readme` | Public | Returns raw `README.md` content |

### 2. Authentication / Session

**`POST /api/session`**

```json
// Request
{ "displayName": "Alex Rivera" }

// Response (201)
{
  "token": "eyJ1c2VySWQiOi...<signature>",
  "user": {
    "id": "usr_4f8a1c90e12b7d34",
    "displayName": "Alex Rivera",
    "avatarColor": "#2563EB"
  }
}
```

### 3. Rooms, Users & History

| Method | Path | Query / Body | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/users` | — | List currently online users and call status |
| `GET` | `/api/rooms` | — | List accessible rooms with `onlineCount`, `messageCount`, `activeCallParticipants`, `lastMessage` |
| `POST` | `/api/rooms` | `{ name, description?, kind?: "text" \| "voice" \| "video" }` | Create a new room and broadcast `room:created` |
| `GET` | `/api/rooms/:roomId/messages` | `?limit=80&before=<messageId>` | Paginated message history |
| `DELETE` | `/api/rooms/:roomId/messages/:messageId` | — | Soft-delete message (author only) |
| `GET` | `/api/calls` | `?limit=100` | Persisted call history logs |

### 4. Voice, Audio & Video Media Upload / Streaming

**`POST /api/media/upload`** (`multipart/form-data`)

Fields:
- `file` *(required)*: Binary audio or video file/blob
- `kind` *(optional)*: `"voice"` | `"audio"` | `"video"`
- `durationSec` *(optional)*: Float duration in seconds
- `waveform` *(optional)*: JSON array of normalized peaks `0.05..1.0` (up to 64 items)

Response (`201`):

```json
{
  "media": {
    "id": "med_a1b2c3d4e5f6",
    "filename": "voice_1734567890123_9a1b2c3d4e5f.webm",
    "originalName": "voice-note.webm",
    "url": "/api/media/voice_1734567890123_9a1b2c3d4e5f.webm",
    "mimeType": "audio/webm",
    "size": 48210,
    "kind": "voice",
    "durationSec": 6.4,
    "waveform": [0.2, 0.48, 0.82, 0.55]
  }
}
```

**`GET /api/media/:filename`**
- Supports `Range: bytes=start-end` headers (`206 Partial Content`) so `<audio>` and `<video>` scrubbing works reliably in all browsers and mobile WebViews.
- Enforces strict filename regex validation and directory boundary checks.

---

## Socket.io Event Reference

Pass the session token during handshake:

```ts
const socket = io('https://your-server.com', {
  auth: { token },
  transports: ['websocket', 'polling'],
});
```

### Client → Server Events

| Event | Payload | Ack / Behavior |
| :--- | :--- | :--- |
| `presence:update` | `{ status: "online" \| "away" }` | Updates user presence (cannot override active `in-call` state) |
| `room:join` | `{ roomId }` | Joins room; ack returns `{ ok, messages, callPeers }` |
| `room:leave` | `{ roomId }` | Leaves Socket.io room |
| `room:create` | `{ name, description?, kind? }` | Creates room and broadcasts `room:created` |
| `room:dm` | `{ targetUserId, targetDisplayName? }` | Gets/creates private 1-on-1 DM room |
| `message:send` | `{ roomId, kind, text, media?, replyToId?, clientNonce? }` | Idempotent broadcast of `text`, `voice`, `audio`, or `video` message |
| `message:edit` | `{ roomId, messageId, text }` | Author-only edit of text messages |
| `message:delete` | `{ roomId, messageId }` | Author-only soft delete |
| `message:react` | `{ roomId, messageId, emoji }` | Toggles emoji reaction for sender |
| `message:read` | `{ roomId, messageIds: string[] }` | Marks messages read and emits `message:read-receipt` |
| `typing:start` / `typing:stop` | `{ roomId }` | Typing state with automatic 5s server-side cleanup |
| `call:invite` | `{ targetUserId, kind: "audio" \| "video", roomId? }` | Starts 1-on-1 call; ack returns `{ ok, callId }` |
| `call:ringing` | `{ callId }` | Callee acknowledges incoming ring |
| `call:accept` | `{ callId, kind? }` | Callee accepts call (can downgrade video to audio) |
| `call:reject` | `{ callId }` | Callee declines call |
| `call:cancel` | `{ callId }` | Caller cancels before answer |
| `call:end` | `{ callId }` | Either party hangs up; logs final duration |
| `call:media-state` | `{ callId?, roomId?, audioMuted, videoEnabled, screenSharing }` | Syncs mute/camera/screen-share status |
| `webrtc:offer` | `{ callId?, roomId?, targetUserId, sdp }` | Relays SDP offer to target peer |
| `webrtc:answer` | `{ callId?, roomId?, targetUserId, sdp }` | Relays SDP answer to target peer |
| `webrtc:ice-candidate` | `{ callId?, roomId?, targetUserId, candidate }` | Relays ICE candidate to target peer |
| `room:call-join` | `{ roomId, kind }` | Joins group mesh call; ack returns existing `{ peers }` |
| `room:call-leave` | `{ roomId }` | Leaves group mesh call |

### Server → Client Events

| Event | Payload |
| :--- | :--- |
| `session:ready` | `{ user, rooms, onlineUsers }` |
| `users:online` | `PublicUser[]` |
| `room:created` | `RoomSummary` |
| `room:presence` | `{ roomId, onlineCount }` |
| `room:call-count` | `{ roomId, count }` |
| `room:call-peers` | `{ roomId, peers }` |
| `room:call-peer-joined` | `{ roomId, peer }` |
| `room:call-peer-left` | `{ roomId, userId }` |
| `message:created` | `ChatMessage` |
| `message:updated` | `ChatMessage` |
| `message:deleted` | `{ roomId, messageId, deletedAt }` |
| `message:read-receipt` | `{ roomId, userId, messageIds }` |
| `typing:update` | `{ roomId, userId, displayName, isTyping }` |
| `call:incoming` | `{ callId, kind, fromUser, roomId? }` |
| `call:ringing` | `{ callId }` |
| `call:accepted` | `{ callId, kind, acceptedBy }` |
| `call:media-state` | `{ callId, userId, audioMuted, videoEnabled, screenSharing }` |
| `call:ended` | `{ callId, status, endedBy, durationSec, log }` |
| `call:busy` | `{ targetUserId, displayName }` |
| `webrtc:offer` | `{ callId?, roomId?, fromUserId, sdp }` |
| `webrtc:answer` | `{ callId?, roomId?, fromUserId, sdp }` |
| `webrtc:ice-candidate` | `{ callId?, roomId?, fromUserId, candidate }` |

---

## How to Integrate with a Frontend

### Step 1: Install `socket.io-client`

```bash
npm install socket.io-client
```

### Step 2: Create a Session & Connect (React / TypeScript)

```ts
import { io, Socket } from 'socket.io-client';

const API_BASE = 'https://your-server.com'; // or '' when served from the same origin

export async function connectChat(displayName: string): Promise<{ token: string; socket: Socket }> {
  const res = await fetch(`${API_BASE}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName }),
  });
  if (!res.ok) throw new Error('Failed to create session');
  const { token } = await res.json();

  const socket = io(API_BASE, {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
  });

  return { token, socket };
}
```

### Step 3: Join a Room & Send/Receive Text Messages

Always make message handlers **idempotent** by checking `msg.id` to avoid duplicates on reconnect:

```ts
socket.on('session:ready', ({ rooms, onlineUsers }) => {
  socket.emit('room:join', { roomId: 'general' }, (ack) => {
    if (ack.ok) setMessages(ack.messages);
  });
});

socket.on('message:created', (msg) => {
  setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
});

function sendText(roomId: string, text: string) {
  socket.emit('message:send', {
    roomId,
    kind: 'text',
    text,
    clientNonce: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
}
```

### Step 4: Record & Send a Voice Note (`MediaRecorder`)

```ts
async function recordVoiceNote(): Promise<{ stop: () => Promise<Blob> }> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/mp4';
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
  recorder.start(150);

  return {
    stop: () =>
      new Promise((resolve) => {
        recorder.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          resolve(new Blob(chunks, { type: recorder.mimeType || mimeType }));
        };
        recorder.stop();
      }),
  };
}

async function uploadAndSendMedia(params: {
  apiBase: string;
  token: string;
  socket: Socket;
  roomId: string;
  blob: Blob;
  filename: string;
  kind: 'voice' | 'audio' | 'video';
  durationSec?: number;
}) {
  const form = new FormData();
  form.append('kind', params.kind);
  if (params.durationSec !== undefined) form.append('durationSec', String(params.durationSec));
  form.append('file', params.blob, params.filename);

  const res = await fetch(`${params.apiBase}/api/media/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${params.token}` },
    body: form,
  });
  const { media } = await res.json();

  params.socket.emit('message:send', {
    roomId: params.roomId,
    kind: params.kind,
    text: '',
    media,
  });
}
```

### Step 5: Render Audio & Video Messages

When the frontend is hosted on a different domain from the server, prefix `media.url` with `API_BASE`:

```html
<!-- Voice / Audio -->
<audio controls preload="metadata" src="https://your-server.com/api/media/voice_123.webm"></audio>

<!-- Video -->
<video controls preload="metadata" src="https://your-server.com/api/media/video_456.webm"></video>
```

### Step 6: Implement 1-on-1 Audio & Video Calls (WebRTC Signaling Flow)

```text
Caller                          Socket.io Server                     Callee
  │                                    │                               │
  │──── call:invite {target, kind} ───►│──── call:incoming ───────────►│
  │◄─── call:ringing ──────────────────│◄─── call:ringing ─────────────│
  │                                    │                               │
  │                                    │◄─── call:accept ──────────────│
  │◄─── call:accepted ─────────────────│                               │
  │                                    │                               │
  │  createOffer()                     │                               │
  │──── webrtc:offer (SDP) ───────────►│──── webrtc:offer ────────────►│
  │                                    │                  createAnswer()
  │◄─── webrtc:answer (SDP) ───────────│◄─── webrtc:answer ────────────│
  │                                    │                               │
  │◄─── webrtc:ice-candidate ──────────┼──── webrtc:ice-candidate ────►│
  │                                    │                               │
  │══════════ Direct P2P Audio / Video Media Stream (SRTP) ═══════════►│
  │                                    │                               │
  │──── call:end ─────────────────────►│──── call:ended ──────────────►│
```

Key implementation rules for reliable WebRTC on the frontend:
1. Fetch `iceServers` from `GET /api/webrtc/config` before creating `new RTCPeerConnection({ iceServers })`.
2. **Buffer early ICE candidates**: If `webrtc:ice-candidate` arrives before `pc.remoteDescription` is set, queue them in memory and call `pc.addIceCandidate` immediately after `setRemoteDescription` resolves.
3. Attach local tracks (`pc.addTrack(track, stream)`) *before* calling `createOffer()` or `createAnswer()`.
4. Always stop every track on hangup (`stream.getTracks().forEach(t => t.stop())`) and close the peer connection (`pc.close()`).
5. To add screen sharing during an active call, call `navigator.mediaDevices.getDisplayMedia({ video: true })` and swap the outgoing video sender using `sender.replaceTrack(screenTrack)`.

### Step 7: CORS & Cross-Origin Frontend Setup

If your frontend runs on another origin (e.g., `http://localhost:5173` or `https://chat.yourdomain.com`):

1. Set `CORS_ORIGINS=http://localhost:5173,https://chat.yourdomain.com` in the server `.env`.
2. Configure your frontend `API_BASE` to point to the Express/Socket.io server URL.
3. Always use **HTTPS** in production — browsers block `getUserMedia` (microphone/camera) and `getDisplayMedia` on insecure `http://` origins outside `localhost`.

---

## Production Checklist

- **TURN Server**: Public STUN works on most home networks, but symmetric NATs and corporate firewalls require a TURN server (e.g. `coturn`, Metered, or Cloudflare Calls). Configure it via `ICE_SERVERS_JSON`.
- **Database & Scaling**: Replace `server/store.ts` with PostgreSQL/MongoDB and attach `@socket.io/redis-adapter` when running multiple server instances behind a load balancer.
- **Object Storage**: For large media volumes or ephemeral containers, stream uploaded audio/video files to S3 / Google Cloud Storage instead of local `uploads/`.
- **Authentication**: Swap `POST /api/session` with your real auth provider (JWT/OAuth/Firebase Auth) and validate those tokens inside `server/auth.ts`.
- **Rate Limiting**: Put Express rate limiting in front of `/api/session` and `/api/media/upload`, and enforce per-socket message throttling in `server/socket.ts`.
