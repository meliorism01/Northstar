/**
 * Phase 4D.4-R1 — Inbound Audio Diagnostics, Silent-Mic Detection, Anti-Silence Recovery,
 * STT WS Failure Recovery, and Real Local WebRTC Bidirectional Multi-Turn Verification.
 *
 * Strictly zero cloud traffic, zero paid Sarvam requests, zero OpenAI calls, temporary SQLite ledger only.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentServer, initializeLogger, log, ServerOptions, stt, tts, voice } from '@livekit/agents';
import { AudioFrame, AudioSource, LocalAudioTrack, Room, RoomEvent, TrackKind, TrackPublishOptions, TrackSource } from '@livekit/rtc-node';
import { AccessToken, AgentDispatchClient, RoomServiceClient } from 'livekit-server-sdk';
import { WebSocketServer } from 'ws';
import { dispatchMetadata } from '../profiles/northstar-cod-verify/agent.js';
import { buildPcm16WavBuffer, computeMonoPcmRms, extractPcm16Chunk } from '../src/lib/sarvam-adapters.js';
import { signPayload, verifySignature } from '../src/lib/signature.js';
import { runWorkerEntry } from '../src/livekit-worker.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '../..');
const LIVEKIT_EXE = resolve(ROOT_DIR, 'server/target/phase0/livekit/livekit-server.exe');

const WH_SECRET = 'wh_phase4d4_r1_test_secret_min_32_bytes_001';
const EV_SECRET = 'ev_phase4d4_r1_test_secret_min_32_bytes_002';

function makePcmFrame(sampleRate, numSamples, amp = 0) {
  const data = new Int16Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    // Voiced multi-harmonic tone (190Hz + 380Hz + 570Hz) or ultra-quiet noise floor (~2 LSBs)
    const v = amp <= 4
      ? (i % 2 === 0 ? amp : -amp)
      : Math.round(amp * (0.6 * Math.sin(2 * Math.PI * 190 * i / sampleRate) +
        0.28 * Math.sin(2 * Math.PI * 380 * i / sampleRate) +
        0.12 * Math.sin(2 * Math.PI * 570 * i / sampleRate)));
    data[i] = Math.max(-32768, Math.min(32767, v));
  }
  return new AudioFrame(data, sampleRate, 1, numSamples);
}

function makeFakeTtsWavBase64(sampleRate = 24000, durationSec = 0.25) {
  const total = Math.floor(sampleRate * durationSec);
  const pcm = new Int16Array(total);
  for (let i = 0; i < total; i++) {
    pcm[i] = Math.round(9000 * Math.sin(2 * Math.PI * 320 * i / sampleRate));
  }
  return buildPcm16WavBuffer(pcm, sampleRate, 1).toString('base64');
}

function createMockSarvamWsServer({ onSttConnection, onTtsFlush } = {}) {
  const sttAudioChunksReceived = [];
  const ttsTextsReceived = [];
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });

  wss.on('connection', (ws, req) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/speech-to-text/ws') {
      const ctx = {
        ws,
        url: reqUrl,
        chunksReceived: 0,
        maxRms: 0,
        sendEvent: (signalType) => ws.readyState === 1 && ws.send(JSON.stringify({
          type: 'events',
          data: { signal_type: signalType },
        })),
        sendTranscript: (text, { isFinal = true, lang = 'hi-IN', durationSec = 1.1 } = {}) =>
          ws.readyState === 1 && ws.send(JSON.stringify({
            type: 'data',
            data: {
              transcript: text,
              language_code: lang,
              is_final: isFinal,
              metrics: { audio_duration: durationSec },
            },
          })),
        sendError: (code, message) => ws.readyState === 1 && ws.send(JSON.stringify({
          type: 'error',
          data: { code, message },
        })),
      };
      onSttConnection?.(ctx);
      ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString()); } catch { return; }
        if (msg?.audio?.data) {
          const buf = Buffer.from(msg.audio.data, 'base64');
          const { alignedBuffer } = extractPcm16Chunk(buf, null);
          const samples = new Int16Array(
            alignedBuffer.buffer,
            alignedBuffer.byteOffset,
            Math.floor(alignedBuffer.byteLength / 2),
          );
          const rms = computeMonoPcmRms(samples);
          ctx.chunksReceived++;
          if (rms > ctx.maxRms) ctx.maxRms = rms;
          sttAudioChunksReceived.push({ rms, samples: samples.length });
          ctx.onAudio?.({ rms, samples: samples.length });
        }
      });
      return;
    }

    if (reqUrl.pathname === '/text-to-speech/ws') {
      let pendingText = '';
      ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString()); } catch { return; }
        if (msg.type === 'text' && msg.data?.text) {
          pendingText += (pendingText ? ' ' : '') + msg.data.text;
          ttsTextsReceived.push(msg.data.text);
        } else if (msg.type === 'flush') {
          if (onTtsFlush) {
            onTtsFlush(ws, pendingText);
          } else {
            ws.send(JSON.stringify({ type: 'audio', data: { audio: makeFakeTtsWavBase64(24000, 0.24) } }));
            ws.send(JSON.stringify({ type: 'event', data: { event_type: 'final' } }));
          }
          pendingText = '';
        }
      });
    }
  });

  return {
    wss,
    sttAudioChunksReceived,
    ttsTextsReceived,
    async listen() {
      await new Promise(r => wss.once('listening', r));
      const { port } = wss.address();
      return {
        port,
        wsUrl: `ws://127.0.0.1:${port}`,
        httpUrl: `http://127.0.0.1:${port}`,
      };
    },
    async close() {
      for (const client of wss.clients) {
        try { client.terminate(); } catch { /* ignore */ }
      }
      await new Promise(r => wss.close(r));
    },
  };
}

function createFakeJobContext(roomName, dispatchMeta, callerId = 'lab-caller-test') {
  const roomEvents = new EventEmitter();
  const publishedData = [];
  const room = Object.assign(roomEvents, {
    name: roomName,
    localParticipant: {
      async publishData(payloadBytes, opts) {
        publishedData.push({
          topic: opts?.topic || null,
          msg: JSON.parse(Buffer.from(payloadBytes).toString('utf8')),
        });
      },
    },
    remoteParticipants: new Map(),
  });
  return {
    room,
    publishedData,
    job: { metadata: dispatchMeta },
    proc: { userData: { vad: null } },
    async connect() {},
    async waitForParticipant() { return { identity: callerId }; },
    shutdown() {},
  };
}

function createHarnessBackendResponses() {
  const contextCalls = [];
  const outcomeCalls = [];
  const send = async (url, init) => {
    const u = String(url);
    const body = JSON.parse(init.body);
    if (u.endsWith('/context')) {
      contextCalls.push(body);
      return {
        status: 200,
        async json() {
          return {
            success: true,
            data: {
              requestId: body.requestId,
              verified: true,
              reason: 'FULL_ORDER_REF_MATCH',
              orderContext: {
                merchantName: 'Kaveri Crafts',
                itemSummary: 'Handwoven Cotton Kurta Set',
                totalItemUnits: 1,
                totalAmount: '1499.00',
                currency: 'INR',
                paymentMethod: 'COD',
              },
            },
          };
        },
      };
    }
    outcomeCalls.push(body);
    return {
      status: 200,
      async json() {
        return {
          success: true,
          data: {
            eventId: body.eventId,
            decision: body.outcome === 'NO_ANSWER' ? 'AUTHORIZED' : 'REQUIRES_HUMAN_REVIEW',
            reason: body.outcome === 'NO_ANSWER' ? 'TELEPHONY_RESULT' : 'REVIEW_REQUIRED',
            applied: false,
            idempotentReplay: false,
            reviewRequired: body.outcome !== 'NO_ANSWER',
          },
        };
      },
    };
  };
  return { send, contextCalls, outcomeCalls };
}

function makeLiveBudgetStatus() {
  return {
    emergencyShutdown: false,
    shutdownReason: null,
    activeSessions: 0,
    totalAttemptsUsed: 0,
    committedSpendInr: 0,
    reservedAllowanceInr: 0,
    cumulativeExposureInr: 0,
    limits: {
      maxConcurrentSessions: 1,
      maxAuthorizedAttempts: 5,
      maxSessionDurationSeconds: 90,
      maxProviderRetries: 0,
      maxLlmRequests: 0,
      maxAudioSeconds: 75,
      maxTtsCharacters: 1200,
      cumulativeSpendingLimitInr: 20,
      defaultSessionReservationInr: 4,
    },
  };
}

class MinimalSessionStub extends EventEmitter {
  constructor({ stt: sttInst, tts: ttsInst } = {}) {
    super();
    this.stt = sttInst;
    this.tts = ttsInst;
    this.spokenTexts = [];
    this.closed = false;
  }
  async start() {}
  say(text) {
    this.spokenTexts.push(text);
    const stream = this.tts ? this.tts.stream() : null;
    const waitForPlayout = (async () => {
      if (stream) {
        stream.pushText(text);
        stream.flush();
        stream.endInput();
        for await (const pkt of stream) {
          if (pkt === tts.SynthesizeStream.END_OF_STREAM) break;
        }
      }
    })();
    return {
      interrupted: false,
      waitForPlayout: () => waitForPlayout,
      interrupt: async () => {},
    };
  }
  async close() { this.closed = true; }
}

function buildMinimalVoiceMod(lastSessionRef) {
  return {
    StopResponse: class StopResponse extends Error {},
    Agent: class Agent {
      constructor(cfg) { this.cfg = cfg; }
    },
    AgentSession: class AgentSession extends MinimalSessionStub {
      constructor(cfg) {
        super(cfg);
        lastSessionRef.session = this;
      }
    },
  };
}

test('Phase 4D.4-R1: reproduces session-e63180d8 near-zero silent mic (peakRms <= 0.00006), detects noMicAudio, emits diagnostics, and runs bounded MIC_SILENT_CHECK_1 -> SILENCE_CHECK_2 -> NO_ANSWER', {
  timeout: 25_000,
}, async () => {
  const sarvam = createMockSarvamWsServer();
  const { wsUrl, httpUrl } = await sarvam.listen();
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d4-r1-silent-'));
  let sttStream = null;
  try {
    const callSessionId = randomUUID();
    const callAttemptId = randomUUID();
    const roomName = `voice-lab-${callSessionId}`;
    const meta = dispatchMetadata({
      callSessionId,
      callAttemptId,
      orderId: randomUUID(),
      merchantId: randomUUID(),
      lang: 'hi-IN',
      labSession: true,
      labRuntimeMode: 'LIVE_PROVIDER_WEBRTC',
    }, roomName, 'lab-caller-silent', WH_SECRET);
    const jobCtx = createFakeJobContext(roomName, meta, 'lab-caller-silent');
    const backend = createHarnessBackendResponses();
    const sessionRef = { session: null };

    const started = await runWorkerEntry(jobCtx, {
      env: {
        VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
        VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
        CALLING_LLM_ENABLED: 'false',
        SARVAM_API_KEY: 'sk_test_fake_local_only_123456',
        SARVAM_BASE_WS_URL: wsUrl,
        SARVAM_BASE_HTTP_URL: httpUrl,
        CALLING_WEBHOOK_SECRET: WH_SECRET,
        CALLING_EVIDENCE_SECRET: EV_SECRET,
        NORTHSTAR_BACKEND_URL: 'http://127.0.0.1:8080',
        VOICE_BUDGET_LEDGER_PATH: join(tmp, 'ledger.sqlite'),
        LIVE_BUDGET_MAX_RETRIES: '0',
        CALLING_ECHO_TAIL_MS: '0',
      },
      budgetStatus: makeLiveBudgetStatus(),
      sessionAlreadyReserved: true,
      voice: buildMinimalVoiceMod(sessionRef),
      tool: cfg => cfg,
      sttMod: stt,
      plugins: {},
      send: backend.send,
      wait: async () => {},
      deleteRoom: async () => {},
      silenceCheckMs: 180,
      emptyTranscriptTimeoutMs: 5000,
    });

    // Pump 50 frames (20ms @ 16kHz -> 1000ms -> 20 chunks of 50ms) x 3 = 60 chunks of 50ms digital silence (amp=2 -> RMS ~0.00006)
    sttStream = started.sttInstance.stream();
    const pump = (async () => {
      for (let i = 0; i < 150; i++) {
        sttStream.pushFrame(makePcmFrame(16000, 320, 2));
      }
      await new Promise(r => setTimeout(r, 120));
    })();
    await pump;

    const result = await started.completion;
    const sttStats = started.sttInstance.stats();

    assert.equal(sttStats.wsOpenCount, 1, 'Sarvam STT WS must have opened');
    assert.ok(sttStats.framesReceived >= 45, `Expected >=45 received 50ms frames, got ${sttStats.framesReceived}`);
    assert.equal(sttStats.framesForwarded, 0, 'Muted digital silence (~0.00006 RMS) must NOT burn Sarvam STT credits');
    assert.ok(sttStats.silentFramesSkipped >= 45, 'Silent frames must be explicitly counted as skipped');
    assert.ok(sttStats.peakRms <= 0.0001, `Expected peakRms <= 0.0001, got ${sttStats.peakRms}`);
    assert.equal(sarvam.sttAudioChunksReceived.length, 0, 'Zero PCM chunks should be billed over WS on dead silence');

    // Verify bounded anti-silence prompts fired (never stayed indefinitely silent!)
    const spoken = sessionRef.session.spokenTexts;
    assert.ok(spoken.some(t => t.includes('माइक्रोफ़ोन') || t.toLowerCase().includes('microphone')),
      `Expected explicit MIC_SILENT_CHECK_1 warning prompt, got: ${JSON.stringify(spoken)}`);
    assert.ok(spoken.some(t => t.includes('लाइन पर हैं') || t.toLowerCase().includes('still on the line')),
      `Expected bounded SILENCE_CHECK_2 prompt, got: ${JSON.stringify(spoken)}`);
    assert.equal(result.outcome, 'NO_ANSWER');

    // Verify Voice Lab data channel published explicit live diagnostics
    const stateMsgs = jobCtx.publishedData.filter(d => d.topic === 'northstar.voice-lab.state').map(d => d.msg);
    assert.ok(stateMsgs.some(m => m.noMicAudioDetected === true), 'Lab UI must receive noMicAudioDetected=true');
    assert.ok(stateMsgs.some(m => m.lastDiagnosticWarning === 'NO_MICROPHONE_AUDIO_DETECTED'));
    assert.ok(stateMsgs.some(m => m.sttConnectionStatus === 'CONNECTED'));
    assert.ok(stateMsgs.some(m => m.workerInputEnergy && m.workerInputEnergy.framesReceived >= 40));
  } finally {
    try { sttStream?.endInput(); sttStream?.close(); } catch { /* ignore */ }
    await sarvam.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4D.4-R1: unrecoverable STT WS error speaks explicit failure prompt and terminates gracefully with zero paid retries', {
  timeout: 20_000,
}, async () => {
  const sarvam = createMockSarvamWsServer({
    onSttConnection: (ctx) => {
      setTimeout(() => ctx.sendError('503', 'Upstream STT temporarily down'), 60);
    },
  });
  const { wsUrl, httpUrl } = await sarvam.listen();
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d4-r1-stterr-'));
  let sttStream = null;
  try {
    const callSessionId = randomUUID();
    const roomName = `voice-lab-${callSessionId}`;
    const meta = dispatchMetadata({
      callSessionId,
      callAttemptId: randomUUID(),
      orderId: randomUUID(),
      merchantId: randomUUID(),
      lang: 'en-IN',
      labSession: true,
      labRuntimeMode: 'LIVE_PROVIDER_WEBRTC',
    }, roomName, 'lab-caller-err', WH_SECRET);
    const jobCtx = createFakeJobContext(roomName, meta, 'lab-caller-err');
    const backend = createHarnessBackendResponses();
    const sessionRef = { session: null };

    const started = await runWorkerEntry(jobCtx, {
      env: {
        VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
        VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
        CALLING_LLM_ENABLED: 'false',
        SARVAM_API_KEY: 'sk_test_fake_local_only_123456',
        SARVAM_BASE_WS_URL: wsUrl,
        SARVAM_BASE_HTTP_URL: httpUrl,
        CALLING_WEBHOOK_SECRET: WH_SECRET,
        CALLING_EVIDENCE_SECRET: EV_SECRET,
        NORTHSTAR_BACKEND_URL: 'http://127.0.0.1:8080',
        VOICE_BUDGET_LEDGER_PATH: join(tmp, 'ledger.sqlite'),
        LIVE_BUDGET_MAX_RETRIES: '0',
      },
      budgetStatus: makeLiveBudgetStatus(),
      sessionAlreadyReserved: true,
      voice: buildMinimalVoiceMod(sessionRef),
      tool: cfg => cfg,
      sttMod: stt,
      plugins: {},
      send: backend.send,
      wait: async () => {},
      deleteRoom: async () => {},
      silenceCheckMs: 5000,
    });

    sttStream = started.sttInstance.stream();
    const drain = (async () => {
      for await (const _evt of sttStream) { /* consume */ }
    })().catch(() => {});

    const result = await started.completion;
    await drain;

    const sttStats = started.sttInstance.stats();
    assert.equal(sttStats.wsOpenCount, 1, 'Must NOT trigger unauthorized paid STT reconnect retries');
    assert.ok(sttStats.lastError?.includes('503'), `Expected sanitized STT error recorded, got: ${sttStats.lastError}`);
    assert.ok(sessionRef.session.spokenTexts.some(t => t.toLowerCase().includes('speech recognition is temporarily unavailable')),
      `Expected explicit STT unavailable message, got: ${JSON.stringify(sessionRef.session.spokenTexts)}`);
    assert.equal(result.outcome, 'UNCERTAIN');
    const stateMsgs = jobCtx.publishedData.filter(d => d.topic === 'northstar.voice-lab.state').map(d => d.msg);
    assert.ok(stateMsgs.some(m => m.sttConnectionStatus === 'ERROR'));
    assert.ok(stateMsgs.some(m => m.lastProviderError?.stage?.includes('STT')));
  } finally {
    try { sttStream?.endInput(); sttStream?.close(); } catch { /* ignore */ }
    await sarvam.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4D.4-R1: VAD speech detected with forwarded audio and zero transcript triggers bounded UNINTELLIGIBLE_REPEAT recovery', {
  timeout: 20_000,
}, async () => {
  const sarvam = createMockSarvamWsServer();
  const { wsUrl, httpUrl } = await sarvam.listen();
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d4-r1-emptytr-'));
  let sttStream = null;
  try {
    const callSessionId = randomUUID();
    const roomName = `voice-lab-${callSessionId}`;
    const meta = dispatchMetadata({
      callSessionId,
      callAttemptId: randomUUID(),
      orderId: randomUUID(),
      merchantId: randomUUID(),
      lang: 'en-IN',
      labSession: true,
      labRuntimeMode: 'LIVE_PROVIDER_WEBRTC',
    }, roomName, 'lab-caller-emptytr', WH_SECRET);
    const jobCtx = createFakeJobContext(roomName, meta, 'lab-caller-emptytr');
    const backend = createHarnessBackendResponses();
    const sessionRef = { session: null };

    const started = await runWorkerEntry(jobCtx, {
      env: {
        VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
        VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
        CALLING_LLM_ENABLED: 'false',
        SARVAM_API_KEY: 'sk_test_fake_local_only_123456',
        SARVAM_BASE_WS_URL: wsUrl,
        SARVAM_BASE_HTTP_URL: httpUrl,
        CALLING_WEBHOOK_SECRET: WH_SECRET,
        CALLING_EVIDENCE_SECRET: EV_SECRET,
        NORTHSTAR_BACKEND_URL: 'http://127.0.0.1:8080',
        VOICE_BUDGET_LEDGER_PATH: join(tmp, 'ledger.sqlite'),
        LIVE_BUDGET_MAX_RETRIES: '0',
        CALLING_ECHO_TAIL_MS: '0',
      },
      budgetStatus: makeLiveBudgetStatus(),
      sessionAlreadyReserved: true,
      voice: buildMinimalVoiceMod(sessionRef),
      tool: cfg => cfg,
      sttMod: stt,
      plugins: {},
      send: backend.send,
      wait: async () => {},
      deleteRoom: async () => {},
      silenceCheckMs: 5000,
      emptyTranscriptTimeoutMs: 120,
    });

    // Push voiced PCM so framesForwarded > 0, then trigger VAD speaking -> listening with zero transcript
    sttStream = started.sttInstance.stream();
    for (let i = 0; i < 15; i++) {
      sttStream.pushFrame(makePcmFrame(16000, 320, 6000));
    }
    await new Promise(r => setTimeout(r, 80));
    assert.ok(started.sttInstance.stats().framesForwarded > 0, 'Voiced PCM must forward to STT WS');

    for (let attempt = 0; attempt < 3; attempt++) {
      sessionRef.session.emit('user_state_changed', { oldState: 'listening', newState: 'speaking' });
      await new Promise(r => setTimeout(r, 20));
      sessionRef.session.emit('user_state_changed', { oldState: 'speaking', newState: 'listening' });
      await new Promise(r => setTimeout(r, 260));
    }

    const result = await started.completion;
    const unintCount = sessionRef.session.spokenTexts.filter(t => t.includes('could not catch the words')).length;
    assert.equal(unintCount, 2, `Expected exactly 2 bounded UNINTELLIGIBLE_REPEAT prompts, got ${unintCount}`);
    assert.equal(result.outcome, 'UNCERTAIN');
  } finally {
    try { sttStream?.endInput(); sttStream?.close(); } catch { /* ignore */ }
    await sarvam.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4D.4-R1: real local LiveKit SFU + production AgentServer worker + ONNX Silero VAD + faithful mock Sarvam STT/TTS WS handles multi-turn bidirectional voiced WebRTC audio (zero text injection)', {
  timeout: 75_000,
}, async () => {
  assert.ok(existsSync(LIVEKIT_EXE), `Missing ${LIVEKIT_EXE}`);
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d4-r1-webrtc-'));
  const LK_PORT = 17980;
  const LK_WS_URL = `ws://127.0.0.1:${LK_PORT}`;
  const LK_HTTP_URL = `http://127.0.0.1:${LK_PORT}`;
  const LK_API_KEY = 'APIr1webrtclocal';
  const LK_API_SECRET = 'secret_r1_webrtc_local_signing_key_32b_min';

  let sttTurnIndex = 0;
  let turn1VoicedChunks = 0;
  let turn2VoicedChunks = 0;
  let utteranceSent = false;
  let activeSttCtx = null;

  const sarvam = createMockSarvamWsServer({
    onSttConnection: (ctx) => {
      activeSttCtx = ctx;
      let consecutiveVoiced = 0;
      let speechOpen = false;
      ctx.onAudio = ({ rms }) => {
        if (rms >= 0.01) {
          consecutiveVoiced++;
          if (sttTurnIndex === 0) turn1VoicedChunks++;
          else turn2VoicedChunks++;
          if (!speechOpen && consecutiveVoiced >= 4) {
            speechOpen = true;
            ctx.sendEvent('START_SPEECH');
          }
        } else if (speechOpen && !utteranceSent && consecutiveVoiced >= 6) {
          // Wait until silence gap or caller helper triggers flush
        }
      };
    },
  });
  const { wsUrl: sarvamWsUrl, httpUrl: sarvamHttpUrl } = await sarvam.listen();

  let lkProc = null;
  let agentServer = null;
  let serverRunPromise = null;
  let callerRoom = null;
  let backendServer = null;
  const contextCalls = [];
  const outcomeCalls = [];
  const prevEnv = {};

  try {
    const backendHits = [];
    backendServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const raw = Buffer.concat(chunks).toString('utf8');
      const ts = Number(req.headers['x-northstar-timestamp']);
      const sig = String(req.headers['x-northstar-signature'] || '');
      const sigOk = verifySignature(WH_SECRET, ts, sig, raw);
      backendHits.push({ url: req.url, sigOk });
      if (!sigOk) {
        res.writeHead(401);
        res.end();
        return;
      }
      const body = JSON.parse(raw);
      if (req.url === '/api/v1/calling/webhooks/context') {
        contextCalls.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          data: {
            requestId: body.requestId,
            verified: true,
            reason: 'FULL_ORDER_REF_MATCH',
            orderContext: {
              merchantName: 'Kaveri Crafts',
              itemSummary: 'Handwoven Cotton Kurta Set',
              totalItemUnits: 1,
              totalAmount: '1499.00',
              currency: 'INR',
              paymentMethod: 'COD',
            },
          },
        }));
        return;
      }
      if (req.url === '/api/v1/calling/webhooks/provider') {
        outcomeCalls.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          data: {
            eventId: body.eventId,
            decision: 'AUTHORIZED',
            reason: 'EXPLICIT_CONFIRMATION',
            applied: true,
            idempotentReplay: false,
            reviewRequired: false,
          },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    backendServer.on('connection', () => backendHits.push({ tcp: true }));
    backendServer.on('clientError', (err) => backendHits.push({ clientError: err.message }));
    await new Promise(r => backendServer.listen(0, '127.0.0.1', r));
    const backendPort = backendServer.address().port;

    const lkYamlPath = join(tmp, 'livekit-r1.yaml');
    writeFileSync(lkYamlPath, [
      `port: ${LK_PORT}`,
      'bind_addresses:',
      '  - 127.0.0.1',
      'rtc:',
      '  node_ip: 127.0.0.1',
      '  tcp_port: 17981',
      '  port_range_start: 52300',
      '  port_range_end: 52360',
      '  use_external_ip: false',
      'keys:',
      `  ${LK_API_KEY}: ${LK_API_SECRET}`,
      'logging:',
      '  level: warn',
    ].join('\n'), 'utf8');

    try { log(); } catch { initializeLogger({ pretty: false, level: 'warn' }); }
    lkProc = spawn(LIVEKIT_EXE, ['--config', lkYamlPath], {
      cwd: dirname(LIVEKIT_EXE),
      stdio: 'ignore',
      windowsHide: true,
    });
    const waitDeadline = Date.now() + 10_000;
    while (Date.now() < waitDeadline) {
      try {
        const r = await fetch(LK_HTTP_URL);
        if (r.status < 500) break;
      } catch { /* retry */ }
      await new Promise(r => setTimeout(r, 150));
    }

    const ledgerPath = join(tmp, 'r1-webrtc-ledger.sqlite');
    const overrideEnv = {
      LIVEKIT_URL: LK_WS_URL,
      LIVEKIT_API_KEY: LK_API_KEY,
      LIVEKIT_API_SECRET: LK_API_SECRET,
      NORTHSTAR_BACKEND_URL: `http://127.0.0.1:${backendPort}`,
      CALLING_WEBHOOK_SECRET: WH_SECRET,
      CALLING_EVIDENCE_SECRET: EV_SECRET,
      CALLING_PROVIDER_ACCOUNT: 'default',
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
      CALLING_LLM_ENABLED: 'false',
      SARVAM_API_KEY: 'sk_test_fake_r1_webrtc_123456',
      SARVAM_BASE_WS_URL: sarvamWsUrl,
      SARVAM_BASE_HTTP_URL: sarvamHttpUrl,
      VOICE_BUDGET_LEDGER_PATH: ledgerPath,
      LIVE_BUDGET_LIMIT_INR: '20.00',
      LIVE_BUDGET_MAX_ATTEMPTS: '5',
      LIVE_BUDGET_SESSION_RESERVATION_INR: '4.00',
      LIVE_BUDGET_GST_RATE_PCT: '18',
      LIVE_BUDGET_MAX_RETRIES: '0',
      CALLING_ECHO_TAIL_MS: '0',
      CALLING_SILENCE_CHECK_MS: '15000',
    };
    for (const [k, v] of Object.entries(overrideEnv)) {
      prevEnv[k] = process.env[k];
      process.env[k] = v;
    }

    // Pre-reserve session in temp ledger (mirrors gateway admission)
    const { openLiveBudgetGuard } = await import('../src/lib/usage-cost.js');
    const guard = openLiveBudgetGuard(ledgerPath, {
      maxAuthorizedAttempts: 5,
      cumulativeSpendingLimitInr: 20,
      defaultSessionReservationInr: 4,
      gstRatePct: 18,
    });
    const callSessionId = randomUUID();
    const callAttemptId = randomUUID();
    assert.equal(guard.reserveSession(callSessionId, 4.0).allowed, true);
    guard.close();

    const agentName = 'northstar-r1-webrtc-agent';
    agentServer = new AgentServer(new ServerOptions({
      agent: resolve(__dirname, '../src/livekit-worker.js'),
      agentName,
      wsURL: LK_WS_URL,
      apiKey: LK_API_KEY,
      apiSecret: LK_API_SECRET,
      host: '127.0.0.1',
      port: 0,
      numIdleProcesses: 1,
      initializeProcessTimeout: 30_000,
      logLevel: 'warn',
    }));
    serverRunPromise = agentServer.run().catch(() => {});
    await new Promise(r => setTimeout(r, 2200));

    const roomName = `voice-lab-${callSessionId}`;
    const callerId = `lab-caller-${callAttemptId.slice(0, 8)}`;
    const rooms = new RoomServiceClient(LK_HTTP_URL, LK_API_KEY, LK_API_SECRET);
    await rooms.createRoom({ name: roomName, emptyTimeout: 30, maxParticipants: 4 });
    const dispatches = new AgentDispatchClient(LK_HTTP_URL, LK_API_KEY, LK_API_SECRET);
    await dispatches.createDispatch(roomName, agentName, {
      metadata: dispatchMetadata({
        callSessionId,
        callAttemptId,
        orderId: randomUUID(),
        merchantId: randomUUID(),
        lang: 'hi-IN',
        providerAccount: 'default',
        labSession: true,
        labRuntimeMode: 'LIVE_PROVIDER_WEBRTC',
      }, roomName, callerId, WH_SECRET),
    });

    const token = new AccessToken(LK_API_KEY, LK_API_SECRET, { identity: callerId, ttl: '5m' });
    token.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true, canPublishData: true });
    callerRoom = new Room();
    const stateEvents = [];
    let remoteAudioFrames = 0;
    let remoteNonSilentFrames = 0;

    callerRoom.on(RoomEvent.DataReceived, (bytes, _p, _k, topic) => {
      if (topic && topic !== 'northstar.voice-lab.state') return;
      try {
        stateEvents.push(JSON.parse(Buffer.from(bytes).toString('utf8')));
      } catch { /* ignore */ }
    });
    callerRoom.on(RoomEvent.TrackSubscribed, async (track) => {
      if (track.kind !== TrackKind.KIND_AUDIO) return;
      const { AudioStream } = await import('@livekit/rtc-node');
      const stream = new AudioStream(track, 24000, 1);
      for await (const frame of stream) {
        remoteAudioFrames++;
        if (computeMonoPcmRms(frame.data) > 0.005) remoteNonSilentFrames++;
      }
    });

    await callerRoom.connect(LK_WS_URL, await token.toJwt(), { autoSubscribe: true, dynacast: false });
    const audioSource = new AudioSource(48000, 1);
    const localTrack = LocalAudioTrack.createAudioTrack('caller-mic', audioSource);
    const pubOpts = new TrackPublishOptions();
    pubOpts.source = TrackSource.SOURCE_MICROPHONE;
    await callerRoom.localParticipant.publishTrack(localTrack, pubOpts);
    await callerRoom.localParticipant.publishData(
      Buffer.from(JSON.stringify({ type: 'CLIENT_AUDIO_READY', trackSubscribed: true }), 'utf8'),
      { reliable: true, topic: 'northstar.voice-lab.cue' },
    );

    const pushVoicedBurst = async (durationMs = 800, amp = 9000) => {
      const frames = Math.floor(durationMs / 20);
      for (let i = 0; i < frames; i++) {
        await audioSource.captureFrame(makePcmFrame(48000, 960, amp));
      }
      // Push 350ms trailing quiet frames so Silero VAD sees end-of-speech
      for (let i = 0; i < 18; i++) {
        await audioSource.captureFrame(makePcmFrame(48000, 960, 0));
      }
    };

    const waitFor = async (predicate, label, timeoutMs = 15_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise(r => setTimeout(r, 120));
      }
      const last = stateEvents[stateEvents.length - 1] || {};
      const timeline = stateEvents.map(e => `${e.eventKind}:${e.dialogueState}:${e.recognizedIntent}:${e.recipientVerificationStatus}:${e.transcriptTurns?.length || 0}`).join(' | ');
      throw new Error(`Timed out waiting for ${label} (backendPort=${backendPort}, states=${stateEvents.length}, timeline=${timeline}, tts=${JSON.stringify(sarvam.ttsTextsReceived)}, backendHits=${JSON.stringify(backendHits)}, lastState=${JSON.stringify({ eventKind: last.eventKind, dialogueState: last.dialogueState, lastRecognizedTranscript: last.lastRecognizedTranscript, lastProviderError: last.lastProviderError, recipientVerificationStatus: last.recipientVerificationStatus, recognizedIntent: last.recognizedIntent, backendContextAckMs: last.telemetry?.backendContextAckMs, turns: last.transcriptTurns })})`);
    };

    // Wait for greeting TTS -> real WebRTC audio playback on caller side
    await waitFor(() => sarvam.ttsTextsReceived.length >= 1 && remoteNonSilentFrames >= 2, 'greeting WebRTC audio');
    await waitFor(() => stateEvents.some(e => e.dialogueState === 'RECIPIENT_VERIFICATION'), 'RECIPIENT_VERIFICATION');

    // Wait until greeting finishes playing completely before Turn 1 starts so Silero VAD sees clean Turn 1
    await new Promise(r => setTimeout(r, 450));
    await pushVoicedBurst(900, 10000);
    await waitFor(() => turn1VoicedChunks >= 4 && activeSttCtx, 'turn 1 voiced PCM reaching mock Sarvam STT WS');
    utteranceSent = true;
    activeSttCtx.sendTranscript('Rohan Verma, ORD-472951', { isFinal: true, lang: 'hi-IN', durationSec: 1.0 });
    activeSttCtx.sendEvent('END_SPEECH');
    await waitFor(() => contextCalls.length === 1 && stateEvents.some(e => e.recipientVerified === true), 'recipient verified & grounded confirmation prompt');
    sttTurnIndex = 1;
    utteranceSent = false;

    // TURN 2: Send genuine voiced 48kHz PCM -> confirm order
    await waitFor(() => sarvam.ttsTextsReceived.length >= 2, 'grounded order confirmation TTS');
    await new Promise(r => setTimeout(r, 250));
    await pushVoicedBurst(900, 10000);
    await waitFor(() => turn2VoicedChunks >= 4, 'turn 2 voiced PCM reaching mock Sarvam STT WS');
    activeSttCtx.sendTranscript('Yes confirm my order', { isFinal: true, lang: 'en-IN', durationSec: 0.9 });
    activeSttCtx.sendEvent('END_SPEECH');

    await waitFor(() => outcomeCalls.length === 1, 'signed outcome webhook');
    await waitFor(() => stateEvents.some(e => e.finalOutcome?.proposedOutcome === 'CONFIRMED'), 'final CONFIRMED outcome event');

    assert.ok(turn1VoicedChunks >= 4, `Turn 1 must forward voiced PCM over WebRTC -> STT WS (got ${turn1VoicedChunks})`);
    assert.ok(turn2VoicedChunks >= 4, `Turn 2 must forward voiced PCM over WebRTC -> STT WS (got ${turn2VoicedChunks})`);
    assert.ok(remoteAudioFrames > 10 && remoteNonSilentFrames >= 2, 'Caller must receive non-silent WebRTC TTS audio');
    assert.ok(stateEvents.some(e => e.sttConnectionStatus === 'CONNECTED'), 'Worker must report STT CONNECTED');
    assert.ok(stateEvents.some(e => e.lastRecognizedTranscript?.text?.includes('ORD-472951')), 'Worker must report recognized transcript');
    assert.equal(outcomeCalls[0].outcome, 'CONFIRMED');
  } finally {
    try { await callerRoom?.disconnect(); } catch { /* ignore */ }
    try {
      if (agentServer) {
        await Promise.race([
          typeof agentServer.close === 'function' ? agentServer.close() : agentServer.shutdown(),
          new Promise(r => setTimeout(r, 4000)),
        ]);
      }
    } catch { /* ignore */ }
    if (lkProc) {
      try { lkProc.kill(); } catch { /* ignore */ }
    }
    try {
      backendServer?.closeAllConnections?.();
      await new Promise(r => backendServer ? backendServer.close(r) : r());
    } catch { /* ignore */ }
    await sarvam.close();
    // Wait briefly for AgentServer.run() teardown to settle
    try { await Promise.race([serverRunPromise, new Promise(r => setTimeout(r, 1500))]); } catch { /* ignore */ }
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4D.4-R1: explicit Sarvam confidence=0 increments explicitConfidenceEvents and is NOT stripped (still vetoed)', {
  timeout: 15_000,
}, async () => {
  const sarvam = createMockSarvamWsServer({
    onSttConnection: (ctx) => {
      setTimeout(() => {
        ctx.ws.send(JSON.stringify({
          type: 'data',
          data: {
            transcript: 'Rohan Verma, ORD-472951',
            language_code: 'hi-IN',
            is_final: true,
            transcript_confidence: 0,
            metrics: { audio_duration: 0.8 },
          },
        }));
      }, 40);
    },
  });
  const { wsUrl, httpUrl } = await sarvam.listen();
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d4-r1-conf0-'));
  let sttStream = null;
  try {
    const callSessionId = randomUUID();
    const roomName = `voice-lab-${callSessionId}`;
    const meta = dispatchMetadata({
      callSessionId,
      callAttemptId: randomUUID(),
      orderId: randomUUID(),
      merchantId: randomUUID(),
      lang: 'hi-IN',
      labSession: true,
      labRuntimeMode: 'LIVE_PROVIDER_WEBRTC',
    }, roomName, 'lab-caller-conf0', WH_SECRET);
    const jobCtx = createFakeJobContext(roomName, meta, 'lab-caller-conf0');
    const backend = createHarnessBackendResponses();
    const sessionRef = { session: null };

    const started = await runWorkerEntry(jobCtx, {
      env: {
        VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
        VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
        CALLING_LLM_ENABLED: 'false',
        SARVAM_API_KEY: 'sk_test_fake_local_only_123456',
        SARVAM_BASE_WS_URL: wsUrl,
        SARVAM_BASE_HTTP_URL: httpUrl,
        CALLING_WEBHOOK_SECRET: WH_SECRET,
        CALLING_EVIDENCE_SECRET: EV_SECRET,
        NORTHSTAR_BACKEND_URL: 'http://127.0.0.1:8080',
        VOICE_BUDGET_LEDGER_PATH: join(tmp, 'ledger.sqlite'),
        LIVE_BUDGET_MAX_RETRIES: '0',
      },
      budgetStatus: makeLiveBudgetStatus(),
      sessionAlreadyReserved: true,
      voice: buildMinimalVoiceMod(sessionRef),
      tool: cfg => cfg,
      sttMod: stt,
      plugins: {},
      send: backend.send,
      wait: async () => {},
      deleteRoom: async () => {},
      silenceCheckMs: 5000,
    });

    sttStream = started.sttInstance.stream();
    let seenFinal = null;
    for await (const evt of sttStream) {
      if (evt.type === stt.SpeechEventType.FINAL_TRANSCRIPT) {
        seenFinal = evt;
        break;
      }
    }
    assert.equal(seenFinal?.alternatives?.[0]?.confidence, 0);
    assert.equal(started.sttInstance.stats().explicitConfidenceEvents, 1);

    // Feed through production agent.onUserTurnCompleted with genuine confidence=0 -> MUST still veto & NOT verify!
    let threwStop = false;
    try {
      await started.agent.onUserTurnCompleted({}, {
        id: 'evt-conf0',
        textContent: 'Rohan Verma, ORD-472951',
        transcriptConfidence: 0,
        isFinal: true,
      });
    } catch (e) {
      if (e instanceof Error && e.constructor.name === 'StopResponse') threwStop = true;
    }
    assert.equal(threwStop, true);
    assert.equal(backend.contextCalls.length, 0, 'Genuine confidence=0 MUST still be vetoed before backend context lookup');
    await started.dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
    await started.completion;
  } finally {
    try { sttStream?.endInput(); sttStream?.close(); } catch { /* ignore */ }
    await sarvam.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
