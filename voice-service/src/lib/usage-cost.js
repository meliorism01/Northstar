/**
 * Provider-neutral voice usage accounting, verified dated pricing estimation,
 * and persistent SQLite-backed live-test budget reservation & emergency shutdown controls.
 *
 * IMPORTANT:
 * - Estimated costs are tagged `ESTIMATED_UNRECONCILED` and kept distinct from reconciled provider invoices.
 * - Default live cumulative spending limit is 0.00 INR (`LIVE_SPEND_NOT_AUTHORIZED` by default).
 * - No historic spending approval transfers to this implementation.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const PRICING_SNAPSHOT_DATE = '2026-12-18';

export const DEFAULT_PRICING_CONFIG = Object.freeze({
  snapshotDate: PRICING_SNAPSHOT_DATE,
  usdToInr: 85.5,
  routineVerificationSuccessRate: 0.72,
  stt: Object.freeze({
    'fake:deterministic': { unit: 'per_second_inr', rateInr: 0, source: 'Local deterministic fake STT' },
    // Sarvam Saaras v3 API published rate: INR 30 / hour = INR 0.50 / min = INR 0.008333 / sec
    'sarvam:saaras:v3': { unit: 'per_second_inr', rateInr: 30 / 3600, source: 'Sarvam AI Saaras v3 (INR 30/hr)' },
    // OpenAI gpt-4o-mini-transcribe: $0.003 / min; gpt-4o-transcribe: $0.006 / min
    'openai:gpt-4o-mini-transcribe': { unit: 'per_second_usd', rateUsd: 0.003 / 60, source: 'OpenAI gpt-4o-mini-transcribe ($0.003/min)' },
    'openai:gpt-4o-transcribe': { unit: 'per_second_usd', rateUsd: 0.006 / 60, source: 'OpenAI gpt-4o-transcribe ($0.006/min)' },
  }),
  llm: Object.freeze({
    'fake:deterministic': { inputPer1MUsd: 0, outputPer1MUsd: 0, source: 'Local deterministic fake LLM' },
    // OpenAI gpt-4o-mini: $0.15 / 1M input tokens, $0.60 / 1M output tokens
    'openai:gpt-4o-mini': { inputPer1MUsd: 0.15, outputPer1MUsd: 0.60, source: 'OpenAI gpt-4o-mini ($0.15/$0.60 per 1M tokens)' },
  }),
  tts: Object.freeze({
    'fake:deterministic': { unit: 'per_char_inr', rateInr: 0, source: 'Local deterministic fake TTS' },
    // Sarvam Bulbul v3 API published rate: INR 15 / 10,000 characters = INR 0.0015 / char
    'sarvam:bulbul:v3': { unit: 'per_char_inr', rateInr: 15 / 10_000, source: 'Sarvam AI Bulbul v3 (INR 15/10k chars)' },
    // ElevenLabs Flash/Turbo v2.5 (~$0.05–$0.10 / 1,000 chars depending on tier; modeled at $0.08 / 1k chars)
    'elevenlabs:eleven_turbo_v2_5': { unit: 'per_char_usd', rateUsd: 0.08 / 1000, source: 'ElevenLabs Turbo/Flash v2.5 ($0.08/1k chars)' },
  }),
  transport: Object.freeze({
    'local:livekit-sfu': { perMinuteUsd: 0, source: 'Self-hosted loopback LiveKit SFU' },
    'cloud:livekit-webrtc': { perMinuteUsd: 0.004, source: 'LiveKit Cloud agent/WebRTC participant (~$0.004/min)' },
    'pstn:india-sip': { perMinuteInr: 0.65, source: 'Indian SIP trunk outbound PSTN estimate (INR 0.65/min)' },
  }),
});

function round6(val) {
  return Number(Math.max(0, Number(val || 0)).toFixed(6));
}

export function computeUsageCostEstimate(usage, pricing = DEFAULT_PRICING_CONFIG) {
  const usdToInr = pricing.usdToInr || 85.5;
  const sttSpec = pricing.stt[usage.sttModelKey] || pricing.stt['sarvam:saaras:v3'];
  const llmSpec = pricing.llm[usage.llmModelKey] || pricing.llm['openai:gpt-4o-mini'];
  const ttsSpec = pricing.tts[usage.ttsModelKey] || pricing.tts['sarvam:bulbul:v3'];
  const lkSpec = pricing.transport[usage.livekitTransportKey] || pricing.transport['local:livekit-sfu'];
  const telSpec = pricing.transport[usage.telephonyTransportKey];

  const sttInr = sttSpec.unit === 'per_second_inr'
    ? (usage.sttAudioSeconds || 0) * sttSpec.rateInr
    : (usage.sttAudioSeconds || 0) * (sttSpec.rateUsd || 0) * usdToInr;

  const llmUsd = (((usage.llmInputTokens || 0) * (llmSpec.inputPer1MUsd || 0)) +
    ((usage.llmOutputTokens || 0) * (llmSpec.outputPer1MUsd || 0))) / 1_000_000;
  const llmInr = llmUsd * usdToInr;

  const ttsInr = ttsSpec.unit === 'per_char_inr'
    ? (usage.ttsBillableCharacters || 0) * ttsSpec.rateInr
    : (usage.ttsBillableCharacters || 0) * (ttsSpec.rateUsd || 0) * usdToInr;

  const lkMinutes = (usage.livekitParticipantSeconds || 0) / 60;
  const lkInr = lkMinutes * ((lkSpec.perMinuteInr ?? ((lkSpec.perMinuteUsd || 0) * usdToInr)));

  const telMinutes = (usage.telephonySeconds || 0) / 60;
  const telInr = telSpec
    ? telMinutes * (telSpec.perMinuteInr ?? ((telSpec.perMinuteUsd || 0) * usdToInr))
    : 0;

  const totalAttemptInr = sttInr + llmInr + ttsInr + lkInr + telInr;
  const totalAttemptUsd = totalAttemptInr / usdToInr;
  const successRate = Math.min(1, Math.max(0.05, Number(pricing.routineVerificationSuccessRate || 0.72)));
  const costPerVerifiedOrderInr = totalAttemptInr / successRate;

  return Object.freeze({
    billingStatus: 'ESTIMATED_UNRECONCILED',
    pricingSnapshotDate: pricing.snapshotDate || PRICING_SNAPSHOT_DATE,
    usdToInr,
    assumedVerificationRate: successRate,
    breakdownInr: Object.freeze({
      sttInr: round6(sttInr),
      llmInr: round6(llmInr),
      ttsInr: round6(ttsInr),
      livekitInr: round6(lkInr),
      telephonyInr: round6(telInr),
    }),
    totalEstimatedAttemptInr: round6(totalAttemptInr),
    totalEstimatedAttemptUsd: round6(totalAttemptUsd),
    estimatedCostPerVerifiedOrderInr: round6(costPerVerifiedOrderInr),
  });
}

export function createSessionUsageTracker({
  sttModelKey = 'fake:deterministic',
  llmModelKey = 'fake:deterministic',
  ttsModelKey = 'fake:deterministic',
  livekitTransportKey = 'local:livekit-sfu',
  telephonyTransportKey = null,
  pricing = DEFAULT_PRICING_CONFIG,
  nowMs = () => performance.now(),
} = {}) {
  const startedAtMs = nowMs();
  let sttAudioSeconds = 0;
  let llmInputTokens = 0;
  let llmOutputTokens = 0;
  let llmRequests = 0;
  let ttsGeneratedCharacters = 0;
  let ttsCachedCharacters = 0;
  let ttsAudioSeconds = 0;
  let telephonySeconds = 0;
  let explicitParticipantSeconds = null;
  const retries = { stt: 0, llm: 0, tts: 0, webhook: 0 };

  return {
    addSttAudioSeconds(sec) {
      if (typeof sec === 'number' && Number.isFinite(sec) && sec > 0) sttAudioSeconds += sec;
    },
    addLlmUsage({ inputTokens = 0, outputTokens = 0 } = {}) {
      llmRequests++;
      if (inputTokens > 0) llmInputTokens += inputTokens;
      if (outputTokens > 0) llmOutputTokens += outputTokens;
    },
    addTtsUsage({ characters = 0, audioSeconds = 0, cached = false } = {}) {
      if (characters > 0) {
        if (cached) ttsCachedCharacters += characters;
        else ttsGeneratedCharacters += characters;
      }
      if (audioSeconds > 0) ttsAudioSeconds += audioSeconds;
    },
    setLiveKitParticipantSeconds(sec) {
      if (typeof sec === 'number' && Number.isFinite(sec) && sec >= 0) {
        explicitParticipantSeconds = sec;
      }
    },
    addTelephonySeconds(sec) {
      if (typeof sec === 'number' && Number.isFinite(sec) && sec > 0) telephonySeconds += sec;
    },
    recordRetry(category = 'webhook') {
      if (Object.hasOwn(retries, category)) retries[category]++;
    },
    snapshot() {
      const elapsedSec = Math.max(0, (nowMs() - startedAtMs) / 1000);
      const livekitParticipantSeconds = explicitParticipantSeconds !== null ? explicitParticipantSeconds : elapsedSec;
      const totalRetries = retries.stt + retries.llm + retries.tts + retries.webhook;
      const metrics = {
        sttModelKey,
        llmModelKey,
        ttsModelKey,
        livekitTransportKey,
        telephonyTransportKey,
        sttAudioSeconds: round6(sttAudioSeconds),
        llmRequests,
        llmInputTokens,
        llmOutputTokens,
        ttsBillableCharacters: ttsGeneratedCharacters,
        ttsCachedCharacters,
        ttsTotalCharacters: ttsGeneratedCharacters + ttsCachedCharacters,
        ttsAudioSeconds: round6(ttsAudioSeconds),
        livekitParticipantSeconds: round6(livekitParticipantSeconds),
        telephonySeconds: round6(telephonySeconds),
        providerRetries: Object.freeze({ ...retries, total: totalRetries }),
      };
      const cost = computeUsageCostEstimate(metrics, pricing);
      return Object.freeze({
        ...metrics,
        cost,
      });
    },
  };
}

/**
 * Persistent bounded live-test reservation ledger & emergency kill-switch.
 * By default `cumulativeSpendingLimitInr` is 0.00 INR (no live spend authorized).
 */
export function openLiveBudgetGuard(ledgerPath, rawLimits = {}) {
  if (typeof ledgerPath !== 'string' || !ledgerPath || ledgerPath === ':memory:') {
    throw new Error('Live budget guard requires a persistent file path');
  }
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const db = new DatabaseSync(ledgerPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS budget_control (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      emergency_shutdown INTEGER NOT NULL DEFAULT 0,
      shutdown_reason TEXT,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO budget_control (id, emergency_shutdown, shutdown_reason, updated_at)
    VALUES (1, 0, NULL, unixepoch())
    ON CONFLICT(id) DO NOTHING;

    CREATE TABLE IF NOT EXISTS budget_reservations (
      session_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      reserved_inr REAL NOT NULL,
      actual_inr REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  const limits = Object.freeze({
    maxConcurrentSessions: Math.max(1, Number(rawLimits.maxConcurrentSessions ?? 1)),
    maxSessionDurationSeconds: Math.max(15, Number(rawLimits.maxSessionDurationSeconds ?? 120)),
    maxProviderRetries: Math.max(0, Number(rawLimits.maxProviderRetries ?? 2)),
    maxLlmRequests: Math.max(0, Number(rawLimits.maxLlmRequests ?? 3)),
    maxAudioSeconds: Math.max(5, Number(rawLimits.maxAudioSeconds ?? 90)),
    // Strictly 0.00 INR unless explicitly configured by an authorized operator outside Phase 3B
    cumulativeSpendingLimitInr: Math.max(0, Number(rawLimits.cumulativeSpendingLimitInr ?? 0)),
    defaultSessionReservationInr: Math.max(0.25, Number(rawLimits.defaultSessionReservationInr ?? 2.5)),
  });

  function expireStaleReservations(nowSec = Math.floor(Date.now() / 1000)) {
    db.prepare(`
      UPDATE budget_reservations
         SET status = 'EXPIRED_SETTLED',
             actual_inr = CASE WHEN actual_inr > 0 THEN actual_inr ELSE reserved_inr END,
             updated_at = ?
       WHERE status = 'ACTIVE' AND expires_at <= ?
    `).run(nowSec, nowSec);
  }

  function totals(nowSec = Math.floor(Date.now() / 1000)) {
    expireStaleReservations(nowSec);
    const ctl = db.prepare('SELECT emergency_shutdown, shutdown_reason FROM budget_control WHERE id = 1').get();
    const activeRow = db.prepare(
      "SELECT COUNT(*) AS cnt, COALESCE(SUM(reserved_inr), 0) AS reserved FROM budget_reservations WHERE status = 'ACTIVE'"
    ).get();
    const spentRow = db.prepare(
      "SELECT COALESCE(SUM(actual_inr), 0) AS spent FROM budget_reservations WHERE status IN ('COMMITTED', 'EXPIRED_SETTLED', 'ABORTED')"
    ).get();
    return {
      emergencyShutdown: Boolean(ctl?.emergency_shutdown),
      shutdownReason: ctl?.shutdown_reason || null,
      activeSessions: Number(activeRow?.cnt || 0),
      reservedInr: round6(activeRow?.reserved || 0),
      committedSpendInr: round6(spentRow?.spent || 0),
      cumulativeExposureInr: round6(Number(activeRow?.reserved || 0) + Number(spentRow?.spent || 0)),
      limits,
    };
  }

  return {
    limits,
    status: totals,

    reserveSession(sessionId, requestedReservationInr = limits.defaultSessionReservationInr, nowSec = Math.floor(Date.now() / 1000)) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { allowed: false, code: 'INVALID_SESSION_ID' };
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const snap = totals(nowSec);
        if (snap.emergencyShutdown) {
          db.exec('COMMIT');
          return { allowed: false, code: 'EMERGENCY_SHUTDOWN_ACTIVE', reason: snap.shutdownReason };
        }
        if (limits.cumulativeSpendingLimitInr <= 0) {
          db.exec('COMMIT');
          return { allowed: false, code: 'LIVE_SPEND_NOT_AUTHORIZED', status: snap };
        }
        const existing = db.prepare('SELECT status, reserved_inr FROM budget_reservations WHERE session_id = ?').get(sessionId);
        if (existing) {
          db.exec('COMMIT');
          return existing.status === 'ACTIVE'
            ? { allowed: true, idempotent: true, reservedInr: existing.reserved_inr }
            : { allowed: false, code: 'SESSION_ALREADY_CLOSED' };
        }
        if (snap.activeSessions >= limits.maxConcurrentSessions) {
          db.exec('COMMIT');
          return { allowed: false, code: 'CONCURRENT_SESSION_LIMIT', status: snap };
        }
        const reserveAmt = Math.max(0.01, Number(requestedReservationInr));
        if (snap.cumulativeExposureInr + reserveAmt > limits.cumulativeSpendingLimitInr + 1e-9) {
          db.exec('COMMIT');
          return { allowed: false, code: 'CUMULATIVE_BUDGET_EXCEEDED', status: snap };
        }
        db.prepare(`
          INSERT INTO budget_reservations (session_id, status, reserved_inr, actual_inr, created_at, expires_at, updated_at)
          VALUES (?, 'ACTIVE', ?, 0, ?, ?, ?)
        `).run(sessionId, reserveAmt, nowSec, nowSec + limits.maxSessionDurationSeconds + 15, nowSec);
        db.exec('COMMIT');
        return { allowed: true, reservedInr: reserveAmt, limits };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },

    checkMidSessionBounds(usageSnapshot) {
      if (!usageSnapshot) return { ok: true };
      if ((usageSnapshot.llmRequests || 0) > limits.maxLlmRequests) {
        return { ok: false, code: 'MAX_LLM_REQUESTS_EXCEEDED' };
      }
      if ((usageSnapshot.sttAudioSeconds || 0) > limits.maxAudioSeconds) {
        return { ok: false, code: 'MAX_AUDIO_USAGE_EXCEEDED' };
      }
      if ((usageSnapshot.providerRetries?.total || 0) > limits.maxProviderRetries) {
        return { ok: false, code: 'MAX_PROVIDER_RETRIES_EXCEEDED' };
      }
      if ((usageSnapshot.livekitParticipantSeconds || 0) > limits.maxSessionDurationSeconds) {
        return { ok: false, code: 'MAX_SESSION_DURATION_EXCEEDED' };
      }
      return { ok: true };
    },

    settleSession(sessionId, actualInr = 0, terminalStatus = 'COMMITTED', nowSec = Math.floor(Date.now() / 1000)) {
      const finalStatus = ['COMMITTED', 'ABORTED'].includes(terminalStatus) ? terminalStatus : 'COMMITTED';
      db.prepare(`
        UPDATE budget_reservations
           SET status = ?,
               actual_inr = ?,
               updated_at = ?
         WHERE session_id = ?
      `).run(finalStatus, Math.max(0, Number(actualInr || 0)), nowSec, sessionId);
      return totals(nowSec);
    },

    triggerEmergencyShutdown(reason = 'OPERATOR_EMERGENCY_STOP', nowSec = Math.floor(Date.now() / 1000)) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE budget_control SET emergency_shutdown = 1, shutdown_reason = ?, updated_at = ? WHERE id = 1')
          .run(String(reason).slice(0, 160), nowSec);
        db.prepare(`
          UPDATE budget_reservations
             SET status = 'ABORTED',
                 actual_inr = CASE WHEN actual_inr > 0 THEN actual_inr ELSE reserved_inr END,
                 updated_at = ?
           WHERE status = 'ACTIVE'
        `).run(nowSec);
        db.exec('COMMIT');
        return totals(nowSec);
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },

    close() {
      db.close();
    },
  };
}
