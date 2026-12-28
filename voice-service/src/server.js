import {
  loadVoiceServiceEnvFile,
  normalizeLiveKitHttpUrl,
  redactSensitiveText,
  VOICE_DOTENV_AUTHORITATIVE_KEYS,
} from './lib/env-loader.js';
import { isExpectedVobizDomain, parseSipHostAndPort } from './lib/cloud-preflight.js';
import { dispatchMetadata } from '../profiles/northstar-cod-verify/agent.js';
import http from 'node:http';
import { homedir } from 'node:os';
import { openLedger } from './lib/dispatch-ledger.js';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePhone, isIndianMobile } from './lib/phone.js';
import { isDnd } from './lib/dnd.js';
import { signPayload, verifySignature } from './lib/signature.js';
import { createVoiceLabGatewayHandler } from './lib/voice-lab-gateway.js';
import {
  createTelephonyConcurrencyTracker,
  inspectTelephonyReadiness,
  normalizeCallerId,
  openPstnPilotGuard,
  resolveOutboundTelephonyPlan,
  TelephonyPolicyError,
  TelephonyProviderId,
} from './lib/telephony-config.js';
import { computePilotTelephonyCostScenarios } from './lib/usage-cost.js';

loadVoiceServiceEnvFile(undefined, process.env, { overrideKeys: VOICE_DOTENV_AUTHORITATIVE_KEYS });

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROFILE = JSON.parse(
  readFileSync(resolve(__dirname, '../profiles/northstar-cod-verify/profile.json'), 'utf8')
);

const PORT = Number(process.env.VOICE_SERVICE_PORT || 3104);
const HOST = process.env.VOICE_SERVICE_HOST || '0.0.0.0';
const DISPATCH_MODE = (process.env.CALLING_DISPATCH_MODE || 'DRY_RUN').toUpperCase();
const WEBHOOK_SECRET =
  process.env.CALLING_WEBHOOK_SECRET || 'northstar-dev-calling-webhook-signing-secret-min-32b';

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

class PayloadTooLargeError extends Error {
  constructor() { super('Payload too large'); this.code = 'PAYLOAD_TOO_LARGE'; }
}

class BadJsonError extends Error {
  constructor(msg = 'Malformed JSON payload') { super(msg); this.code = 'BAD_JSON'; }
}

function parseJsonBody(raw) {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    throw new BadJsonError();
  }
}

function createBoundedRateLimiter({ maxPerWindow = 1200, windowMs = 60_000, maxKeys = 10_000 } = {}) {
  const buckets = new Map();
  return {
    allow(key, nowMs = Date.now()) {
      if (buckets.size >= maxKeys) {
        for (const [k, v] of buckets) {
          if (nowMs - v.startMs >= windowMs) buckets.delete(k);
        }
        if (buckets.size >= maxKeys) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey !== undefined) buckets.delete(oldestKey);
        }
      }
      const cur = buckets.get(key);
      if (!cur || nowMs - cur.startMs >= windowMs) {
        buckets.set(key, { startMs: nowMs, count: 1 });
        return true;
      }
      cur.count += 1;
      return cur.count <= maxPerWindow;
    },
    size() { return buckets.size; },
  };
}

function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const contentLength = Number(req.headers?.['content-length'] || 0);
    if (Number.isFinite(contentLength) && contentLength > 1_048_576) {
      req.resume();
      rejectBody(new PayloadTooLargeError());
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (c) => {
      if (settled) return;
      size += c.length;
      if (size > 1_048_576) {
        settled = true;
        chunks.length = 0;
        req.resume();
        rejectBody(new PayloadTooLargeError());
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolveBody(Buffer.concat(chunks).toString('utf8'));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        rejectBody(err);
      }
    });
  });
}

export function liveKitProvider(secret, env = process.env, sdk = () => import('livekit-server-sdk'), options = {}) {
  const enforceStrictPolicy = options.strictTelephonyPolicy === true ||
    env.CALLING_TELEPHONY_STRICT === 'true' ||
    env.CALLING_PSTN_PILOT_MODE === 'true' ||
    env.CALLING_EMERGENCY_SHUTDOWN === 'true' ||
    Boolean(env.CALLING_SIP_CALLER_ID);
  const rpcTimeoutSec = Math.max(2, Math.min(20, Number(options.requestTimeoutSeconds || env.LIVEKIT_RPC_TIMEOUT_SEC || 8)));

  async function terminate(roomName) {
    if (!roomName) return false;
    const { RoomServiceClient } = await sdk();
    if (!RoomServiceClient) return false;
    const httpUrl = normalizeLiveKitHttpUrl(env.LIVEKIT_URL);
    if (!httpUrl || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET) return false;
    const client = new RoomServiceClient(httpUrl, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
      requestTimeout: rpcTimeoutSec,
    });
    await client.deleteRoom(roomName);
    return true;
  }

  /**
   * Read-only pre-dial verification of the remote LiveKit outbound SIP trunk (when supported by `SipClient`)
   * BEFORE creating any room, agent dispatch, or SIP participant.
   */
  async function verifyRemoteTrunkPreDial(sipClient, plan) {
    if (!plan || typeof sipClient?.listSipOutboundTrunk !== 'function') return;
    let trunks;
    try {
      trunks = await sipClient.listSipOutboundTrunk();
    } catch (err) {
      const code = String(err?.code || '').toLowerCase();
      const status = Number(err?.status || 0);
      if (status === 401 || code === 'unauthenticated') {
        throw new TelephonyPolicyError(
          'LIVEKIT_AUTH_FAILED',
          'LiveKit Cloud rejected API credentials before SIP origination.',
          403,
          { preDialVerified: true },
        );
      }
      if (status === 403 || code === 'permission_denied') {
        throw new TelephonyPolicyError(
          'LIVEKIT_SIP_PERMISSION_DENIED',
          'LiveKit API key lacks sip.admin permission for trunk verification.',
          403,
          { preDialVerified: true },
        );
      }
      throw new TelephonyPolicyError(
        'LIVEKIT_PRE_DIAL_UNREACHABLE',
        'Could not reach LiveKit Cloud to verify outbound SIP trunk before dialing.',
        503,
        { preDialVerified: true },
      );
    }
    if (!Array.isArray(trunks)) {
      throw new TelephonyPolicyError(
        'INVALID_TRUNK_LIST_RESPONSE',
        'LiveKit Cloud returned an invalid outbound trunk list before dialing.',
        502,
        { preDialVerified: true },
      );
    }
    const matched = trunks.find(t => t && String(t.sipTrunkId || '').trim() === plan.sipTrunkId);
    if (!matched) {
      throw new TelephonyPolicyError(
        'STALE_OR_UNKNOWN_SIP_TRUNK',
        'Configured outbound SIP trunk ID does not exist in the authenticated LiveKit project.',
        422,
        { preDialVerified: true },
      );
    }
    if (plan.providerId === TelephonyProviderId.VOBIZ) {
      const parsedAddr = parseSipHostAndPort(matched.address);
      if (!parsedAddr.valid || !isExpectedVobizDomain(parsedAddr.host, env.VOBIZ_SIP_DOMAIN)) {
        throw new TelephonyPolicyError(
          'SIP_DOMAIN_MISMATCH',
          'Remote LiveKit trunk SIP domain does not match expected Vobiz SIP domain.',
          422,
          { preDialVerified: true },
        );
      }
    }
    const remoteNumbers = Array.isArray(matched.numbers)
      ? matched.numbers.map(n => normalizeCallerId(String(n || ''))).filter(Boolean)
      : [];
    if (!remoteNumbers.includes(plan.fromNumber)) {
      throw new TelephonyPolicyError(
        'CALLER_ID_NOT_ON_TRUNK',
        'Configured outbound caller ID is not associated with the LiveKit outbound SIP trunk.',
        422,
        { preDialVerified: true },
      );
    }
    if (plan.destinationCountry === 'in') {
      const remoteCountry = String(matched.destinationCountry || '').trim().toLowerCase();
      if (remoteCountry !== 'in') {
        throw new TelephonyPolicyError(
          'INVALID_TRUNK_COUNTRY_ROUTING',
          'LiveKit outbound SIP trunk destinationCountry must be "in" for Indian destinations.',
          422,
          { preDialVerified: true },
        );
      }
    }
  }

  async function originate(reqBody, roomName, providerCallId, deadline, hooks = {}) {
    if (!reqBody || typeof reqBody !== 'object') {
      throw new Error('Dispatch request body is required');
    }
    const phone = normalizePhone(reqBody.phone);
    const { AgentDispatchClient, SipClient } = await sdk();
    const lkUrl = normalizeLiveKitHttpUrl(env.LIVEKIT_URL);
    const lkKey = env.LIVEKIT_API_KEY;
    const lkSecret = env.LIVEKIT_API_SECRET;

    let plan = null;
    if (enforceStrictPolicy || reqBody.callerId !== undefined) {
      plan = resolveOutboundTelephonyPlan({
        ...reqBody,
        providerAccount: reqBody.providerAccount || env.CALLING_PROVIDER_ACCOUNT || 'default',
      }, env);
    }

    const trunkId = plan
      ? plan.sipTrunkId
      : (isIndianMobile(phone) ? env.LIVEKIT_SIP_TRUNK_ID_VOBIZ : env.LIVEKIT_SIP_TRUNK_ID_TWILIO);

    if (!lkUrl || !lkKey || !lkSecret || !trunkId) {
      throw new Error('LIVE mode requires LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, and SIP trunk ID');
    }

    if (!(Date.now() < deadline)) throw new Error('Stale dispatch');

    const sipClient = new SipClient(lkUrl, lkKey, lkSecret, { requestTimeout: rpcTimeoutSec });
    if (plan && options.skipRemoteTrunkVerify !== true && env.CALLING_SKIP_REMOTE_TRUNK_VERIFY !== 'true') {
      await verifyRemoteTrunkPreDial(sipClient, plan);
    }

    // Mark dial initiated only AFTER all pre-dial local & remote trunk checks have passed
    hooks?.onBeforeNetworkDial?.();

    const agentName = env.LIVEKIT_AGENT_NAME || 'northstar-cod-agent';
    const dispatchClient = new AgentDispatchClient(lkUrl, lkKey, lkSecret, { requestTimeout: rpcTimeoutSec });
    const created = await dispatchClient.createDispatch(roomName, agentName, {
      metadata: dispatchMetadata(
        plan ? { ...reqBody, transport: 'SIP_PSTN', sipTrunkId: plan.sipTrunkId } : reqBody,
        roomName,
        providerCallId,
        secret,
      ),
    });

    // Agent setup can outlast the caller's HTTP timeout. Never start SIP on a stale request,
    // and clean up any pre-SIP dispatch/room on a best-effort basis before aborting.
    if (!(Date.now() < deadline)) {
      try {
        if (created?.id && typeof dispatchClient.deleteDispatch === 'function') {
          await dispatchClient.deleteDispatch(created.id, roomName);
        }
        await terminate(roomName);
      } catch {
        // Best-effort pre-SIP cleanup only
      }
      throw new Error('Agent setup expired');
    }

    await sipClient.createSipParticipant(trunkId, plan ? plan.destinationPhone : phone, roomName, {
      ...(plan?.fromNumber ? { fromNumber: plan.fromNumber } : {}),
      participantIdentity: providerCallId,
      participantName: 'Customer',
      playDialtone: false,
      ringingTimeout: plan ? plan.ringingTimeoutSeconds : 30,
      maxCallDuration: plan ? plan.maxCallDurationSeconds : 240,
      ...(plan?.krispEnabled ? { krispEnabled: true } : {}),
      waitUntilAnswered: false,
      timeout: Math.min(10, rpcTimeoutSec),
    });
  }

  async function present(room, identity) {
    const { RoomServiceClient } = await sdk();
    const httpUrl = normalizeLiveKitHttpUrl(env.LIVEKIT_URL);
    const client = new RoomServiceClient(httpUrl, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
      requestTimeout: rpcTimeoutSec,
    });
    const participant = await client.getParticipant(room, identity);
    return participant.identity === identity && Boolean(participant.attributes?.['sip.callID']);
  }

  return { originate, present, terminate };
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function createGateway({
  mode,
  secret,
  account,
  ledgerPath,
  provider,
  env = process.env,
  voiceLabSdk,
  voiceLabPreflightDeps,
  strictTelephonyPolicy = false,
  pilotLedgerPath = null,
}) {
  const effectiveProvider = provider || liveKitProvider(secret, env, undefined, { strictTelephonyPolicy });
  const isProd = String(env.NODE_ENV || '').toLowerCase() === 'production';
  const expectedReplicas = Number(env.VOICE_SERVICE_REPLICAS || 1);
  if (expectedReplicas > 1 && env.VOICE_ALLOW_UNSAFE_MULTI_REPLICA !== 'true') {
    throw new Error('SQLite WAL gateway ledger is single-host only; VOICE_SERVICE_REPLICAS > 1 is unsafe without a shared durable store');
  }
  if (!['DRY_RUN', 'LIVE'].includes(mode) || typeof account !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(account) ||
      typeof ledgerPath !== 'string' || !ledgerPath || ledgerPath === ':memory:' || !secret ||
      ((mode === 'LIVE' || isProd) && (secret.length < 32 || secret.startsWith('northstar-dev-')))) {
    throw new Error('Invalid gateway configuration');
  }
  if (isProd && (env.VOICE_LAB_ENABLED === 'true' || env.CALLING_PSTN_PILOT_MODE === 'true')) {
    throw new Error('Dev Voice Lab and PSTN pilot modes are prohibited when NODE_ENV=production');
  }
  const rateLimiter = createBoundedRateLimiter({
    maxPerWindow: Math.max(10, Number(env.VOICE_RATE_LIMIT_PER_MIN || 1200)),
  });
  const metrics = {
    requestsTotal: 0,
    rateLimitedTotal: 0,
    dispatchRequestsTotal: 0,
    statusLookupsTotal: 0,
    authFailuresTotal: 0,
    errorsTotal: 0,
    badRequestsTotal: 0,
    payloadTooLargeTotal: 0,
  };
  let closed = false;
  const ledger = openLedger(ledgerPath, account, mode, secret);
  const concurrency = createTelephonyConcurrencyTracker({
    maxConcurrentCalls: env.CALLING_PSTN_PILOT_MODE === 'true' ? 1 : Number(env.CALLING_MAX_CONCURRENT_CALLS || 5),
    maxConcurrentPerMerchant: env.CALLING_PSTN_PILOT_MODE === 'true' ? 1 : Number(env.CALLING_MAX_CONCURRENT_PER_MERCHANT || 2),
  });
  const pilotEnabled = env.CALLING_PSTN_PILOT_MODE === 'true' && (env.NODE_ENV || 'development') !== 'production';
  const pilotGuard = pilotEnabled
    ? openPstnPilotGuard(
      pilotLedgerPath || env.CALLING_PILOT_LEDGER_PATH || resolve(dirname(ledgerPath), 'pstn-pilot-guard.sqlite'),
      {
        maxAuthorizedAttempts: 1,
        maxConcurrentCalls: 1,
        maxDurationSeconds: Math.min(90, Number(env.CALLING_SIP_MAX_DURATION_SEC || 90)),
        defaultReservationInr: Number(env.CALLING_PILOT_RESERVATION_INR ?? 4.0),
        spendingLimitInr: Number(env.CALLING_PILOT_BUDGET_LIMIT_INR ?? 0),
      },
    )
    : null;
  const voiceLab = createVoiceLabGatewayHandler({
    secret,
    env,
    ...(voiceLabSdk ? { sdk: voiceLabSdk } : {}),
    ...(voiceLabPreflightDeps ? { preflightDeps: voiceLabPreflightDeps } : {}),
  });
  const server = http.createServer(async (req, res) => {
    metrics.requestsTotal++;
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        const telReadiness = inspectTelephonyReadiness(env);
        return sendJson(res, 200, {
          status: 'UP',
          service: 'northstar-voice-service',
          dispatchMode: mode,
          providerAccount: account,
          liveCallsEnabled: mode === 'LIVE' && telReadiness.telephonyEnabled && !telReadiness.emergencyShutdown,
          telephonyStatus: telReadiness.emergencyShutdown
            ? 'EMERGENCY_SHUTDOWN'
            : (mode === 'LIVE' && telReadiness.telephonyEnabled ? 'ENABLED' : 'TELEPHONY_DISABLED'),
          pstnPilotMode: telReadiness.pilotMode,
          inDndWindowNow: isDnd(new Date()),
          profile: PROFILE.id,
          supportedLanguages: PROFILE.languages,
        });
      }

      if (req.method === 'GET' && url.pathname === '/ready') {
        const telReadiness = inspectTelephonyReadiness(env);
        const ready = !closed && !telReadiness.emergencyShutdown;
        return sendJson(res, ready ? 200 : 503, {
          status: ready ? 'READY' : 'NOT_READY',
          ledgerStorage: 'sqlite-wal-single-host',
          singleHostOnly: true,
          emergencyShutdown: Boolean(telReadiness.emergencyShutdown),
          dispatchMode: mode,
        });
      }

      if (req.method === 'GET' && url.pathname === '/metrics') {
        // Bounded-cardinality sanitized Prometheus text format (zero PII, session IDs, or secrets)
        const lines = [
          '# HELP northstar_voice_gateway_requests_total Total HTTP requests handled.',
          '# TYPE northstar_voice_gateway_requests_total counter',
          `northstar_voice_gateway_requests_total{mode="${mode}"} ${metrics.requestsTotal}`,
          `northstar_voice_gateway_dispatch_total{mode="${mode}"} ${metrics.dispatchRequestsTotal}`,
          `northstar_voice_gateway_status_lookups_total{mode="${mode}"} ${metrics.statusLookupsTotal}`,
          `northstar_voice_gateway_auth_failures_total{mode="${mode}"} ${metrics.authFailuresTotal}`,
          `northstar_voice_gateway_rate_limited_total{mode="${mode}"} ${metrics.rateLimitedTotal}`,
          `northstar_voice_gateway_bad_requests_total{mode="${mode}"} ${metrics.badRequestsTotal}`,
          `northstar_voice_gateway_payload_too_large_total{mode="${mode}"} ${metrics.payloadTooLargeTotal}`,
          `northstar_voice_gateway_errors_total{mode="${mode}"} ${metrics.errorsTotal}`,
          '',
        ].join('\n');
        res.writeHead(200, {
          'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
          'Content-Length': Buffer.byteLength(lines),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
        return res.end(lines);
      }

      const clientIp = req.socket?.remoteAddress || 'unknown';
      if (!rateLimiter.allow(`${clientIp}:${url.pathname}`)) {
        metrics.rateLimitedTotal++;
        return sendJson(res, 429, { error: 'RATE_LIMIT_EXCEEDED' });
      }

      if (req.method === 'GET' && url.pathname === '/v1/profiles') {
        return sendJson(res, 200, { ok: true, profiles: [PROFILE] });
      }

      if (url.pathname.startsWith('/v1/dev/pstn-pilot/')) {
        if (!pilotEnabled || !pilotGuard) {
          return sendJson(res, 404, { ok: false, error: 'Not found' });
        }
        const raw = req.method === 'GET' ? '' : await readBody(req);
        const ts = req.headers['x-northstar-timestamp'];
        const signature = req.headers['x-northstar-signature'];
        const signedInput = req.method + ':' + url.pathname + ':' + raw;
        if (!verifySignature(secret, ts, signature, signedInput)) {
          return sendJson(res, 401, { error: 'UNAUTHORIZED' });
        }
        if (req.method === 'GET' && url.pathname === '/v1/dev/pstn-pilot/readiness') {
          const telReadiness = inspectTelephonyReadiness(env);
          const pilotSt = pilotGuard.status();
          return sendJson(res, 200, {
            ok: true,
            pilotMode: true,
            supervisedReviewOnly: true,
            automaticOrderMutationsPrevented: true,
            dispatchMode: mode,
            telephonyReadiness: telReadiness,
            pilotBudgetStatus: pilotSt,
            readinessIndicators: {
              gateway: 'UP',
              emergencyStopActive: Boolean(pilotSt.emergencyShutdown || telReadiness.emergencyShutdown),
              remainingAuthorizedAttempts: Math.max(0, pilotSt.maxAuthorizedAttempts - pilotSt.consumedAttempts),
              budgetLimitInr: pilotSt.spendingLimitInr,
              remainingBudgetInr: pilotSt.remainingBudgetInr,
              maxDurationSeconds: pilotSt.maxDurationSeconds,
              maxConcurrentCalls: pilotSt.maxConcurrentCalls,
            },
            costScenarios: computePilotTelephonyCostScenarios(),
          });
        }
        if (req.method === 'POST' && url.pathname === '/v1/dev/pstn-pilot/terminate') {
          const parsed = parseJsonBody(raw) || {};
          const targetSessionId = typeof parsed?.sessionId === 'string' ? parsed.sessionId.trim() : '';
          const reason = typeof parsed?.reason === 'string' && parsed.reason.trim()
            ? parsed.reason.trim()
            : 'Manual operator termination';
          const activeRows = typeof pilotGuard.getActiveSessions === 'function'
            ? pilotGuard.getActiveSessions()
            : [];
          const rowsToClose = targetSessionId
            ? activeRows.filter(r => r?.session_id === targetSessionId)
            : activeRows;
          if (targetSessionId) {
            pilotGuard.markDialTerminatedByOperator?.(targetSessionId, reason);
          } else {
            for (const row of rowsToClose) {
              pilotGuard.markDialTerminatedByOperator?.(row.session_id, reason);
            }
          }
          concurrency.releaseAll();
          const terminatedRooms = [];
          const explicitRoom = typeof parsed?.roomName === 'string' && parsed.roomName.startsWith('northstar-pilot-')
            ? parsed.roomName
            : null;
          const roomsToClose = new Set(explicitRoom ? [explicitRoom] : []);
          for (const row of rowsToClose) {
            if (row?.room_name) roomsToClose.add(row.room_name);
          }
          for (const rm of roomsToClose) {
            try {
              if (await effectiveProvider.terminate(rm)) {
                terminatedRooms.push(rm);
              }
            } catch {
              // Best-effort manual room hangup
            }
          }
          return sendJson(res, 200, {
            ok: true,
            terminatedRooms,
            pilotBudgetStatus: pilotGuard.status(),
            redialsAllowed: 0,
          });
        }
        if (req.method === 'POST' && url.pathname === '/v1/dev/pstn-pilot/emergency-stop') {
          const parsed = parseJsonBody(raw) || {};
          const activeBeforeStop = typeof pilotGuard.getActiveSessions === 'function'
            ? pilotGuard.getActiveSessions()
            : [];
          const st = pilotGuard.triggerEmergencyShutdown(parsed?.reason || 'Operator triggered emergency stop');
          concurrency.releaseAll();
          const terminatedRooms = [];
          const explicitRoom = typeof parsed?.roomName === 'string' && parsed.roomName.startsWith('northstar-pilot-')
            ? parsed.roomName
            : null;
          const roomsToClose = new Set(explicitRoom ? [explicitRoom] : []);
          for (const row of activeBeforeStop) {
            if (row?.room_name) roomsToClose.add(row.room_name);
          }
          for (const rm of roomsToClose) {
            try {
              if (await effectiveProvider.terminate(rm)) {
                terminatedRooms.push(rm);
              }
            } catch {
              // Best-effort active SIP room termination during emergency shutdown
            }
          }
          return sendJson(res, 200, { ok: true, pilotBudgetStatus: st, terminatedRooms });
        }
        if (req.method === 'POST' && url.pathname === '/v1/dev/pstn-pilot/originate') {
          const parsed = parseJsonBody(raw) || {};
          let plan;
          try {
            plan = resolveOutboundTelephonyPlan({
              ...parsed,
              pilotSession: true,
              providerAccount: account,
            }, { ...env, CALLING_PROVIDER_ACCOUNT: account });
          } catch (err) {
            if (err instanceof TelephonyPolicyError) {
              return sendJson(res, err.httpStatus, { ok: false, error: err.code, message: err.message });
            }
            throw err;
          }
          const roomName = `northstar-pilot-${account}-${parsed.callAttemptId}`;
          const providerCallId = `voice-${account}-${parsed.callAttemptId}`;
          const reservation = pilotGuard.reservePilotCall({
            sessionId: String(parsed.callSessionId || ''),
            destinationE164: plan.destinationPhone,
            syntheticOrderRef: String(parsed.syntheticOrderRef || ''),
            roomName,
          });
          if (!reservation.allowed) {
            return sendJson(res, 403, { ok: false, error: reservation.code, pilotBudgetStatus: reservation.status });
          }
          if (mode !== 'LIVE') {
            pilotGuard.releaseIfPreDial(String(parsed.callSessionId || ''), 'DRY_RUN_MODE_NO_DIAL');
            return sendJson(res, 403, {
              ok: false,
              error: 'GATEWAY_IN_DRY_RUN',
              message: 'Gateway is in DRY_RUN mode; no external PSTN call was placed and reservation was released.',
            });
          }
          const deadline = Date.now() + 10_000;
          let networkDialStarted = false;
          try {
            await effectiveProvider.originate(
              { ...parsed, pilotSession: true, providerAccount: account },
              roomName,
              providerCallId,
              deadline,
              {
                onBeforeNetworkDial: () => {
                  networkDialStarted = true;
                  pilotGuard.markDialInitiated(String(parsed.callSessionId));
                },
              },
            );
            if (!networkDialStarted) {
              pilotGuard.markDialInitiated(String(parsed.callSessionId));
            }
            return sendJson(res, 202, {
              ok: true,
              accepted: true,
              roomName,
              providerCallId,
              sipTrunkId: plan.sipTrunkId,
              providerId: plan.providerId,
            });
          } catch (err) {
            if (!networkDialStarted && err instanceof TelephonyPolicyError && err.details?.preDialVerified === true) {
              pilotGuard.releaseIfPreDial(String(parsed.callSessionId || ''), err.code);
              return sendJson(res, err.httpStatus, {
                ok: false,
                error: err.code,
                message: redactSensitiveText(err.message, env),
                preDialReleased: true,
              });
            }
            pilotGuard.markDialAmbiguousOrFailed?.(String(parsed.callSessionId || ''), 'AMBIGUOUS_PILOT_ORIGINATION');
            return sendJson(res, 503, {
              ok: false,
              error: 'AMBIGUOUS_PILOT_ORIGINATION',
              message: 'Pilot origination outcome uncertain; automatic redial is strictly prohibited.',
              roomName,
              providerCallId,
            });
          }
        }
        return sendJson(res, 404, { ok: false, error: 'Not found' });
      }

      if (url.pathname.startsWith('/v1/dev/voice-lab/')) {
        if (!voiceLab.enabled) {
          return sendJson(res, 404, { ok: false, error: 'Not found' });
        }
        const raw = req.method === 'GET' ? '' : await readBody(req);
        const ts = req.headers['x-northstar-timestamp'];
        const signature = req.headers['x-northstar-signature'];
        const signedInput = req.method + ':' + url.pathname + ':' + raw;
        if (!verifySignature(secret, ts, signature, signedInput)) {
          return sendJson(res, 401, { error: 'UNAUTHORIZED' });
        }
        const parsed = parseJsonBody(raw);
        const handled = await voiceLab.handle(req.method, url.pathname, parsed);
        if (!handled) {
          return sendJson(res, 404, { ok: false, error: 'Not found' });
        }
        const [labStatus, labBody] = handled;
        return sendJson(res, labStatus, labBody);
      }

      const lookup = url.pathname === '/v1/calls/status';
      if (req.method === 'POST' && (lookup || url.pathname === '/v1/calls/dispatch')) {
        const raw = await readBody(req);
        const ts = req.headers['x-northstar-timestamp'];
        const signature = req.headers['x-northstar-signature'];
        if (!verifySignature(secret, ts, signature, raw)) {
          metrics.authFailuresTotal++;
          return sendJson(res, 401, { error: 'UNAUTHORIZED' });
        }
        if (lookup) metrics.statusLookupsTotal++;
        else metrics.dispatchRequestsTotal++;

        function reply(status, result) {
          res.setHeader('X-Northstar-Signature', signPayload(secret, ts,
            'response:' + signature + ':' + status + ':' + JSON.stringify(result)));
          return sendJson(res, status, result);
        }

        const body = parseJsonBody(raw);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return reply(400, { error: 'INVALID_REQUEST' });
        }
        const key = body.idempotencyKey;
        const header = req.headers['x-idempotency-key'];
        if (typeof key !== 'string' || !key || key.length > 128 || (header && header !== key) ||
            Object.values(body).some(value => !['number', 'string'].includes(typeof value))) {
          return reply(400, { error: 'INVALID_REQUEST' });
        }
        const legacyPreview = mode === 'DRY_RUN' && !lookup && !body.operation && !body.callAttemptId;
        if (legacyPreview && body.providerAccount !== undefined && body.providerAccount !== account) {
          return reply(403, { error: 'BINDING_MISMATCH' });
        }
        if (!legacyPreview && (body.providerAccount !== account || body.dispatchMode !== mode ||
            body.operation !== (lookup ? 'STATUS' : 'DISPATCH') ||
            key !== 'dispatch:' + body.callAttemptId || ![body.merchantId, body.callSessionId,
              body.callAttemptId, body.orderId].every(id => uuid.test(id)) ||
            !['en-IN', 'hi-IN'].includes(body.lang))) {
          return reply(403, { error: 'BINDING_MISMATCH' });
        }
        if (typeof body.phone !== 'string' || !normalizePhone(body.phone)) return reply(422, { error: 'INVALID_PHONE' });
        if (!lookup && !legacyPreview) {
          if (env.CALLING_EMERGENCY_SHUTDOWN === 'true' || pilotGuard?.status().emergencyShutdown) {
            return reply(423, { error: 'TELEPHONY_EMERGENCY_SHUTDOWN' });
          }
          if (env.CALLING_PSTN_PILOT_MODE === 'true') {
            return reply(403, { error: 'PILOT_MODE_BLOCKS_GENERAL_DISPATCH' });
          }
          const enforcePlan = strictTelephonyPolicy || env.CALLING_TELEPHONY_STRICT === 'true' ||
            Boolean(env.CALLING_SIP_CALLER_ID) || body.callerId !== undefined;
          if (mode === 'LIVE' && enforcePlan) {
            try {
              resolveOutboundTelephonyPlan(body, { ...env, CALLING_PROVIDER_ACCOUNT: account });
            } catch (err) {
              if (err instanceof TelephonyPolicyError) {
                return reply(err.httpStatus, { error: err.code });
              }
              throw err;
            }
          }
          if (mode === 'LIVE' && (env.CALLING_MAX_CONCURRENT_CALLS || env.CALLING_MAX_CONCURRENT_PER_MERCHANT)) {
            try {
              concurrency.acquire(body.callAttemptId, body.merchantId);
            } catch (err) {
              if (err instanceof TelephonyPolicyError) {
                return reply(err.httpStatus, { error: err.code });
              }
              throw err;
            }
          }
        }
        const deadline = Math.min(Date.now(), Number(ts) * 1000) + 10_000;
        const [status, result] = await ledger.execute(body, lookup, effectiveProvider, deadline);
        if (!lookup && status >= 400 && body.callAttemptId) {
          concurrency.release(body.callAttemptId);
        }
        if (!legacyPreview) console.info('voice operation=%s account=%s attempt=%s status=%d replay=%s',
          body.operation, account, body.callAttemptId, status, Boolean(result.deduplicated));
        return reply(status, result);
      }

      return sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      if (err?.code === 'PAYLOAD_TOO_LARGE') {
        metrics.payloadTooLargeTotal++;
        return sendJson(res, 413, { ok: false, error: 'PAYLOAD_TOO_LARGE' }, { Connection: 'close' });
      }
      if (err?.code === 'BAD_JSON') {
        metrics.badRequestsTotal++;
        return sendJson(res, 400, { ok: false, error: 'MALFORMED_JSON' });
      }
      metrics.errorsTotal++;
      console.error('[northstar-voice] Request failed: %s', redactSensitiveText(err?.message || 'Internal error', env));
      return sendJson(res, 500, { ok: false, error: 'Request failed' });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.once('close', () => {
    closed = true;
    ledger.close();
    voiceLab.close();
    pilotGuard?.close();
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const isProdMain = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
  const server = createGateway({
    mode: DISPATCH_MODE,
    secret: isProdMain ? (process.env.CALLING_WEBHOOK_SECRET || '') : WEBHOOK_SECRET,
    account: process.env.CALLING_PROVIDER_ACCOUNT || (DISPATCH_MODE === 'DRY_RUN' && !isProdMain ? 'default' : ''),
    ledgerPath: process.env.VOICE_LEDGER_PATH ||
      (DISPATCH_MODE === 'DRY_RUN' && !isProdMain && resolve(homedir(), '.northstar/preview.sqlite')),
  });
  server.listen(PORT, HOST, () => console.log('[northstar-voice] Listening on ' + HOST + ':' + PORT + ' mode=' + DISPATCH_MODE));
  const gracefulExit = (sig) => {
    console.log('[northstar-voice] Shutting down on %s', sig);
    const killer = setTimeout(() => process.exit(0), 5000);
    killer.unref?.();
    server.close(() => process.exit(0));
  };
  process.once('SIGTERM', () => gracefulExit('SIGTERM'));
  process.once('SIGINT', () => gracefulExit('SIGINT'));
}
