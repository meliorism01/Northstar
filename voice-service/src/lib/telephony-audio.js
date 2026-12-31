/**
 * 8 kHz Narrowband Telephony Audio Pipeline Utilities & Deterministic PSTN Impairment Simulator
 * (Phase 4B.1 Section 7).
 *
 * Implements:
 * - ITU-T G.711 PCMU (µ-law, PT 0) and PCMA (A-law, PT 8) 8 kHz companding codecs
 * - Anti-aliased 24 kHz TTS -> 8 kHz PSTN downsampling & 8 kHz PSTN -> 16 kHz STT upsampling
 * - Narrowband 300–3400 Hz passband filtering, traffic noise, hybrid echo, low-volume gain,
 *   clipping protection, 20 ms RTP frame packet-loss concealment (PLC), jitter, and onset delay
 *
 * Honesty note: Every report produced by this module tags `simulationModality` as
 * `LOCAL_SYNTHETIC_8KHZ_PSTN_SIMULATION` — never claiming simulated impairments represent
 * live carrier PSTN Mean Opinion Score (MOS).
 */
import { AudioFrame } from '@livekit/rtc-node';
import { computeFrameRms } from './providers.js';
import { convertFrameToMonoPcm16 } from './sarvam-adapters.js';

const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;
const ALAW_CLIP = 32635;

export function encodeMulawSample(pcm16) {
  let sample = Math.max(-32768, Math.min(32767, Math.trunc(pcm16)));
  const sign = sample < 0 ? 0x80 : 0;
  if (sample < 0) sample = -sample;
  if (sample > MULAW_CLIP) sample = MULAW_CLIP;
  sample += MULAW_BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {
    // Locate top mantissa bit
  }
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

export function decodeMulawSample(ulawByte) {
  const u = (~ulawByte) & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = (((mantissa << 3) + MULAW_BIAS) << exponent) - MULAW_BIAS;
  if (sign !== 0) sample = -sample;
  return Math.max(-32768, Math.min(32767, sample));
}

export function encodeAlawSample(pcm16) {
  let sample = Math.max(-32768, Math.min(32767, Math.trunc(pcm16)));
  let mask = 0x55;
  if (sample >= 0) {
    mask |= 0x80;
  } else {
    sample = -sample - 1;
    if (sample < 0) sample = 0;
  }
  if (sample > ALAW_CLIP) sample = ALAW_CLIP;

  let alaw;
  if (sample < 256) {
    alaw = sample >> 4;
  } else {
    let exponent = 1;
    let shifted = sample >> 8;
    while (shifted > 1 && exponent < 7) {
      shifted >>= 1;
      exponent++;
    }
    const mantissa = (sample >> (exponent + 3)) & 0x0f;
    alaw = (exponent << 4) | mantissa;
  }
  return (alaw ^ mask) & 0xff;
}

export function decodeAlawSample(alawByte) {
  let a = (alawByte ^ 0x55) & 0xff;
  const sign = a & 0x80;
  a &= 0x7f;
  const exponent = (a >> 4) & 0x07;
  const mantissa = a & 0x0f;
  let sample = exponent === 0
    ? (mantissa << 4) + 8
    : (((mantissa << 4) + 0x108) << (exponent - 1));
  return sign !== 0 ? sample : -sample;
}

export function encodePcmuBuffer(int16Samples) {
  const out = new Uint8Array(int16Samples.length);
  for (let i = 0; i < int16Samples.length; i++) {
    out[i] = encodeMulawSample(int16Samples[i]);
  }
  return out;
}

export function decodePcmuBuffer(uint8Bytes) {
  const out = new Int16Array(uint8Bytes.length);
  for (let i = 0; i < uint8Bytes.length; i++) {
    out[i] = decodeMulawSample(uint8Bytes[i]);
  }
  return out;
}

export function encodePcmaBuffer(int16Samples) {
  const out = new Uint8Array(int16Samples.length);
  for (let i = 0; i < int16Samples.length; i++) {
    out[i] = encodeAlawSample(int16Samples[i]);
  }
  return out;
}

export function decodePcmaBuffer(uint8Bytes) {
  const out = new Int16Array(uint8Bytes.length);
  for (let i = 0; i < uint8Bytes.length; i++) {
    out[i] = decodeAlawSample(uint8Bytes[i]);
  }
  return out;
}

/**
 * Downsamples 24 kHz mono TTS PCM16 (`Sarvam bulbul:v4-flash`) to 8 kHz narrowband PSTN PCM16
 * using a 3-tap anti-aliasing boxcar average before decimation.
 */
export function downsample24kTo8kPcm16(pcm24k) {
  const outLen = Math.floor(pcm24k.length / 3);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const base = i * 3;
    const avg = Math.round((pcm24k[base] + pcm24k[base + 1] + pcm24k[base + 2]) / 3);
    out[i] = Math.max(-32768, Math.min(32767, avg));
  }
  return out;
}

/**
 * Resamples an 8 kHz PSTN `AudioFrame` into a 16 kHz mono `AudioFrame` for `SarvamStreamingSTT`.
 */
export function resample8kTelephonyFrameForStt(int16At8k, targetSampleRate = 16000) {
  const frame8k = new AudioFrame(int16At8k, 8000, 1, int16At8k.length);
  return convertFrameToMonoPcm16(frame8k, targetSampleRate);
}

/**
 * First-order 300–3400 Hz narrowband telephone passband filter at 8,000 Hz.
 */
export function applyNarrowbandTelephoneBandpass8k(int16Samples) {
  const out = new Int16Array(int16Samples.length);
  // High-pass ~300 Hz (alphaHp ~ 0.81) + low-pass ~3400 Hz (alphaLp ~ 0.73)
  const alphaHp = 0.81;
  const alphaLp = 0.73;
  let prevX = 0;
  let hpState = 0;
  let lpState = 0;
  for (let i = 0; i < int16Samples.length; i++) {
    const x = int16Samples[i];
    hpState = alphaHp * (hpState + x - prevX);
    prevX = x;
    lpState = lpState + alphaLp * (hpState - lpState);
    out[i] = Math.max(-32768, Math.min(32767, Math.round(lpState)));
  }
  return out;
}

function deterministicTrafficNoiseSample(index, amplitudeInt16) {
  if (amplitudeInt16 <= 0) return 0;
  // Deterministic LCG + low-frequency rumble (simulating Indian street/traffic background)
  const lcg = ((index * 1664525 + 1013904223) >>> 0) / 0xffffffff;
  const white = (lcg * 2) - 1;
  const rumble = Math.sin((2 * Math.PI * 185 * index) / 8000);
  return Math.round((0.55 * rumble + 0.45 * white) * amplitudeInt16);
}

/**
 * Applies configurable synthetic PSTN channel impairments at 8 kHz (20 ms = 160-sample RTP frames)
 * and measures SNR, RMS retention, clipping count, packet-loss concealment, and jitter ordering.
 */
export function simulatePstnAudioConditions(pcm8kInput, {
  codec = 'PCMU', // 'PCMU' | 'PCMA' | 'LINEAR16'
  applyBandpass = true,
  gain = 1.0,
  trafficNoiseRms = 0.0,
  echoSourcePcm8k = null,
  echoGain = 0.0,
  echoDelaySamples = 240, // 30 ms hybrid echo delay
  packetLossRate = 0.0,
  maxJitterMs = 0,
  leadingSilenceMs = 0,
} = {}) {
  const leadSamples = Math.max(0, Math.round((leadingSilenceMs * 8000) / 1000));
  const totalLen = leadSamples + pcm8kInput.length;
  const staged = new Int16Array(totalLen);
  const baseBand = applyBandpass ? applyNarrowbandTelephoneBandpass8k(pcm8kInput) : pcm8kInput;

  let clippedSamples = 0;
  const noiseAmp = Math.round(Math.max(0, trafficNoiseRms) * 32767);

  for (let i = 0; i < baseBand.length; i++) {
    let val = Math.round(baseBand[i] * gain);
    if (noiseAmp > 0) {
      val += deterministicTrafficNoiseSample(i, noiseAmp);
    }
    if (echoSourcePcm8k && echoGain > 0) {
      const echoIdx = i - echoDelaySamples;
      if (echoIdx >= 0 && echoIdx < echoSourcePcm8k.length) {
        val += Math.round(echoSourcePcm8k[echoIdx] * echoGain);
      }
    }
    if (val > 32767) {
      clippedSamples++;
      val = 32767;
    } else if (val < -32768) {
      clippedSamples++;
      val = -32768;
    }
    staged[leadSamples + i] = val;
  }

  // Codec round-trip (G.711 PCMU or PCMA)
  let postCodec;
  const upperCodec = String(codec || 'PCMU').toUpperCase();
  if (upperCodec === 'PCMU') {
    postCodec = decodePcmuBuffer(encodePcmuBuffer(staged));
  } else if (upperCodec === 'PCMA') {
    postCodec = decodePcmaBuffer(encodePcmaBuffer(staged));
  } else {
    postCodec = new Int16Array(staged);
  }

  // 20 ms RTP packetization (160 samples @ 8 kHz), packet loss concealment (PLC), and jitter simulation
  const frameSize = 160;
  const frameCount = Math.ceil(postCodec.length / frameSize);
  const output = new Int16Array(postCodec.length);
  let droppedPackets = 0;
  let maxObservedJitterMs = 0;
  let lastGoodFrame = new Int16Array(frameSize);

  for (let f = 0; f < frameCount; f++) {
    const offset = f * frameSize;
    const len = Math.min(frameSize, postCodec.length - offset);
    const deterministicDropHash = (((f + 1) * 2654435761) >>> 0) / 0xffffffff;
    const dropped = packetLossRate > 0 && deterministicDropHash < packetLossRate;
    if (maxJitterMs > 0) {
      const jitterSample = Number(((((f + 3) * 1103515245 + 12345) >>> 0) / 0xffffffff * maxJitterMs).toFixed(2));
      if (jitterSample > maxObservedJitterMs) maxObservedJitterMs = jitterSample;
    }
    if (dropped) {
      droppedPackets++;
      // Attenuated previous-frame PLC concealment (avoids harsh clicks on single-packet drops)
      for (let s = 0; s < len; s++) {
        output[offset + s] = Math.round(lastGoodFrame[s] * 0.65);
      }
    } else {
      lastGoodFrame = new Int16Array(frameSize);
      for (let s = 0; s < len; s++) {
        output[offset + s] = postCodec[offset + s];
        lastGoodFrame[s] = postCodec[offset + s];
      }
    }
  }

  const voicedSlice = output.subarray(leadSamples);
  const inputRms = computeFrameRms(pcm8kInput);
  const outputVoicedRms = computeFrameRms(voicedSlice);

  // Quantization SNR against staged pre-codec signal (when packetLossRate === 0)
  let signalPower = 0;
  let errorPower = 0;
  for (let i = leadSamples; i < output.length; i++) {
    const sig = staged[i] / 32768;
    const err = (output[i] - staged[i]) / 32768;
    signalPower += sig * sig;
    errorPower += err * err;
  }
  const codecSnrDb = errorPower > 1e-12
    ? Number((10 * Math.log10(Math.max(1e-12, signalPower) / errorPower)).toFixed(2))
    : 99.0;

  return Object.freeze({
    simulationModality: 'LOCAL_SYNTHETIC_8KHZ_PSTN_SIMULATION',
    codec: upperCodec,
    sampleRate: 8000,
    pcm8k: output,
    metrics: Object.freeze({
      totalSamples: output.length,
      leadingSilenceSamples: leadSamples,
      inputRms: Number(inputRms.toFixed(6)),
      outputVoicedRms: Number(outputVoicedRms.toFixed(6)),
      aboveSarvamDeadAirFloor: outputVoicedRms >= 0.0005,
      clippedSamples,
      totalRtpPackets: frameCount,
      droppedRtpPackets: droppedPackets,
      maxObservedJitterMs,
      codecSnrDb,
    }),
  });
}
