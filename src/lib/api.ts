import type {
  CallLogEntry,
  ChatMessage,
  MediaAttachment,
  OnlineUser,
  RoomSummary,
  SessionUser,
} from '../types.ts';

export async function createSession(
  displayName: string,
  userId?: string
): Promise<{ token: string; user: SessionUser }> {
  const res = await fetch('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, userId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || 'Could not start chat session.');
  return data;
}

export async function fetchRooms(token: string): Promise<RoomSummary[]> {
  const res = await fetch('/api/rooms', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || 'Failed to load rooms.');
  return data.rooms ?? [];
}

export async function fetchRoomMessages(
  token: string,
  roomId: string,
  limit = 100
): Promise<ChatMessage[]> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/messages?limit=${limit}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || 'Failed to load messages.');
  return data.messages ?? [];
}

export async function fetchOnlineUsers(token: string): Promise<OnlineUser[]> {
  const res = await fetch('/api/users', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || 'Failed to load online users.');
  return data.users ?? [];
}

export async function fetchCallLogs(token: string): Promise<CallLogEntry[]> {
  const res = await fetch('/api/calls', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || 'Failed to load call logs.');
  return data.calls ?? [];
}

export async function fetchIceServers(): Promise<RTCIceServer[]> {
  try {
    const res = await fetch('/api/webrtc/config');
    if (!res.ok) throw new Error('config fetch failed');
    const data = await res.json();
    if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
      return data.iceServers;
    }
  } catch {
    // fallback to public Google STUN
  }
  return [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
}

export async function fetchReadmeMarkdown(): Promise<string> {
  const res = await fetch('/api/docs/readme');
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || 'README.md not available.');
  return data.content;
}

export function uploadMediaFile(params: {
  token: string;
  file: File | Blob;
  filename: string;
  kind: 'voice' | 'audio' | 'video';
  durationSec?: number;
  waveform?: number[];
  onProgress?: (percent: number) => void;
}): Promise<MediaAttachment> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('kind', params.kind);
    if (typeof params.durationSec === 'number') {
      form.append('durationSec', String(params.durationSec));
    }
    if (params.waveform && params.waveform.length > 0) {
      form.append('waveform', JSON.stringify(params.waveform));
    }
    form.append('file', params.file, params.filename);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/media/upload');
    xhr.setRequestHeader('Authorization', `Bearer ${params.token}`);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && params.onProgress) {
        params.onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300 && data?.media) {
          resolve(data.media as MediaAttachment);
        } else {
          reject(new Error(data?.error || 'Media upload failed.'));
        }
      } catch {
        reject(new Error('Invalid server response during upload.'));
      }
    };

    xhr.onerror = () => reject(new Error('Network error while uploading media.'));
    xhr.send(form);
  });
}
