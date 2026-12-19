import { useEffect, useRef, useState } from 'react';
import { Play, Pause, Download, Volume2 } from 'lucide-react';
import type { MediaAttachment } from '../types.ts';
import { formatBytes, formatDuration } from '../lib/media.ts';

interface AudioMessagePlayerProps {
  media: MediaAttachment;
  isOwn: boolean;
}

const DEFAULT_BARS = [
  0.22, 0.4, 0.65, 0.5, 0.85, 0.72, 0.36, 0.6, 0.9, 0.54, 0.42, 0.75, 0.62, 0.3,
  0.48, 0.8, 0.92, 0.55, 0.38, 0.68, 0.5, 0.76, 0.44, 0.28,
];

export function AudioMessagePlayer({ media, isOwn }: AudioMessagePlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(media.durationSec ?? 0);

  const bars = media.waveform && media.waveform.length >= 8 ? media.waveform : DEFAULT_BARS;
  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    const onTimeUpdate = () => setCurrentTime(el.currentTime);
    const onLoadedMeta = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setDuration(el.duration);
      }
    };
    const onEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
    };
    const onPause = () => setIsPlaying(false);
    const onPlay = () => setIsPlaying(true);

    el.addEventListener('timeupdate', onTimeUpdate);
    el.addEventListener('loadedmetadata', onLoadedMeta);
    el.addEventListener('ended', onEnded);
    el.addEventListener('pause', onPause);
    el.addEventListener('play', onPlay);
    return () => {
      el.removeEventListener('timeupdate', onTimeUpdate);
      el.removeEventListener('loadedmetadata', onLoadedMeta);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('play', onPlay);
    };
  }, []);

  const togglePlay = async () => {
    const el = audioRef.current;
    if (!el) return;
    if (isPlaying) {
      el.pause();
    } else {
      try {
        await el.play();
      } catch {
        setIsPlaying(false);
      }
    }
  };

  const handleSeek = (ratio: number) => {
    const el = audioRef.current;
    if (!el || duration <= 0) return;
    const target = Math.max(0, Math.min(duration, ratio * duration));
    el.currentTime = target;
    setCurrentTime(target);
  };

  const isVoice = media.kind === 'voice';

  return (
    <div
      className={`min-w-[230px] max-w-[320px] rounded-lg px-3 py-2.5 ${
        isOwn
          ? 'bg-blue-700/40 text-white'
          : 'bg-slate-100 text-slate-900'
      }`}
    >
      <audio ref={audioRef} src={media.url} preload="metadata" className="hidden" />

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
            isOwn
              ? 'bg-white text-blue-700 hover:bg-blue-50'
              : 'bg-blue-600 text-white hover:bg-blue-700'
          }`}
        >
          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
        </button>

        <div className="flex flex-1 flex-col gap-1.5 min-w-0">
          {isVoice ? (
            <div className="flex h-7 items-center gap-[3px]">
              {bars.map((amp, idx) => {
                const ratio = idx / Math.max(1, bars.length - 1);
                const active = ratio <= progress;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSeek(ratio)}
                    aria-label={`Seek to ${Math.round(ratio * 100)}%`}
                    className="flex h-full flex-1 items-center justify-center"
                  >
                    <span
                      style={{ height: `${Math.round(Math.max(0.18, amp) * 100)}%` }}
                      className={`w-full max-w-[3px] rounded-full transition-colors ${
                        active
                          ? isOwn
                            ? 'bg-white'
                            : 'bg-blue-600'
                          : isOwn
                            ? 'bg-white/40'
                            : 'bg-slate-300'
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <Volume2 className={`h-3.5 w-3.5 shrink-0 ${isOwn ? 'text-blue-100' : 'text-slate-500'}`} />
                <span className="truncate text-xs font-medium">{media.originalName}</span>
              </div>
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={currentTime}
                onChange={(e) => handleSeek(duration > 0 ? Number(e.target.value) / duration : 0)}
                aria-label="Audio playback position"
                className="h-1.5 w-full cursor-pointer accent-blue-600"
              />
            </div>
          )}

          <div
            className={`flex items-center justify-between text-[11px] font-mono tabular-nums ${
              isOwn ? 'text-blue-100' : 'text-slate-500'
            }`}
          >
            <span>
              {formatDuration(isPlaying ? currentTime : currentTime > 0 ? currentTime : duration)}
              {!isVoice && duration > 0 ? ` / ${formatDuration(duration)}` : ''}
            </span>
            <div className="flex items-center gap-2">
              <span>{formatBytes(media.size)}</span>
              <a
                href={media.url}
                download={media.originalName}
                aria-label="Download audio file"
                className={`hover:opacity-100 opacity-80 ${isOwn ? 'text-white' : 'text-slate-700'}`}
              >
                <Download className="h-3 w-3" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
