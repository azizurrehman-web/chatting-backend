import { useState, type FormEvent } from 'react';
import { MessageSquare, PhoneCall, Mic, Video } from 'lucide-react';

interface JoinModalProps {
  onJoin: (displayName: string) => Promise<void>;
  error?: string | null;
  loading?: boolean;
}

export function JoinModal({ onJoin, error, loading }: JoinModalProps) {
  const [name, setName] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length < 2) return;
    await onJoin(trimmed);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-6 py-12">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mb-6">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">PulseWire</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Enter a display name to connect to the live Express and Socket.io server for text chat,
            voice notes, audio and video clips, and WebRTC calls.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="displayName" className="block text-sm font-medium text-slate-700">
              Display name
            </label>
            <input
              id="displayName"
              type="text"
              autoFocus
              required
              minLength={2}
              maxLength={32}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Alex Rivera"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-rose-600">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading || name.trim().length < 2}
            className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? 'Connecting…' : 'Join workspace'}
          </button>
        </form>

        <div className="mt-8 border-t border-slate-100 pt-5 grid grid-cols-2 gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-slate-400 shrink-0" />
            <span>Rooms & direct chat</span>
          </div>
          <div className="flex items-center gap-2">
            <Mic className="h-4 w-4 text-slate-400 shrink-0" />
            <span>Voice notes & audio</span>
          </div>
          <div className="flex items-center gap-2">
            <Video className="h-4 w-4 text-slate-400 shrink-0" />
            <span>Video clips & rooms</span>
          </div>
          <div className="flex items-center gap-2">
            <PhoneCall className="h-4 w-4 text-slate-400 shrink-0" />
            <span>WebRTC calling</span>
          </div>
        </div>
      </div>
    </div>
  );
}
