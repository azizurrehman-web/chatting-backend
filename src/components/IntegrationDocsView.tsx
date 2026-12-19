import { useEffect, useState } from 'react';
import { Copy, Check, FileText } from 'lucide-react';
import { fetchReadmeMarkdown } from '../lib/api.ts';

interface CodeBlockProps {
  title: string;
  code: string;
}

function CodeBlock({ title, code }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable in restricted iframe
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5 text-xs text-slate-300">
        <span className="font-mono">{title}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const SNIPPET_CONNECT = `// 1. Obtain a signed session token from Express
const res = await fetch('/api/session', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ displayName: 'Alex Rivera' }),
});
const { token, user } = await res.json();

// 2. Connect to Socket.io with the token
import { io } from 'socket.io-client';
const socket = io('http://localhost:3000', {
  auth: { token },
  transports: ['websocket', 'polling'],
});

socket.on('session:ready', ({ user, rooms, onlineUsers }) => {
  socket.emit('room:join', { roomId: 'general' }, (ack) => {
    console.log('History:', ack.messages);
  });
});`;

const SNIPPET_UPLOAD = `// Upload voice note, audio clip, or video message via FormData
const form = new FormData();
form.append('kind', 'voice'); // 'voice' | 'audio' | 'video'
form.append('durationSec', '12.4');
form.append('file', recordedBlob, 'voice-note.webm');

const uploadRes = await fetch('/api/media/upload', {
  method: 'POST',
  headers: { Authorization: \`Bearer \${token}\` },
  body: form,
});
const { media } = await uploadRes.json();

// Broadcast attachment inside the room
socket.emit('message:send', {
  roomId: 'general',
  kind: 'voice',
  text: '',
  media,
});`;

const SNIPPET_CALL = `// Start a 1-on-1 audio or video call via WebRTC signaling
const { iceServers } = await (await fetch('/api/webrtc/config')).json();
const pc = new RTCPeerConnection({ iceServers });

const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
stream.getTracks().forEach((track) => pc.addTrack(track, stream));

pc.onicecandidate = (e) => {
  if (e.candidate) {
    socket.emit('webrtc:ice-candidate', {
      callId,
      targetUserId,
      candidate: e.candidate,
    });
  }
};

socket.emit('call:invite', { targetUserId, kind: 'video' }, (ack) => {
  if (ack.ok) callId = ack.callId;
});

// After callee emits call:accept:
socket.on('call:accepted', async ({ callId }) => {
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  socket.emit('webrtc:offer', { callId, targetUserId, sdp: offer });
});`;

const REST_ENDPOINTS = [
  ['GET', '/api/health', 'Server health, uptime, online user count, and room count'],
  ['GET', '/api/webrtc/config', 'STUN/TURN RTCIceServer configuration for WebRTC calls'],
  ['POST', '/api/session', 'Create or refresh an HMAC-signed Bearer session token'],
  ['GET', '/api/users', 'List currently connected users and call status'],
  ['GET', '/api/rooms', 'List rooms with online counts and latest message preview'],
  ['POST', '/api/rooms', 'Create a text, voice, or video room'],
  ['GET', '/api/rooms/:roomId/messages', 'Fetch paginated message history (?limit, ?before)'],
  ['DELETE', '/api/rooms/:roomId/messages/:messageId', 'Delete a message (author-only)'],
  ['POST', '/api/media/upload', 'Upload voice, audio, or video attachment (multipart "file")'],
  ['GET', '/api/media/:filename', 'Stream uploaded audio/video with HTTP Range seeking'],
  ['GET', '/api/calls', 'Fetch persisted direct and group call log history'],
];

const SOCKET_EVENTS = [
  ['room:join / room:leave', 'Client -> Server', 'Join or leave a room; returns message history & call peers'],
  ['message:send', 'Client -> Server', 'Send text, voice, audio, or video message (idempotent via clientNonce)'],
  ['message:edit / delete / react', 'Client -> Server', 'Modify, soft-delete, or toggle emoji reactions'],
  ['typing:start / typing:stop', 'Client -> Server', 'Broadcast typing indicator with server-side timeout safety'],
  ['call:invite / accept / reject / end', 'Bidirectional', 'Full 1-on-1 audio and video call lifecycle signaling'],
  ['webrtc:offer / answer / ice-candidate', 'Bidirectional', 'Targeted SDP and ICE relay for direct and group WebRTC calls'],
  ['room:call-join / room:call-leave', 'Client -> Server', 'Enter or leave multi-peer mesh room calls'],
];

export function IntegrationDocsView() {
  const [mode, setMode] = useState<'guide' | 'readme'>('guide');
  const [readme, setReadme] = useState<string>('');
  const [readmeLoading, setReadmeLoading] = useState(false);

  useEffect(() => {
    if (mode !== 'readme' || readme) return;
    setReadmeLoading(true);
    fetchReadmeMarkdown()
      .then(setReadme)
      .catch(() => setReadme('Unable to load README.md from server.'))
      .finally(() => setReadmeLoading(false));
  }, [mode, readme]);

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col px-6 py-8 overflow-y-auto scroll-thin">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Frontend integration docs
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Connect any React, Vue, vanilla JS, or mobile client to the Express REST endpoints and Socket.io events.
          </p>
        </div>

        <div className="flex items-center gap-1 self-start rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setMode('guide')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'guide' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Quick guide
          </button>
          <button
            type="button"
            onClick={() => setMode('readme')}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'readme' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>README.md</span>
          </button>
        </div>
      </div>

      {mode === 'readme' ? (
        <div className="mt-6 rounded-xl border border-slate-200 bg-white p-6">
          {readmeLoading ? (
            <p className="text-sm text-slate-500">Loading README.md…</p>
          ) : (
            <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-slate-800">
              {readme}
            </pre>
          )}
        </div>
      ) : (
        <div className="mt-8 space-y-10 pb-12">
          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">01. Session & Socket connection</h2>
            <p className="text-sm text-slate-600">
              Authenticate via <code className="font-mono text-xs text-slate-800">POST /api/session</code> to receive a signed bearer token, then pass it in <code className="font-mono text-xs text-slate-800">auth.token</code> when initializing Socket.io.
            </p>
            <CodeBlock title="connect.ts" code={SNIPPET_CONNECT} />
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">02. Voice, audio & video uploads</h2>
            <p className="text-sm text-slate-600">
              Send binary recordings or files as multipart form data to <code className="font-mono text-xs text-slate-800">POST /api/media/upload</code>. The server returns a safe Range-streamable URL to include inside <code className="font-mono text-xs text-slate-800">message:send</code>.
            </p>
            <CodeBlock title="upload-media.ts" code={SNIPPET_UPLOAD} />
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">03. WebRTC audio & video calls</h2>
            <p className="text-sm text-slate-600">
              Media flows peer-to-peer over WebRTC while Socket.io coordinates call invitations, acceptance, mute state, SDP offers/answers, and ICE candidates.
            </p>
            <CodeBlock title="webrtc-call.ts" code={SNIPPET_CALL} />
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">04. REST endpoints</h2>
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Method</th>
                    <th className="px-4 py-2.5">Path</th>
                    <th className="px-4 py-2.5">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {REST_ENDPOINTS.map(([method, path, desc]) => (
                    <tr key={`${method}-${path}`}>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold text-blue-700">{method}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-900 whitespace-nowrap">{path}</td>
                      <td className="px-4 py-2.5 text-slate-600">{desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">05. Socket.io events</h2>
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Event</th>
                    <th className="px-4 py-2.5">Direction</th>
                    <th className="px-4 py-2.5">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {SOCKET_EVENTS.map(([event, dir, desc]) => (
                    <tr key={event}>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-900 whitespace-nowrap">{event}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">{dir}</td>
                      <td className="px-4 py-2.5 text-slate-600">{desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
