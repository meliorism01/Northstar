/**
 * Isolated developer-only Voice Lab room provisioner on the Node voice gateway.
 *
 * Security invariants:
 * - Disabled unless `VOICE_LAB_ENABLED === 'true'` and never enabled in production (`NODE_ENV === 'production'`).
 * - Requires HMAC `X-Northstar-Signature` authentication from Spring Boot.
 * - Mints short-lived (120s), single-room (`voice-lab-*`) participant tokens only; never returns secrets.
 * - Never invokes `SipClient` or originates PSTN/SIP calls (`TELEPHONY_DISABLED`).
 * - Never silently falls back from `LIVE_PROVIDER_WEBRTC` to fake providers.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { dispatchMetadata } from '../../profiles/northstar-cod-verify/agent.js';
import { inspectCredentialReadiness, loadVoiceServiceEnvFile, redactSensitiveText, VOICE_DOTENV_AUTHORITATIVE_KEYS } from './env-loader.js';
import { runLiveKitVobizPreflight } from './cloud-preflight.js';
import {
  PROVIDER_COMPATIBILITY_MATRIX,
  ProviderReadinessError,
  resolveProviderProfile,
  resolveVoiceRuntimeReadiness,
  synthesizeSpeechEnvelopePcm,
  VoiceRuntimeMode,
} from './providers.js';
import {
  buildPcm16WavBuffer,
  DEFAULT_BULBUL_V3_SPEAKER,
  DEFAULT_BULBUL_V4_SPEAKER,
  DEFAULT_SARVAM_STT_MODEL,
  DEFAULT_SARVAM_TTS_MODEL,
  runSarvamStageCDiagnostic,
  STAGE_C_DIAGNOSTIC_SENTENCE,
} from './sarvam-adapters.js';
import {
  computeConservativeMaxExposure,
  DEFAULT_PRICING_CONFIG,
  INITIAL_CONTROLLED_TEST_LIMITS,
  openLiveBudgetGuard,
} from './usage-cost.js';

const LAB_ROOM_PATTERN = /^voice-lab-[a-z0-9-]{8,64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function createVoiceLabGatewayHandler({
  secret,
  env = process.env,
  budgetLedgerPath = null,
  sdk = () => import('livekit-server-sdk'),
  preflightDeps = {},
} = {}) {
  const isEnabled = env.VOICE_LAB_ENABLED === 'true' && (env.NODE_ENV || 'development') !== 'production';
  if (!isEnabled) {
    return {
      enabled: false,
      close() {},
      async handle() { return null; },
    };
  }

  const resolvedBudgetPath = budgetLedgerPath ||
    env.VOICE_BUDGET_LEDGER_PATH ||
    resolve(process.cwd(), '.data/live-budget-guard.sqlite');

  const budgetGuard = openLiveBudgetGuard(resolvedBudgetPath, {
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
    // Explicitly 0.00 INR by default — no paid inference authorized
    cumulativeSpendingLimitInr: Number(env.LIVE_BUDGET_LIMIT_INR ?? 0),
  });

  function liveKitConfig() {
    const wsUrl = env.LIVEKIT_URL || 'ws://127.0.0.1:7880';
    const httpUrl = wsUrl.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
    const apiKey = env.LIVEKIT_API_KEY || '';
    const apiSecret = env.LIVEKIT_API_SECRET || '';
    return { wsUrl, httpUrl, apiKey, apiSecret };
  }

  async function probeLiveKitServer() {
    const { httpUrl, apiKey, apiSecret } = liveKitConfig();
    if (!apiKey || !apiSecret) {
      return { reachable: false, reason: 'MISSING_LIVEKIT_DEV_KEYS' };
    }
    try {
      const { RoomServiceClient } = await sdk();
      const client = new RoomServiceClient(httpUrl, apiKey, apiSecret);
      await client.listRooms([]);
      return { reachable: true, reason: 'OK' };
    } catch (err) {
      return { reachable: false, reason: err?.message ? 'UNREACHABLE' : 'ERROR' };
    }
  }

  async function probeWorkerHealth() {
    const workerHealthUrl = env.VOICE_WORKER_HEALTH_URL || 'http://127.0.0.1:8081/';
    try {
      const res = await fetch(workerHealthUrl, { signal: AbortSignal.timeout(1500) });
      return { reachable: res.ok, status: res.ok ? 'OK' : `HTTP_${res.status}` };
    } catch {
      return { reachable: false, status: 'UNREACHABLE' };
    }
  }

  return {
    enabled: true,
    budgetGuard,
    close() {
      budgetGuard.close();
    },

    async handle(method, pathname, bodyObj = null) {
      if (env === process.env && process.env.VOICE_CAMPAIGN_LOCK_LIMITS !== 'true') {
        loadVoiceServiceEnvFile(undefined, process.env, {
          overrideKeys: VOICE_DOTENV_AUTHORITATIVE_KEYS,
        });
        budgetGuard.updateSpendingLimit(Number(process.env.LIVE_BUDGET_LIMIT_INR ?? 0));
      }
      if (method === 'GET' && pathname === '/v1/dev/voice-lab/readiness') {
        const [lk, workerHealth] = await Promise.all([probeLiveKitServer(), probeWorkerHealth()]);
        const budget = budgetGuard.status();
        const budgetHistory = budgetGuard.listHistory(10);
        const credentialReadiness = inspectCredentialReadiness(env);
        let liveReadiness = { ready: false, code: 'UNCHECKED' };
        let configuredLiveModels = null;
        try {
          const prof = resolveProviderProfile(env);
          const sttModel = env.SARVAM_STT_MODEL || DEFAULT_SARVAM_STT_MODEL;
          const ttsModel = env.SARVAM_TTS_MODEL || DEFAULT_SARVAM_TTS_MODEL;
          configuredLiveModels = {
            profile: prof.profile,
            sttModel,
            sttMode: env.SARVAM_STT_MODE || 'codemix',
            ttsModel,
            ttsSpeaker: env.SARVAM_SPEAKER || (ttsModel === 'bulbul:v3' ? DEFAULT_BULBUL_V3_SPEAKER : DEFAULT_BULBUL_V4_SPEAKER),
            llmEnabled: prof.llmEnabled,
            llmModel: prof.llmEnabled ? (env.OPENAI_MODEL || 'gpt-4o-mini') : 'none:disabled',
          };
        } catch { /* reported in liveReadiness */ }
        try {
          resolveVoiceRuntimeReadiness({ ...env, VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC' }, budget);
          liveReadiness = { ready: true, code: 'READY' };
        } catch (err) {
          liveReadiness = {
            ready: false,
            code: err.code || 'NOT_READY',
            message: err.message,
          };
        }
        const exposureEstimate = computeConservativeMaxExposure(budget.limits, {
          sttModelKey: configuredLiveModels ? `sarvam:${configuredLiveModels.sttModel}` : 'sarvam:saaras:v4',
          llmModelKey: configuredLiveModels?.llmEnabled ? `openai:${configuredLiveModels.llmModel}` : 'none:disabled',
          ttsModelKey: configuredLiveModels ? `sarvam:${configuredLiveModels.ttsModel}` : 'sarvam:bulbul:v4-flash',
        });
        const offlineTelephonyPreflight = await runLiveKitVobizPreflight({
          offlineOnly: true,
          ...(env.NORTHSTAR_PILOT_ENV_PATH ? { pilotEnvPath: env.NORTHSTAR_PILOT_ENV_PATH } : {}),
          liveBudgetPath: resolvedBudgetPath,
          workerHealthFetch: async () => ({ ok: workerHealth.reachable, status: workerHealth.reachable ? 200 : 503 }),
          ...preflightDeps,
        });
        return [200, {
          ok: true,
          voiceLabEnabled: true,
          telephonyStatus: VoiceRuntimeMode.TELEPHONY_DISABLED,
          liveKit: {
            wsUrl: liveKitConfig().wsUrl,
            reachable: lk.reachable,
            status: lk.reason,
          },
          workerHealth,
          activeWorkerDefaultMode: env.VOICE_RUNTIME_MODE || VoiceRuntimeMode.LOCAL_WEBRTC_FAKE_PROVIDERS,
          configuredLiveModels,
          credentialReadiness,
          liveProviderReadiness: liveReadiness,
          telephonyPreflight: offlineTelephonyPreflight,
          compatibilityMatrix: PROVIDER_COMPATIBILITY_MATRIX,
          pricingSnapshot: {
            snapshotDate: DEFAULT_PRICING_CONFIG.snapshotDate,
            usdToInr: DEFAULT_PRICING_CONFIG.usdToInr,
            routineVerificationSuccessRate: DEFAULT_PRICING_CONFIG.routineVerificationSuccessRate,
            rates: {
              sarvamSttPerMinInr: 0.49,
              bulbulV4FlashPer1kCharsInr: 2.0,
              bulbulV3Per1kCharsInr: 3.0,
            },
            stageCDiagnosticEstimate: {
              sentence: STAGE_C_DIAGNOSTIC_SENTENCE,
              characters: STAGE_C_DIAGNOSTIC_SENTENCE.length,
              singleStreamInr: Number(((STAGE_C_DIAGNOSTIC_SENTENCE.length * 2.0) / 1000).toFixed(4)),
            },
          },
          exposureEstimate,
          budgetStatus: budget,
          budgetHistory,
        }];
      }

      if (method === 'POST' && pathname === '/v1/dev/voice-lab/rooms') {
        if (!bodyObj || typeof bodyObj !== 'object') {
          return [400, { error: 'INVALID_REQUEST', message: 'JSON body required' }];
        }
        const requestedMode = String(bodyObj.mode || '').toUpperCase();
        if (requestedMode === VoiceRuntimeMode.TELEPHONY_DISABLED || requestedMode === 'TELEPHONY') {
          return [403, {
            error: 'TELEPHONY_DISABLED',
            message: 'Browser Voice Lab cannot initiate SIP or PSTN calls.',
          }];
        }

        const budget = budgetGuard.status();
        let readiness;
        try {
          readiness = resolveVoiceRuntimeReadiness(
            { ...env, VOICE_RUNTIME_MODE: requestedMode },
            budget,
          );
        } catch (err) {
          if (err instanceof ProviderReadinessError) {
            return [403, { error: err.code, message: err.message, details: err.details }];
          }
          throw err;
        }

        const { roomName, providerCallId, merchantId, orderId, callSessionId, callAttemptId, lang, ttlSeconds } = bodyObj;
        if (!LAB_ROOM_PATTERN.test(String(roomName || '')) ||
            typeof providerCallId !== 'string' || !providerCallId.startsWith('lab-caller-') ||
            ![merchantId, orderId, callSessionId, callAttemptId].every(id => UUID_PATTERN.test(String(id || ''))) ||
            !['en-IN', 'hi-IN'].includes(lang)) {
          return [400, { error: 'INVALID_LAB_BINDING', message: 'Invalid synthetic lab session parameters' }];
        }

        if (readiness.liveBillable) {
          const reservation = budgetGuard.reserveSession(callSessionId);
          if (!reservation.allowed) {
            return [403, { error: reservation.code, message: 'Live budget guard rejected session reservation' }];
          }
        }

        const { wsUrl, httpUrl, apiKey, apiSecret } = liveKitConfig();
        if (!apiKey || !apiSecret) {
          return [503, {
            error: 'LIVEKIT_CREDENTIALS_MISSING',
            message: 'Local LiveKit development credentials are not configured on voice-service.',
          }];
        }

        const { AccessToken, AgentDispatchClient, RoomServiceClient } = await sdk();
        const roomClient = new RoomServiceClient(httpUrl, apiKey, apiSecret);
        const dispatchClient = new AgentDispatchClient(httpUrl, apiKey, apiSecret);
        const boundedTtl = Math.min(180, Math.max(30, Number(ttlSeconds || 120)));

        await roomClient.createRoom({
          name: roomName,
          emptyTimeout: 60,
          departureTimeout: 15,
          maxParticipants: 3,
        });

        try {
          const metadata = dispatchMetadata(
            {
              merchantId,
              orderId,
              callSessionId,
              callAttemptId,
              lang,
              providerAccount: env.CALLING_PROVIDER_ACCOUNT || 'default',
              labSession: true,
              labRuntimeMode: readiness.mode,
            },
            roomName,
            providerCallId,
            secret,
          );
          const agentName = env.LIVEKIT_AGENT_NAME || 'northstar-cod-agent';
          const dispatch = await dispatchClient.createDispatch(roomName, agentName, { metadata });

          const at = new AccessToken(apiKey, apiSecret, {
            identity: providerCallId,
            name: 'Voice Lab Developer',
            ttl: `${boundedTtl}s`,
          });
          at.addGrant({
            roomJoin: true,
            room: roomName,
            canPublish: true,
            canSubscribe: true,
            canPublishData: true,
          });
          const participantToken = await at.toJwt();

          return [201, {
            ok: true,
            mode: readiness.mode,
            providerProfile: readiness.providerProfile,
            selectedModels: readiness.selectedModels,
            simulatedProviders: readiness.simulatedProviders,
            wsUrl,
            roomName,
            dispatchId: dispatch?.id || null,
            participantIdentity: providerCallId,
            participantToken,
            ttlSeconds: boundedTtl,
            expiresAt: new Date(Date.now() + boundedTtl * 1000).toISOString(),
          }];
        } catch (err) {
          try { await roomClient.deleteRoom(roomName); } catch { /* ignore */ }
          if (readiness.liveBillable) {
            budgetGuard.releaseUnusedReservation(callSessionId, 'LIVEKIT_DISPATCH_FAILED', 'WORKER_STARTUP_FAILED');
          }
          return [503, {
            error: 'LIVEKIT_DISPATCH_FAILED',
            message: 'Failed to initialize local LiveKit room or agent dispatch.',
          }];
        }
      }

      if (method === 'POST' && pathname === '/v1/dev/voice-lab/tts-diagnostic') {
        const requestedDiagMode = String(bodyObj?.mode || 'STAGE_C_SARVAM_WS').toUpperCase();
        const text = STAGE_C_DIAGNOSTIC_SENTENCE;
        const sampleRate = 24000;

        if (requestedDiagMode === 'STAGE_B_FAKE') {
          const pcm = synthesizeSpeechEnvelopePcm(text, sampleRate, 1350);
          const wavBuffer = buildPcm16WavBuffer(pcm, sampleRate, 1);
          return [200, {
            ok: true,
            mode: 'STAGE_B_FAKE',
            text,
            characters: text.length,
            sampleRate,
            durationSeconds: 1.35,
            wavBytes: wavBuffer.byteLength,
            wavBase64: wavBuffer.toString('base64'),
            estimatedCostInr: 0,
            cloudBillable: false,
          }];
        }

        const sarvamMode = requestedDiagMode === 'STAGE_C_SARVAM_REST'
          ? 'rest'
          : (requestedDiagMode === 'STAGE_C_SARVAM_COMPARE' ? 'compare' : 'ws');
        const ttsModel = env.SARVAM_TTS_MODEL || DEFAULT_SARVAM_TTS_MODEL;
        const ttsSpeaker = env.SARVAM_SPEAKER || (ttsModel === 'bulbul:v3' ? DEFAULT_BULBUL_V3_SPEAKER : DEFAULT_BULBUL_V4_SPEAKER);
        const ratePer1k = ttsModel === 'bulbul:v3' ? 3.0 : 2.0;
        const callsCount = sarvamMode === 'compare' ? 2 : 1;
        const estCostInr = Number(((text.length * ratePer1k * callsCount) / 1000).toFixed(6));

        if (budgetGuard.limits.blockDiagnostics) {
          return [403, {
            error: 'DIAGNOSTICS_BLOCKED_IN_CAMPAIGN',
            message: 'Paid Stage C TTS diagnostics are disabled during this campaign so all 5 attempts and INR 20.00 remain reserved exclusively for manual human conversations.',
          }];
        }
        if (bodyObj?.authorizePaidTts !== true) {
          return [403, {
            error: 'LIVE_TTS_DIAGNOSTIC_NOT_AUTHORIZED',
            message: `Explicit authorization required for Stage C Sarvam TTS diagnostic (estimated cost: INR ${estCostInr.toFixed(3)} for ${text.length} chars).`,
            details: { estimatedCostInr: estCostInr, characters: text.length, model: ttsModel, speaker: ttsSpeaker },
          }];
        }

        const diagSessionId = `tts-diag-${randomUUID()}`;
        const reserveRes = budgetGuard.reserveSession(
          diagSessionId,
          Math.max(0.05, estCostInr),
          Math.floor(Date.now() / 1000),
          { sessionKind: 'TTS_DIAGNOSTIC' },
        );
        if (!reserveRes.allowed) {
          return [403, {
            error: reserveRes.code,
            message: `Live budget guard blocked Stage C TTS diagnostic [${reserveRes.code}]`,
          }];
        }

        try {
          const diag = await runSarvamStageCDiagnostic({
            apiKey: env.SARVAM_API_KEY || '',
            text,
            mode: sarvamMode,
            model: ttsModel,
            speaker: ttsSpeaker,
            targetLanguageCode: 'hi-IN',
            sampleRate,
            ...(env.SARVAM_BASE_HTTP_URL ? { baseHttpUrl: env.SARVAM_BASE_HTTP_URL } : {}),
            ...(env.SARVAM_BASE_WS_URL ? { baseWsUrl: env.SARVAM_BASE_WS_URL } : {}),
            authorizeLiveSpend: true,
            onProviderRequest: () => {
              budgetGuard.recordLifecycleStage(diagSessionId, 'PROVIDER_REQUEST_INITIATED', {
                providerRequestInitiated: true,
                potentiallyBillable: true,
              });
            },
          });

          budgetGuard.recordLifecycleStage(diagSessionId, 'AUDIO_GENERATED', { audioGenerated: true });
          const outFile = resolve(dirname(resolvedBudgetPath), 'diagnostics/sarvam-stage-c-latest.wav');
          mkdirSync(dirname(outFile), { recursive: true });
          writeFileSync(outFile, diag.wavBuffer);
          budgetGuard.settleSession(diagSessionId, diag.estimatedCostInr, 'COMMITTED');

          return [200, {
            ok: true,
            mode: requestedDiagMode,
            text: diag.text,
            characters: diag.characters,
            model: diag.model,
            speaker: diag.speaker,
            sampleRate: diag.sampleRate,
            durationSeconds: diag.durationSeconds,
            peakRms: diag.peakRms,
            frameCount: diag.frameCount,
            nonSilentFrameCount: diag.nonSilentFrameCount,
            firstFrameLatencyMs: diag.firstFrameLatencyMs,
            wavBytes: diag.wavBytes,
            wavBase64: diag.wavBuffer.toString('base64'),
            savedWavPath: outFile,
            estimatedCostInr: diag.estimatedCostInr,
            comparison: diag.comparison,
            budgetStatus: budgetGuard.status(),
          }];
        } catch (err) {
          const existing = budgetGuard.getReservation(diagSessionId);
          if (existing && existing.provider_request_initiated === 0 && existing.potentially_billable === 0) {
            budgetGuard.releaseUnusedReservation(diagSessionId, err?.code || 'PRE_REQUEST_ERROR', 'WORKER_STARTUP_FAILED');
          } else {
            budgetGuard.settleSession(diagSessionId, estCostInr, 'ABORTED');
          }
          return [502, {
            error: err?.code || 'SARVAM_TTS_DIAGNOSTIC_FAILED',
            message: redactSensitiveText(String(err?.message || 'Sarvam TTS diagnostic failed'), env).slice(0, 260),
          }];
        }
      }

      const deleteMatch = pathname.match(/^\/v1\/dev\/voice-lab\/rooms\/(voice-lab-[a-z0-9-]{8,64})$/);
      if (method === 'DELETE' && deleteMatch) {
        const targetRoom = deleteMatch[1];
        const { httpUrl, apiKey, apiSecret } = liveKitConfig();
        if (apiKey && apiSecret) {
          try {
            const { RoomServiceClient } = await sdk();
            const roomClient = new RoomServiceClient(httpUrl, apiKey, apiSecret);
            await roomClient.deleteRoom(targetRoom);
          } catch {
            // Room may already be deleted by worker cleanup
          }
        }
        if (bodyObj?.callSessionId) {
          const sid = String(bodyObj.callSessionId);
          const hasExplicitActual = bodyObj.actualInr !== undefined && bodyObj.actualInr !== null;
          const actualInr = Number(bodyObj.actualInr || 0);
          const existing = budgetGuard.getReservation(sid);
          if (existing && existing.status === 'ACTIVE' &&
              existing.provider_request_initiated === 0 &&
              existing.potentially_billable === 0 &&
              actualInr <= 0) {
            budgetGuard.releaseUnusedReservation(sid, 'STOPPED_BEFORE_PROVIDER_REQUEST', 'WORKER_STARTUP_FAILED');
          } else if (hasExplicitActual) {
            budgetGuard.settleSession(sid, actualInr, 'COMMITTED');
          }
        }
        return [200, { ok: true, roomName: targetRoom, cleanedUp: true }];
      }

      if ((method === 'GET' || method === 'POST') && pathname === '/v1/dev/voice-lab/telephony-preflight') {
        const checkLiveCloud = bodyObj?.liveCloud === true;
        const report = await runLiveKitVobizPreflight({
          offlineOnly: !checkLiveCloud,
          ...(env.NORTHSTAR_PILOT_ENV_PATH ? { pilotEnvPath: env.NORTHSTAR_PILOT_ENV_PATH } : {}),
          liveBudgetPath: resolvedBudgetPath,
          ...preflightDeps,
        });
        return [200, { ok: true, preflight: report }];
      }

      if (method === 'POST' && pathname === '/v1/dev/voice-lab/emergency-stop') {
        const snap = budgetGuard.triggerEmergencyShutdown(bodyObj?.reason || 'VOICE_LAB_EMERGENCY_SHUTDOWN');
        return [200, { ok: true, budgetStatus: snap }];
      }

      return null;
    },
  };
}
