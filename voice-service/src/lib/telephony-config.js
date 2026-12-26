/**
 * Provider-neutral Outbound Telephony Configuration, Vobiz/Twilio Trunk Routing,
 * Caller-ID Anti-Spoofing Validation, Concurrency Accounting, and Controlled PSTN Pilot Guard.
 *
 * Security & operational invariants:
 * - Telephony is disabled by default (`CALLING_TELEPHONY_ENABLED !== 'true'`).
 * - Prioritizes Vobiz (`LIVEKIT_SIP_TRUNK_ID_VOBIZ`, `destinationCountry: 'in'`) for Indian E.164 (`+91[6-9]\d{9}`).
 * - Enforces strict caller-ID allowlisting (`CALLING_SIP_CALLER_ID` must belong to `CALLING_PROVISIONED_CALLER_IDS`);
 *   caller-ID overrides outside the provisioned trunk numbers are rejected (`UNAUTHORIZED_CALLER_ID`).
 * - Never exposes SIP credentials, API keys, or trunk auth passwords in logs, metadata, or browser payloads.
 * - Pilot mode (`CALLING_PSTN_PILOT_MODE=true`) blocks general merchant dispatch and restricts dialing to a single
 *   explicitly allowlisted developer-owned mobile number, 1 concurrent call, 1 authorized pilot attempt, and 0 redials.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { isValidLiveKitCloudUrl } from './env-loader.js';
import { isIndianMobile, normalizePhone } from './phone.js';

export const TelephonyProviderId = Object.freeze({
  VOBIZ: 'VOBIZ',
  TWILIO: 'TWILIO',
  GENERIC_SIP: 'GENERIC_SIP',
});

export const SipDeploymentTopology = Object.freeze({
  SELF_HOSTED_LIVEKIT_SIP_REDIS: 'SELF_HOSTED_LIVEKIT_SIP_REDIS',
  LIVEKIT_CLOUD_INDIA_SIP: 'LIVEKIT_CLOUD_INDIA_SIP',
  LOCAL_LOOPBACK_NO_SIP_DAEMON: 'LOCAL_LOOPBACK_NO_SIP_DAEMON',
});

export class TelephonyPolicyError extends Error {
  constructor(code, message, httpStatus = 422, details = {}) {
    super(message);
    this.name = 'TelephonyPolicyError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

const TRUNK_ID_PATTERN = /^(?:ST_[A-Za-z0-9]{4,64}|trunk[_-][A-Za-z0-9_-]{4,64})$/;
const PLACEHOLDER_TRUNK_PATTERN = /^(?:your[_-]|changeme|replace|placeholder|todo|st_xxx+)/i;
const ACCOUNT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/;
// Supports Indian +91 mobile/fixed DIDs (+91[1-9]\d{9}) or TRAI 140/1600 service series (+91140\d{7}, +91160\d{7}) or E.164
const PROVISIONED_CALLER_ID_PATTERN = /^\+(?:91[1-9]\d{9}|[1-9]\d{7,14})$/;

export function normalizeCallerId(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  const withPlus = cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
  return PROVISIONED_CALLER_ID_PATTERN.test(withPlus) ? withPlus : null;
}

export function parseProvisionedCallerIds(env = process.env) {
  const rawList = String(env.CALLING_PROVISIONED_CALLER_IDS || env.CALLING_SIP_CALLER_ID || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const valid = [];
  for (const item of rawList) {
    const normalized = normalizeCallerId(item);
    if (normalized && !valid.includes(normalized)) {
      valid.push(normalized);
    }
  }
  return Object.freeze(valid);
}

export function isValidTrunkId(rawTrunkId) {
  if (typeof rawTrunkId !== 'string') return false;
  const trimmed = rawTrunkId.trim();
  if (!trimmed || PLACEHOLDER_TRUNK_PATTERN.test(trimmed)) return false;
  return TRUNK_ID_PATTERN.test(trimmed);
}

export function detectSipDeploymentTopology(env = process.env) {
  const wsUrl = String(env.LIVEKIT_URL || '').trim();
  if (isValidLiveKitCloudUrl(wsUrl)) {
    return SipDeploymentTopology.LIVEKIT_CLOUD_INDIA_SIP;
  }
  if (env.LIVEKIT_SIP_REDIS_URL || env.LIVEKIT_SIP_SIGNALING_HOST) {
    return SipDeploymentTopology.SELF_HOSTED_LIVEKIT_SIP_REDIS;
  }
  return SipDeploymentTopology.LOCAL_LOOPBACK_NO_SIP_DAEMON;
}

function clampInt(raw, fallback, min, max) {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

/**
 * Inspects telephony & PSTN pilot readiness without exposing any secret values.
 */
export function inspectTelephonyReadiness(env = process.env) {
  const telephonyEnabled = env.CALLING_TELEPHONY_ENABLED === 'true';
  const emergencyShutdown = env.CALLING_EMERGENCY_SHUTDOWN === 'true';
  const pilotMode = env.CALLING_PSTN_PILOT_MODE === 'true';
  const preferredProvider = String(env.CALLING_TELEPHONY_PROVIDER || TelephonyProviderId.VOBIZ)
    .trim()
    .toUpperCase();
  const topology = detectSipDeploymentTopology(env);

  const vobizTrunkValid = isValidTrunkId(env.LIVEKIT_SIP_TRUNK_ID_VOBIZ);
  const twilioTrunkValid = isValidTrunkId(env.LIVEKIT_SIP_TRUNK_ID_TWILIO);
  const genericTrunkValid = isValidTrunkId(env.LIVEKIT_SIP_TRUNK_ID);
  const defaultCallerId = normalizeCallerId(env.CALLING_SIP_CALLER_ID);
  const provisionedCallerIds = parseProvisionedCallerIds(env);
  const callerIdAuthorized = Boolean(defaultCallerId && provisionedCallerIds.includes(defaultCallerId));

  const rawPilotAllowlist = String(env.CALLING_PILOT_ALLOWLIST_E164 || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const validPilotNumbers = rawPilotAllowlist
    .map(s => normalizePhone(s))
    .filter(p => p && isIndianMobile(p));
  const pilotAllowlistValid = rawPilotAllowlist.length === 1 && validPilotNumbers.length === 1;

  const ringingTimeoutSeconds = clampInt(
    env.CALLING_SIP_RINGING_TIMEOUT_SEC,
    pilotMode ? 20 : 25,
    10,
    45,
  );
  const maxConnectedDurationSeconds = clampInt(
    env.CALLING_SIP_MAX_DURATION_SEC,
    pilotMode ? 90 : 120,
    30,
    pilotMode ? 90 : 300,
  );
  const maxConcurrentCalls = pilotMode
    ? 1
    : clampInt(env.CALLING_MAX_CONCURRENT_CALLS, 5, 1, 100);
  const maxConcurrentPerMerchant = pilotMode
    ? 1
    : clampInt(env.CALLING_MAX_CONCURRENT_PER_MERCHANT, 2, 1, 50);

  const missingVariables = [];
  if (!vobizTrunkValid && !genericTrunkValid) {
    missingVariables.push('LIVEKIT_SIP_TRUNK_ID_VOBIZ');
  }
  if (!defaultCallerId) {
    missingVariables.push('CALLING_SIP_CALLER_ID');
  }
  if (provisionedCallerIds.length === 0) {
    missingVariables.push('CALLING_PROVISIONED_CALLER_IDS');
  }
  if (topology === SipDeploymentTopology.LOCAL_LOOPBACK_NO_SIP_DAEMON) {
    missingVariables.push('LIVEKIT_URL (LiveKit Cloud India wss://<project>.livekit.cloud OR self-hosted LIVEKIT_SIP_REDIS_URL)');
  }
  if (pilotMode && !pilotAllowlistValid) {
    missingVariables.push('CALLING_PILOT_ALLOWLIST_E164 (exactly 1 consenting +91 mobile number)');
  }

  const trunkReady = preferredProvider === TelephonyProviderId.TWILIO
    ? twilioTrunkValid
    : (vobizTrunkValid || genericTrunkValid);

  return Object.freeze({
    telephonyEnabled,
    emergencyShutdown,
    pilotMode,
    preferredProvider: Object.values(TelephonyProviderId).includes(preferredProvider)
      ? preferredProvider
      : TelephonyProviderId.VOBIZ,
    deploymentTopology: topology,
    destinationCountry: String(env.CALLING_SIP_DESTINATION_COUNTRY || 'in').trim().toLowerCase(),
    regionPin: String(env.CALLING_SIP_REGION_PIN || 'india').trim().toLowerCase(),
    vobizTrunkConfigured: vobizTrunkValid,
    twilioTrunkConfigured: twilioTrunkValid,
    callerIdConfigured: Boolean(defaultCallerId),
    callerIdAuthorized,
    provisionedCallerIdCount: provisionedCallerIds.length,
    pilotAllowlistValid,
    pilotAllowlistCount: rawPilotAllowlist.length,
    limits: Object.freeze({
      ringingTimeoutSeconds,
      maxConnectedDurationSeconds,
      maxConcurrentCalls,
      maxConcurrentPerMerchant,
      maxPilotAttempts: pilotMode ? clampInt(env.CALLING_PILOT_MAX_ATTEMPTS, 1, 1, 1) : 0,
      pilotRedialsAllowed: 0,
    }),
    readyForAuthorizedOutboundCall:
      telephonyEnabled &&
      !emergencyShutdown &&
      trunkReady &&
      callerIdAuthorized &&
      topology !== SipDeploymentTopology.LOCAL_LOOPBACK_NO_SIP_DAEMON &&
      (!pilotMode || pilotAllowlistValid),
    missingPrerequisites: Object.freeze(missingVariables),
  });
}

/**
 * Validates and resolves an outbound SIP origination plan before invoking `SipClient.createSipParticipant`.
 */
export function resolveOutboundTelephonyPlan(reqBody, env = process.env) {
  if (!reqBody || typeof reqBody !== 'object') {
    throw new TelephonyPolicyError('INVALID_TELEPHONY_REQUEST', 'Dispatch payload object is required', 400);
  }
  if (env.CALLING_EMERGENCY_SHUTDOWN === 'true') {
    throw new TelephonyPolicyError(
      'TELEPHONY_EMERGENCY_SHUTDOWN',
      'Global telephony emergency shutdown is active; outbound dialing is halted.',
      423,
    );
  }
  if (env.CALLING_TELEPHONY_ENABLED !== 'true') {
    throw new TelephonyPolicyError(
      'TELEPHONY_DISABLED',
      'Outbound PSTN/SIP telephony is disabled (CALLING_TELEPHONY_ENABLED != true).',
      403,
    );
  }

  const configuredAccount = String(env.CALLING_PROVIDER_ACCOUNT || '').trim();
  if (!ACCOUNT_ID_PATTERN.test(configuredAccount) || reqBody.providerAccount !== configuredAccount) {
    throw new TelephonyPolicyError(
      'PROVIDER_ACCOUNT_MISMATCH',
      'Dispatch providerAccount does not match configured telephony account.',
      403,
    );
  }

  const pilotMode = env.CALLING_PSTN_PILOT_MODE === 'true';
  const isPilotRequest = reqBody.pilotSession === true;
  if (pilotMode && !isPilotRequest) {
    throw new TelephonyPolicyError(
      'PILOT_MODE_BLOCKS_GENERAL_DISPATCH',
      'General merchant calling dispatch is blocked while CALLING_PSTN_PILOT_MODE is active.',
      403,
    );
  }
  if (isPilotRequest && !pilotMode) {
    throw new TelephonyPolicyError(
      'PILOT_MODE_DISABLED',
      'PSTN pilot session rejected because CALLING_PSTN_PILOT_MODE is disabled.',
      403,
    );
  }

  const destinationPhone = normalizePhone(reqBody.phone);
  if (!destinationPhone) {
    throw new TelephonyPolicyError(
      'INVALID_DESTINATION_NUMBER',
      'Destination phone number is not a valid routable E.164 number.',
      422,
    );
  }

  const indianDestination = isIndianMobile(destinationPhone);
  const allowInternational = env.CALLING_ALLOW_INTERNATIONAL_SIP === 'true' && !pilotMode;
  if (!indianDestination && !allowInternational) {
    throw new TelephonyPolicyError(
      'DISALLOWED_DESTINATION_COUNTRY',
      'Only validated Indian mobile E.164 numbers (+91[6-9]XXXXXXXXX) are permitted.',
      422,
    );
  }

  if (pilotMode) {
    const rawAllow = String(env.CALLING_PILOT_ALLOWLIST_E164 || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const normalizedAllow = rawAllow.map(s => normalizePhone(s)).filter(Boolean);
    if (rawAllow.length !== 1 || normalizedAllow.length !== 1 || !isIndianMobile(normalizedAllow[0])) {
      throw new TelephonyPolicyError(
        'PILOT_ALLOWLIST_INVALID',
        'Pilot mode requires CALLING_PILOT_ALLOWLIST_E164 to contain exactly one valid +91 mobile number.',
        403,
      );
    }
    if (destinationPhone !== normalizedAllow[0]) {
      throw new TelephonyPolicyError(
        'PILOT_DESTINATION_NOT_ALLOWLISTED',
        'Destination number is not in CALLING_PILOT_ALLOWLIST_E164.',
        403,
      );
    }
    if (!String(reqBody.syntheticOrderRef || '').startsWith('PILOT-ORD-')) {
      throw new TelephonyPolicyError(
        'PILOT_REQUIRES_SYNTHETIC_ORDER',
        'Pilot mode permits only isolated synthetic order references (PILOT-ORD-*).',
        422,
      );
    }
  }

  // Caller-ID anti-spoofing verification
  const provisionedCallerIds = parseProvisionedCallerIds(env);
  const defaultCallerId = normalizeCallerId(env.CALLING_SIP_CALLER_ID);
  const requestedCallerId = reqBody.callerId !== undefined && reqBody.callerId !== null && String(reqBody.callerId).trim() !== ''
    ? normalizeCallerId(String(reqBody.callerId))
    : defaultCallerId;

  if (!requestedCallerId || provisionedCallerIds.length === 0 || !provisionedCallerIds.includes(requestedCallerId)) {
    throw new TelephonyPolicyError(
      'UNAUTHORIZED_CALLER_ID',
      'Outbound caller ID is missing, malformed, or not in CALLING_PROVISIONED_CALLER_IDS (anti-spoofing block).',
      422,
    );
  }

  // Provider & outbound trunk selection
  let providerId;
  let sipTrunkId;
  if (indianDestination) {
    const preferred = String(env.CALLING_TELEPHONY_PROVIDER || TelephonyProviderId.VOBIZ).trim().toUpperCase();
    if (preferred === TelephonyProviderId.TWILIO && isValidTrunkId(env.LIVEKIT_SIP_TRUNK_ID_TWILIO)) {
      providerId = TelephonyProviderId.TWILIO;
      sipTrunkId = env.LIVEKIT_SIP_TRUNK_ID_TWILIO.trim();
    } else if (isValidTrunkId(env.LIVEKIT_SIP_TRUNK_ID_VOBIZ)) {
      providerId = TelephonyProviderId.VOBIZ;
      sipTrunkId = env.LIVEKIT_SIP_TRUNK_ID_VOBIZ.trim();
    } else if (isValidTrunkId(env.LIVEKIT_SIP_TRUNK_ID)) {
      providerId = TelephonyProviderId.GENERIC_SIP;
      sipTrunkId = env.LIVEKIT_SIP_TRUNK_ID.trim();
    } else {
      throw new TelephonyPolicyError(
        'MISSING_SIP_TRUNK',
        'No valid Indian outbound SIP trunk ID configured (expected LIVEKIT_SIP_TRUNK_ID_VOBIZ).',
        422,
      );
    }
  } else {
    if (!isValidTrunkId(env.LIVEKIT_SIP_TRUNK_ID_TWILIO)) {
      throw new TelephonyPolicyError(
        'MISSING_SIP_TRUNK',
        'No valid international outbound SIP trunk ID configured (expected LIVEKIT_SIP_TRUNK_ID_TWILIO).',
        422,
      );
    }
    providerId = TelephonyProviderId.TWILIO;
    sipTrunkId = env.LIVEKIT_SIP_TRUNK_ID_TWILIO.trim();
  }

  const ringingTimeoutSeconds = clampInt(
    env.CALLING_SIP_RINGING_TIMEOUT_SEC,
    pilotMode ? 20 : 25,
    10,
    45,
  );
  const maxCallDurationSeconds = clampInt(
    env.CALLING_SIP_MAX_DURATION_SEC,
    pilotMode ? 90 : 120,
    30,
    pilotMode ? 90 : 300,
  );

  return Object.freeze({
    providerId,
    sipTrunkId,
    fromNumber: requestedCallerId,
    destinationPhone,
    destinationCountry: indianDestination ? 'in' : String(env.CALLING_SIP_DESTINATION_COUNTRY || 'us').toLowerCase(),
    regionPin: indianDestination ? String(env.CALLING_SIP_REGION_PIN || 'india').toLowerCase() : 'global',
    providerAccount: configuredAccount,
    pilotMode,
    ringingTimeoutSeconds,
    maxCallDurationSeconds,
    playDialtone: false,
    krispEnabled: env.CALLING_SIP_KRISP_ENABLED === 'true',
    waitUntilAnswered: false,
  });
}

/**
 * In-process concurrency tracker enforcing global and per-merchant active SIP call limits.
 */
export function createTelephonyConcurrencyTracker({
  maxConcurrentCalls = 5,
  maxConcurrentPerMerchant = 2,
  leaseTtlMs = 240_000,
  nowMs = () => Date.now(),
} = {}) {
  const activeByAttempt = new Map();

  function reapExpired() {
    const cutoff = nowMs() - Math.max(1_000, leaseTtlMs);
    for (const [k, entry] of activeByAttempt.entries()) {
      if (entry.acquiredAtMs <= cutoff) {
        activeByAttempt.delete(k);
      }
    }
  }

  function activeForMerchant(merchantId) {
    let count = 0;
    for (const entry of activeByAttempt.values()) {
      if (entry.merchantId === merchantId) count++;
    }
    return count;
  }

  return Object.freeze({
    acquire(callAttemptId, merchantId = 'default', limitsOverride = null) {
      reapExpired();
      const key = String(callAttemptId || '');
      if (!key) {
        throw new TelephonyPolicyError('INVALID_ATTEMPT_ID', 'callAttemptId is required for concurrency lease', 400);
      }
      if (activeByAttempt.has(key)) {
        return { acquired: true, idempotent: true, activeGlobal: activeByAttempt.size };
      }
      const globalCap = limitsOverride?.maxConcurrentCalls ?? maxConcurrentCalls;
      const merchantCap = limitsOverride?.maxConcurrentPerMerchant ?? maxConcurrentPerMerchant;
      if (activeByAttempt.size >= globalCap) {
        throw new TelephonyPolicyError(
          'MAX_CONCURRENT_CALLS_REACHED',
          `Global concurrent telephony limit (${globalCap}) reached.`,
          429,
          { activeGlobal: activeByAttempt.size, maxConcurrentCalls: globalCap },
        );
      }
      const mCount = activeForMerchant(merchantId);
      if (mCount >= merchantCap) {
        throw new TelephonyPolicyError(
          'MERCHANT_CONCURRENCY_LIMIT_REACHED',
          `Merchant concurrent telephony limit (${merchantCap}) reached.`,
          429,
          { activeMerchant: mCount, maxConcurrentPerMerchant: merchantCap },
        );
      }
      activeByAttempt.set(key, { merchantId, acquiredAtMs: nowMs() });
      return { acquired: true, idempotent: false, activeGlobal: activeByAttempt.size };
    },
    release(callAttemptId) {
      reapExpired();
      return activeByAttempt.delete(String(callAttemptId || ''));
    },
    releaseAll() {
      const count = activeByAttempt.size;
      activeByAttempt.clear();
      return count;
    },
    snapshot() {
      reapExpired();
      return Object.freeze({
        activeGlobal: activeByAttempt.size,
        maxConcurrentCalls,
        maxConcurrentPerMerchant,
      });
    },
  });
}

/**
 * Isolated SQLite WAL ledger for Controlled PSTN Pilot attempts (separate from `live-budget-guard.sqlite`
 * so Phase 3C.2-R1 historical spend records remain 100% untouched).
 */
export function openPstnPilotGuard(sqlitePath, {
  maxAuthorizedAttempts = 1,
  maxConcurrentCalls = 1,
  maxDurationSeconds = 90,
  defaultReservationInr = 4.0,
  spendingLimitInr = 0,
} = {}) {
  mkdirSync(dirname(sqlitePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(sqlitePath);
  db.exec(`PRAGMA busy_timeout=3000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS pstn_pilot_control (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      emergency_shutdown INTEGER NOT NULL DEFAULT 0,
      shutdown_reason TEXT,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pstn_pilot_attempts (
      session_id TEXT PRIMARY KEY,
      destination_e164 TEXT NOT NULL,
      synthetic_order_ref TEXT NOT NULL,
      room_name TEXT,
      status TEXT NOT NULL,
      reserved_inr REAL NOT NULL,
      actual_inr REAL NOT NULL DEFAULT 0,
      provider_dial_initiated INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      failure_reason TEXT
    ) STRICT;`);
  try {
    db.exec('ALTER TABLE pstn_pilot_attempts ADD COLUMN room_name TEXT');
  } catch {
    // Column already exists on fresh or migrated pilot guard databases
  }

  db.prepare(`INSERT OR IGNORE INTO pstn_pilot_control (id, emergency_shutdown, updated_at) VALUES (1, 0, ?)`)
    .run(Math.floor(Date.now() / 1000));

  function currentStatus() {
    const ctrl = db.prepare('SELECT emergency_shutdown, shutdown_reason FROM pstn_pilot_control WHERE id=1').get();
    const rows = db.prepare('SELECT * FROM pstn_pilot_attempts ORDER BY created_at ASC').all();
    const activeCount = rows.filter(r => r.status === 'RESERVED' || r.status === 'DIALING' || r.status === 'ACTIVE').length;
    const consumedAttempts = rows.filter(r => r.status !== 'RELEASED_PRE_DIAL').length;
    const committedInr = rows
      .filter(r => r.status === 'COMMITTED')
      .reduce((acc, r) => acc + Number(r.actual_inr || 0), 0);
    const reservedActiveInr = rows
      .filter(r => r.status === 'RESERVED' || r.status === 'DIALING' || r.status === 'ACTIVE')
      .reduce((acc, r) => acc + Number(r.reserved_inr || 0), 0);

    return Object.freeze({
      emergencyShutdown: Boolean(ctrl?.emergency_shutdown),
      shutdownReason: ctrl?.shutdown_reason || null,
      activeCalls: activeCount,
      consumedAttempts,
      maxAuthorizedAttempts,
      maxConcurrentCalls,
      maxDurationSeconds,
      defaultReservationInr,
      spendingLimitInr,
      committedInr: Number(committedInr.toFixed(6)),
      reservedActiveInr: Number(reservedActiveInr.toFixed(6)),
      remainingBudgetInr: Number(Math.max(0, spendingLimitInr - committedInr - reservedActiveInr).toFixed(6)),
    });
  }

  return Object.freeze({
    close: () => db.close(),
    status: currentStatus,
    hasActiveReservation(sessionId) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) return false;
      const row = db.prepare(
        "SELECT 1 AS ok FROM pstn_pilot_attempts WHERE session_id=? AND status IN ('RESERVED', 'DIALING', 'ACTIVE')",
      ).get(sessionId);
      return Boolean(row?.ok);
    },
    getActiveSessions() {
      return db.prepare(
        "SELECT * FROM pstn_pilot_attempts WHERE status IN ('RESERVED', 'DIALING', 'ACTIVE') ORDER BY created_at DESC",
      ).all();
    },
    triggerEmergencyShutdown(reason = 'Manual operator emergency stop') {
      const nowSec = Math.floor(Date.now() / 1000);
      const safeReason = String(reason).slice(0, 240);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE pstn_pilot_control SET emergency_shutdown=1, shutdown_reason=?, updated_at=? WHERE id=1')
          .run(safeReason, nowSec);
        db.prepare(`
          UPDATE pstn_pilot_attempts
             SET status = CASE WHEN provider_dial_initiated = 1 THEN 'ABORTED_EMERGENCY_SHUTDOWN' ELSE 'RELEASED_PRE_DIAL' END,
                 reserved_inr = CASE WHEN provider_dial_initiated = 1 THEN reserved_inr ELSE 0 END,
                 actual_inr = CASE WHEN provider_dial_initiated = 1 AND actual_inr <= 0 THEN reserved_inr ELSE actual_inr END,
                 failure_reason = COALESCE(failure_reason, ?),
                 updated_at = ?
           WHERE status IN ('RESERVED', 'DIALING', 'ACTIVE')
        `).run(safeReason, nowSec);
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
      return currentStatus();
    },
    reservePilotCall({ sessionId, destinationE164, syntheticOrderRef, roomName = null, reservationInr = defaultReservationInr }) {
      const st = currentStatus();
      if (st.emergencyShutdown) {
        return { allowed: false, code: 'PILOT_EMERGENCY_SHUTDOWN', status: st };
      }
      const existing = db.prepare('SELECT * FROM pstn_pilot_attempts WHERE session_id=?').get(sessionId);
      if (existing) {
        return { allowed: false, code: 'DUPLICATE_PILOT_SESSION_NO_REDIAL', status: st };
      }
      if (spendingLimitInr <= 0 || st.committedInr + st.reservedActiveInr + reservationInr > spendingLimitInr + 1e-9) {
        return { allowed: false, code: 'PILOT_BUDGET_LIMIT_EXCEEDED', status: st };
      }
      if (st.activeCalls >= maxConcurrentCalls) {
        return { allowed: false, code: 'PILOT_CONCURRENT_CALL_ACTIVE', status: st };
      }
      if (st.consumedAttempts >= maxAuthorizedAttempts) {
        return { allowed: false, code: 'PILOT_MAX_ATTEMPTS_REACHED', status: st };
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const safeRoom = typeof roomName === 'string' && roomName.startsWith('northstar-pilot-') ? roomName : null;
      db.prepare(`INSERT INTO pstn_pilot_attempts
        (session_id, destination_e164, synthetic_order_ref, room_name, status, reserved_inr, actual_inr, provider_dial_initiated, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'RESERVED', ?, 0, 0, ?, ?)`)
        .run(sessionId, destinationE164, syntheticOrderRef, safeRoom, reservationInr, nowSec, nowSec);
      return { allowed: true, code: 'RESERVED', status: currentStatus() };
    },
    markDialInitiated(sessionId) {
      db.prepare(`UPDATE pstn_pilot_attempts SET status='DIALING', provider_dial_initiated=1, updated_at=? WHERE session_id=?`)
        .run(Math.floor(Date.now() / 1000), sessionId);
    },
    markDialAmbiguousOrFailed(sessionId, failureReason = 'AMBIGUOUS_PILOT_ORIGINATION') {
      const nowSec = Math.floor(Date.now() / 1000);
      db.prepare(`
        UPDATE pstn_pilot_attempts
           SET status='FAILED_NO_REDIAL',
               failure_reason=?,
               updated_at=?
         WHERE session_id=?
           AND status IN ('RESERVED', 'DIALING', 'ACTIVE')
      `).run(String(failureReason).slice(0, 200), nowSec, sessionId);
      return currentStatus();
    },
    markDialTerminatedByOperator(sessionId, reason = 'Manual operator termination') {
      const nowSec = Math.floor(Date.now() / 1000);
      const safeReason = String(reason || 'Manual operator termination').slice(0, 200);
      db.prepare(`
        UPDATE pstn_pilot_attempts
           SET status = CASE WHEN provider_dial_initiated = 1 THEN 'TERMINATED_BY_OPERATOR_NO_REDIAL' ELSE 'RELEASED_PRE_DIAL' END,
               reserved_inr = CASE WHEN provider_dial_initiated = 1 THEN reserved_inr ELSE 0 END,
               failure_reason=?,
               updated_at=?
         WHERE session_id=?
           AND status IN ('RESERVED', 'DIALING', 'ACTIVE')
      `).run(safeReason, nowSec, sessionId);
      return currentStatus();
    },
    releaseIfPreDial(sessionId, failureReason = 'PRE_DIAL_ABORT') {
      const row = db.prepare('SELECT * FROM pstn_pilot_attempts WHERE session_id=?').get(sessionId);
      if (!row || row.provider_dial_initiated === 1) return false;
      db.prepare(`UPDATE pstn_pilot_attempts SET status='RELEASED_PRE_DIAL', reserved_inr=0, failure_reason=?, updated_at=? WHERE session_id=?`)
        .run(String(failureReason).slice(0, 200), Math.floor(Date.now() / 1000), sessionId);
      return true;
    },
    settlePilotCall(sessionId, actualInr, failureReason = null) {
      db.prepare(`UPDATE pstn_pilot_attempts SET status='COMMITTED', actual_inr=?, failure_reason=?, updated_at=? WHERE session_id=?`)
        .run(Math.max(0, Number(actualInr || 0)), failureReason ? String(failureReason).slice(0, 200) : null, Math.floor(Date.now() / 1000), sessionId);
      return currentStatus();
    },
    listAttempts() {
      return db.prepare('SELECT * FROM pstn_pilot_attempts ORDER BY created_at DESC').all();
    },
  });
}
