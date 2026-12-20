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

export function summarizeLatencySeries(values) {
  const clean = Array.isArray(values) ? values.filter(v => typeof v === 'number' && Number.isFinite(v)) : [];
  return Object.freeze({
    count: clean.length,
    p50: percentile(clean, 50),
    p95: percentile(clean, 95),
    p99: percentile(clean, 99),
  });
}

/**
 * Aggregates multiple independent `telemetry.report()` session snapshots into multi-sample
 * P50 / P95 / P99 distributions separated by measurementScope and turn position (first vs subsequent).
 */
export function aggregateTelemetryReports(reports = []) {
  const sttFinal = [];
  const intentClassify = [];
  const llmFirstToken = [];
  const llmComplete = [];
  const ttsFirstFrame = [];
  const firstTurnAudible = [];
  const subsequentTurnAudible = [];
  const allAudible = [];
  const browserAll = [];
  const interruptionStops = [];
  const backendContext = [];
  const backendOutcome = [];
  let llmCancelledTotal = 0;
  let staleLlmRejectedTotal = 0;
  for (const r of reports) {
    if (!r) continue;
    if (Array.isArray(r.rawSamples?.sttFinalMs)) sttFinal.push(...r.rawSamples.sttFinalMs);
    if (Array.isArray(r.rawSamples?.intentClassifyMs)) intentClassify.push(...r.rawSamples.intentClassifyMs);
    if (Array.isArray(r.rawSamples?.llmFirstTokenMs)) llmFirstToken.push(...r.rawSamples.llmFirstTokenMs);
    if (Array.isArray(r.rawSamples?.llmCompleteMs)) llmComplete.push(...r.rawSamples.llmCompleteMs);
    if (Array.isArray(r.rawSamples?.ttsFirstFrameMs)) ttsFirstFrame.push(...r.rawSamples.ttsFirstFrameMs);
    if (Array.isArray(r.rawSamples?.firstTurnAudibleMs)) firstTurnAudible.push(...r.rawSamples.firstTurnAudibleMs);
    if (Array.isArray(r.rawSamples?.subsequentTurnAudibleMs)) subsequentTurnAudible.push(...r.rawSamples.subsequentTurnAudibleMs);
    if (Array.isArray(r.rawSamples?.allAudibleMs)) allAudible.push(...r.rawSamples.allAudibleMs);
    if (Array.isArray(r.rawSamples?.browserAudibleMs)) browserAll.push(...r.rawSamples.browserAudibleMs);
    if (Array.isArray(r.rawSamples?.interruptionStopMs)) interruptionStops.push(...r.rawSamples.interruptionStopMs);
    if (Array.isArray(r.rawSamples?.backendContextMs)) backendContext.push(...r.rawSamples.backendContextMs);
    if (Array.isArray(r.rawSamples?.backendOutcomeMs)) backendOutcome.push(...r.rawSamples.backendOutcomeMs);
    llmCancelledTotal += Number(r.llmCancelledCount || 0);
    staleLlmRejectedTotal += Number(r.staleLlmRejectedCount || 0);
  }
  return Object.freeze({
    sessions: reports.length,
    sttFinalLatencyMs: summarizeLatencySeries(sttFinal),
    intentClassificationMs: summarizeLatencySeries(intentClassify),
    llmFirstTokenMs: summarizeLatencySeries(llmFirstToken),
    llmCompleteResponseMs: summarizeLatencySeries(llmComplete),
    ttsFirstFrameMs: summarizeLatencySeries(ttsFirstFrame),
    firstTurnAudibleResponseLatencyMs: summarizeLatencySeries(firstTurnAudible),
    subsequentTurnAudibleResponseLatencyMs: summarizeLatencySeries(subsequentTurnAudible),
    audibleResponseLatencyMs: summarizeLatencySeries(allAudible),
    browserPlaybackLatencyMs: summarizeLatencySeries(browserAll),
    interruptionStopLatencyMs: summarizeLatencySeries(interruptionStops),
    backendContextAckMs: summarizeLatencySeries(backendContext),
    backendOutcomeAckMs: summarizeLatencySeries(backendOutcome),
    llmCancelledCount: llmCancelledTotal,
    staleLlmRejectedCount: staleLlmRejectedTotal,
  });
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
  let llmCancelledCount = 0;
  let staleLlmRejectedCount = 0;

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
        llmCompletedAtMs: null,
        llmCancelled: false,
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
    markLlmFirstToken(turnEpoch, atMs = nowMs()) {
      const t = ensureTurn(turnEpoch);
      if (t.llmFirstChunkAtMs === null) t.llmFirstChunkAtMs = atMs;
    },
    markLlmCompleted(turnEpoch, atMs = nowMs()) {
      const t = ensureTurn(turnEpoch);
      t.llmCompletedAtMs = atMs;
    },
    markLlmCancelled(turnEpoch) {
      if (typeof turnEpoch === 'number') {
        ensureTurn(turnEpoch).llmCancelled = true;
      }
      llmCancelledCount++;
    },
    markStaleLlmRejected() {
      staleLlmRejectedCount++;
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
      const llmCompleteLatencies = [];
      const audibleResponseLatencies = [];
      const firstTurnAudibleLatencies = [];
      const subsequentTurnAudibleLatencies = [];
      const browserAudibleLatencies = [];
      const firstTurnBrowserLatencies = [];
      const subsequentTurnBrowserLatencies = [];
      let detectedBrowserMode = 'UNMEASURED_OFFLINE';
      let fastPathCount = 0;
      let llmCount = 0;

      let seenFirstAudibleTurn = false;
      let seenFirstBrowserTurn = false;

      for (let i = 0; i < turns.length; i++) {
        const t = turns[i];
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
          if (t.llmCompletedAtMs !== null) {
            llmCompleteLatencies.push(Math.max(0, t.llmCompletedAtMs - t.llmRequestedAtMs));
          }
        }
        if (t.speechEndedAtMs !== null && t.ttsFirstFrameAtMs !== null) {
          const audMs = Math.max(0, t.ttsFirstFrameAtMs - t.speechEndedAtMs);
          audibleResponseLatencies.push(audMs);
          if (!seenFirstAudibleTurn) {
            seenFirstAudibleTurn = true;
            firstTurnAudibleLatencies.push(audMs);
          } else {
            subsequentTurnAudibleLatencies.push(audMs);
          }
        }
        if (t.speechEndedEpochMs !== null && t.browserFirstReceivedEpochMs !== null) {
          const bMs = Math.max(0, t.browserFirstReceivedEpochMs - t.speechEndedEpochMs);
          browserAudibleLatencies.push(bMs);
          if (!seenFirstBrowserTurn) {
            seenFirstBrowserTurn = true;
            firstTurnBrowserLatencies.push(bMs);
          } else {
            subsequentTurnBrowserLatencies.push(bMs);
          }
          detectedBrowserMode = 'REAL_WEBRTC_BROWSER_RECEIVER';
        } else if (t.speechEndedAtMs !== null && t.browserFirstFrameAtMs !== null) {
          const bMs = Math.max(0, t.browserFirstFrameAtMs - t.speechEndedAtMs);
          browserAudibleLatencies.push(bMs);
          if (!seenFirstBrowserTurn) {
            seenFirstBrowserTurn = true;
            firstTurnBrowserLatencies.push(bMs);
          } else {
            subsequentTurnBrowserLatencies.push(bMs);
          }
          if (detectedBrowserMode === 'UNMEASURED_OFFLINE') {
            detectedBrowserMode = t.browserPlaybackMode || 'SIMULATED_BROWSER_SINK';
          }
        }
      }

      const ttsFirstFrameLatencies = speechSpans
        .map(s => s.ttsRequestToFirstFrameMs)
        .filter(v => v !== null);
      const greetingSpan = speechSpans.find(s => s.kind === 'GREETING_IDENTITY');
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
        llmCancelledCount,
        staleLlmRejectedCount,
        staticPhraseCacheHits,
        fastPathHitRate: totalClassified > 0 ? Number((fastPathCount / totalClassified).toFixed(4)) : 1,
        greetingTtsFirstFrameMs: greetingSpan?.ttsRequestToFirstFrameMs ?? null,
        sttFinalLatencyMs: summarizeLatencySeries(sttLatencies),
        intentClassificationMs: summarizeLatencySeries(classifyLatencies),
        llmFirstChunkMs: summarizeLatencySeries(llmFirstChunkLatencies),
        llmFirstTokenMs: summarizeLatencySeries(llmFirstChunkLatencies),
        llmCompleteResponseMs: summarizeLatencySeries(llmCompleteLatencies),
        ttsFirstFrameMs: summarizeLatencySeries(ttsFirstFrameLatencies),
        firstTurnAudibleResponseLatencyMs: summarizeLatencySeries(firstTurnAudibleLatencies),
        subsequentTurnAudibleResponseLatencyMs: summarizeLatencySeries(subsequentTurnAudibleLatencies),
        audibleResponseLatencyMs: summarizeLatencySeries(audibleResponseLatencies),
        browserPlaybackLatencyMs: Object.freeze({
          mode: detectedBrowserMode,
          observations: browserFrames.length,
          count: browserAudibleLatencies.length,
          p50: percentile(browserAudibleLatencies, 50),
          p95: percentile(browserAudibleLatencies, 95),
          p99: percentile(browserAudibleLatencies, 99),
          firstTurn: summarizeLatencySeries(firstTurnBrowserLatencies),
          subsequentTurn: summarizeLatencySeries(subsequentTurnBrowserLatencies),
        }),
        interruptionStopLatencyMs: summarizeLatencySeries(interruptionStopLatencies),
        backendContextAckMs: summarizeLatencySeries(contextAckLatencies),
        backendOutcomeAckMs: summarizeLatencySeries(outcomeAckLatencies),
        sessionCleanupLatencyMs: cleanupSpan ? cleanupSpan.cleanupLatencyMs : null,
        rawSamples: Object.freeze({
          sttFinalMs: Object.freeze(sttLatencies.slice()),
          intentClassifyMs: Object.freeze(classifyLatencies.slice()),
          llmFirstTokenMs: Object.freeze(llmFirstChunkLatencies.slice()),
          llmCompleteMs: Object.freeze(llmCompleteLatencies.slice()),
          ttsFirstFrameMs: Object.freeze(ttsFirstFrameLatencies.slice()),
          firstTurnAudibleMs: Object.freeze(firstTurnAudibleLatencies.slice()),
          subsequentTurnAudibleMs: Object.freeze(subsequentTurnAudibleLatencies.slice()),
          allAudibleMs: Object.freeze(audibleResponseLatencies.slice()),
          browserAudibleMs: Object.freeze(browserAudibleLatencies.slice()),
          interruptionStopMs: Object.freeze(interruptionStopLatencies.slice()),
          backendContextMs: Object.freeze(contextAckLatencies.slice()),
          backendOutcomeMs: Object.freeze(outcomeAckLatencies.slice()),
        }),
      });
    },
  };
}
