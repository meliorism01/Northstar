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
  shortuuid,
  stt,
  tokenize,
  tts,
} from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { WebSocket } from 'ws';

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
    baseHttpUrl: String(raw.baseHttpUrl || 'https://api.sarvam.ai').replace(/\/+$/, ''),
    baseWsUrl: String(raw.baseWsUrl || 'wss://api.sarvam.ai').replace(/\/+$/, ''),
    shouldSuppressAudioFrame: typeof raw.shouldSuppressAudioFrame === 'function' ? raw.shouldSuppressAudioFrame : null,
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
    baseHttpUrl: String(raw.baseHttpUrl || 'https://api.sarvam.ai').replace(/\/+$/, ''),
    baseWsUrl: String(raw.baseWsUrl || 'wss://api.sarvam.ai').replace(/\/+$/, ''),
    onFirstFrame: typeof raw.onFirstFrame === 'function' ? raw.onFirstFrame : null,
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
    model: opts.model,
    target_language_code: opts.targetLanguageCode,
    speaker: opts.speaker,
    speech_sample_rate: opts.sampleRate,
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
    } catch {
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
        const ws = this.#wsFactory(wsUrl, {
          headers: { 'api-subscription-key': this.#opts.apiKey },
        });

        let speaking = false;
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
        const onOpen = () => { cleanup(); resolve(); };
        const onError = err => {
          cleanup();
          reject(new APIError(`Sarvam STT WS connect failed: ${err?.message || err}`, { retryable: true }));
        };
        const onClose = code => {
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
              putSafe({ type: stt.SpeechEventType.START_OF_SPEECH });
            } else if (sig === 'END_SPEECH' && speaking) {
              speaking = false;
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
              if (!speaking) {
                speaking = true;
                putSafe({ type: stt.SpeechEventType.START_OF_SPEECH });
              }
              const isInterim = td.is_final === false || td.partial === true;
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
            }
            return;
          }
          if (msg.type === 'error') {
            const errMsg = msg.data?.message || msg.data?.error || msg.message || 'Sarvam STT error';
            const errCode = msg.data?.code || msg.code || '';
            rejectOnce(new APIError(`Sarvam STT error [${errCode}]: ${errMsg}`, { retryable: false }));
          }
        };

        const handleClose = code => {
          if (!streamClosing && !this.closed && !this.abortSignal.aborted && code !== 1000) {
            rejectOnce(new APIError(`Sarvam STT WS closed unexpectedly (${code})`, { retryable: true }));
          } else {
            resolveOnce();
          }
        };

        ws.removeListener('message', bufferEarlyMessage);
        ws.removeListener('close', bufferEarlyClose);
        ws.on('message', handleMessage);
        ws.once('close', handleClose);
        ws.once('error', err => {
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
      };
      this.abortSignal.addEventListener('abort', onAbort, { once: true });

      const sendLoop = (async () => {
        try {
          while (!this.closed && !this.abortSignal.aborted && ws.readyState === WebSocket.OPEN) {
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
              }),
            ]);
            if (!nextItem || nextItem.abortedOrClosed || nextItem.done) {
              if (nextItem?.done) inputExhausted = true;
              break;
            }
            const item = nextItem.value;
            if (this.closed || this.abortSignal.aborted || ws.readyState !== WebSocket.OPEN) break;

            if (item === stt.SpeechStream.FLUSH_SENTINEL) {
              for (const f of byteStream.flush()) {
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
  };

  constructor(rawOpts = {}, { wsFactory = null } = {}) {
    const validated = validateSarvamSttConfig(rawOpts);
    if (!validated.apiKey) {
      throw new SarvamConfigurationError('MISSING_SARVAM_API_KEY', 'SARVAM_API_KEY is required for SarvamStreamingSTT');
    }
    super({ streaming: true, interimResults: true, alignedTranscript: false });
    this.#opts = validated;
    this.#wsFactory = wsFactory;
  }

  recordFrameMetric(rms) {
    this.#stats.framesReceived++;
    if (rms > this.#stats.peakRms) this.#stats.peakRms = Number(rms.toFixed(5));
  }
  recordEchoSuppressed() { this.#stats.framesSuppressedByEchoGate++; }
  recordSilentSkipped() { this.#stats.silentFramesSkipped++; }
  recordForwarded() { this.#stats.framesForwarded++; }
  stats() { return { ...this.#stats }; }

  get model() { return this.#opts.model; }
  get provider() { return 'sarvam'; }
  get sampleRate() { return this.#opts.sampleRate; }
  get config() {
    const { apiKey: _redacted, shouldSuppressAudioFrame: _fn, ...publicCfg } = this.#opts;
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
  #tokenizer;
  #ttsParentRef;

  constructor(ttsParent, opts, connOptions = DEFAULT_API_CONNECT_OPTIONS, wsFactory = null) {
    super(ttsParent, connOptions);
    this.#ttsParentRef = ttsParent;
    this.#opts = opts;
    this.#wsFactory = wsFactory || ((url, options) => new WebSocket(url, options));
    this.#tokenizer = new tokenize.basic.SentenceTokenizer({ minSentenceLength: 8 }).stream();
  }

  async run() {
    const requestId = shortuuid();
    const segmentId = shortuuid();
    const url = new URL(`${this.#opts.baseWsUrl}/text-to-speech/ws`);
    url.searchParams.set('model', this.#opts.model);
    url.searchParams.set('send_completion_event', 'true');

    const ws = this.#wsFactory(url.toString(), {
      headers: { 'api-subscription-key': this.#opts.apiKey },
    });

    let aborted = false;
    let firstFrameSeen = false;
    let totalTextLength = 0;

    try {
      await new Promise((resolve, reject) => {
        const onOpen = () => { cleanup(); resolve(); };
        const onError = err => {
          cleanup();
          reject(new APIError(`Sarvam TTS WS connect failed: ${err?.message || err}`, { retryable: true }));
        };
        const onClose = code => {
          cleanup();
          reject(new APIError(`Sarvam TTS WS closed during connect (${code})`, { retryable: code >= 1006 }));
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

      ws.send(JSON.stringify(buildSarvamTtsConfigPayload(this.#opts)));

      const frameSamples20Ms = Math.floor(this.#opts.sampleRate * 0.02);
      const bstream = new AudioByteStream(this.#opts.sampleRate, 1, frameSamples20Ms);
      let finalReceived = false;
      let lastFrame;

      const emitBufferedFrame = isFinal => {
        if (lastFrame && !this.queue.closed && !aborted) {
          if (!firstFrameSeen) {
            firstFrameSeen = true;
            this.#opts.onFirstFrame?.({ requestId, textLength: totalTextLength, atMs: performance.now() });
          }
          this.#ttsParentRef?.recordFrameEmitted();
          this.queue.put({ requestId, segmentId, frame: lastFrame, final: isFinal });
          lastFrame = undefined;
        }
      };

      const recvTask = new Promise((resolve, reject) => {
        const onAbortNow = () => {
          aborted = true;
          this.#ttsParentRef?.recordAbort();
          try { this.input.close(); } catch { /* ignore */ }
          try { this.#tokenizer.close(); } catch { /* ignore */ }
          // Immediate barge-in cancellation: do NOT send flush or wait 1,000 ms!
          try {
            if (typeof ws.terminate === 'function') ws.terminate();
            else ws.close();
          } catch { /* ignore */ }
          resolve();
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
            const audioB64 = msg.data?.audio || '';
            if (!audioB64) return;
            const raw = Buffer.from(audioB64, 'base64');
            const pcmSlice = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
            for (const frame of bstream.write(pcmSlice)) {
              emitBufferedFrame(false);
              lastFrame = frame;
            }
            return;
          }
          if (msg.type === 'event' && msg.data?.event_type === 'final') {
            finalReceived = true;
            for (const frame of bstream.flush()) {
              emitBufferedFrame(false);
              lastFrame = frame;
            }
            emitBufferedFrame(true);
            if (!this.queue.closed) {
              this.queue.put(tts.SynthesizeStream.END_OF_STREAM);
            }
            resolve();
            return;
          }
          if (msg.type === 'error') {
            const errMsg = msg.data?.message || 'Unknown Sarvam TTS WS error';
            const errCode = msg.data?.code || '';
            reject(new APIError(`Sarvam TTS WS error [${errCode}]: ${errMsg}`, { retryable: false }));
          }
        });

        ws.once('close', () => {
          if (!aborted && !finalReceived) {
            for (const frame of bstream.flush()) {
              emitBufferedFrame(false);
              lastFrame = frame;
            }
            emitBufferedFrame(true);
            if (!this.queue.closed) {
              this.queue.put(tts.SynthesizeStream.END_OF_STREAM);
            }
          }
          resolve();
        });

        ws.once('error', err => {
          if (!aborted) {
            reject(new APIError(`Sarvam TTS socket error: ${err?.message || err}`, { retryable: false }));
          } else {
            resolve();
          }
        });
      });

      const inputTask = (async () => {
        for await (const chunk of this.input) {
          if (aborted || this.abortController.signal.aborted) break;
          if (chunk === tts.SynthesizeStream.FLUSH_SENTINEL) {
            this.#tokenizer.flush();
            continue;
          }
          totalTextLength += String(chunk).length;
          this.#tokenizer.pushText(String(chunk));
        }
        this.#tokenizer.endInput();
      })();

      const sendTask = (async () => {
        for await (const tokenEvt of this.#tokenizer) {
          if (aborted || this.abortController.signal.aborted || ws.readyState !== WebSocket.OPEN) break;
          ws.send(JSON.stringify({ type: 'text', data: { text: tokenEvt.token } }));
        }
        if (!aborted && !this.abortController.signal.aborted && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'flush' }));
        }
      })();

      await Promise.all([inputTask, sendTask, recvTask]);
    } finally {
      try { this.input.close(); } catch { /* ignore */ }
      try { this.#tokenizer.close(); } catch { /* ignore */ }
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

  constructor(text, ttsParent, opts, connOptions = DEFAULT_API_CONNECT_OPTIONS, abortSignal = undefined, fetchFn = fetch) {
    super(text, ttsParent, connOptions, abortSignal);
    this.#opts = opts;
    this.#fetchFn = fetchFn;
  }

  async mainTask() {
    try {
      return await super.mainTask();
    } catch {
      // super.mainTask() already emitted `tts_error`; prevent unhandled fire-and-forget rejection in Node 24
      return undefined;
    }
  }

  async run() {
    const requestId = shortuuid();
    const body = {
      text: this.inputText,
      target_language_code: this.#opts.targetLanguageCode,
      speaker: this.#opts.speaker,
      model: this.#opts.model,
      pace: this.#opts.pace,
      speech_sample_rate: this.#opts.sampleRate,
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
    const pcmData = raw.byteLength > 44
      ? raw.buffer.slice(raw.byteOffset + 44, raw.byteOffset + raw.byteLength)
      : raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const frameSamples20Ms = Math.floor(this.#opts.sampleRate * 0.02);
    const bstream = new AudioByteStream(this.#opts.sampleRate, 1, frameSamples20Ms);
    const frames = [...bstream.write(pcmData), ...bstream.flush()];
    for (let i = 0; i < frames.length; i++) {
      if (i === 0) {
        this.#opts.onFirstFrame?.({ requestId, textLength: this.inputText.length, atMs: performance.now() });
      }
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
    aborts: 0,
  };

  constructor(rawOpts = {}, { wsFactory = null, fetchFn = fetch } = {}) {
    const validated = validateSarvamTtsConfig(rawOpts);
    if (!validated.apiKey) {
      throw new SarvamConfigurationError('MISSING_SARVAM_API_KEY', 'SARVAM_API_KEY is required for SarvamStreamingTTS');
    }
    super(validated.sampleRate, 1, { streaming: true });
    this.#opts = validated;
    this.#wsFactory = wsFactory;
    this.#fetchFn = fetchFn;
  }

  recordFrameEmitted() { this.#stats.framesEmitted++; }
  recordAbort() { this.#stats.aborts++; }
  stats() { return { ...this.#stats }; }

  get model() { return this.#opts.model; }
  get provider() { return 'sarvam'; }
  get speaker() { return this.#opts.speaker; }
  get config() {
    const { apiKey: _redacted, onFirstFrame: _fn, ...publicCfg } = this.#opts;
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
