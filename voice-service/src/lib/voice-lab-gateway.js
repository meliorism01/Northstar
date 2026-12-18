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
import { resolve } from 'node:path';
import { dispatchMetadata } from '../../profiles/northstar-cod-verify/agent.js';
import { inspectCredentialReadiness, loadVoiceServiceEnvFile } from './env-loader.js';
import {
  PROVIDER_COMPATIBILITY_MATRIX,
  ProviderReadinessError,
  resolveProviderProfile,
  resolveVoiceRuntimeReadiness,
  VoiceRuntimeMode,
} from './providers.js';
import {
  DEFAULT_BULBUL_V3_SPEAKER,
  DEFAULT_BULBUL_V4_SPEAKER,
  DEFAULT_SARVAM_STT_MODEL,
  DEFAULT_SARVAM_TTS_MODEL,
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

  return {
    enabled: true,
    budgetGuard,
    close() {
      budgetGuard.close();
    },

    async handle(method, pathname, bodyObj = null) {
      if (env === process.env) {
        loadVoiceServiceEnvFile(undefined, process.env, {
          overrideKeys: ['SARVAM_API_KEY', 'LIVE_BUDGET_LIMIT_INR', 'VOICE_PROVIDER_PROFILE', 'SARVAM_STT_MODEL', 'SARVAM_TTS_MODEL', 'SARVAM_SPEAKER'],
        });
        budgetGuard.updateSpendingLimit(Number(process.env.LIVE_BUDGET_LIMIT_INR ?? 0));
      }
      if (method === 'GET' && pathname === '/v1/dev/voice-lab/readiness') {
        const lk = await probeLiveKitServer();
        const budget = budgetGuard.status();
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
        return [200, {
          ok: true,
          voiceLabEnabled: true,
          telephonyStatus: VoiceRuntimeMode.TELEPHONY_DISABLED,
          liveKit: {
            wsUrl: liveKitConfig().wsUrl,
            reachable: lk.reachable,
            status: lk.reason,
          },
          activeWorkerDefaultMode: env.VOICE_RUNTIME_MODE || VoiceRuntimeMode.LOCAL_WEBRTC_FAKE_PROVIDERS,
          configuredLiveModels,
          credentialReadiness,
          liveProviderReadiness: liveReadiness,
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
          },
          exposureEstimate,
          budgetStatus: budget,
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
            budgetGuard.settleSession(callSessionId, 0, 'ABORTED');
          }
          return [503, {
            error: 'LIVEKIT_DISPATCH_FAILED',
            message: 'Failed to initialize local LiveKit room or agent dispatch.',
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
          budgetGuard.settleSession(String(bodyObj.callSessionId), Number(bodyObj.actualInr || 0), 'COMMITTED');
        }
        return [200, { ok: true, roomName: targetRoom, cleanedUp: true }];
      }

      if (method === 'POST' && pathname === '/v1/dev/voice-lab/emergency-stop') {
        const snap = budgetGuard.triggerEmergencyShutdown(bodyObj?.reason || 'VOICE_LAB_EMERGENCY_SHUTDOWN');
        return [200, { ok: true, budgetStatus: snap }];
      }

      return null;
    },
  };
}
