/**
 * NORTHSTAR Production LiveKit Voice Worker.
 *
 * Supports:
 * - Real LiveKit WebRTC rooms (`@livekit/agents@1.2.6` + `@livekit/rtc-node@0.13.25` + Silero ONNX VAD)
 * - Production cloud providers (Sarvam Saaras v3 STT + Bulbul v3 TTS + OpenAI gpt-4o-mini tool-only Tier-2 LLM)
 * - Provider-free real WebRTC verification (`DeterministicStreamingSTT` / `DeterministicFallbackLLM` / `DeterministicStreamingTTS`)
 * - Non-sensitive static phrase audio caching (customer/order grounded prompts are strictly excluded)
 * - Provider-neutral usage & dated cost accounting + bounded live-budget guardrails
 * - Duplicate worker process lock & duplicate room admission prevention
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_API_CONNECT_OPTIONS } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import {
  isValidLiveKitCloudUrl,
  loadVoiceServiceEnvFile,
  normalizeLiveKitHttpUrl,
  redactSensitiveText,
  VOICE_DOTENV_AUTHORITATIVE_KEYS,
} from './lib/env-loader.js';
import { openPstnPilotGuard } from './lib/telephony-config.js';
import {
  closing,
  createDialogue,
  formatTextForSpeechSynthesis,
  postOutcomeWebhook,
  postRecipientContextWebhook,
  readDispatch,
  STATIC_ALLOWED_PROMPT_TEXTS,
  verificationAgent,
} from '../profiles/northstar-cod-verify/agent.js';
import { createStaticPhraseAudioCache } from './lib/phrase-cache.js';
import {
  hasNegatedCancellation,
  isBackchannelAcknowledgement,
  isExplicitUnconditionalConfirmation,
  isLikelyAgentEcho,
} from './lib/intent-recognizer.js';
import {
  createLlmCircuitBreaker,
  createOpenAiContextualInterpreter,
  DEFAULT_OPENAI_HYBRID_MODEL,
  resolveOpenAiModelConfig,
} from './lib/openai-interpreter.js';
import {
  DeterministicFallbackLLM,
  DeterministicStreamingSTT,
  DeterministicStreamingTTS,
  resolveProviderProfile,
  resolveVoiceRuntimeReadiness,
  VoiceRuntimeMode,
} from './lib/providers.js';
import {
  DEFAULT_BULBUL_V3_SPEAKER,
  DEFAULT_BULBUL_V4_SPEAKER,
  DEFAULT_SARVAM_STT_MODEL,
  DEFAULT_SARVAM_TTS_MODEL,
  SarvamStreamingSTT,
  SarvamStreamingTTS,
} from './lib/sarvam-adapters.js';
import { createSessionTelemetry } from './lib/telemetry.js';
import {
  awaitSipSessionReadiness,
  classifySipDisconnectOrFailure,
  createSingleGreetingGate,
  detectParticipantTransport,
  isSipCallAnswered,
  SessionTransportKind,
  TELEPHONY_OUTCOMES,
} from './lib/sip-lifecycle.js';
import {
  createSessionUsageTracker,
  INITIAL_CONTROLLED_TEST_LIMITS,
  openLiveBudgetGuard,
} from './lib/usage-cost.js';

loadVoiceServiceEnvFile(undefined, process.env, { overrideKeys: VOICE_DOTENV_AUTHORITATIVE_KEYS });

const WORKER_MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const ACTIVE_ROOM_ADMISSIONS = new Set();
const SHARED_LLM_CIRCUIT_BREAKER = createLlmCircuitBreaker();

function openWorkerBudgetGuard(env) {
  const ledgerPath = env.VOICE_BUDGET_LEDGER_PATH || resolve(WORKER_MODULE_DIR, '../.data/live-budget-guard.sqlite');
  return openLiveBudgetGuard(ledgerPath, {
    campaignId: env.VOICE_CAMPAIGN_ID || null,
    lockLimits: env.VOICE_CAMPAIGN_LOCK_LIMITS === 'true',
    blockDiagnostics: env.VOICE_CAMPAIGN_BLOCK_DIAGNOSTICS === 'true',
    gstRatePct: Number(env.LIVE_BUDGET_GST_RATE_PCT ?? 0),
    maxConcurrentSessions: Number(env.LIVE_BUDGET_MAX_CONCURRENT ?? INITIAL_CONTROLLED_TEST_LIMITS.maxConcurrentSessions),
    maxAuthorizedAttempts: Number(env.LIVE_BUDGET_MAX_ATTEMPTS ?? INITIAL_CONTROLLED_TEST_LIMITS.maxAuthorizedAttempts),
    maxSessionDurationSeconds: Number(env.LIVE_BUDGET_MAX_DURATION_SEC ?? INITIAL_CONTROLLED_TEST_LIMITS.maxSessionDurationSeconds),
    maxProviderRetries: Number(env.LIVE_BUDGET_MAX_RETRIES ?? INITIAL_CONTROLLED_TEST_LIMITS.maxProviderRetries),
    maxLlmRequests: Number(env.LIVE_BUDGET_MAX_LLM_REQUESTS ?? INITIAL_CONTROLLED_TEST_LIMITS.maxLlmRequests),
    maxAudioSeconds: Number(env.LIVE_BUDGET_MAX_AUDIO_SEC ?? INITIAL_CONTROLLED_TEST_LIMITS.maxAudioSeconds),
    maxTtsCharacters: Number(env.LIVE_BUDGET_MAX_TTS_CHARS ?? INITIAL_CONTROLLED_TEST_LIMITS.maxTtsCharacters),
    defaultSessionReservationInr: Number(env.LIVE_BUDGET_SESSION_RESERVATION_INR ?? INITIAL_CONTROLLED_TEST_LIMITS.defaultSessionReservationInr),
    cumulativeSpendingLimitInr: Number(env.LIVE_BUDGET_LIMIT_INR ?? 0),
  });
}

const SHARED_PHRASE_CACHE = createStaticPhraseAudioCache({
  allowedStaticTexts: STATIC_ALLOWED_PROMPT_TEXTS,
  maxEntries: 64,
  createFrame: (pcm, sampleRate, channels, samplesPerChannel) =>
    new AudioFrame(pcm, sampleRate, channels, samplesPerChannel),
});

function validSecret(secret) {
  return typeof secret === 'string' && secret.length >= 32 && !secret.startsWith('northstar-dev-');
}

function openWorkerPilotGuard(env) {
  const pilotPath = env.CALLING_PILOT_LEDGER_PATH || resolve(WORKER_MODULE_DIR, '../.data/pstn-pilot-guard.sqlite');
  return openPstnPilotGuard(pilotPath, {
    maxAuthorizedAttempts: 1,
    maxConcurrentCalls: 1,
    maxDurationSeconds: Math.min(90, Number(env.CALLING_SIP_MAX_DURATION_SEC ?? 90)),
    defaultReservationInr: Number(env.CALLING_PILOT_RESERVATION_INR ?? 4.0),
    spendingLimitInr: Number(env.CALLING_PILOT_BUDGET_LIMIT_INR ?? 0),
  });
}

function sanitizeProviderErrorMessage(rawMessage, env = {}) {
  return redactSensitiveText(String(rawMessage || 'Unknown provider error'), env).slice(0, 280);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireWorkerProcessLock(lockPath, currentPid = process.pid, aliveCheck = isPidAlive) {
  mkdirSync(dirname(lockPath), { recursive: true });
  if (existsSync(lockPath)) {
    const existingPid = Number(readFileSync(lockPath, 'utf8').trim());
    if (existingPid && existingPid !== currentPid && aliveCheck(existingPid)) {
      throw new Error(`Duplicate LiveKit worker blocked; existing worker PID ${existingPid} holds ${lockPath}`);
    }
  }
  writeFileSync(lockPath, String(currentPid), 'utf8');
  return () => {
    try {
      if (existsSync(lockPath) && Number(readFileSync(lockPath, 'utf8').trim()) === currentPid) {
        unlinkSync(lockPath);
      }
    } catch {
      // Best-effort lockfile release
    }
  };
}

export function buildSTT(lang, plugins, env = process.env, options = {}) {
  const runtimeMode = (env.VOICE_RUNTIME_MODE || 'LIVE_PROVIDER_WEBRTC').toUpperCase();
  const explicitProvider = env.STT_PROVIDER ? env.STT_PROVIDER.toLowerCase() : null;
  if (explicitProvider === 'fake' || runtimeMode === VoiceRuntimeMode.LOCAL_WEBRTC_FAKE_PROVIDERS) {
    return new DeterministicStreamingSTT({
      language: lang || 'hi-IN',
      ...(options.fakeSttOptions || {}),
    });
  }
  const { profile } = resolveProviderProfile(env);
  const useLegacyPluginDouble = !env.VOICE_PROVIDER_PROFILE && !env.SARVAM_API_KEY && Boolean(plugins?.sarvam?.STT || plugins?.openai?.STT);
  const provider = explicitProvider || (
    useLegacyPluginDouble
      ? (lang === 'en-IN' ? 'openai' : 'sarvam')
      : (profile === 'SARVAM_ONLY' ? 'sarvam' : (lang === 'en-IN' ? 'openai' : 'sarvam'))
  );
  if (provider === 'openai') {
    const baseStt = new plugins.openai.STT({
      model: env.OPENAI_STT_MODEL || 'gpt-4o-transcribe',
      language: lang === 'hi-IN' ? 'hi' : 'en',
      detectLanguage: false,
    });
    if (options.vad && options.sttMod?.StreamAdapter) {
      return new options.sttMod.StreamAdapter(baseStt, options.vad);
    }
    return baseStt;
  }
  if (useLegacyPluginDouble && plugins?.sarvam?.STT) {
    return new plugins.sarvam.STT({
      model: env.SARVAM_STT_MODEL || DEFAULT_SARVAM_STT_MODEL,
      languageCode: lang || 'hi-IN',
      mode: env.SARVAM_STT_MODE || 'codemix',
    });
  }
  return new SarvamStreamingSTT({
    apiKey: env.SARVAM_API_KEY,
    model: env.SARVAM_STT_MODEL || DEFAULT_SARVAM_STT_MODEL,
    languageCode: lang || 'hi-IN',
    mode: env.SARVAM_STT_MODE || 'codemix',
    sampleRate: Number(env.SARVAM_STT_SAMPLE_RATE || 16000),
    ...(env.SARVAM_BASE_WS_URL ? { baseWsUrl: env.SARVAM_BASE_WS_URL } : {}),
    ...(env.SARVAM_BASE_HTTP_URL ? { baseHttpUrl: env.SARVAM_BASE_HTTP_URL } : {}),
    shouldSuppressAudioFrame: options.shouldSuppressAudioFrame || null,
    onProviderRequest: options.onProviderRequest || null,
    onProviderError: options.onProviderError || null,
    ...(options.sarvamSttOptions || {}),
  }, options.sarvamSttDeps || {});
}

export function buildLLM(plugins, env = process.env, options = {}) {
  const runtimeMode = (env.VOICE_RUNTIME_MODE || 'LIVE_PROVIDER_WEBRTC').toUpperCase();
  const explicitProvider = env.LLM_PROVIDER ? env.LLM_PROVIDER.toLowerCase() : null;
  if (explicitProvider === 'fake' || runtimeMode === VoiceRuntimeMode.LOCAL_WEBRTC_FAKE_PROVIDERS) {
    if (env.CALLING_LLM_ENABLED === 'false' || explicitProvider === 'disabled') {
      return undefined;
    }
    return new DeterministicFallbackLLM(options.fakeLlmOptions || {});
  }
  const { llmEnabled } = resolveProviderProfile(env);
  if (!llmEnabled || explicitProvider === 'disabled' || explicitProvider === 'none' || options.useStructuredContextualInterpreter) {
    return undefined;
  }
  const modelCfg = resolveOpenAiModelConfig(env);
  const instance = new plugins.openai.LLM({
    model: modelCfg.model || DEFAULT_OPENAI_HYBRID_MODEL,
    ...(modelCfg.includeTemperature ? { temperature: 0 } : {}),
    maxCompletionTokens: modelCfg.maxOutputTokens,
    store: false,
    toolChoice: 'required',
  });
  if (typeof instance.prewarm === 'function') {
    instance.prewarm();
  }
  return instance;
}

export function buildTTS(lang, plugins, env = process.env, options = {}) {
  const runtimeMode = (env.VOICE_RUNTIME_MODE || 'LIVE_PROVIDER_WEBRTC').toUpperCase();
  const provider = (env.TTS_PROVIDER || (runtimeMode === VoiceRuntimeMode.LOCAL_WEBRTC_FAKE_PROVIDERS ? 'fake' : 'sarvam')).toLowerCase();
  if (provider === 'fake' || runtimeMode === VoiceRuntimeMode.LOCAL_WEBRTC_FAKE_PROVIDERS) {
    return new DeterministicStreamingTTS({
      sampleRate: Number(env.FAKE_TTS_SAMPLE_RATE || 24000),
      framePaceMs: Number(env.FAKE_TTS_PACE_MS ?? 12),
      onFirstFrame: options.onFirstFrame || null,
    });
  }
  if (provider === 'elevenlabs' && env.ELEVENLABS_VOICE_ID) {
    return new plugins.elevenlabs.TTS({
      voiceId: env.ELEVENLABS_VOICE_ID,
      model: env.ELEVENLABS_MODEL || 'eleven_turbo_v2_5',
      language: lang,
      encoding: 'pcm_8000',
    });
  }
  const ttsModel = env.SARVAM_TTS_MODEL || DEFAULT_SARVAM_TTS_MODEL;
  const defaultSpeaker = ttsModel === 'bulbul:v3' ? DEFAULT_BULBUL_V3_SPEAKER : DEFAULT_BULBUL_V4_SPEAKER;
  if (!env.VOICE_PROVIDER_PROFILE && !env.SARVAM_API_KEY && plugins?.sarvam?.TTS) {
    return new plugins.sarvam.TTS({
      model: ttsModel,
      speaker: env.SARVAM_SPEAKER || defaultSpeaker,
      targetLanguageCode: lang || 'hi-IN',
      pace: 1.0,
      sampleRate: Number(env.SARVAM_SAMPLE_RATE || 24000),
    });
  }
  return new SarvamStreamingTTS({
    apiKey: env.SARVAM_API_KEY,
    model: ttsModel,
    speaker: env.SARVAM_SPEAKER || defaultSpeaker,
    targetLanguageCode: lang || 'hi-IN',
    pace: Number(env.SARVAM_TTS_PACE ?? 1.0),
    sampleRate: Number(env.SARVAM_SAMPLE_RATE || 24000),
    ...(env.SARVAM_BASE_WS_URL ? { baseWsUrl: env.SARVAM_BASE_WS_URL } : {}),
    ...(env.SARVAM_BASE_HTTP_URL ? { baseHttpUrl: env.SARVAM_BASE_HTTP_URL } : {}),
    onFirstFrame: options.onFirstFrame || null,
    onProviderRequest: options.onProviderRequest || null,
    onAudioGenerated: options.onAudioGenerated || null,
    onProviderError: options.onProviderError || null,
    ...(options.sarvamTtsOptions || {}),
  }, options.sarvamTtsDeps || {});
}

export function activeRoomCount() {
  return ACTIVE_ROOM_ADMISSIONS.size;
}

export function sharedPhraseCacheStats() {
  return SHARED_PHRASE_CACHE.stats();
}

/**
 * Executes one complete LiveKit job session from dispatch authentication through recipient
 * verification, conversational Q&A, interruption management, backend outcome delivery,
 * guaranteed closing playback (bounded by closingTimeoutMs), and room resource cleanup.
 */
export async function runWorkerEntry(jobCtx, deps = {}) {
  if (!deps.env) {
    loadVoiceServiceEnvFile(undefined, process.env, {
      overrideKeys: VOICE_DOTENV_AUTHORITATIVE_KEYS,
    });
  }
  const env = deps.env || process.env;
  const nowMs = deps.nowMs || (() => performance.now());
  const backendBaseUrl = env.NORTHSTAR_BACKEND_URL || 'http://127.0.0.1:8080';
  const webhookSecret = env.CALLING_WEBHOOK_SECRET || '';
  const evidenceSecret = env.CALLING_EVIDENCE_SECRET || '';
  const sessionDeadlineMs = deps.sessionDeadlineMs ?? (Number(env.LIVE_BUDGET_MAX_DURATION_SEC ?? 90) * 1000);
  const classifyTimeoutMs = deps.classifyTimeoutMs ?? 12_000;
  const closingTimeoutMs = deps.closingTimeoutMs ?? 8_000;
  const maxAudioSeconds = Number(env.LIVE_BUDGET_MAX_AUDIO_SEC ?? 75);
  const maxTtsCharacters = Number(env.LIVE_BUDGET_MAX_TTS_CHARS ?? 1200);
  const maxProviderRetries = Number(env.LIVE_BUDGET_MAX_RETRIES ?? 0);
  const bargeInRmsThreshold = Number(env.CALLING_BARGE_IN_RMS_THRESHOLD ?? 0.012);
  const echoTailMs = Number(env.CALLING_ECHO_TAIL_MS ?? 120);
  const phraseCache = deps.phraseCache || (env.CALLING_PHRASE_CACHE === 'false' ? null : SHARED_PHRASE_CACHE);
  const send = deps.send || fetch;
  const wait = deps.wait;

  await jobCtx.connect();
  const roomName = jobCtx.room.name;
  if (!roomName || ACTIVE_ROOM_ADMISSIONS.has(roomName)) {
    throw new Error(`Duplicate room admission rejected for room ${roomName || 'unknown'}`);
  }
  ACTIVE_ROOM_ADMISSIONS.add(roomName);

  let ctx;
  try {
    ctx = readDispatch(jobCtx.job.metadata, roomName, webhookSecret, env.CALLING_PROVIDER_ACCOUNT);
  } catch (err) {
    ACTIVE_ROOM_ADMISSIONS.delete(roomName);
    jobCtx.shutdown?.('invalid_dispatch');
    throw err;
  }

  const isLabSession = ctx.labSession === true && roomName.startsWith('voice-lab-');
  const isPilotSession = !isLabSession && (ctx.pilotSession === true || roomName.startsWith('northstar-pilot-'));
  const effectiveRuntimeMode = (isLabSession && ctx.labRuntimeMode)
    ? ctx.labRuntimeMode
    : (env.VOICE_RUNTIME_MODE || (deps.createSession ? 'OFFLINE_DETERMINISTIC' : 'LOCAL_WEBRTC_FAKE_PROVIDERS'));
  const effectiveEnv = { ...env, VOICE_RUNTIME_MODE: effectiveRuntimeMode };

  let readiness;
  try {
    if (deps.readiness) {
      readiness = deps.readiness;
    } else {
      let budgetStatus = deps.budgetStatus || null;
      let sessionAlreadyReserved = Boolean(deps.sessionAlreadyReserved);
      if (!budgetStatus && effectiveRuntimeMode.toUpperCase() === VoiceRuntimeMode.LIVE_PROVIDER_WEBRTC) {
        if (isPilotSession) {
          // Use the isolated PSTN pilot ledger so historical Voice Lab `live-budget-guard.sqlite`
          // (`1/1` Phase 3C.2-R1 attempt) remains 100% untouched!
          const pGuard = openWorkerPilotGuard(effectiveEnv);
          try {
            const pSt = pGuard.status();
            sessionAlreadyReserved = pGuard.hasActiveReservation(ctx.callSessionId);
            budgetStatus = {
              emergencyShutdown: pSt.emergencyShutdown,
              shutdownReason: pSt.shutdownReason,
              activeSessions: pSt.activeCalls,
              totalAttemptsUsed: pSt.consumedAttempts,
              committedSpendInr: pSt.committedInr,
              reservedAllowanceInr: pSt.reservedActiveInr,
              cumulativeExposureInr: Number((pSt.committedInr + pSt.reservedActiveInr).toFixed(6)),
              limits: {
                maxConcurrentSessions: pSt.maxConcurrentCalls,
                maxAuthorizedAttempts: pSt.maxAuthorizedAttempts,
                maxSessionDurationSeconds: pSt.maxDurationSeconds,
                maxProviderRetries: 0,
                maxLlmRequests: 0,
                maxAudioSeconds: Math.min(75, pSt.maxDurationSeconds),
                maxTtsCharacters: 1200,
                cumulativeSpendingLimitInr: pSt.spendingLimitInr,
                defaultSessionReservationInr: pSt.defaultReservationInr,
              },
            };
          } finally {
            pGuard.close();
          }
        } else {
          const guard = openWorkerBudgetGuard(effectiveEnv);
          try {
            budgetStatus = guard.status();
            sessionAlreadyReserved = guard.hasActiveReservation(ctx.callSessionId);
          } finally {
            guard.close();
          }
        }
      }
      readiness = resolveVoiceRuntimeReadiness(effectiveEnv, budgetStatus, { sessionAlreadyReserved });
    }
  } catch (err) {
    ACTIVE_ROOM_ADMISSIONS.delete(roomName);
    jobCtx.shutdown?.('readiness_failed');
    throw err;
  }

  const measurementScope = deps.createSession
    ? 'OFFLINE_DETERMINISTIC_HARNESS'
    : (readiness.simulatedProviders ? 'REAL_WEBRTC_FAKE_PROVIDERS' : 'LIVE_WEBRTC_PROVIDERS');
  const telemetry = deps.telemetry || createSessionTelemetry(ctx, nowMs, { measurementScope });
  const isCloudLiveKit = isValidLiveKitCloudUrl(effectiveEnv.LIVEKIT_URL);
  const usageTracker = deps.usageTracker || createSessionUsageTracker({
    sttModelKey: readiness.sttModelKey,
    llmModelKey: readiness.llmModelKey,
    ttsModelKey: readiness.ttsModelKey,
    livekitTransportKey: isCloudLiveKit ? 'cloud:livekit-webrtc' : 'local:livekit-sfu',
    telephonyTransportKey: ctx.transport === SessionTransportKind.SIP_PSTN ? 'pstn:india-sip' : null,
    nowMs,
  });

  const manageLiveLedger = !deps.readiness && !deps.budgetStatus && !isPilotSession;
  const managePilotLedger = !deps.readiness && !deps.budgetStatus && isPilotSession;
  const updateWorkerLedgerStage = (stage, meta = {}) => {
    if (!readiness?.liveBillable || !manageLiveLedger) return;
    try {
      const guard = openWorkerBudgetGuard(effectiveEnv);
      try {
        guard.recordLifecycleStage(ctx.callSessionId, stage, meta);
      } finally {
        guard.close();
      }
    } catch {
      // Best-effort ledger milestone recording
    }
  };
  const releasePreProviderReservation = (reason) => {
    if (!readiness?.liveBillable || !manageLiveLedger) return;
    try {
      const guard = openWorkerBudgetGuard(effectiveEnv);
      try {
        guard.releaseUnusedReservation(ctx.callSessionId, reason, 'WORKER_STARTUP_FAILED');
      } finally {
        guard.close();
      }
    } catch {
      // Best-effort unused reservation release
    }
  };

  let initialCallerParticipant = null;
  try {
    initialCallerParticipant = await jobCtx.waitForParticipant(ctx.providerCallId);
  } catch (err) {
    releasePreProviderReservation('PARTICIPANT_WAIT_TIMEOUT');
    ACTIVE_ROOM_ADMISSIONS.delete(roomName);
    jobCtx.shutdown?.('participant_wait_failed');
    throw err;
  }

  const lookupCallerParticipant = () => {
    if (jobCtx.room?.remoteParticipants instanceof Map) {
      return jobCtx.room.remoteParticipants.get(ctx.providerCallId) || initialCallerParticipant;
    }
    return initialCallerParticipant;
  };
  const sessionTransportKind = detectParticipantTransport(
    ctx,
    jobCtx.room,
    lookupCallerParticipant(),
    { isHarness: Boolean(deps.createSession) },
  );
  const isSipSession = sessionTransportKind === SessionTransportKind.SIP_PSTN;
  const greetingGate = createSingleGreetingGate();
  let sipCallAnswered = !isSipSession || isSipCallAnswered(lookupCallerParticipant());
  let sipAnsweredAtMs = isSipSession && sipCallAnswered ? nowMs() : null;
  let hadPostAnswerCustomerSpeech = false;
  let sipReadinessSummary = null;

  const { lang } = ctx;
  const voiceMod = deps.voice;
  const toolFn = deps.tool;
  const plugins = deps.plugins;
  const vad = jobCtx.proc?.userData?.vad;

  let latestTtsFirstFrameAtMs = null;
  let sttInstance = null;
  let llmInstance = null;
  let ttsInstance = null;
  let dialogueRef = null;
  const usePhase4CStructuredInterpreter = Boolean(
    deps.structuredInterpreter ||
    deps.openAiClient ||
    (readiness.mode === VoiceRuntimeMode.LIVE_PROVIDER_WEBRTC && readiness.llmEnabled && !deps.useLegacyPluginLlm),
  );
  const sessionStructuredInterpreter = deps.structuredInterpreter || (
    usePhase4CStructuredInterpreter
      ? createOpenAiContextualInterpreter({
        enabled: readiness.llmEnabled !== false,
        env: effectiveEnv,
        client: deps.openAiClient || null,
        fetchImpl: deps.openAiFetch,
        circuitBreaker: deps.llmCircuitBreaker || SHARED_LLM_CIRCUIT_BREAKER,
        usageTracker,
        sessionId: ctx.callSessionId,
        validators: {
          canConfirmDeterministically: isExplicitUnconditionalConfirmation,
          hasNegatedCancel: hasNegatedCancellation,
        },
        telemetry,
        getCurrentEpoch: () => dialogueRef?.currentEpoch?.(),
        nowMs,
      })
      : null
  );
  let activeSpeech = null;
  let lastTtsEndedAtMs = -Infinity;
  let consecutiveBargeInFrames = 0;
  let terminationReason = 'IN_PROGRESS';
  let providerRequestInitiated = false;
  let audioFramesGenerated = false;
  let conversationEstablishedRecorded = false;
  let lastProviderError = null;
  let vadSpeechDetected = false;
  let transcriptReceivedThisSpeech = false;
  let lastRecognizedTranscript = null;
  let lastDiagnosticWarning = null;
  let sttFailureHandled = false;
  let speechEndedAwaitingTranscriptTimer = null;
  let labTelemetryTimer = null;
  let clientAudioReadyAtIso = null;
  let resolveClientAudioReady = null;
  const clientAudioReadyPromise = new Promise(resolve => { resolveClientAudioReady = resolve; });
  const browserAudioSnapshots = [];
  const workerSessionStartedIso = new Date().toISOString();

  function computeInboundAudioDiagnostics() {
    const sttStats = typeof sttInstance?.stats === 'function' ? sttInstance.stats() : null;
    const framesReceived = sttStats?.framesReceived ?? sttStats?.framesConsumed ?? 0;
    const peakRms = sttStats?.peakRms ?? 0;
    const recentRms = sttStats?.recentRms ?? 0;
    const noMicAudioDetected = Boolean(sttStats && typeof sttStats.framesReceived === 'number' && framesReceived >= 40 && peakRms < 0.0003);
    let sttConnectionStatus = 'UNKNOWN';
    if (readiness.simulatedProviders) {
      sttConnectionStatus = 'SIMULATED';
    } else if (lastProviderError?.stage?.includes('STT')) {
      sttConnectionStatus = 'ERROR';
    } else if (sttStats?.wsConnected === true) {
      sttConnectionStatus = 'CONNECTED';
    } else if ((sttStats?.wsOpenCount ?? 0) > 0 && sttStats?.wsConnected === false) {
      sttConnectionStatus = 'CLOSED';
    } else if ((sttStats?.wsConnectAttempts ?? 0) > 0) {
      sttConnectionStatus = 'OPENING';
    }
    const warning = noMicAudioDetected
      ? 'NO_MICROPHONE_AUDIO_DETECTED'
      : (lastDiagnosticWarning || null);
    return {
      sttStats,
      noMicAudioDetected,
      sttConnectionStatus,
      lastDiagnosticWarning: warning,
      vadSpeechDetected: Boolean(vadSpeechDetected || sttStats?.vadSpeechDetected),
      workerInputEnergy: {
        recentRms,
        peakRms,
        framesReceived,
        framesForwarded: sttStats?.framesForwarded ?? sttStats?.voicedFrames ?? 0,
        framesSuppressedByEchoGate: sttStats?.framesSuppressedByEchoGate ?? 0,
        silentFramesSkipped: sttStats?.silentFramesSkipped ?? 0,
      },
    };
  }

  const persistSessionForensics = (stageLabel) => {
    if (!isLabSession && !readiness.liveBillable) return;
    try {
      const ledgerBase = effectiveEnv.VOICE_BUDGET_LEDGER_PATH || resolve(WORKER_MODULE_DIR, '../.data/live-budget-guard.sqlite');
      const diagDir = resolve(dirname(ledgerBase), 'diagnostics');
      mkdirSync(diagDir, { recursive: true });
      const snap = typeof dialogue !== 'undefined' ? dialogue.snapshot() : null;
      const gstPct = Number(effectiveEnv.LIVE_BUDGET_GST_RATE_PCT ?? 0);
      const usageSnap = usageTracker.snapshot();
      const preGstInr = usageSnap?.cost?.totalEstimatedAttemptInr ?? 0;
      const gstInclusiveInr = Number((preGstInr * (1 + Math.max(0, gstPct) / 100)).toFixed(6));
      const doc = {
        updatedAt: new Date().toISOString(),
        stage: stageLabel,
        campaignId: effectiveEnv.VOICE_CAMPAIGN_ID || null,
        callSessionId: ctx.callSessionId,
        callAttemptId: ctx.callAttemptId,
        roomName,
        runtimeMode: readiness.mode,
        providerProfile: readiness.providerProfile,
        selectedModels: readiness.selectedModels,
        workerSessionStartedIso,
        clientAudioReadyAtIso,
        providerRequestInitiated,
        audioFramesGenerated,
        conversationEstablished: conversationEstablishedRecorded,
        terminationReason,
        lastProviderError,
        dialogueState: snap?.state || 'INITIALIZING',
        cleanupStatus: cleanedUp ? 'CLEANED_UP' : 'ACTIVE',
        ttsStats: typeof ttsInstance?.stats === 'function' ? ttsInstance.stats() : null,
        ...(() => {
          const diag = computeInboundAudioDiagnostics();
          return {
            sttStats: diag.sttStats,
            sttConnectionStatus: diag.sttConnectionStatus,
            vadSpeechDetected: diag.vadSpeechDetected,
            noMicAudioDetected: diag.noMicAudioDetected,
            lastDiagnosticWarning: diag.lastDiagnosticWarning,
            lastRecognizedTranscript,
          };
        })(),
        browserAudioSnapshots: browserAudioSnapshots.slice(-6),
        usage: usageSnap,
        estimatedPreGstInr: preGstInr,
        estimatedGstInclusiveInr: gstInclusiveInr,
        telemetry: typeof dialogue !== 'undefined' ? dialogue.telemetryReport() : null,
      };
      const jsonStr = JSON.stringify(doc, null, 2);
      writeFileSync(resolve(diagDir, `session-${ctx.callSessionId}.json`), jsonStr, 'utf8');
      writeFileSync(resolve(diagDir, 'latest-session.json'), jsonStr, 'utf8');
    } catch {
      // Best-effort local diagnostics persistence
    }
  };

  const markConversationEstablished = (source) => {
    if (!conversationEstablishedRecorded) {
      conversationEstablishedRecorded = true;
      updateWorkerLedgerStage('CONVERSATION_ESTABLISHED', { conversationEstablished: true });
      persistSessionForensics(`CONVERSATION_ESTABLISHED_${source}`);
    }
  };

  const markProviderRequestInitiated = info => {
    if (!providerRequestInitiated) {
      providerRequestInitiated = true;
      updateWorkerLedgerStage('PROVIDER_REQUEST_INITIATED', {
        providerRequestInitiated: true,
        potentiallyBillable: true,
      });
    }
    return info;
  };
  const markAudioGenerated = info => {
    if (!audioFramesGenerated) {
      audioFramesGenerated = true;
      updateWorkerLedgerStage('AUDIO_GENERATED', { audioGenerated: true });
    }
    return info;
  };
  const recordProviderError = (stage, rawMessage) => {
    lastProviderError = {
      stage,
      message: sanitizeProviderErrorMessage(rawMessage, effectiveEnv),
      atMs: Date.now(),
    };
  };

  let handleSttUnavailable = async () => {};

  // Acoustic self-echo & pre-answer SIP early-media guard:
  // 1. On SIP/PSTN calls prior to `sip.callStatus === 'active'`, suppresses 100% of carrier ringback / caller-tunes.
  // 2. Outside active TTS (after answer), returns `false` unconditionally so quiet customer speech is never discarded.
  // 3. During active TTS, suppresses weak speaker bleed (< 0.012 RMS) while permitting sustained (>= 2 frame) human barge-in.
  const shouldSuppressAudioFrame = rms => {
    if (isSipSession && !sipCallAnswered) {
      return true;
    }
    const agentAudibleOrTail = Boolean(activeSpeech && !activeSpeech.done) ||
      ((nowMs() - lastTtsEndedAtMs) <= echoTailMs);
    if (!agentAudibleOrTail) {
      consecutiveBargeInFrames = 0;
      return false;
    }
    if (rms >= bargeInRmsThreshold) {
      consecutiveBargeInFrames++;
      return consecutiveBargeInFrames < 2;
    }
    consecutiveBargeInFrames = 0;
    return true;
  };

  const session = deps.createSession
    ? deps.createSession({ ctx, lang, vad })
    : (() => {
      sttInstance = buildSTT(lang, plugins, effectiveEnv, {
        vad,
        sttMod: deps.sttMod,
        fakeSttOptions: deps.fakeSttOptions,
        sarvamSttOptions: deps.sarvamSttOptions,
        sarvamSttDeps: deps.sarvamSttDeps,
        shouldSuppressAudioFrame,
        onProviderRequest: markProviderRequestInitiated,
        onProviderError: e => {
          recordProviderError(e?.stage || 'STT', e?.message);
          void publishLabState('PROVIDER_ERROR');
          if ((e?.stage || '').includes('STT') && !readiness.simulatedProviders && (isLabSession || maxProviderRetries === 0)) {
            void handleSttUnavailable(e?.message || 'STT WebSocket error');
          }
        },
      });
      llmInstance = buildLLM(plugins, effectiveEnv, {
        fakeLlmOptions: deps.fakeLlmOptions,
        useStructuredContextualInterpreter: Boolean(sessionStructuredInterpreter),
      });
      ttsInstance = buildTTS(lang, plugins, effectiveEnv, {
        onFirstFrame: ({ atMs }) => { latestTtsFirstFrameAtMs = atMs ?? nowMs(); },
        onProviderRequest: markProviderRequestInitiated,
        onAudioGenerated: markAudioGenerated,
        onProviderError: e => recordProviderError(e?.stage || 'TTS', e?.message),
        sarvamTtsOptions: deps.sarvamTtsOptions,
        sarvamTtsDeps: deps.sarvamTtsDeps,
      });
      const useSemanticTurn = env.CALLING_SEMANTIC_TURN_DETECTOR === 'true' && plugins?.livekit?.turnDetector?.MultilingualModel;
      const minEndpointSec = Number(env.CALLING_ENDPOINT_MIN_SEC ?? (readiness.simulatedProviders ? 0.10 : 0.32));
      const maxEndpointSec = Number(env.CALLING_ENDPOINT_MAX_SEC ?? (readiness.simulatedProviders ? 0.38 : 0.85));
      const retryConn = { ...DEFAULT_API_CONNECT_OPTIONS, maxRetry: readiness.simulatedProviders ? 1 : maxProviderRetries };
      return new voiceMod.AgentSession({
        vad,
        stt: sttInstance,
        llm: llmInstance,
        tts: ttsInstance,
        connOptions: {
          sttConnOptions: retryConn,
          llmConnOptions: retryConn,
          ttsConnOptions: retryConn,
          maxUnrecoverableErrors: 2,
        },
        turnDetection: useSemanticTurn ? new plugins.livekit.turnDetector.MultilingualModel() : 'vad',
        turnHandling: {
          endpointing: { minDelay: minEndpointSec, maxDelay: maxEndpointSec },
        },
        preemptiveGeneration: false,
        aecWarmupDuration: Number(env.CALLING_AEC_WARMUP_MS ?? 0),
        minInterruptionWords: 2,
      });
    })();

  let speechSeq = 0;
  let lastSpeechEndedAtMs = null;
  let lastSeenExplicitConfEvents = 0;
  let participantConnected = true;
  let cleanedUp = false;
  let sessionDeadline = null;
  let classifyDeadline = null;
  let silenceTimer = null;
  const defaultSilenceCheckMs = (isLabSession && !deps.createSession) ? 10_000 : 0;
  const silenceCheckMs = Number(deps.silenceCheckMs ?? env.CALLING_SILENCE_CHECK_MS ?? defaultSilenceCheckMs);
  const emptyTranscriptTimeoutMs = Number(deps.emptyTranscriptTimeoutMs ?? env.CALLING_EMPTY_TRANSCRIPT_TIMEOUT_MS ?? 6000);
  function disarmSilenceTimer() {
    if (silenceTimer) {
      clearTimeout(silenceTimer);
      silenceTimer = null;
    }
  }
  function clearEmptyTranscriptTimer() {
    if (speechEndedAwaitingTranscriptTimer) {
      clearTimeout(speechEndedAwaitingTranscriptTimer);
      speechEndedAwaitingTranscriptTimer = null;
    }
  }
  function armSilenceTimer() {
    disarmSilenceTimer();
    if (!(silenceCheckMs > 0) || cleanedUp || !participantConnected) return;
    silenceTimer = setTimeout(async () => {
      silenceTimer = null;
      if (cleanedUp || !participantConnected) return;
      const diag = computeInboundAudioDiagnostics();
      if (diag.noMicAudioDetected) {
        lastDiagnosticWarning = 'NO_MICROPHONE_AUDIO_DETECTED';
      }
      const outcome = await dialogue.handleSilenceTimeout?.(speak, { noMicAudio: diag.noMicAudioDetected });
      persistSessionForensics(diag.noMicAudioDetected ? 'NO_MIC_AUDIO_CHECK' : 'SILENCE_CHECK');
      void publishLabState(diag.noMicAudioDetected ? 'NO_MIC_AUDIO_WARNING' : 'SILENCE_CHECK');
      if (outcome?.action === 'SILENCE_CHECK_1' || outcome?.action === 'MIC_SILENT_CHECK_1' || outcome?.action === 'SILENCE_CHECK_2') {
        armSilenceTimer();
      }
    }, silenceCheckMs);
  }
  let resolveCompletion;
  const completionPromise = new Promise(resolve => { resolveCompletion = resolve; });

  async function publishLabState(eventKind) {
    if (!isLabSession || !participantConnected) return;
    const localParticipant = jobCtx.room?.localParticipant || jobCtx.agent;
    if (!localParticipant || typeof localParticipant.publishData !== 'function') return;
    try {
      const snap = dialogue.snapshot();
      const labTurns = dialogue.labTranscriptTurns() || [];
      const lastCustTurn = [...labTurns].reverse().find(t => t.role === 'CUSTOMER') || null;
      const intCount = snap.interruptionState?.interruptionCount || 0;
      const diag = computeInboundAudioDiagnostics();
      const fallbackTranscript = lastCustTurn ? {
        text: lastCustTurn.text,
        isFinal: true,
        language: lastCustTurn.language,
        turnIndex: lastCustTurn.turnIndex,
        confidence: typeof lastCustTurn.confidence === 'number' ? lastCustTurn.confidence : null,
        asrConfidenceProvided: typeof lastCustTurn.confidence === 'number',
      } : null;
      const payload = JSON.stringify({
        type: 'VOICE_LAB_STATE',
        eventKind,
        timestampMs: Date.now(),
        runtimeMode: readiness.mode,
        providerProfile: readiness.providerProfile,
        selectedModels: readiness.selectedModels,
        simulatedProviders: readiness.simulatedProviders,
        vadSpeechDetected: diag.vadSpeechDetected,
        sttConnectionStatus: diag.sttConnectionStatus,
        workerInputEnergy: diag.workerInputEnergy,
        noMicAudioDetected: diag.noMicAudioDetected,
        lastDiagnosticWarning: diag.lastDiagnosticWarning,
        providerStatus: {
          stt: readiness.sttModelKey,
          llm: readiness.llmModelKey,
          tts: readiness.ttsModelKey,
          vad: vad ? 'silero:onnx' : 'simulated',
          providerRequestInitiated,
          audioFramesGenerated,
          lastProviderError,
          sttConnectionStatus: diag.sttConnectionStatus,
          vadSpeechDetected: diag.vadSpeechDetected,
          sttStats: diag.sttStats,
          ttsStats: typeof ttsInstance?.stats === 'function' ? ttsInstance.stats() : null,
        },
        lastProviderError,
        dialogueState: snap.state,
        dialogueTransitions: snap.stateHistory || [],
        language: snap.languagePreference,
        recognizedIntent: snap.latestCustomerIntent?.label || null,
        routingSource: snap.latestCustomerIntent?.source || null,
        latestSttTranscript: fallbackTranscript,
        lastRecognizedTranscript: lastRecognizedTranscript || fallbackTranscript,
        interruptionCount: intCount,
        interruptionRecovery: {
          interruptionCount: intCount,
          lastStopLatencyMs: snap.interruptionState?.lastStopLatencyMs ?? null,
          currentlyInterrupted: Boolean(snap.interruptionState?.interrupted),
          recovered: intCount > 0 && !snap.interruptionState?.interrupted,
        },
        recipientVerificationStatus: snap.recipientVerification?.status || 'UNVERIFIED',
        recipientVerified: snap.recipientVerification?.status === 'BACKEND_VERIFIED',
        sessionMemory: snap.sessionMemory || null,
        terminationReason,
        finalOutcome: snap.finalAuthorizedOutcome || null,
        transcriptTurns: labTurns,
        telemetry: dialogue.telemetryReport(),
        usage: usageTracker.snapshot(),
        phraseCache: phraseCache ? phraseCache.stats() : null,
      });
      await localParticipant.publishData(new Uint8Array(Buffer.from(payload, 'utf8')), {
        reliable: true,
        topic: 'northstar.voice-lab.state',
      });
    } catch {
      // Best-effort lab diagnostic telemetry
    }
  }

  async function interruptActiveSpeech(detectedAtMs = nowMs()) {
    if (!activeSpeech || !activeSpeech.interruptible || activeSpeech.done) return null;
    activeSpeech.interrupted = true;
    try {
      if (typeof activeSpeech.handle?.interrupt === 'function') {
        await activeSpeech.handle.interrupt();
      } else if (typeof session.interrupt === 'function') {
        await session.interrupt();
      }
    } catch {
      // Ignore best-effort interruption errors on already-finished handles
    }
    const stoppedAtMs = nowMs();
    const stopMs = dialogue.notifyInterrupted(detectedAtMs, stoppedAtMs);
    void publishLabState('INTERRUPTED');
    return stopMs;
  }

  function populatePhraseCacheInBackground(text, cacheKind, speakLang, providerKey) {
    if (!ttsInstance || typeof ttsInstance.synthesize !== 'function') return;
    setImmediate(async () => {
      try {
        const collectedFrames = [];
        const spokenForCache = formatTextForSpeechSynthesis(text, speakLang);
        const synthStream = ttsInstance.synthesize(spokenForCache);
        for await (const packet of synthStream) {
          if (packet?.frame) collectedFrames.push(packet.frame);
        }
        if (collectedFrames.length > 0) {
          phraseCache.putFrames({ providerKey, lang: speakLang, kind: cacheKind, text, frames: collectedFrames });
        }
      } catch {
        // Background cache warm failure does not affect active speech stream
      }
    });
  }

  async function resolveCachedOrSynthesizedAudio(text, cacheKind, speakLang) {
    if (!phraseCache || !cacheKind || !phraseCache.canCache(cacheKind, text)) {
      return { audioStream: null, fromCache: false };
    }
    const providerKey = ttsInstance?.label || readiness.ttsModelKey || 'default-tts';
    const existing = phraseCache.getStream({ providerKey, lang: speakLang, kind: cacheKind, text });
    if (existing) {
      telemetry.markStaticPhraseCacheHit();
      return { audioStream: existing, fromCache: true };
    }
    // On billable live provider sessions, never fire a duplicate background REST synthesis request
    // on top of the active WebSocket stream (prevents double-billing static phrases).
    if (!readiness.liveBillable || env.CALLING_LIVE_PHRASE_CACHE_WARM === 'true') {
      populatePhraseCacheInBackground(text, cacheKind, speakLang, providerKey);
    }
    return { audioStream: null, fromCache: false };
  }

  async function speak(text, meta = {}) {
    if (!participantConnected) return false;
    const speechId = ++speechSeq;
    const interruptible = Boolean(meta.interruptible);
    const speakLang = meta.lang || dialogue.activeLanguage();
    const cacheKind = meta.cacheKind || (meta.kind === 'CLOSING' ? 'CLOSING' : null);
    const ttsRequestedAtMs = nowMs();
    latestTtsFirstFrameAtMs = null;
    let firstAudioFrameAtMs = null;
    let playoutStartedAtMs = null;
    let browserFirstFrameAtMs = null;

    const { audioStream, fromCache } = await resolveCachedOrSynthesizedAudio(text, cacheKind, speakLang);
    if (fromCache) {
      firstAudioFrameAtMs = nowMs();
      playoutStartedAtMs = firstAudioFrameAtMs;
    }

    const sayOptions = {
      allowInterruptions: interruptible,
      ...(audioStream ? { audio: audioStream } : {}),
      // Backward-compatible hooks supported by unit-test session doubles:
      onFirstAudioFrame: ts => {
        firstAudioFrameAtMs = typeof ts === 'number' ? ts : nowMs();
        playoutStartedAtMs = firstAudioFrameAtMs;
      },
      onBrowserAudioFrame: ts => {
        browserFirstFrameAtMs = typeof ts === 'number' ? ts : nowMs();
      },
    };

    // Normalize spoken currency ("INR 1499.00" -> "1,499 rupees" / "1,499 रुपये") & acronyms at TTS boundary
    // when invoking live/simulated TTS synthesis, while preserving canonical text in transcript & unit-test mocks!
    const useSpokenNormalization = Boolean(ttsInstance) && !deps.createSession;
    const synthText = useSpokenNormalization ? formatTextForSpeechSynthesis(text, speakLang) : text;
    const handle = session.say(synthText, sayOptions);
    const tracker = {
      speechId,
      text,
      handle,
      interruptible,
      interrupted: false,
      done: false,
      markAgentSpeaking: () => {
        if (firstAudioFrameAtMs === null) {
          firstAudioFrameAtMs = latestTtsFirstFrameAtMs ?? nowMs();
          playoutStartedAtMs = firstAudioFrameAtMs;
        }
      },
    };
    activeSpeech = tracker;
    void publishLabState('SPEECH_STARTED');
    try {
      await handle.waitForPlayout();
      tracker.done = true;
      lastTtsEndedAtMs = nowMs();
      const playoutCompletedAtMs = lastTtsEndedAtMs;
      if (firstAudioFrameAtMs === null) {
        firstAudioFrameAtMs = latestTtsFirstFrameAtMs ?? ttsRequestedAtMs;
        playoutStartedAtMs = firstAudioFrameAtMs;
      }
      const durationSec = Math.max(0, (playoutCompletedAtMs - playoutStartedAtMs) / 1000);
      usageTracker.addTtsUsage({
        characters: text.length,
        audioSeconds: durationSec,
        cached: fromCache,
      });
      if (readiness.liveBillable && meta.kind !== 'CLOSING') {
        const curSnap = usageTracker.snapshot();
        if (curSnap.ttsBillableCharacters > maxTtsCharacters || curSnap.sttAudioSeconds > maxAudioSeconds) {
          terminationReason = 'USAGE_CAP_EXCEEDED';
          setImmediate(() => { void dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' }); });
        }
      }
      telemetry.recordSpeechPlayout({
        speechId,
        turnEpoch: meta.turnEpoch ?? null,
        kind: meta.kind || 'PROMPT',
        ttsRequestedAtMs,
        firstAudioFrameAtMs,
        playoutStartedAtMs,
        playoutCompletedAtMs,
        interrupted: tracker.interrupted || Boolean(handle.interrupted),
        cachedStaticPhrase: fromCache,
        browserFirstFrameAtMs,
        browserPlaybackMode: browserFirstFrameAtMs !== null ? 'SIMULATED_BROWSER_SINK' : 'UNMEASURED_OFFLINE',
      });
      void publishLabState('SPEECH_COMPLETED');
      return !(tracker.interrupted || Boolean(handle.interrupted));
    } catch (err) {
      tracker.done = true;
      lastTtsEndedAtMs = nowMs();
      usageTracker.recordRetry('tts');
      recordProviderError('TTS_PLAYOUT', err?.message || String(err));
      void publishLabState('PROVIDER_ERROR');
      return false;
    } finally {
      tracker.done = true;
      if (lastTtsEndedAtMs < ttsRequestedAtMs) {
        lastTtsEndedAtMs = nowMs();
      }
      if (activeSpeech === tracker) activeSpeech = null;
      if (!tracker.interrupted && !cleanedUp && participantConnected && meta.kind !== 'CLOSING') {
        armSilenceTimer();
      }
    }
  }

  async function cleanupResources() {
    if (cleanedUp) return;
    cleanedUp = true;
    const cleanupStart = nowMs();
    clearTimeout(sessionDeadline);
    clearTimeout(classifyDeadline);
    disarmSilenceTimer();
    clearEmptyTranscriptTimer();
    if (labTelemetryTimer) {
      clearInterval(labTelemetryTimer);
      labTelemetryTimer = null;
    }
    if (isSipSession && sipAnsweredAtMs !== null) {
      usageTracker.addTelephonySeconds(Math.max(0, (nowMs() - sipAnsweredAtMs) / 1000));
      sipAnsweredAtMs = null;
    }
    sessionStructuredInterpreter?.cancelActiveRequest?.('SESSION_CLEANUP');
    try {
      if (typeof session.close === 'function') await session.close();
    } catch {
      // Best-effort local session close
    }
    try {
      const deleteRoom = deps.deleteRoom || (async targetRoom => {
        const { RoomServiceClient } = await import('livekit-server-sdk');
        const httpUrl = normalizeLiveKitHttpUrl(env.LIVEKIT_URL || 'http://127.0.0.1:7880');
        const rooms = new RoomServiceClient(httpUrl, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
          requestTimeout: 6,
        });
        await rooms.deleteRoom(targetRoom);
      });
      await deleteRoom(roomName);
    } catch {
      // Room may already be deleted by gateway stop endpoint
    } finally {
      ACTIVE_ROOM_ADMISSIONS.delete(roomName);
    }
    if (readiness.liveBillable && manageLiveLedger) {
      try {
        const guard = openWorkerBudgetGuard(effectiveEnv);
        try {
          const estInr = usageTracker.snapshot()?.cost?.totalEstimatedAttemptInr ?? 0;
          if (!providerRequestInitiated && estInr <= 0) {
            guard.releaseUnusedReservation(ctx.callSessionId, terminationReason || 'NO_PROVIDER_REQUEST', 'WORKER_STARTUP_FAILED');
          } else {
            guard.settleSession(ctx.callSessionId, estInr, 'COMMITTED');
          }
        } finally {
          guard.close();
        }
      } catch {
        // Best-effort ledger settlement
      }
    } else if (readiness.liveBillable && managePilotLedger) {
      try {
        const pGuard = openWorkerPilotGuard(effectiveEnv);
        try {
          const estInr = usageTracker.snapshot()?.cost?.totalEstimatedAttemptInr ?? 0;
          pGuard.settlePilotCall(ctx.callSessionId, estInr, terminationReason);
        } finally {
          pGuard.close();
        }
      } catch {
        // Best-effort isolated pilot ledger settlement
      }
    }
    persistSessionForensics('SESSION_CLEANED_UP');
    telemetry.recordSessionCleanup(cleanupStart, nowMs());
    if (jobCtx._primaryAgentSession) {
      // Allow `@livekit/rtc-node` N-API `uv_async_t` handles to finish closing on Windows Node 24
      // before `job_proc_lazy_main.js` invokes native `dispose()` (prevents `UV_HANDLE_CLOSING` abort).
      await new Promise(r => setTimeout(r, 220));
    }
    try {
      jobCtx.shutdown?.('session_completed');
    } catch {
      // Ignore shutdown signal errors on synthetic contexts
    }
  }

  const verifyRecipient = deps.verifyRecipient !== undefined
    ? deps.verifyRecipient
    : (validSecret(evidenceSecret) && validSecret(webhookSecret) && evidenceSecret !== webhookSecret
      ? req => postRecipientContextWebhook(req, {
        backendBaseUrl, webhookSecret, evidenceSecret, send, telemetry, nowMs,
      })
      : null);

  const dialogue = createDialogue(
    ctx,
    proposal => postOutcomeWebhook(proposal, {
      backendBaseUrl, webhookSecret, evidenceSecret, send, ...(wait ? { wait } : {}), telemetry, nowMs,
    }),
    (result, outcome, actionType) => {
      clearTimeout(sessionDeadline);
      clearTimeout(classifyDeadline);
      if (terminationReason === 'IN_PROGRESS') {
        terminationReason = `OUTCOME_${outcome}_${result}`;
      }
      // Schedule outside current tool execution so terminal closing playback never deadlocks tool resolution.
      setImmediate(async () => {
        try {
          await publishLabState('OUTCOME_ACKNOWLEDGED');
          const spoken = !TELEPHONY_OUTCOMES.has(outcome) && participantConnected
            ? closing(result, dialogue.activeLanguage(), actionType)
            : '';
          if (spoken) {
            await Promise.race([
              speak(spoken, { kind: 'CLOSING', cacheKind: 'CLOSING', lang: dialogue.activeLanguage(), interruptible: false }),
              new Promise(r => setTimeout(r, closingTimeoutMs)),
            ]);
          }
        } catch {
          console.warn('[voice] Closing playback failed');
        }
        await publishLabState('SESSION_CLOSING');
        await cleanupResources();
        resolveCompletion({
          result,
          outcome,
          actionType,
          snapshot: dialogue.snapshot(),
          telemetry: dialogue.telemetryReport(),
          usage: usageTracker.snapshot(),
          phraseCache: phraseCache ? phraseCache.stats() : null,
        });
      });
    },
    {
      verifyRecipient,
      telemetry,
      nowMs,
      llmEnabled: readiness.llmEnabled !== false,
      structuredInterpreter: sessionStructuredInterpreter,
      retainCustomerLanguage: env.CALLING_RETAIN_LANGUAGE !== 'false',
      ...(deps.maxIdentityRetries !== undefined ? { maxIdentityRetries: deps.maxIdentityRetries } : {}),
      ...(deps.maxClarifications !== undefined ? { maxClarifications: deps.maxClarifications } : {}),
      ...(deps.maxQuestions !== undefined ? { maxQuestions: deps.maxQuestions } : {}),
      ...(deps.maxTotalTurns !== undefined ? { maxTotalTurns: deps.maxTotalTurns } : {}),
    },
  );
  dialogueRef = dialogue;

  handleSttUnavailable = async (rawReason) => {
    if (sttFailureHandled || cleanedUp || !participantConnected) return;
    const snapNow = dialogue.snapshot();
    if (snapNow.state === 'CLOSING' || snapNow.state === 'COMPLETED' || snapNow.state === 'TERMINATED') return;
    sttFailureHandled = true;
    lastDiagnosticWarning = 'STT_PROVIDER_UNAVAILABLE';
    terminationReason = 'STT_PROVIDER_UNAVAILABLE';
    disarmSilenceTimer();
    clearEmptyTranscriptTimer();
    persistSessionForensics('STT_PROVIDER_UNAVAILABLE');
    void publishLabState('PROVIDER_ERROR');
    try {
      const msg = dialogue.resolveStaticPrompt?.('STT_UNAVAILABLE_CLOSE', dialogue.activeLanguage()) ||
        'Sorry, speech recognition is temporarily unavailable, so I am ending this call safely.';
      await Promise.race([
        speak(msg, { kind: 'STT_UNAVAILABLE_CLOSE', cacheKind: 'STT_UNAVAILABLE_CLOSE', lang: dialogue.activeLanguage(), interruptible: false }),
        new Promise(r => setTimeout(r, Math.min(closingTimeoutMs, 5000))),
      ]);
    } catch {
      // Proceed to graceful session termination even if TTS fails too
    }
    if (!cleanedUp) {
      await dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM', failureReason: 'STT_PROVIDER_UNAVAILABLE' });
    }
  };

  if (typeof jobCtx.room?.on === 'function') {
    if (isSipSession) {
      jobCtx.room.on('participantAttributesChanged', (_changed, participant) => {
        if (participant && participant.identity !== ctx.providerCallId) return;
        if (isSipCallAnswered(participant || lookupCallerParticipant())) {
          if (!sipCallAnswered) {
            sipCallAnswered = true;
            if (sipAnsweredAtMs === null) {
              sipAnsweredAtMs = nowMs();
            }
          }
        }
      });
    }

    jobCtx.room.on('participantDisconnected', participant => {
      if (!participant || participant.identity === ctx.providerCallId) {
        participantConnected = false;
        const callerObj = participant || lookupCallerParticipant();
        const sipFailure = isSipSession
          ? classifySipDisconnectOrFailure({
            disconnectReason: callerObj?.disconnectReason,
            attributes: callerObj?.attributes,
            wasAnswered: sipCallAnswered,
            hadCustomerSpeech: hadPostAnswerCustomerSpeech,
          })
          : null;
        terminationReason = sipFailure ? sipFailure.failureCode : 'CALLER_DISCONNECTED';
        void (async () => {
          await interruptActiveSpeech(nowMs());
          const snap = dialogue.snapshot();
          if (snap.state !== 'CLOSING' && snap.state !== 'COMPLETED' && snap.state !== 'TERMINATED') {
            const disconnectOutcome = sipFailure ? sipFailure.outcome : 'UNCERTAIN';
            await dialogue.propose(
              disconnectOutcome,
              {},
              {
                recognitionSource: 'SYSTEM',
                ...(sipFailure?.failureCode ? { failureReason: sipFailure.failureCode } : {}),
              },
            );
          } else {
            dialogue.notifyDisconnected();
            await cleanupResources();
            resolveCompletion({
              result: snap.finalAuthorizedOutcome?.workerResult || 'DISCONNECTED',
              outcome: snap.finalAuthorizedOutcome?.proposedOutcome || 'UNCERTAIN',
              actionType: snap.finalAuthorizedOutcome?.actionType || null,
              snapshot: dialogue.snapshot(),
              telemetry: dialogue.telemetryReport(),
              usage: usageTracker.snapshot(),
              phraseCache: phraseCache ? phraseCache.stats() : null,
              transportKind: sessionTransportKind,
              sipReadiness: sipReadinessSummary,
            });
          }
        })();
      }
    });

    if (isLabSession) {
      jobCtx.room.on('dataReceived', (payloadBytes, participant, _kind, topic) => {
        if (participant && participant.identity !== ctx.providerCallId) return;
        if (topic && topic !== 'northstar.voice-lab.cue') return;
        try {
          const textJson = Buffer.from(payloadBytes).toString('utf8');
          const msg = JSON.parse(textJson);
          if (msg?.type === 'CLIENT_AUDIO_READY') {
            if (!clientAudioReadyAtIso) {
              clientAudioReadyAtIso = new Date().toISOString();
            }
            resolveClientAudioReady?.(msg);
          } else if (msg?.type === 'QUEUE_UTTERANCE' && typeof msg.text === 'string' && typeof sttInstance?.enqueueUtterance === 'function') {
            sttInstance.enqueueUtterance({
              text: msg.text.slice(0, 500),
              language: msg.language || dialogue.activeLanguage(),
              confidence: typeof msg.confidence === 'number' ? msg.confidence : 0.98,
            });
          } else if (msg?.type === 'BROWSER_AUDIO_METRIC') {
            browserAudioSnapshots.push({
              atIso: new Date().toISOString(),
              packetsReceived: msg.packetsReceived ?? 0,
              bytesReceived: msg.bytesReceived ?? 0,
              audioEnergy: msg.audioEnergy ?? 0,
              audioElementCurrentTimeSec: msg.audioElementCurrentTimeSec ?? null,
              audioElementPaused: msg.audioElementPaused ?? null,
            });
            telemetry.recordBrowserWebRtcAudio({
              speechId: msg.speechId ?? null,
              turnEpoch: msg.turnEpoch ?? dialogue.currentEpoch(),
              firstReceivedEpochMs: msg.firstReceivedEpochMs ?? null,
              playbackProgressedEpochMs: msg.playbackProgressedEpochMs ?? null,
              packetsReceived: msg.packetsReceived ?? null,
              bytesReceived: msg.bytesReceived ?? null,
              audioEnergy: msg.audioEnergy ?? null,
            });
            const pkts = Number(msg.packetsReceived || 0);
            const curTime = Number(msg.audioElementCurrentTimeSec ?? 0);
            const energy = Number(msg.audioEnergy ?? 0);
            if (pkts > 0 && (curTime > 0 || energy > 0.005 || msg.playbackProgressedEpochMs)) {
              markConversationEstablished('BROWSER_AUDIO_VERIFIED');
            }
            void publishLabState('BROWSER_METRIC_RECORDED');
          } else if (msg?.type === 'REQUEST_STATE') {
            void publishLabState('STATE_SYNC');
          } else if (msg?.type === 'STOP_SESSION') {
            terminationReason = 'OPERATOR_STOPPED';
            void dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
          }
        } catch {
          // Ignore malformed lab cue frames
        }
      });
    }
  }

  if (typeof session.on === 'function') {
    // Real `@livekit/agents` 1.2.6 event names:
    session.on('user_state_changed', evt => {
      if (evt?.newState === 'speaking') {
        vadSpeechDetected = true;
        transcriptReceivedThisSpeech = false;
        clearEmptyTranscriptTimer();
        disarmSilenceTimer();
        void interruptActiveSpeech(nowMs());
        void publishLabState('VAD_SPEECH_START');
      } else if (evt?.oldState === 'speaking' && evt?.newState !== 'speaking') {
        vadSpeechDetected = false;
        lastSpeechEndedAtMs = nowMs();
        void publishLabState('VAD_SPEECH_END');
        const lastTrRecent = lastRecognizedTranscript && (Date.now() - lastRecognizedTranscript.atMs) < 2500;
        if (!transcriptReceivedThisSpeech && !lastTrRecent && !cleanedUp && participantConnected && emptyTranscriptTimeoutMs > 0) {
          clearEmptyTranscriptTimer();
          speechEndedAwaitingTranscriptTimer = setTimeout(async () => {
            speechEndedAwaitingTranscriptTimer = null;
            if (cleanedUp || !participantConnected || transcriptReceivedThisSpeech || sttFailureHandled) return;
            const diag = computeInboundAudioDiagnostics();
            if (diag.workerInputEnergy.framesForwarded > 0 || readiness.simulatedProviders) {
              lastDiagnosticWarning = 'SPEECH_DETECTED_NO_TRANSCRIPT';
              await dialogue.handleSpeechWithoutTranscript?.(speak);
              persistSessionForensics('EMPTY_TRANSCRIPT_RECOVERY');
              void publishLabState('EMPTY_TRANSCRIPT_RECOVERY');
            }
          }, emptyTranscriptTimeoutMs);
          speechEndedAwaitingTranscriptTimer.unref?.();
        }
      }
    });
    session.on('user_input_transcribed', evt => {
      const tr = evt?.transcript ? String(evt.transcript).trim() : '';
      if (tr.length >= 1) {
        transcriptReceivedThisSpeech = true;
        lastDiagnosticWarning = null;
        clearEmptyTranscriptTimer();
        disarmSilenceTimer();
        lastRecognizedTranscript = {
          text: tr.slice(0, 200),
          isFinal: Boolean(evt?.isFinal),
          language: evt?.language || dialogue.activeLanguage(),
          confidence: typeof evt?.confidence === 'number' ? evt.confidence : null,
          atMs: Date.now(),
        };
        void publishLabState('TRANSCRIPT_RECEIVED');
      }
      const activePromptText = activeSpeech?.text || dialogue.snapshot().previousAgentQuestion?.text || '';
      if (tr.length >= 2 && !isLikelyAgentEcho(tr, activePromptText) && !isBackchannelAcknowledgement(tr)) {
        void interruptActiveSpeech(nowMs());
      }
      if (evt?.isFinal) {
        lastSpeechEndedAtMs = nowMs();
      }
    });
    session.on('agent_state_changed', evt => {
      if (evt?.newState === 'speaking') {
        activeSpeech?.markAgentSpeaking?.();
      }
    });
    session.on('metrics_collected', evt => {
      const m = evt?.metrics || evt;
      if (m?.type === 'stt_metrics' && typeof m.audioDurationMs === 'number') {
        usageTracker.addSttAudioSeconds(m.audioDurationMs / 1000);
        if (readiness.liveBillable && usageTracker.snapshot().sttAudioSeconds > maxAudioSeconds) {
          terminationReason = 'USAGE_CAP_EXCEEDED';
          void dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
        }
      } else if (m?.type === 'llm_metrics') {
        usageTracker.addLlmUsage({
          inputTokens: m.promptTokens || 0,
          outputTokens: m.completionTokens || 0,
        });
      }
    });
    session.on('error', evt => {
      const errType = evt?.error?.type || evt?.type || '';
      const rawMsg = evt?.error?.error?.message || evt?.error?.message || evt?.message || errType;
      if (errType.includes('stt')) {
        usageTracker.recordRetry('stt');
        recordProviderError('STT', rawMsg);
        if (!readiness.simulatedProviders && (isLabSession || evt?.error?.recoverable === false)) {
          void handleSttUnavailable(rawMsg);
        }
      } else if (errType.includes('llm')) {
        usageTracker.recordRetry('llm');
        recordProviderError('LLM', rawMsg);
      } else if (errType.includes('tts')) {
        usageTracker.recordRetry('tts');
        recordProviderError('TTS', rawMsg);
      } else {
        recordProviderError('SESSION', rawMsg);
      }
      void publishLabState('PROVIDER_ERROR');
    });
    // Backward-compatible hook for lightweight unit-test doubles:
    session.on('user_speech_started', evt => {
      void interruptActiveSpeech(evt?.atMs ?? nowMs());
    });
  }

  const baseAgent = verificationAgent(voiceMod, toolFn, dialogue, speak, {
    classifyTimeoutMs,
    fastPath: env.CALLING_FAST_PATH_ENABLED !== 'false',
    llmEnabled: readiness.llmEnabled !== false,
    onClassifyArm: timer => {
      clearTimeout(classifyDeadline);
      classifyDeadline = timer;
    },
  });

  const origOnUserTurn = baseAgent.onUserTurnCompleted.bind(baseAgent);
  baseAgent.onUserTurnCompleted = async (chatCtx, message) => {
    disarmSilenceTimer();
    if (isSipSession && !sipCallAnswered) {
      // Ignore carrier early-media / caller-tune transcripts prior to PSTN answer
      return undefined;
    }
    if (activeSpeech && activeSpeech.interruptible && !activeSpeech.done) {
      await interruptActiveSpeech(nowMs());
    }
    if (message && message.speechEndedAtMs === undefined && lastSpeechEndedAtMs !== null) {
      message.speechEndedAtMs = lastSpeechEndedAtMs;
      lastSpeechEndedAtMs = null;
    }
    // `@livekit/agents` 1.2.6 `audio_recognition.js` averages an empty `finalTranscriptConfidence`
    // array as `0` instead of `undefined`. Distinguish missing provider confidence (e.g. Sarvam
    // `saaras:v4` codemix) from a genuine `0.0` confidence score so valid speech is never vetoed!
    const sttStatsNow = typeof sttInstance?.stats === 'function' ? sttInstance.stats() : null;
    if (sttStatsNow && typeof sttStatsNow.explicitConfidenceEvents === 'number') {
      const hasGenuineConf = sttStatsNow.explicitConfidenceEvents > lastSeenExplicitConfEvents;
      lastSeenExplicitConfEvents = sttStatsNow.explicitConfidenceEvents;
      if (!hasGenuineConf && message && message.transcriptConfidence === 0) {
        message.transcriptConfidence = undefined;
      }
    }
    if (message?.textContent && String(message.textContent).trim().length > 0) {
      hadPostAnswerCustomerSpeech = true;
      transcriptReceivedThisSpeech = true;
      clearEmptyTranscriptTimer();
      disarmSilenceTimer();
      markConversationEstablished('CUSTOMER_TURN_RECEIVED');
    }
    try {
      return await origOnUserTurn(chatCtx, message);
    } finally {
      persistSessionForensics('TURN_PROCESSED');
      void publishLabState('TURN_PROCESSED');
    }
  };

  try {
    const sttRate = sttInstance?.sampleRate || Number(env.SARVAM_STT_SAMPLE_RATE || 16000);
    const ttsRate = ttsInstance?.sampleRate || Number(env.SARVAM_SAMPLE_RATE || 24000);
    await session.start({
      agent: baseAgent,
      room: jobCtx.room,
      record: false,
      inputOptions: {
        participantIdentity: ctx.providerCallId,
        textEnabled: false,
        audioSampleRate: sttRate,
        audioNumChannels: 1,
      },
      outputOptions: {
        transcriptionEnabled: false,
        audioSampleRate: ttsRate,
        audioNumChannels: 1,
      },
    });
  } catch (err) {
    terminationReason = 'SESSION_START_FAILED';
    dialogue.notifyDisconnected();
    await cleanupResources();
    throw err;
  }

  sessionDeadline = setTimeout(() => {
    terminationReason = 'SESSION_DEADLINE_EXCEEDED';
    void dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'WATCHDOG' });
  }, sessionDeadlineMs);

  if (isLabSession && !labTelemetryTimer) {
    labTelemetryTimer = setInterval(() => {
      if (cleanedUp || !participantConnected) {
        clearInterval(labTelemetryTimer);
        labTelemetryTimer = null;
        return;
      }
      const diag = computeInboundAudioDiagnostics();
      if (diag.noMicAudioDetected) {
        lastDiagnosticWarning = 'NO_MICROPHONE_AUDIO_DETECTED';
      }
      void publishLabState('AUDIO_TELEMETRY');
    }, 1000);
    labTelemetryTimer.unref?.();
  }

  // Transport-aware session readiness (Phase 4B.1 Section 5):
  // - Browser Voice Lab (`BROWSER_VOICE_LAB`): waits for `CLIENT_AUDIO_READY` data-channel signal.
  // - SIP/PSTN (`SIP_PSTN`): NEVER waits for `CLIENT_AUDIO_READY`; waits for `sip.callStatus === 'active'`
  //   (suppressing ringing & early media), verifies inbound audio track readiness, and prevents duplicate greetings.
  const isRealWebRtcRoom = Boolean(jobCtx.room?.remoteParticipants instanceof Map);
  if (sessionTransportKind === SessionTransportKind.BROWSER_VOICE_LAB && isRealWebRtcRoom && participantConnected) {
    const callerParticipant = jobCtx.room.remoteParticipants.get(ctx.providerCallId);
    const callerAlreadyPublishedMic = (callerParticipant?.trackPublications?.size ?? 0) > 0;
    const readyWaitMs = callerAlreadyPublishedMic
      ? 350
      : Number(deps.clientAudioReadyTimeoutMs ?? env.VOICE_LAB_CLIENT_READY_TIMEOUT_MS ?? 5000);
    await Promise.race([
      clientAudioReadyPromise.then(() => new Promise(r => setTimeout(r, 25))),
      new Promise(r => setTimeout(r, readyWaitMs)),
    ]);
  } else if (isSipSession) {
    const sipRingTimeoutMs = Number(
      deps.sipRingingTimeoutMs ?? ((Number(env.CALLING_SIP_RINGING_TIMEOUT_SEC ?? 25) + 3) * 1000),
    );
    const sipMediaTimeoutMs = Number(deps.sipMediaReadyTimeoutMs ?? env.CALLING_SIP_MEDIA_READY_TIMEOUT_MS ?? 2500);
    const sipSettleMs = Number(deps.sipPostAnswerSettleMs ?? env.CALLING_SIP_POST_ANSWER_SETTLE_MS ?? 80);
    sipReadinessSummary = await awaitSipSessionReadiness({
      room: jobCtx.room,
      ctx,
      participant: lookupCallerParticipant(),
      expectedTrunkId: ctx.sipTrunkId || null,
      ringingTimeoutMs: sipRingTimeoutMs,
      mediaReadyTimeoutMs: sipMediaTimeoutMs,
      postAnswerSettleMs: sipSettleMs,
      requireInboundAudioTrack: deps.requireSipInboundTrack !== false,
      nowMs,
    });
    if (!sipReadinessSummary.ready) {
      terminationReason = sipReadinessSummary.failureCode || 'SIP_READINESS_FAILED';
      persistSessionForensics('SIP_READINESS_FAILED');
      const snapNow = dialogue.snapshot();
      if (snapNow.state !== 'CLOSING' && snapNow.state !== 'COMPLETED' && snapNow.state !== 'TERMINATED') {
        await dialogue.propose(
          sipReadinessSummary.outcome || 'CALL_FAILED',
          {},
          {
            recognitionSource: 'SYSTEM',
            ...(sipReadinessSummary.failureCode ? { failureReason: sipReadinessSummary.failureCode } : {}),
          },
        );
      }
      return {
        dialogue,
        agent: baseAgent,
        session,
        sttInstance,
        llmInstance,
        ttsInstance,
        usageTracker,
        interruptActiveSpeech,
        transportKind: sessionTransportKind,
        sipReadiness: sipReadinessSummary,
        completion: completionPromise,
      };
    }
    sipCallAnswered = true;
    if (sipAnsweredAtMs === null) {
      sipAnsweredAtMs = nowMs();
    }
    markConversationEstablished('SIP_CALL_ANSWERED_AND_MEDIA_READY');
  }

  persistSessionForensics('GREETING_STARTING');
  const greetingPlayed = participantConnected && greetingGate.claim() ? await dialogue.ask(speak) : false;
  if (!greetingPlayed && participantConnected) {
    terminationReason = lastProviderError ? 'GREETING_PROVIDER_ERROR' : 'GREETING_PLAYBACK_FAILED';
    persistSessionForensics('GREETING_FAILED');
    await publishLabState('GREETING_FAILED');
    if (readiness.liveBillable) {
      // Allow reliable data channel frame carrying `lastProviderError` to flush before closing room
      await new Promise(r => setTimeout(r, 120));
      void dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
    }
  } else if (greetingPlayed) {
    persistSessionForensics('GREETING_PLAYED');
    await publishLabState('GREETING_PLAYED');
  }

  return {
    dialogue,
    agent: baseAgent,
    session,
    sttInstance,
    llmInstance,
    ttsInstance,
    usageTracker,
    interruptActiveSpeech,
    transportKind: sessionTransportKind,
    sipReadiness: sipReadinessSummary,
    completion: completionPromise,
  };
}

export async function createLiveKitAgentDefinition(loadModules = null) {
  const [agentsMod, silero, livekit, sarvam, elevenlabs, openai] = loadModules
    ? await loadModules()
    : await Promise.all([
      import('@livekit/agents'),
      import('@livekit/agents-plugin-silero'),
      process.env.CALLING_SEMANTIC_TURN_DETECTOR === 'true'
        ? import('@livekit/agents-plugin-livekit')
        : Promise.resolve(null),
      import('@livekit/agents-plugin-sarvam'),
      import('@livekit/agents-plugin-elevenlabs'),
      import('@livekit/agents-plugin-openai'),
    ]);
  const { cli, defineAgent, llm, ServerOptions, stt, voice } = agentsMod;
  const definition = defineAgent({
    prewarm: async proc => {
      const isLiveMode = (process.env.VOICE_RUNTIME_MODE || '').toUpperCase() === 'LIVE_PROVIDER_WEBRTC';
      proc.userData.vad = await silero.VAD.load({
        sampleRate: 8000,
        minSilenceDuration: Number(process.env.CALLING_VAD_MIN_SILENCE_SEC ?? (isLiveMode ? 0.32 : 0.22)),
        activationThreshold: 0.55,
      });
    },
    entry: async jobCtx => {
      const started = await runWorkerEntry(jobCtx, {
        voice,
        tool: llm.tool,
        sttMod: stt,
        plugins: { silero, livekit, sarvam, elevenlabs, openai },
      });
      await started.completion;
    },
  });
  return { cli, definition, ServerOptions };
}

// Default export required by `@livekit/agents` child JobProcExecutor (`job_proc_lazy_main.js`)
const defaultExportDefinition = await (async () => {
  try {
    const { definition } = await createLiveKitAgentDefinition();
    return definition;
  } catch {
    return null;
  }
})();

export default defaultExportDefinition;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const lockPath = process.env.VOICE_WORKER_PID_LOCK || resolve(__dirname, '../.data/livekit-worker.pid');
  const releaseLock = acquireWorkerProcessLock(lockPath);
  const cleanupLock = () => releaseLock();
  // Defer SIGINT/SIGTERM to `@livekit/agents` cli.runApp() so active sessions and
  // child JobProcExecutor processes drain gracefully instead of being orphaned by
  // an immediate process.exit(0). The PID lock is always released on 'exit'.
  process.once('exit', cleanupLock);

  const { cli, ServerOptions } = await createLiveKitAgentDefinition();
  cli.runApp(
    new ServerOptions({
      agent: fileURLToPath(import.meta.url),
      agentName: process.env.LIVEKIT_AGENT_NAME || 'northstar-cod-agent',
      host: process.env.LIVEKIT_AGENT_HTTP_HOST || '127.0.0.1',
      numIdleProcesses: Number(process.env.LIVEKIT_WORKER_IDLE_PROCS ?? 1),
      initializeProcessTimeout: 30_000,
      shutdownProcessTimeout: Number(process.env.LIVEKIT_WORKER_SHUTDOWN_TIMEOUT_MS ?? 10_000),
    }),
  );
}
