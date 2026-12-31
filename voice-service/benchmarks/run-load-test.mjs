/**
 * Phase 4D.2A Simulated Concurrency Load Test (`1, 5, 10, 25, 50` concurrent dialogue sessions).
 *
 * Clearly labeled `SIMULATED_LOCAL_CONCURRENCY_NO_PAID_API`:
 * Measures wall-clock time, throughput, deterministic turn latency P50/P95/P99, event-loop delay,
 * memory RSS/heap delta, cache hit rate, and strict tenant/session isolation across concurrent calls.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  createDialogue,
  STATIC_ALLOWED_PROMPT_TEXTS,
} from '../profiles/northstar-cod-verify/agent.js';
import { createStaticPhraseAudioCache } from '../src/lib/phrase-cache.js';
import { verifySpokenRecipientIdentity } from '../src/lib/spoken-reference.js';
import { formatTextForSpeechSynthesis } from '../src/lib/tts-normalizer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, 'phase4d2a-load-test-results.json');
const LEVELS = [1, 5, 10, 25, 50];

function pct(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(3));
}

async function runLevel(concurrency) {
  const cache = createStaticPhraseAudioCache({ maxEntries: 64, allowedStaticTexts: STATIC_ALLOWED_PROMPT_TEXTS });
  const fakeFrames = [{ data: new Int16Array(160), sampleRate: 16000, channels: 1, samplesPerChannel: 160 }];
  const eld = monitorEventLoopDelay({ resolution: 10 });
  eld.enable();

  const memBefore = process.memoryUsage();
  const startMs = performance.now();
  const turnLatenciesMs = [];
  let tenantIsolationViolations = 0;
  let falseConfirmations = 0;
  let completed = 0;
  let errors = 0;

  const FIRST_NAMES = ['Aarav', 'Vivaan', 'Diya', 'Ananya', 'Rohan', 'Sneha', 'Kabir', 'Meera', 'Vikram', 'Priya'];
  const LAST_NAMES = ['Verma', 'Sharma', 'Patel', 'Nair', 'Gupta', 'Iyer', 'Singh'];
  const tasks = Array.from({ length: concurrency }, async (_, idx) => {
    const merchantId = `merchant-${idx % 7}`;
    const orderId = `order-${concurrency}-${idx}`;
    const buyerName = `${FIRST_NAMES[idx % FIRST_NAMES.length]} ${LAST_NAMES[Math.floor(idx / FIRST_NAMES.length) % LAST_NAMES.length]}`;
    const ref = `REF-${1000 + idx}`;
    const lang = idx % 2 === 0 ? 'hi-IN' : 'en-IN';
    const expectedOutcome = idx % 5 === 0
      ? 'CANCELLATION_REQUESTED'
      : idx % 7 === 0
        ? 'HUMAN_ESCALATION'
        : 'CONFIRMED';
    const proposals = [];

    const dialogue = createDialogue(
      {
        merchantId,
        orderId,
        callSessionId: `sess-${concurrency}-${idx}`,
        callAttemptId: `att-${concurrency}-${idx}`,
        providerCallId: `pcall-${concurrency}-${idx}`,
        roomName: `room-${concurrency}-${idx}`,
        lang,
      },
      async proposal => {
        if (proposal.merchantId !== merchantId || proposal.orderId !== orderId) {
          tenantIsolationViolations++;
        }
        proposals.push(proposal);
        return {
          status: 200,
          body: {
            outcomeDecision: proposal.outcome === 'CONFIRMED' ? 'AUTHORIZED' : 'REQUIRES_HUMAN_REVIEW',
            authoritativeState: 'COMPLETED',
          },
        };
      },
      () => {},
      {
        verifyRecipient: async contextPayload => {
          if (contextPayload.merchantId !== merchantId || contextPayload.orderId !== orderId) {
            tenantIsolationViolations++;
          }
          const last = (contextPayload.transcriptTurns || []).filter(t => t.role === 'CUSTOMER').at(-1)?.text || '';
          const ok = verifySpokenRecipientIdentity(last, buyerName, ref);
          return ok
            ? {
                verified: true,
                orderContext: {
                  merchantName: `Store ${merchantId}`,
                  itemSummary: `Kurta ${idx}`,
                  totalItemUnits: 1,
                  totalAmount: String(1000 + idx * 10) + '.00',
                  currency: 'INR',
                },
              }
            : { verified: false };
        },
      },
    );

    const speak = async (text, meta) => {
      formatTextForSpeechSynthesis(text, meta?.lang || lang);
      const cacheKind = meta?.cacheKind || meta?.kind;
      if (cache.canCache(cacheKind, text)) {
        const hit = cache.getStream({ providerKey: 'sarvam-load', lang: meta?.lang || lang, kind: cacheKind, text });
        if (!hit) {
          cache.putFrames({ providerKey: 'sarvam-load', lang: meta?.lang || lang, kind: cacheKind, text, frames: fakeFrames });
        }
      }
      return true;
    };

    try {
      await dialogue.ask(speak);
      const turns = [
        `${buyerName} ${ref}`,
        'Can I pay by UPI?',
        expectedOutcome === 'CANCELLATION_REQUESTED'
          ? 'Cancel my order please.'
          : expectedOutcome === 'HUMAN_ESCALATION'
            ? 'Put my number on DND and stop calling.'
            : (lang === 'hi-IN' ? 'हाँ जी, मेरा ऑर्डर कन्फर्म कर दीजिए।' : 'Yes, confirm my COD order.'),
      ];
      for (const u of turns) {
        const t0 = performance.now();
        const stage = dialogue.receive(u, 0.97, { isFinal: true });
        turnLatenciesMs.push(performance.now() - t0);
        if (['ASK_INTENT', 'CLARIFY_IDENTITY', 'ANSWER_QUESTION', 'CLARIFY_INTENT', 'ACKNOWLEDGE_HOLD', 'LANGUAGE_SWITCHED', 'REPEAT_PROMPT'].includes(stage)) {
          await dialogue.ask(speak);
        } else if (stage === 'CLASSIFY') {
          const decision = dialogue.consumeFastPathDecision?.();
          if (decision) {
            await dialogue.propose(decision.outcome, decision.args, {
              recognitionSource: decision.recognitionSource,
              expectedEpoch: decision.expectedEpoch,
            });
          } else {
            await dialogue.propose('UNCERTAIN', {}, { recognitionSource: 'SYSTEM' });
          }
        }
      }
      const actual = proposals.at(-1)?.outcome;
      if (expectedOutcome !== 'CONFIRMED' && actual === 'CONFIRMED') falseConfirmations++;
      if (actual === expectedOutcome) completed++;
      else errors++;
    } catch {
      errors++;
    }
  });

  await Promise.all(tasks);
  eld.disable();
  const totalWallMs = Number((performance.now() - startMs).toFixed(2));
  const memAfter = process.memoryUsage();
  const nsToMs = ns => Number((ns / 1e6).toFixed(3));

  return {
    concurrency,
    completed,
    errors,
    tenantIsolationViolations,
    falseConfirmations,
    totalWallMs,
    throughputSessionsPerSec: Number(((completed / Math.max(1, totalWallMs)) * 1000).toFixed(2)),
    turnLatencyMs: {
      p50: pct(turnLatenciesMs, 50),
      p95: pct(turnLatenciesMs, 95),
      p99: pct(turnLatenciesMs, 99),
    },
    eventLoopLagMs: {
      p50: nsToMs(eld.percentile(50)),
      p95: nsToMs(eld.percentile(95)),
      max: nsToMs(eld.max),
    },
    memoryDeltaMb: {
      rss: Number(((memAfter.rss - memBefore.rss) / (1024 * 1024)).toFixed(2)),
      heapUsed: Number(((memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024)).toFixed(2)),
    },
    phraseCacheStats: cache.stats(),
  };
}

async function main() {
  const results = [];
  for (const level of LEVELS) {
    results.push(await runLevel(level));
  }
  const report = {
    executionMode: 'SIMULATED_LOCAL_CONCURRENCY_NO_PAID_API',
    nodeVersion: process.version,
    levels: results,
    overallPassed: results.every(r => r.errors === 0 && r.tenantIsolationViolations === 0 && r.falseConfirmations === 0),
  };
  writeFileSync(OUT_PATH, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
