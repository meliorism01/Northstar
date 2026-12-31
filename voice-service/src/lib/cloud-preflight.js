/**
 * Read-Only LiveKit Cloud + Vobiz Outbound SIP Trunk Preflight Verifier (Phase 4B.2 Section 6).
 *
 * Strict Safety & Non-Billable Guarantees:
 * - Performs ZERO mutations and ZERO billable actions:
 *   - NEVER calls `createSipParticipant` (no telephone calls).
 *   - NEVER calls `createSipOutboundTrunk`, `updateSipOutboundTrunk*`, or `deleteSipTrunk`.
 *   - NEVER invokes Sarvam STT/TTS or OpenAI APIs.
 *   - Opens local SQLite ledgers in `readOnly: true` mode only when present.
 * - Never exposes credential values, SIP usernames/passwords, or unmasked phone numbers.
 * - Never claims Vobiz SIP digest authentication or PSTN media quality is verified merely
 *   because LiveKit Cloud lists the trunk metadata.
 */
import dns from 'node:dns';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  buildIsolatedProfileEnv,
  classifySecretValue,
  inspectCredentialReadiness,
  isValidLiveKitCloudUrl,
  maskPhoneForDisplay,
  normalizeLiveKitHttpUrl,
  redactSensitiveText,
  VoiceEnvironmentProfile,
} from './env-loader.js';
import { isIndianMobile, normalizePhone } from './phone.js';
import {
  isValidTrunkId,
  normalizeCallerId,
  parseProvisionedCallerIds,
} from './telephony-config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_LIVE_BUDGET_SQLITE = resolve(__dirname, '../../.data/live-budget-guard.sqlite');
const DEFAULT_PILOT_GUARD_SQLITE = resolve(__dirname, '../../.data/pstn-pilot-guard.sqlite');

export const PreflightStatus = Object.freeze({
  CONFIGURATION_VALID: 'CONFIGURATION_VALID',
  CLOUD_AUTHENTICATED: 'CLOUD_AUTHENTICATED',
  TRUNK_DISCOVERED: 'TRUNK_DISCOVERED',
  PROVIDER_ELIGIBILITY_UNVERIFIED: 'PROVIDER_ELIGIBILITY_UNVERIFIED',
  TELEPHONY_MEDIA_UNVERIFIED: 'TELEPHONY_MEDIA_UNVERIFIED',
  READY_FOR_AUTHORIZED_PILOT: 'READY_FOR_AUTHORIZED_PILOT',
  BLOCKED: 'BLOCKED',
});

const SIP_TRANSPORT_LABELS = Object.freeze({
  0: 'SIP_TRANSPORT_AUTO',
  1: 'SIP_TRANSPORT_UDP',
  2: 'SIP_TRANSPORT_TCP',
  3: 'SIP_TRANSPORT_TLS',
  SIP_TRANSPORT_AUTO: 'SIP_TRANSPORT_AUTO',
  SIP_TRANSPORT_UDP: 'SIP_TRANSPORT_UDP',
  SIP_TRANSPORT_TCP: 'SIP_TRANSPORT_TCP',
  SIP_TRANSPORT_TLS: 'SIP_TRANSPORT_TLS',
});

const SIP_MEDIA_ENCRYPTION_LABELS = Object.freeze({
  0: 'SIP_MEDIA_ENCRYPT_DISABLE',
  1: 'SIP_MEDIA_ENCRYPT_ALLOW',
  2: 'SIP_MEDIA_ENCRYPT_REQUIRE',
  SIP_MEDIA_ENCRYPT_DISABLE: 'SIP_MEDIA_ENCRYPT_DISABLE',
  SIP_MEDIA_ENCRYPT_ALLOW: 'SIP_MEDIA_ENCRYPT_ALLOW',
  SIP_MEDIA_ENCRYPT_REQUIRE: 'SIP_MEDIA_ENCRYPT_REQUIRE',
});

export function parseSipHostAndPort(rawAddress) {
  const trimmed = String(rawAddress || '').trim();
  if (!trimmed || /^sip:/i.test(trimmed) || trimmed.includes('/') || trimmed.includes('@')) {
    return { valid: false, host: null, port: null };
  }
  const match = trimmed.match(/^([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?::(\d{1,5}))?$/i);
  if (!match) return { valid: false, host: null, port: null };
  const host = match[1].toLowerCase();
  const port = match[2] ? Number(match[2]) : null;
  if (port !== null && (port < 1 || port > 65535)) {
    return { valid: false, host: null, port: null };
  }
  return { valid: true, host, port };
}

export function isExpectedVobizDomain(host, expectedDomainHint = '') {
  if (!host || typeof host !== 'string') return false;
  const lowerHost = host.toLowerCase();
  const isVobiz = lowerHost === 'vobiz.ai' || lowerHost.endsWith('.vobiz.ai');
  if (!isVobiz) return false;
  const trimmedHint = String(expectedDomainHint || '').trim();
  if (!trimmedHint) return true;
  const parsedHint = parseSipHostAndPort(trimmedHint);
  if (!parsedHint.valid) return false;
  return lowerHost === parsedHint.host;
}

function classifyRpcFailure(err, env = {}) {
  const status = Number(err?.status || err?.statusCode || 0);
  const code = String(err?.code || '').toLowerCase();
  const rawMsg = redactSensitiveText(err?.message || String(err || 'Unknown RPC error'), env);
  const lower = rawMsg.toLowerCase();

  if (err?.name === 'TimeoutError' || err?.name === 'AbortError' ||
      code.includes('timeout') || lower.includes('timed out') || lower.includes('timeout') || lower.includes('aborted')) {
    return {
      blockerCode: 'CLOUD_CONNECTIVITY_TIMEOUT',
      category: 'TIMEOUT',
      httpStatus: status || null,
      message: `LiveKit Cloud request timed out (${rawMsg})`,
    };
  }
  if (code === 'enotfound' || code === 'eai_again' || lower.includes('enotfound') || lower.includes('getaddrinfo')) {
    return {
      blockerCode: 'DNS_RESOLUTION_FAILED',
      category: 'DNS',
      httpStatus: null,
      message: `DNS resolution failed for LiveKit Cloud host (${rawMsg})`,
    };
  }
  if (status === 401 || code === 'unauthenticated' || lower.includes('unauthenticated') || lower.includes('invalid token')) {
    return {
      blockerCode: 'LIVEKIT_AUTH_FAILED',
      category: 'AUTH',
      httpStatus: 401,
      message: 'LiveKit Cloud rejected API key / secret authentication (HTTP 401 unauthenticated).',
    };
  }
  if (status === 403 || code === 'permission_denied' || lower.includes('permission denied') || lower.includes('forbidden')) {
    return {
      blockerCode: 'LIVEKIT_PERMISSION_DENIED',
      category: 'PERMISSION',
      httpStatus: 403,
      message: `LiveKit Cloud API key lacks required grant (${rawMsg}).`,
    };
  }
  return {
    blockerCode: 'CLOUD_RPC_FAILED',
    category: 'NETWORK_OR_PROVIDER',
    httpStatus: status || null,
    message: `LiveKit Cloud RPC failed: ${rawMsg}`,
  };
}

function inspectLocalLedgersReadOnly({
  liveBudgetPath = DEFAULT_LIVE_BUDGET_SQLITE,
  pilotLedgerPath = DEFAULT_PILOT_GUARD_SQLITE,
  pilotBudgetLimitInr = 0,
} = {}) {
  let voiceLabBudget = {
    ledgerPresent: false,
    emergencyShutdown: false,
    totalAttemptsUsed: 0,
    committedSpendInr: 0,
  };
  if (liveBudgetPath && existsSync(liveBudgetPath)) {
    try {
      const db = new DatabaseSync(liveBudgetPath, { readOnly: true });
      try {
        const ctl = db.prepare('SELECT emergency_shutdown FROM budget_control WHERE id = 1').get();
        const conv = db.prepare(
          "SELECT COUNT(*) AS cnt FROM budget_reservations WHERE status IN ('ACTIVE', 'COMMITTED', 'EXPIRED_SETTLED', 'ABORTED') AND session_kind = 'CONVERSATION'",
        ).get();
        const spent = db.prepare(
          "SELECT COALESCE(SUM(actual_inr), 0) AS spent FROM budget_reservations WHERE status IN ('COMMITTED', 'EXPIRED_SETTLED', 'ABORTED')",
        ).get();
        voiceLabBudget = {
          ledgerPresent: true,
          emergencyShutdown: Boolean(ctl?.emergency_shutdown),
          totalAttemptsUsed: Number(conv?.cnt || 0),
          committedSpendInr: Number(Number(spent?.spent || 0).toFixed(6)),
        };
      } finally {
        db.close();
      }
    } catch {
      voiceLabBudget = { ...voiceLabBudget, ledgerPresent: true, readError: true };
    }
  }

  let pilotBudget = {
    ledgerPresent: false,
    emergencyShutdown: false,
    activeCalls: 0,
    consumedAttempts: 0,
    maxAuthorizedAttempts: 1,
    committedInr: 0,
    configuredSpendingLimitInr: Math.max(0, Number(pilotBudgetLimitInr || 0)),
  };
  if (pilotLedgerPath && existsSync(pilotLedgerPath)) {
    try {
      const db = new DatabaseSync(pilotLedgerPath, { readOnly: true });
      try {
        const ctl = db.prepare('SELECT emergency_shutdown FROM pstn_pilot_control WHERE id = 1').get();
        const rows = db.prepare('SELECT status, actual_inr FROM pstn_pilot_attempts').all();
        const activeCalls = rows.filter(r => ['RESERVED', 'DIALING', 'ACTIVE'].includes(r.status)).length;
        const consumedAttempts = rows.filter(r => r.status !== 'RELEASED_PRE_DIAL').length;
        const committedInr = rows
          .filter(r => r.status === 'COMMITTED')
          .reduce((acc, r) => acc + Number(r.actual_inr || 0), 0);
        pilotBudget = {
          ledgerPresent: true,
          emergencyShutdown: Boolean(ctl?.emergency_shutdown),
          activeCalls,
          consumedAttempts,
          maxAuthorizedAttempts: 1,
          committedInr: Number(committedInr.toFixed(6)),
          configuredSpendingLimitInr: Math.max(0, Number(pilotBudgetLimitInr || 0)),
        };
      } finally {
        db.close();
      }
    } catch {
      pilotBudget = { ...pilotBudget, ledgerPresent: true, readError: true };
    }
  }

  return Object.freeze({
    voiceLabHistoricalLedger: Object.freeze(voiceLabBudget),
    pilotBudgetLedger: Object.freeze(pilotBudget),
  });
}

async function defaultDnsLookup(hostname) {
  return dns.promises.lookup(hostname);
}

/**
 * Executes the read-only LiveKit Cloud + Vobiz Outbound SIP preflight check.
 */
export async function runLiveKitVobizPreflight({
  env = null,
  pilotEnvPath = undefined,
  voiceEnvPath = undefined,
  serverEnvPath = undefined,
  voiceLabEnvPath = undefined,
  sdk = () => import('livekit-server-sdk'),
  dnsLookup = defaultDnsLookup,
  workerHealthFetch = fetch,
  requestTimeoutSeconds = 6,
  offlineOnly = false,
  skipTrunkCheck = false,
  checkScope = 'FULL', // 'FULL' | 'TRUNK_ONLY'
  liveBudgetPath = DEFAULT_LIVE_BUDGET_SQLITE,
  pilotLedgerPath = DEFAULT_PILOT_GUARD_SQLITE,
} = {}) {
  const isolated = env
    ? {
      profile: env.VOICE_ENV_PROFILE || VoiceEnvironmentProfile.CLOUD_PREFLIGHT,
      pilotEnvPath: pilotEnvPath || null,
      pilotEnvExists: pilotEnvPath ? existsSync(pilotEnvPath) : null,
      reusedLocalKeyNames: [],
      loadedPilotKeyNames: [],
      env,
    }
    : buildIsolatedProfileEnv({
      profile: VoiceEnvironmentProfile.CLOUD_PREFLIGHT,
      pilotEnvPath,
      voiceEnvPath,
      serverEnvPath,
      voiceLabEnvPath,
    });

  const cfg = isolated.env;
  const blockers = [];
  const warnings = [];
  const addBlocker = (code, message) => {
    if (!blockers.some(b => b.code === code)) {
      blockers.push(Object.freeze({ code, message: redactSensitiveText(message, cfg) }));
    }
  };
  const addWarning = (code, message) => {
    if (!warnings.some(w => w.code === code)) {
      warnings.push(Object.freeze({ code, message: redactSensitiveText(message, cfg) }));
    }
  };

  // 1. Validate credential & variable structure (names & booleans only — zero values!)
  const rawWsUrl = String(cfg.LIVEKIT_URL || '').trim();
  const urlValid = isValidLiveKitCloudUrl(rawWsUrl);
  const httpHostUrl = urlValid ? normalizeLiveKitHttpUrl(rawWsUrl) : null;
  let liveKitHostname = null;
  let inferredUrlRegionHint = 'global_edge';
  if (urlValid) {
    const parsedUrl = new URL(rawWsUrl);
    liveKitHostname = parsedUrl.hostname.toLowerCase();
    if (liveKitHostname.includes('.india.')) {
      inferredUrlRegionHint = 'india_subdomain';
    }
  }

  const lkKeyCheck = classifySecretValue(cfg.LIVEKIT_API_KEY, { minLength: 6 });
  const lkSecretCheck = classifySecretValue(cfg.LIVEKIT_API_SECRET, { minLength: 24 });
  const trunkIdRaw = String(cfg.LIVEKIT_SIP_TRUNK_ID_VOBIZ || '').trim();
  const trunkIdValid = isValidTrunkId(trunkIdRaw);
  const callerIdNormalized = normalizeCallerId(cfg.CALLING_SIP_CALLER_ID);
  const provisionedCallerIds = parseProvisionedCallerIds(cfg);
  const callerIdInAllowlist = Boolean(callerIdNormalized && provisionedCallerIds.includes(callerIdNormalized));

  const rawPilotAllow = String(cfg.CALLING_PILOT_ALLOWLIST_E164 || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const validPilotMobiles = rawPilotAllow
    .map(s => normalizePhone(s))
    .filter(p => p && isIndianMobile(p));
  const singlePilotAllowlistReady = rawPilotAllow.length === 1 && validPilotMobiles.length === 1;

  const expectedVobizDomainHint = String(cfg.VOBIZ_SIP_DOMAIN || '').trim();
  const domainHintParsed = expectedVobizDomainHint ? parseSipHostAndPort(expectedVobizDomainHint) : null;

  const kycStatus = String(cfg.VOBIZ_KYC_STATUS || 'UNVERIFIED').trim().toUpperCase();
  const trialEligibility = String(cfg.VOBIZ_TRIAL_OUTBOUND_ELIGIBLE || 'UNVERIFIED').trim().toUpperCase();
  const projectDataRegion = String(cfg.LIVEKIT_CLOUD_DATA_REGION || 'us').trim().toLowerCase();
  const configuredDestCountry = String(cfg.CALLING_SIP_DESTINATION_COUNTRY || 'in').trim().toLowerCase();

  const credentialAudit = inspectCredentialReadiness(cfg);
  const ledgers = inspectLocalLedgersReadOnly({
    liveBudgetPath,
    pilotLedgerPath,
    pilotBudgetLimitInr: Number(cfg.CALLING_PILOT_BUDGET_LIMIT_INR || 0),
  });

  if (cfg.CALLING_EMERGENCY_SHUTDOWN === 'true' || ledgers.pilotBudgetLedger.emergencyShutdown) {
    addBlocker('EMERGENCY_SHUTDOWN_ACTIVE', 'Emergency telephony shutdown is active; clear shutdown only after incident review.');
  }
  if (!urlValid) {
    addBlocker('INVALID_LIVEKIT_CLOUD_URL', 'LIVEKIT_URL is missing or is not a valid wss://<project>.livekit.cloud URL.');
  }
  if (!lkKeyCheck.valid) {
    addBlocker('INVALID_LIVEKIT_API_KEY', 'LIVEKIT_API_KEY is missing, too short, or contains a placeholder.');
  }
  if (!lkSecretCheck.valid) {
    addBlocker('INVALID_LIVEKIT_API_SECRET', 'LIVEKIT_API_SECRET is missing, shorter than 24 characters, or contains a placeholder.');
  }
  if (!trunkIdValid) {
    addBlocker('INVALID_SIP_TRUNK_ID', 'LIVEKIT_SIP_TRUNK_ID_VOBIZ is missing or does not match LiveKit trunk format (ST_...).');
  }
  if (!callerIdNormalized) {
    addBlocker('MISSING_OR_INVALID_CALLER_ID', 'CALLING_SIP_CALLER_ID is missing or is not a valid E.164 number (+91XXXXXXXXXX).');
  } else if (!callerIdInAllowlist) {
    addBlocker('CALLER_ID_NOT_IN_PROVISIONED_LIST', 'CALLING_SIP_CALLER_ID is not listed in CALLING_PROVISIONED_CALLER_IDS.');
  }
  if (rawPilotAllow.length > 1 || (rawPilotAllow.length === 1 && !singlePilotAllowlistReady)) {
    addBlocker('INVALID_PILOT_ALLOWLIST_FORMAT', 'CALLING_PILOT_ALLOWLIST_E164 must contain at most one valid Indian mobile E.164 (+91[6-9]XXXXXXXXX).');
  }
  if (domainHintParsed && (!domainHintParsed.valid || !isExpectedVobizDomain(domainHintParsed.host))) {
    addBlocker('INVALID_VOBIZ_SIP_DOMAIN_HINT', 'VOBIZ_SIP_DOMAIN hint is malformed or is not a *.vobiz.ai domain.');
  }
  if (configuredDestCountry !== 'in') {
    addBlocker('INVALID_LOCAL_DESTINATION_COUNTRY', 'CALLING_SIP_DESTINATION_COUNTRY must be set to "in" for Indian COD verification.');
  }

  // Local JWT signing compatibility check (verifies key/secret work with livekit-server-sdk AccessToken)
  let jwtSigningCompatible = false;
  if (urlValid && lkKeyCheck.valid && lkSecretCheck.valid) {
    try {
      const { AccessToken } = await sdk();
      const token = new AccessToken(cfg.LIVEKIT_API_KEY.trim(), cfg.LIVEKIT_API_SECRET.trim(), {
        identity: 'northstar-preflight-probe',
        ttl: '30s',
      });
      token.addGrant({ roomList: true });
      const minted = await token.toJwt();
      jwtSigningCompatible = typeof minted === 'string' && minted.split('.').length === 3;
    } catch (err) {
      addBlocker('JWT_SIGNING_INCOMPATIBLE', `LiveKit SDK rejected API key/secret during local JWT signing: ${err?.message || 'invalid key'}`);
    }
  }

  // Probe local worker readiness best-effort (never blocks offline config validation, reported in readiness)
  let workerReadiness = { reachable: false, status: 'OFFLINE', healthUrl: cfg.VOICE_WORKER_HEALTH_URL || 'http://127.0.0.1:8081/' };
  if (typeof workerHealthFetch === 'function') {
    try {
      const res = await workerHealthFetch(workerReadiness.healthUrl, { signal: AbortSignal.timeout(1200) });
      workerReadiness = {
        reachable: Boolean(res?.ok),
        status: res?.ok ? 'UP' : `HTTP_${res?.status ?? 'ERR'}`,
        healthUrl: workerReadiness.healthUrl,
      };
    } catch {
      workerReadiness = { ...workerReadiness, reachable: false, status: 'UNREACHABLE' };
    }
  }

  const configurationValid =
    urlValid &&
    lkKeyCheck.valid &&
    lkSecretCheck.valid &&
    jwtSigningCompatible &&
    trunkIdValid &&
    Boolean(callerIdNormalized) &&
    callerIdInAllowlist &&
    configuredDestCountry === 'in' &&
    (!domainHintParsed || (domainHintParsed.valid && isExpectedVobizDomain(domainHintParsed.host)));

  let dnsSummary = { checked: false, liveKitHostResolved: false, sipDomainResolved: null };
  let cloudAuthSummary = {
    attempted: false,
    authenticated: false,
    roomListPermissionGranted: false,
    sipAdminPermissionGranted: false,
    activeRoomsTotal: null,
    activePilotRooms: null,
    activeCallingRooms: null,
    activeVoiceLabRooms: null,
  };
  let trunkSummary = {
    attempted: false,
    discovered: false,
    projectOutboundTrunkCount: null,
    trunkIdMatched: false,
    trunkName: null,
    sipDomainHost: null,
    sipDomainPort: null,
    sipDomainMatchesVobiz: false,
    callerIdAssociatedOnTrunk: false,
    maskedTrunkNumbers: [],
    authUsernamePresent: false,
    vobizRemoteDigestAuthVerified: false,
    transport: null,
    tlsSignalingConfigured: false,
    srtpEncryption: null,
    destinationCountry: null,
    indiaCountryConfiguredOnTrunk: false,
  };

  if (configurationValid && !offlineOnly && blockers.length === 0) {
    // 2. DNS resolution check on LiveKit Cloud hostname
    dnsSummary = { checked: true, liveKitHostResolved: false, sipDomainResolved: null };
    try {
      await dnsLookup(liveKitHostname);
      dnsSummary.liveKitHostResolved = true;
    } catch (err) {
      const classified = classifyRpcFailure(err, cfg);
      addBlocker(classified.blockerCode, classified.message);
    }

    // 3. Read-only RoomServiceClient.listRooms([]) -> verifies auth, TLS connectivity & active session state
    if (dnsSummary.liveKitHostResolved) {
      cloudAuthSummary.attempted = true;
      try {
        const { RoomServiceClient } = await sdk();
        const roomClient = new RoomServiceClient(
          httpHostUrl,
          cfg.LIVEKIT_API_KEY.trim(),
          cfg.LIVEKIT_API_SECRET.trim(),
          { requestTimeout: requestTimeoutSeconds },
        );
        const rooms = await roomClient.listRooms([]);
        if (!Array.isArray(rooms)) {
          addBlocker('PARTIAL_PROVIDER_RESPONSE', 'LiveKit Cloud listRooms returned a non-array response.');
        } else {
          cloudAuthSummary.authenticated = true;
          cloudAuthSummary.roomListPermissionGranted = true;
          cloudAuthSummary.activeRoomsTotal = rooms.length;
          cloudAuthSummary.activePilotRooms = rooms.filter(r => String(r?.name || '').startsWith('northstar-pilot-')).length;
          cloudAuthSummary.activeCallingRooms = rooms.filter(r => String(r?.name || '').startsWith('northstar-cod-')).length;
          cloudAuthSummary.activeVoiceLabRooms = rooms.filter(r => String(r?.name || '').startsWith('voice-lab-')).length;
          if (cloudAuthSummary.activePilotRooms > 0) {
            addWarning('ACTIVE_PILOT_ROOM_PRESENT', `${cloudAuthSummary.activePilotRooms} active pilot room(s) currently open in LiveKit Cloud.`);
          }
        }
      } catch (err) {
        const classified = classifyRpcFailure(err, cfg);
        const code = classified.blockerCode === 'LIVEKIT_PERMISSION_DENIED'
          ? 'LIVEKIT_ROOM_LIST_PERMISSION_DENIED'
          : classified.blockerCode;
        addBlocker(code, classified.message);
      }
    }

    // 4. Read-only SipClient.listSipOutboundTrunk() -> verifies sip.admin permission & exact Vobiz trunk config
    if (cloudAuthSummary.authenticated && !skipTrunkCheck) {
      trunkSummary.attempted = true;
      try {
        const { SipClient } = await sdk();
        const sipClient = new SipClient(
          httpHostUrl,
          cfg.LIVEKIT_API_KEY.trim(),
          cfg.LIVEKIT_API_SECRET.trim(),
          { requestTimeout: requestTimeoutSeconds },
        );
        const trunks = await sipClient.listSipOutboundTrunk();
        if (!Array.isArray(trunks)) {
          addBlocker('PARTIAL_PROVIDER_RESPONSE', 'LiveKit Cloud listSipOutboundTrunk returned a malformed non-array payload.');
        } else {
          cloudAuthSummary.sipAdminPermissionGranted = true;
          trunkSummary.projectOutboundTrunkCount = trunks.length;
          const matched = trunks.find(t => t && String(t.sipTrunkId || '').trim() === trunkIdRaw) || null;
          if (!matched) {
            addBlocker(
              'TRUNK_NOT_FOUND_IN_PROJECT',
              `Configured LIVEKIT_SIP_TRUNK_ID_VOBIZ was not found among ${trunks.length} outbound trunk(s) in this LiveKit Cloud project.`,
            );
          } else if (typeof matched.address !== 'string' || !Array.isArray(matched.numbers)) {
            addBlocker(
              'PARTIAL_PROVIDER_RESPONSE',
              'LiveKit Cloud outbound trunk record is missing required address or numbers fields.',
            );
          } else {
            trunkSummary.discovered = true;
            trunkSummary.trunkIdMatched = true;
            trunkSummary.trunkName = matched.name ? redactSensitiveText(String(matched.name).slice(0, 80), cfg) : null;

            const parsedAddr = parseSipHostAndPort(matched.address);
            trunkSummary.sipDomainHost = parsedAddr.host;
            trunkSummary.sipDomainPort = parsedAddr.port;
            trunkSummary.sipDomainMatchesVobiz = parsedAddr.valid && isExpectedVobizDomain(parsedAddr.host, expectedVobizDomainHint);

            if (!parsedAddr.valid) {
              addBlocker('INVALID_REMOTE_SIP_ADDRESS', 'Outbound SIP trunk address on LiveKit Cloud is empty or malformed.');
            } else if (!trunkSummary.sipDomainMatchesVobiz) {
              addBlocker(
                'WRONG_SIP_DOMAIN',
                expectedVobizDomainHint
                  ? `LiveKit trunk SIP host (${parsedAddr.host}) does not match expected VOBIZ_SIP_DOMAIN (${domainHintParsed?.host}).`
                  : `LiveKit trunk SIP host (${parsedAddr.host}) is not a recognized *.vobiz.ai domain.`,
              );
            } else {
              try {
                await dnsLookup(parsedAddr.host);
                dnsSummary.sipDomainResolved = true;
              } catch {
                dnsSummary.sipDomainResolved = false;
                // Note: SRV-only SIP domains may not publish A/AAAA records; surface as warning unless host is invalid
                addWarning(
                  'SIP_DOMAIN_A_RECORD_UNRESOLVED',
                  `Direct A/AAAA lookup for ${parsedAddr.host} did not resolve locally (SIP SRV NAPTR may still be used by LiveKit Cloud).`,
                );
              }
            }

            const normalizedTrunkNumbers = matched.numbers
              .map(n => normalizeCallerId(String(n || '')))
              .filter(Boolean);
            trunkSummary.maskedTrunkNumbers = normalizedTrunkNumbers.map(n => maskPhoneForDisplay(n));
            trunkSummary.callerIdAssociatedOnTrunk = Boolean(
              callerIdNormalized && normalizedTrunkNumbers.includes(callerIdNormalized),
            );
            if (!trunkSummary.callerIdAssociatedOnTrunk) {
              addBlocker(
                'CALLER_ID_NOT_ON_TRUNK',
                'Configured CALLING_SIP_CALLER_ID is not associated with the numbers array on the LiveKit Cloud outbound trunk.',
              );
            }

            trunkSummary.authUsernamePresent = Boolean(matched.authUsername && String(matched.authUsername).trim().length > 0);
            if (!trunkSummary.authUsernamePresent) {
              addWarning(
                'TRUNK_AUTH_USERNAME_EMPTY',
                'Outbound trunk authUsername appears empty on LiveKit Cloud; verify whether Vobiz trunk requires digest authentication or IP ACL.',
              );
            }

            const rawTransport = matched.transport ?? 0;
            const transportLabel = SIP_TRANSPORT_LABELS[rawTransport] || String(rawTransport);
            trunkSummary.transport = transportLabel;
            trunkSummary.tlsSignalingConfigured = transportLabel === 'SIP_TRANSPORT_TLS';

            const rawEnc = matched.media?.encryption ?? matched.mediaEncryption ?? 0;
            const srtpLabel = SIP_MEDIA_ENCRYPTION_LABELS[rawEnc] || String(rawEnc);
            trunkSummary.srtpEncryption = srtpLabel;
            if (srtpLabel === 'SIP_MEDIA_ENCRYPT_REQUIRE') {
              addWarning(
                'SRTP_REQUIRED_CARRIER_COMPATIBILITY_CHECK',
                'Trunk requires SRTP (SIP_MEDIA_ENCRYPT_REQUIRE); confirm Vobiz outbound trunk has TLS+SRTP enabled or calls will fail with SIP 488 Not Acceptable Here.',
              );
            }

            const remoteCountry = String(matched.destinationCountry || '').trim().toLowerCase();
            trunkSummary.destinationCountry = remoteCountry || null;
            trunkSummary.indiaCountryConfiguredOnTrunk = remoteCountry === 'in';
            if (!trunkSummary.indiaCountryConfiguredOnTrunk) {
              addBlocker(
                'INVALID_TRUNK_INDIA_ROUTING',
                `LiveKit outbound SIP trunk destinationCountry is "${remoteCountry || 'unset'}" (must be "in" for India routing).`,
              );
            }
          }
        }
      } catch (err) {
        const classified = classifyRpcFailure(err, cfg);
        const code = classified.blockerCode === 'LIVEKIT_PERMISSION_DENIED'
          ? 'LIVEKIT_SIP_ADMIN_PERMISSION_DENIED'
          : classified.blockerCode;
        addBlocker(code, classified.message);
      }
    }
  }

  // 5. Evaluate Vobiz KYC, Trial Eligibility, US Data Region Routing & Pilot Readiness
  if (kycStatus === 'REJECTED') {
    addBlocker('VOBIZ_KYC_REJECTED', 'Vobiz KYC status is marked REJECTED (previous DigiLocker rejection unresolved).');
  }
  if (trialEligibility === 'BLOCKED') {
    addBlocker('VOBIZ_TRIAL_OUTBOUND_BLOCKED', 'Vobiz trial voice number is marked BLOCKED for Indian PSTN outbound SIP.');
  }

  const routingAssessment = Object.freeze({
    projectDataRegion,
    urlRegionHint: inferredUrlRegionHint,
    configuredDestinationCountry: configuredDestCountry,
    trunkDestinationCountry: trunkSummary.destinationCountry,
    indiaEdgeRequested: configuredDestCountry === 'in' && (trunkSummary.indiaCountryConfiguredOnTrunk || offlineOnly || skipTrunkCheck),
    hardRegionPinGuaranteed: false,
    crossRegionFallbackPossible: true,
    usControlPlaneLatencyAndCarrierIpAdvisory:
      projectDataRegion === 'us'
        ? 'LiveKit Cloud project data region is United States ("us"). Setting destination_country="in" requests India SIP edge routing, but LiveKit Cloud does not hard-block fallback to non-India POPs and Vobiz SBC IP/region acceptance + actual PSTN RTT remain unverified until an authorized test call.'
        : 'Verify LiveKit Cloud POP selection and carrier SBC IP allowlist on first authorized test call.',
  });

  if (projectDataRegion === 'us') {
    addWarning('US_DATA_REGION_INDIA_SIP_FALLBACK_RISK', routingAssessment.usControlPlaneLatencyAndCarrierIpAdvisory);
  }

  const providerEligibilityVerified = kycStatus === 'VERIFIED' && trialEligibility === 'ELIGIBLE';
  if (!providerEligibilityVerified && kycStatus !== 'REJECTED' && trialEligibility !== 'BLOCKED') {
    addWarning(
      'VOBIZ_ELIGIBILITY_UNVERIFIED',
      `Vobiz account/number eligibility is unverified (VOBIZ_KYC_STATUS=${kycStatus}, VOBIZ_TRIAL_OUTBOUND_ELIGIBLE=${trialEligibility}). LiveKit trunk discovery does NOT prove Vobiz will accept outbound Indian PSTN calls.`,
    );
  }

  const pilotAuthorizationPrerequisites = Object.freeze({
    singleDeveloperAllowlistConfigured: singlePilotAllowlistReady,
    maskedAllowlistedNumber: singlePilotAllowlistReady ? maskPhoneForDisplay(validPilotMobiles[0]) : null,
    sarvamApiKeyReady: credentialAudit.sarvamCredentialsReady,
    internalWebhookSecretsReady: credentialAudit.variables
      .filter(v => v.category === 'INTERNAL_AUTH')
      .every(v => v.valid),
    pilotBudgetAllowanceConfigured: Number(cfg.CALLING_PILOT_BUDGET_LIMIT_INR || 0) > 0,
    pilotAttemptsAvailable: ledgers.pilotBudgetLedger.consumedAttempts < ledgers.pilotBudgetLedger.maxAuthorizedAttempts,
    zeroActivePilotRooms: (cloudAuthSummary.activePilotRooms ?? 0) === 0,
    safeRuntimePosturePreserved:
      (cfg.CALLING_PROVIDER || 'SANDBOX') === 'SANDBOX' &&
      (cfg.CALLING_DISPATCH_MODE || 'DRY_RUN') === 'DRY_RUN' &&
      cfg.CALLING_TELEPHONY_ENABLED !== 'true',
  });

  // 6. Determine authoritative overall status across all 7 required states
  let overallStatus;
  if (blockers.length > 0) {
    overallStatus = PreflightStatus.BLOCKED;
  } else if (offlineOnly) {
    overallStatus = PreflightStatus.CONFIGURATION_VALID;
  } else if (skipTrunkCheck) {
    overallStatus = cloudAuthSummary.authenticated
      ? PreflightStatus.CLOUD_AUTHENTICATED
      : PreflightStatus.BLOCKED;
  } else if (!trunkSummary.discovered || !trunkSummary.sipDomainMatchesVobiz ||
             !trunkSummary.callerIdAssociatedOnTrunk || !trunkSummary.indiaCountryConfiguredOnTrunk) {
    overallStatus = PreflightStatus.BLOCKED;
  } else if (checkScope === 'TRUNK_ONLY') {
    overallStatus = PreflightStatus.TRUNK_DISCOVERED;
  } else if (!providerEligibilityVerified) {
    overallStatus = PreflightStatus.PROVIDER_ELIGIBILITY_UNVERIFIED;
  } else if (
    !pilotAuthorizationPrerequisites.singleDeveloperAllowlistConfigured ||
    !pilotAuthorizationPrerequisites.sarvamApiKeyReady ||
    !pilotAuthorizationPrerequisites.internalWebhookSecretsReady ||
    !pilotAuthorizationPrerequisites.pilotBudgetAllowanceConfigured ||
    !pilotAuthorizationPrerequisites.pilotAttemptsAvailable ||
    !pilotAuthorizationPrerequisites.zeroActivePilotRooms
  ) {
    overallStatus = PreflightStatus.TELEPHONY_MEDIA_UNVERIFIED;
  } else {
    overallStatus = PreflightStatus.READY_FOR_AUTHORIZED_PILOT;
  }

  const stageChecklist = Object.freeze({
    CONFIGURATION_VALID: configurationValid && blockers.filter(b => b.code.startsWith('INVALID_') || b.code.startsWith('MISSING_') || b.code.startsWith('CALLER_ID_NOT_IN_')).length === 0,
    CLOUD_AUTHENTICATED: cloudAuthSummary.authenticated,
    TRUNK_DISCOVERED: trunkSummary.discovered && trunkSummary.sipDomainMatchesVobiz && trunkSummary.callerIdAssociatedOnTrunk && trunkSummary.indiaCountryConfiguredOnTrunk,
    PROVIDER_ELIGIBILITY_VERIFIED: providerEligibilityVerified,
    TELEPHONY_MEDIA_VERIFIED: false, // Never true from read-only metadata inspection
    READY_FOR_AUTHORIZED_PILOT: overallStatus === PreflightStatus.READY_FOR_AUTHORIZED_PILOT,
  });

  const pilotConfigVariables = Object.freeze([
    { name: 'LIVEKIT_URL', present: Boolean(rawWsUrl), valid: urlValid },
    { name: 'LIVEKIT_API_KEY', present: lkKeyCheck.present, valid: lkKeyCheck.valid },
    { name: 'LIVEKIT_API_SECRET', present: lkSecretCheck.present, valid: lkSecretCheck.valid },
    { name: 'LIVEKIT_SIP_TRUNK_ID_VOBIZ', present: Boolean(trunkIdRaw), valid: trunkIdValid },
    { name: 'CALLING_SIP_CALLER_ID', present: Boolean(cfg.CALLING_SIP_CALLER_ID), valid: Boolean(callerIdNormalized) },
    { name: 'CALLING_PROVISIONED_CALLER_IDS', present: provisionedCallerIds.length > 0, valid: callerIdInAllowlist },
    { name: 'CALLING_PILOT_ALLOWLIST_E164', present: rawPilotAllow.length > 0, valid: singlePilotAllowlistReady },
    { name: 'VOBIZ_SIP_DOMAIN', present: Boolean(expectedVobizDomainHint), valid: !domainHintParsed || (domainHintParsed.valid && isExpectedVobizDomain(domainHintParsed.host)) },
    { name: 'SARVAM_API_KEY', present: credentialAudit.sarvamCredentialsReady, valid: credentialAudit.sarvamCredentialsReady, reusedFromLocalVoiceEnv: true },
  ]);

  return Object.freeze({
    checkedAtIso: new Date().toISOString(),
    readOnlyNonBillable: true,
    callsPlaced: 0,
    overallStatus,
    telephonyMediaStatus: PreflightStatus.TELEPHONY_MEDIA_UNVERIFIED,
    providerEligibilityStatus: providerEligibilityVerified
      ? 'PROVIDER_ELIGIBILITY_CONFIRMED_BY_OPERATOR'
      : PreflightStatus.PROVIDER_ELIGIBILITY_UNVERIFIED,
    pilotEnvFile: Object.freeze({
      configured: Boolean(isolated.pilotEnvExists),
      locationHint: '%LOCALAPPDATA%\\Northstar\\voice-pilot.env',
      credentialSources: isolated.credentialSources || null,
      reusedLocalKeyNames: isolated.reusedLocalKeyNames,
      loadedPilotKeyNames: isolated.loadedPilotKeyNames,
    }),
    pilotConfigVariables,
    stageChecklist,
    liveKitCloud: Object.freeze({
      urlStructureValid: urlValid,
      liveKitHostname,
      jwtSigningCompatible,
      dns: Object.freeze(dnsSummary),
      ...cloudAuthSummary,
    }),
    sipTrunk: Object.freeze({
      ...trunkSummary,
      maskedConfiguredCallerId: callerIdNormalized ? maskPhoneForDisplay(callerIdNormalized) : null,
      honestyNotice: 'LiveKit trunk discovery confirms LiveKit Cloud metadata only; it does NOT verify Vobiz SIP digest credentials, Vobiz KYC approval, INR credit sufficiency, or two-way PSTN RTP media.',
    }),
    vobizAccountEligibility: Object.freeze({
      kycStatus,
      trialOutboundEligible: trialEligibility,
      verifiedForIndianPstn: providerEligibilityVerified,
    }),
    indiaRoutingAndRegion: routingAssessment,
    pilotAuthorization: pilotAuthorizationPrerequisites,
    ledgers,
    workerReadiness: Object.freeze(workerReadiness),
    blockers: Object.freeze(blockers),
    warnings: Object.freeze(warnings),
  });
}
