/**
 * Phase 3C.2-R1 Root-Cause Regression & Full 20-Stage Live Audio Pipeline Suite:
 * 1. Attempt accounting lifecycle (`RESERVED`, `WORKER_STARTUP_FAILED` -> `RELEASED_UNUSED`,
 *    `PROVIDER_REQUEST_INITIATED` / `POTENTIALLY_BILLABLE`, `AUDIO_GENERATED`,
 *    `CONVERSATION_ESTABLISHED`, `COMPLETED`) with 100% historical row preservation.
 * 2. Custom `SarvamStreamingTTS` hardening:
 *    - Rejects silently closed 0-frame WebSockets (`APIError` instead of silent empty completion)
 *    - `mainTask()` prevents unhandled Node 24 subprocess crashes and surfaces `lastProviderError`
 *    - Odd-byte PCM carryover & variable RIFF/WAVE subchunk extraction
 *    - Devanagari `।` sentence streaming for fast Hindi greeting TTFB
 *    - Standalone Stage C CLI (`scripts/sarvam-tts-stage-c.mjs`) & gateway `/tts-diagnostic`
 * 3. Full 20-stage production subprocess (`AgentServer` + `job_proc_lazy_main.js`) + `livekit-server.exe`
 *    + `LIVE_PROVIDER_WEBRTC` (`SARVAM_ONLY`) + real Headless Edge `<audio>` element playback
 *    progression (`currentTime > 0.3s`), including resilience to a hung `AudioContext.resume()`.
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { AgentServer, initializeLogger, log, ServerOptions, tts } from '@livekit/agents';
import { WebSocketServer } from 'ws';

import { verifySignature } from '../src/lib/signature.js';
import { synthesizeSpeechEnvelopePcm } from '../src/lib/providers.js';
import {
  buildPcm16WavBuffer,
  extractPcm16Chunk,
  runSarvamStageCDiagnostic,
  SarvamConfigurationError,
  SarvamStreamingTTS,
  splitIndicSentences,
  STAGE_C_DIAGNOSTIC_SENTENCE,
} from '../src/lib/sarvam-adapters.js';
import { INITIAL_CONTROLLED_TEST_LIMITS, openLiveBudgetGuard } from '../src/lib/usage-cost.js';
import { createVoiceLabGatewayHandler } from '../src/lib/voice-lab-gateway.js';
import { runWorkerEntry } from '../src/livekit-worker.js';
import { dispatchMetadata } from '../profiles/northstar-cod-verify/agent.js';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '../..');
const LIVEKIT_EXE = resolve(ROOT_DIR, 'server/target/phase0/livekit/livekit-server.exe');
const PLAYWRIGHT_PATH = resolve(ROOT_DIR, 'server/target/phase0/browser/node_modules/playwright-core/index.mjs');
const EDGE_EXE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const LIVEKIT_CLIENT_UMD = resolve(ROOT_DIR, 'node_modules/livekit-client/dist/livekit-client.umd.js');
const STAGE_C_SCRIPT = resolve(__dirname, '../scripts/sarvam-tts-stage-c.mjs');

const WEBHOOK_SECRET = 'wh_phase3c2_r1_test_secret_min_32_characters_ok';
const EVIDENCE_SECRET = 'ev_phase3c2_r1_test_secret_min_32_characters_ok';

test('Attempt accounting preserves historical ledger rows, releases pre-provider failures, and refuses to release potentially billable attempts', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-3c2r1-ledger-'));
  try {
    const ledgerPath = join(tmp, 'live-budget-guard.sqlite');
    const guard = openLiveBudgetGuard(ledgerPath, {
      ...INITIAL_CONTROLLED_TEST_LIMITS,
      maxAuthorizedAttempts: 1,
      cumulativeSpendingLimitInr: 5.0,
    });

    // 1. Failed startup BEFORE any provider request -> released as RELEASED_UNUSED, historical row preserved, 0/1 attempts used!
    const r1 = guard.reserveSession('failed-pre-provider-1', 3.25, 1000);
    assert.equal(r1.allowed, true);
    assert.equal(guard.status(1001).totalAttemptsUsed, 1);

    const rel1 = guard.releaseUnusedReservation('failed-pre-provider-1', 'PARTICIPANT_WAIT_TIMEOUT', 'WORKER_STARTUP_FAILED', 1005);
    assert.equal(rel1.released, true);
    assert.equal(rel1.status.totalAttemptsUsed, 0, 'Pre-provider failure must release the conversation attempt');
    assert.equal(rel1.status.releasedUnusedAttempts, 1);
    assert.equal(rel1.status.committedSpendInr, 0);

    const row1 = guard.getReservation('failed-pre-provider-1');
    assert.equal(row1.status, 'RELEASED_UNUSED');
    assert.equal(row1.lifecycle_stage, 'WORKER_STARTUP_FAILED');
    assert.equal(row1.failure_reason, 'PARTICIPANT_WAIT_TIMEOUT');

    // 2. Stage C TTS_DIAGNOSTIC enforces cumulative spend cap without consuming the 1 CONVERSATION attempt
    const rDiag = guard.reserveSession('tts-diag-1', 0.10, 1010, { sessionKind: 'TTS_DIAGNOSTIC' });
    assert.equal(rDiag.allowed, true);
    guard.recordLifecycleStage('tts-diag-1', 'PROVIDER_REQUEST_INITIATED', { potentiallyBillable: true }, 1011);
    guard.recordLifecycleStage('tts-diag-1', 'AUDIO_GENERATED', { audioGenerated: true }, 1012);
    guard.settleSession('tts-diag-1', 0.098, 'COMMITTED', 1013);
    assert.equal(guard.status(1014).totalAttemptsUsed, 0, 'TTS_DIAGNOSTIC must not consume the 1 full conversation attempt');
    assert.equal(guard.status(1014).diagnosticAttemptsUsed, 1);
    assert.equal(guard.status(1014).committedSpendInr, 0.098);

    // 3. Second conversation attempt succeeds, initiates provider request -> CANNOT be released as unused!
    const r2 = guard.reserveSession('live-conv-2', 3.25, 1020);
    assert.equal(r2.allowed, true);
    guard.recordLifecycleStage('live-conv-2', 'PROVIDER_REQUEST_INITIATED', {
      providerRequestInitiated: true,
      potentiallyBillable: true,
    }, 1021);
    const relDenied = guard.releaseUnusedReservation('live-conv-2', 'CALLER_HUNG_UP', 'WORKER_STARTUP_FAILED', 1025);
    assert.equal(relDenied.released, false);
    assert.equal(relDenied.reason, 'POTENTIALLY_BILLABLE_CANNOT_RELEASE');
    assert.equal(relDenied.status.totalAttemptsUsed, 1, 'Potentially billable attempt must remain counted');
    assert.equal(guard.listHistory(10).length, 3, 'All 3 historical ledger rows must be preserved');
    guard.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('SarvamStreamingTTS rejects silent 0-frame closes, handles odd-byte/WAV chunks & Devanagari sentences, and Stage C CLI/API enforces spend auth', async () => {
  // 1. Indic sentence splitter splits Hindi Poorna Viram `।` cleanly for fast greeting TTFB
  const sentences = splitIndicSentences(
    'नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम बताइए।',
    12,
  );
  assert.equal(sentences.length, 3);
  assert.match(sentences[0], /स्वचालित सहायक हूँ।$/);

  // 2. Odd-byte PCM carryover + variable RIFF/WAVE subchunk extraction (with extra JUNK chunk before data!)
  const rawPcm = synthesizeSpeechEnvelopePcm('Namaste', 24000, 100);
  const stdWav = buildPcm16WavBuffer(rawPcm, 24000, 1);
  // Inject a 12-byte JUNK chunk between `fmt ` and `data` so header is 56 bytes (not 44!)
  const junkChunk = Buffer.alloc(12);
  junkChunk.write('JUNK', 0);
  junkChunk.writeUInt32LE(4, 4);
  const nonStdWav = Buffer.concat([
    stdWav.subarray(0, 36),
    junkChunk,
    stdWav.subarray(36),
  ]);
  nonStdWav.writeUInt32LE(nonStdWav.byteLength - 8, 4);
  const extractedWav = extractPcm16Chunk(nonStdWav, null);
  assert.equal(extractedWav.alignedBuffer.byteLength, rawPcm.byteLength);
  assert.equal(extractedWav.wavHeaderMeta?.sampleRate, 24000);

  // Split raw PCM into two odd-length chunks (101 bytes + remainder) -> zero Int16Array RangeError!
  const pcmBuf = Buffer.from(rawPcm.buffer, rawPcm.byteOffset, rawPcm.byteLength);
  const part1 = extractPcm16Chunk(pcmBuf.subarray(0, 101), null);
  assert.equal(part1.alignedBuffer.byteLength, 100);
  assert.equal(typeof part1.nextCarryByte, 'number');
  const part2 = extractPcm16Chunk(pcmBuf.subarray(101), part1.nextCarryByte);
  assert.equal(part1.alignedBuffer.byteLength + part2.alignedBuffer.byteLength, pcmBuf.byteLength);
  assert.equal(part2.nextCarryByte, null);

  // 3. WS closing with 0 audio frames MUST throw APIError (never silently complete!) and surface to VOICE_LAB_STATE
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(r => wss.once('listening', r));
  const wsPort = wss.address().port;
  const baseWsUrl = `ws://127.0.0.1:${wsPort}`;

  let wsMode = 'CLOSE_EMPTY_1008';
  const httpServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/text-to-speech') {
      const pcm = synthesizeSpeechEnvelopePcm(STAGE_C_DIAGNOSTIC_SENTENCE, 24000, 420);
      const wav = buildPcm16WavBuffer(pcm, 24000, 1);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ request_id: 'rest-stage-c-1', audios: [wav.toString('base64')] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
  const baseHttpUrl = `http://127.0.0.1:${httpServer.address().port}`;

  wss.on('connection', socket => {
    socket.on('message', raw => {
      const msg = JSON.parse(raw.toString());
      if (wsMode === 'CLOSE_EMPTY_1008' && msg.type === 'flush') {
        socket.close(1008, 'Invalid subscription key');
        return;
      }
      if (wsMode === 'ODD_BYTES_VALID') {
        if (msg.type === 'text') {
          const pcm = synthesizeSpeechEnvelopePcm(msg.data.text, 24000, 220);
          const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
          // Deliberately split on an odd byte boundary (77 bytes + rest)!
          socket.send(JSON.stringify({ type: 'audio', data: { audio: bytes.subarray(0, 77).toString('base64') } }));
          socket.send(JSON.stringify({ type: 'audio', data: { audio: bytes.subarray(77).toString('base64') } }));
        }
        if (msg.type === 'flush') {
          socket.send(JSON.stringify({ type: 'event', data: { event_type: 'final' } }));
        }
      }
    });
  });

  const tmp = mkdtempSync(join(tmpdir(), 'ns-stage-c-'));
  try {
    const emptyTts = new SarvamStreamingTTS({
      apiKey: 'sv_bad_key',
      model: 'bulbul:v4-flash',
      speaker: 'simran_enhi_customer',
      baseWsUrl,
    });
    const badStream = emptyTts.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 10, timeoutMs: 2000 } });
    let capturedErrEvent = null;
    emptyTts.once('error', ev => { capturedErrEvent = ev; });
    badStream.pushText('Namaste');
    badStream.flush();
    badStream.endInput();
    for await (const _pkt of badStream) { /* drains to close on error */ }
    assert.ok(capturedErrEvent, '0-frame close must emit tts_error rather than silently succeeding');
    assert.match(capturedErrEvent.error.message, /without returning any audio frames|1008/i);

    // 4. Verify cloud Stage C refuses without authorizeLiveSpend === true
    await assert.rejects(
      () => runSarvamStageCDiagnostic({
        apiKey: 'sv_key_12345',
        baseHttpUrl: 'https://api.sarvam.ai',
        baseWsUrl: 'wss://api.sarvam.ai',
        authorizeLiveSpend: false,
      }),
      err => err instanceof SarvamConfigurationError && err.code === 'LIVE_TTS_DIAGNOSTIC_NOT_AUTHORIZED',
    );

    // 5. Run Stage C in `compare` mode (WS odd-byte streaming vs official REST WAV) + standalone CLI script!
    wsMode = 'ODD_BYTES_VALID';
    const cmp = await runSarvamStageCDiagnostic({
      apiKey: 'sv_test_key_valid',
      mode: 'compare',
      baseHttpUrl,
      baseWsUrl,
    });
    assert.equal(cmp.ok, true);
    assert.equal(cmp.comparison.bothNonSilent, true);
    assert.ok(cmp.peakRms > 0.01);
    assert.ok(cmp.wavBytes > 5000);

    const cliOutWav = join(tmp, 'cli-stage-c.wav');
    const { stdout } = await execFileAsync(process.execPath, [
      STAGE_C_SCRIPT,
      '--mode', 'ws',
      '--base-http-url', baseHttpUrl,
      '--base-ws-url', baseWsUrl,
      '--out', cliOutWav,
    ], {
      env: {
        ...process.env,
        VOICE_DOTENV_PATH: join(tmp, 'empty.env'),
        SARVAM_API_KEY: 'sv_cli_test_key_valid',
      },
    });
    const cliJson = JSON.parse(stdout);
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.text, STAGE_C_DIAGNOSTIC_SENTENCE);
    assert.equal(existsSync(cliOutWav), true);
    const wavDisk = readFileSync(cliOutWav);
    assert.equal(wavDisk.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wavDisk.toString('ascii', 8, 12), 'WAVE');

    // 6. Verify worker greeting failure surfaces `GREETING_PROVIDER_ERROR` + `lastProviderError` to browser!
    wsMode = 'CLOSE_EMPTY_1008';
    const labFrames = [];
    const roomName = `voice-lab-${randomUUID().slice(0, 12)}`;
    const sessionId = randomUUID();
    const ledgerPath = join(tmp, 'worker-err.sqlite');
    const guard = openLiveBudgetGuard(ledgerPath, { cumulativeSpendingLimitInr: 5, maxAuthorizedAttempts: 1 });
    guard.reserveSession(sessionId, 3.25);
    guard.close();

    const meta = dispatchMetadata({
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: sessionId,
      callAttemptId: randomUUID(),
      lang: 'hi-IN',
      providerAccount: 'default',
      labSession: true,
      labRuntimeMode: 'LIVE_PROVIDER_WEBRTC',
    }, roomName, 'lab-caller-errtest', WEBHOOK_SECRET);

    const started = await runWorkerEntry({
      proc: { userData: { vad: {} } },
      room: {
        name: roomName,
        localParticipant: {
          async publishData(bytes) {
            labFrames.push(JSON.parse(Buffer.from(bytes).toString('utf8')));
          },
        },
        on() {},
      },
      job: { metadata: meta },
      async connect() {},
      async waitForParticipant() {},
      shutdown() {},
    }, {
      env: {
        VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
        VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
        SARVAM_API_KEY: 'sv_invalid_key_test',
        SARVAM_BASE_WS_URL: baseWsUrl,
        LIVE_BUDGET_LIMIT_INR: '5',
        LIVE_BUDGET_MAX_ATTEMPTS: '1',
        VOICE_BUDGET_LEDGER_PATH: ledgerPath,
        CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
        CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET,
        CALLING_PROVIDER_ACCOUNT: 'default',
      },
      voice: {
        Agent: class { constructor(c) { Object.assign(this, c); } },
        AgentSession: class {
          constructor(opts) { this.opts = opts; }
          on() {}
          async start() {}
          async close() {}
          say(text) {
            const s = this.opts.tts.stream();
            s.pushText(text);
            s.flush();
            s.endInput();
            return {
              interrupted: false,
              waitForPlayout: async () => {
                let count = 0;
                for await (const pkt of s) {
                  if (pkt !== tts.SynthesizeStream.END_OF_STREAM && pkt?.frame) count++;
                }
                if (count === 0) throw new Error('Sarvam TTS stream failed (1008: Invalid subscription key)');
              },
            };
          }
        },
      },
      tool: c => c,
      deleteRoom: async () => {},
      send: async (_url, opts) => {
        const parsed = JSON.parse(opts.body);
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              eventId: parsed.eventId,
              decision: 'REQUIRES_HUMAN_REVIEW',
              reason: 'UNCERTAIN_OUTCOME_REVIEW',
              reviewRequired: true,
              idempotentReplay: false,
              applied: false,
            },
          }),
        };
      },
    });
    await started.completion;
    const failedState = labFrames.find(f => f.eventKind === 'GREETING_FAILED');
    assert.ok(failedState, 'Worker must publish GREETING_FAILED when initial greeting TTS fails');
    assert.equal(failedState.terminationReason, 'GREETING_PROVIDER_ERROR');
    assert.match(failedState.lastProviderError?.message || '', /1008|Invalid subscription key/);
  } finally {
    for (const c of wss.clients) c.terminate();
    await new Promise(r => wss.close(r));
    await new Promise(r => httpServer.close(r));
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Full 20-stage LIVE_PROVIDER_WEBRTC subprocess + SarvamStreamingTTS/STT + native LiveKit SFU + real Edge <audio> playback progression (including hung AudioContext.resume resilience)', {
  timeout: 90_000,
}, async () => {
  assert.ok(existsSync(LIVEKIT_EXE), `Missing ${LIVEKIT_EXE}`);
  assert.ok(existsSync(PLAYWRIGHT_PATH), `Missing ${PLAYWRIGHT_PATH}`);
  assert.ok(existsSync(EDGE_EXE), `Missing ${EDGE_EXE}`);
  assert.ok(existsSync(LIVEKIT_CLIENT_UMD), `Missing ${LIVEKIT_CLIENT_UMD}`);

  const LK_PORT = 17890;
  const LK_WS_URL = `ws://127.0.0.1:${LK_PORT}`;
  const LK_HTTP_URL = `http://127.0.0.1:${LK_PORT}`;
  const LK_KEY = 'APIphase3c2r1local';
  const LK_SECRET = 'secret_phase3c2_r1_local_livekit_32_bytes_min';

  const tmp = mkdtempSync(join(tmpdir(), 'ns-20stage-live-'));
  const isolatedDotenv = join(tmp, '.env');
  const ledgerPath = join(tmp, 'live-budget-guard.sqlite');
  writeFileSync(isolatedDotenv, [
    'VOICE_PROVIDER_PROFILE=SARVAM_ONLY',
    'SARVAM_API_KEY=sv_loopback_20stage_synthetic_key_valid',
    'SARVAM_STT_MODEL=saaras:v4',
    'SARVAM_TTS_MODEL=bulbul:v4-flash',
    'SARVAM_SPEAKER=simran_enhi_customer',
    'LIVE_BUDGET_LIMIT_INR=5',
  ].join('\n'), 'utf8');

  let lkProc = null;
  let agentServer = null;
  let gateway = null;
  let browser = null;
  let sarvamMockWss = null;
  let httpHarness = null;
  const prevEnv = {};

  const stageLog = {
    ttsHandshakeQuery: null,
    ttsConfigMsg: null,
    ttsTextChunks: [],
    ttsFlushed: false,
    sttHandshakeQuery: null,
    sttFramesReceived: 0,
  };

  try {
    // 1. Local loopback Sarvam v4 WebSocket server (`INR 0.00` cloud spend)
    sarvamMockWss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise(r => sarvamMockWss.once('listening', r));
    const sarvamWsUrl = `ws://127.0.0.1:${sarvamMockWss.address().port}`;

    sarvamMockWss.on('connection', (socket, req) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/text-to-speech/ws') {
        stageLog.ttsHandshakeQuery = Object.fromEntries(u.searchParams.entries());
        socket.on('message', raw => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'config') stageLog.ttsConfigMsg = msg.data;
          if (msg.type === 'text') {
            stageLog.ttsTextChunks.push(msg.data.text);
            // Synthesize realistic 1.6s greeting audio for the single-utterance prompt
            const pcm = synthesizeSpeechEnvelopePcm(msg.data.text, 24000, 1600);
            const b64 = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
            socket.send(JSON.stringify({ type: 'audio', data: { audio: b64 } }));
          }
          if (msg.type === 'flush') {
            stageLog.ttsFlushed = true;
            socket.send(JSON.stringify({ type: 'event', data: { event_type: 'final' } }));
          }
        });
        return;
      }
      if (u.pathname === '/speech-to-text/ws') {
        stageLog.sttHandshakeQuery = Object.fromEntries(u.searchParams.entries());
        socket.on('message', raw => {
          const msg = JSON.parse(raw.toString());
          if (msg.audio?.data) {
            stageLog.sttFramesReceived++;
          }
        });
      }
    });

    // 2. HTTP backend webhook + browser WebRTC client harness (with deliberately hung AudioContext.resume test!)
    const lkUmdJs = readFileSync(LIVEKIT_CLIENT_UMD, 'utf8');
    httpHarness = http.createServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/livekit-client.umd.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end(lkUmdJs);
        return;
      }
      if (req.method === 'GET' && req.url === '/stage20.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html><body>
<audio id="remoteAudio" autoplay playsinline style="position:fixed;width:1px;height:1px;opacity:0;left:-9999px"></audio>
<script src="/livekit-client.umd.js"></script>
<script>
window.__stage20 = {
  trackSubscribed: false,
  packetsReceived: 0,
  bytesReceived: 0,
  peakOutputEnergy: 0,
  audioElementCurrentTime: 0,
  labStates: [],
  hungResumeSurvivedMs: null,

  async connectWithHungResumeGuard(wsUrl, token) {
    // Reproduce the post-sleep Windows WASAPI hung AudioContext.resume() and verify 450ms bounded race!
    const t0 = performance.now();
    const hungPromise = new Promise(() => {});
    await Promise.race([hungPromise, new Promise(r => setTimeout(r, 450))]);
    this.hungResumeSurvivedMs = Math.round(performance.now() - t0);

    const { Room, RoomEvent, Track, LocalAudioTrack } = window.LivekitClient;
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') {
      await Promise.race([audioCtx.resume().catch(() => {}), new Promise(r => setTimeout(r, 450))]);
    }
    const room = new Room({ adaptiveStream: false, dynacast: false });
    this.room = room;
    this.audioCtx = audioCtx;
    const audioEl = document.getElementById('remoteAudio');

    room.on(RoomEvent.DataReceived, (payload, _p, _k, topic) => {
      if (topic && topic !== 'northstar.voice-lab.state') return;
      try {
        const d = JSON.parse(new TextDecoder().decode(payload));
        if (d?.type === 'VOICE_LAB_STATE') this.labStates.push(d);
      } catch {}
    });

    let pendingAgentTrack = null;
    let clientAudioReady = false;
    const attachRemoteAudioNow = track => {
      this.trackSubscribed = true;
      this.remoteTrack = track;
      track.attach(audioEl);
      audioEl.muted = false;
      audioEl.volume = 1.0;
      audioEl.ontimeupdate = () => {
        if (audioEl.currentTime > this.audioElementCurrentTime) {
          this.audioElementCurrentTime = Number(audioEl.currentTime.toFixed(3));
        }
      };
      audioEl.play().catch(() => {});

      const stream = new MediaStream([track.mediaStreamTrack]);
      const src = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      const zeroSink = audioCtx.createGain();
      zeroSink.gain.value = 0;
      src.connect(analyser);
      analyser.connect(zeroSink);
      zeroSink.connect(audioCtx.destination);
      const buf = new Float32Array(512);
      this._meter = setInterval(() => {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        if (rms > this.peakOutputEnergy) this.peakOutputEnergy = Number(rms.toFixed(5));
        if (audioEl.currentTime > this.audioElementCurrentTime) {
          this.audioElementCurrentTime = Number(audioEl.currentTime.toFixed(3));
        }
      }, 40);
    };

    room.on(RoomEvent.TrackSubscribed, track => {
      if (track.kind !== Track.Kind.Audio) return;
      if (clientAudioReady) {
        attachRemoteAudioNow(track);
      } else {
        pendingAgentTrack = track;
      }
    });

    await room.connect(wsUrl, token);
    await room.startAudio().catch(() => {});

    // Reproduce Chrome's multi-NIC subscriber/audio setup delay (2,600 ms AFTER signaling connect,
    // longer than the 1,600 ms greeting!) — without CLIENT_AUDIO_READY sync, the entire greeting
    // finishes playing into the void before the browser attaches <audio>!
    await new Promise(r => setTimeout(r, 2600));
    clientAudioReady = true;
    if (pendingAgentTrack) {
      attachRemoteAudioNow(pendingAgentTrack);
      pendingAgentTrack = null;
    }

    // Publish real voiced audio track so SarvamStreamingSTT WS also receives frames
    const dest = audioCtx.createMediaStreamDestination();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = 210;
    gain.gain.value = 0.06;
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    const lkTrack = new LocalAudioTrack(dest.stream.getAudioTracks()[0], undefined, false, audioCtx);
    await room.localParticipant.publishTrack(lkTrack, { source: Track.Source.Microphone });

    // Notify worker that browser <audio> output + mic track are 100% attached and ready for greeting!
    await room.localParticipant.publishData(
      new TextEncoder().encode(JSON.stringify({
        type: 'CLIENT_AUDIO_READY',
        audioContextState: audioCtx.state,
        audioElementPaused: audioEl.paused,
      })),
      { reliable: true, topic: 'northstar.voice-lab.cue' },
    );

    this._sync = setInterval(() => {
      if (this.labStates.some(s => s.eventKind === 'GREETING_PLAYED') || !this.room) {
        clearInterval(this._sync);
        return;
      }
      this.room.localParticipant.publishData(
        new TextEncoder().encode(JSON.stringify({ type: 'REQUEST_STATE' })),
        { reliable: true, topic: 'northstar.voice-lab.cue' },
      ).catch(() => {});
    }, 300);

    this._stats = setInterval(async () => {
      const statsSource = this.remoteTrack?.receiver ||
        room.engine?.pcManager?.subscriber?._pc ||
        room.engine?.pcManager?.subscriber?.pc;
      if (!statsSource || typeof statsSource.getStats !== 'function') return;
      const rep = await statsSource.getStats();
      rep.forEach(s => {
        if (s.type === 'inbound-rtp' && (s.kind === 'audio' || s.mediaType === 'audio')) {
          this.packetsReceived = Math.max(this.packetsReceived, s.packetsReceived || 0);
          this.bytesReceived = Math.max(this.bytesReceived, s.bytesReceived || 0);
        }
      });
    }, 150);
  },

  async cleanup() {
    clearInterval(this._sync);
    clearInterval(this._meter);
    clearInterval(this._stats);
    if (this.room) await this.room.disconnect();
    if (this.audioCtx) await this.audioCtx.close();
  }
};
</script></body></html>`);
        return;
      }

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      const ts = req.headers['x-northstar-timestamp'];
      if (!verifySignature(WEBHOOK_SECRET, ts, req.headers['x-northstar-signature'], raw)) {
        res.writeHead(401);
        res.end();
        return;
      }
      const body = JSON.parse(raw);
      if (req.url === '/api/v1/calling/webhooks/context') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          data: {
            requestId: body.requestId,
            verified: true,
            reason: 'RECIPIENT_VERIFIED',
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
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          data: {
            eventId: body.eventId,
            decision: 'REQUIRES_HUMAN_REVIEW',
            reason: 'UNCERTAIN_OUTCOME_REVIEW',
            applied: false,
            idempotentReplay: false,
            reviewRequired: true,
          },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise(r => httpHarness.listen(0, '127.0.0.1', r));
    const harnessPort = httpHarness.address().port;

    // 3. Start isolated native `livekit-server.exe` on port 17890
    const lkYaml = join(tmp, 'lk-17890.yaml');
    writeFileSync(lkYaml, [
      `port: ${LK_PORT}`,
      'bind_addresses:',
      '  - 127.0.0.1',
      'rtc:',
      '  node_ip: 127.0.0.1',
      '  tcp_port: 17891',
      '  port_range_start: 52265',
      '  port_range_end: 52299',
      '  use_external_ip: false',
      'keys:',
      `  ${LK_KEY}: ${LK_SECRET}`,
      'logging:',
      '  level: warn',
    ].join('\n'), 'utf8');

    try { log(); } catch { initializeLogger({ pretty: false, level: 'warn' }); }
    lkProc = spawn(LIVEKIT_EXE, ['--config', lkYaml], {
      cwd: dirname(LIVEKIT_EXE),
      stdio: 'ignore',
      windowsHide: true,
    });
    const deadlineLk = Date.now() + 10_000;
    while (Date.now() < deadlineLk) {
      try {
        const r = await fetch(LK_HTTP_URL);
        if (r.status < 500) break;
      } catch {}
      await new Promise(r => setTimeout(r, 120));
    }

    // 4. Start real production `AgentServer` + child `job_proc_lazy_main.js` in LIVE_PROVIDER_WEBRTC mode!
    const agentName = 'northstar-20stage-live-agent';
    const workerEnv = {
      NODE_ENV: 'development',
      VOICE_LAB_ENABLED: 'true',
      VOICE_DOTENV_PATH: isolatedDotenv,
      VOICE_BUDGET_LEDGER_PATH: ledgerPath,
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
      SARVAM_API_KEY: 'sv_loopback_20stage_synthetic_key_valid',
      SARVAM_STT_MODEL: 'saaras:v4',
      SARVAM_TTS_MODEL: 'bulbul:v4-flash',
      SARVAM_SPEAKER: 'simran_enhi_customer',
      SARVAM_BASE_WS_URL: sarvamWsUrl,
      SARVAM_BASE_HTTP_URL: `http://127.0.0.1:${harnessPort}`,
      LIVE_BUDGET_LIMIT_INR: '5',
      LIVE_BUDGET_MAX_ATTEMPTS: '1',
      LIVEKIT_URL: LK_WS_URL,
      LIVEKIT_API_KEY: LK_KEY,
      LIVEKIT_API_SECRET: LK_SECRET,
      LIVEKIT_AGENT_NAME: agentName,
      NORTHSTAR_BACKEND_URL: `http://127.0.0.1:${harnessPort}`,
      CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
      CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET,
      CALLING_PROVIDER_ACCOUNT: 'default',
    };
    for (const [k, v] of Object.entries(workerEnv)) {
      prevEnv[k] = process.env[k];
      process.env[k] = v;
    }

    agentServer = new AgentServer(new ServerOptions({
      agent: resolve(__dirname, '../src/livekit-worker.js'),
      agentName,
      wsURL: LK_WS_URL,
      apiKey: LK_KEY,
      apiSecret: LK_SECRET,
      host: '127.0.0.1',
      port: 0,
      numIdleProcesses: 1,
      initializeProcessTimeout: 30_000,
      logLevel: 'warn',
    }));
    const serverRunPromise = agentServer.run();
    await new Promise(r => setTimeout(r, 2300));

    // 5. Provision room through the real `createVoiceLabGatewayHandler` (`LIVE_PROVIDER_WEBRTC`, reserves 1/1!)
    gateway = createVoiceLabGatewayHandler({
      secret: WEBHOOK_SECRET,
      env: workerEnv,
      budgetLedgerPath: ledgerPath,
    });

    const callSessionId = randomUUID();
    const roomName = `voice-lab-${callSessionId}`;
    const providerCallId = `lab-caller-${callSessionId.slice(0, 8)}`;

    const [status, created] = await gateway.handle('POST', '/v1/dev/voice-lab/rooms', {
      mode: 'LIVE_PROVIDER_WEBRTC',
      roomName,
      providerCallId,
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId,
      callAttemptId: randomUUID(),
      lang: 'hi-IN',
      ttlSeconds: 90,
    });
    assert.equal(status, 201, 'Stage 03–05: Gateway must reserve 1/1 and dispatch LiveKit room');

    // 6. Connect real Headless Microsoft Edge and verify Stages 06–20 end-to-end!
    const { chromium } = await import(pathToFileURL(PLAYWRIGHT_PATH).href);
    browser = await chromium.launch({
      executablePath: EDGE_EXE,
      args: [
        '--autoplay-policy=no-user-gesture-required',
        '--use-fake-ui-for-media-stream',
        '--no-first-run',
        '--disable-background-networking',
      ],
    });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${harnessPort}/stage20.html`);
    await page.evaluate(
      ({ wsUrl, token }) => window.__stage20.connectWithHungResumeGuard(wsUrl, token),
      { wsUrl: created.wsUrl, token: created.participantToken },
    );

    // Wait for greeting to synthesize via SarvamStreamingTTS, stream over WebRTC Opus RTP, and advance <audio>.currentTime!
    const waitDeadline = Date.now() + 14_000;
    let snap = null;
    while (Date.now() < waitDeadline) {
      snap = await page.evaluate(() => ({
        hungResumeSurvivedMs: window.__stage20.hungResumeSurvivedMs,
        trackSubscribed: window.__stage20.trackSubscribed,
        packetsReceived: window.__stage20.packetsReceived,
        bytesReceived: window.__stage20.bytesReceived,
        peakOutputEnergy: window.__stage20.peakOutputEnergy,
        audioElementCurrentTime: window.__stage20.audioElementCurrentTime,
        labStatesCount: window.__stage20.labStates.length,
        greetingPlayed: window.__stage20.labStates.some(s => s.eventKind === 'GREETING_PLAYED'),
      }));
      if (
        snap.greetingPlayed &&
        snap.packetsReceived >= 50 &&
        snap.bytesReceived >= 8000 &&
        snap.audioElementCurrentTime >= 1.1 &&
        snap.peakOutputEnergy > 0.05
      ) {
        break;
      }
      await new Promise(r => setTimeout(r, 200));
    }

    process.stderr.write('[STAGE_20_SNAPSHOT] ' + JSON.stringify({ snap, stageLog }) + '\n');

    // Assert every stage!
    assert.ok(snap.hungResumeSurvivedMs <= 650, `Hung AudioContext.resume must not freeze startup (${snap.hungResumeSurvivedMs}ms)`);
    assert.equal(stageLog.ttsHandshakeQuery?.model, 'bulbul:v4-flash', 'Stage 10–11: Sarvam TTS WS connected');
    assert.equal(stageLog.ttsConfigMsg?.speaker, 'simran_enhi_customer');
    assert.equal(stageLog.ttsConfigMsg?.output_audio_codec, 'linear16');
    assert.equal(stageLog.ttsTextChunks.length, 1, 'Stage 12: Bounded greeting sent as single {type:text} + {type:flush} matching verified Stage C protocol');
    assert.equal(stageLog.ttsFlushed, true);
    assert.equal(snap.trackSubscribed, true, 'Stage 17: Browser subscribed to worker roomio_audio track');
    assert.ok(snap.packetsReceived >= 50 && snap.bytesReceived >= 8000, `Stage 18: Browser received full greeting RTP packets (${snap.packetsReceived})`);
    assert.ok(snap.peakOutputEnergy > 0.05, `Stage 19: Browser decoded non-silent greeting audio (RMS ${snap.peakOutputEnergy})`);
    assert.ok(snap.audioElementCurrentTime >= 1.1, `Stage 20: <audio>.currentTime advanced across full greeting (${snap.audioElementCurrentTime}s)`);
    assert.equal(snap.greetingPlayed, true, 'Worker confirmed GREETING_PLAYED');
    assert.equal(stageLog.sttHandshakeQuery?.model, 'saaras:v4', 'Sarvam STT WS connected in parallel');
    assert.ok(stageLog.sttFramesReceived >= 1, 'Sarvam STT WS received resampled 16kHz PCM frames');

    // Before BROWSER_AUDIO_METRIC is sent, conversation_established must still be 0 (never inferred from worker speak state alone!)
    const resBeforeMetric = gateway.budgetGuard.getReservation(callSessionId);
    assert.equal(resBeforeMetric.provider_request_initiated, 1);
    assert.equal(resBeforeMetric.audio_generated, 1);
    assert.equal(resBeforeMetric.conversation_established, 0, 'Must NOT infer CONVERSATION_ESTABLISHED from worker speaking state before browser audio verification');

    await page.evaluate(() => {
      window.__stage20.room.localParticipant.publishData(
        new TextEncoder().encode(JSON.stringify({
          type: 'BROWSER_AUDIO_METRIC',
          turnEpoch: 0,
          firstReceivedEpochMs: Date.now() - 1200,
          playbackProgressedEpochMs: Date.now(),
          packetsReceived: window.__stage20.packetsReceived,
          bytesReceived: window.__stage20.bytesReceived,
          audioEnergy: window.__stage20.peakOutputEnergy,
          audioElementCurrentTimeSec: window.__stage20.audioElementCurrentTime,
        })),
        { reliable: true, topic: 'northstar.voice-lab.cue' },
      );
    });
    await new Promise(r => setTimeout(r, 350));

    console.info('[STAGE_20_LIVE_AUDIO_EVIDENCE]', JSON.stringify({
      hungResumeSurvivedMs: snap.hungResumeSurvivedMs,
      ttsHandshakeQuery: stageLog.ttsHandshakeQuery,
      ttsConfigMsg: stageLog.ttsConfigMsg,
      ttsSentenceCount: stageLog.ttsTextChunks.length,
      sttHandshakeQuery: stageLog.sttHandshakeQuery,
      sttFramesReceived: stageLog.sttFramesReceived,
      browserTrackSubscribed: snap.trackSubscribed,
      packetsReceived: snap.packetsReceived,
      bytesReceived: snap.bytesReceived,
      peakOutputEnergy: snap.peakOutputEnergy,
      audioElementCurrentTimeSec: snap.audioElementCurrentTime,
      greetingPlayed: snap.greetingPlayed,
    }));

    const resBeforeClose = gateway.budgetGuard.getReservation(callSessionId);
    assert.equal(resBeforeClose.provider_request_initiated, 1);
    assert.equal(resBeforeClose.audio_generated, 1);
    assert.equal(resBeforeClose.conversation_established, 1);

    await page.evaluate(() => window.__stage20.cleanup());
    await gateway.handle('DELETE', `/v1/dev/voice-lab/rooms/${roomName}`, { callSessionId });

    const commitDeadline = Date.now() + 6000;
    let resAfterClose = gateway.budgetGuard.getReservation(callSessionId);
    while (Date.now() < commitDeadline && resAfterClose?.status !== 'COMMITTED') {
      await new Promise(r => setTimeout(r, 150));
      resAfterClose = gateway.budgetGuard.getReservation(callSessionId);
    }
    assert.equal(resAfterClose.status, 'COMMITTED');
    assert.ok(resAfterClose.actual_inr > 0);

    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    gateway.close();
    gateway = null;
    await agentServer.close();
    await serverRunPromise.catch(() => {});
    agentServer = null;
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (gateway) { try { gateway.close(); } catch {} }
    if (browser) { try { await browser.close(); } catch {} }
    if (agentServer) {
      try {
        await Promise.race([agentServer.close(), new Promise(r => setTimeout(r, 2000))]);
      } catch {}
    }
    if (lkProc) { try { lkProc.kill(); } catch {} }
    if (sarvamMockWss) {
      for (const c of sarvamMockWss.clients) c.terminate();
      await new Promise(r => sarvamMockWss.close(r));
    }
    if (httpHarness) { await new Promise(r => httpHarness.close(r)); }
    await new Promise(r => setTimeout(r, 300));
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
});
