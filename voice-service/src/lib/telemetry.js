/**
 * Correlated monotonic performance instrumentation for NORTHSTAR voice conversations.
 * Uses performance.now() on the worker clock domain, correlates browser WebRTC playback
 * observations via monotonic epoch offset, and emits zero customer PII.
 */

export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = values.filter(v => typeof v === 'number' && Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(3));
}

export function createSessionTelemetry(binding, nowMs = () => performance.now(), options = {}) {
  const sessionStartedAtMs = nowMs();
  const epochOriginMs = Date.now() - sessionStartedAtMs;
  const measurementScope = options.measurementScope || 'OFFLINE_DETERMINISTIC_HARNESS';
  const turns = [];
  const speechSpans = [];
  const interruptions = [];
  const backendCalls = [];
  const browserFrames = [];
  let activeTurn = null;
  let cleanupSpan = null;
  let staticPhraseCacheHits = 0;

  function toEpochMs(workerMonoMs) {
    return typeof workerMonoMs === 'number' && Number.isFinite(workerMonoMs)
      ? Math.round((epochOriginMs + workerMonoMs) * 1000) / 1000
      : null;
  }

  function ensureTurn(turnEpoch) {
    if (!activeTurn || activeTurn.turnEpoch !== turnEpoch) {
      activeTurn = {
        turnEpoch,
        speechEndedAtMs: null,
        speechEndedEpochMs: null,
        finalSttAtMs: null,
        intentClassifiedAtMs: null,
        intentSource: null,
        intentLabel: null,
        llmRequestedAtMs: null,
        llmFirstChunkAtMs: null,
        ttsRequestedAtMs: null,
        ttsFirstFrameAtMs: null,
        workerPlayoutStartedAtMs: null,
        workerPlayoutCompletedAtMs: null,
        browserFirstFrameAtMs: null,
        browserFirstReceivedEpochMs: null,
        browserPlaybackProgressedEpochMs: null,
        browserPlaybackMode: 'UNMEASURED_OFFLINE',
      };
      turns.push(activeTurn);
    }
    return activeTurn;
  }

  return {
    markCustomerSpeechEnded(turnEpoch, atMs = nowMs()) {
      const t = ensureTurn(turnEpoch);
      t.speechEndedAtMs = atMs;
      t.speechEndedEpochMs = toEpochMs(atMs);
    },
    markFinalStt(turnEpoch, atMs = nowMs()) {
      const t = ensureTurn(turnEpoch);
      if (t.speechEndedAtMs === null) {
        t.speechEndedAtMs = atMs;
        t.speechEndedEpochMs = toEpochMs(atMs);
      }
      t.finalSttAtMs = atMs;
    },
    markIntentClassified(turnEpoch, { source, label }, atMs = nowMs()) {
      const t = ensureTurn(turnEpoch);
      t.intentClassifiedAtMs = atMs;
      t.intentSource = source;
      t.intentLabel = label;
    },
    markLlmRequested(turnEpoch, atMs = nowMs()) {
      ensureTurn(turnEpoch).llmRequestedAtMs = atMs;
    },
    markLlmFirstChunk(turnEpoch, atMs = nowMs()) {
      const t = ensureTurn(turnEpoch);
      if (t.llmFirstChunkAtMs === null) t.llmFirstChunkAtMs = atMs;
    },
    markStaticPhraseCacheHit() {
      staticPhraseCacheHits++;
    },
    recordBrowserWebRtcAudio({
      speechId = null,
      turnEpoch = null,
      firstReceivedEpochMs = null,
      playbackProgressedEpochMs = null,
      packetsReceived = null,
      bytesReceived = null,
      audioEnergy = null,
    } = {}) {
      browserFrames.push(Object.freeze({
        speechId,
        turnEpoch,
        firstReceivedEpochMs,
        playbackProgressedEpochMs,
        packetsReceived,
        bytesReceived,
        audioEnergy,
      }));
      const target = turnEpoch !== null ? turns.find(item => item.turnEpoch === turnEpoch) : activeTurn;
      if (target && typeof firstReceivedEpochMs === 'number' && Number.isFinite(firstReceivedEpochMs)) {
        target.browserFirstReceivedEpochMs = firstReceivedEpochMs;
        target.browserPlaybackProgressedEpochMs = playbackProgressedEpochMs;
        target.browserPlaybackMode = 'REAL_WEBRTC_BROWSER_RECEIVER';
      }
    },
    recordSpeechPlayout({
      speechId,
      turnEpoch = null,
      kind = 'PROMPT',
      ttsRequestedAtMs,
      firstAudioFrameAtMs,
      playoutStartedAtMs,
      playoutCompletedAtMs,
      interrupted = false,
      cachedStaticPhrase = false,
      browserFirstFrameAtMs = null,
      browserPlaybackMode = 'UNMEASURED_OFFLINE',
    }) {
      speechSpans.push(Object.freeze({
        speechId,
        turnEpoch,
        kind,
        cachedStaticPhrase,
        ttsRequestToFirstFrameMs: firstAudioFrameAtMs !== null && ttsRequestedAtMs !== null
          ? Math.max(0, Number((firstAudioFrameAtMs - ttsRequestedAtMs).toFixed(3)))
          : null,
        workerPlayoutDurationMs: playoutCompletedAtMs !== null && playoutStartedAtMs !== null
          ? Math.max(0, Number((playoutCompletedAtMs - playoutStartedAtMs).toFixed(3)))
          : null,
        playoutStartedEpochMs: toEpochMs(playoutStartedAtMs),
        interrupted,
        browserPlaybackMode,
      }));
      if (turnEpoch !== null) {
        const t = ensureTurn(turnEpoch);
        if (t.ttsRequestedAtMs === null) t.ttsRequestedAtMs = ttsRequestedAtMs;
        if (t.ttsFirstFrameAtMs === null) t.ttsFirstFrameAtMs = firstAudioFrameAtMs;
        if (t.workerPlayoutStartedAtMs === null) t.workerPlayoutStartedAtMs = playoutStartedAtMs;
        t.workerPlayoutCompletedAtMs = playoutCompletedAtMs;
        if (browserFirstFrameAtMs !== null) {
          t.browserFirstFrameAtMs = browserFirstFrameAtMs;
          t.browserPlaybackMode = browserPlaybackMode;
        }
      }
    },
    recordInterruption({ speechId, detectedAtMs, stoppedAtMs }) {
      const stopLatencyMs = Math.max(0, Number((stoppedAtMs - detectedAtMs).toFixed(3)));
      interruptions.push(Object.freeze({ speechId, detectedAtMs, stoppedAtMs, stopLatencyMs }));
      return stopLatencyMs;
    },
    recordBackendCall({ kind, startedAtMs, completedAtMs, status }) {
      backendCalls.push(Object.freeze({
        kind,
        status,
        latencyMs: Math.max(0, Number((completedAtMs - startedAtMs).toFixed(3))),
      }));
    },
    recordSessionCleanup(startedAtMs, completedAtMs = nowMs()) {
      cleanupSpan = Object.freeze({
        cleanupLatencyMs: Math.max(0, Number((completedAtMs - startedAtMs).toFixed(3))),
      });
    },
    report() {
      const sttLatencies = [];
      const classifyLatencies = [];
      const llmFirstChunkLatencies = [];
      const audibleResponseLatencies = [];
      const browserAudibleLatencies = [];
      let detectedBrowserMode = 'UNMEASURED_OFFLINE';
      let fastPathCount = 0;
      let llmCount = 0;

      for (const t of turns) {
        if (t.speechEndedAtMs !== null && t.finalSttAtMs !== null) {
          sttLatencies.push(Math.max(0, t.finalSttAtMs - t.speechEndedAtMs));
        }
        if (t.finalSttAtMs !== null && t.intentClassifiedAtMs !== null) {
          classifyLatencies.push(Math.max(0, t.intentClassifiedAtMs - t.finalSttAtMs));
        }
        if (t.intentSource === 'FAST_PATH') fastPathCount++;
        if (t.llmRequestedAtMs !== null) {
          llmCount++;
          if (t.llmFirstChunkAtMs !== null) {
            llmFirstChunkLatencies.push(Math.max(0, t.llmFirstChunkAtMs - t.llmRequestedAtMs));
          }
        }
        if (t.speechEndedAtMs !== null && t.ttsFirstFrameAtMs !== null) {
          audibleResponseLatencies.push(Math.max(0, t.ttsFirstFrameAtMs - t.speechEndedAtMs));
        }
        if (t.speechEndedEpochMs !== null && t.browserFirstReceivedEpochMs !== null) {
          browserAudibleLatencies.push(Math.max(0, t.browserFirstReceivedEpochMs - t.speechEndedEpochMs));
          detectedBrowserMode = 'REAL_WEBRTC_BROWSER_RECEIVER';
        } else if (t.speechEndedAtMs !== null && t.browserFirstFrameAtMs !== null) {
          browserAudibleLatencies.push(Math.max(0, t.browserFirstFrameAtMs - t.speechEndedAtMs));
          if (detectedBrowserMode === 'UNMEASURED_OFFLINE') {
            detectedBrowserMode = t.browserPlaybackMode || 'SIMULATED_BROWSER_SINK';
          }
        }
      }

      const ttsFirstFrameLatencies = speechSpans
        .map(s => s.ttsRequestToFirstFrameMs)
        .filter(v => v !== null);
      const interruptionStopLatencies = interruptions.map(i => i.stopLatencyMs);
      const outcomeAckLatencies = backendCalls
        .filter(c => c.kind === 'OUTCOME_WEBHOOK')
        .map(c => c.latencyMs);
      const contextAckLatencies = backendCalls
        .filter(c => c.kind === 'RECIPIENT_CONTEXT')
        .map(c => c.latencyMs);
      const totalClassified = fastPathCount + llmCount;

      return Object.freeze({
        measurementScope,
        correlation: Object.freeze({
          merchantId: binding.merchantId,
          orderId: binding.orderId,
          callSessionId: binding.callSessionId,
          callAttemptId: binding.callAttemptId,
        }),
        totalSessionDurationMs: Number((nowMs() - sessionStartedAtMs).toFixed(3)),
        turnCount: turns.length,
        fastPathCount,
        llmInvocationCount: llmCount,
        staticPhraseCacheHits,
        fastPathHitRate: totalClassified > 0 ? Number((fastPathCount / totalClassified).toFixed(4)) : 1,
        sttFinalLatencyMs: Object.freeze({
          p50: percentile(sttLatencies, 50),
          p95: percentile(sttLatencies, 95),
        }),
        intentClassificationMs: Object.freeze({
          p50: percentile(classifyLatencies, 50),
          p95: percentile(classifyLatencies, 95),
        }),
        llmFirstChunkMs: Object.freeze({
          p50: percentile(llmFirstChunkLatencies, 50),
          p95: percentile(llmFirstChunkLatencies, 95),
        }),
        ttsFirstFrameMs: Object.freeze({
          p50: percentile(ttsFirstFrameLatencies, 50),
          p95: percentile(ttsFirstFrameLatencies, 95),
        }),
        audibleResponseLatencyMs: Object.freeze({
          p50: percentile(audibleResponseLatencies, 50),
          p95: percentile(audibleResponseLatencies, 95),
        }),
        browserPlaybackLatencyMs: Object.freeze({
          mode: detectedBrowserMode,
          observations: browserFrames.length,
          p50: percentile(browserAudibleLatencies, 50),
          p95: percentile(browserAudibleLatencies, 95),
        }),
        interruptionStopLatencyMs: Object.freeze({
          count: interruptionStopLatencies.length,
          p50: percentile(interruptionStopLatencies, 50),
          p95: percentile(interruptionStopLatencies, 95),
        }),
        backendContextAckMs: Object.freeze({
          p50: percentile(contextAckLatencies, 50),
          p95: percentile(contextAckLatencies, 95),
        }),
        backendOutcomeAckMs: Object.freeze({
          p50: percentile(outcomeAckLatencies, 50),
          p95: percentile(outcomeAckLatencies, 95),
        }),
        sessionCleanupLatencyMs: cleanupSpan ? cleanupSpan.cleanupLatencyMs : null,
      });
    },
  };
}
