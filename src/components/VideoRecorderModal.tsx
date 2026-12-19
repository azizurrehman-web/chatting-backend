import { useCallback, useEffect, useRef, useState } from 'react';
import { X, Video, Square, RotateCcw, Send } from 'lucide-react';
import { extensionForMime, formatDuration, pickSupportedVideoMime } from '../lib/media.ts';

interface VideoRecorderModalProps {
  onClose: () => void;
  onSend: (blob: Blob, filename: string, durationSec: number) => Promise<void>;
}

export function VideoRecorderModal({ onClose, onSend }: VideoRecorderModalProps) {
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);

  const [state, setState] = useState<'initializing' | 'ready' | 'recording' | 'review' | 'sending'>(
    'initializing'
  );
  const [error, setError] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState('video/webm');

  const stopTracks = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const initCamera = useCallback(async () => {
    setError(null);
    setState('initializing');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: true,
      });
      streamRef.current = stream;
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
      }
      setState('ready');
    } catch {
      setError('Camera or microphone access was denied. Check browser permissions and try again.');
      setState('ready');
    }
  }, []);

  useEffect(() => {
    void initCamera();
    return () => {
      stopTimer();
      stopTracks();
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
    };
  }, []);

  const startRecording = () => {
    if (!streamRef.current) return;
    chunksRef.current = [];
    const chosen = pickSupportedVideoMime();
    setMimeType(chosen || 'video/webm');

    const recorder = chosen
      ? new MediaRecorder(streamRef.current, { mimeType: chosen })
      : new MediaRecorder(streamRef.current);

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };
    recorder.onstop = () => {
      const finalMime = recorder.mimeType || chosen || 'video/webm';
      const blob = new Blob(chunksRef.current, { type: finalMime });
      const url = URL.createObjectURL(blob);
      setMimeType(finalMime);
      setRecordedBlob(blob);
      setRecordedUrl(url);
      stopTracks();
      setState('review');
    };

    recorderRef.current = recorder;
    startTimeRef.current = Date.now();
    setElapsedSec(0);
    recorder.start(200);
    setState('recording');

    timerRef.current = window.setInterval(() => {
      setElapsedSec((Date.now() - startTimeRef.current) / 1000);
    }, 200);
  };

  const stopRecording = () => {
    stopTimer();
    const rec = recorderRef.current;
    if (rec && rec.state === 'recording') {
      rec.stop();
    }
  };

  const handleRetake = () => {
    if (recordedUrl) URL.revokeObjectURL(recordedUrl);
    setRecordedBlob(null);
    setRecordedUrl(null);
    setElapsedSec(0);
    void initCamera();
  };

  const handleSend = async () => {
    if (!recordedBlob) return;
    setState('sending');
    setError(null);
    try {
      const ext = extensionForMime(mimeType, 'webm');
      await onSend(recordedBlob, `video-clip-${Date.now()}.${ext}`, elapsedSec);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send video clip.');
      setState('review');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white overflow-hidden shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Video className="h-4 w-4 text-blue-600" />
            <h2 className="text-sm font-semibold text-slate-900">Record video message</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close video recorder"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative aspect-video bg-slate-950">
          {state === 'review' || state === 'sending' ? (
            recordedUrl ? (
              <video
                src={recordedUrl}
                controls
                className="h-full w-full object-contain bg-black"
              />
            ) : null
          ) : (
            <video
              ref={previewVideoRef}
              autoPlay
              muted
              playsInline
              className="h-full w-full object-cover -scale-x-100"
            />
          )}

          {state === 'recording' && (
            <div className="absolute left-3 top-3 flex items-center gap-2 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white font-mono tabular-nums">
              <span>REC</span>
              <span aria-hidden="true">·</span>
              <span>{formatDuration(elapsedSec)}</span>
            </div>
          )}

          {error && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/85 p-6 text-center text-sm text-white">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-5 py-4 bg-white">
          <div className="text-xs text-slate-500 font-mono tabular-nums">
            {state === 'initializing' && 'Requesting camera…'}
            {state === 'ready' && 'Ready to record'}
            {state === 'recording' && `Recording ${formatDuration(elapsedSec)}`}
            {state === 'review' && `Clip length ${formatDuration(elapsedSec)}`}
            {state === 'sending' && 'Uploading video clip…'}
          </div>

          <div className="flex items-center gap-2">
            {(state === 'ready' || state === 'initializing') && (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!streamRef.current}
                  onClick={startRecording}
                  className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Video className="h-4 w-4" />
                  <span>Start recording</span>
                </button>
              </>
            )}

            {state === 'recording' && (
              <button
                type="button"
                onClick={stopRecording}
                className="flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop</span>
              </button>
            )}

            {(state === 'review' || state === 'sending') && (
              <>
                <button
                  type="button"
                  disabled={state === 'sending'}
                  onClick={handleRetake}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Retake</span>
                </button>
                <button
                  type="button"
                  disabled={state === 'sending'}
                  onClick={handleSend}
                  className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                  <span>{state === 'sending' ? 'Sending…' : 'Send clip'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
