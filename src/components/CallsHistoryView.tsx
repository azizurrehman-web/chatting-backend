import { useMemo, useState } from 'react';
import { Phone, Video, RefreshCw, Search } from 'lucide-react';
import type { CallKind, CallLogEntry, OnlineUser } from '../types.ts';
import { formatDateTime, formatDuration } from '../lib/media.ts';

interface CallsHistoryViewProps {
  calls: CallLogEntry[];
  loading: boolean;
  currentUserId: string;
  onlineUsers: OnlineUser[];
  onRefresh: () => void;
  onStartDirectCall: (targetUser: OnlineUser, kind: CallKind) => void;
  onJoinRoomCall: (roomId: string, roomName: string, kind: CallKind) => void;
}

export function CallsHistoryView({
  calls,
  loading,
  currentUserId,
  onlineUsers,
  onRefresh,
  onStartDirectCall,
  onJoinRoomCall,
}: CallsHistoryViewProps) {
  const [query, setQuery] = useState('');
  const [filterKind, setFilterKind] = useState<'all' | 'audio' | 'video'>('all');

  const filtered = useMemo(() => {
    return calls.filter((entry) => {
      if (filterKind !== 'all' && entry.kind !== filterKind) return false;
      if (!query.trim()) return true;
      const q = query.toLowerCase();
      return (
        entry.callerName.toLowerCase().includes(q) ||
        (entry.targetUserName ?? '').toLowerCase().includes(q) ||
        (entry.roomName ?? '').toLowerCase().includes(q) ||
        entry.status.toLowerCase().includes(q)
      );
    });
  }, [calls, filterKind, query]);

  return (
    <div className="mx-auto flex h-full w-full max-w-6xl flex-col px-6 py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Call log</h1>
          <p className="mt-1 text-sm text-slate-600">
            Persisted history of direct and group audio/video calls routed through the signaling server.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-2 self-start rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1 self-start rounded-lg bg-slate-100 p-1">
          {(['all', 'audio', 'video'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilterKind(tab)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                filterKind === tab
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by participant or room"
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
        </div>
      </div>

      <div className="mt-5 flex-1 overflow-auto rounded-xl border border-slate-200 bg-white">
        {loading && calls.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading call logs…</div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-12 text-center">
            <p className="text-sm font-medium text-slate-900">No calls recorded yet</p>
            <p className="mt-1 max-w-sm text-sm text-slate-500">
              Start an audio or video call from any room or click an online user in the Chat view to log your first session.
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Participant / Room</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Duration</th>
                <th className="px-4 py-3 text-right">Started</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((entry) => {
                const isRoom = entry.mode === 'room';
                const peerId = entry.callerId === currentUserId ? entry.targetUserId : entry.callerId;
                const peerName =
                  entry.callerId === currentUserId ? entry.targetUserName : entry.callerName;
                const onlinePeer = peerId
                  ? onlineUsers.find((u) => u.id === peerId && u.id !== currentUserId)
                  : undefined;

                const statusText =
                  entry.status === 'active'
                    ? 'Active'
                    : entry.status === 'ringing'
                      ? 'Ringing'
                      : entry.status === 'ended'
                        ? 'Completed'
                        : entry.status === 'rejected'
                          ? 'Declined'
                          : entry.status === 'cancelled'
                            ? 'Cancelled'
                            : entry.status === 'busy'
                              ? 'Busy'
                              : 'Missed';

                return (
                  <tr key={entry.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {isRoom ? `#${entry.roomName ?? entry.roomId}` : peerName ?? entry.callerName}
                      <div className="text-xs font-normal text-slate-500">
                        {isRoom
                          ? `Group call · started by ${entry.callerName}`
                          : entry.callerId === currentUserId
                            ? 'Outgoing'
                            : 'Incoming'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-600 capitalize">{entry.kind}</td>
                    <td className="px-4 py-3 text-slate-600">{statusText}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">
                      {formatDuration(entry.durationSec)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-500 tabular-nums">
                      {formatDateTime(entry.startedAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {isRoom && entry.roomId ? (
                        <button
                          type="button"
                          onClick={() =>
                            onJoinRoomCall(entry.roomId!, entry.roomName ?? entry.roomId!, entry.kind)
                          }
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          {entry.kind === 'video' ? (
                            <Video className="h-3.5 w-3.5" />
                          ) : (
                            <Phone className="h-3.5 w-3.5" />
                          )}
                          <span>Join</span>
                        </button>
                      ) : onlinePeer ? (
                        <button
                          type="button"
                          onClick={() => onStartDirectCall(onlinePeer, entry.kind)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          {entry.kind === 'video' ? (
                            <Video className="h-3.5 w-3.5" />
                          ) : (
                            <Phone className="h-3.5 w-3.5" />
                          )}
                          <span>Call again</span>
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">Offline</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
