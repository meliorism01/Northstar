/**
 * Verified provider readiness matrix, production plugin builders, and real `@livekit/agents`
 * base-class deterministic streaming providers (`DeterministicStreamingSTT`, `DeterministicFallbackLLM`,
 * `DeterministicStreamingTTS`) for provider-free local WebRTC verification.
 *
 * Explicit honesty boundary:
 * - In `LOCAL_WEBRTC_FAKE_PROVIDERS` mode, WebRTC transport, LiveKit SFU routing, Opus encoding/decoding,
 *   Silero ONNX VAD, RoomIO track publication/subscription, and AudioFrame energy consumption are REAL,
 *   while STT/LLM/TTS model inference is SIMULATED deterministically without paid API calls.
 * - `LIVE_PROVIDER_WEBRTC` never silently falls back to fake providers.
 */
import { randomUUID } from 'node:crypto';
import { APIError, DEFAULT_API_CONNECT_OPTIONS, initializeLogger, llm, log, stt, tts } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { classifySecretValue } from './env-loader.js';
import { DEFAULT_OPENAI_HYBRID_MODEL, OPENAI_MODEL_CATALOG, OpenAiConfigError, resolveOpenAiModelConfig } from './openai-interpreter.js';
import {
  DEFAULT_BULBUL_V3_SPEAKER,
  DEFAULT_BULBUL_V4_SPEAKER,
  DEFAULT_SARVAM_STT_MODEL,
  DEFAULT_SARVAM_TTS_MODEL,
  SarvamConfigurationError,
  validateSarvamSttConfig,
  validateSarvamTtsConfig,
} from './sarvam-adapters.js';

export function ensureLiveKitLogger(level = 'warn') {
  try {
    log();
  } catch {
    initializeLogger({ pretty: false, level });
  }
}

ensureLiveKitLogger(process.env.LIVEKIT_LOG_LEVEL || 'warn');

export const VoiceRuntimeMode = Object.freeze({
  OFFLINE_DETERMINISTIC: 'OFFLINE_DETERMINISTIC',
  LOCAL_WEBRTC_FAKE_PROVIDERS: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
  LIVE_PROVIDER_WEBRTC: 'LIVE_PROVIDER_WEBRTC',
  TELEPHONY_DISABLED: 'TELEPHONY_DISABLED',
});

export const VoiceProviderProfile = Object.freeze({
  SARVAM_ONLY: 'SARVAM_ONLY',
  SARVAM_OPENAI_HYBRID: 'SARVAM_OPENAI_HYBRID',
});

export class ProviderReadinessError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ProviderReadinessError';
    this.code = code;
    this.details = details;
  }
}

export const PROVIDER_COMPATIBILITY_MATRIX = Object.freeze([
  Object.freeze({
    stage: 'VAD',
    provider: 'silero',
    package: '@livekit/agents-plugin-silero@1.2.6',
    model: 'silero-vad-onnx',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Language-agnostic acoustic speech/non-speech detector',
    billingUnit: 'Local CPU ONNX (zero API cost)',
    status: 'IMPLEMENTED_AND_VERIFIED',
  }),
  Object.freeze({
    stage: 'STT (Primary)',
    provider: 'sarvam',
    package: 'sarvam-adapters.js (Official WS v4)',
    model: 'saaras:v4',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Native Indic + Indian-English + Hinglish (`mode: codemix`, 8 kHz & 16 kHz PCM16)',
    billingUnit: 'Audio minutes — INR 0.49 / min (billed per second)',
    status: 'IMPLEMENTED_READY_FOR_HUMAN_TEST',
  }),
  Object.freeze({
    stage: 'STT (Compat)',
    provider: 'sarvam',
    package: 'sarvam-adapters.js (Official WS v3)',
    model: 'saaras:v3',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Explicit compatibility mode (`SARVAM_STT_MODEL=saaras:v3`, `mode: codemix`)',
    billingUnit: 'Audio minutes — INR 0.49 / min (billed per second)',
    status: 'IMPLEMENTED_COMPATIBILITY_OPTION',
  }),
  Object.freeze({
    stage: 'STT (Alt)',
    provider: 'openai',
    package: '@livekit/agents-plugin-openai@1.2.6',
    model: 'gpt-4o-mini-transcribe / gpt-4o-transcribe',
    streaming: false,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Requires `stt.StreamAdapter` + Silero VAD',
    billingUnit: 'Audio minutes ($0.003–$0.006 / min)',
    status: 'IMPLEMENTED_BUT_UNVERIFIED',
  }),
  Object.freeze({
    stage: 'Intent (Primary)',
    provider: 'northstar-deterministic',
    package: 'intent-recognizer.js (SARVAM_ONLY profile)',
    model: 'deterministic-tier1 (LLM disabled)',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Deterministic EN/HI/Hinglish/Devanagari grammar; bounded clarify or human review on unknown speech',
    billingUnit: 'Zero LLM API cost (OPENAI_API_KEY not required)',
    status: 'IMPLEMENTED_AND_VERIFIED',
  }),
  Object.freeze({
    stage: 'LLM (Optional Hybrid)',
    provider: 'openai',
    package: 'openai@6.49.0 (openai-interpreter.js Responses API SSE)',
    model: 'gpt-6-luna',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Optional Level-2 PII-redacted strict JSON-schema interpreter (`VOICE_PROVIDER_PROFILE=SARVAM_OPENAI_HYBRID`, `reasoning.effort="none"`)',
    billingUnit: 'Input/output tokens ($0.10 / 1M in, $0.01 / 1M cached in, $0.50 / 1M out)',
    status: 'IMPLEMENTED_OFFLINE_VERIFIED_LIVE_KEY_PENDING',
  }),
  Object.freeze({
    stage: 'LLM (Compat)',
    provider: 'openai',
    package: 'openai@6.49.0 / @livekit/agents-plugin-openai@1.2.6',
    model: 'gpt-5-nano / gpt-4.1-nano / gpt-4o-mini',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Configurable drop-in replacement models via OPENAI_MODEL',
    billingUnit: 'Input/output tokens ($0.05–$0.15 / 1M in, $0.40–$0.60 / 1M out)',
    status: 'IMPLEMENTED_COMPATIBILITY_OPTION',
  }),
  Object.freeze({
    stage: 'TTS (Primary)',
    provider: 'sarvam',
    package: 'sarvam-adapters.js (Official WS v4-flash)',
    model: 'bulbul:v4-flash',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Low-latency `enhi` bilingual support personas (`simran_enhi_customer`, `ishita_enhi_customer`), linear16 WS',
    billingUnit: 'Characters — INR 2.00 / 1,000 chars',
    status: 'IMPLEMENTED_READY_FOR_HUMAN_TEST',
  }),
  Object.freeze({
    stage: 'TTS (Compat)',
    provider: 'sarvam',
    package: 'sarvam-adapters.js (Official WS v3)',
    model: 'bulbul:v3',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Explicit compatibility mode (`SARVAM_TTS_MODEL=bulbul:v3`, `priya` / `shubh`)',
    billingUnit: 'Characters — INR 3.00 / 1,000 chars',
    status: 'IMPLEMENTED_COMPATIBILITY_OPTION',
  }),
  Object.freeze({
    stage: 'TTS (Alt)',
    provider: 'elevenlabs',
    package: '@livekit/agents-plugin-elevenlabs@1.2.6',
    model: 'eleven_turbo_v2_5',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Multilingual (`pcm_8000` / `pcm_24000`)',
    billingUnit: 'Characters (~$0.08 / 1,000 chars)',
    status: 'IMPLEMENTED_BUT_UNVERIFIED',
  }),
  Object.freeze({
    stage: 'STT+LLM+TTS (Lab)',
    provider: 'fake-deterministic',
    package: 'voice-service/src/lib/providers.js',
    model: 'fake:deterministic',
    streaming: true,
    telephony8kHz: true,
    hindiHinglishCodeSwitch: 'Simulated streaming STT/LLM/TTS over real LiveKit WebRTC AudioFrames',
    billingUnit: 'Zero cost (local deterministic)',
    status: 'SIMULATED',
  }),
]);

export function computeFrameRms(int16Data) {
  if (!int16Data || int16Data.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < int16Data.length; i++) {
    const norm = int16Data[i] / 32768;
    sumSq += norm * norm;
  }
  return Math.sqrt(sumSq / int16Data.length);
}

/**
 * Generates non-silent harmonic speech-cadence PCM samples (`Int16Array`) for a phrase so
 * real WebRTC Opus tracks carry measurable voiced audio energy, syllable modulation, and duration.
 */
export function synthesizeSpeechEnvelopePcm(text, sampleRate = 24000, durationMs = null) {
  const safeText = typeof text === 'string' && text.trim() ? text.trim() : 'speech';
  const targetMs = durationMs ?? Math.min(2600, Math.max(280, safeText.length * 16));
  const totalSamples = Math.max(Math.floor(sampleRate * 0.04), Math.floor((sampleRate * targetMs) / 1000));
  const pcm = new Int16Array(totalSamples);
  const f0 = 195; // Natural conversational fundamental frequency (Hz)
  const syllableHz = 4.2;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const charCode = safeText.charCodeAt(i % safeText.length) || 97;
    const pitchMod = 1 + ((charCode % 11) - 5) * 0.008;
    const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * syllableHz * t);
    const fadeSamples = Math.min(Math.floor(sampleRate * 0.015), Math.floor(totalSamples / 4));
    let edge = 1;
    if (i < fadeSamples) edge = i / Math.max(1, fadeSamples);
    else if (i > totalSamples - fadeSamples) edge = (totalSamples - i) / Math.max(1, fadeSamples);

    const wave =
      0.62 * Math.sin(2 * Math.PI * f0 * pitchMod * t) +
      0.26 * Math.sin(2 * Math.PI * f0 * 2 * pitchMod * t) +
      0.12 * Math.sin(2 * Math.PI * f0 * 3 * pitchMod * t);
    pcm[i] = Math.max(-32767, Math.min(32767, Math.round(wave * env * edge * 11500)));
  }
  return pcm;
}

class DeterministicSpeechStream extends stt.SpeechStream {
  label = 'northstar.fake.SpeechStream';
  #parent;

  constructor(parentStt, sampleRate, connOptions) {
    super(parentStt, sampleRate, connOptions);
    this.#parent = parentStt;
  }

  async run() {
    let voicedSamples = 0;
    let silenceAfterVoiceSamples = 0;
    let currentSampleRate = 24000;
    let inSpeech = false;
    let segmentIndex = 0;
    let peakRms = 0;

    const emitUtterance = () => {
      if (voicedSamples <= 0) return;
      const audioDuration = voicedSamples / currentSampleRate;
      const nextItem = this.#parent.shiftUtterance(segmentIndex++, peakRms, audioDuration);
      voicedSamples = 0;
      silenceAfterVoiceSamples = 0;
      inSpeech = false;
      peakRms = 0;

      if (!nextItem || !nextItem.text || this.closed || this.abortSignal.aborted) {
        return;
      }
      const reqId = `fake-stt-${randomUUID()}`;
      const lang = nextItem.language || this.#parent.language || 'en-IN';
      const confidence = nextItem.confidence ?? 0.97;

      this.queue.put({
        type: stt.SpeechEventType.INTERIM_TRANSCRIPT,
        requestId: reqId,
        alternatives: [{
          language: lang,
          text: nextItem.text.split(' ').slice(0, 2).join(' '),
          startTime: 0,
          endTime: Math.max(0.05, audioDuration * 0.5),
          confidence,
        }],
      });
      this.queue.put({
        type: stt.SpeechEventType.FINAL_TRANSCRIPT,
        requestId: reqId,
        alternatives: [{
          language: lang,
          text: nextItem.text,
          startTime: 0,
          endTime: audioDuration,
          confidence,
        }],
      });
      this.queue.put({
        type: stt.SpeechEventType.END_OF_SPEECH,
        requestId: reqId,
      });
      this.queue.put({
        type: stt.SpeechEventType.RECOGNITION_USAGE,
        requestId: reqId,
        recognitionUsage: { audioDuration },
      });
    };

    for await (const item of this.input) {
      if (this.closed || this.abortSignal.aborted) break;
      if (this.#parent.failureError) {
        const err = this.#parent.failureError;
        this.#parent.failureError = null;
        this.#parent.emit('error', {
          type: 'stt_error',
          timestamp: Date.now(),
          label: this.#parent.label,
          error: new APIError(err.message || 'Simulated STT failure', { retryable: false }),
          recoverable: false,
        });
        return;
      }
      if (item === stt.SpeechStream.FLUSH_SENTINEL) {
        emitUtterance();
        continue;
      }
      const frame = item;
      currentSampleRate = frame.sampleRate || currentSampleRate;
      const samples = frame.samplesPerChannel || frame.data.length;
      const rms = computeFrameRms(frame.data);
      this.#parent.recordFrameStats(samples, currentSampleRate, rms);

      if (rms >= this.#parent.energyThreshold) {
        if (!inSpeech) {
          inSpeech = true;
          this.queue.put({ type: stt.SpeechEventType.START_OF_SPEECH });
        }
        voicedSamples += samples;
        silenceAfterVoiceSamples = 0;
        if (rms > peakRms) peakRms = rms;
      } else if (inSpeech) {
        silenceAfterVoiceSamples += samples;
        const silenceMs = (silenceAfterVoiceSamples / currentSampleRate) * 1000;
        const voicedMs = (voicedSamples / currentSampleRate) * 1000;
        if (silenceMs >= this.#parent.endpointSilenceMs && voicedMs >= this.#parent.minVoicedMs) {
          emitUtterance();
        }
      }
    }
    if (inSpeech && voicedSamples > 0) {
      emitUtterance();
    }
  }
}

export class DeterministicStreamingSTT extends stt.STT {
  label = 'northstar.fake.STT';
  language;
  energyThreshold;
  minVoicedMs;
  endpointSilenceMs;
  failureError = null;
  #queue = [];
  #fallbackTranscript;
  #stats = { framesConsumed: 0, voicedFrames: 0, totalSamples: 0, totalAudioSeconds: 0, peakRms: 0, transcriptsEmitted: 0 };
  #onTranscriptEmitted;

  constructor({
    language = 'en-IN',
    energyThreshold = 0.012,
    minVoicedMs = 90,
    endpointSilenceMs = 140,
    initialQueue = [],
    fallbackTranscript = null,
    onTranscriptEmitted = null,
  } = {}) {
    super({ streaming: true, interimResults: true, alignedTranscript: false });
    this.language = language;
    this.energyThreshold = energyThreshold;
    this.minVoicedMs = minVoicedMs;
    this.endpointSilenceMs = endpointSilenceMs;
    this.#queue = Array.isArray(initialQueue) ? initialQueue.slice() : [];
    this.#fallbackTranscript = fallbackTranscript;
    this.#onTranscriptEmitted = onTranscriptEmitted;
  }

  get model() { return 'fake:deterministic'; }
  get provider() { return 'northstar-fake'; }

  enqueueUtterance(item) {
    if (typeof item === 'string') {
      this.#queue.push({ text: item, language: this.language, confidence: 0.98 });
    } else if (item && typeof item.text === 'string') {
      this.#queue.push({
        text: item.text,
        language: item.language || this.language,
        confidence: item.confidence ?? 0.98,
      });
    }
  }

  injectFailure(error) {
    this.failureError = error instanceof Error ? error : new Error(String(error || 'Simulated STT error'));
  }

  shiftUtterance(segmentIndex, peakRms, audioDuration) {
    let next = this.#queue.shift() || null;
    if (!next && typeof this.#fallbackTranscript === 'function') {
      const generated = this.#fallbackTranscript({ segmentIndex, peakRms, audioDuration });
      if (generated) {
        next = typeof generated === 'string'
          ? { text: generated, language: this.language, confidence: 0.95 }
          : generated;
      }
    }
    if (next) {
      this.#stats.transcriptsEmitted++;
      this.#onTranscriptEmitted?.({ ...next, segmentIndex, peakRms, audioDuration });
    }
    return next;
  }

  recordFrameStats(samples, sampleRate, rms) {
    this.#stats.framesConsumed++;
    this.#stats.totalSamples += samples;
    this.#stats.totalAudioSeconds += samples / sampleRate;
    if (rms >= this.energyThreshold) this.#stats.voicedFrames++;
    if (rms > this.#stats.peakRms) this.#stats.peakRms = Number(rms.toFixed(5));
  }

  stats() {
    return Object.freeze({
      ...this.#stats,
      totalAudioSeconds: Number(this.#stats.totalAudioSeconds.toFixed(4)),
      queuedRemaining: this.#queue.length,
    });
  }

  async _recognize(buffer) {
    const frames = Array.isArray(buffer) ? buffer : [buffer];
    let totalSamples = 0;
    let sr = 24000;
    let maxRms = 0;
    for (const f of frames) {
      if (!f?.data) continue;
      sr = f.sampleRate || sr;
      totalSamples += f.samplesPerChannel || f.data.length;
      const rms = computeFrameRms(f.data);
      if (rms > maxRms) maxRms = rms;
    }
    const item = maxRms >= this.energyThreshold ? this.shiftUtterance(0, maxRms, totalSamples / sr) : null;
    return {
      type: stt.SpeechEventType.FINAL_TRANSCRIPT,
      requestId: `fake-rec-${randomUUID()}`,
      alternatives: [{
        language: item?.language || this.language,
        text: item?.text || '',
        startTime: 0,
        endTime: totalSamples / sr,
        confidence: item?.confidence ?? 0.96,
      }],
    };
  }

  stream(options = {}) {
    return new DeterministicSpeechStream(this, undefined, options.connOptions);
  }
}

class DeterministicLLMStream extends llm.LLMStream {
  #parent;

  constructor(parentLlm, { chatCtx, toolCtx, connOptions = DEFAULT_API_CONNECT_OPTIONS }) {
    super(parentLlm, { chatCtx, toolCtx, connOptions });
    this.#parent = parentLlm;
  }

  async run() {
    if (this.#parent.delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, this.#parent.delayMs);
        this.abortController.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('LLM stream aborted'));
        }, { once: true });
      });
    }
    if (this.#parent.failureError) {
      const err = this.#parent.failureError;
      this.#parent.failureError = null;
      this.#parent.emit('error', {
        type: 'llm_error',
        timestamp: Date.now(),
        label: this.#parent.label(),
        error: new APIError(err.message || 'Simulated LLM error', { retryable: false }),
        recoverable: false,
      });
      return;
    }
    const items = this.chatCtx?.items || [];
    let lastUserText = '';
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i]?.role === 'user' && typeof items[i]?.textContent === 'string') {
        lastUserText = items[i].textContent;
        break;
      }
    }
    const resolved = this.#parent.classify(lastUserText);
    const id = `fake-llm-${randomUUID()}`;
    const fc = llm.FunctionCall.create({
      callId: `call_${randomUUID().slice(0, 12)}`,
      name: resolved.toolName,
      args: JSON.stringify(resolved.args || {}),
    });
    const promptTokens = Math.max(24, Math.ceil((lastUserText.length + 180) / 4));
    const completionTokens = 14;
    this.queue.put({
      id,
      delta: {
        role: 'assistant',
        toolCalls: [fc],
      },
      usage: {
        promptTokens,
        completionTokens,
        promptCachedTokens: 0,
        totalTokens: promptTokens + completionTokens,
      },
    });
  }
}

export class DeterministicFallbackLLM extends llm.LLM {
  delayMs;
  failureError = null;
  #customDecider;
  #invocations = 0;

  constructor({ delayMs = 8, customDecider = null } = {}) {
    super();
    this.delayMs = delayMs;
    this.#customDecider = customDecider;
  }

  label() { return 'northstar.fake.LLM'; }
  get model() { return 'fake:deterministic'; }
  get provider() { return 'northstar-fake'; }
  get invocations() { return this.#invocations; }

  injectFailure(error) {
    this.failureError = error instanceof Error ? error : new Error(String(error || 'Simulated LLM error'));
  }

  classify(userText) {
    this.#invocations++;
    if (typeof this.#customDecider === 'function') {
      const custom = this.#customDecider(userText);
      if (custom) return custom;
    }
    const lower = String(userText || '').toLowerCase();
    if (/\b(go ahead and ship|proceed with my cod|please dispatch this order)\b/.test(lower)) {
      return { toolName: 'confirm_order', args: {} };
    }
    if (/\b(cancel|do not send|scrap this order)\b/.test(lower) && !/\b(don'?t|not\s+cancel|mat)\b/.test(lower)) {
      return { toolName: 'request_cancellation', args: {} };
    }
    if (/\b(after lunch|ring me|another time)\b/.test(lower)) {
      return { toolName: 'request_callback', args: { callbackPreference: 'AFTERNOON' } };
    }
    if (/\b(shift delivery|different flat|office address)\b/.test(lower)) {
      return { toolName: 'change_address', args: {} };
    }
    if (/\b(colleague|supervisor|human|representative)\b/.test(lower)) {
      return { toolName: 'escalate_to_human', args: {} };
    }
    return { toolName: 'mark_uncertain', args: {} };
  }

  chat({ chatCtx, toolCtx, connOptions }) {
    return new DeterministicLLMStream(this, { chatCtx, toolCtx, connOptions });
  }
}

class DeterministicChunkedStream extends tts.ChunkedStream {
  label = 'northstar.fake.ChunkedStream';
  #parent;

  constructor(text, parentTts, connOptions = DEFAULT_API_CONNECT_OPTIONS, abortSignal) {
    super(text, parentTts, connOptions, abortSignal);
    this.#parent = parentTts;
  }

  async run() {
    await this.#parent.emitFramesToQueue(this.inputText, this.queue, this.abortSignal, false);
  }
}

class DeterministicSynthesizeStream extends tts.SynthesizeStream {
  label = 'northstar.fake.SynthesizeStream';
  #parent;

  constructor(parentTts, connOptions = DEFAULT_API_CONNECT_OPTIONS) {
    super(parentTts, connOptions);
    this.#parent = parentTts;
  }

  async run() {
    let buffer = '';
    for await (const chunk of this.input) {
      if (this.closed || this.abortSignal.aborted) break;
      if (chunk === tts.SynthesizeStream.FLUSH_SENTINEL) {
        if (buffer.trim()) {
          await this.#parent.emitFramesToQueue(buffer, this.queue, this.abortSignal, false);
          buffer = '';
        }
        continue;
      }
      buffer += String(chunk);
      const boundary = buffer.match(/^(.*?[.!?।])\s+(.*)$/su);
      if (boundary && boundary[1].trim()) {
        await this.#parent.emitFramesToQueue(boundary[1].trim(), this.queue, this.abortSignal, false);
        buffer = boundary[2];
      }
    }
    if (!this.closed && !this.abortSignal.aborted && buffer.trim()) {
      await this.#parent.emitFramesToQueue(buffer, this.queue, this.abortSignal, false);
    }
    if (!this.closed && !this.queue.closed) {
      this.queue.put(tts.SynthesizeStream.END_OF_STREAM);
    }
  }
}

export class DeterministicStreamingTTS extends tts.TTS {
  label = 'northstar.fake.TTS';
  framePaceMs;
  failureError = null;
  #stats = { requests: 0, framesEmitted: 0, charactersSynthesized: 0, interruptedStreams: 0 };
  #onFirstFrame;

  constructor({ sampleRate = 24000, framePaceMs = 12, onFirstFrame = null } = {}) {
    super(sampleRate, 1, { streaming: true, alignedTranscript: false });
    this.framePaceMs = framePaceMs;
    this.#onFirstFrame = onFirstFrame;
  }

  get model() { return 'fake:deterministic'; }
  get provider() { return 'northstar-fake'; }

  injectFailure(error) {
    this.failureError = error instanceof Error ? error : new Error(String(error || 'Simulated TTS error'));
  }

  stats() {
    return Object.freeze({ ...this.#stats });
  }

  async emitFramesToQueue(text, queue, abortSignal, _isEnd) {
    if (this.failureError) {
      const err = this.failureError;
      this.failureError = null;
      this.emit('error', {
        type: 'tts_error',
        timestamp: Date.now(),
        label: this.label,
        error: new APIError(err.message || 'Simulated TTS failure', { retryable: false }),
        recoverable: false,
      });
      return;
    }
    this.#stats.requests++;
    this.#stats.charactersSynthesized += text.length;
    const pcm = synthesizeSpeechEnvelopePcm(text, this.sampleRate);
    const frameSamples = Math.floor(this.sampleRate * 0.02); // 20 ms frames
    const requestId = `fake-tts-${randomUUID()}`;
    const segmentId = `seg-${randomUUID().slice(0, 8)}`;
    const totalFrames = Math.max(1, Math.ceil(pcm.length / frameSamples));

    for (let idx = 0; idx < totalFrames; idx++) {
      if (abortSignal?.aborted || queue.closed) {
        this.#stats.interruptedStreams++;
        return;
      }
      const start = idx * frameSamples;
      const slice = new Int16Array(frameSamples);
      const available = Math.min(frameSamples, pcm.length - start);
      if (available > 0) {
        slice.set(pcm.subarray(start, start + available), 0);
      }
      const frame = new AudioFrame(slice, this.sampleRate, 1, frameSamples);
      if (idx === 0) {
        this.#onFirstFrame?.({ requestId, textLength: text.length, atMs: performance.now() });
      }
      this.#stats.framesEmitted++;
      queue.put({
        requestId,
        segmentId,
        frame,
        deltaText: idx === 0 ? text : '',
        final: idx === totalFrames - 1,
      });
      if (this.framePaceMs > 0 && idx < totalFrames - 1) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, this.framePaceMs);
          abortSignal?.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
      }
    }
  }

  synthesize(text, connOptions, abortSignal) {
    return new DeterministicChunkedStream(text, this, connOptions, abortSignal);
  }

  stream(options = {}) {
    return new DeterministicSynthesizeStream(this, options.connOptions);
  }
}

export function resolveProviderProfile(env = process.env) {
  const rawProfile = (env.VOICE_PROVIDER_PROFILE || '').trim().toUpperCase();
  if (rawProfile && ![VoiceProviderProfile.SARVAM_ONLY, VoiceProviderProfile.SARVAM_OPENAI_HYBRID].includes(rawProfile)) {
    throw new ProviderReadinessError(
      'UNSUPPORTED_PROVIDER_PROFILE',
      `Unsupported VOICE_PROVIDER_PROFILE "${rawProfile}". Supported: SARVAM_ONLY, SARVAM_OPENAI_HYBRID`,
      { rawProfile },
    );
  }
  if (rawProfile === VoiceProviderProfile.SARVAM_OPENAI_HYBRID) {
    return { profile: VoiceProviderProfile.SARVAM_OPENAI_HYBRID, llmEnabled: true };
  }
  if (rawProfile === VoiceProviderProfile.SARVAM_ONLY) {
    if (env.CALLING_LLM_ENABLED === 'true') {
      throw new ProviderReadinessError(
        'CONFLICTING_LLM_PROFILE',
        'VOICE_PROVIDER_PROFILE=SARVAM_ONLY explicitly disables contextual LLM; set VOICE_PROVIDER_PROFILE=SARVAM_OPENAI_HYBRID to enable LLM.',
      );
    }
    return { profile: VoiceProviderProfile.SARVAM_ONLY, llmEnabled: false };
  }
  // Default live profile in Phase 3C.1 is SARVAM_ONLY unless LLM is explicitly enabled
  const llmExplicit = env.CALLING_LLM_ENABLED === 'true' ||
    (env.LLM_PROVIDER && env.LLM_PROVIDER.trim().toLowerCase() === 'openai');
  return {
    profile: llmExplicit ? VoiceProviderProfile.SARVAM_OPENAI_HYBRID : VoiceProviderProfile.SARVAM_ONLY,
    llmEnabled: Boolean(llmExplicit),
  };
}

/**
 * Validates and resolves the active voice runtime mode without silent fallback or model substitution.
 */
export function resolveVoiceRuntimeReadiness(env = process.env, budgetStatus = null, options = {}) {
  const { sessionAlreadyReserved = false } = options || {};
  const requestedMode = (env.VOICE_RUNTIME_MODE || 'LOCAL_WEBRTC_FAKE_PROVIDERS').trim().toUpperCase();
  if (requestedMode === VoiceRuntimeMode.TELEPHONY_DISABLED || requestedMode === 'TELEPHONY') {
    throw new ProviderReadinessError(
      'TELEPHONY_DISABLED',
      'Outbound SIP/PSTN telephony is disabled in this environment.',
      { requestedMode },
    );
  }
  if (requestedMode === VoiceRuntimeMode.OFFLINE_DETERMINISTIC) {
    const offlineLlmEnabled = env.CALLING_LLM_ENABLED !== 'false';
    return Object.freeze({
      mode: VoiceRuntimeMode.OFFLINE_DETERMINISTIC,
      providerProfile: 'OFFLINE_DETERMINISTIC',
      llmEnabled: offlineLlmEnabled,
      sttModelKey: 'fake:deterministic',
      llmModelKey: offlineLlmEnabled ? 'fake:deterministic' : 'none:disabled',
      ttsModelKey: 'fake:deterministic',
      selectedModels: Object.freeze({
        profile: 'OFFLINE_DETERMINISTIC',
        sttProvider: 'northstar-offline',
        sttModel: 'fake:deterministic',
        sttMode: 'deterministic',
        sttSampleRate: 16000,
        ttsProvider: 'northstar-offline',
        ttsModel: 'fake:deterministic',
        ttsSpeaker: 'none',
        ttsSampleRate: 24000,
        llmEnabled: offlineLlmEnabled,
        llmModel: offlineLlmEnabled ? 'fake:deterministic' : 'none:disabled',
      }),
      simulatedProviders: true,
      liveBillable: false,
    });
  }
  if (requestedMode === VoiceRuntimeMode.LOCAL_WEBRTC_FAKE_PROVIDERS || requestedMode === 'FAKE') {
    const fakeLlmEnabled = env.CALLING_LLM_ENABLED !== 'false';
    return Object.freeze({
      mode: VoiceRuntimeMode.LOCAL_WEBRTC_FAKE_PROVIDERS,
      providerProfile: fakeLlmEnabled ? 'FAKE_HYBRID' : 'FAKE_NO_LLM',
      llmEnabled: fakeLlmEnabled,
      sttModelKey: 'fake:deterministic',
      llmModelKey: fakeLlmEnabled ? 'fake:deterministic' : 'none:disabled',
      ttsModelKey: 'fake:deterministic',
      selectedModels: Object.freeze({
        profile: fakeLlmEnabled ? 'FAKE_HYBRID' : 'FAKE_NO_LLM',
        sttProvider: 'northstar-fake',
        sttModel: 'fake:deterministic',
        sttMode: 'energy-queued',
        sttSampleRate: 24000,
        ttsProvider: 'northstar-fake',
        ttsModel: 'fake:deterministic',
        ttsSpeaker: 'synthetic-harmonic',
        ttsSampleRate: Number(env.FAKE_TTS_SAMPLE_RATE || 24000),
        llmEnabled: fakeLlmEnabled,
        llmModel: fakeLlmEnabled ? 'fake:deterministic' : 'none:disabled',
      }),
      simulatedProviders: true,
      liveBillable: false,
    });
  }
  if (requestedMode === VoiceRuntimeMode.LIVE_PROVIDER_WEBRTC || requestedMode === 'LIVE') {
    const { profile, llmEnabled } = resolveProviderProfile(env);
    const sttProvider = (env.STT_PROVIDER || 'sarvam').trim().toLowerCase();
    const ttsProvider = (env.TTS_PROVIDER || 'sarvam').trim().toLowerCase();

    if (!['sarvam', 'openai'].includes(sttProvider)) {
      throw new ProviderReadinessError('UNSUPPORTED_STT_PROVIDER', `Unsupported STT_PROVIDER "${sttProvider}"`, { sttProvider });
    }
    if (!['sarvam', 'elevenlabs'].includes(ttsProvider)) {
      throw new ProviderReadinessError('UNSUPPORTED_TTS_PROVIDER', `Unsupported TTS_PROVIDER "${ttsProvider}"`, { ttsProvider });
    }
    if (profile === VoiceProviderProfile.SARVAM_ONLY && (sttProvider !== 'sarvam' || ttsProvider !== 'sarvam')) {
      throw new ProviderReadinessError(
        'INCOMPATIBLE_PROVIDER_PROFILE',
        'SARVAM_ONLY profile requires STT_PROVIDER=sarvam and TTS_PROVIDER=sarvam.',
        { profile, sttProvider, ttsProvider },
      );
    }

    // Validate model & speaker compatibility BEFORE checking keys/budget so invalid model configs fail immediately without silent substitution
    let sttModel = env.OPENAI_STT_MODEL || 'gpt-4o-mini-transcribe';
    let sttMode = 'transcribe';
    let sttSampleRate = Number(env.SARVAM_STT_SAMPLE_RATE || 16000);
    if (sttProvider === 'sarvam') {
      try {
        const sttCfg = validateSarvamSttConfig({
          apiKey: 'validation-only',
          model: env.SARVAM_STT_MODEL || DEFAULT_SARVAM_STT_MODEL,
          mode: env.SARVAM_STT_MODE || 'codemix',
          sampleRate: sttSampleRate,
        });
        sttModel = sttCfg.model;
        sttMode = sttCfg.mode;
        sttSampleRate = sttCfg.sampleRate;
      } catch (err) {
        if (err instanceof SarvamConfigurationError) {
          throw new ProviderReadinessError(err.code, err.message, err.details);
        }
        throw err;
      }
    } else if (!['gpt-4o-mini-transcribe', 'gpt-4o-transcribe'].includes(sttModel)) {
      throw new ProviderReadinessError('UNSUPPORTED_STT_MODEL', `Unsupported OpenAI STT model "${sttModel}"`, { sttModel });
    }

    let ttsModel = env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5';
    let ttsSpeaker = env.ELEVENLABS_VOICE_ID || 'voice';
    let ttsSampleRate = Number(env.SARVAM_SAMPLE_RATE || 24000);
    if (ttsProvider === 'sarvam') {
      const requestedTtsModel = env.SARVAM_TTS_MODEL || DEFAULT_SARVAM_TTS_MODEL;
      const defaultSpk = requestedTtsModel === 'bulbul:v3' ? DEFAULT_BULBUL_V3_SPEAKER : DEFAULT_BULBUL_V4_SPEAKER;
      try {
        const ttsCfg = validateSarvamTtsConfig({
          apiKey: 'validation-only',
          model: requestedTtsModel,
          speaker: env.SARVAM_SPEAKER || defaultSpk,
          sampleRate: ttsSampleRate,
        });
        ttsModel = ttsCfg.model;
        ttsSpeaker = ttsCfg.speaker;
        ttsSampleRate = ttsCfg.sampleRate;
      } catch (err) {
        if (err instanceof SarvamConfigurationError) {
          throw new ProviderReadinessError(err.code, err.message, err.details);
        }
        throw err;
      }
    }

    const llmModel = llmEnabled ? (env.OPENAI_MODEL || DEFAULT_OPENAI_HYBRID_MODEL) : 'none:disabled';
    if (llmEnabled) {
      const legacyCompatModels = new Set(['gpt-4o', ...Object.keys(OPENAI_MODEL_CATALOG)]);
      if (!legacyCompatModels.has(llmModel) && env.OPENAI_ALLOW_CUSTOM_MODEL !== 'true') {
        throw new ProviderReadinessError('UNSUPPORTED_LLM_MODEL', `Unsupported OPENAI_MODEL "${llmModel}"`, { llmModel });
      }
      if (OPENAI_MODEL_CATALOG[llmModel] || env.OPENAI_ALLOW_CUSTOM_MODEL === 'true') {
        try {
          resolveOpenAiModelConfig({ ...env, OPENAI_MODEL: llmModel });
        } catch (err) {
          if (err instanceof OpenAiConfigError) {
            throw new ProviderReadinessError(err.code, err.message, err.details);
          }
          throw err;
        }
      }
    }

    const missingKeys = [];
    const placeholderKeys = [];
    const checkKey = (name, minLength = 1) => {
      const res = classifySecretValue(env[name], { minLength });
      if (!res.present) missingKeys.push(name);
      else if (res.placeholderDetected || !res.valid) placeholderKeys.push(name);
    };

    if (sttProvider === 'sarvam' || ttsProvider === 'sarvam') {
      checkKey('SARVAM_API_KEY', 1);
    }
    if (sttProvider === 'openai' || llmEnabled) {
      checkKey('OPENAI_API_KEY', 1);
    }
    if (ttsProvider === 'elevenlabs') {
      checkKey('ELEVENLABS_API_KEY', 1);
      checkKey('ELEVENLABS_VOICE_ID', 1);
    }

    if (missingKeys.length > 0) {
      throw new ProviderReadinessError(
        'MISSING_PROVIDER_CREDENTIALS',
        `LIVE_PROVIDER_WEBRTC (${profile}) cannot start; missing required credentials: ${missingKeys.join(', ')}`,
        { missingKeys, profile },
      );
    }
    if (placeholderKeys.length > 0) {
      throw new ProviderReadinessError(
        'INVALID_PROVIDER_CREDENTIALS',
        `LIVE_PROVIDER_WEBRTC (${profile}) rejected placeholder or malformed credentials: ${placeholderKeys.join(', ')}`,
        { placeholderKeys, profile },
      );
    }
    if (!budgetStatus || budgetStatus.emergencyShutdown) {
      throw new ProviderReadinessError(
        'EMERGENCY_SHUTDOWN_ACTIVE',
        'LIVE_PROVIDER_WEBRTC is halted by emergency budget shutdown.',
      );
    }
    if ((budgetStatus.limits?.cumulativeSpendingLimitInr ?? 0) <= 0) {
      throw new ProviderReadinessError(
        'LIVE_SPEND_NOT_AUTHORIZED',
        'LIVE_PROVIDER_WEBRTC requires an explicit authorized spending allowance (currently INR 0.00). Refusing silent fallback to fake mode.',
        { cumulativeSpendingLimitInr: 0, profile },
      );
    }
    if (!sessionAlreadyReserved &&
        (budgetStatus.limits?.maxAuthorizedAttempts ?? 0) > 0 &&
        (budgetStatus.totalAttemptsUsed ?? 0) >= budgetStatus.limits.maxAuthorizedAttempts) {
      throw new ProviderReadinessError(
        'MAX_AUTHORIZED_ATTEMPTS_REACHED',
        `All authorized live test attempts (${budgetStatus.limits.maxAuthorizedAttempts}) have been used.`,
        { maxAuthorizedAttempts: budgetStatus.limits.maxAuthorizedAttempts },
      );
    }

    return Object.freeze({
      mode: VoiceRuntimeMode.LIVE_PROVIDER_WEBRTC,
      providerProfile: profile,
      llmEnabled,
      sttModelKey: sttProvider === 'openai' ? `openai:${sttModel}` : `sarvam:${sttModel}`,
      llmModelKey: llmEnabled ? `openai:${llmModel}` : 'none:disabled',
      ttsModelKey: ttsProvider === 'elevenlabs' ? `elevenlabs:${ttsModel}` : `sarvam:${ttsModel}`,
      selectedModels: Object.freeze({
        profile,
        sttProvider,
        sttModel,
        sttMode,
        sttSampleRate,
        ttsProvider,
        ttsModel,
        ttsSpeaker,
        ttsSampleRate,
        llmEnabled,
        llmModel,
      }),
      simulatedProviders: false,
      liveBillable: true,
    });
  }
  throw new ProviderReadinessError(
    'UNSUPPORTED_RUNTIME_MODE',
    `Unsupported VOICE_RUNTIME_MODE: ${requestedMode}`,
    { requestedMode },
  );
}
