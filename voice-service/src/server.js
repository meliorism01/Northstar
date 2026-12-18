/**
 * NORTHSTAR Stateless AI Voice Gateway (`voice-service`).
 *
 * Uses zero external npm dependencies for the HTTP gateway so it runs out-of-the-box
 * in DRY_RUN / SANDBOX mode on any Node 18+ host, and dynamically loads
 * `livekit-server-sdk` when `CALLING_DISPATCH_MODE=LIVE` is explicitly enabled.
 *
 * IMPORTANT: Spring Boot + Supabase PostgreSQL is the sole source of truth.
 */
import { dispatchMetadata } from '../profiles/northstar-cod-verify/agent.js';
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePhone, isIndianMobile } from './lib/phone.js';
import { isDnd } from './lib/dnd.js';
import { verifySignature } from './lib/signature.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROFILE = JSON.parse(
  readFileSync(resolve(__dirname, '../profiles/northstar-cod-verify/profile.json'), 'utf8')
);

const PORT = Number(process.env.VOICE_SERVICE_PORT || 3104);
const HOST = process.env.VOICE_SERVICE_HOST || '0.0.0.0';
const DISPATCH_MODE = (process.env.CALLING_DISPATCH_MODE || 'DRY_RUN').toUpperCase();
const PROVIDER_ACCOUNT = (process.env.CALLING_PROVIDER_ACCOUNT || '').trim() || undefined;
const WEBHOOK_SECRET =
  process.env.CALLING_WEBHOOK_SECRET || 'northstar-dev-calling-webhook-signing-secret-min-32b';

// Bounded in-memory idempotency cache (Spring Boot PostgreSQL enforces durable uniqueness)
const recentDispatches = new Map();
const MAX_CACHE = 2000;

function rememberDispatch(key, value) {
  if (recentDispatches.size >= MAX_CACHE) {
    const oldest = recentDispatches.keys().next().value;
    recentDispatches.delete(oldest);
  }
  recentDispatches.set(key, value);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_048_576) {
        rejectBody(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

async function dispatchLiveKitSip(reqBody, phone, roomName) {
  const { AgentDispatchClient, SipClient } = await import('livekit-server-sdk');
  const lkUrl = process.env.LIVEKIT_URL;
  const lkKey = process.env.LIVEKIT_API_KEY;
  const lkSecret = process.env.LIVEKIT_API_SECRET;
  const trunkId = isIndianMobile(phone)
    ? process.env.LIVEKIT_SIP_TRUNK_ID_VOBIZ
    : process.env.LIVEKIT_SIP_TRUNK_ID_TWILIO;

  if (!lkUrl || !lkKey || !lkSecret || !trunkId) {
    throw new Error('LIVE mode requires LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, and SIP trunk ID');
  }

  const agentName = process.env.LIVEKIT_AGENT_NAME || 'northstar-cod-agent';
  const providerCallId = 'voice-' + crypto.randomUUID();
  const dispatchClient = new AgentDispatchClient(lkUrl, lkKey, lkSecret);
  await dispatchClient.createDispatch(roomName, agentName, {
    metadata: dispatchMetadata(reqBody, roomName, providerCallId, WEBHOOK_SECRET),
  });

  const sipClient = new SipClient(lkUrl, lkKey, lkSecret);
  await sipClient.createSipParticipant(trunkId, phone, roomName, {
    participantIdentity: providerCallId,
    participantName: 'Customer',
    playRingtone: true,
    ringingTimeout: 30,
    maxCallDuration: 240,
    waitUntilAnswered: false,
  });

  return providerCallId;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        status: 'UP',
        service: 'northstar-voice-service',
        dispatchMode: DISPATCH_MODE,
        liveCallsEnabled: DISPATCH_MODE === 'LIVE',
        inDndWindowNow: isDnd(new Date()),
        profile: PROFILE.id,
        supportedLanguages: PROFILE.languages,
      });
    }

    if (req.method === 'GET' && url.pathname === '/v1/profiles') {
      return sendJson(res, 200, { ok: true, profiles: [PROFILE] });
    }

    if (req.method === 'POST' && url.pathname === '/v1/calls/dispatch') {
      const rawBody = await readBody(req);
      const tsHeader = req.headers['x-northstar-timestamp'];
      const sigHeader = req.headers['x-northstar-signature'];

      if (!verifySignature(WEBHOOK_SECRET, tsHeader, sigHeader, rawBody)) {
        return sendJson(res, 401, { ok: false, error: 'Invalid HMAC signature' });
      }

      const body = JSON.parse(rawBody || '{}');
      const idempKey = req.headers['x-idempotency-key'] || body.idempotencyKey;
      if (!idempKey) {
        return sendJson(res, 400, { ok: false, error: 'Missing idempotencyKey' });
      }

      if (recentDispatches.has(idempKey)) {
        return sendJson(res, 200, { ...recentDispatches.get(idempKey), deduplicated: true });
      }

      const normalizedPhone = normalizePhone(body.phone);
      if (!normalizedPhone) {
        return sendJson(res, 422, { ok: false, error: 'Unroutable E.164 phone number' });
      }

      const reqAccount = typeof body.providerAccount === 'string' && body.providerAccount.trim()
        ? body.providerAccount.trim()
        : undefined;
      if (PROVIDER_ACCOUNT ? reqAccount !== PROVIDER_ACCOUNT : (DISPATCH_MODE === 'LIVE' && reqAccount !== undefined)) {
        return sendJson(res, 422, { ok: false, error: 'Mismatched providerAccount' });
      }

      const roomName = 'northstar-cod-' + crypto.randomUUID();
      let providerCallId;
      if (DISPATCH_MODE === 'LIVE') {
        if (!['hi-IN', 'en-IN'].includes(body.lang) || !body.callSessionId || !body.callAttemptId ||
            !body.orderId || !body.merchantId || !process.env.CALLING_WEBHOOK_SECRET ||
            WEBHOOK_SECRET.length < 32 || WEBHOOK_SECRET.startsWith('northstar-dev-')) {
          return sendJson(res, 422, { ok: false, error: 'Invalid live dispatch configuration' });
        }
        providerCallId = await dispatchLiveKitSip(
          PROVIDER_ACCOUNT ? { ...body, providerAccount: PROVIDER_ACCOUNT } : body,
          normalizedPhone,
          roomName
        );
      } else {
        // Safe DRY_RUN default: never dials real customer numbers!
        providerCallId = `dryrun-${crypto.randomUUID().slice(0, 12)}`;
      }

      const result = {
        ok: true,
        accepted: true,
        dispatchMode: DISPATCH_MODE,
        ...(PROVIDER_ACCOUNT ? { providerAccount: PROVIDER_ACCOUNT } : {}),
        providerCallId,
        roomName,
      };
      rememberDispatch(idempKey, result);
      return sendJson(res, 202, result);
    }

    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    console.error('[northstar-voice] Request failed');
    return sendJson(res, 500, { ok: false, error: 'Request failed' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(
    `[northstar-voice] Listening on ${HOST}:${PORT} | mode=${DISPATCH_MODE} (real calls=${DISPATCH_MODE === 'LIVE'})`
  );
});
