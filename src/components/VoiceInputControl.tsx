import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Loader2, Mic, MicOff, RefreshCw, Square, Volume2 } from 'lucide-react';

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
  message?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart?: () => void;
  onaudiostart?: () => void;
  onsoundstart?: () => void;
  onspeechstart?: () => void;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  }
}

export interface VoiceInputControlProps {
  token: string;
  subjectHint?: string;
  providerChoice?: 'auto' | 'gemini' | 'openai_compatible';
  disabled?: boolean;
  onTranscript: (text: string) => void;
}

type VoiceEngine = 'speech' | 'record';
type VoiceStatus = 'idle' | 'listening' | 'transcribing' | 'error';

const BAR_COUNT = 12;
const IDLE_BARS = new Array<number>(BAR_COUNT).fill(18);

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function mapSpeechErrorMessage(errCode: string): string {
  switch (errCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return '麦克风权限被拒绝或受系统限制，请允许浏览器访问麦克风后重试。';
    case 'audio-capture':
      return '未检测到可用麦克风，或当前录音通道被其他应用占用。';
    case 'network':
      return '浏览器语音识别服务连接失败（常见于国内安卓/WebView 环境）。';
    case 'no-speech':
      return '刚才没有检测到清晰人声，请靠近麦克风重试。';
    case 'aborted':
      return '语音监听已停止。';
    default:
      return `浏览器实时语音识别不可用（${errCode || '未知原因'}）。`;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取录音数据失败'));
    reader.readAsDataURL(blob);
  });
}

export const VoiceInputControl: React.FC<VoiceInputControlProps> = ({
  token,
  subjectHint,
  providerChoice,
  disabled = false,
  onTranscript,
}) => {
  const hasSpeechRecognition =
    typeof window !== 'undefined' &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const hasMediaRecorder =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  // Prefer cloud MediaRecorder transcription on mobile browsers/WebViews where WebSpeech often fails silently
  const isLikelyMobile =
    typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

  const [engine, setEngine] = useState<VoiceEngine>(() => {
    if (!hasSpeechRecognition && hasMediaRecorder) return 'record';
    if (isLikelyMobile && hasMediaRecorder) return 'record';
    return hasSpeechRecognition ? 'speech' : 'record';
  });

  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [bars, setBars] = useState<number[]>(IDLE_BARS);
  const [livePreview, setLivePreview] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [textModelUnsupported, setTextModelUnsupported] = useState(false);
  const [canRetryBlob, setCanRetryBlob] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const speechPulseTimerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const lastAudioBlobRef = useRef<{ blob: Blob; mimeType: string } | null>(null);
  const speechGotResultRef = useRef(false);
  const startedAtRef = useRef(0);
  const cancelledRef = useRef(false);

  const cleanupTimersAndAudio = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (speechPulseTimerRef.current !== null) {
      window.clearInterval(speechPulseTimerRef.current);
      speechPulseTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setBars(IDLE_BARS);
  }, []);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          cancelledRef.current = true;
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupTimersAndAudio();
    };
  }, [cleanupTimersAndAudio]);

  const startElapsedClock = () => {
    startedAtRef.current = Date.now();
    setElapsedSec(0);
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 500);
  };

  const transcribeAudioBlob = useCallback(
    async (blob: Blob, mimeType: string) => {
      setStatus('transcribing');
      setStatusNote('正在上传语音并识别公式/术语...');
      setErrorMsg('');
      setTextModelUnsupported(false);

      try {
        const dataUrl = await blobToDataUrl(blob);
        const resp = await fetch('/api/audio/transcribe', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            audioBase64: dataUrl,
            mimeType,
            subjectHint,
            providerChoice,
          }),
        });
        const data = (await resp.json()) as {
          text?: string;
          error?: string;
          errorCode?: string;
        };
        if (!resp.ok) {
          const msg = data.error || '云端语音转写失败';
          if (
            resp.status === 422 ||
            resp.status === 404 ||
            data.errorCode === 'AUDIO_UNSUPPORTED_TEXT_MODEL' ||
            msg.includes('不支持音频转写')
          ) {
            setTextModelUnsupported(true);
          }
          throw new Error(msg);
        }
        const text = (data.text || '').trim();
        if (!text) {
          setStatus('error');
          setCanRetryBlob(true);
          setErrorMsg('未识别出有效语音，请靠近麦克风清晰口述后重试。');
          setStatusNote('');
          return;
        }
        onTranscript(text);
        setStatus('idle');
        setStatusNote('已将语音转写追加至输入框');
        setCanRetryBlob(false);
        setTextModelUnsupported(false);
        lastAudioBlobRef.current = null;
      } catch (err) {
        setStatus('error');
        setCanRetryBlob(true);
        setErrorMsg(err instanceof Error ? err.message : '语音转写失败，可点击重试');
        setStatusNote('');
      }
    },
    [onTranscript, providerChoice, subjectHint, token]
  );

  const startMediaRecording = async () => {
    if (!hasMediaRecorder) {
      setStatus('error');
      setErrorMsg('当前浏览器/容器不支持网页录音，请点击键盘自带的【麦克风听写】按钮。');
      return;
    }

    setErrorMsg('');
    setLivePreview('');
    setCanRetryBlob(false);
    cancelledRef.current = false;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      mediaStreamRef.current = stream;

      // Pick best mobile/desktop audio mime
      const mimeCandidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ];
      const chosenMime =
        typeof MediaRecorder.isTypeSupported === 'function'
          ? mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || ''
          : '';

      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);
      const actualMime = recorder.mimeType || chosenMime || 'audio/webm';

      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const wasCancelled = cancelledRef.current;
        cleanupTimersAndAudio();
        if (wasCancelled) {
          setStatus('idle');
          setStatusNote('');
          return;
        }
        const blob = new Blob(chunksRef.current, { type: actualMime });
        if (blob.size < 400) {
          setStatus('error');
          setErrorMsg('录音时长过短，请按住或说话 1 秒以上后停止。');
          setStatusNote('');
          return;
        }
        lastAudioBlobRef.current = { blob, mimeType: actualMime };
        void transcribeAudioBlob(blob, actualMime);
      };

      // Live Web Audio Analyser waveform
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const audioCtx = new AudioCtx();
        audioCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(dataArray);
          const nextBars: number[] = [];
          const step = Math.max(1, Math.floor(dataArray.length / BAR_COUNT));
          for (let i = 0; i < BAR_COUNT; i++) {
            const val = dataArray[Math.min(dataArray.length - 1, i * step)] || 0;
            nextBars.push(Math.max(14, Math.min(100, Math.round((val / 255) * 100))));
          }
          setBars(nextBars);
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      }

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setStatus('listening');
      setStatusNote('正在收音，讲完后点击“停止并转写”');
      startElapsedClock();
    } catch (err) {
      cleanupTimersAndAudio();
      setStatus('error');
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setErrorMsg('麦克风权限未授权，请在系统/浏览器权限设置中开启后重试，或用键盘麦克风听写。');
      } else if (name === 'NotFoundError') {
        setErrorMsg('未找到可用麦克风设备。');
      } else {
        setErrorMsg(
          err instanceof Error
            ? `无法开启麦克风：${err.message}`
            : '当前环境无法开启录音，请改用系统输入法语音听写。'
        );
      }
    }
  };

  const startSpeechRecognition = () => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      if (hasMediaRecorder) {
        setEngine('record');
        void startMediaRecording();
      } else {
        setStatus('error');
        setErrorMsg('当前浏览器不支持语音输入，请使用手机输入法自带的【麦克风听写】。');
      }
      return;
    }

    setErrorMsg('');
    setLivePreview('');
    setCanRetryBlob(false);
    speechGotResultRef.current = false;

    const rec = new SpeechRec();
    rec.lang = 'zh-CN';
    rec.continuous = true;
    rec.interimResults = true;

    let pulsePhase = 0;
    const driveSpeechWaveform = (intensity: number) => {
      pulsePhase += 0.6;
      setBars(
        Array.from({ length: BAR_COUNT }, (_, idx) =>
          Math.max(
            18,
            Math.min(
              100,
              Math.round(
                28 + intensity * 55 * Math.abs(Math.sin(pulsePhase + idx * 0.55))
              )
            )
          )
        )
      );
    };

    rec.onstart = () => {
      setStatus('listening');
      setStatusNote('正在聆听，请清晰口述题目或卡壳步骤...');
      startElapsedClock();
      speechPulseTimerRef.current = window.setInterval(() => {
        driveSpeechWaveform(0.25);
      }, 180);
    };

    rec.onaudiostart = () => {
      setStatusNote('麦克风已激活，正在实时收音...');
      driveSpeechWaveform(0.45);
    };

    rec.onspeechstart = () => {
      setStatusNote('检测到语音输入，正在实时转写...');
      driveSpeechWaveform(0.95);
    };

    rec.onresult = (event) => {
      let finalChunk = '';
      let interimChunk = '';
      const startIdx = typeof event.resultIndex === 'number' ? event.resultIndex : 0;
      for (let i = startIdx; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = (res?.[0]?.transcript || '').trim();
        if (!transcript) continue;
        if (res.isFinal) {
          finalChunk += `${finalChunk ? ' ' : ''}${transcript}`;
        } else {
          interimChunk += transcript;
        }
      }

      if (finalChunk || interimChunk) {
        speechGotResultRef.current = true;
        driveSpeechWaveform(1);
      }
      setLivePreview(interimChunk);
      if (finalChunk) {
        onTranscript(finalChunk);
      }
    };

    rec.onerror = (event) => {
      cleanupTimersAndAudio();
      recognitionRef.current = null;
      const errCode = event?.error || '';
      if (errCode === 'aborted' && speechGotResultRef.current) {
        setStatus('idle');
        setLivePreview('');
        return;
      }
      setStatus('error');
      setLivePreview('');
      setStatusNote('');
      setErrorMsg(
        `${mapSpeechErrorMessage(errCode)}${
          hasMediaRecorder ? ' 可切换“录音云转写”模式重试。' : ''
        }`
      );
    };

    rec.onend = () => {
      cleanupTimersAndAudio();
      recognitionRef.current = null;
      setLivePreview('');
      setStatus((prev) => {
        if (prev === 'error') return 'error';
        const heldMs = Date.now() - startedAtRef.current;
        if (!speechGotResultRef.current && heldMs >= 900) {
          setErrorMsg(
            `实时听写未返回任何文字（手机浏览器/WebView 常见限制）。${
              hasMediaRecorder
                ? '建议点击下方“切到录音转写”后重录。'
                : '建议使用系统键盘自带麦克风听写。'
            }`
          );
          return 'error';
        }
        return 'idle';
      });
    };

    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {
      cleanupTimersAndAudio();
      recognitionRef.current = null;
      setStatus('error');
      setErrorMsg('启动浏览器听写失败，请点击重试或切到录音转写模式。');
    }
  };

  const handleToggleMic = () => {
    if (disabled || status === 'transcribing') return;

    if (status === 'listening') {
      if (engine === 'speech') {
        try {
          recognitionRef.current?.stop();
        } catch {
          cleanupTimersAndAudio();
          setStatus('idle');
        }
      } else if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        cancelledRef.current = false;
        mediaRecorderRef.current.stop();
      }
      return;
    }

    if (engine === 'speech') {
      startSpeechRecognition();
    } else {
      void startMediaRecording();
    }
  };

  const handleCancelRecording = () => {
    if (engine === 'record' && mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      cancelledRef.current = true;
      mediaRecorderRef.current.stop();
    } else if (engine === 'speech' && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      cleanupTimersAndAudio();
      setStatus('idle');
    }
    setStatusNote('');
    setLivePreview('');
  };

  const switchEngine = (next: VoiceEngine) => {
    if (status === 'listening' || status === 'transcribing') return;
    setEngine(next);
    setErrorMsg('');
    setStatusNote('');
    setStatus('idle');
  };

  return (
    <div className="space-y-2">
      {/* Main action row */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleToggleMic}
          disabled={disabled || status === 'transcribing' || (!hasSpeechRecognition && !hasMediaRecorder)}
          className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 ${
            status === 'listening'
              ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-600 shadow-sm'
              : status === 'transcribing'
              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
              : 'bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] border-[var(--border-subtle)]'
          }`}
        >
          {status === 'transcribing' ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              正在转写语音...
            </>
          ) : status === 'listening' ? (
            <>
              <Square className="w-3 h-3 fill-current" />
              {engine === 'record'
                ? `停止并转写 (${formatDuration(elapsedSec)})`
                : `结束听写 (${formatDuration(elapsedSec)})`}
            </>
          ) : (
            <>
              {hasSpeechRecognition || hasMediaRecorder ? (
                <Mic className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <MicOff className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              )}
              {engine === 'record' ? '录音语音转写' : '语音输入题目'}
            </>
          )}
        </button>

        {/* Engine Switcher when both SpeechRecognition and MediaRecorder are available */}
        {hasSpeechRecognition && hasMediaRecorder && status === 'idle' && (
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => switchEngine('speech')}
              className={`px-2 py-1 rounded-md font-medium cursor-pointer whitespace-nowrap transition-colors ${
                engine === 'speech'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              实时听写
            </button>
            <button
              type="button"
              onClick={() => switchEngine('record')}
              className={`px-2 py-1 rounded-md font-medium cursor-pointer whitespace-nowrap transition-colors ${
                engine === 'record'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              录音云转写
            </button>
          </div>
        )}

        {status === 'listening' && (
          <button
            type="button"
            onClick={handleCancelRecording}
            className="min-h-[36px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer whitespace-nowrap"
          >
            取消
          </button>
        )}
      </div>

      {/* Live Waveform & Status Feedback */}
      {status === 'listening' && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
              <span className="text-xs font-medium text-rose-700 dark:text-rose-300 truncate">
                {statusNote || '正在收音中...'}
              </span>
            </div>
            <span className="text-xs font-mono font-semibold text-rose-700 dark:text-rose-300 shrink-0">
              {formatDuration(elapsedSec)}
            </span>
          </div>

          {/* Real-time reactive bar meter */}
          <div className="h-7 flex items-end gap-1 px-1" aria-label="实时音量波形">
            {bars.map((heightPct, idx) => (
              <div
                key={idx}
                style={{ height: `${heightPct}%` }}
                className="flex-1 rounded-full bg-rose-500/80 transition-[height] duration-75"
              />
            ))}
          </div>

          {livePreview && (
            <div className="text-xs text-[var(--text-primary)] bg-[var(--bg-surface)] rounded-lg px-2.5 py-1.5 border border-[var(--border-subtle)]">
              <span className="text-[11px] text-[var(--text-muted)] mr-1.5">实时识别:</span>
              {livePreview}
            </div>
          )}
        </div>
      )}

      {status === 'transcribing' && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-300">
          <Volume2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 animate-pulse shrink-0" />
          <span>{statusNote || '正在识别语音内容...'}</span>
        </div>
      )}

      {status === 'idle' && statusNote && !errorMsg && (
        <p className="text-[11px] text-emerald-700 dark:text-emerald-400">{statusNote}</p>
      )}

      {errorMsg && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-2 ${
            textModelUnsupported
              ? 'border-sky-500/30 bg-sky-500/10 text-[var(--text-primary)]'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
          }`}
        >
          <p className="font-medium leading-relaxed">{errorMsg}</p>

          {/* Clear System-Keyboard Dictation Guide so users never mistake model capability for a broken mic */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 space-y-1 text-[11px] text-[var(--text-secondary)]">
            <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
              <Keyboard className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
              <span>推荐直接用「系统键盘听写」（本地极速免等待，非软件故障）</span>
            </div>
            <p className="leading-relaxed">
              1. 点击下方文字输入框呼出手机键盘；2. 点击键盘右下角/工具栏上的「麦克风」图标（iOS 原生听写、搜狗/讯飞/微信输入法均支持），说出题目或卡壳点即可秒速上屏。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canRetryBlob && lastAudioBlobRef.current && (
              <button
                type="button"
                onClick={() => {
                  const last = lastAudioBlobRef.current;
                  if (last) void transcribeAudioBlob(last.blob, last.mimeType);
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3 h-3" />
                重试云端转写
              </button>
            )}
            {engine === 'speech' && hasMediaRecorder && (
              <button
                type="button"
                onClick={() => {
                  setEngine('record');
                  setErrorMsg('');
                  setTextModelUnsupported(false);
                  void startMediaRecording();
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Mic className="w-3 h-3" />
                改用录音转写
              </button>
            )}
            {engine === 'record' && hasSpeechRecognition && (
              <button
                type="button"
                onClick={() => {
                  setEngine('speech');
                  setErrorMsg('');
                  setTextModelUnsupported(false);
                  startSpeechRecognition();
                }}
                className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Mic className="w-3 h-3" />
                切到浏览器实时听写
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleMic}
              className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              重新收音
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
