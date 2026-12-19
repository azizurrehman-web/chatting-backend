import { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Phone,
  PhoneOff,
  MonitorUp,
  MonitorOff,
} from 'lucide-react';
import type { ActiveCallState, IncomingCallState, RoomCallPeer } from '../types.ts';
import { formatDuration, getInitials } from '../lib/media.ts';

interface StreamVideoProps {
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  className?: string;
}

function StreamVideo({ stream, muted = false, mirror = false, className = '' }: StreamVideoProps) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = stream;
    }
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      className={`${mirror ? '-scale-x-100' : ''} ${className}`}
    />
  );
}

interface StreamAudioProps {
  stream: MediaStream | null;
}

function StreamAudio({ stream }: StreamAudioProps) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = stream;
    }
  }, [stream]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
}

interface CallOverlayProps {
  incomingCall: IncomingCallState | null;
  activeCall: ActiveCallState | null;
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  roomPeers: RoomCallPeer[];
  onAcceptIncoming: (asVideo: boolean) => void;
  onRejectIncoming: () => void;
  onToggleAudio: () => void;
  onToggleVideo: () => void;
  onToggleScreenShare: () => void;
  onHangup: () => void;
}

export function CallOverlay({
  incomingCall,
  activeCall,
  localStream,
  remoteStreams,
  roomPeers,
  onAcceptIncoming,
  onRejectIncoming,
  onToggleAudio,
  onToggleVideo,
  onToggleScreenShare,
  onHangup,
}: CallOverlayProps) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!activeCall || activeCall.phase !== 'connected') {
      setElapsedSec(0);
      return;
    }
    const tick = () => setElapsedSec(Math.floor((Date.now() - activeCall.startedAt) / 1000));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [activeCall]);

  // Incoming Call Dialog
  if (incomingCall && !activeCall) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]">
        <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 text-center shadow-2xl">
          <div
            style={{ backgroundColor: incomingCall.fromUser.avatarColor }}
            className="mx-auto flex h-16 w-16 items-center justify-center rounded-full text-lg font-semibold text-white"
          >
            {getInitials(incomingCall.fromUser.displayName)}
          </div>

          <h2 className="mt-4 text-lg font-semibold text-slate-900">
            {incomingCall.fromUser.displayName}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Incoming {incomingCall.kind === 'video' ? 'video' : 'audio'} call
          </p>

          <div className="mt-6 flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={onRejectIncoming}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700"
            >
              <PhoneOff className="h-4 w-4" />
              <span>Decline</span>
            </button>
            <button
              type="button"
              onClick={() => onAcceptIncoming(incomingCall.kind === 'video')}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              {incomingCall.kind === 'video' ? (
                <Video className="h-4 w-4" />
              ) : (
                <Phone className="h-4 w-4" />
              )}
              <span>Accept</span>
            </button>
          </div>
          {incomingCall.kind === 'video' && (
            <button
              type="button"
              onClick={() => onAcceptIncoming(false)}
              className="mt-3 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              Answer with audio only
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!activeCall) return null;

  const isRoomCall = activeCall.mode === 'room';
  const remoteEntries = Object.entries(remoteStreams);
  const title = isRoomCall
    ? `#${activeCall.roomName ?? activeCall.roomId}`
    : activeCall.peerUser?.displayName ?? 'Call';

  const statusLabel =
    activeCall.phase === 'outgoing'
      ? 'Ringing…'
      : activeCall.phase === 'connecting'
        ? 'Connecting media…'
        : formatDuration(elapsedSec);

  const hasVideo =
    activeCall.kind === 'video' ||
    activeCall.videoEnabled ||
    activeCall.screenSharing ||
    activeCall.remoteVideoEnabled ||
    roomPeers.some((p) => p.videoEnabled);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white">
      {/* Hidden audio elements for audio-only or cross-peer playback */}
      {remoteEntries.map(([peerId, stream]) => (
        <StreamAudio key={`audio_${peerId}`} stream={stream} />
      ))}

      {/* Top call bar */}
      <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <h2 className="truncate text-base font-semibold text-white">{title}</h2>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="text-sm text-slate-300 font-mono tabular-nums whitespace-nowrap">
            {statusLabel}
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="text-xs text-slate-400 whitespace-nowrap">
            {isRoomCall
              ? `${Math.max(1, roomPeers.length)} in room`
              : activeCall.kind === 'video'
                ? 'Video call'
                : 'Audio call'}
          </span>
        </div>
      </div>

      {/* Main media stage */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden p-6">
        {isRoomCall ? (
          <div
            className={`grid w-full max-w-6xl gap-4 ${
              remoteEntries.length === 0
                ? 'grid-cols-1 max-w-xl'
                : remoteEntries.length === 1
                  ? 'grid-cols-1 md:grid-cols-2'
                  : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
            }`}
          >
            {/* Local participant tile */}
            <div className="relative aspect-video overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
              {localStream && (activeCall.videoEnabled || activeCall.screenSharing) ? (
                <StreamVideo
                  stream={localStream}
                  muted
                  mirror={!activeCall.screenSharing}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-sm text-slate-400">
                  Camera off
                </div>
              )}
              <div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-md bg-slate-950/75 px-2.5 py-1 text-xs font-medium text-white">
                <span>You</span>
                {activeCall.audioMuted && <MicOff className="h-3.5 w-3.5 text-rose-400" />}
              </div>
            </div>

            {/* Remote room participants */}
            {remoteEntries.map(([peerId, stream]) => {
              const peer = roomPeers.find((p) => p.userId === peerId);
              const showVid = peer ? peer.videoEnabled : stream.getVideoTracks().length > 0;
              return (
                <div
                  key={peerId}
                  className="relative aspect-video overflow-hidden rounded-xl border border-slate-800 bg-slate-900"
                >
                  {showVid ? (
                    <StreamVideo stream={stream} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-2">
                      <div
                        style={{ backgroundColor: peer?.avatarColor ?? '#2563EB' }}
                        className="flex h-16 w-16 items-center justify-center rounded-full text-lg font-semibold text-white"
                      >
                        {getInitials(peer?.displayName ?? 'Peer')}
                      </div>
                    </div>
                  )}
                  <div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-md bg-slate-950/75 px-2.5 py-1 text-xs font-medium text-white">
                    <span>{peer?.displayName ?? 'Participant'}</span>
                    {peer?.audioMuted && <MicOff className="h-3.5 w-3.5 text-rose-400" />}
                  </div>
                </div>
              );
            })}
          </div>
        ) : hasVideo ? (
          <div className="relative flex h-full w-full max-w-5xl items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
            {remoteEntries.length > 0 ? (
              <StreamVideo
                stream={remoteEntries[0][1]}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex flex-col items-center gap-3 text-slate-300">
                <div
                  style={{ backgroundColor: activeCall.peerUser?.avatarColor ?? '#2563EB' }}
                  className="flex h-24 w-24 items-center justify-center rounded-full text-2xl font-semibold text-white"
                >
                  {getInitials(activeCall.peerUser?.displayName ?? '?')}
                </div>
                <p className="text-sm text-slate-400">{statusLabel}</p>
              </div>
            )}

            {/* Local picture-in-picture */}
            <div className="absolute bottom-4 right-4 aspect-video w-44 overflow-hidden rounded-lg border border-slate-700 bg-slate-950 shadow-lg sm:w-56">
              {localStream && (activeCall.videoEnabled || activeCall.screenSharing) ? (
                <StreamVideo
                  stream={localStream}
                  muted
                  mirror={!activeCall.screenSharing}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-xs text-slate-400">
                  Camera off
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 text-center">
            <div
              style={{ backgroundColor: activeCall.peerUser?.avatarColor ?? '#2563EB' }}
              className="flex h-28 w-28 items-center justify-center rounded-full text-3xl font-semibold text-white"
            >
              {getInitials(activeCall.peerUser?.displayName ?? '?')}
            </div>
            <div>
              <h3 className="text-xl font-semibold text-white">
                {activeCall.peerUser?.displayName}
              </h3>
              <p className="mt-1 text-sm text-slate-400 font-mono tabular-nums">{statusLabel}</p>
            </div>
            {activeCall.remoteAudioMuted && (
              <p className="flex items-center gap-1.5 text-xs text-slate-400">
                <MicOff className="h-3.5 w-3.5" />
                <span>Peer microphone is muted</span>
              </p>
            )}
          </div>
        )}
      </div>

      {/* Controls bar */}
      <div className="flex items-center justify-center gap-3 border-t border-slate-800 bg-slate-950 px-6 py-5">
        <button
          type="button"
          onClick={onToggleAudio}
          className={`flex h-12 items-center gap-2 rounded-full px-5 text-sm font-medium transition-colors ${
            activeCall.audioMuted
              ? 'bg-slate-700 text-white hover:bg-slate-600'
              : 'bg-slate-800 text-white hover:bg-slate-700'
          }`}
        >
          {activeCall.audioMuted ? <MicOff className="h-4 w-4 text-rose-400" /> : <Mic className="h-4 w-4" />}
          <span>{activeCall.audioMuted ? 'Unmute' : 'Mute'}</span>
        </button>

        <button
          type="button"
          onClick={onToggleVideo}
          className={`flex h-12 items-center gap-2 rounded-full px-5 text-sm font-medium transition-colors ${
            !activeCall.videoEnabled
              ? 'bg-slate-700 text-white hover:bg-slate-600'
              : 'bg-slate-800 text-white hover:bg-slate-700'
          }`}
        >
          {activeCall.videoEnabled ? (
            <Video className="h-4 w-4" />
          ) : (
            <VideoOff className="h-4 w-4 text-slate-400" />
          )}
          <span>{activeCall.videoEnabled ? 'Camera on' : 'Camera off'}</span>
        </button>

        <button
          type="button"
          onClick={onToggleScreenShare}
          className={`hidden sm:flex h-12 items-center gap-2 rounded-full px-5 text-sm font-medium transition-colors ${
            activeCall.screenSharing
              ? 'bg-blue-600 text-white hover:bg-blue-700'
              : 'bg-slate-800 text-white hover:bg-slate-700'
          }`}
        >
          {activeCall.screenSharing ? (
            <MonitorOff className="h-4 w-4" />
          ) : (
            <MonitorUp className="h-4 w-4" />
          )}
          <span>{activeCall.screenSharing ? 'Stop sharing' : 'Share screen'}</span>
        </button>

        <button
          type="button"
          onClick={onHangup}
          className="flex h-12 items-center gap-2 rounded-full bg-rose-600 px-6 text-sm font-semibold text-white transition-colors hover:bg-rose-700"
        >
          <PhoneOff className="h-4 w-4" />
          <span>{activeCall.phase === 'outgoing' ? 'Cancel' : 'End call'}</span>
        </button>
      </div>
    </div>
  );
}
