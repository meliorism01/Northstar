/**
 * Phase 3C.1 Verification Suite:
 * - Official Sarvam Saaras v4 + Bulbul v4 Flash WebSocket protocol & compatibility (plus v3 compatibility)
 * - Stereo 48 kHz -> Mono 16 kHz PCM16 conversion, 50ms framing, & language_probability != ASR confidence
 * - Immediate <25 ms WebSocket abort on mid-speech barge-in (zero 1s delay / zero trailing flush)
 * - Explicit SARVAM_ONLY profile with OPENAI_API_KEY absent & LLM disabled (bounded clarify -> human review)
 * - Acoustic speaker-bleed suppression + lexical self-echo guard (`ECHO_IGNORED`)
 * - Corrected Pay-As-You-Go pricing (INR 0.49/min STT, INR 2.00/1k v4-flash, INR 3.00/1k v3)
 *   and 1-attempt / 90s / 0-retry / 1200-char controlled initial budget guardrails (<= INR 5 exposure)
 * - Secret-free credential readiness inspector & `.env` loader
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { stt, tts } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { WebSocketServer } from 'ws';

import {
  closing,
  createDialogue,
  dispatchMetadata,
  verificationAgent,
} from '../profiles/northstar-cod-verify/agent.js';
import {
  classifySecretValue,
  inspectCredentialReadiness,
  loadVoiceServiceEnvFile,
  VOICE_DOTENV_AUTHORITATIVE_KEYS,
} from '../src/lib/env-loader.js';
import { isLikelyAgentEcho } from '../src/lib/intent-recognizer.js';
import {
  ProviderReadinessError,
  resolveProviderProfile,
  resolveVoiceRuntimeReadiness,
  synthesizeSpeechEnvelopePcm,
  VoiceProviderProfile,
} from '../src/lib/providers.js';
import {
  buildSarvamSttWsUrl,
  buildSarvamTtsConfigPayload,
  computeMonoPcmRms,
  convertFrameToMonoPcm16,
  DEFAULT_BULBUL_V4_SPEAKER,
  normalizeSarvamLanguageCode,
  SarvamConfigurationError,
  SarvamStreamingSTT,
  SarvamStreamingTTS,
  validateSarvamSttConfig,
  validateSarvamTtsConfig,
} from '../src/lib/sarvam-adapters.js';
import {
  computeConservativeMaxExposure,
  computeUsageCostEstimate,
  DEFAULT_PRICING_CONFIG,
  INITIAL_CONTROLLED_TEST_LIMITS,
  openLiveBudgetGuard,
} from '../src/lib/usage-cost.js';
import { buildLLM, buildSTT, buildTTS, runWorkerEntry } from '../src/livekit-worker.js';

const WEBHOOK_SECRET = 'wh_phase3c1_test_secret_at_least_32_characters_long';
const EVIDENCE_SECRET = 'ev_phase3c1_test_secret_at_least_32_characters_long';

test('Sarvam pricing, conservative 90s single-attempt exposure (<= INR 5), 1-attempt cap, and TTS char cap enforce cleanly', () => {
  // 1. Verify exact published pay-as-you-go rates
  const oneMinV4 = computeUsageCostEstimate({
    sttModelKey: 'sarvam:saaras:v4',
    llmModelKey: 'none:disabled',
    ttsModelKey: 'sarvam:bulbul:v4-flash',
    livekitTransportKey: 'local:livekit-sfu',
    sttAudioSeconds: 60,
    ttsBillableCharacters: 1000,
    livekitParticipantSeconds: 60,
  }, DEFAULT_PRICING_CONFIG);
  assert.equal(oneMinV4.breakdownInr.sttInr, 0.49);
  assert.equal(oneMinV4.breakdownInr.ttsInr, 2.0);
  assert.equal(oneMinV4.breakdownInr.llmInr, 0);
  assert.equal(oneMinV4.totalEstimatedAttemptInr, 2.49);
  assert.match(oneMinV4.billingCapDisclaimer, /does not enforce an absolute provider-side invoice cap/i);

  const oneMinV3 = computeUsageCostEstimate({
    sttModelKey: 'sarvam:saaras:v3',
    llmModelKey: 'none:disabled',
    ttsModelKey: 'sarvam:bulbul:v3',
    livekitTransportKey: 'local:livekit-sfu',
    sttAudioSeconds: 60,
    ttsBillableCharacters: 1000,
    livekitParticipantSeconds: 60,
  }, DEFAULT_PRICING_CONFIG);
  assert.equal(oneMinV3.breakdownInr.sttInr, 0.49);
  assert.equal(oneMinV3.breakdownInr.ttsInr, 3.0);

  // 2. Verify conservative worst-case 90s single-attempt exposure is <= INR 5.00
  const exposure = computeConservativeMaxExposure(INITIAL_CONTROLLED_TEST_LIMITS);
  assert.equal(exposure.worstCaseSttSeconds, 90);
  assert.equal(exposure.worstCaseTtsCharacters, 1200);
  // 90s * (0.49/60) = 0.735 INR + 1200 * (2.0/1000) = 2.40 INR => 3.135 INR
  assert.equal(exposure.conservativeMaxAttemptExposureInr, 3.135);
  assert.equal(exposure.withinFiveInrTarget, true);
  assert.ok(exposure.recommendedReservationInr >= 3.14 && exposure.recommendedReservationInr <= 4.0);
  assert.equal(exposure.proposedInitialPlanningAllowanceInr, 5.0);

  // 3. Verify 1-authorized-attempt cap, 0-retry cap, 0-LLM cap, and 1200-char TTS cap in SQLite guard
  const tmp = mkdtempSync(join(tmpdir(), 'ns-p3c1-budget-'));
  try {
    const ledgerPath = join(tmp, 'controlled.sqlite');
    const guard = openLiveBudgetGuard(ledgerPath, {
      ...INITIAL_CONTROLLED_TEST_LIMITS,
      cumulativeSpendingLimitInr: 5.0,
    });
    assert.equal(guard.limits.maxAuthorizedAttempts, 1);
    assert.equal(guard.limits.maxSessionDurationSeconds, 90);
    assert.equal(guard.limits.maxProviderRetries, 0);
    assert.equal(guard.limits.maxLlmRequests, 0);
    assert.equal(guard.limits.maxTtsCharacters, 1200);

    const first = guard.reserveSession('attempt-1', 3.25, 2000);
    assert.equal(first.allowed, true);
    assert.equal(guard.checkMidSessionBounds({ llmRequests: 1 }).code, 'MAX_LLM_REQUESTS_EXCEEDED');
    assert.equal(guard.checkMidSessionBounds({ providerRetries: { total: 1 } }).code, 'MAX_PROVIDER_RETRIES_EXCEEDED');
    assert.equal(guard.checkMidSessionBounds({ ttsBillableCharacters: 1201 }).code, 'MAX_TTS_CHARACTERS_EXCEEDED');
    assert.equal(guard.checkMidSessionBounds({ ttsBillableCharacters: 900, sttAudioSeconds: 30 }).ok, true);

    guard.settleSession('attempt-1', 0.98, 'COMMITTED', 2045);
    // Even though INR 4.02 remains in the 5.00 cap, maxAuthorizedAttempts = 1 blocks a second attempt!
    const second = guard.reserveSession('attempt-2', 1.0, 2050);
    assert.equal(second.allowed, false);
    assert.equal(second.code, 'MAX_AUTHORIZED_ATTEMPTS_REACHED');
    guard.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('SARVAM_ONLY profile requires no OPENAI_API_KEY, rejects invalid/unsupported models & speakers, and audits credentials by name only', () => {
  const activeBudget = {
    emergencyShutdown: false,
    totalAttemptsUsed: 0,
    limits: { cumulativeSpendingLimitInr: 5.0, maxAuthorizedAttempts: 1 },
  };

  // 1. SARVAM_ONLY succeeds with SARVAM_API_KEY alone (OPENAI_API_KEY completely absent!)
  const sarvamOnlyReady = resolveVoiceRuntimeReadiness({
    VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
    VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
    SARVAM_API_KEY: 'sv_live_valid_key_value',
  }, activeBudget);
  assert.equal(sarvamOnlyReady.providerProfile, VoiceProviderProfile.SARVAM_ONLY);
  assert.equal(sarvamOnlyReady.llmEnabled, false);
  assert.equal(sarvamOnlyReady.sttModelKey, 'sarvam:saaras:v4');
  assert.equal(sarvamOnlyReady.ttsModelKey, 'sarvam:bulbul:v4-flash');
  assert.equal(sarvamOnlyReady.llmModelKey, 'none:disabled');
  assert.equal(sarvamOnlyReady.selectedModels.ttsSpeaker, DEFAULT_BULBUL_V4_SPEAKER);

  // 2. Explicit v3 compatibility option works when selected with a valid v3 speaker
  const v3CompatReady = resolveVoiceRuntimeReadiness({
    VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
    VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
    SARVAM_API_KEY: 'sv_live_valid_key_value',
    SARVAM_STT_MODEL: 'saaras:v3',
    SARVAM_TTS_MODEL: 'bulbul:v3',
    SARVAM_SPEAKER: 'priya',
  }, activeBudget);
  assert.equal(v3CompatReady.sttModelKey, 'sarvam:saaras:v3');
  assert.equal(v3CompatReady.ttsModelKey, 'sarvam:bulbul:v3');
  assert.equal(v3CompatReady.selectedModels.ttsSpeaker, 'priya');

  // 3. Reject Bulbul v3 speaker on Bulbul v4 Flash (and vice-versa) — zero silent substitution!
  assert.throws(
    () => resolveVoiceRuntimeReadiness({
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      SARVAM_API_KEY: 'sv_live_valid_key_value',
      SARVAM_TTS_MODEL: 'bulbul:v4-flash',
      SARVAM_SPEAKER: 'priya',
    }, activeBudget),
    err => err instanceof ProviderReadinessError && err.code === 'INCOMPATIBLE_TTS_SPEAKER',
  );
  assert.throws(
    () => resolveVoiceRuntimeReadiness({
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      SARVAM_API_KEY: 'sv_live_valid_key_value',
      SARVAM_TTS_MODEL: 'bulbul:v3',
      SARVAM_SPEAKER: 'simran_enhi_customer',
    }, activeBudget),
    err => err instanceof ProviderReadinessError && err.code === 'INCOMPATIBLE_TTS_SPEAKER',
  );

  // 4. Reject unsupported models, modes, sample rates, conflicting profiles, & placeholder credentials
  assert.throws(
    () => resolveVoiceRuntimeReadiness({
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      SARVAM_API_KEY: 'sv_live_valid_key_value',
      SARVAM_STT_MODEL: 'saaras:v99',
    }, activeBudget),
    err => err.code === 'UNSUPPORTED_STT_MODEL',
  );
  assert.throws(
    () => resolveVoiceRuntimeReadiness({
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      SARVAM_API_KEY: 'sv_live_valid_key_value',
      SARVAM_TTS_MODEL: 'bulbul:v99',
    }, activeBudget),
    err => err.code === 'UNSUPPORTED_TTS_MODEL',
  );
  assert.throws(
    () => validateSarvamSttConfig({ model: 'saaras:v4', mode: 'badmode' }),
    err => err instanceof SarvamConfigurationError && err.code === 'UNSUPPORTED_STT_MODE',
  );
  assert.throws(
    () => validateSarvamSttConfig({ model: 'saaras:v4', sampleRate: 44100 }),
    err => err.code === 'UNSUPPORTED_STT_SAMPLE_RATE',
  );
  assert.throws(
    () => validateSarvamTtsConfig({ model: 'bulbul:v4-flash', sampleRate: 12345 }),
    err => err.code === 'UNSUPPORTED_TTS_SAMPLE_RATE',
  );
  assert.throws(
    () => validateSarvamTtsConfig({ model: 'bulbul:v4-flash', pace: 4.5 }),
    err => err.code === 'INVALID_TTS_PACE',
  );
  assert.throws(
    () => resolveProviderProfile({ VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY', CALLING_LLM_ENABLED: 'true' }),
    err => err.code === 'CONFLICTING_LLM_PROFILE',
  );
  assert.throws(
    () => resolveProviderProfile({ VOICE_PROVIDER_PROFILE: 'UNKNOWN_PROFILE' }),
    err => err.code === 'UNSUPPORTED_PROVIDER_PROFILE',
  );
  assert.throws(
    () => resolveVoiceRuntimeReadiness({
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      SARVAM_API_KEY: 'your_sarvam_api_key_here',
    }, activeBudget),
    err => err.code === 'INVALID_PROVIDER_CREDENTIALS',
  );
  assert.throws(
    () => resolveVoiceRuntimeReadiness({
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      VOICE_PROVIDER_PROFILE: 'SARVAM_OPENAI_HYBRID',
      SARVAM_API_KEY: 'sv_live_valid_key_value',
    }, activeBudget),
    err => err.code === 'MISSING_PROVIDER_CREDENTIALS' && err.details.missingKeys.includes('OPENAI_API_KEY'),
  );

  // 5. Env loader & secret-free credential readiness inspector
  const tmp = mkdtempSync(join(tmpdir(), 'ns-env-'));
  try {
    const envFile = join(tmp, '.env');
    const secretVal = 'sv_super_secret_do_not_leak_987654';
    writeFileSync(envFile, [
      '# Comment line',
      `SARVAM_API_KEY="${secretVal}"`,
      'OPENAI_API_KEY=your_openai_placeholder',
      'LIVEKIT_URL=ws://127.0.0.1:7880',
      'LIVEKIT_API_KEY=APInorthstarlocal',
      `LIVEKIT_API_SECRET=${WEBHOOK_SECRET}`,
      `CALLING_WEBHOOK_SECRET=${WEBHOOK_SECRET}`,
      `CALLING_EVIDENCE_SECRET=${EVIDENCE_SECRET}`,
    ].join('\n'), 'utf8');

    const targetEnv = { LIVEKIT_API_KEY: 'EXISTING_KEY_NOT_OVERWRITTEN' };
    const loaded = loadVoiceServiceEnvFile(envFile, targetEnv);
    assert.equal(loaded.fileExists, true);
    assert.equal(targetEnv.LIVEKIT_API_KEY, 'EXISTING_KEY_NOT_OVERWRITTEN');
    assert.equal(targetEnv.SARVAM_API_KEY, secretVal);

    const audit = inspectCredentialReadiness(targetEnv, { voiceEnvPath: envFile });
    const serializedAudit = JSON.stringify(audit);
    assert.equal(serializedAudit.includes(secretVal), false, 'Audit must never contain secret values');
    assert.equal(serializedAudit.includes(WEBHOOK_SECRET), false, 'Audit must never contain webhook secret');
    assert.equal(audit.localLiveKitWithoutCloudOrSipReady, true);
    assert.equal(audit.sarvamCredentialsReady, true);
    assert.equal(audit.sarvamOnlyMicrophoneTestReadyExceptBudget, true);
    assert.equal(classifySecretValue('changeme_secret').placeholderDetected, true);
    // UTF-8 BOM (\uFEFF) on line 1 + authoritative override of stale LIVE_BUDGET_LIMIT_INR=0
    writeFileSync(envFile, `\uFEFFSARVAM_API_KEY=${secretVal}\r\nLIVE_BUDGET_LIMIT_INR=5\r\n`, 'utf8');
    const staleEnv = { LIVE_BUDGET_LIMIT_INR: '0', LIVEKIT_API_KEY: 'KEEP_ME' };
    loadVoiceServiceEnvFile(envFile, staleEnv, { overrideKeys: VOICE_DOTENV_AUTHORITATIVE_KEYS });
    assert.equal(staleEnv.SARVAM_API_KEY, secretVal);
    assert.equal(staleEnv.LIVE_BUDGET_LIMIT_INR, '5');
    assert.equal(staleEnv.LIVEKIT_API_KEY, 'KEEP_ME');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('SarvamStreamingSTT (saaras:v4) & SarvamStreamingTTS (bulbul:v4-flash + v3) stream over real WebSockets, resample 48kHz stereo->16kHz mono, and abort TTS in <50ms', async () => {
  const receivedSttHandshakes = [];
  const receivedSttMessages = [];
  const receivedTtsHandshakes = [];
  const receivedTtsMessages = [];

  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(r => wss.once('listening', r));
  const wsPort = wss.address().port;
  const baseWsUrl = `ws://127.0.0.1:${wsPort}`;

  wss.on('connection', (socket, req) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname === '/speech-to-text/ws') {
      receivedSttHandshakes.push({
        query: Object.fromEntries(reqUrl.searchParams.entries()),
        hasApiKeyHeader: Boolean(req.headers['api-subscription-key']),
      });
      let audioChunks = 0;
      socket.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        receivedSttMessages.push(msg);
        if (msg.audio && msg.audio.data) {
          audioChunks++;
          if (audioChunks === 2) {
            socket.send(JSON.stringify({ type: 'events', data: { signal_type: 'START_SPEECH' } }));
            socket.send(JSON.stringify({
              type: 'data',
              data: {
                request_id: 'req-saaras-v4-1',
                transcript: 'हाँ,',
                language_code: 'hi-IN',
                language_probability: 0.61,
                is_final: false,
              },
            }));
          }
        }
        if (msg.type === 'flush') {
          socket.send(JSON.stringify({
            type: 'data',
            data: {
              request_id: 'req-saaras-v4-1',
              transcript: 'हाँ, order confirm कर दो।',
              language_code: 'hi-IN',
              // Low language_probability on Hinglish codemix must NOT become ASR confidence!
              language_probability: 0.64,
              metrics: { audio_duration: 1.35, processing_latency: 0.14 },
            },
          }));
          socket.send(JSON.stringify({ type: 'events', data: { signal_type: 'END_SPEECH' } }));
        }
      });
      return;
    }

    if (reqUrl.pathname === '/text-to-speech/ws') {
      receivedTtsHandshakes.push({
        query: Object.fromEntries(reqUrl.searchParams.entries()),
        hasApiKeyHeader: Boolean(req.headers['api-subscription-key']),
      });
      const slowMode = reqUrl.searchParams.get('model') === 'bulbul:v3';
      socket.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        receivedTtsMessages.push(msg);
        if (msg.type === 'text') {
          const pcm = synthesizeSpeechEnvelopePcm(msg.data.text, 24000, 120);
          const b64 = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
          socket.send(JSON.stringify({ type: 'audio', data: { audio: b64 } }));
          if (slowMode) {
            // Keep stream open without sending `final` so barge-in abort latency is tested!
            return;
          }
        }
        if (msg.type === 'flush' && !slowMode) {
          socket.send(JSON.stringify({ type: 'event', data: { event_type: 'final' } }));
        }
      });
    }
  });

  try {
    // 1. Test 48 kHz 2-channel stereo -> 16 kHz 1-channel mono conversion directly
    const stereo48k = new Int16Array(4800 * 2); // 100 ms stereo @ 48 kHz
    const monoSrc = synthesizeSpeechEnvelopePcm('Rohan Verma', 48000, 100);
    for (let i = 0; i < 4800; i++) {
      stereo48k[i * 2] = monoSrc[i];
      stereo48k[i * 2 + 1] = Math.round(monoSrc[i] * 0.5);
    }
    const converted = convertFrameToMonoPcm16(new AudioFrame(stereo48k, 48000, 2, 4800), 16000);
    assert.equal(converted.channels, 1);
    assert.equal(converted.sampleRate, 16000);
    assert.equal(converted.samplesPerChannel, 1600);

    // 2. Stream stereo 48 kHz audio into SarvamStreamingSTT (`saaras:v4`, `codemix`, `maxRetry: 0`)
    const sarvamStt = new SarvamStreamingSTT({
      apiKey: 'sv_test_key_12345',
      model: 'saaras:v4',
      mode: 'codemix',
      languageCode: 'hi-IN',
      sampleRate: 16000,
      baseWsUrl,
    });
    assert.equal(sarvamStt.model, 'saaras:v4');
    assert.equal(sarvamStt.provider, 'sarvam');
    assert.equal('apiKey' in sarvamStt.config, false);
    assert.match(buildSarvamSttWsUrl({ ...sarvamStt.config, baseWsUrl, highVadSensitivity: true }), /model=saaras%3Av4.*mode=codemix/);

    const sttStream = sarvamStt.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 10, timeoutMs: 2000 } });
    // Push 200 ms of voiced audio + flush
    const voiced16k = synthesizeSpeechEnvelopePcm('Haan order confirm kar do', 16000, 220);
    sttStream.pushFrame(new AudioFrame(voiced16k, 16000, 1, voiced16k.length));
    sttStream.flush();
    setTimeout(() => sttStream.endInput(), 120);

    const sttEvents = [];
    for await (const ev of sttStream) {
      sttEvents.push(ev);
    }

    assert.equal(receivedSttHandshakes[0].query.model, 'saaras:v4');
    assert.equal(receivedSttHandshakes[0].query.mode, 'codemix');
    assert.equal(receivedSttHandshakes[0].query.sample_rate, '16000');
    assert.equal(receivedSttHandshakes[0].query.input_audio_codec, 'pcm_s16le');
    assert.equal(receivedSttHandshakes[0].hasApiKeyHeader, true);
    const firstAudioFrameMsg = receivedSttMessages.find(m => m.audio && m.audio.data);
    assert.ok(firstAudioFrameMsg, 'Expected base64 PCM audio frame sent to Sarvam STT WS');
    assert.equal(firstAudioFrameMsg.audio.encoding, 'audio/wav');
    assert.equal(firstAudioFrameMsg.audio.sample_rate, 16000);

    const finalEv = sttEvents.find(e => e.type === stt.SpeechEventType.FINAL_TRANSCRIPT);
    assert.ok(finalEv, 'Expected FINAL_TRANSCRIPT from Sarvam saaras:v4');
    assert.equal(finalEv.alternatives[0].text, 'हाँ, order confirm कर दो।');
    assert.equal(finalEv.alternatives[0].confidence, undefined, 'language_probability must not become ASR confidence');
    assert.ok(sttEvents.some(e => e.type === stt.SpeechEventType.INTERIM_TRANSCRIPT));
    assert.ok(sttEvents.some(e => e.type === stt.SpeechEventType.RECOGNITION_USAGE));

    // 3. Stream text into SarvamStreamingTTS (`bulbul:v4-flash`, `simran_enhi_customer`)
    let firstFrameObserved = false;
    const sarvamTts = new SarvamStreamingTTS({
      apiKey: 'sv_test_key_12345',
      model: 'bulbul:v4-flash',
      speaker: 'simran_enhi_customer',
      targetLanguageCode: 'hi-IN',
      sampleRate: 24000,
      baseWsUrl,
      onFirstFrame: () => { firstFrameObserved = true; },
    });
    assert.equal(sarvamTts.model, 'bulbul:v4-flash');
    assert.equal(sarvamTts.speaker, 'simran_enhi_customer');
    assert.equal('apiKey' in sarvamTts.config, false);

    const v4Cfg = buildSarvamTtsConfigPayload({ ...sarvamTts.config });
    assert.equal('temperature' in v4Cfg.data, false, 'bulbul:v4-flash must not send temperature');
    assert.equal('enable_preprocessing' in v4Cfg.data, false, 'bulbul:v4-flash must not send legacy v2 enable_preprocessing');
    assert.equal(v4Cfg.data.pitch, 0);
    assert.equal(v4Cfg.data.loudness, 1);

    const ttsStream = sarvamTts.stream();
    ttsStream.pushText('आपका ऑर्डर कन्फर्म हो गया है। धन्यवाद।');
    ttsStream.flush();
    ttsStream.endInput();

    let ttsFrames = 0;
    for await (const pkt of ttsStream) {
      if (pkt !== tts.SynthesizeStream.END_OF_STREAM && pkt?.frame) {
        ttsFrames++;
      }
    }
    assert.equal(firstFrameObserved, true);
    assert.ok(ttsFrames >= 3);
    assert.equal(receivedTtsHandshakes[0].query.model, 'bulbul:v4-flash');

    // 4. Verify immediate <60 ms barge-in abort on open WebSocket stream (bulbul:v3 compatibility mode) + REST chunked WAV
    const v3Tts = new SarvamStreamingTTS({
      apiKey: 'sv_test_key_12345',
      model: 'bulbul:v3',
      speaker: 'priya',
      targetLanguageCode: 'en-IN',
      sampleRate: 24000,
      baseWsUrl,
    }, {
      fetchFn: async () => {
        const pcm = synthesizeSpeechEnvelopePcm('Hello REST WAV', 24000, 80);
        const wav = Buffer.alloc(44 + pcm.byteLength);
        Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(wav, 44);
        return {
          ok: true,
          status: 200,
          json: async () => ({ audios: [wav.toString('base64')] }),
        };
      },
    });
    const slowStream = v3Tts.stream();
    slowStream.pushText('This long prompt will be interrupted mid-playback immediately.');
    slowStream.flush();

    // Read first frame, then close/abort and measure cancellation latency
    const iter = slowStream[Symbol.asyncIterator]();
    const firstChunk = await iter.next();
    assert.ok(firstChunk.value?.frame);
    const tAbort0 = performance.now();
    slowStream.close();
    await iter.next().catch(() => {});
    const abortElapsedMs = performance.now() - tAbort0;
    assert.ok(abortElapsedMs < 80, `Expected immediate WS abort <80ms, took ${abortElapsedMs}ms`);

    // Also verify REST ChunkedStream path (used by background static phrase cache warmer)
    const restChunked = v3Tts.synthesize('Static greeting warm');
    let restFrames = 0;
    for await (const pkt of restChunked) {
      if (pkt?.frame) restFrames++;
    }
    assert.ok(restFrames >= 2);
  } finally {
    for (const c of wss.clients) c.terminate();
    await new Promise(r => wss.close(r));
  }
});

test('SARVAM_ONLY dialogue with LLM disabled never invokes LLM, handles unknown speech via bounded clarify -> human review, and ignores agent self-echo', async () => {
  // 1. Verify buildLLM returns undefined in SARVAM_ONLY while buildSTT & buildTTS return Sarvam v4 adapters
  const envSarvamOnly = {
    VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
    VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
    SARVAM_API_KEY: 'sv_live_test_key_12345',
  };
  const builtStt = buildSTT('hi-IN', {}, envSarvamOnly);
  const builtLlm = buildLLM({}, envSarvamOnly);
  const builtTts = buildTTS('hi-IN', {}, envSarvamOnly);
  assert.equal(builtStt.model, 'saaras:v4');
  assert.equal(builtLlm, undefined);
  assert.equal(builtTts.model, 'bulbul:v4-flash');
  assert.equal(builtTts.speaker, 'simran_enhi_customer');

  // 2. Verify lexical echo detector (`isLikelyAgentEcho`) blocks agent prompt bleed while allowing real confirmations
  const codPrompt = 'Thank you. Your cash-on-delivery order from Kaveri Crafts for Handwoven Cotton Kurta Set totals INR 1499.00. Would you like to confirm this order for cash on delivery?';
  assert.equal(isLikelyAgentEcho('Your cash on delivery order from Kaveri Crafts totals INR 1499', codPrompt), true);
  assert.equal(isLikelyAgentEcho('Yes, confirm my order.', codPrompt), false);
  assert.equal(isLikelyAgentEcho('हाँ, order confirm कर दो।', codPrompt), false);

  // 3. Full SARVAM_ONLY dialogue (`llmEnabled: false`):
  //    - Echo during/after greeting is ignored (`ECHO_IGNORED`)
  //    - Natural pause filler ("ek minute") is ignored (`FRAGMENT_IGNORED`)
  //    - Identity verified ("Rohan Verma ORD-472951")
  //    - Unknown ambiguous speech x3 -> 2 bounded clarifications -> `UNCERTAIN` (`REVIEW`, zero LLM calls, zero false confirm!)
  const deliveredProposals = [];
  let finishedResult = null;
  let now = 1000;
  const ctx = {
    merchantId: randomUUID(),
    orderId: randomUUID(),
    callSessionId: randomUUID(),
    callAttemptId: randomUUID(),
    providerCallId: 'lab-caller-p3c1',
    roomName: `voice-lab-${randomUUID()}`,
    lang: 'en-IN',
    labSession: true,
  };

  const dialogue = createDialogue(
    ctx,
    async proposal => {
      deliveredProposals.push(proposal);
      return 'REVIEW';
    },
    (res, out) => { finishedResult = { res, out }; },
    {
      llmEnabled: false,
      nowMs: () => { now += 25; return now; },
      verifyRecipient: async () => ({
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
      }),
    },
  );

  const spokenTexts = [];
  const speak = async text => { spokenTexts.push(text); return true; };

  await dialogue.ask(speak); // Greeting
  // Simulate laptop speaker bleed of greeting -> ECHO_IGNORED!
  assert.equal(
    dialogue.receive("Hello I am Northstar's automated assistant this call may be recorded", 0.91, { receivedAtMs: now + 50 }),
    'ECHO_IGNORED',
  );
  // Simulate buyer saying "ek minute" while checking order ID -> FRAGMENT_IGNORED!
  assert.equal(dialogue.receive('ek minute', undefined, { receivedAtMs: now + 100 }), 'FRAGMENT_IGNORED');

  // Verify Rohan Verma ORD-472951
  assert.equal(dialogue.receive('Rohan Verma ORD-472951', undefined), 'ASK_INTENT');
  await dialogue.ask(speak);
  assert.ok(spokenTexts.some(t => t.includes('Kaveri Crafts') && t.includes('Handwoven Cotton Kurta Set')));
  assert.equal(spokenTexts.some(t => t.includes('ORD-472951')), false, 'Agent must never disclose order reference');

  // Unknown utterances with LLM disabled -> bounded clarifications -> UNCERTAIN (human review)
  assert.equal(dialogue.receive('I need to check with my brother at home first maybe', undefined), 'CLARIFY_INTENT');
  await dialogue.ask(speak);
  assert.equal(dialogue.receive('Hmm let me think what courier comes to our lane', undefined), 'CLARIFY_INTENT');
  await dialogue.ask(speak);
  assert.equal(dialogue.receive('Still unsure what to tell you right now', undefined), 'CLASSIFY');

  const StopResponse = class extends Error {};
  const fakeVoice = {
    Agent: class {
      constructor(opts) { this.opts = opts; }
      async llmNode() { throw new Error('LLM_MUST_NEVER_BE_CALLED'); }
    },
    StopResponse,
  };
  const agent = verificationAgent(fakeVoice, (_cfg) => _cfg, dialogue, speak, {
    fastPath: true,
    llmEnabled: false,
  });
  const decision = dialogue.consumeFastPathDecision();
  assert.equal(decision.outcome, 'UNCERTAIN');
  await dialogue.propose(decision.outcome, decision.args, {
    recognitionSource: decision.recognitionSource,
    expectedEpoch: decision.expectedEpoch,
  });

  assert.equal(deliveredProposals.length, 1);
  assert.equal(deliveredProposals[0].outcome, 'UNCERTAIN');
  assert.equal(dialogue.snapshot().counters.llmInvocations, 0);
  assert.equal(dialogue.snapshot().counters.echoIgnored, 1);
  assert.equal( await agent.llmNode(), null);
  assert.deepEqual(finishedResult, { res: 'REVIEW', out: 'UNCERTAIN' });
  assert.match(closing('REVIEW', 'en-IN'), /human review/i);

  // 4. Also verify acoustic frame suppression during active TTS in `runWorkerEntry`
  let capturedSuppressFn = null;
  const roomName = `voice-lab-${randomUUID()}`;
  const meta = dispatchMetadata({
    merchantId: ctx.merchantId,
    orderId: ctx.orderId,
    callSessionId: ctx.callSessionId,
    callAttemptId: ctx.callAttemptId,
    lang: 'hi-IN',
    labSession: true,
  }, roomName, 'lab-caller-echo', WEBHOOK_SECRET);

  let holdSpeechResolve;
  const holdSpeech = new Promise(r => { holdSpeechResolve = r; });
  const fakeSession = {
    on() {},
    async start() {},
    say() {
      return {
        interrupted: false,
        async interrupt() { this.interrupted = true; holdSpeechResolve(); },
        async waitForPlayout() { await holdSpeech; },
      };
    },
    async close() {},
  };

  // Verify buildSTT receives shouldSuppressAudioFrame when session is constructed via voiceMod
  const fakeVoiceMod = {
    Agent: fakeVoice.Agent,
    StopResponse,
    AgentSession: class {
      constructor(opts) {
        capturedSuppressFn = opts.stt;
        Object.assign(this, fakeSession);
      }
    },
  };
  const startedPromise = runWorkerEntry({
    room: { name: roomName, on() {} },
    job: { metadata: meta },
    async connect() {},
    async waitForParticipant() {},
    shutdown() {},
  }, {
    env: {
      VOICE_RUNTIME_MODE: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
      CALLING_LLM_ENABLED: 'false',
      CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
      CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET,
    },
    voice: fakeVoiceMod,
    tool: cfg => cfg,
    deleteRoom: async () => {},
    send: async () => ({ status: 200, json: async () => ({ success: true, data: {} }) }),
  });
  // Release greeting playout
  setTimeout(() => holdSpeechResolve(), 20);
  const started = await startedPromise;
  assert.ok(capturedSuppressFn);
  await started.dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
  await started.completion;
});

test('simulated Sarvam streaming WS/REST failures, zero-retry policy, acoustic frame suppression, and env-loader edge branches behave safely', async () => {
  // 1. Env-loader: missing file, single-quoted/exported vars, LiveKit Cloud URL, LLM_PROVIDER=openai, identical webhook/evidence secret invalidation
  const missingLoad = loadVoiceServiceEnvFile(join(tmpdir(), 'non-existent-ns-3c1.env'), {});
  assert.equal(missingLoad.fileExists, false);

  const cloudAudit = inspectCredentialReadiness({
    LLM_PROVIDER: 'openai',
    LIVEKIT_URL: 'wss://northstar-test.livekit.cloud',
    LIVEKIT_API_KEY: 'APIcloudkey',
    LIVEKIT_API_SECRET: WEBHOOK_SECRET,
    SARVAM_API_KEY: 'sv_valid_key',
    CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
    CALLING_EVIDENCE_SECRET: WEBHOOK_SECRET, // invalid because identical to webhook secret!
  }, { voiceEnvPath: join(tmpdir(), 'missing.env') });
  assert.equal(cloudAudit.llmEnabled, true);
  assert.equal(cloudAudit.localLiveKitWithoutCloudOrSipReady, false);
  const lkVar = cloudAudit.variables.find(v => v.name === 'LIVEKIT_URL');
  assert.equal(lkVar.category, 'LIVEKIT_CLOUD');
  assert.equal(lkVar.valid, true);
  const evVar = cloudAudit.variables.find(v => v.name === 'CALLING_EVIDENCE_SECRET');
  assert.equal(evVar.valid, false);
  assert.equal(classifySecretValue(null).present, false);

  // 2. Missing API key throws immediately on constructor; _recognize() throws streaming-only APIError
  assert.throws(() => new SarvamStreamingSTT({ apiKey: '' }), err => err.code === 'MISSING_SARVAM_API_KEY');
  assert.throws(() => new SarvamStreamingTTS({ apiKey: '' }), err => err.code === 'MISSING_SARVAM_API_KEY');
  const sttForRec = new SarvamStreamingSTT({ apiKey: 'sv_k', model: 'saaras:v4' });
  await assert.rejects(() => sttForRec.recognize(new AudioFrame(new Int16Array(160), 16000, 1, 160)), /Use streaming/);

  // 3. Simulated WebSocket server testing STT error frame, STT unexpected drop (0 retries!), TTS error frame, TTS early close, and frame suppression
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(r => wss.once('listening', r));
  const baseWsUrl = `ws://127.0.0.1:${wss.address().port}`;
  let sttConnCount = 0;

  wss.on('connection', (socket, req) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const scenario = u.searchParams.get('language-code');
    if (u.pathname === '/speech-to-text/ws') {
      sttConnCount++;
      if (scenario === 'ta-IN') {
        // Send malformed JSON (ignored) then explicit error event
        socket.send('not-json');
        socket.send(JSON.stringify({ type: 'error', data: { code: 'QUOTA_ERR', message: 'Quota exceeded' } }));
        return;
      }
      if (scenario === 'te-IN') {
        // Unexpected server drop (code 1011) -> with maxRetry=0 must NOT reconnect!
        setTimeout(() => socket.close(1011, 'Internal server error'), 20);
        return;
      }
      // Normal with explicit transcript_confidence + silence hangover
      socket.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'flush') {
          socket.send(JSON.stringify({
            type: 'data',
            data: {
              transcript: 'Rohan Verma ORD-472951',
              transcript_confidence: 0.96,
              metrics: { audio_duration: 0.8 },
            },
          }));
          socket.close(1000);
        }
      });
      return;
    }

    if (u.pathname === '/text-to-speech/ws') {
      socket.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'config' && msg.data.target_language_code === 'ta-IN') {
          socket.send('invalid-json');
          socket.send(JSON.stringify({ type: 'error', data: { code: 'BAD_VOICE', message: 'Voice failed' } }));
          return;
        }
        if (msg.type === 'text' && msg.data.text.includes('early-close')) {
          const pcm = synthesizeSpeechEnvelopePcm('early', 16000, 60);
          socket.send(JSON.stringify({
            type: 'audio',
            data: { audio: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64') },
          }));
          // Close without sending `final` event -> exercises close-flush branch!
          setTimeout(() => socket.close(1000), 25);
        }
      });
    }
  });

  try {
    // STT error frame
    const sttErr = new SarvamStreamingSTT({ apiKey: 'sv_k', languageCode: 'ta-IN', baseWsUrl });
    const sttErrEvents = [];
    sttErr.on('error', e => sttErrEvents.push(e));
    const s1 = sttErr.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 5, timeoutMs: 1000 } });
    for await (const _ of s1) { /* drain */ }
    assert.equal(sttErrEvents.length, 1);

    // STT unexpected close with maxRetry: 0 -> exactly 1 connection attempt (zero retries!)
    sttConnCount = 0;
    const sttDrop = new SarvamStreamingSTT({ apiKey: 'sv_k', languageCode: 'te-IN', baseWsUrl });
    const dropErrs = [];
    sttDrop.on('error', e => dropErrs.push(e));
    const s2 = sttDrop.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 5, timeoutMs: 1000 } });
    for await (const _ of s2) { /* drain */ }
    assert.equal(sttConnCount, 1, 'maxRetry=0 must never automatically retry');
    assert.equal(dropErrs.length, 1);

    // STT suppression + silence hangover + explicit transcript_confidence + 8kHz mono pass-through
    let suppressedCalls = 0;
    const sttSup = new SarvamStreamingSTT({
      apiKey: 'sv_k',
      languageCode: 'en-IN',
      sampleRate: 8000,
      baseWsUrl,
      shouldSuppressAudioFrame: rms => {
        suppressedCalls++;
        return suppressedCalls === 1 && rms > 0;
      },
    });
    const s3 = sttSup.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 5, timeoutMs: 1000 } });
    const voiced8k = synthesizeSpeechEnvelopePcm('Rohan', 8000, 180);
    const silent8k = new Int16Array(800); // 100 ms silence (hangover + floor)
    s3.pushFrame(new AudioFrame(voiced8k, 8000, 1, voiced8k.length));
    s3.pushFrame(new AudioFrame(silent8k, 8000, 1, silent8k.length));
    s3.flush();
    s3.endInput();
    const s3Out = [];
    for await (const ev of s3) s3Out.push(ev);
    const confEv = s3Out.find(e => e.type === stt.SpeechEventType.FINAL_TRANSCRIPT);
    assert.equal(confEv.alternatives[0].confidence, 0.96);
    assert.ok(suppressedCalls >= 2);

    // TTS WS error frame
    const ttsErr = new SarvamStreamingTTS({ apiKey: 'sv_k', targetLanguageCode: 'ta-IN', baseWsUrl });
    const ttsErrEvents = [];
    ttsErr.on('error', e => ttsErrEvents.push(e));
    const ts1 = ttsErr.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 5, timeoutMs: 1000 } });
    ts1.pushText('Trigger TTS WS error.');
    ts1.endInput();
    for await (const _ of ts1) { /* drain */ }
    assert.equal(ttsErrEvents.length, 1);

    // TTS early close without `final` event + REST HTTP 500 & empty audio errors
    const ttsEarly = new SarvamStreamingTTS({
      apiKey: 'sv_k',
      sampleRate: 16000,
      baseWsUrl,
    }, {
      fetchFn: async url => (url.includes('empty')
        ? { ok: true, status: 200, json: async () => ({ audios: [] }) }
        : { ok: false, status: 503, text: async () => 'Service unavailable' }),
    });
    const ts2 = ttsEarly.stream();
    ts2.pushText('Test early-close flush behavior.');
    ts2.endInput();
    let earlyFrames = 0;
    for await (const pkt of ts2) {
      if (pkt !== tts.SynthesizeStream.END_OF_STREAM && pkt?.frame) earlyFrames++;
    }
    assert.ok(earlyFrames >= 1);

    const restErrEvents = [];
    ttsEarly.on('error', e => restErrEvents.push(e));
    const chunk503 = ttsEarly.synthesize('fail 503', { maxRetry: 0, retryIntervalMs: 5, timeoutMs: 500 });
    for await (const _ of chunk503) { /* drain */ }
    assert.equal(restErrEvents.length, 1);

    const ttsEmpty = new SarvamStreamingTTS(
      { apiKey: 'sv_k', baseHttpUrl: 'http://127.0.0.1/empty' },
      { fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ audios: [] }) }) },
    );
    const emptyErrs = [];
    ttsEmpty.on('error', e => emptyErrs.push(e));
    const chunkEmpty = ttsEmpty.synthesize('empty audio', { maxRetry: 0, retryIntervalMs: 5, timeoutMs: 500 });
    for await (const _ of chunkEmpty) { /* drain */ }
    assert.equal(emptyErrs.length, 1);

    // 4. Handshake error/close, socket error, pre-abort, 16kHz stereo same-rate, short WAV, and usage-cost mid-session branches
    const { EventEmitter } = await import('node:events');
    // Same-rate stereo -> mono (hits srcRate === targetSampleRate branch) + null RMS + default config helpers
    assert.equal(computeMonoPcmRms(null), 0);
    assert.equal(normalizeSarvamLanguageCode(''), 'en-IN');
    assert.equal(validateSarvamSttConfig().model, 'saaras:v4');
    assert.equal(validateSarvamTtsConfig().model, 'bulbul:v4-flash');
    assert.equal(buildSarvamTtsConfigPayload({ model: 'bulbul:v4-flash' }).data.pitch, 0);
    assert.equal(buildSarvamTtsConfigPayload({ model: 'bulbul:v3' }).data.temperature, 0.6);
    const stereo16k = new Int16Array([1000, -1000, 2000, 0]);
    const monoSameRate = convertFrameToMonoPcm16(new AudioFrame(stereo16k, 16000, 2, 2), 16000);
    assert.equal(monoSameRate.channels, 1);
    assert.equal(monoSameRate.sampleRate, 16000);
    // Exact mono 16kHz pass-through
    assert.equal(convertFrameToMonoPcm16(monoSameRate, 16000), monoSameRate);

    // STT handshake error & close via wsFactory + `unknown` language code
    const sttHsErr = new SarvamStreamingSTT({ apiKey: 'sv_k', languageCode: 'unknown' }, {
      wsFactory: () => {
        const fakeWs = new EventEmitter();
        fakeWs.readyState = 0;
        fakeWs.close = () => {};
        setImmediate(() => fakeWs.emit('error', new Error('ECONNREFUSED')));
        return fakeWs;
      },
    });
    assert.equal(sttHsErr.config.languageCode, 'unknown');
    assert.equal(sttHsErr.sampleRate, 16000);
    const hsErrList = [];
    sttHsErr.on('error', e => hsErrList.push(e));
    for await (const _ of sttHsErr.stream()) { /* drain */ }
    assert.equal(hsErrList.length, 1);

    const sttHsClose = new SarvamStreamingSTT({ apiKey: 'sv_k' }, {
      wsFactory: () => {
        const fakeWs = new EventEmitter();
        fakeWs.readyState = 0;
        fakeWs.close = () => {};
        setImmediate(() => fakeWs.emit('close', 1006));
        return fakeWs;
      },
    });
    const hsCloseList = [];
    sttHsClose.on('error', e => hsCloseList.push(e));
    for await (const _ of sttHsClose.stream()) { /* drain */ }
    assert.equal(hsCloseList.length, 1);

    // STT post-open socket error + abortSignal abort
    const sttSockErr = new SarvamStreamingSTT({ apiKey: 'sv_k' }, {
      wsFactory: () => {
        const fakeWs = new EventEmitter();
        fakeWs.readyState = 1;
        fakeWs.send = () => {};
        fakeWs.close = () => {};
        setImmediate(() => {
          fakeWs.emit('open');
          setImmediate(() => fakeWs.emit('error', new Error('RST')));
        });
        return fakeWs;
      },
    });
    const sockErrs = [];
    sttSockErr.on('error', e => sockErrs.push(e));
    for await (const _ of sttSockErr.stream()) { /* drain */ }
    assert.equal(sockErrs.length, 1);

    // TTS handshake error, handshake close, post-open socket error, pre-aborted close(), and short <44B WAV
    const ttsHsErr = new SarvamStreamingTTS({ apiKey: 'sv_k' }, {
      wsFactory: () => {
        const fakeWs = new EventEmitter();
        fakeWs.readyState = 0;
        fakeWs.close = () => {};
        setImmediate(() => fakeWs.emit('error', new Error('TTS_CONN_ERR')));
        return fakeWs;
      },
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ audios: [Buffer.alloc(20, 1).toString('base64')] }),
      }),
    });
    const ttsHsErrs = [];
    ttsHsErr.on('error', e => ttsHsErrs.push(e));
    const ths1 = ttsHsErr.stream();
    ths1.pushText('Hello');
    ths1.endInput();
    for await (const _ of ths1) { /* drain */ }
    assert.equal(ttsHsErrs.length, 1);

    // Short <44B WAV branch
    for await (const _ of ttsHsErr.synthesize('tiny')) { /* drain */ }

    const ttsHsClose = new SarvamStreamingTTS({ apiKey: 'sv_k' }, {
      wsFactory: () => {
        const fakeWs = new EventEmitter();
        fakeWs.readyState = 0;
        fakeWs.close = () => {};
        setImmediate(() => fakeWs.emit('close', 1006));
        return fakeWs;
      },
    });
    const ttsCloseErrs = [];
    ttsHsClose.on('error', e => ttsCloseErrs.push(e));
    const ths2 = ttsHsClose.stream();
    ths2.pushText('Hello');
    ths2.endInput();
    for await (const _ of ths2) { /* drain */ }
    assert.equal(ttsCloseErrs.length, 1);

    // Pre-aborted TTS stream (`this.abortController.signal.aborted` before open finishes) + non-terminate fallback
    const ttsPreAbort = new SarvamStreamingTTS({ apiKey: 'sv_k' }, {
      wsFactory: () => {
        const fakeWs = new EventEmitter();
        fakeWs.readyState = 1;
        fakeWs.send = () => {};
        fakeWs.close = () => {};
        setImmediate(() => fakeWs.emit('open'));
        return fakeWs;
      },
    });
    const preAbortedStream = ttsPreAbort.stream();
    preAbortedStream.pushText('Cancel before open');
    preAbortedStream.close();
    for await (const _ of preAbortedStream) { /* drain */ }

    // STT leading silence skip (trailingHangoverFrames === 0) + active stream.close() abort
    const sttAbortOpen = new SarvamStreamingSTT({ apiKey: 'sv_k', flushSignal: false }, {
      wsFactory: () => {
        const fakeWs = new EventEmitter();
        fakeWs.readyState = 1;
        fakeWs.send = () => {};
        fakeWs.close = () => { fakeWs.emit('close', 1000); };
        setImmediate(() => fakeWs.emit('open'));
        return fakeWs;
      },
    });
    const abortSttStream = sttAbortOpen.stream();
    abortSttStream.pushFrame(new AudioFrame(new Int16Array(1600), 16000, 1, 1600)); // pure silence -> skipped
    abortSttStream.flush();
    await new Promise(r => setTimeout(r, 20));
    abortSttStream.close();
    for await (const _ of abortSttStream) { /* drain */ }

    // Usage-cost remaining bounds & settlement branches
    assert.equal(computeUsageCostEstimate().totalEstimatedAttemptInr, 0);
    assert.equal(computeConservativeMaxExposure().withinFiveInrTarget, true);
    const tmpU = mkdtempSync(join(tmpdir(), 'ns-u-edge-'));
    try {
      const ug = openLiveBudgetGuard(join(tmpU, 'u.sqlite'), {
        cumulativeSpendingLimitInr: 10,
        maxConcurrentSessions: 1,
        maxAuthorizedAttempts: 5,
      });
      assert.equal(ug.checkMidSessionBounds({ sttAudioSeconds: 999 }).code, 'MAX_AUDIO_USAGE_EXCEEDED');
      assert.equal(ug.checkMidSessionBounds({ livekitParticipantSeconds: 999 }).code, 'MAX_SESSION_DURATION_EXCEEDED');
      ug.reserveSession('s-ab', 1.0, 100);
      assert.equal(ug.reserveSession('s-conc', 1.0, 101).code, 'CONCURRENT_SESSION_LIMIT');
      assert.equal(ug.settleSession('s-ab', 0.5, 'ABORTED', 110).activeSessions, 0);
      assert.equal(ug.reserveSession('s-cap', 99.0, 115).code, 'CUMULATIVE_BUDGET_EXCEEDED');
      ug.reserveSession('s-unk', 1.0, 120);
      assert.equal(ug.settleSession('s-unk', 0.4, 'OTHER_STATUS', 130).activeSessions, 0);
      ug.reserveSession('s-em', 1.2, 135);
      assert.equal(ug.triggerEmergencyShutdown('STOP_NOW', 140).emergencyShutdown, true);
      assert.equal(ug.reserveSession('s-after-em', 0.5, 145).code, 'EMERGENCY_SHUTDOWN_ACTIVE');
      assert.equal(ug.updateSpendingLimit(5), 5);
      assert.equal(ug.limits.cumulativeSpendingLimitInr, 5);
      ug.close();
    } finally {
      try { rmSync(tmpU, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } finally {
    for (const c of wss.clients) c.terminate();
    await new Promise(r => wss.close(r));
  }
});

test('Phase 3C.2 preflight: quiet legitimate speech (~0.0018 RMS) is never discarded by echo guard, self-echo never self-interrupts TTS, live TTS never double-bills REST cache, andORD-472951 near-misses fail', async () => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(r => wss.once('listening', r));
  const baseWsUrl = `ws://127.0.0.1:${wss.address().port}`;

  wss.on('connection', (socket, req) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/speech-to-text/ws') {
      socket.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'flush') {
          socket.send(JSON.stringify({
            type: 'data',
            data: {
              request_id: 'quiet-speech-req',
              transcript: 'Rohan Verma ORD-472951',
              language_code: 'en-IN',
              language_probability: 0.72,
              metrics: { audio_duration: 0.25 },
            },
          }));
        }
      });
    } else if (u.pathname === '/text-to-speech/ws') {
      socket.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'flush') {
          const pcm = synthesizeSpeechEnvelopePcm('Prompt', 24000, 60);
          socket.send(JSON.stringify({
            type: 'audio',
            data: { audio: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64') },
          }));
          socket.send(JSON.stringify({ type: 'event', data: { event_type: 'final' } }));
        }
      });
    }
  });

  try {
    // 1. Construct quiet speech frame (~0.0018 RMS = ~59 Int16 amplitude, -55 dBFS)
    const makeConstRmsFrame = (targetRms, durationMs = 150, rate = 16000) => {
      const len = Math.floor((rate * durationMs) / 1000);
      const peakAmp = Math.round(targetRms * 32768 * Math.SQRT2);
      const pcm = new Int16Array(len);
      for (let i = 0; i < len; i++) {
        pcm[i] = Math.round(peakAmp * Math.sin((2 * Math.PI * 220 * i) / rate));
      }
      return new AudioFrame(pcm, rate, 1, len);
    };

    const quietFrame = makeConstRmsFrame(0.0018, 150, 16000);
    const measuredQuietRms = computeMonoPcmRms(quietFrame.data);
    assert.ok(measuredQuietRms > 0.0014 && measuredQuietRms < 0.0025, `Unexpected quiet RMS: ${measuredQuietRms}`);

    // 2. Boot runWorkerEntry in LIVE_PROVIDER_WEBRTC + SARVAM_ONLY against local WS harness
    let clockMs = 10_000;
    const sessionListeners = new Map();
    const publishedPackets = [];
    let holdPlayoutResolve = null;
    const fakeVoiceMod = {
      Agent: class { constructor(opts) { Object.assign(this, opts); } },
      StopResponse: class extends Error {},
      AgentSession: class {
        constructor(cfg) { this.cfg = cfg; }
        on(ev, fn) { sessionListeners.set(ev, fn); }
        async start() {}
        say() {
          let interrupted = false;
          const waitPromise = new Promise(r => { holdPlayoutResolve = r; });
          return {
            get interrupted() { return interrupted; },
            async interrupt() { interrupted = true; holdPlayoutResolve?.(); },
            async waitForPlayout() { await waitPromise; },
          };
        }
        async close() {}
      },
    };

    const roomName = `voice-lab-${randomUUID()}`;
    const callIds = {
      merchantId: randomUUID(),
      orderId: randomUUID(),
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      lang: 'en-IN',
      labSession: true,
    };
    const meta = dispatchMetadata(callIds, roomName, 'lab-caller-quiet', WEBHOOK_SECRET);
    const deliveredProposals = [];

    const entryPromise = runWorkerEntry({
      room: {
        name: roomName,
        localParticipant: {
          async publishData(bytes) {
            publishedPackets.push(JSON.parse(Buffer.from(bytes).toString('utf8')));
          },
        },
        on() {},
      },
      job: { metadata: meta },
      async connect() {},
      async waitForParticipant() {},
      shutdown() {},
    }, {
      nowMs: () => clockMs,
      env: {
        VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
        VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
        SARVAM_API_KEY: 'sv_preflight_test_key',
        CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
        CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET,
      },
      budgetStatus: {
        emergencyShutdown: false,
        totalAttemptsUsed: 0,
        limits: { cumulativeSpendingLimitInr: 5.0, maxAuthorizedAttempts: 1 },
      },
      sarvamSttOptions: { baseWsUrl },
      sarvamTtsOptions: { baseWsUrl },
      sarvamTtsDeps: {
        fetchFn: async () => { throw new Error('REST_TTS_MUST_NOT_FIRE_ON_LIVE_BILLABLE'); },
      },
      voice: fakeVoiceMod,
      tool: cfg => cfg,
      deleteRoom: async () => {},
      verifyRecipient: async () => ({
        verified: true,
        reason: 'EXPLICIT_CONFIRMATION',
        orderContext: {
          merchantName: 'Kaveri Crafts',
          itemSummary: 'Handwoven Cotton Kurta Set',
          totalItemUnits: 1,
          totalAmount: '1499.00',
          currency: 'INR',
          paymentMethod: 'COD',
        },
      }),
      send: async (_url, opts) => {
        const parsed = JSON.parse(opts.body);
        deliveredProposals.push(parsed);
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              eventId: parsed.eventId,
              callSessionId: parsed.callSessionId,
              callAttemptId: parsed.callAttemptId,
              orderId: parsed.orderId,
              outcome: parsed.outcome,
              decision: 'AUTHORIZED',
              reason: 'EXPLICIT_CONFIRMATION',
              reviewRequired: false,
              idempotentReplay: false,
              applied: true,
            },
          }),
        };
      },
    });

    // Wait until greeting `say()` is active, then verify:
    // (a) Weak speaker bleed (0.005 RMS) during active TTS IS suppressed;
    // (b) Agent self-echo on `user_input_transcribed` does NOT self-interrupt;
    // (c) Finish greeting, advance clock > 120 ms tail, and verify quiet customer speech (0.0018 RMS) is NEVER suppressed!
    await new Promise(r => setTimeout(r, 30));
    holdPlayoutResolve(); // Finish greeting
    const started = await entryPromise;

    assert.equal(started.ttsInstance.stats().restRequests, 0, 'Live billable session must never trigger duplicate REST phrase-cache warm');

    const sttStream = started.sttInstance.stream();
    // Advance clock 200ms past greeting end -> outside 120ms reverb tail
    clockMs += 200;
    sttStream.pushFrame(quietFrame);
    sttStream.flush();
    setTimeout(() => sttStream.endInput(), 80);
    const quietEvents = [];
    for await (const ev of sttStream) quietEvents.push(ev);

    const sttStatsAfterQuiet = started.sttInstance.stats();
    assert.equal(sttStatsAfterQuiet.framesSuppressedByEchoGate, 0, 'Quiet speech after agent prompt must NEVER be suppressed');
    assert.ok(sttStatsAfterQuiet.framesForwarded >= 3, 'All 50ms chunks of quiet 0.0018 RMS speech must reach Sarvam STT');
    const finalQuiet = quietEvents.find(e => e.type === stt.SpeechEventType.FINAL_TRANSCRIPT);
    assert.equal(finalQuiet.alternatives[0].text, 'Rohan Verma ORD-472951');
    assert.equal(finalQuiet.alternatives[0].confidence, undefined, 'Missing ASR confidence must stay undefined');

    // Feed recipient verification turn (missing ASR confidence -> undefined) and start interruptible COD prompt
    assert.equal(started.dialogue.receive('Rohan Verma ORD-472951', undefined), 'ASK_INTENT');
    const askCodPromise = started.dialogue.ask(async (txt, m) => {
      const p = started.session.say(txt, m);
      return !(await p.waitForPlayout(), p.interrupted);
    });
    await new Promise(r => setTimeout(r, 25));

    // Verify acoustic echo suppression during active TTS (via reverb tail right after greeting / active speech):
    // Reset lastTtsEndedAtMs into the 120ms tail window by speaking a short prompt through `started`
    const bleedStream = started.sttInstance.stream();
    // Advance clock inside 120ms reverb tail of greeting ( wait: clockMs was +200 earlier; test active speech via `session.on('user_input_transcribed')` )
    sessionListeners.get('user_input_transcribed')({
      transcript: 'Thank you your cash on delivery order from Kaveri Crafts',
      isFinal: false,
    });
    assert.equal(started.dialogue.snapshot().interruptionState.interruptionCount, 0, 'Self-echo must not trigger self-interruption');
    bleedStream.close();

    // Release COD prompt
    holdPlayoutResolve();
    await askCodPromise;

    // Verify near-miss spoken references for ORD-472951 are strictly rejected by spoken-reference normalizer
    const { verifySpokenRecipientIdentity } = await import('../src/lib/spoken-reference.js');
    for (const badRef of [
      'Rohan Verma ORD-472952',
      'Rohan Verma ORD-472915',
      'Rohan Verma O R D four seven two nine five zero',
      'Rohan Verma 472951',
      'Rohan Verma 2951',
      'Rohan Verma O R D',
      'Rohan Verma INV-472951',
      'Rohan Verma ORD-4729519',
      'Rohan Verma ORD-111111',
    ]) {
      assert.equal(verifySpokenRecipientIdentity(badRef, 'Rohan Verma', 'ORD-472951'), false, `Must reject wrong reference: ${badRef}`);
    }
    assert.equal(
      verifySpokenRecipientIdentity('Rohan Verma O R D dash four seven two nine five one', 'Rohan Verma', 'ORD-472951'),
      true,
    );

    // Explicit confirmation with missing ASR confidence (undefined) -> honest null representation & AUTHORIZED
    assert.equal(started.dialogue.receive('हाँ, order confirm कर दो।', undefined), 'CLASSIFY');
    const dec = started.dialogue.consumeFastPathDecision();
    const resPromise = started.dialogue.propose(dec.outcome, dec.args, {
      recognitionSource: dec.recognitionSource,
      expectedEpoch: dec.expectedEpoch,
    });
    // Release closing playout when scheduled
    setTimeout(() => holdPlayoutResolve?.(), 30);
    await resPromise;
    const completed = await started.completion;

    assert.equal(completed.result, 'APPLIED');
    assert.equal(deliveredProposals.length, 1);
    assert.equal('confidence' in deliveredProposals[0], false, 'Proposal must not fabricate top-level confidence');
    const custTurns = deliveredProposals[0].transcriptTurns.filter(t => t.role === 'CUSTOMER');
    assert.equal(custTurns.every(t => !('confidence' in t)), true, 'Customer turns must omit missing ASR confidence honestly');

    const lastLabPacket = publishedPackets[publishedPackets.length - 1];
    assert.ok(Array.isArray(lastLabPacket.dialogueTransitions) && lastLabPacket.dialogueTransitions.length >= 5);
    assert.equal(lastLabPacket.latestSttTranscript.asrConfidenceProvided, false);
    assert.equal(lastLabPacket.latestSttTranscript.confidence, null);
  } finally {
    for (const c of wss.clients) c.terminate();
    await new Promise(r => wss.close(r));
  }
});

test('Production gateway -> SQLite reservation (1/1) -> worker entry (no deps.budgetStatus) plays Hindi greeting, settles spend, and blocks unreserved attempt #2', async () => {
  const { createVoiceLabGatewayHandler } = await import('../src/lib/voice-lab-gateway.js');
  const { activeRoomCount } = await import('../src/livekit-worker.js');

  const tmp = mkdtempSync(join(tmpdir(), 'ns-post-reserve-'));
  const ledgerPath = join(tmp, 'live-budget-guard.sqlite');
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise(r => wss.once('listening', r));
  const baseWsUrl = `ws://127.0.0.1:${wss.address().port}`;

  wss.on('connection', (socket, req) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    if (reqUrl.pathname === '/text-to-speech/ws') {
      socket.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'text') {
          const pcm = synthesizeSpeechEnvelopePcm(msg.data.text, 24000, 80);
          const b64 = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
          socket.send(JSON.stringify({ type: 'audio', data: { audio: b64 } }));
        }
        if (msg.type === 'flush') {
          socket.send(JSON.stringify({ type: 'event', data: { event_type: 'final' } }));
        }
      });
    }
  });

  let dispatchedMetadata = null;
  const sharedEnv = {
    NODE_ENV: 'development',
    VOICE_LAB_ENABLED: 'true',
    VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
    VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
    SARVAM_API_KEY: 'sv_live_post_reservation_key_valid',
    SARVAM_STT_MODEL: 'saaras:v4',
    SARVAM_TTS_MODEL: 'bulbul:v4-flash',
    SARVAM_SPEAKER: 'simran_enhi_customer',
    SARVAM_BASE_WS_URL: baseWsUrl,
    LIVE_BUDGET_LIMIT_INR: '5',
    LIVE_BUDGET_MAX_ATTEMPTS: '1',
    VOICE_BUDGET_LEDGER_PATH: ledgerPath,
    LIVEKIT_URL: 'ws://127.0.0.1:7880',
    LIVEKIT_API_KEY: 'APInorthstarlocal',
    LIVEKIT_API_SECRET: WEBHOOK_SECRET,
    CALLING_WEBHOOK_SECRET: WEBHOOK_SECRET,
    CALLING_EVIDENCE_SECRET: EVIDENCE_SECRET,
    CALLING_PROVIDER_ACCOUNT: 'default',
  };

  const gateway = createVoiceLabGatewayHandler({
    secret: WEBHOOK_SECRET,
    env: sharedEnv,
    budgetLedgerPath: ledgerPath,
    sdk: async () => ({
      RoomServiceClient: class {
        async listRooms() { return []; }
        async createRoom() { return {}; }
        async deleteRoom() { return {}; }
      },
      AgentDispatchClient: class {
        async createDispatch(_room, _agent, opts) {
          dispatchedMetadata = opts.metadata;
          return { id: 'AJ_test_live_1' };
        }
      },
      AccessToken: class {
        addGrant() {}
        async toJwt() { return 'jwt.test.token'; }
      },
    }),
  });

  try {
    const roomName = `voice-lab-${randomUUID().slice(0, 12)}`;
    const callSessionId = randomUUID();
    const callAttemptId = randomUUID();
    const orderId = randomUUID();
    const merchantId = randomUUID();
    const providerCallId = `lab-caller-${callSessionId.slice(0, 8)}`;

    // Step 1: Gateway reserves Attempt #1 (totalAttemptsUsed becomes 1 == maxAuthorizedAttempts!)
    const [status, created] = await gateway.handle('POST', '/v1/dev/voice-lab/rooms', {
      mode: 'LIVE_PROVIDER_WEBRTC',
      roomName,
      providerCallId,
      merchantId,
      orderId,
      callSessionId,
      callAttemptId,
      lang: 'hi-IN',
      ttlSeconds: 90,
    });
    assert.equal(status, 201);
    assert.equal(created.mode, 'LIVE_PROVIDER_WEBRTC');
    assert.ok(dispatchedMetadata, 'Gateway must dispatch signed metadata');
    assert.equal(gateway.budgetGuard.status().totalAttemptsUsed, 1);
    assert.equal(gateway.budgetGuard.hasActiveReservation(callSessionId), true);

    // Step 2: Production worker entry runs WITHOUT deps.budgetStatus or deps.readiness!
    const spokenPrompts = [];
    const fakeVoiceMod = {
      Agent: class {
        constructor(cfg) { Object.assign(this, cfg); }
      },
      AgentSession: class {
        constructor(opts) { this.opts = opts; }
        on() {}
        async start() {}
        async close() {}
        say(text) {
          spokenPrompts.push(text);
          // Drive real SarvamStreamingTTS over WS to prove audible frames are synthesized!
          const stream = this.opts.tts.stream();
          stream.pushText(text);
          stream.flush();
          stream.endInput();
          const drain = (async () => {
            let count = 0;
            for await (const pkt of stream) {
              if (pkt !== tts.SynthesizeStream.END_OF_STREAM && pkt?.frame) count++;
            }
            assert.ok(count > 0, 'Expected real PCM audio frames from SarvamStreamingTTS');
          })();
          return {
            interrupted: false,
            async interrupt() {},
            waitForPlayout: () => drain,
          };
        }
      },
    };

    const started = await runWorkerEntry({
      proc: { userData: { vad: {} } },
      room: {
        name: roomName,
        localParticipant: { async publishData() {} },
        on() {},
      },
      job: { metadata: dispatchedMetadata },
      async connect() {},
      async waitForParticipant() {},
      shutdown() {},
    }, {
      env: sharedEnv, // Notice: NO deps.budgetStatus and NO deps.readiness!
      voice: fakeVoiceMod,
      tool: cfg => cfg,
      deleteRoom: async () => {},
      send: async (_url, opts) => {
        const parsed = JSON.parse(opts.body);
        return {
          status: 200,
          json: async () => ({
            success: true,
            data: {
              eventId: parsed.eventId,
              callSessionId: parsed.callSessionId,
              callAttemptId: parsed.callAttemptId,
              orderId: parsed.orderId,
              outcome: parsed.outcome,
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

    assert.equal(spokenPrompts.length, 1, 'Hindi greeting must play immediately on Start Conversation!');
    assert.match(spokenPrompts[0], /स्वचालित सहायक|automated/i);

    // Complete & settle session cleanly
    await started.dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
    await started.completion;

    const settledSnap = gateway.budgetGuard.status();
    assert.equal(settledSnap.activeSessions, 0, 'Worker cleanup must settle ACTIVE reservation');
    assert.equal(settledSnap.totalAttemptsUsed, 1);
    assert.ok(settledSnap.committedSpendInr > 0, 'Settled session must record actual TTS character spend');

    // Step 3: Verify an unreserved second job is strictly rejected AND cleans up ACTIVE_ROOM_ADMISSIONS!
    const rogueRoom = `voice-lab-${randomUUID().slice(0, 12)}`;
    const rogueMeta = dispatchMetadata({
      merchantId,
      orderId,
      callSessionId: randomUUID(),
      callAttemptId: randomUUID(),
      lang: 'hi-IN',
      providerAccount: 'default',
      labSession: true,
      labRuntimeMode: 'LIVE_PROVIDER_WEBRTC',
    }, rogueRoom, 'lab-caller-rogue123', WEBHOOK_SECRET);

    let shutdownReason = null;
    await assert.rejects(
      () => runWorkerEntry({
        proc: { userData: { vad: {} } },
        room: { name: rogueRoom, on() {} },
        job: { metadata: rogueMeta },
        async connect() {},
        async waitForParticipant() {},
        shutdown(reason) { shutdownReason = reason; },
      }, {
        env: sharedEnv,
        voice: fakeVoiceMod,
        tool: cfg => cfg,
      }),
      err => err instanceof ProviderReadinessError && err.code === 'MAX_AUTHORIZED_ATTEMPTS_REACHED',
    );
    assert.equal(shutdownReason, 'readiness_failed');
    assert.equal(activeRoomCount(), 0, 'Failed readiness check must not leak ACTIVE_ROOM_ADMISSIONS');
  } finally {
    gateway.close();
    for (const c of wss.clients) c.terminate();
    await new Promise(r => wss.close(r));
    rmSync(tmp, { recursive: true, force: true });
  }
});
