import type {
  AudioInputDeviceInfo,
  MicDiagnosticCheck,
  MicDiagnosticReport,
} from '../shared/types';
import { babymonsterClient } from './apiClient';

interface SpeechRecognitionEventLike {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
  resultIndex: number;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

export type VoiceEngineMode = 'auto' | 'gemini_audio' | 'web_speech';
export type VoicePhase = 'idle' | 'listening' | 'transcribing' | 'error';

export function isWebSpeechSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function isMediaRecorderSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return Boolean(
    typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof MediaRecorder !== 'undefined',
  );
}

export function isSpeechRecognitionSupported(): boolean {
  return isMediaRecorderSupported() || isWebSpeechSupported();
}

export function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Ignore probe error
    }
  }
  return 'audio/webm';
}

export function describeMicrophoneError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission was denied. Enable microphone access in Windows Settings > Privacy & security > Microphone ("Let desktop apps access your microphone") and allow access in the app.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone input device was detected. Connect a microphone or check Windows Sound input settings.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The selected microphone is currently busy or blocked by another application or audio driver. Close other recording apps or choose a different microphone in Settings.';
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'The selected microphone device is no longer available. Select "System Default" or another active microphone in Settings.';
  }
  if (name === 'SecurityError') {
    return 'Microphone access requires a trusted Electron window or secure HTTPS/localhost context.';
  }
  return msg || 'Unable to access microphone input.';
}

export async function queryBrowserMicPermission(): Promise<'granted' | 'denied' | 'prompt' | 'unknown'> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'unknown';
  }
  try {
    const status = await navigator.permissions.query({
      name: 'microphone' as PermissionName,
    });
    if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') {
      return status.state;
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices.filter((d) => d.kind === 'audioinput');
    return audioInputs.map((d, idx) => ({
      deviceId: d.deviceId,
      label: d.label?.trim() || (d.deviceId === 'default' ? 'System Default Microphone' : `Microphone ${idx + 1}`),
      isDefault: d.deviceId === 'default' || idx === 0,
    }));
  } catch {
    return [];
  }
}

function buildAudioConstraints(deviceId?: string): MediaStreamConstraints {
  const audio: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  if (deviceId && deviceId.trim() && deviceId !== 'default') {
    audio.deviceId = { ideal: deviceId.trim() };
  }
  return { audio, video: false };
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

function releaseMediaResources(stream: MediaStream | null, ctx: AudioContext | null): void {
  if (stream) {
    for (const track of stream.getTracks()) {
      try {
        track.onended = null;
        track.stop();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
  if (ctx) {
    void ctx.close().catch(() => {});
  }
}

export async function runMicrophoneDiagnostics(options?: {
  selectedDeviceId?: string;
  geminiConfigured?: boolean;
}): Promise<MicDiagnosticReport> {
  const checkedAt = new Date().toISOString();
  const checks: MicDiagnosticCheck[] = [];
  let permissionState: MicDiagnosticReport['permissionState'] = 'unknown';
  let selectedDeviceLabel: string | null = null;
  let detectedRmsLevel = 0;
  let guidance: string | null = null;

  const [browserPerm, hostMicInfo] = await Promise.all([
    queryBrowserMicPermission(),
    babymonsterClient.getMicPermissionStatus().catch(() => ({
      electronHandlerConfigured: false,
      platform: 'web',
      windowsPrivacyGuidance:
        'Check Windows Settings > Privacy & security > Microphone and allow desktop apps to access your microphone.',
    })),
  ]);
  permissionState = browserPerm;

  // 1. Permission check
  if (browserPerm === 'denied') {
    checks.push({
      id: 'permission',
      label: 'Microphone Permission',
      status: 'fail',
      detail: 'Microphone permission is blocked by browser or OS policy.',
    });
    guidance = hostMicInfo.windowsPrivacyGuidance;
  } else {
    checks.push({
      id: 'permission',
      label: 'Microphone Permission',
      status: 'pass',
      detail: hostMicInfo.electronHandlerConfigured
        ? `Electron media permission handler active (browser state: ${browserPerm}).`
        : `Browser microphone permission state: ${browserPerm}.`,
    });
  }

  // 2. Device enumeration check
  const devices = await listAudioInputDevices();
  if (devices.length === 0) {
    checks.push({
      id: 'devices',
      label: 'Audio Input Devices',
      status: 'fail',
      detail: 'No audioinput devices reported by navigator.mediaDevices.enumerateDevices().',
    });
  } else {
    const matched = options?.selectedDeviceId
      ? devices.find((d) => d.deviceId === options.selectedDeviceId) ?? devices[0]
      : devices[0];
    selectedDeviceLabel = matched?.label ?? null;
    checks.push({
      id: 'devices',
      label: 'Audio Input Devices',
      status: 'pass',
      detail: `Detected ${devices.length} microphone device(s). Active target: ${selectedDeviceLabel}.`,
    });
  }

  // 3 & 4. Live getUserMedia stream + 900ms real audio level probe (guaranteed cleanup!)
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  if (!navigator.mediaDevices?.getUserMedia) {
    checks.push({
      id: 'stream',
      label: 'Live Audio Stream (getUserMedia)',
      status: 'fail',
      detail: 'navigator.mediaDevices.getUserMedia is unavailable in this environment.',
    });
    checks.push({
      id: 'audio_level',
      label: 'Real-Time Audio Capture Test',
      status: 'fail',
      detail: 'Skipped because getUserMedia is unavailable.',
    });
  } else {
    try {
      stream = await navigator.mediaDevices.getUserMedia(buildAudioConstraints(options?.selectedDeviceId));
      const track = stream.getAudioTracks()[0];
      selectedDeviceLabel = track?.label?.trim() || selectedDeviceLabel || 'Default Microphone';
      permissionState = 'granted';
      checks.push({
        id: 'stream',
        label: 'Live Audio Stream (getUserMedia)',
        status: 'pass',
        detail: `Opened live audio track "${selectedDeviceLabel}" (${track?.readyState ?? 'live'}).`,
      });

      audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const timeDomain = new Float32Array(analyser.fftSize);

      let peakRms = 0;
      const sampleEnd = performance.now() + 900;
      while (performance.now() < sampleEnd) {
        analyser.getFloatTimeDomainData(timeDomain);
        let sq = 0;
        for (let i = 0; i < timeDomain.length; i++) sq += timeDomain[i] * timeDomain[i];
        const rms = Math.sqrt(sq / timeDomain.length);
        if (rms > peakRms) peakRms = rms;
        await new Promise((r) => setTimeout(r, 60));
      }
      detectedRmsLevel = Number(peakRms.toFixed(4));
      checks.push({
        id: 'audio_level',
        label: 'Real-Time Audio Capture Test',
        status: peakRms > 0.002 ? 'pass' : 'warn',
        detail:
          peakRms > 0.002
            ? `Captured live audio signal (peak RMS ${detectedRmsLevel}). Microphone is active.`
            : `Audio stream opened cleanly, but peak signal was silent (${detectedRmsLevel}). Check hardware mute switch or speak during test.`,
      });
    } catch (err) {
      const friendly = describeMicrophoneError(err);
      if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        permissionState = 'denied';
        guidance = hostMicInfo.windowsPrivacyGuidance;
      }
      checks.push({
        id: 'stream',
        label: 'Live Audio Stream (getUserMedia)',
        status: 'fail',
        detail: friendly,
      });
      checks.push({
        id: 'audio_level',
        label: 'Real-Time Audio Capture Test',
        status: 'fail',
        detail: 'Could not measure audio signal because microphone stream failed to open.',
      });
    } finally {
      releaseMediaResources(stream, audioCtx);
    }
  }

  // 5. Speech recognition engine check
  const mediaRecOk = isMediaRecorderSupported();
  const webSpeechOk = isWebSpeechSupported();
  const geminiReady = options?.geminiConfigured !== false;
  if (mediaRecOk && geminiReady) {
    checks.push({
      id: 'speech_engine',
      label: 'Speech Recognition Engine',
      status: 'pass',
      detail: `Gemini Audio Transcription (MediaRecorder + gemini-3.5-transcribe) ready${webSpeechOk ? '; Browser Web Speech fallback also available' : ' (Electron-safe mode)'}.`,
    });
  } else if (webSpeechOk) {
    checks.push({
      id: 'speech_engine',
      label: 'Speech Recognition Engine',
      status: 'warn',
      detail: 'Browser Web Speech API detected, but GEMINI_API_KEY is not configured for Electron-reliable Gemini audio transcription.',
    });
  } else {
    checks.push({
      id: 'speech_engine',
      label: 'Speech Recognition Engine',
      status: 'fail',
      detail: 'Neither MediaRecorder+Gemini nor Browser Web Speech API is available.',
    });
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');

  return {
    checkedAt,
    overall: hasFail ? 'blocked' : hasWarn ? 'degraded' : 'ready',
    permissionState,
    selectedDeviceLabel,
    detectedRmsLevel,
    checks,
    guidance,
  };
}

export interface RecordingTestResult {
  ok: boolean;
  bytesCaptured: number;
  rmsPeak: number;
  mimeType: string;
  transcript: string;
  modelUsed?: string;
  error?: string;
}

export async function recordVoiceTestSample(options: {
  selectedDeviceId?: string;
  durationMs?: number;
  onAmplitude?: (level: number) => void;
}): Promise<RecordingTestResult> {
  const durationMs = Math.min(6000, Math.max(1500, options.durationMs ?? 3000));
  const mimeType = pickSupportedAudioMimeType();

  if (!isMediaRecorderSupported()) {
    return {
      ok: false,
      bytesCaptured: 0,
      rmsPeak: 0,
      mimeType,
      transcript: '',
      error: 'MediaRecorder is not supported in this browser runtime.',
    };
  }

  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let rafId: number | null = null;

  try {
    stream = await navigator.mediaDevices.getUserMedia(buildAudioConstraints(options.selectedDeviceId));
    audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    const timeData = new Float32Array(analyser.fftSize);
    let rmsPeak = 0;
    let recording = true;

    const sampleLoop = () => {
      if (!recording) return;
      analyser.getFloatTimeDomainData(timeData);
      let sq = 0;
      for (let i = 0; i < timeData.length; i++) sq += timeData[i] * timeData[i];
      const rms = Math.sqrt(sq / timeData.length);
      if (rms > rmsPeak) rmsPeak = rms;
      options.onAmplitude?.(Math.min(1, rms * 5));
      rafId = requestAnimationFrame(sampleLoop);
    };
    rafId = requestAnimationFrame(sampleLoop);

    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const stoppedPromise = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });

    recorder.start(250);
    await new Promise((r) => setTimeout(r, durationMs));
    recording = false;
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    await stoppedPromise;

    const blob = new Blob(chunks, { type: mimeType });
    if (blob.size < 400) {
      return {
        ok: false,
        bytesCaptured: blob.size,
        rmsPeak: Number(rmsPeak.toFixed(4)),
        mimeType,
        transcript: '',
        error: 'Captured audio buffer was empty. Check that your microphone is unmuted.',
      };
    }

    const base64 = await blobToBase64(blob);
    const transcribed = await babymonsterClient.transcribeAudio(base64, mimeType);
    return {
      ok: true,
      bytesCaptured: blob.size,
      rmsPeak: Number(rmsPeak.toFixed(4)),
      mimeType,
      transcript: transcribed.transcript,
      modelUsed: transcribed.modelUsed,
    };
  } catch (err) {
    return {
      ok: false,
      bytesCaptured: 0,
      rmsPeak: 0,
      mimeType,
      transcript: '',
      error: describeMicrophoneError(err),
    };
  } finally {
    if (rafId !== null) cancelAnimationFrame(rafId);
    options.onAmplitude?.(0);
    releaseMediaResources(stream, audioCtx);
  }
}

export function listSpeechVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  return window.speechSynthesis.getVoices();
}

export function stopSpeaking(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export function speakResponse(
  text: string,
  options: { voiceName?: string; rate?: number; onStart?: () => void; onEnd?: () => void },
): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) {
    options.onEnd?.();
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = Math.min(1.6, Math.max(0.7, options.rate ?? 1.0));

  if (options.voiceName) {
    const match = window.speechSynthesis.getVoices().find((v) => v.name === options.voiceName);
    if (match) {
      utterance.voice = match;
    }
  }

  utterance.onstart = () => options.onStart?.();
  utterance.onend = () => options.onEnd?.();
  utterance.onerror = () => options.onEnd?.();

  window.speechSynthesis.speak(utterance);
}

export interface VoiceListenerCallbacks {
  onInterimTranscript: (text: string) => void;
  onFinalTranscript: (text: string) => void;
  onAmplitude: (level: number) => void;
  onStatusChange: (listening: boolean) => void;
  onPhaseChange?: (phase: VoicePhase) => void;
  onError: (message: string) => void;
}

export interface VoiceStartOptions {
  continuous: boolean;
  selectedDeviceId?: string;
  engineMode?: VoiceEngineMode;
}

export class VoiceSessionController {
  private recognition: SpeechRecognitionLike | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: BlobPart[] = [];
  private audioStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private rafId: number | null = null;
  private maxCaptureTimer: ReturnType<typeof setTimeout> | null = null;
  private active = false;
  private starting = false;
  private continuous = false;
  private activeEngine: 'gemini_audio' | 'web_speech' | null = null;
  private currentCallbacks: VoiceListenerCallbacks | null = null;
  private currentOptions: VoiceStartOptions | null = null;
  private detectedSpeechInClip = false;
  private lastSpeechTimestamp = 0;

  public async start(
    optionsOrContinuous: boolean | VoiceStartOptions,
    callbacks: VoiceListenerCallbacks,
  ): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    this.stop();

    const opts: VoiceStartOptions =
      typeof optionsOrContinuous === 'boolean'
        ? { continuous: optionsOrContinuous, engineMode: 'auto' }
        : optionsOrContinuous;

    this.continuous = opts.continuous;
    this.currentCallbacks = callbacks;
    this.currentOptions = opts;

    const preferredEngine: 'gemini_audio' | 'web_speech' =
      opts.engineMode === 'web_speech'
        ? 'web_speech'
        : opts.engineMode === 'gemini_audio'
          ? 'gemini_audio'
          : babymonsterClient.isElectron() || !isWebSpeechSupported()
            ? 'gemini_audio'
            : 'gemini_audio'; // Prefer reliable MediaRecorder + Gemini transcription across Electron & browsers

    try {
      if (preferredEngine === 'web_speech' && isWebSpeechSupported()) {
        await this.startWebSpeech(opts, callbacks);
      } else if (isMediaRecorderSupported()) {
        await this.startMediaRecorderGemini(opts, callbacks);
      } else if (isWebSpeechSupported()) {
        await this.startWebSpeech(opts, callbacks);
      } else {
        callbacks.onPhaseChange?.('error');
        callbacks.onStatusChange(false);
        callbacks.onError(
          'Microphone recording and speech recognition are not available in this browser runtime.',
        );
      }
    } finally {
      this.starting = false;
    }
  }

  /**
   * For MediaRecorder mode: stops recording cleanly and triggers Gemini transcription immediately.
   * For Web Speech mode: stops recognition cleanly.
   */
  public finishRecordingAndTranscribe(): void {
    if (this.activeEngine === 'gemini_audio' && this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        this.stop();
      }
      return;
    }
    this.stop();
  }

  private async startMediaRecorderGemini(
    opts: VoiceStartOptions,
    callbacks: VoiceListenerCallbacks,
  ): Promise<void> {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(buildAudioConstraints(opts.selectedDeviceId));
    } catch (err) {
      callbacks.onPhaseChange?.('error');
      callbacks.onStatusChange(false);
      callbacks.onError(describeMicrophoneError(err));
      return;
    }

    const mimeType = pickSupportedAudioMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType });
    } catch {
      recorder = new MediaRecorder(stream);
    }

    this.audioStream = stream;
    this.mediaRecorder = recorder;
    this.recordedChunks = [];
    this.active = true;
    this.activeEngine = 'gemini_audio';
    this.detectedSpeechInClip = false;
    this.lastSpeechTimestamp = performance.now();

    // Detect unexpected microphone disconnect (USB unplug / Bluetooth drop)
    for (const track of stream.getAudioTracks()) {
      track.onended = () => {
        if (!this.active) return;
        this.stop();
        callbacks.onPhaseChange?.('error');
        callbacks.onStatusChange(false);
        callbacks.onError('Microphone disconnected during recording. Reconnect your device and try again.');
      };
    }

    // Live RMS audio metering + automatic end-of-speech silence detection
    try {
      this.audioContext = new AudioContext();
      const source = this.audioContext.createMediaStreamSource(stream);
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const timeData = new Float32Array(analyser.fftSize);
      const startedAt = performance.now();

      const sample = () => {
        if (!this.active || this.activeEngine !== 'gemini_audio') return;
        analyser.getFloatTimeDomainData(timeData);
        let sq = 0;
        for (let i = 0; i < timeData.length; i++) sq += timeData[i] * timeData[i];
        const rms = Math.sqrt(sq / timeData.length);
        callbacks.onAmplitude(Math.min(1, rms * 5.2));

        const now = performance.now();
        if (rms > 0.018) {
          this.detectedSpeechInClip = true;
          this.lastSpeechTimestamp = now;
        } else if (
          this.detectedSpeechInClip &&
          now - this.lastSpeechTimestamp > 1900 &&
          now - startedAt > 1800
        ) {
          // User finished speaking — stop and transcribe automatically
          this.finishRecordingAndTranscribe();
          return;
        }
        this.rafId = requestAnimationFrame(sample);
      };
      this.rafId = requestAnimationFrame(sample);
    } catch {
      // Metering is optional; recording still proceeds
    }

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.recordedChunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      this.stop();
      callbacks.onPhaseChange?.('error');
      callbacks.onStatusChange(false);
      callbacks.onError('Audio recorder encountered an error capturing microphone input.');
    };

    recorder.onstop = async () => {
      const chunks = [...this.recordedChunks];
      const wasActive = this.active;
      const shouldContinue = this.continuous && wasActive;
      this.cleanupCaptureHardwareOnly();

      if (!wasActive) {
        callbacks.onStatusChange(false);
        callbacks.onPhaseChange?.('idle');
        return;
      }

      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size < 450) {
        callbacks.onStatusChange(false);
        callbacks.onPhaseChange?.('idle');
        callbacks.onError('No audio was captured. Speak clearly or click Stop after finishing your command.');
        return;
      }

      callbacks.onStatusChange(false);
      callbacks.onPhaseChange?.('transcribing');
      callbacks.onInterimTranscript('Transcribing voice command via Gemini...');

      try {
        const base64 = await blobToBase64(blob);
        const res = await babymonsterClient.transcribeAudio(base64, mimeType);
        const transcript = res.transcript.trim();
        callbacks.onInterimTranscript('');
        if (!transcript) {
          callbacks.onPhaseChange?.('idle');
          callbacks.onError('No speech detected in recording. Please speak closer to the microphone and try again.');
        } else {
          callbacks.onPhaseChange?.('idle');
          callbacks.onFinalTranscript(transcript);
        }
      } catch (err) {
        callbacks.onInterimTranscript('');
        callbacks.onPhaseChange?.('error');
        callbacks.onError(err instanceof Error ? err.message : 'Failed to transcribe speech.');
      }

      if (shouldContinue && this.currentOptions && this.currentCallbacks) {
        setTimeout(() => {
          if (this.continuous && !this.active && !this.starting) {
            void this.start(this.currentOptions!, this.currentCallbacks!);
          }
        }, 700);
      }
    };

    // Safety cap at 18 seconds per clip so memory & API payload stay bounded
    this.maxCaptureTimer = setTimeout(() => {
      if (this.active && this.activeEngine === 'gemini_audio') {
        this.finishRecordingAndTranscribe();
      }
    }, 18_000);

    recorder.start(250);
    callbacks.onPhaseChange?.('listening');
    callbacks.onStatusChange(true);
    callbacks.onInterimTranscript('Listening... Click microphone again when finished.');
  }

  private async startWebSpeech(
    opts: VoiceStartOptions,
    callbacks: VoiceListenerCallbacks,
  ): Promise<void> {
    const SpeechCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechCtor) {
      if (isMediaRecorderSupported()) {
        await this.startMediaRecorderGemini(opts, callbacks);
        return;
      }
      callbacks.onPhaseChange?.('error');
      callbacks.onStatusChange(false);
      callbacks.onError('Browser Web Speech API is unavailable.');
      return;
    }

    if (navigator.mediaDevices?.getUserMedia) {
      try {
        this.audioStream = await navigator.mediaDevices.getUserMedia(buildAudioConstraints(opts.selectedDeviceId));
        this.audioContext = new AudioContext();
        const source = this.audioContext.createMediaStreamSource(this.audioStream);
        const analyser = this.audioContext.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        this.active = true;
        this.activeEngine = 'web_speech';

        const sample = () => {
          if (!this.active) return;
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          callbacks.onAmplitude(Math.min(1, (sum / data.length / 255) * 2.2));
          this.rafId = requestAnimationFrame(sample);
        };
        this.rafId = requestAnimationFrame(sample);
      } catch (err) {
        callbacks.onPhaseChange?.('error');
        callbacks.onStatusChange(false);
        callbacks.onError(describeMicrophoneError(err));
        return;
      }
    } else {
      this.active = true;
      this.activeEngine = 'web_speech';
    }

    const recognition = new SpeechCtor();
    recognition.continuous = opts.continuous;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    recognition.onresult = (event) => {
      let interim = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0]?.transcript ?? '';
        if (res.isFinal) finalText += transcript;
        else interim += transcript;
      }
      if (interim.trim()) callbacks.onInterimTranscript(interim.trim());
      if (finalText.trim()) callbacks.onFinalTranscript(finalText.trim());
    };

    recognition.onerror = (event) => {
      if ((event.error === 'network' || event.error === 'service-not-allowed') && isMediaRecorderSupported()) {
        // Automatic fallback to Electron-safe MediaRecorder + Gemini transcription!
        this.stop();
        void this.startMediaRecorderGemini({ ...opts, engineMode: 'gemini_audio' }, callbacks);
        return;
      }
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        callbacks.onError(
          'Microphone permission was denied. Enable microphone access in browser or Windows Settings > Privacy & security > Microphone.',
        );
        this.stop();
        callbacks.onPhaseChange?.('error');
        callbacks.onStatusChange(false);
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        callbacks.onError(`Voice recognition error: ${event.error}`);
      }
    };

    recognition.onend = () => {
      if (this.active && this.continuous) {
        try {
          recognition.start();
        } catch {
          this.stop();
          callbacks.onPhaseChange?.('idle');
          callbacks.onStatusChange(false);
        }
      } else {
        this.stop();
        callbacks.onPhaseChange?.('idle');
        callbacks.onStatusChange(false);
      }
    };

    this.recognition = recognition;
    try {
      recognition.start();
      callbacks.onPhaseChange?.('listening');
      callbacks.onStatusChange(true);
    } catch (err) {
      this.stop();
      callbacks.onPhaseChange?.('error');
      callbacks.onStatusChange(false);
      callbacks.onError(err instanceof Error ? err.message : 'Unable to start voice listener.');
    }
  }

  private cleanupCaptureHardwareOnly(): void {
    if (this.maxCaptureTimer) {
      clearTimeout(this.maxCaptureTimer);
      this.maxCaptureTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.mediaRecorder = null;
    this.recordedChunks = [];
    releaseMediaResources(this.audioStream, this.audioContext);
    this.audioStream = null;
    this.audioContext = null;
    this.active = false;
    this.activeEngine = null;
  }

  public stop(): void {
    this.active = false;
    this.continuous = false;
    if (this.maxCaptureTimer) {
      clearTimeout(this.maxCaptureTimer);
      this.maxCaptureTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.mediaRecorder) {
      try {
        this.mediaRecorder.onstop = null;
        this.mediaRecorder.onerror = null;
        if (this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        }
      } catch {
        // Ignore
      }
      this.mediaRecorder = null;
      this.recordedChunks = [];
    }
    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.onerror = null;
        this.recognition.stop();
      } catch {
        // Ignore
      }
      this.recognition = null;
    }
    releaseMediaResources(this.audioStream, this.audioContext);
    this.audioStream = null;
    this.audioContext = null;
    this.activeEngine = null;
  }
}
