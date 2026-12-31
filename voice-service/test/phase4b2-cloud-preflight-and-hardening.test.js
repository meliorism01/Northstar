import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { AccessToken } from 'livekit-server-sdk';
import { dispatchMetadata, readDispatch } from '../profiles/northstar-cod-verify/agent.js';
import { formatPreflightHumanReport, runPreflightCli } from '../scripts/livekit-vobiz-preflight.mjs';
import {
  isExpectedVobizDomain,
  parseSipHostAndPort,
  PreflightStatus,
  runLiveKitVobizPreflight,
} from '../src/lib/cloud-preflight.js';
import {
  buildIsolatedProfileEnv,
  inspectCredentialReadiness,
  isValidLiveKitCloudUrl,
  isValidLocalLiveKitUrl,
  loadVoiceServiceEnvFile,
  maskPhoneForDisplay,
  normalizeLiveKitHttpUrl,
  redactSensitiveText,
  resolveDefaultPilotEnvPath,
  VoiceEnvironmentProfile,
} from '../src/lib/env-loader.js';
import { signPayload } from '../src/lib/signature.js';
import {
  classifySipDisconnectOrFailure,
  classifySipOriginationError,
  hasSubscribedInboundAudio,
} from '../src/lib/sip-lifecycle.js';
import {
  hasPlausibleSpokenRecipientIdentity,
  verifySpokenRecipientIdentity,
} from '../src/lib/spoken-reference.js';
import {
  createTelephonyConcurrencyTracker,
  detectSipDeploymentTopology,
  openPstnPilotGuard,
  SipDeploymentTopology,
  TelephonyPolicyError,
} from '../src/lib/telephony-config.js';
import { openLiveBudgetGuard } from '../src/lib/usage-cost.js';
import { acquireWorkerProcessLock, runWorkerEntry } from '../src/livekit-worker.js';
import { createGateway, liveKitProvider } from '../src/server.js';

const WH_SECRET = 'wh_phase4b2_cloud_preflight_secret_min_32_bytes_01';
const EV_SECRET = 'ev_phase4b2_cloud_preflight_secret_min_32_bytes_02';
const LK_API_KEY = 'APIphase4b2SyntheticKey99';
const LK_API_SECRET = 'lk_phase4b2_synthetic_cloud_secret_32bytes_min_ok';
const SARVAM_KEY = 'sv_phase4b2_synthetic_sarvam_key_9988';

function createMockSdk({
  roomsResponse = () => [],
  trunksResponse = () => [],
  createDispatchImpl = async () => ({ id: 'disp_1' }),
  createSipParticipantImpl = async () => ({ sipParticipantId: 'sp_1' }),
  deleteRoomImpl = async () => {},
} = {}) {
  class MockRoomServiceClient {
    constructor(host, key, secret, opts) {
      this.host = host;
      this.key = key;
      this.secret = secret;
      this.opts = opts;
    }
    async listRooms(names) {
      return roomsResponse(names, this);
    }
    async deleteRoom(roomName) {
      return deleteRoomImpl(roomName, this);
    }
    async getParticipant(room, identity) {
      return { identity, attributes: { 'sip.callID': 'call_1' } };
    }
  }

  class MockSipClient {
    constructor(host, key, secret, opts) {
      this.host = host;
      this.key = key;
      this.secret = secret;
      this.opts = opts;
    }
    async listSipOutboundTrunk(filter) {
      return trunksResponse(filter, this);
    }
    async createSipParticipant(trunkId, phone, roomName, opts) {
      return createSipParticipantImpl(trunkId, phone, roomName, opts, this);
    }
  }

  class MockAgentDispatchClient {
    constructor(host, key, secret, opts) {
      this.host = host;
      this.key = key;
      this.secret = secret;
      this.opts = opts;
    }
    async createDispatch(roomName, agentName, opts) {
      return createDispatchImpl(roomName, agentName, opts, this);
    }
    async deleteDispatch() {}
  }

  return async () => ({
    AccessToken,
    RoomServiceClient: MockRoomServiceClient,
    SipClient: MockSipClient,
    AgentDispatchClient: MockAgentDispatchClient,
  });
}

function baseValidCloudEnv(overrides = {}) {
  return {
    LIVEKIT_URL: 'wss://northstar-cod-test.livekit.cloud',
    LIVEKIT_API_KEY: LK_API_KEY,
    LIVEKIT_API_SECRET: LK_API_SECRET,
    LIVEKIT_SIP_TRUNK_ID_VOBIZ: 'ST_vobizTrialTrunk01',
    CALLING_SIP_CALLER_ID: '+918045671234',
    CALLING_PROVISIONED_CALLER_IDS: '+918045671234',
    CALLING_PILOT_ALLOWLIST_E164: '+919876543210',
    VOBIZ_SIP_DOMAIN: 'outbound.sip.vobiz.ai',
    VOBIZ_KYC_STATUS: 'UNVERIFIED',
    VOBIZ_TRIAL_OUTBOUND_ELIGIBLE: 'UNVERIFIED',
    LIVEKIT_CLOUD_DATA_REGION: 'us',
    CALLING_SIP_DESTINATION_COUNTRY: 'in',
    CALLING_PROVIDER: 'SANDBOX',
    CALLING_DISPATCH_MODE: 'DRY_RUN',
    CALLING_TELEPHONY_ENABLED: 'false',
    CALLING_PSTN_PILOT_MODE: 'false',
    CALLING_PILOT_BUDGET_LIMIT_INR: '0',
    SARVAM_API_KEY: SARVAM_KEY,
    CALLING_WEBHOOK_SECRET: WH_SECRET,
    CALLING_EVIDENCE_SECRET: EV_SECRET,
    ...overrides,
  };
}

function validVobizTrunkRecord(overrides = {}) {
  return {
    sipTrunkId: 'ST_vobizTrialTrunk01',
    name: 'NORTHSTAR Vobiz Trial Outbound',
    address: 'outbound.sip.vobiz.ai:5060',
    destinationCountry: 'in',
    numbers: ['+918045671234'],
    authUsername: 'vobiz_sip_user_01',
    transport: 0, // SIP_TRANSPORT_AUTO
    mediaEncryption: 1, // SIP_MEDIA_ENCRYPT_ALLOW
    ...overrides,
  };
}

test('URL validation, 4-profile environment isolation, Sarvam reuse, and secret/phone redaction', () => {
  // Multi-label LiveKit Cloud URLs pass; suffix-spoofing & embedded credentials fail
  assert.equal(isValidLiveKitCloudUrl('wss://proj-123.livekit.cloud'), true);
  assert.equal(isValidLiveKitCloudUrl('wss://proj-123.india.rtc.livekit.cloud'), true);
  assert.equal(isValidLiveKitCloudUrl('ws://proj-123.livekit.cloud'), false);
  assert.equal(isValidLiveKitCloudUrl('wss://livekit.cloud'), false);
  assert.equal(isValidLiveKitCloudUrl('wss://user:pass@proj.livekit.cloud'), false);
  assert.equal(isValidLiveKitCloudUrl('wss://proj.livekit.cloud.attacker.example'), false);
  assert.equal(isValidLiveKitCloudUrl(':::invalid-url:::'), false);
  assert.equal(isValidLiveKitCloudUrl(''), false);
  assert.equal(detectSipDeploymentTopology({ LIVEKIT_URL: 'wss://proj.livekit.cloud.attacker.example' }),
    SipDeploymentTopology.LOCAL_LOOPBACK_NO_SIP_DAEMON);

  assert.equal(isValidLocalLiveKitUrl('ws://127.0.0.1:7880'), true);
  assert.equal(isValidLocalLiveKitUrl('ws://localhost:7880'), true);
  assert.equal(isValidLocalLiveKitUrl('wss://127.0.0.1:7880'), false);
  assert.equal(isValidLocalLiveKitUrl('ws://user:pw@127.0.0.1:7880'), false);
  assert.equal(isValidLocalLiveKitUrl(':::invalid-local-url:::'), false);
  assert.equal(isValidLocalLiveKitUrl(null), false);
  assert.equal(normalizeLiveKitHttpUrl('WSS://proj.livekit.cloud'), 'https://proj.livekit.cloud');
  assert.equal(normalizeLiveKitHttpUrl('WS://127.0.0.1:7880'), 'http://127.0.0.1:7880');
  assert.equal(normalizeLiveKitHttpUrl(''), '');

  // Phone masking & secret redaction
  assert.equal(maskPhoneForDisplay('+919876543210'), '+91******3210');
  assert.equal(maskPhoneForDisplay('123'), '[REDACTED_PHONE]');
  assert.equal(maskPhoneForDisplay(''), null);

  const envWithSecrets = baseValidCloudEnv({ VOBIZ_SIP_PASSWORD: 'superSecretSipPassword99' });
  const scrubbed = redactSensitiveText(
    `Auth failed for ${LK_API_KEY} secret=${LK_API_SECRET} sarvam=${SARVAM_KEY} sipPw=superSecretSipPassword99 Bearer tok_abc123 phone +919876543210 and 918045671234`,
    envWithSecrets,
  );
  assert.equal(scrubbed.includes(LK_API_SECRET), false);
  assert.equal(scrubbed.includes(LK_API_KEY), false);
  assert.equal(scrubbed.includes(SARVAM_KEY), false);
  assert.equal(scrubbed.includes('superSecretSipPassword99'), false);
  assert.equal(scrubbed.includes('9876543210'), false);
  assert.equal(scrubbed.includes('8045671234'), false);
  assert.equal(scrubbed.includes('+91******3210'), true);

  // Temp env files to prove isolation across LOCAL_DEV, LOCAL_VOICE_LAB, CLOUD_PREFLIGHT, AUTHORIZED_PSTN_PILOT
  const tmp = mkdtempSync(join(tmpdir(), 'ns-p4b2-env-'));
  try {
    const serverEnv = join(tmp, 'server.env');
    const labEnv = join(tmp, 'voice-lab.env');
    const voiceEnv = join(tmp, 'voice.env');
    const pilotEnv = join(tmp, 'voice-pilot.env');

    writeFileSync(serverEnv, `CALLING_WEBHOOK_SECRET=${WH_SECRET}\nNORTHSTAR_BACKEND_URL=http://127.0.0.1:8080\n`);
    writeFileSync(labEnv, `LIVEKIT_URL=ws://127.0.0.1:7880\nLIVEKIT_API_KEY=APInorthstarlocal\nLIVEKIT_API_SECRET=nslocal_0123456789abcdef0123456789abcdef\nCALLING_EVIDENCE_SECRET=${EV_SECRET}\n`);
    writeFileSync(voiceEnv, [
      'VOICE_PROVIDER_PROFILE=SARVAM_ONLY',
      `SARVAM_API_KEY=${SARVAM_KEY}`,
      'SARVAM_STT_MODEL=saaras:v4',
      'SARVAM_TTS_MODEL=bulbul:v4-flash',
      'LIVEKIT_URL=wss://accidental-cloud-override.livekit.cloud',
      'CALLING_TELEPHONY_ENABLED=true',
    ].join('\n'));
    writeFileSync(pilotEnv, [
      'export LIVEKIT_URL="wss://northstar-pilot-proj.india.rtc.livekit.cloud"',
      `LIVEKIT_API_KEY='${LK_API_KEY}'`,
      `LIVEKIT_API_SECRET=${LK_API_SECRET}`,
      'LIVEKIT_SIP_TRUNK_ID_VOBIZ=ST_vobizTrialTrunk01',
      'CALLING_SIP_CALLER_ID=+918045671234',
      'CALLING_PROVISIONED_CALLER_IDS=+918045671234',
      'CALLING_PILOT_ALLOWLIST_E164=+919876543210',
      'VOBIZ_SIP_DOMAIN=',
      'CALLING_TELEPHONY_ENABLED=true',
      'CALLING_PSTN_PILOT_MODE=true',
    ].join('\n'));

    assert.equal(resolveDefaultPilotEnvPath({ NORTHSTAR_PILOT_ENV_PATH: pilotEnv }), pilotEnv);
    assert.equal(resolveDefaultPilotEnvPath({}).endsWith('voice-pilot.env'), true);

    const localDevSnap = buildIsolatedProfileEnv({
      profile: 'UNKNOWN_FALLBACK_PROFILE',
      baseEnv: { LIVEKIT_URL: 'wss://cloud-should-be-reset.livekit.cloud' },
      serverEnvPath: serverEnv,
      voiceLabEnvPath: labEnv,
      voiceEnvPath: voiceEnv,
      pilotEnvPath: pilotEnv,
    });
    assert.equal(localDevSnap.profile, VoiceEnvironmentProfile.LOCAL_DEV);
    assert.equal(localDevSnap.env.LIVEKIT_URL, 'ws://127.0.0.1:7880');

    // 1. LOCAL_VOICE_LAB must keep ws://127.0.0.1:7880 and never load pilotEnv or accidental cloud URLs
    const labSnap = buildIsolatedProfileEnv({
      profile: VoiceEnvironmentProfile.LOCAL_VOICE_LAB,
      serverEnvPath: serverEnv,
      voiceLabEnvPath: labEnv,
      voiceEnvPath: voiceEnv,
      pilotEnvPath: pilotEnv,
    });
    assert.equal(labSnap.env.LIVEKIT_URL, 'ws://127.0.0.1:7880');
    assert.equal(labSnap.env.LIVEKIT_API_KEY, 'APInorthstarlocal');
    assert.equal(labSnap.env.CALLING_TELEPHONY_ENABLED, 'false');
    assert.equal(labSnap.env.CALLING_PSTN_PILOT_MODE, 'false');
    assert.equal(labSnap.env.SARVAM_API_KEY, SARVAM_KEY);
    assert.equal(labSnap.env.LIVEKIT_SIP_TRUNK_ID_VOBIZ, undefined);

    // loadVoiceServiceEnvFile in LOCAL_VOICE_LAB also blocks cloud keys from overwriting local lab targetEnv
    const targetLabEnv = {
      VOICE_ENV_PROFILE: 'LOCAL_VOICE_LAB',
      VOICE_LAB_ENABLED: 'true',
      LIVEKIT_URL: 'ws://127.0.0.1:7880',
    };
    loadVoiceServiceEnvFile(voiceEnv, targetLabEnv, { overrideKeys: ['SARVAM_API_KEY', 'LIVEKIT_URL'] });
    assert.equal(targetLabEnv.LIVEKIT_URL, 'ws://127.0.0.1:7880');
    assert.equal(targetLabEnv.CALLING_TELEPHONY_ENABLED, undefined);
    assert.equal(targetLabEnv.SARVAM_API_KEY, SARVAM_KEY);

    // 2. CLOUD_PREFLIGHT loads pilotEnv + reuses SARVAM_API_KEY & HMAC secrets, but hard-locks telephony OFF
    const preflightSnap = buildIsolatedProfileEnv({
      profile: VoiceEnvironmentProfile.CLOUD_PREFLIGHT,
      serverEnvPath: serverEnv,
      voiceLabEnvPath: labEnv,
      voiceEnvPath: voiceEnv,
      pilotEnvPath: pilotEnv,
    });
    assert.equal(preflightSnap.env.LIVEKIT_URL, 'wss://northstar-pilot-proj.india.rtc.livekit.cloud');
    assert.equal(preflightSnap.env.LIVEKIT_API_KEY, LK_API_KEY);
    assert.equal(preflightSnap.env.SARVAM_API_KEY, SARVAM_KEY);
    assert.equal(preflightSnap.env.CALLING_WEBHOOK_SECRET, WH_SECRET);
    assert.equal(preflightSnap.env.CALLING_EVIDENCE_SECRET, EV_SECRET);
    assert.equal(preflightSnap.env.CALLING_TELEPHONY_ENABLED, 'false');
    assert.equal(preflightSnap.env.CALLING_PSTN_PILOT_MODE, 'false');
    assert.equal(preflightSnap.env.CALLING_DISPATCH_MODE, 'DRY_RUN');

    // 3. AUTHORIZED_PSTN_PILOT keeps telephony OFF unless authorizeLivePilot: true
    const unauthPilotSnap = buildIsolatedProfileEnv({
      profile: VoiceEnvironmentProfile.AUTHORIZED_PSTN_PILOT,
      authorizeLivePilot: false,
      serverEnvPath: serverEnv,
      voiceLabEnvPath: labEnv,
      voiceEnvPath: voiceEnv,
      pilotEnvPath: pilotEnv,
    });
    assert.equal(unauthPilotSnap.env.CALLING_TELEPHONY_ENABLED, 'false');

    const authPilotSnap = buildIsolatedProfileEnv({
      profile: VoiceEnvironmentProfile.AUTHORIZED_PSTN_PILOT,
      authorizeLivePilot: true,
      serverEnvPath: serverEnv,
      voiceLabEnvPath: labEnv,
      voiceEnvPath: voiceEnv,
      pilotEnvPath: pilotEnv,
    });
    assert.equal(authPilotSnap.env.CALLING_TELEPHONY_ENABLED, 'true');
    assert.equal(authPilotSnap.env.CALLING_PSTN_PILOT_MODE, 'true');

    const credCheck = inspectCredentialReadiness(preflightSnap.env, { voiceEnvPath: voiceEnv });
    assert.equal(credCheck.cloudLiveKitCredentialsValid, true);
    assert.equal(credCheck.sarvamOnlyMicrophoneTestReadyExceptBudget, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Read-only LiveKit Cloud + Vobiz preflight covers all 7 status states and all error/rejection branches without leaking secrets', async () => {
  assert.deepEqual(parseSipHostAndPort('outbound.sip.vobiz.ai:5061'), { valid: true, host: 'outbound.sip.vobiz.ai', port: 5061 });
  assert.equal(parseSipHostAndPort('sip:user@outbound.sip.vobiz.ai').valid, false);
  assert.equal(parseSipHostAndPort('outbound.sip.vobiz.ai:99999').valid, false);
  assert.equal(isExpectedVobizDomain('outbound.sip.vobiz.ai', 'outbound.sip.vobiz.ai:5060'), true);
  assert.equal(isExpectedVobizDomain('other.sip.vobiz.ai', 'outbound.sip.vobiz.ai'), false);
  assert.equal(isExpectedVobizDomain('trunk.pstn.twilio.com', ''), false);

  const okDns = async () => ({ address: '203.0.113.10', family: 4 });
  const okWorker = async () => ({ ok: true, status: 200 });

  // 1. CONFIGURATION_VALID (offlineOnly)
  const offlineRes = await runLiveKitVobizPreflight({
    env: baseValidCloudEnv(),
    sdk: createMockSdk(),
    dnsLookup: okDns,
    workerHealthFetch: okWorker,
    offlineOnly: true,
    liveBudgetPath: null,
    pilotLedgerPath: null,
  });
  assert.equal(offlineRes.overallStatus, PreflightStatus.CONFIGURATION_VALID);
  assert.equal(offlineRes.callsPlaced, 0);

  // 2. CLOUD_AUTHENTICATED (skipTrunkCheck)
  const authOnlyRes = await runLiveKitVobizPreflight({
    env: baseValidCloudEnv(),
    sdk: createMockSdk({ roomsResponse: () => [{ name: 'voice-lab-123' }] }),
    dnsLookup: okDns,
    workerHealthFetch: okWorker,
    skipTrunkCheck: true,
    liveBudgetPath: null,
    pilotLedgerPath: null,
  });
  assert.equal(authOnlyRes.overallStatus, PreflightStatus.CLOUD_AUTHENTICATED);
  assert.equal(authOnlyRes.liveKitCloud.activeRoomsTotal, 1);

  // 3. TRUNK_DISCOVERED (checkScope: 'TRUNK_ONLY')
  const trunkOnlyRes = await runLiveKitVobizPreflight({
    env: baseValidCloudEnv(),
    sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord()] }),
    dnsLookup: okDns,
    workerHealthFetch: okWorker,
    checkScope: 'TRUNK_ONLY',
    liveBudgetPath: null,
    pilotLedgerPath: null,
  });
  assert.equal(trunkOnlyRes.overallStatus, PreflightStatus.TRUNK_DISCOVERED);

  // 4. PROVIDER_ELIGIBILITY_UNVERIFIED (LiveKit trunk valid, but Vobiz KYC/trial unverified — never claims Vobiz ready!)
  const unverifiedEligibilityRes = await runLiveKitVobizPreflight({
    env: baseValidCloudEnv({ VOBIZ_KYC_STATUS: 'UNVERIFIED', VOBIZ_TRIAL_OUTBOUND_ELIGIBLE: 'UNVERIFIED' }),
    sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord()] }),
    dnsLookup: okDns,
    workerHealthFetch: okWorker,
    liveBudgetPath: null,
    pilotLedgerPath: null,
  });
  assert.equal(unverifiedEligibilityRes.overallStatus, PreflightStatus.PROVIDER_ELIGIBILITY_UNVERIFIED);
  assert.equal(unverifiedEligibilityRes.sipTrunk.vobizRemoteDigestAuthVerified, false);
  assert.equal(unverifiedEligibilityRes.stageChecklist.TELEPHONY_MEDIA_VERIFIED, false);
  assert.equal(unverifiedEligibilityRes.warnings.some(w => w.code === 'US_DATA_REGION_INDIA_SIP_FALLBACK_RISK'), true);

  // 5. TELEPHONY_MEDIA_UNVERIFIED (KYC & trial verified, trunk valid, but pilot budget still 0)
  const mediaUnverifiedRes = await runLiveKitVobizPreflight({
    env: baseValidCloudEnv({
      VOBIZ_KYC_STATUS: 'VERIFIED',
      VOBIZ_TRIAL_OUTBOUND_ELIGIBLE: 'ELIGIBLE',
      CALLING_PILOT_BUDGET_LIMIT_INR: '0',
    }),
    sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord()] }),
    dnsLookup: okDns,
    workerHealthFetch: okWorker,
    liveBudgetPath: null,
    pilotLedgerPath: null,
  });
  assert.equal(mediaUnverifiedRes.overallStatus, PreflightStatus.TELEPHONY_MEDIA_UNVERIFIED);

  // 6. READY_FOR_AUTHORIZED_PILOT (all pre-call checks + KYC + trial + allowlist + budget > 0 satisfied; media honestly labeled unverified)
  const readyRes = await runLiveKitVobizPreflight({
    env: baseValidCloudEnv({
      VOBIZ_KYC_STATUS: 'VERIFIED',
      VOBIZ_TRIAL_OUTBOUND_ELIGIBLE: 'ELIGIBLE',
      CALLING_PILOT_BUDGET_LIMIT_INR: '5.00',
    }),
    sdk: createMockSdk({
      trunksResponse: () => [validVobizTrunkRecord({ transport: 3, mediaEncryption: 2, authUsername: '' })],
    }),
    dnsLookup: async host => {
      if (host.includes('vobiz.ai')) throw Object.assign(new Error('SRV only'), { code: 'ENOTFOUND' });
      return { address: '203.0.113.10', family: 4 };
    },
    workerHealthFetch: async () => { throw new Error('offline'); },
    liveBudgetPath: null,
    pilotLedgerPath: null,
  });
  assert.equal(readyRes.overallStatus, PreflightStatus.READY_FOR_AUTHORIZED_PILOT);
  assert.equal(readyRes.telephonyMediaStatus, PreflightStatus.TELEPHONY_MEDIA_UNVERIFIED);
  assert.equal(readyRes.sipTrunk.tlsSignalingConfigured, true);
  assert.equal(readyRes.warnings.some(w => w.code === 'SRTP_REQUIRED_CARRIER_COMPATIBILITY_CHECK'), true);
  assert.equal(readyRes.warnings.some(w => w.code === 'TRUNK_AUTH_USERNAME_EMPTY'), true);
  assert.equal(readyRes.warnings.some(w => w.code === 'SIP_DOMAIN_A_RECORD_UNRESOLVED'), true);

  // Verify zero secret leakage in serialized JSON and human CLI output
  const jsonText = JSON.stringify(readyRes);
  assert.equal(jsonText.includes(LK_API_SECRET), false);
  assert.equal(jsonText.includes(LK_API_KEY), false);
  assert.equal(jsonText.includes(SARVAM_KEY), false);
  assert.equal(jsonText.includes('9876543210'), false);
  assert.equal(jsonText.includes('8045671234'), false);

  // 7. BLOCKED failure matrix: DNS, Timeout, 401 Auth, 403 Permissions, Wrong Trunk ID, Wrong SIP Domain,
  //    Wrong Caller ID, Missing India Country, Partial Responses, Rejected KYC, Blocked Trial, Emergency Shutdown
  const failureCases = [
    {
      name: 'DNS failure',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk(),
        dnsLookup: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); },
      },
      expectedCode: 'DNS_RESOLUTION_FAILED',
    },
    {
      name: 'Timeout failure',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({
          roomsResponse: () => {
            const e = new Error(`Request timed out with secret ${LK_API_SECRET}`);
            e.name = 'TimeoutError';
            throw e;
          },
        }),
        dnsLookup: okDns,
      },
      expectedCode: 'CLOUD_CONNECTIVITY_TIMEOUT',
    },
    {
      name: 'Invalid credentials (401)',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({
          roomsResponse: () => { throw Object.assign(new Error('unauthenticated'), { status: 401, code: 'unauthenticated' }); },
        }),
        dnsLookup: okDns,
      },
      expectedCode: 'LIVEKIT_AUTH_FAILED',
    },
    {
      name: 'Missing roomList permission (403)',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({
          roomsResponse: () => { throw Object.assign(new Error('permission denied'), { status: 403, code: 'permission_denied' }); },
        }),
        dnsLookup: okDns,
      },
      expectedCode: 'LIVEKIT_ROOM_LIST_PERMISSION_DENIED',
    },
    {
      name: 'Missing sip.admin permission (403)',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({
          trunksResponse: () => { throw Object.assign(new Error('permission denied'), { status: 403, code: 'permission_denied' }); },
        }),
        dnsLookup: okDns,
      },
      expectedCode: 'LIVEKIT_SIP_ADMIN_PERMISSION_DENIED',
    },
    {
      name: 'Incorrect / stale trunk ID',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord({ sipTrunkId: 'ST_differentTrunk99' })] }),
        dnsLookup: okDns,
      },
      expectedCode: 'TRUNK_NOT_FOUND_IN_PROJECT',
    },
    {
      name: 'Wrong SIP domain',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord({ address: 'example.pstn.twilio.com' })] }),
        dnsLookup: okDns,
      },
      expectedCode: 'WRONG_SIP_DOMAIN',
    },
    {
      name: 'Caller ID not associated with trunk',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord({ numbers: ['+918099990000'] })] }),
        dnsLookup: okDns,
      },
      expectedCode: 'CALLER_ID_NOT_ON_TRUNK',
    },
    {
      name: 'Invalid country routing on trunk',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord({ destinationCountry: 'us' })] }),
        dnsLookup: okDns,
      },
      expectedCode: 'INVALID_TRUNK_INDIA_ROUTING',
    },
    {
      name: 'Partial provider trunk payload',
      opts: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ trunksResponse: () => [{ sipTrunkId: 'ST_vobizTrialTrunk01', address: null, numbers: null }] }),
        dnsLookup: okDns,
      },
      expectedCode: 'PARTIAL_PROVIDER_RESPONSE',
    },
    {
      name: 'Rejected Vobiz KYC',
      opts: {
        env: baseValidCloudEnv({ VOBIZ_KYC_STATUS: 'REJECTED' }),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord()] }),
        dnsLookup: okDns,
      },
      expectedCode: 'VOBIZ_KYC_REJECTED',
    },
    {
      name: 'Blocked trial outbound number',
      opts: {
        env: baseValidCloudEnv({ VOBIZ_TRIAL_OUTBOUND_ELIGIBLE: 'BLOCKED' }),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord()] }),
        dnsLookup: okDns,
      },
      expectedCode: 'VOBIZ_TRIAL_OUTBOUND_BLOCKED',
    },
    {
      name: 'Invalid config variables & emergency shutdown',
      opts: {
        env: baseValidCloudEnv({
          CALLING_EMERGENCY_SHUTDOWN: 'true',
          LIVEKIT_URL: 'http://bad-url',
          LIVEKIT_API_KEY: 'changeme',
          LIVEKIT_API_SECRET: 'short',
          LIVEKIT_SIP_TRUNK_ID_VOBIZ: 'bad',
          CALLING_SIP_CALLER_ID: '+918045671234',
          CALLING_PROVISIONED_CALLER_IDS: '+918099999999',
          CALLING_PILOT_ALLOWLIST_E164: '+919876543210,+919876543211',
          VOBIZ_SIP_DOMAIN: 'bad.example.com',
          CALLING_SIP_DESTINATION_COUNTRY: 'us',
        }),
        sdk: createMockSdk(),
        dnsLookup: okDns,
      },
      expectedCode: 'EMERGENCY_SHUTDOWN_ACTIVE',
    },
  ];

  for (const fc of failureCases) {
    const res = await runLiveKitVobizPreflight({
      ...fc.opts,
      workerHealthFetch: okWorker,
      liveBudgetPath: null,
      pilotLedgerPath: null,
    });
    assert.equal(res.overallStatus, PreflightStatus.BLOCKED, `Expected BLOCKED for ${fc.name}`);
    assert.equal(res.blockers.some(b => b.code === fc.expectedCode), true, `Expected ${fc.expectedCode} for ${fc.name}`);
    assert.equal(JSON.stringify(res).includes(LK_API_SECRET), false);
  }

  // CLI entrypoint human & JSON formatting + real file-backed preflight & SQLite read-only inspection
  const tmpCli = mkdtempSync(join(tmpdir(), 'ns-p4b2-cli-'));
  try {
    const cliPilotEnv = join(tmpCli, 'pilot.env');
    const cliVoiceEnv = join(tmpCli, 'voice.env');
    const cliServerEnv = join(tmpCli, 'server.env');
    const cliLabEnv = join(tmpCli, 'lab.env');
    const cliBudgetDb = join(tmpCli, 'live-budget.sqlite');
    const cliPilotDb = join(tmpCli, 'pilot-guard.sqlite');

    writeFileSync(cliServerEnv, `CALLING_WEBHOOK_SECRET=${WH_SECRET}\n`);
    writeFileSync(cliLabEnv, `CALLING_EVIDENCE_SECRET=${EV_SECRET}\n`);
    writeFileSync(cliVoiceEnv, `SARVAM_API_KEY=${SARVAM_KEY}\n`);
    writeFileSync(cliPilotEnv, [
      'LIVEKIT_URL=wss://proj.india.rtc.livekit.cloud',
      `LIVEKIT_API_KEY=${LK_API_KEY}`,
      `LIVEKIT_API_SECRET=${LK_API_SECRET}`,
      'LIVEKIT_SIP_TRUNK_ID_VOBIZ=ST_vobizTrialTrunk01',
      'CALLING_SIP_CALLER_ID=+918045671234',
      'CALLING_PROVISIONED_CALLER_IDS=+918045671234',
      'CALLING_PILOT_ALLOWLIST_E164=+919876543210',
      'LIVEKIT_CLOUD_DATA_REGION=india',
    ].join('\n'));

    const g1 = openLiveBudgetGuard(cliBudgetDb, { cumulativeSpendingLimitInr: 5.0, maxAuthorizedAttempts: 1 });
    g1.reserveSession('s-1', 2.0);
    g1.settleSession('s-1', 0.88, 'COMMITTED');
    g1.close();

    const g2 = openPstnPilotGuard(cliPilotDb, { spendingLimitInr: 5.0 });
    g2.reservePilotCall({ sessionId: 'p-1', destinationE164: '+919876543210', syntheticOrderRef: 'PILOT-ORD-472951', reservationInr: 3.0 });
    g2.settlePilotCall('p-1', 1.25);
    g2.close();

    let cliOut = '';
    const memStream = new Writable({
      write(chunk, _enc, cb) {
        cliOut += chunk.toString('utf8');
        cb();
      },
    });
    const cliExitCode = await runPreflightCli(
      ['node', 'livekit-vobiz-preflight.mjs', '--pilot-env', cliPilotEnv, '--json'],
      {
        voiceEnvPath: cliVoiceEnv,
        serverEnvPath: cliServerEnv,
        voiceLabEnvPath: cliLabEnv,
        sdk: createMockSdk({
          roomsResponse: () => [{ name: 'northstar-pilot-default-active1' }],
          trunksResponse: () => [validVobizTrunkRecord({ address: 'outbound.sip.vobiz.ai' })],
        }),
        dnsLookup: okDns,
        workerHealthFetch: async () => ({ ok: false, status: 503 }),
        liveBudgetPath: cliBudgetDb,
        pilotLedgerPath: cliPilotDb,
        stdout: memStream,
      },
    );
    assert.equal(cliExitCode, 0);
    const parsedCli = JSON.parse(cliOut);
    assert.equal(parsedCli.indiaRoutingAndRegion.urlRegionHint, 'india_subdomain');
    assert.equal(parsedCli.ledgers.voiceLabHistoricalLedger.totalAttemptsUsed, 1);
    assert.equal(parsedCli.ledgers.pilotBudgetLedger.consumedAttempts, 1);
    assert.equal(parsedCli.warnings.some(w => w.code === 'ACTIVE_PILOT_ROOM_PRESENT'), true);
    assert.equal(cliOut.includes(LK_API_SECRET), false);

    // Non-array rooms/trunks, generic 500 RPC failure, malformed trunk address, missing caller ID, JWT failure, and CLI exit 1
    for (const extraOpts of [
      {
        env: baseValidCloudEnv({ CALLING_SIP_CALLER_ID: '' }),
        sdk: createMockSdk(),
      },
      {
        env: baseValidCloudEnv(),
        sdk: async () => ({
          AccessToken: class { addGrant() {} async toJwt() { throw new Error('bad key'); } },
        }),
      },
      {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ roomsResponse: () => 'not-an-array' }),
      },
      {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ trunksResponse: () => 'not-an-array' }),
      },
      {
        env: baseValidCloudEnv({ VOBIZ_SIP_DOMAIN: '' }),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord({ address: 'sip:bad@uri' })] }),
      },
      {
        env: baseValidCloudEnv({ VOBIZ_SIP_DOMAIN: '' }),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord({ address: 'trunk.pstn.twilio.com' })] }),
      },
      {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ trunksResponse: () => { throw Object.assign(new Error('gateway 502'), { status: 502 }); } }),
      },
    ]) {
      const blockedReport = await runLiveKitVobizPreflight({
        ...extraOpts,
        dnsLookup: okDns,
        workerHealthFetch: okWorker,
        liveBudgetPath: join(tmpCli, 'corrupt.sqlite'),
        pilotLedgerPath: join(tmpCli, 'corrupt.sqlite'),
      });
      assert.equal(blockedReport.overallStatus, PreflightStatus.BLOCKED);
    }

    writeFileSync(join(tmpCli, 'corrupt.sqlite'), 'not a sqlite file');
    let blockedHumanOut = '';
    const humanStream = new Writable({
      write(chunk, _enc, cb) {
        blockedHumanOut += chunk.toString('utf8');
        cb();
      },
    });
    const blockedExit = await runPreflightCli(
      ['node', 'livekit-vobiz-preflight.mjs', '--skip-trunk'],
      {
        env: baseValidCloudEnv({ LIVEKIT_URL: 'invalid' }),
        sdk: createMockSdk(),
        dnsLookup: okDns,
        workerHealthFetch: okWorker,
        liveBudgetPath: join(tmpCli, 'corrupt.sqlite'),
        pilotLedgerPath: join(tmpCli, 'corrupt.sqlite'),
        stdout: humanStream,
      },
    );
    assert.equal(blockedExit, 1);
    assert.equal(blockedHumanOut.includes('[BLOCKED]'), true);
    assert.equal(formatPreflightHumanReport(unverifiedEligibilityRes).includes('PROVIDER_ELIGIBILITY_UNVERIFIED'), true);
  } finally {
    rmSync(tmpCli, { recursive: true, force: true });
  }
});

test('Gateway pre-dial remote trunk verification, emergency room teardown, SIP 407/410, one-way audio fix, and isolated pilot worker ledger', async () => {
  // 1. WebRTC hasSubscribedInboundAudio regression: `track: undefined` must NOT falsely pass!
  assert.equal(hasSubscribedInboundAudio({
    trackPublications: new Map([['t1', { kind: 1, subscribed: undefined, track: undefined, muted: false }]]),
  }), false);
  assert.equal(hasSubscribedInboundAudio({
    trackPublications: new Map([['t1', { kind: 1, subscribed: true, track: { sid: 'TR_audio' }, muted: false }]]),
  }), true);
  assert.equal(hasSubscribedInboundAudio({
    trackPublications: [{ kind: 'AUDIO', subscribed: true, muted: false }],
  }), true);

  // 2. SIP 407 Proxy Auth Required & SIP 410 Gone classification + pre-dial error classification
  const proxyAuth = classifySipDisconnectOrFailure({ sipStatusCode: 407, wasAnswered: false });
  assert.equal(proxyAuth.outcome, 'CALL_FAILED');
  assert.equal(proxyAuth.failureCode, 'PROVIDER_AUTH_FAILURE');

  const goneNum = classifySipDisconnectOrFailure({ sipStatusCode: 410, wasAnswered: false });
  assert.equal(goneNum.outcome, 'INVALID_NUMBER');

  const preDialErr = classifySipOriginationError(
    new TelephonyPolicyError('STALE_OR_UNKNOWN_SIP_TRUNK', 'missing', 422, { preDialVerified: true }),
    { networkAttempted: true },
  );
  assert.equal(preDialErr.category, 'DEFINITE_PRE_DIAL_REJECTION');
  const unauthTwirpErr = classifySipOriginationError(
    Object.assign(new Error('unauthenticated'), { code: 'unauthenticated' }),
    { networkAttempted: false },
  );
  assert.equal(unauthTwirpErr.code, 'LIVEKIT_PROVIDER_AUTH_FAILED');

  // 3. Spoken compound reference `PILOT-ORD-472951` across English, Hinglish, and Devanagari
  for (const utt of [
    'Rohan Verma PILOT-ORD-472951',
    'Rohan Verma pilot ord 472951',
    'My name is Rohan Verma order reference pilot dash ord dash four seven two nine five one',
    'मेरा नाम Rohan Verma है पायलट डैश ओ आर डी डैश चार सात दो नौ पाँच एक',
    'Mera naam Rohan Verma hai pilot order 472951',
  ]) {
    assert.equal(hasPlausibleSpokenRecipientIdentity(utt), true, `Plausible failed for: ${utt}`);
    assert.equal(verifySpokenRecipientIdentity(utt, 'Rohan Verma', 'PILOT-ORD-472951'), true, `Verify failed for: ${utt}`);
  }
  assert.equal(verifySpokenRecipientIdentity('Rohan Verma ORD-472951', 'Rohan Verma', 'PILOT-ORD-472951'), false);

  // 4. Concurrency tracker TTL expiry & releaseAll
  let fakeClock = 1000;
  const tracker = createTelephonyConcurrencyTracker({
    maxConcurrentCalls: 1,
    maxConcurrentPerMerchant: 1,
    leaseTtlMs: 5000,
    nowMs: () => fakeClock,
  });
  tracker.acquire('att-1', 'm-1');
  assert.throws(() => tracker.acquire('att-2', 'm-1'));
  fakeClock += 6000; // Lease expires automatically
  assert.equal(tracker.acquire('att-2', 'm-1').acquired, true);
  assert.equal(tracker.releaseAll(), 1);

  // 5. Gateway pre-dial remote trunk mismatch releases pilot reservation with ZERO dispatches or SIP calls!
  const tmp = mkdtempSync(join(tmpdir(), 'ns-p4b2-gw-'));
  try {
    let dispatchCalls = 0;
    let sipCalls = 0;
    const terminatedRooms = [];

    let remoteTrunks = () => [validVobizTrunkRecord({ sipTrunkId: 'ST_otherTrunk99' })];
    const mockSdk = createMockSdk({
      trunksResponse: () => remoteTrunks(),
      createDispatchImpl: async () => { dispatchCalls++; return { id: 'd1' }; },
      createSipParticipantImpl: async () => { sipCalls++; return { sipParticipantId: 'sp1' }; },
      deleteRoomImpl: async room => { terminatedRooms.push(room); },
    });

    const pilotEnv = {
      ...baseValidCloudEnv(),
      CALLING_TELEPHONY_ENABLED: 'true',
      CALLING_PSTN_PILOT_MODE: 'true',
      CALLING_PROVIDER_ACCOUNT: 'default',
      CALLING_PILOT_BUDGET_LIMIT_INR: '5.00',
      CALLING_PILOT_RESERVATION_INR: '3.50',
      VOICE_LAB_ENABLED: 'true',
      NORTHSTAR_PILOT_ENV_PATH: join(tmp, 'nonexistent-pilot.env'),
    };
    const provider = liveKitProvider(WH_SECRET, pilotEnv, mockSdk, { strictTelephonyPolicy: true });
    const gw = createGateway({
      mode: 'LIVE',
      secret: WH_SECRET,
      account: 'default',
      ledgerPath: join(tmp, 'dispatch.sqlite'),
      pilotLedgerPath: join(tmp, 'pilot.sqlite'),
      provider,
      env: pilotEnv,
      voiceLabSdk: mockSdk,
      voiceLabPreflightDeps: {
        env: baseValidCloudEnv(),
        sdk: createMockSdk({ trunksResponse: () => [validVobizTrunkRecord()] }),
        dnsLookup: async () => ({ address: '203.0.113.10', family: 4 }),
        workerHealthFetch: async () => ({ ok: true, status: 200 }),
        liveBudgetPath: null,
        pilotLedgerPath: null,
      },
      strictTelephonyPolicy: true,
    });
    gw.listen(0, '127.0.0.1');
    await once(gw, 'listening');
    const port = gw.address().port;

    const signedPost = async (pathname, payloadObj) => {
      const raw = JSON.stringify(payloadObj);
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = signPayload(WH_SECRET, ts, `POST:${pathname}:${raw}`);
      const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Northstar-Timestamp': ts,
          'X-Northstar-Signature': sig,
        },
        body: raw,
      });
      return { status: res.status, body: await res.json() };
    };

    try {
      // A. Voice Lab read-only telephony preflight endpoint works cleanly
      const pfRes = await signedPost('/v1/dev/voice-lab/telephony-preflight', { liveCloud: true });
      assert.equal(pfRes.status, 200);
      assert.equal(pfRes.body.preflight.overallStatus, PreflightStatus.PROVIDER_ELIGIBILITY_UNVERIFIED);

      // B. Stale trunk ID fails pre-dial, creates 0 dispatches / 0 SIP calls, and releases pilot reservation!
      const staleRes = await signedPost('/v1/dev/pstn-pilot/originate', {
        merchantId: randomUUID(),
        orderId: randomUUID(),
        callSessionId: randomUUID(),
        callAttemptId: randomUUID(),
        syntheticOrderRef: 'PILOT-ORD-472951',
        phone: '+919876543210',
        lang: 'hi-IN',
      });
      assert.equal(staleRes.status, 422);
      assert.equal(staleRes.body.error, 'STALE_OR_UNKNOWN_SIP_TRUNK');
      assert.equal(staleRes.body.preDialReleased, true);
      assert.equal(dispatchCalls, 0);
      assert.equal(sipCalls, 0);

      // C. Wrong country, wrong domain, wrong caller ID, 401, 403, unreachable, and non-array on remote trunk all fail pre-dial and release reservation!
      for (const [trunksOverride, expectedErrCode, expectedHttp] of [
        [[validVobizTrunkRecord({ destinationCountry: 'us' })], 'INVALID_TRUNK_COUNTRY_ROUTING', 422],
        [[validVobizTrunkRecord({ address: 'bad.pstn.twilio.com' })], 'SIP_DOMAIN_MISMATCH', 422],
        [[validVobizTrunkRecord({ numbers: ['+918099990000'] })], 'CALLER_ID_NOT_ON_TRUNK', 422],
        ['not-an-array', 'INVALID_TRUNK_LIST_RESPONSE', 502],
        [() => { throw Object.assign(new Error('unauth'), { status: 401, code: 'unauthenticated' }); }, 'LIVEKIT_AUTH_FAILED', 403],
        [() => { throw Object.assign(new Error('denied'), { status: 403, code: 'permission_denied' }); }, 'LIVEKIT_SIP_PERMISSION_DENIED', 403],
        [() => { throw new Error('network down'); }, 'LIVEKIT_PRE_DIAL_UNREACHABLE', 503],
      ]) {
        remoteTrunks = typeof trunksOverride === 'function' ? trunksOverride : () => trunksOverride;
        const badRes = await signedPost('/v1/dev/pstn-pilot/originate', {
          merchantId: randomUUID(),
          orderId: randomUUID(),
          callSessionId: randomUUID(),
          callAttemptId: randomUUID(),
          syntheticOrderRef: 'PILOT-ORD-472951',
          phone: '+919876543210',
          lang: 'hi-IN',
        });
        assert.equal(badRes.status, expectedHttp, `Expected ${expectedHttp} for ${expectedErrCode}`);
        assert.equal(badRes.body.error, expectedErrCode);
        assert.equal(dispatchCalls, 0);
        assert.equal(sipCalls, 0);
      }

      // D. Valid trunk succeeds (1 attempt), and emergency-stop terminates the active pilot room!
      remoteTrunks = () => [validVobizTrunkRecord()];
      const validOriginate = await signedPost('/v1/dev/pstn-pilot/originate', {
        merchantId: randomUUID(),
        orderId: randomUUID(),
        callSessionId: randomUUID(),
        callAttemptId: randomUUID(),
        syntheticOrderRef: 'PILOT-ORD-472951',
        phone: '+919876543210',
        lang: 'hi-IN',
      });
      assert.equal(validOriginate.status, 202);
      assert.equal(dispatchCalls, 1);
      assert.equal(sipCalls, 1);

      const stopRes = await signedPost('/v1/dev/pstn-pilot/emergency-stop', {
        reason: 'Operator emergency test stop',
        roomName: validOriginate.body.roomName,
      });
      assert.equal(stopRes.status, 200);
      assert.equal(stopRes.body.pilotBudgetStatus.emergencyShutdown, true);
      assert.equal(stopRes.body.pilotBudgetStatus.activeCalls, 0);
      assert.deepEqual(stopRes.body.terminatedRooms, [validOriginate.body.roomName]);
    } finally {
      gw.closeAllConnections?.();
      await new Promise(resolveClose => gw.close(resolveClose));
    }

    // 6. Duplicate worker startup & clean lock release + isolated pilot worker ledger preservation
    const lockFile = join(tmp, 'worker.pid');
    const releaseFirst = acquireWorkerProcessLock(lockFile, 4242, pid => pid === 4242);
    assert.throws(() => acquireWorkerProcessLock(lockFile, 5353, pid => pid === 4242), /Duplicate LiveKit worker blocked/);
    releaseFirst();
    assert.equal(existsSync(lockFile), false);

    // Prove `live-budget-guard.sqlite` (already 1/1 used!) remains 100% untouched when a `northstar-pilot-*` session runs!
    const preservedLabLedgerPath = join(tmp, 'live-budget-guard.sqlite');
    const labGuard = openLiveBudgetGuard(preservedLabLedgerPath, {
      maxConcurrentSessions: 1,
      maxAuthorizedAttempts: 1,
      cumulativeSpendingLimitInr: 5.0,
    });
    const prevSessionId = 'prev-phase3c2-lab-session';
    assert.equal(labGuard.reserveSession(prevSessionId, 3.25).allowed, true);
    labGuard.settleSession(prevSessionId, 0.877787, 'COMMITTED');
    labGuard.close();
    const beforeLabBytes = readFileSync(preservedLabLedgerPath);

    const isolatedPilotLedgerPath = join(tmp, 'pstn-pilot-guard.sqlite');
    const pGuard = openPstnPilotGuard(isolatedPilotLedgerPath, {
      maxAuthorizedAttempts: 1,
      maxConcurrentCalls: 1,
      spendingLimitInr: 5.0,
    });
    const pilotSessionId = randomUUID();
    const pilotAttemptId = randomUUID();
    const pilotOrderId = randomUUID();
    const pilotMerchantId = randomUUID();
    assert.equal(pGuard.reservePilotCall({
      sessionId: pilotSessionId,
      destinationE164: '+919876543210',
      syntheticOrderRef: 'PILOT-ORD-472951',
    }).allowed, true);
    pGuard.markDialInitiated(pilotSessionId);
    pGuard.close();

    const pilotRoomName = `northstar-pilot-default-${pilotAttemptId}`;
    const pilotCallId = `voice-default-${pilotAttemptId}`;
    const meta = dispatchMetadata(
      {
        callSessionId: pilotSessionId,
        callAttemptId: pilotAttemptId,
        orderId: pilotOrderId,
        merchantId: pilotMerchantId,
        lang: 'en-IN',
        providerAccount: 'default',
        pilotSession: true,
        transport: 'SIP_PSTN',
        sipTrunkId: 'ST_vobizTrialTrunk01',
      },
      pilotRoomName,
      pilotCallId,
      WH_SECRET,
    );
    const decoded = readDispatch(meta, pilotRoomName, WH_SECRET, 'default');
    assert.equal(decoded.pilotSession, true);

    const sipParticipant = {
      identity: pilotCallId,
      kind: 'SIP',
      attributes: { 'sip.callStatus': 'active', 'sip.trunkID': 'ST_vobizTrialTrunk01' },
      trackPublications: new Map([['t1', { kind: 1, subscribed: true, track: { sid: 'TR_1' }, muted: false }]]),
    };
    const fakeRoom = {
      name: pilotRoomName,
      remoteParticipants: new Map([[pilotCallId, sipParticipant]]),
      on(evt, fn) {
        if (evt === 'participantDisconnected') this._disc = fn;
      },
      off() {},
    };
    const started = await runWorkerEntry(
      {
        room: fakeRoom,
        job: { metadata: meta },
        connect: async () => {},
        waitForParticipant: async () => sipParticipant,
        shutdown: () => {},
      },
      {
        env: {
          ...baseValidCloudEnv(),
          VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
          CALLING_PROVIDER_ACCOUNT: 'default',
          CALLING_PILOT_BUDGET_LIMIT_INR: '5.00',
          VOICE_BUDGET_LEDGER_PATH: preservedLabLedgerPath,
          CALLING_PILOT_LEDGER_PATH: isolatedPilotLedgerPath,
        },
        sipPostAnswerSettleMs: 5,
        voice: {
          Agent: class {
            constructor(opts = {}) { Object.assign(this, opts); }
            async onUserTurnCompleted() {}
          },
        },
        tool: cfg => cfg,
        deleteRoom: async () => {},
        send: async (_url, init) => {
          const parsed = JSON.parse(init.body);
          return {
            status: 200,
            json: async () => ({
              success: true,
              data: {
                eventId: parsed.eventId,
                decision: 'REQUIRES_HUMAN_REVIEW',
                reason: 'CALLER_DISCONNECTED_MID_CONVERSATION',
                applied: false,
                reviewRequired: true,
                idempotentReplay: false,
              },
            }),
          };
        },
        createSession: () => ({
          start: async () => {},
          say: () => ({ waitForPlayout: async () => {}, interrupt: async () => {} }),
          interrupt: async () => {},
          close: async () => {},
          on: () => {},
        }),
      },
    );
    fakeRoom._disc(sipParticipant);
    const completed = await started.completion;
    assert.equal(completed.outcome, 'UNCERTAIN');

    // Verify preserved Voice Lab ledger bytes & counts did NOT change, and pilot ledger settled cleanly!
    assert.equal(Buffer.compare(beforeLabBytes, readFileSync(preservedLabLedgerPath)) === 0, true);
    const checkLab = openLiveBudgetGuard(preservedLabLedgerPath, { cumulativeSpendingLimitInr: 5.0 });
    assert.equal(checkLab.status().totalAttemptsUsed, 1);
    assert.equal(checkLab.status().committedSpendInr, 0.877787);
    checkLab.close();

    const checkPilot = openPstnPilotGuard(isolatedPilotLedgerPath, { spendingLimitInr: 5.0 });
    assert.equal(checkPilot.status().consumedAttempts, 1);
    assert.equal(checkPilot.status().activeCalls, 0);
    checkPilot.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4D.1 regression: livekit-vobiz-preflight CLI drains async handles via process.exitCode (no force process.exit)', () => {
  const cliSource = readFileSync(join(process.cwd(), 'scripts', 'livekit-vobiz-preflight.mjs'), 'utf8');
  assert.doesNotMatch(cliSource, /\bprocess\.exit\s*\(/, 'Must set process.exitCode instead of calling process.exit() on Windows Node 24');

  const tmp = mkdtempSync(join(tmpdir(), 'ns-preflight-exit-'));
  try {
    const pilotEnv = join(tmp, 'voice-pilot.env');
    writeFileSync(pilotEnv, [
      'LIVEKIT_URL=wss://example.livekit.cloud',
      `LIVEKIT_API_KEY=${LK_API_KEY}`,
      `LIVEKIT_API_SECRET=${LK_API_SECRET}`,
      'LIVEKIT_SIP_TRUNK_ID_VOBIZ=ST_vobizTrialTrunk01',
      'CALLING_SIP_CALLER_ID=+918045678900',
      'CALLING_PROVISIONED_CALLER_IDS=+918045678900',
      'CALLING_PILOT_ALLOWLIST_E164=+919811990001',
      'VOBIZ_SIP_DOMAIN=16066629.sip.vobiz.ai',
    ].join('\n'));
    const run = spawnSync(
      process.execPath,
      ['scripts/livekit-vobiz-preflight.mjs', '--offline', '--json', '--pilot-env', pilotEnv],
      { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, SARVAM_API_KEY: SARVAM_KEY } },
    );
    assert.equal(run.status, 0, `stderr=${run.stderr}`);
    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.overallStatus, PreflightStatus.CONFIGURATION_VALID);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
