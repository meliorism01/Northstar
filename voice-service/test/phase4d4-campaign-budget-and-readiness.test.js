/**
 * Phase 4D.4 — Isolated Campaign Budget Ledger, GST Accounting, Concurrency,
 * Restart Persistence, Diagnostics Lock, and SARVAM_ONLY Readiness Tests.
 *
 * Uses temporary SQLite ledgers exclusively — consumes ZERO authorized human test attempts.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadVoiceServiceEnvFile } from '../src/lib/env-loader.js';
import { resolveVoiceRuntimeReadiness } from '../src/lib/providers.js';
import {
  computeCampaignExposureWithGst,
  openLiveBudgetGuard,
} from '../src/lib/usage-cost.js';
import { createVoiceLabGatewayHandler } from '../src/lib/voice-lab-gateway.js';

const WH_SECRET = 'wh_phase4d4_test_secret_min_32_bytes_long_001';

test('Phase 4D.4: GST exposure math matches Sarvam published rates (<= INR 4.00 reservation)', () => {
  const exp = computeCampaignExposureWithGst({
    maxAudioSeconds: 75,
    maxSessionDurationSeconds: 90,
    maxTtsCharacters: 1200,
  }, {
    sttModelKey: 'sarvam:saaras:v4',
    ttsModelKey: 'sarvam:bulbul:v4-flash',
    gstRatePct: 18,
  });
  assert.equal(exp.preGstInr, 3.135);
  assert.ok(Math.abs(exp.gstInclusiveInr - 3.6993) < 0.001);
  assert.ok(exp.gstInclusiveInr <= 4.0, '90s STT + 1200 chars TTS + 18% GST must stay <= INR 4.00');
});

test('Phase 4D.4: campaign ledger enforces 5 attempts, INR 20 cap, INR 4 reservation, GST fail-closed, concurrency, restart persistence, and historical refusal', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d4-ledger-'));
  const campaignDb = join(tmp, 'phase4d4-test.sqlite');
  const legacyDb = join(tmp, 'legacy-historical.sqlite');

  try {
    // 1. Refuse repurposing a historical ledger that already contains rows without campaign_id
    const legacy = openLiveBudgetGuard(legacyDb, {
      maxAuthorizedAttempts: 1,
      cumulativeSpendingLimitInr: 5.0,
      defaultSessionReservationInr: 3.25,
    });
    legacy.reserveSession('hist-1', 3.25, 1000);
    legacy.recordLifecycleStage('hist-1', 'PROVIDER_REQUEST_INITIATED', { providerRequestInitiated: true }, 1001);
    legacy.settleSession('hist-1', 0.877787, 'COMMITTED', 1002);
    legacy.close();
    assert.throws(
      () => openLiveBudgetGuard(legacyDb, { campaignId: 'phase4d4-human-acceptance-v1', cumulativeSpendingLimitInr: 20 }),
      /Refusing to repurpose historical ledger/,
    );

    // 2. Open fresh campaign ledger with Phase 4D.4 limits
    const g1 = openLiveBudgetGuard(campaignDb, {
      campaignId: 'phase4d4-human-acceptance-v1',
      lockLimits: true,
      blockDiagnostics: true,
      gstRatePct: 18,
      maxAuthorizedAttempts: 5,
      maxConcurrentSessions: 1,
      maxSessionDurationSeconds: 90,
      maxAudioSeconds: 75,
      maxTtsCharacters: 1200,
      maxProviderRetries: 0,
      maxLlmRequests: 0,
      defaultSessionReservationInr: 4.0,
      cumulativeSpendingLimitInr: 20.0,
    });

    // Lock prevents runtime spend-cap bypass
    assert.equal(g1.updateSpendingLimit(999), 20.0);

    // Diagnostics blocked inside campaign
    assert.equal(
      g1.reserveSession('diag-1', 0.1, 2000, { sessionKind: 'TTS_DIAGNOSTIC' }).code,
      'DIAGNOSTICS_BLOCKED_IN_CAMPAIGN',
    );

    // Reservation > INR 4.00 rejected
    assert.equal(g1.reserveSession('over-res', 4.5, 2000).code, 'RESERVATION_CAP_EXCEEDED');

    // Concurrent admission allows strictly 1 of 5 simultaneous attempts
    const r1 = g1.reserveSession('s-1', 4.0, 2000);
    assert.equal(r1.allowed, true);
    for (let i = 2; i <= 5; i++) {
      assert.equal(g1.reserveSession(`s-${i}`, 4.0, 2000).code, 'CONCURRENT_SESSION_LIMIT');
    }

    // Duplicate session ID returns idempotent ACTIVE (never double-books)
    assert.equal(g1.reserveSession('s-1', 4.0, 2000).idempotent, true);

    // Pre-provider failure releases reservation WITHOUT consuming attempt
    const rel = g1.releaseUnusedReservation('s-1', 'MIC_DENIED_BEFORE_CONNECT');
    assert.equal(rel.released, true);
    assert.equal(g1.status(2001).remainingAttempts, 5);
    assert.equal(g1.status(2001).releasedUnusedAttempts, 1);

    // Execute 3 real-style settled sessions and simulate process restart
    for (let i = 1; i <= 3; i++) {
      assert.equal(g1.reserveSession(`live-${i}`, 4.0, 2100 + i * 10).allowed, true);
      g1.recordLifecycleStage(`live-${i}`, 'PROVIDER_REQUEST_INITIATED', { providerRequestInitiated: true }, 2101 + i * 10);
      // Verify post-provider failure NEVER releases as unused
      if (i === 2) {
        const blocked = g1.releaseUnusedReservation(`live-${i}`, 'NETWORK_DROP', 'PROVIDER_REQUEST_INITIATED', 2102 + i * 10);
        assert.equal(blocked.released, false);
        assert.equal(blocked.reason, 'POTENTIALLY_BILLABLE_CANNOT_RELEASE');
      } else {
        g1.settleSession(`live-${i}`, 1.0, 'COMMITTED', 2105 + i * 10); // +18% GST = 1.18 INR
      }
    }
    g1.close();

    // Wrong campaign ID rejected on reopen
    assert.throws(
      () => openLiveBudgetGuard(campaignDb, { campaignId: 'wrong-campaign', cumulativeSpendingLimitInr: 20 }),
      /campaign mismatch/,
    );

    // Restart with same campaignId preserves all 3 consumed attempts & spend!
    const g2 = openLiveBudgetGuard(campaignDb, {
      campaignId: 'phase4d4-human-acceptance-v1',
      lockLimits: true,
      blockDiagnostics: true,
      gstRatePct: 18,
      maxAuthorizedAttempts: 5,
      maxConcurrentSessions: 1,
      maxSessionDurationSeconds: 90,
      maxAudioSeconds: 75,
      maxTtsCharacters: 1200,
      defaultSessionReservationInr: 4.0,
      cumulativeSpendingLimitInr: 20.0,
    });
    const st = g2.status(2200);
    assert.equal(st.totalAttemptsUsed, 3);
    assert.equal(st.remainingAttempts, 2);
    assert.ok(Math.abs(st.committedSpendInr - 6.36) < 0.001); // 1.18 + 4.00 (aborted) + 1.18

    // Consume attempts 4 and 5, then verify attempt 6 is rejected
    assert.equal(g2.reserveSession('live-4', 4.0, 2210).allowed, true);
    g2.settleSession('live-4', 1.0, 'COMMITTED', 2220);
    assert.equal(g2.reserveSession('live-5', 4.0, 2230).allowed, true);
    g2.settleSession('live-5', 1.0, 'COMMITTED', 2240);
    assert.equal(g2.status(2250).remainingAttempts, 0);
    assert.equal(g2.reserveSession('live-6', 4.0, 2260).code, 'MAX_AUTHORIZED_ATTEMPTS_REACHED');
    g2.close();

    // Fail-closed when GST-inclusive exposure exceeds reservation cap
    const tightDb = join(tmp, 'tight.sqlite');
    const gTight = openLiveBudgetGuard(tightDb, {
      campaignId: 'phase4d4-tight',
      gstRatePct: 18,
      maxAuthorizedAttempts: 5,
      maxSessionDurationSeconds: 90,
      maxAudioSeconds: 75,
      maxTtsCharacters: 2000, // pushes exposure > INR 4.00!
      defaultSessionReservationInr: 4.0,
      cumulativeSpendingLimitInr: 20.0,
    });
    assert.equal(gTight.reserveSession('too-big', 4.0, 3000).code, 'EXPOSURE_EXCEEDS_RESERVATION_CAP');
    gTight.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 4D.4: gateway blocks Stage C diagnostics in campaign mode, locks env overrides, and enforces SARVAM_ONLY without fake fallback', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ns-4d4-gw-'));
  const ledgerPath = join(tmp, 'campaign.sqlite');
  const dotEnvPath = join(tmp, 'override.env');
  writeFileSync(
    dotEnvPath,
    'LIVE_BUDGET_LIMIT_INR=999\nVOICE_PROVIDER_PROFILE=SARVAM_OPENAI_HYBRID\nOPENAI_API_KEY=sk-proj-forbidden123456\n',
    'utf8',
  );

  // Locked campaign env refuses `.env` override of budget or OpenAI profile
  const lockedEnv = {
    VOICE_ENV_PROFILE: 'LOCAL_VOICE_LAB',
    VOICE_CAMPAIGN_LOCK_LIMITS: 'true',
    VOICE_CAMPAIGN_ID: 'phase4d4-gw-lock',
    VOICE_CAMPAIGN_BLOCK_DIAGNOSTICS: 'true',
    VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
    CALLING_LLM_ENABLED: 'false',
    LIVE_BUDGET_LIMIT_INR: '20.00',
    LIVE_BUDGET_MAX_ATTEMPTS: '5',
    LIVE_BUDGET_SESSION_RESERVATION_INR: '4.00',
    LIVE_BUDGET_GST_RATE_PCT: '18',
  };
  loadVoiceServiceEnvFile(dotEnvPath, lockedEnv, { overrideKeys: ['LIVE_BUDGET_LIMIT_INR', 'VOICE_PROVIDER_PROFILE'] });
  assert.equal(lockedEnv.LIVE_BUDGET_LIMIT_INR, '20.00');
  assert.equal(lockedEnv.VOICE_PROVIDER_PROFILE, 'SARVAM_ONLY');
  assert.equal(lockedEnv.OPENAI_API_KEY, undefined);

  // Missing SARVAM_API_KEY refuses LIVE_PROVIDER_WEBRTC with zero silent fake fallback
  assert.throws(
    () => resolveVoiceRuntimeReadiness({
      VOICE_RUNTIME_MODE: 'LIVE_PROVIDER_WEBRTC',
      VOICE_PROVIDER_PROFILE: 'SARVAM_ONLY',
      SARVAM_API_KEY: '',
    }, { emergencyShutdown: false, limits: { cumulativeSpendingLimitInr: 20, maxAuthorizedAttempts: 5 }, totalAttemptsUsed: 0 }),
    err => err.code === 'MISSING_PROVIDER_CREDENTIALS',
  );

  const gw = createVoiceLabGatewayHandler({
    secret: WH_SECRET,
    budgetLedgerPath: ledgerPath,
    env: {
      ...lockedEnv,
      NODE_ENV: 'test',
      VOICE_LAB_ENABLED: 'true',
      SARVAM_API_KEY: 'synth_sarvam_key_phase4d4_1234',
      SARVAM_STT_MODEL: 'saaras:v4',
      SARVAM_STT_MODE: 'codemix',
      SARVAM_TTS_MODEL: 'bulbul:v4-flash',
      SARVAM_SPEAKER: 'simran_enhi_customer',
      LIVEKIT_URL: 'ws://127.0.0.1:7880',
      LIVEKIT_API_KEY: 'APIsynthlocal',
      LIVEKIT_API_SECRET: 'lk_synth_local_secret_min_24_chars_ok',
    },
  });
  try {
    const [diagStatus, diagBody] = await gw.handle('POST', '/v1/dev/voice-lab/tts-diagnostic', {
      mode: 'STAGE_C_SARVAM_WS',
      authorizePaidTts: true,
    });
    assert.equal(diagStatus, 403);
    assert.equal(diagBody.error, 'DIAGNOSTICS_BLOCKED_IN_CAMPAIGN');
  } finally {
    gw.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
