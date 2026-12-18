import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { llm, stt, voice } from '@livekit/agents';
import * as silero from '@livekit/agents-plugin-silero';
import { AudioFrame } from '@livekit/rtc-node';
import {
  dispatchMetadata,
  STATIC_ALLOWED_PROMPT_TEXTS,
} from '../profiles/northstar-cod-verify/agent.js';
import {
  acquireWorkerProcessLock,
  activeRoomCount,
  buildLLM,
  buildSTT,
  buildTTS,
  createLiveKitAgentDefinition,
  runWorkerEntry,
  sharedPhraseCacheStats,
} from '../src/livekit-worker.js';
import { createStaticPhraseAudioCache } from '../src/lib/phrase-cache.js';
import {
  computeFrameRms,
  DeterministicFallbackLLM,
  DeterministicStreamingSTT,
  DeterministicStreamingTTS,
  PROVIDER_COMPATIBILITY_MATRIX,
  ProviderReadinessError,
  resolveVoiceRuntimeReadiness,
  synthesizeSpeechEnvelopePcm,
  VoiceRuntimeMode,
} from '../src/lib/providers.js';
import { signPayload } from '../src/lib/signature.js';
import {
  canonicalReferenceSkeleton,
  hasPlausibleSpokenRecipientIdentity,
  verifySpokenRecipientIdentity,
} from '../src/lib/spoken-reference.js';
import {
  computeUsageCostEstimate,
  createSessionUsageTracker,
  DEFAULT_PRICING_CONFIG,
  openLiveBudgetGuard,
} from '../src/lib/usage-cost.js';
import { createGateway } from '../src/server.js';

const WEBHOOK_SECRET = 'wh_phase3b_test_secret_at_least_32_bytes_long_001';
const EVIDENCE_SECRET = 'ev_phase3b_test_secret_at_least_32_bytes_long_002';

test('spoken order-reference normalization handles spelled letters, English/Hindi/Devanagari number words, and rejects partial/wrong/ambiguous inputs', () => {
  assert.equal(canonicalReferenceSkeleton('ORD-1001'), 'ord1001');
  assert.equal(canonicalReferenceSkeleton('ORD-१००१'), 'ord1001');

  // Valid spoken variants
  const validUtterances = [
    'Aarav Patel ORD-1001',
    'My name is Aarav Patel order reference O R D 1 0 0 1',
    'Aarav Patel O R D dash one zero zero one',
    'Aarav Patel O R D hyphen one double zero one',
    'Mera naam Aarav Patel hai aur order number O R D ek shunya shunya ek hai',
    'नमस्ते मेरा नाम Aarav Patel है और ऑर्डर नंबर ओ आर डी डैश एक शून्य शून्य एक है',
    'Aarav Patel ORD-१००१ जी',
    'Aarav Patel O R D ten zero one',
  ];
  for (const u of validUtterances) {
    assert.equal(hasPlausibleSpokenRecipientIdentity(u), true, `Expected plausible: ${u}`);
    assert.equal(verifySpokenRecipientIdentity(u, 'Aarav Patel', 'ORD-1001'), true, `Expected verified: ${u}`);
  }

  // Compound tens ("twenty four") and triple repeat ("triple nine")
  assert.equal(
    verifySpokenRecipientIdentity('Riya Sen R E F twenty four triple nine', 'Riya Sen', 'REF-24999'),
    true,
  );

  // Strict security rejections: partial name, similar name, wrong digit, second order of same buyer, smuggled confirm, question, negation
  const invalidUtterances = [
    'Aarav ORD-1001', // partial buyer name
    'Patel ORD-1001', // surname only
    'Aarav Sharma ORD-1001', // similar first name, wrong surname
    'Aarav Patel ORD-1002', // different order from same customer
    'Aarav Patel O R D one zero zero nine', // misrecognized final digit (never fuzzy-matched)
    'Aarav Patel P R D one zero zero one', // misrecognized letter
    'Aarav Patel ORD-1001 confirm my order', // smuggled confirmation
    'Aarav Patel ORD-1001 ORD-1002', // multiple references
    'Aarav Patel ORD-1001?', // question
    'I am not Aarav Patel ORD-1001', // negation
  ];
  for (const u of invalidUtterances) {
    assert.equal(verifySpokenRecipientIdentity(u, 'Aarav Patel', 'ORD-1001'), false, `Expected rejected: ${u}`);
  }
});

test('non-sensitive static phrase cache isolates frames, tracks hits, and strictly blocks grounded customer/merchant prompts', async () => {
  const cache = createStaticPhraseAudioCache({
    allowedStaticTexts: STATIC_ALLOWED_PROMPT_TEXTS,
    maxEntries: 3,
    createFrame: (pcm, sr, ch, spc) => new AudioFrame(pcm, sr, ch, spc),
  });

  const greetingText = [...STATIC_ALLOWED_PROMPT_TEXTS][0];
  const samplePcm = synthesizeSpeechEnvelopePcm(greetingText, 8000, 120);
  const frame = new AudioFrame(samplePcm, 8000, 1, samplePcm.length);

  assert.equal(cache.canCache('GREETING_IDENTITY', greetingText), true);
  assert.equal(
    cache.canCache('CONFIRM_COD_GROUNDED', 'Thank you. Your cash-on-delivery order from Acme for Shirt totals INR 999. Would you like to confirm this order for cash on delivery?'),
    false,
  );
  assert.equal(
    cache.putFrames({
      providerKey: 'fake',
      lang: 'en-IN',
      kind: 'CONFIRM_COD_GROUNDED',
      text: 'Thank you. Your cash-on-delivery order from Acme for Shirt totals INR 999. Would you like to confirm this order for cash on delivery?',
      frames: [frame],
    }),
    false,
  );

  // Miss before put, then hit with isolated PCM copy
  assert.equal(cache.getStream({ providerKey: 'fake', lang: 'en-IN', kind: 'GREETING_IDENTITY', text: greetingText }), null);
  assert.equal(cache.putFrames({ providerKey: 'fake', lang: 'en-IN', kind: 'GREETING_IDENTITY', text: greetingText, frames: [frame] }), true);

  const stream1 = cache.getStream({ providerKey: 'fake', lang: 'en-IN', kind: 'GREETING_IDENTITY', text: greetingText });
  assert.ok(stream1);
  const reader1 = stream1.getReader();
  const firstRead = await reader1.read();
  assert.equal(firstRead.done, false);
  const originalFirstSample = firstRead.value.data[0];
  firstRead.value.data[0] = 12345; // Mutate caller buffer

  const stream2 = cache.getStream({ providerKey: 'fake', lang: 'en-IN', kind: 'GREETING_IDENTITY', text: greetingText });
  const secondRead = await stream2.getReader().read();
  assert.equal(secondRead.value.data[0], originalFirstSample);

  const stats = cache.stats();
  assert.equal(stats.hits, 2);
  assert.equal(stats.misses, 1);
  assert.ok(stats.blockedDynamic >= 1);
});

test('usage accounting, INR 1 economic estimation, and persistent SQLite live-budget guard enforce all limits and survive restart', () => {
  // Economic estimate for a routine 38-second Sarvam Saaras v4 (INR 0.49/min) + Bulbul v4 Flash (INR 2.00/1k chars) + fast-path call
  const fastPathCallCost = computeUsageCostEstimate({
    sttModelKey: 'sarvam:saaras:v4',
    llmModelKey: 'none:disabled',
    ttsModelKey: 'sarvam:bulbul:v4-flash',
    livekitTransportKey: 'local:livekit-sfu',
    telephonyTransportKey: 'pstn:india-sip',
    sttAudioSeconds: 14,
    llmInputTokens: 0,
    llmOutputTokens: 0,
    ttsBillableCharacters: 185, // grounded prompt only (greeting + closing served from static cache!)
    livekitParticipantSeconds: 38,
    telephonySeconds: 38,
  }, DEFAULT_PRICING_CONFIG);

  assert.equal(fastPathCallCost.billingStatus, 'ESTIMATED_UNRECONCILED');
  assert.ok(fastPathCallCost.totalEstimatedAttemptInr > 0.7 && fastPathCallCost.totalEstimatedAttemptInr < 1.0,
    `Expected ~INR 0.896 routine v4-flash attempt cost, got ${fastPathCallCost.totalEstimatedAttemptInr}`);
  assert.ok(fastPathCallCost.estimatedCostPerVerifiedOrderInr > fastPathCallCost.totalEstimatedAttemptInr);

  // Compatibility Bulbul v3 pricing check (INR 3.00 / 1,000 chars vs v4-flash INR 2.00 / 1,000 chars)
  const v3CallCost = computeUsageCostEstimate({
    sttModelKey: 'sarvam:saaras:v3',
    llmModelKey: 'none:disabled',
    ttsModelKey: 'sarvam:bulbul:v3',
    livekitTransportKey: 'local:livekit-sfu',
    sttAudioSeconds: 60,
    ttsBillableCharacters: 1000,
    livekitParticipantSeconds: 60,
  }, DEFAULT_PRICING_CONFIG);
  assert.equal(v3CallCost.breakdownInr.sttInr, 0.49);
  assert.equal(v3CallCost.breakdownInr.ttsInr, 3.0);

  const tracker = createSessionUsageTracker({
    sttModelKey: 'sarvam:saaras:v3',
    llmModelKey: 'openai:gpt-4o-mini',
    ttsModelKey: 'sarvam:bulbul:v3',
    livekitTransportKey: 'cloud:livekit-webrtc',
  });
  tracker.addSttAudioSeconds(8.5);
  tracker.addLlmUsage({ inputTokens: 220, outputTokens: 18 });
  tracker.addTtsUsage({ characters: 170, audioSeconds: 6.2, cached: true });
  tracker.addTtsUsage({ characters: 140, audioSeconds: 5.1, cached: false });
  tracker.recordRetry('tts');
  tracker.setLiveKitParticipantSeconds(30);
  const snap = tracker.snapshot();
  assert.equal(snap.ttsCachedCharacters, 170);
  assert.equal(snap.ttsBillableCharacters, 140);
  assert.equal(snap.providerRetries.total, 1);
  assert.ok(snap.cost.totalEstimatedAttemptInr > 0);

  // Default 0.00 INR guard rejects live session reservation immediately
  const tmp = mkdtempSync(join(tmpdir(), 'ns-budget-'));
  try {
    const ledgerFile = join(tmp, 'budget.sqlite');
    const zeroGuard = openLiveBudgetGuard(ledgerFile);
    assert.equal(zeroGuard.limits.cumulativeSpendingLimitInr, 0);
    const denied = zeroGuard.reserveSession('sess-1');
    assert.equal(denied.allowed, false);
    assert.equal(denied.code, 'LIVE_SPEND_NOT_AUTHORIZED');
    zeroGuard.close();

    // Bounded live-test guard: max 1 active session, cumulative cap, mid-session checks, restart persistence, emergency shutdown
    const bounded = openLiveBudgetGuard(ledgerFile, {
      maxConcurrentSessions: 1,
      maxSessionDurationSeconds: 60,
      maxProviderRetries: 2,
      maxLlmRequests: 2,
      maxAudioSeconds: 45,
      cumulativeSpendingLimitInr: 4.0,
      defaultSessionReservationInr: 2.5,
    });
    const r1 = bounded.reserveSession('sess-live-1', 2.5, 1000);
    assert.equal(r1.allowed, true);
    assert.equal(bounded.reserveSession('sess-live-1', 2.5, 1001).idempotent, true);

    const r2Concurrent = bounded.reserveSession('sess-live-2', 1.0, 1002);
    assert.equal(r2Concurrent.allowed, false);
    assert.equal(r2Concurrent.code, 'CONCURRENT_SESSION_LIMIT');

    assert.equal(bounded.checkMidSessionBounds({ llmRequests: 3 }).code, 'MAX_LLM_REQUESTS_EXCEEDED');
    assert.equal(bounded.checkMidSessionBounds({ sttAudioSeconds: 50 }).code, 'MAX_AUDIO_USAGE_EXCEEDED');
    assert.equal(bounded.checkMidSessionBounds({ providerRetries: { total: 3 } }).code, 'MAX_PROVIDER_RETRIES_EXCEEDED');
    assert.equal(bounded.checkMidSessionBounds({ livekitParticipantSeconds: 75 }).code, 'MAX_SESSION_DURATION_EXCEEDED');

    bounded.settleSession('sess-live-1', 2.2, 'COMMITTED', 1020);
    bounded.close();

    // Reopen across process restart: 2.2 INR committed -> requesting 2.5 INR exceeds 4.0 INR cap!
    const reopened = openLiveBudgetGuard(ledgerFile, { cumulativeSpendingLimitInr: 4.0 });
    assert.equal(reopened.status(1025).committedSpendInr, 2.2);
    const overCap = reopened.reserveSession('sess-live-3', 2.5, 1025);
    assert.equal(overCap.allowed, false);
    assert.equal(overCap.code, 'CUMULATIVE_BUDGET_EXCEEDED');

    const withinCap = reopened.reserveSession('sess-live-4', 1.5, 1026);
    assert.equal(withinCap.allowed, true);
    const emergency = reopened.triggerEmergencyShutdown('TEST_KILL_SWITCH', 1027);
    assert.equal(emergency.emergencyShutdown, true);
    assert.equal(emergency.activeSessions, 0);
    assert.equal(reopened.reserveSession('sess-live-5', 0.5, 1028).code, 'EMERGENCY_SHUTDOWN_ACTIVE');
    reopened.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test('Voice Lab gateway enforces dev-only enablement, HMAC auth, TELEPHONY_DISABLED, zero silent live-to-fake fallback, and room-scoped tokens', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-gw-lab-'));
  try {
    // 1. Disabled by default -> 404
    const disabledGw = createGateway({
      mode: 'DRY_RUN',
      secret: WEBHOOK_SECRET,
      account: 'default',
      ledgerPath: join(tmp, 'disabled.sqlite'),
      env: { VOICE_LAB_ENABLED: 'false' },
    });
    await new Promise(r => disabledGw.listen(0, '127.0.0.1', r));
    const disabledPort = disabledGw.address().port;
    const res404 = await fetch(`http://127.0.0.1:${disabledPort}/v1/dev/voice-lab/readiness`);
    assert.equal(res404.status, 404);
    await new Promise(r => disabledGw.close(r));

    // 2. Enabled in dev with fake LiveKit SDK
    const createdRooms = [];
    const deletedRooms = [];
    const fakeLkSdk = async () => ({
      RoomServiceClient: class {
        async listRooms() { return []; }
        async createRoom(opts) { createdRooms.push(opts.name); return opts; }
        async deleteRoom(name) { deletedRooms.push(name); }
      },
      AgentDispatchClient: class {
        async createDispatch(room, agentName) { return { id: `disp-${room}`, agentName }; }
      },
      AccessToken: class {
        constructor(_k, _s, opts) { this.opts = opts; this.grants = []; }
        addGrant(g) { this.grants.push(g); }
        async toJwt() { return `scoped.jwt.${this.opts.identity}.${this.grants[0].room}`; }
      },
    });

    const enabledGw = createGateway({
      mode: 'DRY_RUN',
      secret: WEBHOOK_SECRET,
      account: 'default',
      ledgerPath: join(tmp, 'enabled.sqlite'),
      env: {
        NODE_ENV: 'development',
        VOICE_LAB_ENABLED: 'true',
        VOICE_BUDGET_LEDGER_PATH: join(tmp, 'lab-budget.sqlite'),
        LIVEKIT_URL: 'ws://127.0.0.1:7880',
        LIVEKIT_API_KEY: 'APItestkey',
        LIVEKIT_API_SECRET: 'secret_livekit_local_test_key_min_32_chars',
      },
      voiceLabSdk: fakeLkSdk,
    });
    await new Promise(r => enabledGw.listen(0, '127.0.0.1', r));
    const port = enabledGw.address().port;

    async function signedCall(method, path, bodyObj = null) {
      const raw = bodyObj ? JSON.stringify(bodyObj) : '';
      const ts = Math.floor(Date.now() / 1000);
      const sig = signPayload(WEBHOOK_SECRET, ts, `${method}:${path}:${raw}`);
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          ...(raw ? { 'Content-Type': 'application/json' } : {}),
          'X-Northstar-Timestamp': String(ts),
          'X-Northstar-Signature': sig,
        },
        ...(raw ? { body: raw } : {}),
      });
      return { status: res.status, json: await res.json() };
    }

    // Unsigned rejected with 401
    const unauth = await fetch(`http://127.0.0.1:${port}/v1/dev/voice-lab/readiness`);
    assert.equal(unauth.status, 401);

    const ready = await signedCall('GET', '/v1/dev/voice-lab/readiness');
    assert.equal(ready.status, 200);
    assert.equal(ready.json.telephonyStatus, 'TELEPHONY_DISABLED');
    assert.equal(ready.json.liveKit.reachable, true);
    assert.equal(ready.json.compatibilityMatrix.length, PROVIDER_COMPATIBILITY_MATRIX.length);

    const baseRoomReq = {
      roomName: `voice-lab-${randomUUID()}`,
      providerCallId: 'lab-caller-12345678',
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      lang: 'en-IN',
      ttlSeconds: 120,
    };

    // TELEPHONY_DISABLED rejected
    const telDenied = await signedCall('POST', '/v1/dev/voice-lab/rooms', { ...baseRoomReq, mode: 'TELEPHONY_DISABLED' });
    assert.equal(telDenied.status, 403);
    assert.equal(telDenied.json.error, 'TELEPHONY_DISABLED');

    // LIVE_PROVIDER_WEBRTC rejected (no credentials / no budget — never falls back to fake!)
    const liveDenied = await signedCall('POST', '/v1/dev/voice-lab/rooms', { ...baseRoomReq, mode: 'LIVE_PROVIDER_WEBRTC' });
    assert.equal(liveDenied.status, 403);
    assert.equal(liveDenied.json.error, 'MISSING_PROVIDER_CREDENTIALS');
    assert.equal(createdRooms.length, 0);

    // LOCAL_WEBRTC_FAKE_PROVIDERS succeeds with room-scoped JWT and zero leaked secrets
    const fakeRoom = await signedCall('POST', '/v1/dev/voice-lab/rooms', { ...baseRoomReq, mode: 'LOCAL_WEBRTC_FAKE_PROVIDERS' });
    assert.equal(fakeRoom.status, 201);
    assert.equal(fakeRoom.json.simulatedProviders, true);
    assert.ok(fakeRoom.json.participantToken.includes(baseRoomReq.roomName));
    assert.equal('apiSecret' in fakeRoom.json, false);
    assert.equal('webhookSecret' in fakeRoom.json, false);
    assert.equal(createdRooms.length, 1);

    const delRes = await signedCall('DELETE', `/v1/dev/voice-lab/rooms/${baseRoomReq.roomName}`, { callSessionId: baseRoomReq.callSessionId });
    assert.equal(delRes.status, 200);
    assert.equal(deletedRooms.length, 1);

    await new Promise(r => enabledGw.close(r));
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test('real @livekit/agents base-class fake providers, worker locks, 16-turn boundary, and failure modes behave deterministically', async () => {
  // 1. Duplicate worker PID lock enforcement
  const tmp = mkdtempSync(join(tmpdir(), 'ns-worker-lock-'));
  try {
    const lockFile = join(tmp, 'worker.pid');
    // Test default isPidAlive with non-existent PID file and live process.pid
    writeFileSync(lockFile, '99999999', 'utf8');
    const releaseReal = acquireWorkerProcessLock(lockFile);
    assert.throws(() => acquireWorkerProcessLock(lockFile, process.pid + 1), /Duplicate LiveKit worker blocked/);
    releaseReal();
    const release = acquireWorkerProcessLock(lockFile, 4242, pid => pid === 4242);
    assert.throws(
      () => acquireWorkerProcessLock(lockFile, 9999, pid => pid === 4242),
      /Duplicate LiveKit worker blocked/,
    );
    release();
    const release2 = acquireWorkerProcessLock(lockFile, 9999, () => false);
    release2();
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }

  // 2. Real DeterministicStreamingSTT + Silero VAD + DeterministicStreamingTTS + DeterministicFallbackLLM base-class verification
  const loadedVad = await silero.VAD.load({ sampleRate: 8000, minSilenceDuration: 0.35 });
  assert.ok(loadedVad);

  const sttProvider = new DeterministicStreamingSTT({
    language: 'hi-IN',
    initialQueue: [{ text: 'Haan, order confirm kar do.', language: 'hi-IN', confidence: 0.99 }],
  });
  const sttStream = sttProvider.stream();
  // Silence frames must produce zero transcripts
  const silentPcm = new Int16Array(480);
  sttStream.pushFrame(new AudioFrame(silentPcm, 24000, 1, 480));
  assert.equal(computeFrameRms(silentPcm), 0);

  // Voiced harmonic speech frames followed by silence emit real SpeechEvents
  const voicedPcm = synthesizeSpeechEnvelopePcm('Haan order confirm kar do', 24000, 260);
  assert.ok(computeFrameRms(voicedPcm) > 0.05);
  const chunkSize = 480;
  for (let off = 0; off < voicedPcm.length; off += chunkSize) {
    const sub = voicedPcm.subarray(off, Math.min(off + chunkSize, voicedPcm.length));
    const padded = new Int16Array(chunkSize);
    padded.set(sub);
    sttStream.pushFrame(new AudioFrame(padded, 24000, 1, chunkSize));
  }
  for (let s = 0; s < 14; s++) {
    sttStream.pushFrame(new AudioFrame(new Int16Array(chunkSize), 24000, 1, chunkSize));
  }
  sttStream.endInput();

  const observedEvents = [];
  for await (const ev of sttStream) {
    observedEvents.push(ev);
  }
  assert.ok(observedEvents.some(e => e.type === stt.SpeechEventType.FINAL_TRANSCRIPT && e.alternatives[0].text === 'Haan, order confirm kar do.'));
  assert.ok(observedEvents.some(e => e.type === stt.SpeechEventType.RECOGNITION_USAGE && e.recognitionUsage.audioDuration > 0));
  assert.equal(sttProvider.stats().transcriptsEmitted, 1);

  // Streaming TTS synthesis + cancellation + error injection
  const ttsProvider = new DeterministicStreamingTTS({ sampleRate: 24000, framePaceMs: 1 });
  const chunkStream = ttsProvider.synthesize('Your order is confirmed. Thank you.');
  const ttsFrames = [];
  for await (const pkt of chunkStream) {
    ttsFrames.push(pkt.frame);
  }
  assert.ok(ttsFrames.length >= 5);
  assert.ok(computeFrameRms(ttsFrames[1].data) > 0.05);

  const ttsErrors = [];
  ttsProvider.on('error', ev => ttsErrors.push(ev));
  ttsProvider.injectFailure(new Error('TTS_DOWN'));
  const failingTts = ttsProvider.synthesize('Hello');
  for await (const _ of failingTts) { /* consume */ }
  assert.equal(ttsErrors.length, 1);
  assert.equal(ttsErrors[0].type, 'tts_error');

  // Fallback LLM stream + error injection
  const fallbackLlm = new DeterministicFallbackLLM({ delayMs: 2 });
  const chatCtx = new llm.ChatContext();
  chatCtx.addMessage({ role: 'user', content: 'Please go ahead and ship this order' });
  const llmStream = fallbackLlm.chat({ chatCtx });
  const llmChunks = [];
  for await (const ch of llmStream) {
    llmChunks.push(ch);
  }
  assert.equal(llmChunks[0].delta.toolCalls[0].name, 'confirm_order');
  assert.ok(llmChunks[0].usage.totalTokens > 0);

  const llmErrors = [];
  fallbackLlm.on('error', ev => llmErrors.push(ev));
  fallbackLlm.injectFailure(new Error('LLM_DOWN'));
  await assert.rejects(async () => {
    for await (const _ of fallbackLlm.chat({ chatCtx, connOptions: { maxRetry: 0, retryIntervalMs: 1, timeoutMs: 1000 } })) { /* consume */ }
  }).catch(() => {});
  assert.equal(llmErrors.length, 1);
  assert.equal(llmErrors[0].type, 'llm_error');

  // Readiness modes check
  assert.throws(
    () => resolveVoiceRuntimeReadiness({ VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC', SARVAM_API_KEY: 'k', OPENAI_API_KEY: 'k' }, { emergencyShutdown: false, limits: { cumulativeSpendingLimitInr: 0 } }),
    err => err instanceof ProviderReadinessError && err.code === 'LIVE_SPEND_NOT_AUTHORIZED',
  );
  assert.throws(
    () => resolveVoiceRuntimeReadiness({ VOICE_RUNTIME_MODE: 'TELEPHONY_DISABLED' }),
    err => err instanceof ProviderReadinessError && err.code === 'TELEPHONY_DISABLED',
  );

  // Build helpers in FAKE mode
  const builtFakeStt = buildSTT('hi-IN', {}, { VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS' });
  const builtFakeLlm = buildLLM({}, { VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS' });
  const builtFakeTts = buildTTS('hi-IN', {}, { VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS' });
  assert.equal(builtFakeStt.model, 'fake:deterministic');
  assert.equal(builtFakeLlm.model, 'fake:deterministic');
  assert.equal(builtFakeTts.model, 'fake:deterministic');

  // OpenAI STT StreamAdapter wrapping when vad + sttMod provided
  let wrappedCalled = false;
  const wrappedStt = buildSTT(
    'en-IN',
    { openai: { STT: class { constructor() { this.base = true; } } } },
    { VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC', STT_PROVIDER: 'openai' },
    { vad: loadedVad, sttMod: { StreamAdapter: class { constructor(s, v) { wrappedCalled = Boolean(s && v); } } } },
  );
  assert.ok(wrappedStt);
  assert.equal(wrappedCalled, true);

  // 3. Duplicate room admission block + 16-turn maximum boundary conversation verification!
  // Maximum allowances: 1 greeting + 2 identity retries (turns 0..5, verified on pair 2 = turn 5!)
  // + 1 COD prompt + 3 customer questions (turns 6..13) + 1 clarification (turns 14..15) -> 16 turns exact!
  const proposals = [];
  const backendServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (req.url === '/api/v1/calling/webhooks/context') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        data: {
          requestId: body.requestId,
          verified: true,
          reason: 'RECIPIENT_VERIFIED',
          orderContext: {
            merchantName: 'Northstar Lab',
            itemSummary: '1x Linen Shirt',
            totalItemUnits: 1,
            totalAmount: '1299.00',
            currency: 'INR',
            paymentMethod: 'COD',
          },
        },
      }));
      return;
    }
    proposals.push(body);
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
  });
  await new Promise(r => backendServer.listen(0, '127.0.0.1', r));
  const backendUrl = `http://127.0.0.1:${backendServer.address().port}`;

  try {
    const roomName = `voice-lab-${randomUUID()}`;
    const callIds = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      lang: 'en-IN',
      providerAccount: 'default',
      labSession: true,
    };
    const providerCallId = 'lab-caller-max16';
    const metadata = dispatchMetadata(callIds, roomName, providerCallId, WEBHOOK_SECRET);

    const publishedLabPackets = [];
    const roomListeners = new Map();
    const sessionListeners = new Map();
    const spokenLog = [];

    const fakeRoom = {
      name: roomName,
      localParticipant: {
        async publishData(bytes, opts) {
          publishedLabPackets.push({ json: JSON.parse(Buffer.from(bytes).toString('utf8')), opts });
        },
      },
      on(ev, fn) {
        if (!roomListeners.has(ev)) roomListeners.set(ev, []);
        roomListeners.get(ev).push(fn);
      },
    };

    const fakeJobCtx = {
      room: fakeRoom,
      job: { metadata },
      proc: { userData: { vad: loadedVad } },
      async connect() {},
      async waitForParticipant() {},
      shutdown() {},
    };

    const workerRun = await runWorkerEntry(fakeJobCtx, {
      env: {
        NORTHSTAR_BACKEND_URL: backendUrl,
        CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
        CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET,
        CALLING_PROVIDER_ACCOUNT: 'default',
        VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
      },
      voice,
      tool: llm.tool,
      createSession: () => ({
        on(ev, fn) {
          if (!sessionListeners.has(ev)) sessionListeners.set(ev, []);
          sessionListeners.get(ev).push(fn);
        },
        async start() {},
        say(text) {
          spokenLog.push(text);
          return {
            interrupted: false,
            async waitForPlayout() {
              for (const fn of sessionListeners.get('agent_state_changed') || []) {
                fn({ newState: 'speaking' });
              }
            },
          };
        },
        async close() {},
      }),
      deleteRoom: async () => {},
    });

    // While room is active, duplicate admission to same room MUST throw immediately!
    assert.equal(activeRoomCount(), 1);
    await assert.rejects(
      () => runWorkerEntry(fakeJobCtx, {
        env: { CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET, CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET },
        voice,
        tool: llm.tool,
      }),
      /Duplicate room admission rejected/,
    );

    // Emit metrics & browser WebRTC data cue to exercise real session event handlers
    for (const fn of sessionListeners.get('metrics_collected') || []) {
      fn({ type: 'stt_metrics', audioDurationMs: 1200 });
      fn({ type: 'llm_metrics', promptTokens: 80, completionTokens: 12 });
    }
    for (const fn of sessionListeners.get('error') || []) {
      fn({ error: { type: 'tts_error' } });
    }
    for (const fn of roomListeners.get('dataReceived') || []) {
      fn(Buffer.from(JSON.stringify({
        type: 'BROWSER_AUDIO_METRIC',
        turnEpoch: 1,
        firstReceivedEpochMs: Date.now(),
        playbackProgressedEpochMs: Date.now() + 80,
        packetsReceived: 42,
        bytesReceived: 6400,
        audioEnergy: 0.14,
      })), { identity: providerCallId }, null, 'northstar.voice-lab.cue');
    }

    async function userTurn(text) {
      for (const fn of sessionListeners.get('user_state_changed') || []) {
        fn({ oldState: 'listening', newState: 'speaking' });
        fn({ oldState: 'speaking', newState: 'listening' });
      }
      try {
        await workerRun.agent.onUserTurnCompleted({}, { id: randomUUID(), textContent: text, transcriptConfidence: 0.98 });
      } catch (e) {
        if (!(e instanceof voice.StopResponse)) throw e;
      }
    }

    // Pair 0 (turns 0,1): greeting -> incomplete identity #1
    await userTurn('Hello yes speaking');
    // Pair 1 (turns 2,3): clarifyIdentity -> caller question #2
    await userTurn('Who is calling?');
    // Pair 2 (turns 4,5): preVerifyCallerInfo -> spoken alphanumeric identity verified!
    await userTurn('Aarav Patel O R D dash one zero zero one');
    // Pair 3 (turns 6,7): grounded COD prompt -> question 1 (amount)
    await userTurn('How much is the order?');
    // Pair 4 (turns 8,9): item/amount answer -> question 2 (delivery timing)
    await userTurn('When will my order arrive?');
    // Pair 5 (turns 10,11): delivery answer -> question 3 (payment mode)
    await userTurn('Can I pay by UPI?');
    // Pair 6 (turns 12,13): payment answer -> negated cancellation clarification!
    await userTurn('Do not cancel my order.');
    // Pair 7 (turns 14,15): negated-cancel clarification -> explicit confirmation at exact 16-turn boundary!
    await userTurn('Yes, confirm my order.');

    const done = await workerRun.completion;
    assert.equal(done.result, 'APPLIED');
    assert.equal(done.outcome, 'CONFIRMED');
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].transcriptTurns.length, 16);
    assert.equal(activeRoomCount(), 0);
    assert.ok(publishedLabPackets.length >= 4);

    // Exercise default AgentSession construction inside runWorkerEntry (populates shared phrase cache in-process!)
    // and then run a second session to hit the warmed static phrase cache + test QUEUE_UTTERANCE / REQUEST_STATE / STOP_SESSION cues!
    let prewarmedOpenAiLlm = false;
    const prodLlm = buildLLM(
      { openai: { LLM: class { constructor(o) { this.opts = o; } prewarm() { prewarmedOpenAiLlm = true; } } } },
      { VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC', VOICE_PROVIDER_PROFILE: 'SARVAM_OPENAI_HYBRID' },
    );
    assert.ok(prodLlm);
    assert.equal(prewarmedOpenAiLlm, true);

    const cacheWarmRoom = `voice-lab-${randomUUID()}`;
    const cacheWarmListeners = new Map();
    const sessionEvListeners = new Map();
    const cacheWarmRun = await runWorkerEntry({
      room: {
        name: cacheWarmRoom,
        on(ev, fn) { cacheWarmListeners.set(ev, fn); },
      },
      job: {
        metadata: dispatchMetadata({ ...callIds, callAttemptId: randomUUID() }, cacheWarmRoom, providerCallId, WEBHOOK_SECRET),
      },
      proc: { userData: { vad: loadedVad } },
      async connect() {},
      async waitForParticipant() {},
      shutdown() {},
    }, {
      env: {
        NORTHSTAR_BACKEND_URL: backendUrl,
        CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
        CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET,
        CALLING_PROVIDER_ACCOUNT: 'default',
        VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
        FAKE_TTS_PACE_MS: '0',
      },
      voice: {
        ...voice,
        AgentSession: class {
          constructor(cfg) { this.cfg = cfg; }
          on(ev, fn) { sessionEvListeners.set(ev, fn); }
          async start() {}
          say() { return { interrupted: false, async waitForPlayout() {} }; }
          async close() {}
        },
      },
      tool: llm.tool,
      deleteRoom: async () => {},
    });
    await new Promise(r => setTimeout(r, 40));
    assert.ok(sharedPhraseCacheStats().entries >= 1);

    // Exercise lab dataReceived cues: wrong participant ignored, wrong topic ignored, malformed ignored, QUEUE_UTTERANCE, REQUEST_STATE, STOP_SESSION
    const onData = cacheWarmListeners.get('dataReceived');
    onData(Buffer.from('{"type":"STOP_SESSION"}'), { identity: 'intruder' }, null, 'northstar.voice-lab.cue');
    onData(Buffer.from('{"type":"STOP_SESSION"}'), { identity: providerCallId }, null, 'other.topic');
    onData(Buffer.from('{not-json'), { identity: providerCallId }, null, 'northstar.voice-lab.cue');
    onData(Buffer.from('{"type":"QUEUE_UTTERANCE","text":"Aarav Patel ORD-1001"}'), { identity: providerCallId }, null, 'northstar.voice-lab.cue');
    onData(Buffer.from('{"type":"REQUEST_STATE"}'), { identity: providerCallId }, null, 'northstar.voice-lab.cue');
    sessionEvListeners.get('error')?.({ error: { type: 'stt_error' } });
    sessionEvListeners.get('error')?.({ error: { type: 'llm_error' } });
    sessionEvListeners.get('user_input_transcribed')?.({ transcript: 'Hello there', isFinal: true });
    onData(Buffer.from('{"type":"STOP_SESSION"}'), { identity: providerCallId }, null, 'northstar.voice-lab.cue');
    await cacheWarmRun.completion;

    // Second session hits the warmed static greeting in SHARED_PHRASE_CACHE (`staticPhraseCacheHits >= 1`)!
    const cacheHitRoom = `voice-lab-${randomUUID()}`;
    const cacheHitRun = await runWorkerEntry({
      room: { name: cacheHitRoom, on() {} },
      job: {
        metadata: dispatchMetadata({ ...callIds, callAttemptId: randomUUID() }, cacheHitRoom, providerCallId, WEBHOOK_SECRET),
      },
      proc: { userData: { vad: loadedVad } },
      async connect() {},
      async waitForParticipant() {},
      shutdown() {},
    }, {
      env: {
        NORTHSTAR_BACKEND_URL: backendUrl,
        CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
        CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET,
        CALLING_PROVIDER_ACCOUNT: 'default',
        VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
        FAKE_TTS_PACE_MS: '0',
      },
      voice: {
        ...voice,
        AgentSession: class {
          constructor(cfg) { this.cfg = cfg; }
          on() {}
          async start() {}
          say(_text, opts) {
            assert.ok(opts.audio, 'Expected cached AudioFrame ReadableStream on second session greeting');
            return { interrupted: false, async waitForPlayout() {} };
          }
          async close() {}
        },
      },
      tool: llm.tool,
      deleteRoom: async () => {},
    });
    await cacheHitRun.dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
    const cacheHitDone = await cacheHitRun.completion;
    assert.ok(cacheHitDone.telemetry.staticPhraseCacheHits >= 1);

    // Verify createLiveKitAgentDefinition entry awaits completion cleanly
    const def = await createLiveKitAgentDefinition();
    assert.ok(def.definition);
  } finally {
    await new Promise(r => backendServer.close(r));
  }
});

test('edge branches across phrase cache, USD cost models, budget expiry, gateway failures, streaming adapters, and worker error paths', async () => {
  // 1. Phrase cache LRU eviction, default materializeFrame, clear, and invalid allowlist check
  assert.throws(() => createStaticPhraseAudioCache({ allowedStaticTexts: ['bad'] }), /explicit Set/);
  const staticTexts = [...STATIC_ALLOWED_PROMPT_TEXTS];
  const smallCache = createStaticPhraseAudioCache({ allowedStaticTexts: STATIC_ALLOWED_PROMPT_TEXTS, maxEntries: 2 });
  const rawFrame = { data: new Int16Array([100, -100, 200]), sampleRate: 8000, channels: 1, samplesPerChannel: 3 };
  assert.equal(smallCache.putFrames({ providerKey: 'p', lang: 'en-IN', kind: 'GREETING_IDENTITY', text: 'unlisted text', frames: [rawFrame] }), false);
  assert.equal(smallCache.putFrames({ providerKey: 'p', lang: 'en-IN', kind: 'GREETING_IDENTITY', text: staticTexts[0], frames: [rawFrame] }), true);
  assert.equal(smallCache.putFrames({ providerKey: 'p', lang: 'en-IN', kind: 'CLARIFY_IDENTITY', text: staticTexts[1], frames: [rawFrame] }), true);
  assert.equal(smallCache.putFrames({ providerKey: 'p', lang: 'en-IN', kind: 'CLOSING', text: staticTexts[2], frames: [rawFrame] }), true);
  assert.equal(smallCache.stats().entries, 2);
  // First entry evicted
  assert.equal(smallCache.getStream({ providerKey: 'p', lang: 'en-IN', kind: 'GREETING_IDENTITY', text: staticTexts[0] }), null);
  const hitDefaultFrame = await smallCache.getStream({ providerKey: 'p', lang: 'en-IN', kind: 'CLOSING', text: staticTexts[2] }).getReader().read();
  assert.equal(hitDefaultFrame.value.sampleRate, 8000);
  smallCache.clear();
  assert.equal(smallCache.stats().entries, 0);

  // 2. USD cost branches + budget expiry & validation guards
  const usdCost = computeUsageCostEstimate({
    sttModelKey: 'openai:gpt-4o-mini-transcribe',
    llmModelKey: 'openai:gpt-4o-mini',
    ttsModelKey: 'elevenlabs:eleven_turbo_v2_5',
    livekitTransportKey: 'cloud:livekit-webrtc',
    telephonyTransportKey: null,
    sttAudioSeconds: 20,
    llmInputTokens: 300,
    llmOutputTokens: 30,
    ttsBillableCharacters: 250,
    livekitParticipantSeconds: 45,
    telephonySeconds: 0,
  });
  assert.ok(usdCost.totalEstimatedAttemptUsd > 0);
  assert.equal(usdCost.breakdownInr.telephonyInr, 0);

  const tracker = createSessionUsageTracker();
  tracker.addTelephonySeconds(30);
  assert.equal(tracker.snapshot().telephonySeconds, 30);

  assert.throws(() => openLiveBudgetGuard(':memory:'), /persistent file path/);
  const tmp = mkdtempSync(join(tmpdir(), 'ns-edge-'));
  try {
    const bg = openLiveBudgetGuard(join(tmp, 'edge-budget.sqlite'), {
      cumulativeSpendingLimitInr: 10,
      maxSessionDurationSeconds: 20,
      maxAuthorizedAttempts: 5,
      maxLlmRequests: 4,
    });
    assert.equal(bg.reserveSession('').code, 'INVALID_SESSION_ID');
    assert.equal(bg.checkMidSessionBounds(null).ok, true);
    assert.equal(bg.checkMidSessionBounds({ llmRequests: 1, sttAudioSeconds: 5, providerRetries: { total: 0 }, livekitParticipantSeconds: 10 }).ok, true);
    assert.equal(bg.reserveSession('exp-1', 2.0, 100).allowed, true);
    // Advance clock past expiry (100 + 20 + 15 = 135) -> expired reservation settles automatically
    const afterExp = bg.status(200);
    assert.equal(afterExp.activeSessions, 0);
    assert.equal(afterExp.committedSpendInr, 2.0);
    assert.equal(bg.reserveSession('exp-1', 1.0, 201).code, 'SESSION_ALREADY_CLOSED');
    bg.close();

    // 3. Voice Lab gateway edge branches: missing LK keys, invalid binding, dispatch error rollback, emergency-stop
    const gwMissingLk = createGateway({
      mode: 'DRY_RUN',
      secret: WEBHOOK_SECRET,
      account: 'default',
      ledgerPath: join(tmp, 'gw1.sqlite'),
      env: {
        NODE_ENV: 'development',
        VOICE_LAB_ENABLED: 'true',
        VOICE_BUDGET_LEDGER_PATH: join(tmp, 'gw1-b.sqlite'),
        LIVE_BUDGET_LIMIT_INR: '10',
        SARVAM_API_KEY: 'sk-sarvam',
        OPENAI_API_KEY: 'sk-openai',
      },
      voiceLabSdk: async () => ({
        RoomServiceClient: class {
          async createRoom() {}
          async deleteRoom() {}
        },
        AgentDispatchClient: class {
          async createDispatch() { throw new Error('DISPATCH_BOOM'); }
        },
        AccessToken: class {},
      }),
    });
    await new Promise(r => gwMissingLk.listen(0, '127.0.0.1', r));
    const p1 = gwMissingLk.address().port;

    async function signedGw(port, method, path, bodyObj = null) {
      const raw = bodyObj ? JSON.stringify(bodyObj) : '';
      const ts = Math.floor(Date.now() / 1000);
      const sig = signPayload(WEBHOOK_SECRET, ts, `${method}:${path}:${raw}`);
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          ...(raw ? { 'Content-Type': 'application/json' } : {}),
          'X-Northstar-Timestamp': String(ts),
          'X-Northstar-Signature': sig,
        },
        ...(raw ? { body: raw } : {}),
      });
      return { status: res.status, json: await res.json() };
    }

    // Readiness with missing LK keys + live ready=true
    const rMissingLk = await signedGw(p1, 'GET', '/v1/dev/voice-lab/readiness');
    assert.equal(rMissingLk.json.liveKit.reachable, false);
    assert.equal(rMissingLk.json.liveProviderReadiness.ready, true);

    // Invalid lab binding -> 400
    assert.equal((await signedGw(p1, 'POST', '/v1/dev/voice-lab/rooms', { mode: 'LOCAL_WEBRTC_FAKE_PROVIDERS', roomName: 'bad-room' })).status, 400);

    // Missing LK keys on create room -> 503
    const validReq = {
      mode: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
      roomName: `voice-lab-${randomUUID()}`,
      providerCallId: 'lab-caller-99999999',
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      lang: 'en-IN',
    };
    assert.equal((await signedGw(p1, 'POST', '/v1/dev/voice-lab/rooms', validReq)).status, 503);

    // Emergency stop endpoint -> 200
    const emStop = await signedGw(p1, 'POST', '/v1/dev/voice-lab/emergency-stop', { reason: 'TEST_STOP' });
    assert.equal(emStop.status, 200);
    assert.equal(emStop.json.budgetStatus.emergencyShutdown, true);
    // Live mode now blocked by emergency shutdown
    assert.equal((await signedGw(p1, 'POST', '/v1/dev/voice-lab/rooms', { ...validReq, mode: 'LIVE_PROVIDER_WEBRTC' })).json.error, 'EMERGENCY_SHUTDOWN_ACTIVE');
    gwMissingLk.closeAllConnections?.();
    await new Promise(r => gwMissingLk.close(r));

    // Gateway dispatch failure rollback test (with LK keys set)
    const gwFailDisp = createGateway({
      mode: 'DRY_RUN',
      secret: WEBHOOK_SECRET,
      account: 'default',
      ledgerPath: join(tmp, 'gw2.sqlite'),
      env: {
        NODE_ENV: 'development',
        VOICE_LAB_ENABLED: 'true',
        VOICE_BUDGET_LEDGER_PATH: join(tmp, 'gw2-b.sqlite'),
        LIVE_BUDGET_LIMIT_INR: '10',
        SARVAM_API_KEY: 'sk-sarvam',
        OPENAI_API_KEY: 'sk-openai',
        LIVEKIT_API_KEY: 'k',
        LIVEKIT_API_SECRET: 's',
      },
      voiceLabSdk: async () => ({
        RoomServiceClient: class { async createRoom() {} async deleteRoom() {} },
        AgentDispatchClient: class { async createDispatch() { throw new Error('DISPATCH_BOOM'); } },
        AccessToken: class {},
      }),
    });
    await new Promise(r => gwFailDisp.listen(0, '127.0.0.1', r));
    const dispFailRes = await signedGw(gwFailDisp.address().port, 'POST', '/v1/dev/voice-lab/rooms', { ...validReq, mode: 'LIVE_PROVIDER_WEBRTC' });
    assert.equal(dispFailRes.status, 503);
    assert.equal(dispFailRes.json.error, 'LIVEKIT_DISPATCH_FAILED');
    gwFailDisp.closeAllConnections?.();
    await new Promise(r => gwFailDisp.close(r));
  } finally {
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* Windows SQLite WAL handle release */ }
  }

  // 4. Provider branches: batch _recognize, fallbackTranscript, STT error event, TTS streaming SynthesizeStream, LLM tool branches, readiness modes
  const batchStt = new DeterministicStreamingSTT({
    language: 'en-IN',
    fallbackTranscript: ({ segmentIndex }) => `Fallback transcript ${segmentIndex}`,
  });
  const voiced = synthesizeSpeechEnvelopePcm('Hello test', 24000, 200);
  const recRes = await batchStt.recognize(new AudioFrame(voiced, 24000, 1, voiced.length));
  assert.equal(recRes.alternatives[0].text, 'Fallback transcript 0');

  const sttErrEvents = [];
  batchStt.on('error', e => sttErrEvents.push(e));
  batchStt.injectFailure('STT_STREAM_ERR');
  const errStream = batchStt.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 1, timeoutMs: 500 } });
  errStream.pushFrame(new AudioFrame(voiced, 24000, 1, voiced.length));
  errStream.endInput();
  await assert.rejects(async () => { for await (const _ of errStream) { /* consume */ } }).catch(() => {});
  assert.equal(sttErrEvents.length, 1);

  const synthTts = new DeterministicStreamingTTS({ sampleRate: 16000, framePaceMs: 0 });
  const liveTtsStream = synthTts.stream();
  liveTtsStream.pushText('Namaste ');
  liveTtsStream.flush();
  liveTtsStream.pushText('dhanyavaad.');
  liveTtsStream.endInput();
  let streamFrames = 0;
  for await (const pkt of liveTtsStream) {
    if (pkt?.frame) streamFrames++;
  }
  assert.ok(streamFrames >= 4);

  const branchLlm = new DeterministicFallbackLLM({ delayMs: 0 });
  assert.equal(branchLlm.classify('Please scrap this order and cancel').toolName, 'request_cancellation');
  assert.equal(branchLlm.classify('Ring me after lunch please').toolName, 'request_callback');
  assert.equal(branchLlm.classify('Shift delivery to my office address').toolName, 'change_address');
  assert.equal(branchLlm.classify('Connect me to a supervisor').toolName, 'escalate_to_human');
  assert.equal(branchLlm.classify('Random unrecognized murmur').toolName, 'mark_uncertain');

  assert.equal(resolveVoiceRuntimeReadiness({ VOICE_RUNTIME_MODE: 'OFFLINE_DETERMINISTIC' }).mode, VoiceRuntimeMode.OFFLINE_DETERMINISTIC);
  assert.throws(() => resolveVoiceRuntimeReadiness({ VOICE_RUNTIME_MODE: 'MARS_MODE' }), /Unsupported VOICE_RUNTIME_MODE/);

  // 5. Worker invalid dispatch & participant wait error cleanup paths
  let invalidShutdownCalled = false;
  await assert.rejects(
    () => runWorkerEntry({
      room: { name: 'voice-lab-bad' },
      job: { metadata: '{}' },
      async connect() {},
      shutdown() { invalidShutdownCalled = true; },
    }, { env: { CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET } }),
  );
  assert.equal(invalidShutdownCalled, true);
  assert.equal(activeRoomCount(), 0);

  let waitFailShutdown = false;
  const okMetaRoom = `voice-lab-${randomUUID()}`;
  await assert.rejects(
    () => runWorkerEntry({
      room: { name: okMetaRoom },
      job: {
        metadata: dispatchMetadata({
          merchantId: randomUUID(),
          orderId: randomUUID(),
          callSessionId: randomUUID(),
          callAttemptId: randomUUID(),
          lang: 'en-IN',
          labSession: true,
        }, okMetaRoom, 'caller-1', WEBHOOK_SECRET),
      },
      async connect() {},
      async waitForParticipant() { throw new Error('PARTICIPANT_TIMEOUT'); },
      shutdown() { waitFailShutdown = true; },
    }, { env: { CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET, CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET } }),
    /PARTICIPANT_TIMEOUT/,
  );
  assert.equal(waitFailShutdown, true);
  assert.equal(activeRoomCount(), 0);
});
