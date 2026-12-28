/**
 * Official Sarvam AI v4 / v3 Streaming STT (`saaras:v4`, `saaras:v3`) and
 * Streaming TTS (`bulbul:v4-flash`, `bulbul:v3`) adapters implementing `@livekit/agents`
 * abstract `stt.STT` and `tts.TTS` interfaces without broad SDK upgrades.
 *
 * Why this adapter exists instead of raw `@livekit/agents-plugin-sarvam@1.2.6`:
 * 1. `1.2.6` drops `mode: "codemix"` for `saaras:v4`, hardcodes 16 kHz, hardcodes `maxRetry = 32`,
 *    and conflates `language_probability` with ASR transcript `confidence` (causing `0` / `<0.90`
 *    false vetoes on Hinglish code-mixed utterances).
 * 2. `1.2.6` treats `bulbul:v4-flash` as legacy `bulbul:v2` (defaulting to invalid speaker `"anushka"`,
 *    sending legacy `enable_preprocessing: false`), and sends `flush` + waits 1,000 ms on abort
 *    instead of immediately cancelling playback during mid-speech barge-in.
 */
import {
  APIError,
  AudioByteStream,
  DEFAULT_API_CONNECT_OPTIONS,
  initializeLogger,
  log,
  shortuuid,
  stt,
  tts,
} from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { WebSocket } from 'ws';

function ensureAgentsLoggerInitialized() {
  try {
    log();
  } catch {
    initializeLogger({ pretty: false, level: 'warn' });
  }
}

export const SARVAM_SUPPORTED_STT_MODELS = Object.freeze(['saaras:v4', 'saaras:v3']);
export const SARVAM_SUPPORTED_STT_MODES = Object.freeze([
  'codemix',
  'transcribe',
  'translate',
  'verbatim',
  'translit',
]);
export const SARVAM_SUPPORTED_STT_SAMPLE_RATES = Object.freeze([8000, 16000]);

export const SARVAM_SUPPORTED_TTS_MODELS = Object.freeze(['bulbul:v4-flash', 'bulbul:v3']);
export const SARVAM_SUPPORTED_TTS_SAMPLE_RATES = Object.freeze([8000, 16000, 22050, 24000]);

export const DEFAULT_SARVAM_STT_MODEL = 'saaras:v4';
export const DEFAULT_SARVAM_TTS_MODEL = 'bulbul:v4-flash';
export const DEFAULT_BULBUL_V4_SPEAKER = 'simran_enhi_customer';
export const DEFAULT_BULBUL_V3_SPEAKER = 'priya';

export const BULBUL_V3_SPEAKERS = Object.freeze(new Set([
  'shubh', 'aditya', 'rahul', 'rohan', 'amit', 'dev', 'ratan', 'varun', 'manan', 'sumit',
  'kabir', 'aayan', 'ashutosh', 'advait', 'anand', 'tarun', 'sunny', 'mani', 'gokul',
  'vijay', 'mohit', 'rehan', 'soham', 'ritu', 'priya', 'neha', 'pooja', 'simran', 'kavya',
  'ishita', 'shreya', 'roopa', 'tanya', 'shruti', 'suhani', 'kavitha', 'rupali',
]));

// Documented Bulbul v4 Flash `<voice>_<language>_<style>` persona pattern (`enhi` bilingual, `hi`, `en`, Indic)
const BULBUL_V4_PERSONA_PATTERN = /^[a-z]{2,20}_(?:enhi|hi|en|bn|ta|te|kn|ml|mr|gu|pa|od)_[a-z0-9_]{2,32}$/;

const SARVAM_LOCALE_MAP = Object.freeze({
  hi: 'hi-IN', 'hi-in': 'hi-IN',
  en: 'en-IN', 'en-in': 'en-IN',
  bn: 'bn-IN', 'bn-in': 'bn-IN',
  ta: 'ta-IN', 'ta-in': 'ta-IN',
  te: 'te-IN', 'te-in': 'te-IN',
  kn: 'kn-IN', 'kn-in': 'kn-IN',
  ml: 'ml-IN', 'ml-in': 'ml-IN',
  mr: 'mr-IN', 'mr-in': 'mr-IN',
  gu: 'gu-IN', 'gu-in': 'gu-IN',
  pa: 'pa-IN', 'pa-in': 'pa-IN',
  od: 'od-IN', 'od-in': 'od-IN',
});

export function normalizeSarvamLanguageCode(rawCode, { allowUnknown = false } = {}) {
  const cleaned = String(rawCode || '').trim().toLowerCase();
  if (allowUnknown && cleaned === 'unknown') return 'unknown';
  return SARVAM_LOCALE_MAP[cleaned] || 'en-IN';
}

export class SarvamConfigurationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SarvamConfigurationError';
    this.code = code;
    this.details = details;
  }
}

export function validateSarvamSttConfig(raw = {}) {
  const model = String(raw.model || DEFAULT_SARVAM_STT_MODEL).trim();
  if (!SARVAM_SUPPORTED_STT_MODELS.includes(model)) {
    throw new SarvamConfigurationError(
      'UNSUPPORTED_STT_MODEL',
      `Unsupported Sarvam STT model "${model}". Supported: ${SARVAM_SUPPORTED_STT_MODELS.join(', ')}`,
      { model },
    );
  }
  const mode = String(raw.mode || 'codemix').trim().toLowerCase();
  if (!SARVAM_SUPPORTED_STT_MODES.includes(mode)) {
    throw new SarvamConfigurationError(
      'UNSUPPORTED_STT_MODE',
      `Unsupported Sarvam STT mode "${mode}". Supported: ${SARVAM_SUPPORTED_STT_MODES.join(', ')}`,
      { mode },
    );
  }
  const sampleRate = Number(raw.sampleRate ?? 16000);
  if (!SARVAM_SUPPORTED_STT_SAMPLE_RATES.includes(sampleRate)) {
    throw new SarvamConfigurationError(
      'UNSUPPORTED_STT_SAMPLE_RATE',
      `Unsupported Sarvam STT sampleRate "${sampleRate}". Supported: 8000, 16000`,
      { sampleRate },
    );
  }
  const languageCode = raw.languageCode
    ? normalizeSarvamLanguageCode(raw.languageCode, { allowUnknown: true })
    : 'en-IN';
  return Object.freeze({
    apiKey: raw.apiKey !== undefined ? String(raw.apiKey).trim() : (process.env.SARVAM_API_KEY || ''),
    model,
    mode,
    sampleRate,
    languageCode,
    highVadSensitivity: Boolean(raw.highVadSensitivity ?? false),
    flushSignal: raw.flushSignal !== false,
    vadSignals: raw.vadSignals !== false,
    // 0.0005 RMS (~16 Int16 LSBs, -66 dBFS) skips only near-zero digital dead air while preserving quiet human speech
    energyFloorRms: Number(raw.energyFloorRms ?? 0.0005),
    connectTimeoutMs: Math.max(250, Number(raw.connectTimeoutMs ?? 8000)),
    baseHttpUrl: String(raw.baseHttpUrl || 'https://api.sarvam.ai').replace(/\/+$/, ''),
    baseWsUrl: String(raw.baseWsUrl || 'wss://api.sarvam.ai').replace(/\/+$/, ''),
    shouldSuppressAudioFrame: typeof raw.shouldSuppressAudioFrame === 'function' ? raw.shouldSuppressAudioFrame : null,
    onProviderRequest: typeof raw.onProviderRequest === 'function' ? raw.onProviderRequest : null,
    onProviderError: typeof raw.onProviderError === 'function' ? raw.onProviderError : null,
  });
}

export function validateSarvamTtsConfig(raw = {}) {
  const model = String(raw.model || DEFAULT_SARVAM_TTS_MODEL).trim();
  if (!SARVAM_SUPPORTED_TTS_MODELS.includes(model)) {
    throw new SarvamConfigurationError(
      'UNSUPPORTED_TTS_MODEL',
      `Unsupported Sarvam TTS model "${model}". Supported: ${SARVAM_SUPPORTED_TTS_MODELS.join(', ')}`,
      { model },
    );
  }
  const isV4Flash = model === 'bulbul:v4-flash';
  const defaultSpeaker = isV4Flash ? DEFAULT_BULBUL_V4_SPEAKER : DEFAULT_BULBUL_V3_SPEAKER;
  const speaker = String(raw.speaker || defaultSpeaker).trim().toLowerCase();

  if (isV4Flash) {
    if (!BULBUL_V4_PERSONA_PATTERN.test(speaker)) {
      throw new SarvamConfigurationError(
        'INCOMPATIBLE_TTS_SPEAKER',
        `Speaker "${speaker}" is incompatible with ${model}. Use a documented v4 persona ID such as "${DEFAULT_BULBUL_V4_SPEAKER}".`,
        { model, speaker },
      );
    }
  } else if (!BULBUL_V3_SPEAKERS.has(speaker)) {
    throw new SarvamConfigurationError(
      'INCOMPATIBLE_TTS_SPEAKER',
      `Speaker "${speaker}" is incompatible with ${model}. Use a documented v3 speaker such as "${DEFAULT_BULBUL_V3_SPEAKER}" or "shubh".`,
      { model, speaker },
    );
  }

  const sampleRate = Number(raw.sampleRate ?? 24000);
  if (!SARVAM_SUPPORTED_TTS_SAMPLE_RATES.includes(sampleRate)) {
    throw new SarvamConfigurationError(
      'UNSUPPORTED_TTS_SAMPLE_RATE',
      `Unsupported Sarvam TTS sampleRate "${sampleRate}". Supported: ${SARVAM_SUPPORTED_TTS_SAMPLE_RATES.join(', ')}`,
      { sampleRate },
    );
  }

  const pace = Number(raw.pace ?? 1.0);
  if (!Number.isFinite(pace) || pace < 0.5 || pace > 2.0) {
    throw new SarvamConfigurationError('INVALID_TTS_PACE', `Invalid TTS pace "${raw.pace}" (range 0.5..2.0)`);
  }

  const targetLanguageCode = normalizeSarvamLanguageCode(raw.targetLanguageCode || 'en-IN');
  return Object.freeze({
    apiKey: raw.apiKey !== undefined ? String(raw.apiKey).trim() : (process.env.SARVAM_API_KEY || ''),
    model,
    speaker,
    sampleRate,
    pace,
    pitch: isV4Flash ? Math.max(-0.5, Math.min(0.5, Number(raw.pitch ?? 0.0))) : undefined,
    loudness: isV4Flash ? Math.max(0.1, Math.min(2.5, Number(raw.loudness ?? 1.0))) : undefined,
    temperature: !isV4Flash ? Math.max(0.01, Math.min(1.0, Number(raw.temperature ?? 0.6))) : undefined,
    targetLanguageCode,
    connectTimeoutMs: Math.max(250, Number(raw.connectTimeoutMs ?? 8000)),
    responseTimeoutMs: Math.max(500, Number(raw.responseTimeoutMs ?? 10000)),
    baseHttpUrl: String(raw.baseHttpUrl || 'https://api.sarvam.ai').replace(/\/+$/, ''),
    baseWsUrl: String(raw.baseWsUrl || 'wss://api.sarvam.ai').replace(/\/+$/, ''),
    onFirstFrame: typeof raw.onFirstFrame === 'function' ? raw.onFirstFrame : null,
    onProviderRequest: typeof raw.onProviderRequest === 'function' ? raw.onProviderRequest : null,
    onAudioGenerated: typeof raw.onAudioGenerated === 'function' ? raw.onAudioGenerated : null,
    onProviderError: typeof raw.onProviderError === 'function' ? raw.onProviderError : null,
  });
}

/**
 * Deterministically converts any PCM16 `AudioFrame` (arbitrary channels & sample rate)
 * into a 1-channel mono `AudioFrame` at `targetSampleRate`.
 */
export function convertFrameToMonoPcm16(frame, targetSampleRate = 16000) {
  const srcChannels = Math.max(1, Number(frame.channels || 1));
  const srcRate = Math.max(1000, Number(frame.sampleRate || targetSampleRate));
  const srcData = frame.data;
  const srcSamplesPerChannel = frame.samplesPerChannel || Math.floor(srcData.length / srcChannels);

  if (srcChannels === 1 && srcRate === targetSampleRate && srcData.length === srcSamplesPerChannel) {
    return frame;
  }

  // Step 1: Downmix multi-channel interleaved Int16 to mono Int16
  let mono;
  if (srcChannels === 1) {
    mono = srcData.subarray(0, srcSamplesPerChannel);
  } else {
    mono = new Int16Array(srcSamplesPerChannel);
    for (let i = 0; i < srcSamplesPerChannel; i++) {
      let sum = 0;
      const offset = i * srcChannels;
      for (let c = 0; c < srcChannels; c++) {
        sum += srcData[offset + c] || 0;
      }
      mono[i] = Math.max(-32768, Math.min(32767, Math.round(sum / srcChannels)));
    }
  }

  if (srcRate === targetSampleRate) {
    return new AudioFrame(mono, targetSampleRate, 1, mono.length);
  }

  // Step 2: Linear interpolation resample to targetSampleRate
  const outSamples = Math.max(1, Math.round((mono.length * targetSampleRate) / srcRate));
  const resampled = new Int16Array(outSamples);
  const ratio = srcRate / targetSampleRate;
  for (let i = 0; i < outSamples; i++) {
    const pos = i * ratio;
    const idx0 = Math.min(mono.length - 1, Math.floor(pos));
    const idx1 = Math.min(mono.length - 1, idx0 + 1);
    const frac = pos - idx0;
    const val = mono[idx0] * (1 - frac) + mono[idx1] * frac;
    resampled[i] = Math.max(-32768, Math.min(32767, Math.round(val)));
  }
  return new AudioFrame(resampled, targetSampleRate, 1, resampled.length);
}

export function computeMonoPcmRms(int16) {
  if (!int16 || int16.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < int16.length; i++) {
    const n = int16[i] / 32768;
    sumSq += n * n;
  }
  return Math.sqrt(sumSq / int16.length);
}

/**
 * Builds a standard 44-byte RIFF/WAVE PCM16 container around signed 16-bit PCM samples.
 */
export function buildPcm16WavBuffer(pcmInt16OrBuf, sampleRate = 24000, channels = 1) {
  const pcmBytes = Buffer.isBuffer(pcmInt16OrBuf)
    ? pcmInt16OrBuf
    : Buffer.from(pcmInt16OrBuf.buffer, pcmInt16OrBuf.byteOffset, pcmInt16OrBuf.byteLength);
  const evenLength = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
  const cleanPcm = evenLength === pcmBytes.byteLength ? pcmBytes : pcmBytes.subarray(0, evenLength);
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + cleanPcm.byteLength, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM = 1
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(cleanPcm.byteLength, 40);
  return Buffer.concat([header, cleanPcm]);
}

/**
 * Extracts raw 16-bit little-endian PCM bytes from either a RIFF/WAVE container (parsing variable
 * RIFF subchunks accurately) or raw `linear16` bytes, preserving any trailing odd byte across
 * streaming WebSocket frames so `Int16Array` views never throw `RangeError`.
 */
export function extractPcm16Chunk(rawBuf, carryByte = null) {
  let payload = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  let wavHeaderMeta = null;

  if (!carryByte && payload.byteLength >= 44 &&
      payload.toString('ascii', 0, 4) === 'RIFF' &&
      payload.toString('ascii', 8, 12) === 'WAVE') {
    let offset = 12;
    let fmtSampleRate = null;
    let fmtChannels = null;
    let dataFound = false;
    while (offset + 8 <= payload.byteLength) {
      const chunkId = payload.toString('ascii', offset, offset + 4);
      const chunkSize = payload.readUInt32LE(offset + 4);
      const dataStart = offset + 8;
      if (chunkId === 'fmt ' && dataStart + 16 <= payload.byteLength) {
        fmtChannels = payload.readUInt16LE(dataStart + 2);
        fmtSampleRate = payload.readUInt32LE(dataStart + 4);
      } else if (chunkId === 'data') {
        const end = Math.min(payload.byteLength, dataStart + chunkSize);
        payload = payload.subarray(dataStart, end);
        wavHeaderMeta = { sampleRate: fmtSampleRate, channels: fmtChannels };
        dataFound = true;
        break;
      }
      offset = dataStart + chunkSize + (chunkSize % 2);
    }
    if (!dataFound) {
      payload = payload.subarray(44);
    }
  }

  if (carryByte !== null && carryByte !== undefined) {
    payload = Buffer.concat([Buffer.from([carryByte]), payload]);
  }
  const hasOddByte = (payload.byteLength % 2) === 1;
  const nextCarryByte = hasOddByte ? payload[payload.byteLength - 1] : null;
  const aligned = hasOddByte ? payload.subarray(0, payload.byteLength - 1) : payload;
  return { alignedBuffer: aligned, nextCarryByte, wavHeaderMeta };
}

/**
 * Splits streaming English, Hindi, and Hinglish text on sentence boundaries including
 * Devanagari Poorna Viram (`।`, `॥`) so multi-sentence Hindi greetings stream immediately.
 */
export function splitIndicSentences(text, minSentenceLength = 12) {
  const str = String(text || '');
  if (!str.trim()) return [];
  const parts = str.match(/[^.?!।\u0965\n]+[.?!।\u0965\n]*\s*/gu) || [str];
  const merged = [];
  let buf = '';
  for (const part of parts) {
    buf += part;
    if (buf.trim().length >= minSentenceLength && /[.?!।\u0965\n]\s*$/u.test(buf)) {
      merged.push(buf.trim());
      buf = '';
    }
  }
  if (buf.trim()) {
    if (merged.length > 0 && buf.trim().length < 6) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${buf.trim()}`;
    } else {
      merged.push(buf.trim());
    }
  }
  return merged;
}

export function buildSarvamSttWsUrl(opts) {
  const params = new URLSearchParams();
  params.set('model', opts.model);
  params.set('language-code', opts.languageCode);
  params.set('mode', opts.mode);
  params.set('sample_rate', String(opts.sampleRate));
  params.set('input_audio_codec', 'pcm_s16le');
  params.set('vad_signals', String(opts.vadSignals));
  params.set('flush_signal', String(opts.flushSignal));
  if (opts.highVadSensitivity) {
    params.set('high_vad_sensitivity', 'true');
  }
  return `${opts.baseWsUrl}/speech-to-text/ws?${params.toString()}`;
}

export function buildSarvamTtsConfigPayload(opts) {
  const data = {
    target_language_code: opts.targetLanguageCode,
    speaker: opts.speaker,
    speech_sample_rate: String(opts.sampleRate),
    output_audio_codec: 'linear16',
    pace: opts.pace,
  };
  if (opts.model === 'bulbul:v4-flash') {
    data.pitch = opts.pitch ?? 0.0;
    data.loudness = opts.loudness ?? 1.0;
  } else {
    data.temperature = opts.temperature ?? 0.6;
  }
  return { type: 'config', data };
}

class SarvamSpeechStream extends stt.SpeechStream {
  label = 'northstar.sarvam.SpeechStream';
  #opts;
  #wsFactory;
  #sttParentRef;

  constructor(sttParent, opts, connOptions = DEFAULT_API_CONNECT_OPTIONS, wsFactory = null) {
    super(sttParent, opts.sampleRate, connOptions);
    this.#sttParentRef = sttParent;
    this.#opts = opts;
    this.#wsFactory = wsFactory || ((url, options) => new WebSocket(url, options));
  }

  async mainTask() {
    try {
      return await super.mainTask();
    } catch (err) {
      this.#opts.onProviderError?.({
        stage: 'STT_WS',
        model: this.#opts.model,
        message: err?.message || String(err),
      });
      // super.mainTask() already emitted `stt_error`; prevent unhandled fire-and-forget rejection in Node 24
      return undefined;
    }
  }

  async run() {
    const wsUrl = buildSarvamSttWsUrl(this.#opts);
    let inputExhausted = false;
    let sessionCycle = 0;

    try {
      while (!inputExhausted && !this.closed && !this.abortSignal.aborted && sessionCycle < 6) {
        sessionCycle++;
        this.#opts.onProviderRequest?.({
          stage: 'STT_WS',
          model: this.#opts.model,
          atMs: performance.now(),
        });
        const ws = this.#wsFactory(wsUrl, {
          headers: { 'api-subscription-key': this.#opts.apiKey },
        });
        this.#sttParentRef?.recordWsAttempt();

        let speaking = false;
        let sawEndSpeechForUtterance = false;
        let streamClosing = false;
        let trailingHangoverFrames = 0;
        const samples50Ms = Math.floor(this.#opts.sampleRate / 20); // 800 @ 16kHz, 400 @ 8kHz
        const byteStream = new AudioByteStream(this.#opts.sampleRate, 1, samples50Ms);
        const earlyMessages = [];
        let earlyCloseCode = null;
        const bufferEarlyMessage = rawBuf => earlyMessages.push(rawBuf);
        const bufferEarlyClose = code => { earlyCloseCode = code; };
        ws.on('message', bufferEarlyMessage);
        ws.once('close', bufferEarlyClose);

        try {
      await new Promise((resolve, reject) => {
        const onOpen = () => {
          this.#sttParentRef?.recordWsOpen();
          cleanup();
          resolve();
        };
        const onError = err => {
          this.#sttParentRef?.recordWsError(err?.message || String(err));
          cleanup();
          reject(new APIError(`Sarvam STT WS connect failed: ${err?.message || err}`, { retryable: true }));
        };
        const onClose = code => {
          this.#sttParentRef?.recordWsClose(code, 'handshake_closed');
          cleanup();
          reject(new APIError(`Sarvam STT WS closed during handshake (${code})`, { retryable: code >= 1006 }));
        };
        const cleanup = () => {
          ws.removeListener('open', onOpen);
          ws.removeListener('error', onError);
          ws.removeListener('close', onClose);
        };
        ws.on('open', onOpen);
        ws.on('error', onError);
        ws.on('close', onClose);
      });

      const putSafe = event => {
        if (!this.queue.closed && !this.closed) {
          try { this.queue.put(event); } catch { /* ignore */ }
        }
      };

      const recvPromise = new Promise((resolve, reject) => {
        let settled = false;
        const rejectOnce = err => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        };
        const resolveOnce = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        const handleMessage = rawBuf => {
          let msg;
          try {
            msg = JSON.parse(rawBuf.toString());
          } catch {
            return;
          }
          if (msg.type === 'events') {
            const sig = msg.data?.signal_type;
            if (sig === 'START_SPEECH' && !speaking) {
              speaking = true;
              sawEndSpeechForUtterance = false;
              this.#sttParentRef?.recordVadState(true);
              putSafe({ type: stt.SpeechEventType.START_OF_SPEECH });
            } else if (sig === 'END_SPEECH' && speaking) {
              speaking = false;
              sawEndSpeechForUtterance = true;
              this.#sttParentRef?.recordVadState(false);
              putSafe({ type: stt.SpeechEventType.END_OF_SPEECH });
            }
            return;
          }
          if (msg.type === 'data') {
            const td = msg.data || {};
            const transcript = typeof td.transcript === 'string' ? td.transcript.trim() : '';
            const lang = normalizeSarvamLanguageCode(td.language_code || this.#opts.languageCode || 'en-IN');
            const requestId = td.request_id || shortuuid();
            const audioDuration = Number(td.metrics?.audio_duration || 0);
            // Only forward explicit ASR transcript confidence (never language_probability!)
            const explicitAsrConfidence = typeof td.transcript_confidence === 'number'
              ? td.transcript_confidence
              : (typeof td.confidence === 'number' ? td.confidence : undefined);

            if (audioDuration > 0) {
              putSafe({
                type: stt.SpeechEventType.RECOGNITION_USAGE,
                requestId,
                recognitionUsage: { audioDuration },
              });
            }

            if (transcript) {
              const isInterim = td.is_final === false || td.partial === true;
              // Do not reopen speech after END_SPEECH when a late FINAL_TRANSCRIPT arrives,
              // so `vadSpeechDetected` clears cleanly and `lastSpeechStartAtMs <= lastSpeechEndAtMs`.
              let openedForFinalOnly = false;
              if (!speaking && isInterim) {
                speaking = true;
                sawEndSpeechForUtterance = false;
                this.#sttParentRef?.recordVadState(true);
                putSafe({ type: stt.SpeechEventType.START_OF_SPEECH });
              } else if (!speaking && !isInterim && !sawEndSpeechForUtterance) {
                openedForFinalOnly = true;
                this.#sttParentRef?.recordVadState(true);
                putSafe({ type: stt.SpeechEventType.START_OF_SPEECH });
              }
              this.#sttParentRef?.recordTranscript(transcript, !isInterim, explicitAsrConfidence);
              putSafe({
                type: isInterim ? stt.SpeechEventType.INTERIM_TRANSCRIPT : stt.SpeechEventType.FINAL_TRANSCRIPT,
                requestId,
                alternatives: [{
                  text: transcript,
                  language: lang,
                  startTime: 0,
                  endTime: audioDuration,
                  ...(explicitAsrConfidence !== undefined ? { confidence: explicitAsrConfidence } : {}),
                }],
              });
              if (openedForFinalOnly) {
                this.#sttParentRef?.recordVadState(false);
                putSafe({ type: stt.SpeechEventType.END_OF_SPEECH });
              } else if (!isInterim) {
                sawEndSpeechForUtterance = false;
              }
            }
            return;
          }
          if (msg.type === 'error') {
            const errMsg = msg.data?.message || msg.data?.error || msg.message || 'Sarvam STT error';
            const errCode = msg.data?.code || msg.code || '';
            this.#sttParentRef?.recordWsError(`[${errCode}] ${errMsg}`);
            rejectOnce(new APIError(`Sarvam STT error [${errCode}]: ${errMsg}`, { retryable: false }));
          }
        };

        const handleClose = (code, reasonBuf) => {
          const reasonStr = reasonBuf ? Buffer.from(reasonBuf).toString('utf8').slice(0, 120) : '';
          this.#sttParentRef?.recordWsClose(code, reasonStr);
          if (!streamClosing && !this.closed && !this.abortSignal.aborted &&
              (code === 1002 || code === 1003 || code === 1007 || code === 1008 || code === 1011)) {
            rejectOnce(new APIError(`Sarvam STT WS closed unexpectedly (${code})`, { retryable: false }));
          } else {
            if (!this.closed && !this.abortSignal.aborted && code !== 1000) {
              // Server closed idle stream; prevent tight reconnect loop if maxRetry === 0
              inputExhausted = true;
            }
            resolveOnce();
          }
        };

        ws.removeListener('message', bufferEarlyMessage);
        ws.removeListener('close', bufferEarlyClose);
        ws.on('message', handleMessage);
        ws.once('close', handleClose);
        ws.once('error', err => {
          this.#sttParentRef?.recordWsError(err?.message || String(err));
          rejectOnce(new APIError(`Sarvam STT WS error: ${err?.message || err}`, { retryable: true }));
        });

        for (const buffered of earlyMessages) {
          handleMessage(buffered);
        }
        earlyMessages.length = 0;
        if (earlyCloseCode !== null) {
          handleClose(earlyCloseCode);
        }
      });

      const onAbort = () => {
        streamClosing = true;
        try { this.input.close(); } catch { /* ignore */ }
        try { ws.close(); } catch { /* ignore */ }
        setTimeout(() => {
          if (ws.readyState !== WebSocket.CLOSED) {
            try { ws.terminate(); } catch { /* ignore */ }
          }
        }, 350).unref?.();
      };
      this.abortSignal.addEventListener('abort', onAbort, { once: true });

      const sendLoop = (async () => {
        try {
          while (!this.closed && !this.abortSignal.aborted && ws.readyState === WebSocket.OPEN) {
            let cleanupWaitListeners = null;
            const nextItem = await Promise.race([
              this.input.next(),
              new Promise(resolveAbort => {
                if (this.abortSignal.aborted || ws.readyState !== WebSocket.OPEN) {
                  resolveAbort({ abortedOrClosed: true });
                  return;
                }
                const finish = () => resolveAbort({ abortedOrClosed: true });
                this.abortSignal.addEventListener('abort', finish, { once: true });
                ws.once('close', finish);
                cleanupWaitListeners = () => {
                  this.abortSignal.removeEventListener('abort', finish);
                  ws.removeListener('close', finish);
                };
              }),
            ]).finally(() => {
              cleanupWaitListeners?.();
            });
            if (!nextItem || nextItem.abortedOrClosed || nextItem.done) {
              if (nextItem?.done) inputExhausted = true;
              break;
            }
            const item = nextItem.value;
            if (this.closed || this.abortSignal.aborted || ws.readyState !== WebSocket.OPEN) break;

            if (item === stt.SpeechStream.FLUSH_SENTINEL) {
              for (const f of byteStream.flush()) {
                if (!f || !f.samplesPerChannel || f.samplesPerChannel <= 0) continue;
                const pcmBuf = Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength);
                ws.send(JSON.stringify({
                  audio: {
                    data: pcmBuf.toString('base64'),
                    sample_rate: this.#opts.sampleRate,
                    encoding: 'audio/wav',
                  },
                }));
              }
              if (this.#opts.flushSignal) {
                ws.send(JSON.stringify({ type: 'flush' }));
              }
              continue;
            }

            const monoFrame = convertFrameToMonoPcm16(item, this.#opts.sampleRate);
            const chunks = byteStream.write(
              monoFrame.data.buffer.slice(
                monoFrame.data.byteOffset,
                monoFrame.data.byteOffset + monoFrame.data.byteLength,
              ),
            );

            for (const chunk of chunks) {
              if (!chunk || !chunk.samplesPerChannel || chunk.samplesPerChannel <= 0) continue;
              const rms = computeMonoPcmRms(chunk.data);
              this.#sttParentRef?.recordFrameMetric(rms);
              if (this.#opts.shouldSuppressAudioFrame?.(rms)) {
                this.#sttParentRef?.recordEchoSuppressed();
                continue;
              }
              if (rms >= this.#opts.energyFloorRms) {
                trailingHangoverFrames = 14; // keep ~700 ms trailing silence so server VAD sees END_SPEECH cleanly
              } else if (trailingHangoverFrames > 0) {
                trailingHangoverFrames--;
              } else {
                this.#sttParentRef?.recordSilentSkipped();
                continue;
              }
              this.#sttParentRef?.recordForwarded();
              const pcmBuf = Buffer.from(chunk.data.buffer, chunk.data.byteOffset, chunk.data.byteLength);
              ws.send(JSON.stringify({
                audio: {
                  data: pcmBuf.toString('base64'),
                  sample_rate: this.#opts.sampleRate,
                  encoding: 'audio/wav',
                },
              }));
            }
          }
        } finally {
          streamClosing = true;
          if (ws.readyState === WebSocket.OPEN && (inputExhausted || this.closed || this.abortSignal.aborted)) {
            try {
              ws.send(JSON.stringify({
                type: 'end_of_stream',
                audio: { data: '', sample_rate: this.#opts.sampleRate, encoding: 'audio/wav' },
              }));
            } catch { /* ignore */ }
            setTimeout(() => {
              if (ws.readyState === WebSocket.OPEN) {
                try { ws.close(1000); } catch { /* ignore */ }
              }
              setTimeout(() => {
                if (ws.readyState !== WebSocket.CLOSED) {
                  try { ws.terminate(); } catch { /* ignore */ }
                }
              }, 300).unref?.();
            }, 120).unref?.();
          }
        }
      })();

      await Promise.all([sendLoop, recvPromise]);
        } finally {
          streamClosing = true;
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            try { ws.close(); } catch { /* ignore */ }
          }
        }
      }
    } finally {
      try { this.input.close(); } catch { /* ignore */ }
    }
  }
}

export class SarvamStreamingSTT extends stt.STT {
  label = 'northstar.sarvam.STT';
  #opts;
  #wsFactory;
  #stats = {
    framesReceived: 0,
    framesForwarded: 0,
    framesSuppressedByEchoGate: 0,
    silentFramesSkipped: 0,
    peakRms: 0,
    recentRms: 0,
    wsConnected: false,
    wsOpenCount: 0,
    wsConnectAttempts: 0,
    wsCloseCode: null,
    wsCloseReason: null,
    vadSpeechDetected: false,
    lastSpeechStartAtMs: null,
    lastSpeechEndAtMs: null,
    lastInterimTranscript: null,
    lastFinalTranscript: null,
    explicitConfidenceEvents: 0,
    lastError: null,
  };

  constructor(rawOpts = {}, { wsFactory = null } = {}) {
    ensureAgentsLoggerInitialized();
    const validated = validateSarvamSttConfig(rawOpts);
    if (!validated.apiKey) {
      throw new SarvamConfigurationError('MISSING_SARVAM_API_KEY', 'SARVAM_API_KEY is required for SarvamStreamingSTT');
    }
    super({ streaming: true, interimResults: true, alignedTranscript: false });
    this.#opts = validated;
    this.#wsFactory = wsFactory;
  }

  recordFrameMetric(rms) {
    const rounded = Number(rms.toFixed(5));
    this.#stats.framesReceived++;
    this.#stats.recentRms = rounded;
    if (rounded > this.#stats.peakRms) this.#stats.peakRms = rounded;
  }
  recordEchoSuppressed() { this.#stats.framesSuppressedByEchoGate++; }
  recordSilentSkipped() { this.#stats.silentFramesSkipped++; }
  recordForwarded() { this.#stats.framesForwarded++; }
  recordWsAttempt() { this.#stats.wsConnectAttempts++; }
  recordWsOpen() {
    this.#stats.wsConnected = true;
    this.#stats.wsOpenCount++;
    this.#stats.lastError = null;
  }
  recordWsClose(code, reason = '') {
    this.#stats.wsConnected = false;
    this.#stats.vadSpeechDetected = false;
    this.#stats.wsCloseCode = code ?? null;
    this.#stats.wsCloseReason = reason ? String(reason).slice(0, 120) : null;
  }
  recordWsError(msg) {
    this.#stats.lastError = String(msg || 'STT WS error').slice(0, 160);
  }
  recordVadState(speaking) {
    const now = Date.now();
    this.#stats.vadSpeechDetected = Boolean(speaking);
    if (speaking) {
      this.#stats.lastSpeechStartAtMs = now;
    } else {
      const start = this.#stats.lastSpeechStartAtMs;
      this.#stats.lastSpeechEndAtMs = start !== null && now < start ? start : now;
    }
  }
  recordTranscript(text, isFinal, explicitConfidence = undefined) {
    const clipped = String(text || '').slice(0, 200);
    if (isFinal) this.#stats.lastFinalTranscript = clipped;
    else this.#stats.lastInterimTranscript = clipped;
    if (typeof explicitConfidence === 'number' && Number.isFinite(explicitConfidence)) {
      this.#stats.explicitConfidenceEvents++;
    }
  }
  stats() { return { ...this.#stats }; }

  get model() { return this.#opts.model; }
  get provider() { return 'sarvam'; }
  get sampleRate() { return this.#opts.sampleRate; }
  get config() {
    const {
      apiKey: _redacted,
      shouldSuppressAudioFrame: _fn1,
      onProviderRequest: _fn2,
      onProviderError: _fn3,
      ...publicCfg
    } = this.#opts;
    return Object.freeze(publicCfg);
  }

  async _recognize() {
    throw new APIError('Use streaming SarvamSpeechStream (`stream()`) for live conversations', { retryable: false });
  }

  stream(options = {}) {
    return new SarvamSpeechStream(
      this,
      this.#opts,
      options.connOptions ?? { ...DEFAULT_API_CONNECT_OPTIONS, maxRetry: 0 },
      this.#wsFactory,
    );
  }
}

class SarvamSynthesizeStream extends tts.SynthesizeStream {
  label = 'northstar.sarvam.SynthesizeStream';
  #opts;
  #wsFactory;
  #ttsParentRef;

  constructor(ttsParent, opts, connOptions = DEFAULT_API_CONNECT_OPTIONS, wsFactory = null) {
    ensureAgentsLoggerInitialized();
    super(ttsParent, connOptions);
    this.#ttsParentRef = ttsParent;
    this.#opts = opts;
    this.#wsFactory = wsFactory || ((url, options) => new WebSocket(url, options));
  }

  async run() {
    const requestId = shortuuid();
    const segmentId = shortuuid();
    const url = new URL(`${this.#opts.baseWsUrl}/text-to-speech/ws`);
    url.searchParams.set('model', this.#opts.model);
    url.searchParams.set('send_completion_event', 'true');

    this.#opts.onProviderRequest?.({
      stage: 'TTS_WS',
      model: this.#opts.model,
      speaker: this.#opts.speaker,
      atMs: performance.now(),
    });

    const ws = this.#wsFactory(url.toString(), {
      headers: { 'api-subscription-key': this.#opts.apiKey },
    });

    let aborted = false;
    let firstFrameSeen = false;
    let nonSilentSignaled = false;
    let totalTextLength = 0;
    let framesEmittedThisRun = 0;
    let nonSilentFramesThisRun = 0;
    let carryByte = null;
    let responseWatchdog = null;

    const clearWatchdog = () => {
      if (responseWatchdog) {
        clearTimeout(responseWatchdog);
        responseWatchdog = null;
      }
    };

    try {
      await new Promise((resolve, reject) => {
        const connectTimer = setTimeout(() => {
          cleanup();
          try { ws.terminate?.(); } catch { /* ignore */ }
          reject(new APIError(
            `Sarvam TTS WS handshake timed out after ${this.#opts.connectTimeoutMs}ms`,
            { retryable: false },
          ));
        }, this.#opts.connectTimeoutMs);
        connectTimer.unref?.();

        const onOpen = () => { cleanup(); resolve(); };
        const onError = err => {
          cleanup();
          reject(new APIError(`Sarvam TTS WS connect failed: ${err?.message || err}`, { retryable: true }));
        };
        const onClose = (code, reasonBuf) => {
          cleanup();
          const reasonStr = reasonBuf ? Buffer.from(reasonBuf).toString('utf8').slice(0, 160) : '';
          reject(new APIError(
            `Sarvam TTS WS closed during connect (${code}${reasonStr ? `: ${reasonStr}` : ''})`,
            { retryable: code >= 1006 },
          ));
        };
        const cleanup = () => {
          clearTimeout(connectTimer);
          ws.removeListener('open', onOpen);
          ws.removeListener('error', onError);
          ws.removeListener('close', onClose);
        };
        ws.on('open', onOpen);
        ws.on('error', onError);
        ws.on('close', onClose);
      });

      ws.send(JSON.stringify(buildSarvamTtsConfigPayload(this.#opts)));

      const frameSamples20Ms = Math.floor(this.#opts.sampleRate * 0.02);
      const bstream = new AudioByteStream(this.#opts.sampleRate, 1, frameSamples20Ms);
      let finalReceived = false;
      let lastFrame;

      const emitBufferedFrame = isFinal => {
        if (lastFrame && lastFrame.samplesPerChannel > 0 && !this.queue.closed && !aborted) {
          clearWatchdog();
          const rms = computeMonoPcmRms(lastFrame.data);
          if (!firstFrameSeen) {
            firstFrameSeen = true;
            this.#opts.onFirstFrame?.({ requestId, textLength: totalTextLength, rms, atMs: performance.now() });
          }
          if (rms > 0.0005) {
            nonSilentFramesThisRun++;
            if (!nonSilentSignaled) {
              nonSilentSignaled = true;
              this.#opts.onAudioGenerated?.({ requestId, rms, atMs: performance.now() });
            }
          }
          framesEmittedThisRun++;
          this.#ttsParentRef?.recordFrameEmitted(rms > 0.0005);
          this.queue.put({ requestId, segmentId, frame: lastFrame, final: isFinal });
          lastFrame = undefined;
        }
      };

      let rejectRecvTask = null;
      const recvTask = new Promise((resolve, reject) => {
        let settled = false;
        const resolveOnce = () => {
          if (!settled) {
            settled = true;
            clearWatchdog();
            resolve();
          }
        };
        const rejectOnce = err => {
          if (!settled) {
            settled = true;
            clearWatchdog();
            reject(err);
          }
        };
        rejectRecvTask = rejectOnce;

        const onAbortNow = () => {
          aborted = true;
          this.#ttsParentRef?.recordAbort();
          try { this.input.close(); } catch { /* ignore */ }
          // Immediate barge-in cancellation: do NOT send flush or wait 1,000 ms!
          try {
            if (typeof ws.terminate === 'function') ws.terminate();
            else ws.close();
          } catch { /* ignore */ }
          resolveOnce();
        };
        if (this.abortController.signal.aborted) {
          onAbortNow();
          return;
        }
        this.abortController.signal.addEventListener('abort', onAbortNow, { once: true });

        ws.on('message', rawBuf => {
          if (aborted) return;
          let msg;
          try {
            msg = JSON.parse(rawBuf.toString());
          } catch {
            return;
          }
          if (msg.type === 'audio') {
            const audioB64 = msg.data?.audio || msg.audio || '';
            if (!audioB64) return;
            clearWatchdog();
            const raw = Buffer.from(audioB64, 'base64');
            const { alignedBuffer, nextCarryByte } = extractPcm16Chunk(raw, carryByte);
            carryByte = nextCarryByte;
            if (alignedBuffer.byteLength === 0) return;
            const pcmSlice = alignedBuffer.buffer.slice(
              alignedBuffer.byteOffset,
              alignedBuffer.byteOffset + alignedBuffer.byteLength,
            );
            for (const frame of bstream.write(pcmSlice)) {
              if (!frame || !frame.samplesPerChannel || frame.samplesPerChannel <= 0) continue;
              emitBufferedFrame(false);
              lastFrame = frame;
            }
            return;
          }
          if (msg.type === 'event' && msg.data?.event_type === 'final') {
            finalReceived = true;
            for (const frame of bstream.flush()) {
              if (!frame || !frame.samplesPerChannel || frame.samplesPerChannel <= 0) continue;
              emitBufferedFrame(false);
              lastFrame = frame;
            }
            emitBufferedFrame(true);
            if (!aborted && totalTextLength > 0 && framesEmittedThisRun === 0) {
              rejectOnce(new APIError(
                'Sarvam TTS completed with zero audio frames (`final` event had no preceding audio)',
                { retryable: false },
              ));
              return;
            }
            if (!this.queue.closed) {
              this.queue.put(tts.SynthesizeStream.END_OF_STREAM);
            }
            resolveOnce();
            return;
          }
          if (msg.type === 'error') {
            const errMsg = msg.data?.message || msg.message || 'Unknown Sarvam TTS WS error';
            const errCode = msg.data?.code || msg.code || '';
            rejectOnce(new APIError(`Sarvam TTS WS error [${errCode}]: ${errMsg}`, { retryable: false }));
          }
        });

        ws.once('close', (code, reasonBuf) => {
          if (!aborted && !finalReceived) {
            for (const frame of bstream.flush()) {
              if (!frame || !frame.samplesPerChannel || frame.samplesPerChannel <= 0) continue;
              emitBufferedFrame(false);
              lastFrame = frame;
            }
            emitBufferedFrame(true);
            if (totalTextLength > 0 && framesEmittedThisRun === 0) {
              const reasonStr = reasonBuf ? Buffer.from(reasonBuf).toString('utf8').slice(0, 160) : '';
              rejectOnce(new APIError(
                `Sarvam TTS WS closed (${code}${reasonStr ? `: ${reasonStr}` : ''}) without returning any audio frames`,
                { retryable: false },
              ));
              return;
            }
            if (!this.queue.closed) {
              this.queue.put(tts.SynthesizeStream.END_OF_STREAM);
            }
          }
          resolveOnce();
        });

        ws.once('error', err => {
          if (!aborted) {
            rejectOnce(new APIError(`Sarvam TTS socket error: ${err?.message || err}`, { retryable: false }));
          } else {
            resolveOnce();
          }
        });
      });

      const sendTask = (async () => {
        let pendingText = '';
        const sendTextFrame = str => {
          const trimmed = String(str || '').trim();
          if (!trimmed) return;
          if (ws.readyState === WebSocket.OPEN && !aborted && !this.abortController.signal.aborted) {
            ws.send(JSON.stringify({ type: 'text', data: { text: trimmed } }));
          }
        };
        const flushPendingText = (forceAll = false) => {
          if (!pendingText.trim()) {
            pendingText = '';
            return;
          }
          // Standard NORTHSTAR prompts (<= 450 chars, e.g. 151-char Hindi greeting) are sent as
          // a single `{type:'text'}` + `{type:'flush'}` sequence — matching the exact protocol
          // verified against real Sarvam Cloud in `sarvam-stage-c-latest.wav`.
          if (forceAll && pendingText.length <= 450) {
            sendTextFrame(pendingText);
            pendingText = '';
            return;
          }
          if (forceAll) {
            for (const s of splitIndicSentences(pendingText, 12)) {
              sendTextFrame(s);
            }
            pendingText = '';
            return;
          }
          // Only pre-split mid-stream when accumulated text exceeds 450 chars
          if (pendingText.length > 450) {
            const lastBoundary = Math.max(
              pendingText.lastIndexOf('.'),
              pendingText.lastIndexOf('?'),
              pendingText.lastIndexOf('!'),
              pendingText.lastIndexOf('।'),
              pendingText.lastIndexOf('\u0965'),
              pendingText.lastIndexOf('\n'),
            );
            if (lastBoundary >= 40) {
              const readyPart = pendingText.slice(0, lastBoundary + 1);
              pendingText = pendingText.slice(lastBoundary + 1);
              for (const s of splitIndicSentences(readyPart, 12)) {
                sendTextFrame(s);
              }
            }
          }
        };

        for await (const chunk of this.input) {
          if (aborted || this.abortController.signal.aborted || ws.readyState !== WebSocket.OPEN) break;
          if (chunk === tts.SynthesizeStream.FLUSH_SENTINEL) {
            flushPendingText(true);
            continue;
          }
          const str = String(chunk);
          totalTextLength += str.length;
          pendingText += str;
          flushPendingText(false);
        }
        flushPendingText(true);

        if (!aborted && !this.abortController.signal.aborted && ws.readyState === WebSocket.OPEN && totalTextLength > 0) {
          ws.send(JSON.stringify({ type: 'flush' }));
          if (framesEmittedThisRun === 0) {
            responseWatchdog = setTimeout(() => {
              if (!aborted && framesEmittedThisRun === 0) {
                try { ws.terminate?.(); } catch { /* ignore */ }
                rejectRecvTask?.(new APIError(
                  `Sarvam TTS timed out waiting ${this.#opts.responseTimeoutMs}ms for first audio frame`,
                  { retryable: false },
                ));
              }
            }, this.#opts.responseTimeoutMs);
            responseWatchdog.unref?.();
          }
        } else if (!aborted && totalTextLength === 0) {
          if (!this.queue.closed) {
            this.queue.put(tts.SynthesizeStream.END_OF_STREAM);
          }
          try { ws.close(1000); } catch { /* ignore */ }
        }
      })();

      await Promise.all([sendTask, recvTask]);
    } catch (err) {
      this.#opts.onProviderError?.({
        stage: 'TTS_WS',
        model: this.#opts.model,
        message: err?.message || String(err),
      });
      throw err;
    } finally {
      clearWatchdog();
      try { this.input.close(); } catch { /* ignore */ }
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          if (aborted && typeof ws.terminate === 'function') ws.terminate();
          else ws.close();
        } catch { /* ignore */ }
      }
    }
  }
}

class SarvamChunkedStream extends tts.ChunkedStream {
  label = 'northstar.sarvam.ChunkedStream';
  #opts;
  #fetchFn;
  #ttsParentRef;

  constructor(text, ttsParent, opts, connOptions = DEFAULT_API_CONNECT_OPTIONS, abortSignal = undefined, fetchFn = fetch) {
    ensureAgentsLoggerInitialized();
    super(text, ttsParent, connOptions, abortSignal);
    this.#ttsParentRef = ttsParent;
    this.#opts = opts;
    this.#fetchFn = fetchFn;
  }

  async mainTask() {
    try {
      return await super.mainTask();
    } catch (err) {
      this.#opts.onProviderError?.({
        stage: 'TTS_REST',
        model: this.#opts.model,
        message: err?.message || String(err),
      });
      return undefined;
    }
  }

  async run() {
    const requestId = shortuuid();
    this.#opts.onProviderRequest?.({
      stage: 'TTS_REST',
      model: this.#opts.model,
      speaker: this.#opts.speaker,
      atMs: performance.now(),
    });
    const body = {
      text: this.inputText,
      target_language_code: this.#opts.targetLanguageCode,
      speaker: this.#opts.speaker,
      model: this.#opts.model,
      pace: this.#opts.pace,
      speech_sample_rate: String(this.#opts.sampleRate),
      output_audio_codec: 'wav',
      ...(this.#opts.model === 'bulbul:v4-flash'
        ? { pitch: this.#opts.pitch ?? 0.0, loudness: this.#opts.loudness ?? 1.0 }
        : { temperature: this.#opts.temperature ?? 0.6 }),
    };

    const res = await this.#fetchFn(`${this.#opts.baseHttpUrl}/text-to-speech`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': this.#opts.apiKey,
      },
      body: JSON.stringify(body),
      signal: this.abortSignal,
    });
    if (!res.ok) {
      const errBody = await res.text();
      throw new APIError(`Sarvam REST TTS error ${res.status}: ${errBody}`, { retryable: res.status >= 500 });
    }
    const json = await res.json();
    const audioB64 = json?.audios?.[0];
    if (!audioB64) {
      throw new APIError('Sarvam REST TTS returned empty audio', { retryable: false });
    }
    const raw = Buffer.from(audioB64, 'base64');
    const { alignedBuffer } = extractPcm16Chunk(raw, null);
    const pcmData = alignedBuffer.buffer.slice(
      alignedBuffer.byteOffset,
      alignedBuffer.byteOffset + alignedBuffer.byteLength,
    );
    const frameSamples20Ms = Math.floor(this.#opts.sampleRate * 0.02);
    const bstream = new AudioByteStream(this.#opts.sampleRate, 1, frameSamples20Ms);
    const frames = [...bstream.write(pcmData), ...bstream.flush()].filter(
      f => f && f.samplesPerChannel > 0,
    );
    if (frames.length === 0) {
      throw new APIError('Sarvam REST TTS decoded zero PCM frames', { retryable: false });
    }
    let nonSilentSignaled = false;
    for (let i = 0; i < frames.length; i++) {
      const rms = computeMonoPcmRms(frames[i].data);
      if (i === 0) {
        this.#opts.onFirstFrame?.({ requestId, textLength: this.inputText.length, rms, atMs: performance.now() });
      }
      if (rms > 0.0005 && !nonSilentSignaled) {
        nonSilentSignaled = true;
        this.#opts.onAudioGenerated?.({ requestId, rms, atMs: performance.now() });
      }
      this.#ttsParentRef?.recordFrameEmitted(rms > 0.0005);
      this.queue.put({
        requestId,
        segmentId: requestId,
        frame: frames[i],
        final: i === frames.length - 1,
      });
    }
    this.queue.close();
  }
}

export class SarvamStreamingTTS extends tts.TTS {
  label = 'northstar.sarvam.TTS';
  #opts;
  #wsFactory;
  #fetchFn;
  #stats = {
    wsStreamsOpened: 0,
    restRequests: 0,
    framesEmitted: 0,
    nonSilentFramesEmitted: 0,
    aborts: 0,
  };

  constructor(rawOpts = {}, { wsFactory = null, fetchFn = fetch } = {}) {
    ensureAgentsLoggerInitialized();
    const validated = validateSarvamTtsConfig(rawOpts);
    if (!validated.apiKey) {
      throw new SarvamConfigurationError('MISSING_SARVAM_API_KEY', 'SARVAM_API_KEY is required for SarvamStreamingTTS');
    }
    super(validated.sampleRate, 1, { streaming: true });
    this.#opts = validated;
    this.#wsFactory = wsFactory;
    this.#fetchFn = fetchFn;
  }

  recordFrameEmitted(nonSilent = false) {
    this.#stats.framesEmitted++;
    if (nonSilent) this.#stats.nonSilentFramesEmitted++;
  }
  recordAbort() { this.#stats.aborts++; }
  stats() { return { ...this.#stats }; }

  get model() { return this.#opts.model; }
  get provider() { return 'sarvam'; }
  get speaker() { return this.#opts.speaker; }
  get config() {
    const {
      apiKey: _redacted,
      onFirstFrame: _fn1,
      onProviderRequest: _fn2,
      onAudioGenerated: _fn3,
      onProviderError: _fn4,
      ...publicCfg
    } = this.#opts;
    return Object.freeze(publicCfg);
  }

  synthesize(text, connOptions, abortSignal) {
    this.#stats.restRequests++;
    return new SarvamChunkedStream(
      text,
      this,
      this.#opts,
      connOptions ?? { ...DEFAULT_API_CONNECT_OPTIONS, maxRetry: 0 },
      abortSignal,
      this.#fetchFn,
    );
  }

  stream(options = {}) {
    this.#stats.wsStreamsOpened++;
    return new SarvamSynthesizeStream(
      this,
      this.#opts,
      options.connOptions ?? { ...DEFAULT_API_CONNECT_OPTIONS, maxRetry: 0 },
      this.#wsFactory,
    );
  }
}

export const STAGE_C_DIAGNOSTIC_SENTENCE = 'Namaste, main Kaveri Crafts ki AI assistant hoon.';

function isLoopbackDiagnosticEndpoint(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  } catch {
    return false;
  }
}

/**
 * Stage C standalone Sarvam TTS diagnostic (completely independent of LiveKit, microphone, STT, LLM, or order DB).
 * Supports `'ws'`, `'rest'`, or `'compare'` (executes both official REST API and `SarvamStreamingTTS` WebSocket adapter
 * and compares their decoded PCM16 sample rate, duration, and non-silent RMS energy).
 *
 * Strictly blocks cloud billable requests unless `authorizeLiveSpend === true`.
 */
export async function runSarvamStageCDiagnostic({
  apiKey = process.env.SARVAM_API_KEY || '',
  text = STAGE_C_DIAGNOSTIC_SENTENCE,
  mode = 'ws',
  model = DEFAULT_SARVAM_TTS_MODEL,
  speaker = DEFAULT_BULBUL_V4_SPEAKER,
  targetLanguageCode = 'hi-IN',
  sampleRate = 24000,
  baseHttpUrl = 'https://api.sarvam.ai',
  baseWsUrl = 'wss://api.sarvam.ai',
  authorizeLiveSpend = false,
  onProviderRequest = null,
  wsFactory = null,
  fetchFn = fetch,
} = {}) {
  const synthText = String(text || STAGE_C_DIAGNOSTIC_SENTENCE).trim().slice(0, 240);
  const isCloud = !isLoopbackDiagnosticEndpoint(baseHttpUrl) || !isLoopbackDiagnosticEndpoint(baseWsUrl);
  const ratePer1kInr = model === 'bulbul:v3' ? 3.0 : 2.0;
  const callsCount = mode === 'compare' ? 2 : 1;
  const estimatedCostInr = Number(((synthText.length * ratePer1kInr * callsCount) / 1000).toFixed(6));

  if (isCloud && authorizeLiveSpend !== true) {
    throw new SarvamConfigurationError(
      'LIVE_TTS_DIAGNOSTIC_NOT_AUTHORIZED',
      `Stage C Sarvam TTS diagnostic requires explicit authorization (estimated cost: INR ${estimatedCostInr.toFixed(4)} for ${synthText.length} chars × ${callsCount} request(s)).`,
      { estimatedCostInr, characters: synthText.length, callsCount, model, speaker },
    );
  }

  const ttsAdapter = new SarvamStreamingTTS({
    apiKey,
    model,
    speaker,
    targetLanguageCode,
    sampleRate,
    baseHttpUrl,
    baseWsUrl,
    onProviderRequest,
  }, { wsFactory, fetchFn });

  async function collectFramesFromStream(iterable) {
    const startedAt = performance.now();
    let firstFrameLatencyMs = null;
    const pcmChunks = [];
    let frameCount = 0;
    let nonSilentFrameCount = 0;
    let peakRms = 0;
    let totalSamples = 0;

    for await (const pkt of iterable) {
      if (pkt === tts.SynthesizeStream.END_OF_STREAM) break;
      const frame = pkt?.frame;
      if (!frame) continue;
      if (firstFrameLatencyMs === null) {
        firstFrameLatencyMs = Number((performance.now() - startedAt).toFixed(2));
      }
      frameCount++;
      const rms = computeMonoPcmRms(frame.data);
      if (rms > 0.0005) nonSilentFrameCount++;
      if (rms > peakRms) peakRms = Number(rms.toFixed(5));
      totalSamples += frame.samplesPerChannel;
      pcmChunks.push(Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
    }

    const pcmAll = Buffer.concat(pcmChunks);
    const wavBuffer = buildPcm16WavBuffer(pcmAll, sampleRate, 1);
    const durationSeconds = Number((totalSamples / sampleRate).toFixed(3));
    return {
      frameCount,
      nonSilentFrameCount,
      peakRms,
      totalSamples,
      sampleRate,
      durationSeconds,
      firstFrameLatencyMs,
      totalLatencyMs: Number((performance.now() - startedAt).toFixed(2)),
      wavBuffer,
      wavBytes: wavBuffer.byteLength,
    };
  }

  let wsResult = null;
  let restResult = null;

  if (mode === 'ws' || mode === 'compare') {
    const wsStream = ttsAdapter.stream({ connOptions: { ...DEFAULT_API_CONNECT_OPTIONS, maxRetry: 0 } });
    wsStream.pushText(synthText);
    wsStream.flush();
    wsStream.endInput();
    wsResult = await collectFramesFromStream(wsStream);
    if (wsResult.nonSilentFrameCount === 0) {
      throw new APIError('Sarvam WS TTS diagnostic produced zero non-silent audio frames', { retryable: false });
    }
  }

  if (mode === 'rest' || mode === 'compare') {
    const restStream = ttsAdapter.synthesize(synthText, { ...DEFAULT_API_CONNECT_OPTIONS, maxRetry: 0 });
    restResult = await collectFramesFromStream(restStream);
    if (restResult.nonSilentFrameCount === 0) {
      throw new APIError('Sarvam REST TTS diagnostic produced zero non-silent audio frames', { retryable: false });
    }
  }

  const primary = wsResult || restResult;
  return {
    ok: true,
    mode,
    text: synthText,
    characters: synthText.length,
    model,
    speaker,
    targetLanguageCode,
    sampleRate,
    estimatedCostInr: isCloud ? estimatedCostInr : 0,
    cloudBillable: isCloud,
    wavBuffer: primary.wavBuffer,
    wavBytes: primary.wavBytes,
    durationSeconds: primary.durationSeconds,
    peakRms: primary.peakRms,
    frameCount: primary.frameCount,
    nonSilentFrameCount: primary.nonSilentFrameCount,
    firstFrameLatencyMs: primary.firstFrameLatencyMs,
    comparison: mode === 'compare' ? {
      wsDurationSeconds: wsResult.durationSeconds,
      restDurationSeconds: restResult.durationSeconds,
      wsPeakRms: wsResult.peakRms,
      restPeakRms: restResult.peakRms,
      wsFirstFrameMs: wsResult.firstFrameLatencyMs,
      restFirstFrameMs: restResult.firstFrameLatencyMs,
      bothNonSilent: wsResult.nonSilentFrameCount > 0 && restResult.nonSilentFrameCount > 0,
    } : null,
  };
}
