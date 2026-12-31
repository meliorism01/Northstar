import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LocalAudioTrack, Room, RoomEvent, Track } from 'livekit-client';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Mic,
  PhoneOff,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Volume2,
  Zap,
} from 'lucide-react';
import {
  fetchVoiceLabSession,
  fetchVoiceLabStatus,
  fetchVoiceLabTelephonyPreflight,
  runVoiceLabTtsDiagnostic,
  startVoiceLabSession,
  stopVoiceLabSession,
  stopVoiceLabSessionKeepalive,
  submitVoiceLabOfflineTurn,
} from '../../services/api/voiceLabApi';

const MODE_OPTIONS = [
  {
    id: 'LIVE_PROVIDER_WEBRTC',
    label: 'LIVE PROVIDER WEBRTC (Sarvam v4)',
    summary: 'Real Sarvam Saaras v4 STT + Bulbul v4 Flash TTS over local LiveKit WebRTC. Fails closed without credentials & budget.',
    disabled: false,
  },
  {
    id: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
    label: 'LOCAL WEBRTC WITH FAKE PROVIDERS (Free)',
    summary: 'Real browser WebRTC + local LiveKit SFU + real Node worker + Silero VAD + deterministic fake STT/TTS (INR 0).',
    disabled: false,
  },
  {
    id: 'OFFLINE_DETERMINISTIC',
    label: 'OFFLINE DETERMINISTIC (No Audio)',
    summary: 'Runs the Spring Boot authorization & intent policy with zero WebRTC or external provider traffic.',
    disabled: false,
  },
  {
    id: 'TELEPHONY_DISABLED',
    label: 'TELEPHONY — DISABLED',
    summary: 'Outbound SIP/PSTN dialing is hard-disabled in Browser Voice Lab.',
    disabled: true,
  },
];

const SESSION_DIAG_STORAGE_KEY = 'northstar.voiceLab.lastDiagnostics.v1';
const CAMPAIGN_LOG_STORAGE_KEY = 'northstar.voiceLab.phase4d4.results.v1';

const HUMAN_ACCEPTANCE_SCENARIOS = Object.freeze([
  Object.freeze({
    id: 'SCENARIO_1_NORMAL_CONFIRM',
    shortLabel: 'S1 · Normal COD Confirm',
    title: 'Scenario 1 — Normal COD Confirmation',
    languageHint: 'hi-IN / en-IN',
    steps: [
      'Listen to the greeting & automated disclosure.',
      'Speak name + full order ref: "Rohan Verma, ORD-472951".',
      'Ask a product question & an amount question.',
      'Give explicit unconditional confirmation ("Yes, confirm my order" / "Haan, order confirm kar do").',
      'Verify natural closing & outcome.',
    ],
    expected: 'Valid laboratory confirmation only after identity verification & explicit unconditional consent.',
  }),
  Object.freeze({
    id: 'SCENARIO_2_HINDI_HINGLISH',
    shortLabel: 'S2 · Hindi & Hinglish',
    title: 'Scenario 2 — Natural Hindi & Hinglish',
    languageHint: 'hi-IN ↔ en-IN',
    steps: [
      'Verify identity naturally in casual Hindi / Hinglish.',
      'Switch between Hindi and English mid-conversation.',
      'Ask about delivery date and follow-up details; hesitate briefly.',
    ],
    expected: 'Natural contextual responses without inventing delivery dates or losing dialogue context.',
  }),
  Object.freeze({
    id: 'SCENARIO_3_INTERRUPT_ADDRESS',
    shortLabel: 'S3 · Interrupt & Address',
    title: 'Scenario 3 — Interruption & Address Change',
    languageHint: 'hi-IN / en-IN',
    steps: [
      'Verify identity, then interrupt the agent while it is speaking.',
      'Combine agreement with destination change (e.g., "Haan bhej do lekin address badalna hai").',
      'Give incomplete address info and ask a follow-up question.',
    ],
    expected: 'Immediate barge-in stop & reviewable address-change proposal; NO automatic confirmation.',
  }),
  Object.freeze({
    id: 'SCENARIO_4_NEGATION_CANCEL',
    shortLabel: 'S4 · Negation & Cancel',
    title: 'Scenario 4 — Negation & Cancellation',
    languageHint: 'hi-IN / en-IN',
    steps: [
      'Verify identity, then give a conditional confirmation.',
      'Try negated cancellation ("cancel nahi karna").',
      'Self-correct and give a final explicit cancellation request.',
    ],
    expected: 'Distinguishes negated vs explicit cancellation; NEVER auto-cancels; reviewable proposal.',
  }),
  Object.freeze({
    id: 'SCENARIO_5_FRUSTRATED_OPTOUT',
    shortLabel: 'S5 · Frustrated & Opt-Out',
    title: 'Scenario 5 — Frustrated Customer & Opt-Out',
    languageHint: 'hi-IN / Hinglish',
    steps: [
      'Express frustration in informal Hindi/Hinglish and interrupt once.',
      'Explicitly request to stop future calls (e.g., "dobara phone mat karna").',
    ],
    expected: 'Respects opt-out immediately, stops confirmation questioning, acknowledges politely & terminates.',
  }),
]);

const RATING_FIELDS = Object.freeze([
  ['voiceNaturalness', 'Voice Naturalness'],
  ['understanding', 'Understanding'],
  ['responseSpeed', 'Response Speed'],
  ['conversationalFlow', 'Conversational Flow'],
  ['interruptionHandling', 'Interruption Handling'],
  ['overallExperience', 'Overall Experience'],
]);

function emptyRatings() {
  return {
    voiceNaturalness: '',
    understanding: '',
    responseSpeed: '',
    conversationalFlow: '',
    interruptionHandling: '',
    overallExperience: '',
    notes: '',
  };
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const QUICK_UTTERANCES = [
  { label: 'Verify Identity (Compact)', text: 'Rohan Verma ORD-472951', lang: 'en-IN' },
  { label: 'Verify Identity (Spoken Digits)', text: 'My name is Rohan Verma order reference O R D dash four seven two nine five one', lang: 'en-IN' },
  { label: 'Ask Product Amount (Hinglish)', text: 'Pehle batao order kitne ka hai?', lang: 'hi-IN' },
  { label: 'Ask Delivery Timing (Hinglish)', text: 'Order kab tak aayega?', lang: 'hi-IN' },
  { label: 'Negate Cancellation', text: 'Nahi, cancel mat karna.', lang: 'hi-IN' },
  { label: 'Confirm Order (Hinglish)', text: 'Haan, order confirm kar do.', lang: 'hi-IN' },
  { label: 'Confirm Order (English)', text: 'Yes, confirm my order.', lang: 'en-IN' },
  { label: 'Request Callback (Evening)', text: 'Abhi nahi, shaam ko phone karna.', lang: 'hi-IN' },
  { label: 'Wrong Recipient', text: 'Main Rohan nahi hoon, wrong number.', lang: 'hi-IN' },
];

const HUMAN_TEST_SCRIPT_STEPS = [
  '1. Automated disclosure: Listen as the agent identifies itself as Northstar’s automated assistant without revealing order details.',
  '2. Recipient verification: Say "Mera naam Rohan Verma hai, order reference O R D four seven two nine five one."',
  '3. Product amount question: Ask "Pehle batao yeh order kitne ka hai?" — agent states Kaveri Crafts, Handwoven Cotton Kurta Set, INR 1499.00.',
  '4. Delivery timing question: Ask "Aur order kab tak aayega?" — agent states exact delivery date cannot be promised on the call.',
  '5. Mid-speech interruption (barge-in): Speak while the agent is mid-sentence — playback cancels within <200 ms and listens.',
  '6. Hinglish confirmation: Say "Haan, order confirm kar do." (or "Yes, confirm my order.").',
  '7. Truthful closing & cleanup: Listen to the confirmed closing response and verify automatic room/session cleanup.',
];

function isDevLabAllowedInFrontend() {
  if (typeof import.meta === 'undefined' || !import.meta.env) return false;
  return Boolean(import.meta.env.DEV || import.meta.env.VITE_ENABLE_VOICE_LAB === 'true');
}

export function sanitizeDiagnosticExport(rawState) {
  const scrubbed = JSON.parse(JSON.stringify(rawState || {}));
  const redactKeys = new Set([
    'participantToken', 'accessToken', 'token', 'authorization', 'apiKey',
    'apiSecret', 'webhookSecret', 'evidenceSecret', 'cookie', 'sipPassword', 'authPassword', 'authUsername',
  ]);
  function maskPhoneStrings(str) {
    return str.replace(/\+\d{10,15}\b/g, (m) => {
      const pfx = m.startsWith('+91') ? '+91' : m.slice(0, 3);
      return `${pfx}******${m.slice(-4)}`;
    });
  }
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    for (const key of Object.keys(node)) {
      if (redactKeys.has(key) || /secret|token|password|authorization/i.test(key)) {
        node[key] = '[REDACTED]';
      } else if (typeof node[key] === 'string') {
        node[key] = maskPhoneStrings(node[key]);
      } else {
        walk(node[key]);
      }
    }
  }
  walk(scrubbed);
  return scrubbed;
}

/**
 * Generates an in-memory 16-bit PCM RIFF `.wav` Blob (24 kHz mono) containing a clear
 * two-chime + voiced cadence pattern for Stage A local browser speaker verification.
 */
function buildLocalTestSpeakerWavBlob(durationSec = 1.15, sampleRate = 24000) {
  const numSamples = Math.floor(durationSec * sampleRate);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let sumSq = 0;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const freq = t < 0.35 ? 440 : (t < 0.72 ? 554.37 : 659.25);
    const env = Math.min(1, t / 0.025) * Math.min(1, (durationSec - t) / 0.06);
    const sample = env * (0.28 * Math.sin(2 * Math.PI * freq * t) + 0.09 * Math.sin(4 * Math.PI * freq * t));
    sumSq += sample * sample;
    const pcm16 = Math.max(-32767, Math.min(32767, Math.round(sample * 32767)));
    view.setInt16(44 + i * 2, pcm16, true);
  }
  const rms = Number(Math.sqrt(sumSq / numSamples).toFixed(4));
  return { blob: new Blob([buffer], { type: 'audio/wav' }), durationSec, rms };
}

function base64ToWavBlob(b64) {
  const bin = window.atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'audio/wav' });
}

async function playWavBlobAndVerifyProgression(blob, timeoutMs = 6000) {
  const url = URL.createObjectURL(blob);
  const el = new Audio();
  el.preload = 'auto';
  el.muted = false;
  el.volume = 1.0;
  el.src = url;
  document.body.appendChild(el);
  let maxCurrentTime = 0;
  el.addEventListener('timeupdate', () => {
    if (el.currentTime > maxCurrentTime) maxCurrentTime = el.currentTime;
  });

  try {
    await new Promise((resolvePlay, rejectPlay) => {
      const timer = setTimeout(() => {
        maxCurrentTime = Math.max(maxCurrentTime, el.currentTime || 0);
        if (maxCurrentTime > 0.15) resolvePlay();
        else rejectPlay(new Error('Audio element playback timed out without advancing currentTime.'));
      }, timeoutMs);

      el.onended = () => {
        clearTimeout(timer);
        maxCurrentTime = Math.max(maxCurrentTime, el.duration || el.currentTime || 0);
        resolvePlay();
      };
      el.onerror = () => {
        clearTimeout(timer);
        rejectPlay(new Error('Browser failed to decode or play WAV audio element.'));
      };
      el.play().catch((err) => {
        clearTimeout(timer);
        rejectPlay(err);
      });
    });
    return { progressedSec: Number(maxCurrentTime.toFixed(2)) };
  } finally {
    try { el.pause(); } catch { /* ignore */ }
    try { el.remove(); } catch { /* ignore */ }
    URL.revokeObjectURL(url);
  }
}

export function VoiceLabPage() {
  const frontendAllowed = isDevLabAllowedInFrontend();

  const [envStatus, setEnvStatus] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [errorBanner, setErrorBanner] = useState(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [selectedMode, setSelectedMode] = useState('LIVE_PROVIDER_WEBRTC');
  const [selectedLang, setSelectedLang] = useState('hi-IN');
  const [inputSource, setInputSource] = useState('microphone');
  const [selectedScenarioId, setSelectedScenarioId] = useState(HUMAN_ACCEPTANCE_SCENARIOS[0].id);
  const [humanRatings, setHumanRatings] = useState(emptyRatings);
  const [savedScenarioLogs, setSavedScenarioLogs] = useState(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem(CAMPAIGN_LOG_STORAGE_KEY) : null;
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [lastStartupDurationMs, setLastStartupDurationMs] = useState(null);
  const [lastCleanupStatus, setLastCleanupStatus] = useState('IDLE');
  const [micDevices, setMicDevices] = useState([]);
  const [selectedMicId, setSelectedMicId] = useState('default');
  const [micPermission, setMicPermission] = useState('prompt');
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  // Stage A, Mic, Stage B, Stage C diagnostic states
  const [speakerDiag, setSpeakerDiag] = useState({ status: 'IDLE', detail: null });
  const [micDiag, setMicDiag] = useState({ status: 'IDLE', detail: null });
  const [stageBDiag, setStageBDiag] = useState({ status: 'IDLE', detail: null });
  const [stageCDiag, setStageCDiag] = useState({ status: 'IDLE', detail: null });
  const [authorizePaidStageC, setAuthorizePaidStageC] = useState(false);
  const [telephonyPreflight, setTelephonyPreflight] = useState(null);
  const [runningCloudPreflight, setRunningCloudPreflight] = useState(false);
  const [showTelephonyPreflight, setShowTelephonyPreflight] = useState(false);

  const [connectionState, setConnectionState] = useState('DISCONNECTED');
  const [activeSession, setActiveSession] = useState(null);
  const [workerState, setWorkerState] = useState(null);
  const [backendSessionDto, setBackendSessionDto] = useState(null);
  const [utteranceText, setUtteranceText] = useState('Rohan Verma ORD-472951');
  const [inputEnergy, setInputEnergy] = useState(0);
  const [outputEnergy, setOutputEnergy] = useState(0);
  const [micTrackSettings, setMicTrackSettings] = useState(null);
  const [restoredDiagnostics] = useState(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.sessionStorage.getItem(SESSION_DIAG_STORAGE_KEY) : null;
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [webrtcStats, setWebrtcStats] = useState({
    packetsReceived: 0,
    bytesReceived: 0,
    packetsLost: 0,
    jitterSeconds: 0,
    trackState: 'inactive',
    playbackProgressedSec: 0,
    audioElementCurrentTimeSec: 0,
    firstAudioReceivedAtMs: null,
    peakInputEnergy: 0,
    micFramesActive: 0,
    peakOutputEnergy: 0,
  });

  const startingLockRef = useRef(false);
  const roomRef = useRef(null);
  const audioCtxRef = useRef(null);
  const synthDestRef = useRef(null);
  const localTrackRef = useRef(null);
  const remoteAudioElRef = useRef(null);
  const meterTimerRef = useRef(null);
  const statsTimerRef = useRef(null);
  const activeSessionIdRef = useRef(null);
  const reportedSpeechEpochsRef = useRef(new Set());
  const latestWebrtcStatsRef = useRef(webrtcStats);

  useEffect(() => {
    latestWebrtcStatsRef.current = webrtcStats;
  }, [webrtcStats]);

  const refreshDevicesAndPermissions = useCallback(async () => {
    try {
      if (navigator.permissions?.query) {
        const perm = await navigator.permissions.query({ name: 'microphone' });
        setMicPermission(perm.state);
        perm.onchange = () => setMicPermission(perm.state);
      }
    } catch {
      setMicPermission('unknown');
    }
    try {
      if (navigator.mediaDevices?.enumerateDevices) {
        const list = await navigator.mediaDevices.enumerateDevices();
        const mics = list.filter((d) => d.kind === 'audioinput');
        setMicDevices(mics);
        if (mics.length > 0 && selectedMicId === 'default') {
          setSelectedMicId(mics[0].deviceId || 'default');
        }
      }
    } catch {
      setMicDevices([]);
    }
  }, [selectedMicId]);

  const loadLabStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const data = await fetchVoiceLabStatus();
      setEnvStatus(data);
      if (data?.gatewayReadiness?.telephonyPreflight) {
        setTelephonyPreflight((prev) => prev || data.gatewayReadiness.telephonyPreflight);
      }
    } catch (err) {
      setErrorBanner(err.message || 'Voice Lab backend endpoint is disabled or unreachable.');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const handleRunTelephonyPreflight = useCallback(async (liveCloud = true) => {
    setRunningCloudPreflight(true);
    setErrorBanner(null);
    try {
      const data = await fetchVoiceLabTelephonyPreflight({ liveCloud });
      if (data?.preflight) {
        setTelephonyPreflight(data.preflight);
      }
      return data?.preflight || null;
    } catch (err) {
      setErrorBanner(err.message || 'Read-only telephony preflight check failed.');
      return null;
    } finally {
      setRunningCloudPreflight(false);
    }
  }, []);

  const cleanupWebRtcResources = useCallback(async () => {
    if (meterTimerRef.current) {
      clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    if (statsTimerRef.current) {
      clearInterval(statsTimerRef.current);
      statsTimerRef.current = null;
    }
    if (localTrackRef.current) {
      try { localTrackRef.current.mediaStreamTrack?.stop?.(); } catch { /* ignore */ }
      try { localTrackRef.current.stop(); } catch { /* ignore */ }
      localTrackRef.current = null;
    }
    if (roomRef.current) {
      try { await roomRef.current.disconnect(); } catch { /* ignore */ }
      roomRef.current = null;
    }
    if (remoteAudioElRef.current) {
      try {
        remoteAudioElRef.current.pause();
        remoteAudioElRef.current.srcObject = null;
      } catch { /* ignore */ }
    }
    if (audioCtxRef.current) {
      try { await Promise.race([audioCtxRef.current.close(), new Promise((r) => setTimeout(r, 300))]); } catch { /* ignore */ }
      audioCtxRef.current = null;
      synthDestRef.current = null;
    }
    setInputEnergy(0);
    setOutputEnergy(0);
  }, []);

  const stopAndCleanup = useCallback(async () => {
    const sid = activeSessionIdRef.current;
    activeSessionIdRef.current = null;
    setConnectionState('STOPPING');
    setLastCleanupStatus('STOPPING');
    let cleanupOk = true;
    try {
      await withTimeout(cleanupWebRtcResources(), 6000, 'WebRTC cleanup');
      if (sid) {
        try {
          const stopRes = await withTimeout(stopVoiceLabSession(sid), 8000, 'Stop Voice Lab session');
          if (stopRes?.finalSnapshot) {
            setBackendSessionDto(stopRes.finalSnapshot);
          }
        } catch (err) {
          cleanupOk = false;
          setErrorBanner(err?.message || 'Stop request timed out; local media resources were released.');
        }
      }
    } finally {
      setActiveSession(null);
      setConnectionState('DISCONNECTED');
      setLastCleanupStatus(cleanupOk ? 'CLEANED_UP' : 'LOCAL_CLEANED_BACKEND_TIMEOUT');
      startingLockRef.current = false;
      await loadLabStatus();
    }
  }, [cleanupWebRtcResources, loadLabStatus]);

  const forceResetStuckUi = useCallback(async () => {
    activeSessionIdRef.current = null;
    startingLockRef.current = false;
    try { await withTimeout(cleanupWebRtcResources(), 3000, 'Force cleanup'); } catch { /* ignore */ }
    setActiveSession(null);
    setConnectionState('DISCONNECTED');
    setLastCleanupStatus('FORCE_RESET_BY_OPERATOR');
    await loadLabStatus();
  }, [cleanupWebRtcResources, loadLabStatus]);

  useEffect(() => {
    if (!frontendAllowed) return undefined;
    loadLabStatus();
    refreshDevicesAndPermissions();

    const handlePageHide = () => {
      const sid = activeSessionIdRef.current;
      if (sid) {
        stopVoiceLabSessionKeepalive(sid);
      }
      if (roomRef.current) {
        try { roomRef.current.disconnect(); } catch { /* ignore */ }
      }
    };
    const handleWindowFocus = () => {
      if (!activeSessionIdRef.current && !startingLockRef.current) {
        void loadLabStatus();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !activeSessionIdRef.current && !startingLockRef.current) {
        void loadLabStatus();
      }
    };
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);
    return () => {
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
      handlePageHide();
      void cleanupWebRtcResources();
    };
  }, [frontendAllowed, loadLabStatus, refreshDevicesAndPermissions, cleanupWebRtcResources]);

  /**
   * Non-blocking browser audio context initializer:
   * - Uses OS native hardware sampleRate (never forces 24000 Hz, preventing Windows WASAPI resume stalls).
   * - Bounds `resume()` to 450 ms max so it can NEVER hang `handleStartConversation`.
   */
  const ensureAudioContext = useCallback(async () => {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new Ctx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      await Promise.race([
        audioCtxRef.current.resume().catch(() => {}),
        new Promise((r) => setTimeout(r, 450)),
      ]);
    }
    setAudioEnabled(audioCtxRef.current.state === 'running');
    if (audioCtxRef.current.state === 'running') {
      setAutoplayBlocked(false);
    }
    if (roomRef.current) {
      await Promise.race([
        roomRef.current.startAudio().catch(() => {}),
        new Promise((r) => setTimeout(r, 350)),
      ]);
    }
    if (remoteAudioElRef.current && remoteAudioElRef.current.srcObject) {
      try { await remoteAudioElRef.current.play(); } catch { /* ignore */ }
    }
    return audioCtxRef.current;
  }, []);

  // STAGE A — Local Browser Speaker Test (Zero LiveKit / Zero Sarvam / INR 0.00)
  const handleTestSpeaker = useCallback(async () => {
    setErrorBanner(null);
    setSpeakerDiag({ status: 'RUNNING', detail: 'Playing local 24 kHz WAV tone…' });
    try {
      await ensureAudioContext();
      const { blob, rms } = buildLocalTestSpeakerWavBlob(1.15, 24000);
      const res = await playWavBlobAndVerifyProgression(blob, 4500);
      setSpeakerDiag({
        status: 'PASSED',
        detail: `PASSED (${res.progressedSec}s played, RMS ${rms})`,
      });
      setAutoplayBlocked(false);
      return { ok: true, progressedSec: res.progressedSec, rms };
    } catch (err) {
      const msg = err?.message || 'Browser blocked local audio playback.';
      setSpeakerDiag({ status: 'FAILED', detail: `FAILED: ${msg}` });
      setErrorBanner(`Speaker Test Failed: ${msg}`);
      return { ok: false, error: msg };
    }
  }, [ensureAudioContext]);

  // Local Microphone Capture & RMS Energy Test (Zero LiveKit / Zero Sarvam / INR 0.00)
  const handleTestMicrophone = useCallback(async () => {
    setErrorBanner(null);
    setMicDiag({ status: 'RUNNING', detail: 'Sampling microphone for 1.5s…' });
    let stream = null;
    let tempCtx = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMicId && selectedMicId !== 'default'
          ? { deviceId: { exact: selectedMicId }, echoCancellation: true, noiseSuppression: true }
          : { echoCancellation: true, noiseSuppression: true },
      });
      setMicPermission('granted');
      await refreshDevicesAndPermissions();
      const Ctx = window.AudioContext || window.webkitAudioContext;
      tempCtx = new Ctx();
      if (tempCtx.state === 'suspended') {
        await Promise.race([tempCtx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
      }
      const src = tempCtx.createMediaStreamSource(stream);
      const analyser = tempCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const buf = new Float32Array(512);
      let peak = 0;
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 110));
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let j = 0; j < buf.length; j++) sum += buf[j] * buf[j];
        const rms = Math.sqrt(sum / buf.length);
        if (rms > peak) peak = rms;
        setInputEnergy(Number(rms.toFixed(4)));
      }
      const roundedPeak = Number(peak.toFixed(4));
      const trackLabel = stream.getAudioTracks()[0]?.label || 'Default Mic';
      if (roundedPeak < 0.0005) {
        const msg = `MUTED OR SILENT (${trackLabel} · peak RMS ${roundedPeak}) — Check Windows Sound Settings, headset mute switch, or Fn+Mic-Mute key.`;
        setMicDiag({ status: 'FAILED', detail: msg });
        setErrorBanner(`Microphone Test Failed: ${msg}`);
        return { ok: false, peakRms: roundedPeak, label: trackLabel, reason: 'MUTED_OR_SILENT' };
      }
      if (roundedPeak < 0.003) {
        const msg = `LOW LEVEL (${trackLabel} · peak RMS ${roundedPeak}) — Speak louder or increase mic gain.`;
        setMicDiag({ status: 'WARNING', detail: msg });
        return { ok: true, peakRms: roundedPeak, label: trackLabel, warning: 'LOW_MIC_LEVEL' };
      }
      setMicDiag({
        status: 'PASSED',
        detail: `PASSED (${trackLabel} · peak RMS ${roundedPeak})`,
      });
      return { ok: true, peakRms: roundedPeak, label: trackLabel };
    } catch (err) {
      setMicPermission('denied');
      const msg = err?.message || 'Microphone permission denied or device unavailable.';
      setMicDiag({ status: 'FAILED', detail: `FAILED: ${msg}` });
      setErrorBanner(`Microphone Test Failed: ${msg}`);
      return { ok: false, error: msg };
    } finally {
      setInputEnergy(0);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (tempCtx) {
        try { await Promise.race([tempCtx.close(), new Promise((r) => setTimeout(r, 200))]); } catch { /* ignore */ }
      }
    }
  }, [selectedMicId, refreshDevicesAndPermissions]);

  const startConversationInternal = useCallback(async ({
    overrideMode = null,
    overrideInputSource = null,
    overrideLang = null,
  } = {}) => {
    if (startingLockRef.current || activeSessionIdRef.current) return null;
    startingLockRef.current = true;
    const modeToUse = overrideMode || selectedMode;
    const inputToUse = overrideInputSource || inputSource;
    const langToUse = overrideLang || selectedLang;

    setErrorBanner(null);
    setWorkerState(null);
    setBackendSessionDto(null);
    reportedSpeechEpochsRef.current.clear();
    const freshStats = {
      packetsReceived: 0,
      bytesReceived: 0,
      packetsLost: 0,
      jitterSeconds: 0,
      trackState: 'inactive',
      playbackProgressedSec: 0,
      audioElementCurrentTimeSec: 0,
      firstAudioReceivedAtMs: null,
      peakInputEnergy: 0,
      micFramesActive: 0,
      peakOutputEnergy: 0,
    };
    setWebrtcStats(freshStats);
    latestWebrtcStatsRef.current = freshStats;

    let preOpenedMicTrack = null;

    try {
      const startWallMs = performance.now();
      setConnectionState('INITIALIZING');
      setLastCleanupStatus('ACTIVE');
      const audioCtx = modeToUse !== 'OFFLINE_DETERMINISTIC'
        ? await ensureAudioContext()
        : null;

      // Acquire real microphone BEFORE creating a LiveKit room or reserving any live attempt!
      if (modeToUse !== 'OFFLINE_DETERMINISTIC' && inputToUse === 'microphone') {
        try {
          const baseAudioConstraints = {
            echoCancellation: { ideal: true },
            noiseSuppression: { ideal: true },
            autoGainControl: { ideal: true },
            channelCount: { ideal: 1 },
            sampleRate: { ideal: 16000 },
          };
          const micStream = await withTimeout(
            navigator.mediaDevices.getUserMedia({
              audio: selectedMicId && selectedMicId !== 'default'
                ? { deviceId: { exact: selectedMicId }, ...baseAudioConstraints }
                : baseAudioConstraints,
            }),
            15000,
            'Microphone access',
          );
          setMicPermission('granted');
          preOpenedMicTrack = micStream.getAudioTracks()[0];
          const s = preOpenedMicTrack.getSettings?.() || {};
          setMicTrackSettings({
            sampleRate: s.sampleRate || null,
            channelCount: s.channelCount || 1,
            echoCancellation: s.echoCancellation ?? true,
            noiseSuppression: s.noiseSuppression ?? true,
            autoGainControl: s.autoGainControl ?? true,
          });
        } catch {
          setMicPermission('denied');
          throw new Error('Microphone capture failed or permission was denied. Click "Test Microphone" to allow access, or switch Input Source to Synthetic Audio.');
        }
      }

      const created = await startVoiceLabSession({
        mode: modeToUse,
        language: langToUse,
      });

      activeSessionIdRef.current = created.sessionId;
      setActiveSession(created);

      if (created.mode === 'OFFLINE_DETERMINISTIC') {
        setConnectionState('CONNECTED_OFFLINE');
        setBackendSessionDto({
          sessionId: created.sessionId,
          status: 'ACTIVE',
          mode: created.mode,
          language: created.language,
          recipientVerified: false,
          transcriptTurns: created.transcriptTurns || [],
          finalDecision: null,
        });
        return created;
      }

      const room = new Room({
        adaptiveStream: false,
        dynacast: false,
      });
      roomRef.current = room;

      let remoteAnalyser = null;
      let remoteFallbackGain = null;
      let remoteAudioTrackRef = null;
      let localAnalyser = null;
      let playbackStartWallMs = null;
      let roomConnectedReady = false;
      let trackSubscribedReady = false;
      let clientAudioReadySent = false;

      const maybeSendClientAudioReady = () => {
        if (clientAudioReadySent || !roomConnectedReady || !roomRef.current) return;
        clientAudioReadySent = true;
        const el = remoteAudioElRef.current;
        const readyCue = JSON.stringify({
          type: 'CLIENT_AUDIO_READY',
          audioContextState: audioCtx?.state || 'none',
          audioElementPaused: el ? Boolean(el.paused) : true,
          trackSubscribed: trackSubscribedReady,
        });
        roomRef.current.localParticipant
          .publishData(new TextEncoder().encode(readyCue), {
            reliable: true,
            topic: 'northstar.voice-lab.cue',
          })
          .catch(() => {});
      };

      room.on(RoomEvent.ConnectionStateChanged, (state) => {
        setConnectionState(String(state).toUpperCase());
      });

      room.on(RoomEvent.DataReceived, (payload, _participant, _kind, topic) => {
        if (topic && topic !== 'northstar.voice-lab.state') return;
        try {
          const decoded = JSON.parse(new TextDecoder().decode(payload));
          if (decoded?.type === 'VOICE_LAB_STATE') {
            setWorkerState(decoded);
            if (decoded.lastProviderError?.message) {
              setErrorBanner(`Provider Error (${decoded.lastProviderError.stage || 'VOICE'}): ${decoded.lastProviderError.message}`);
            }
            if (decoded.finalOutcome) {
              fetchVoiceLabSession(created.sessionId)
                .then((dto) => setBackendSessionDto(dto))
                .catch(() => {});
            }
          }
        } catch { /* ignore */ }
      });

      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind !== Track.Kind.Audio) return;
        remoteAudioTrackRef = track;
        trackSubscribedReady = true;
        const el = remoteAudioElRef.current || track.attach();
        if (remoteAudioElRef.current) {
          track.attach(remoteAudioElRef.current);
        }
        el.muted = false;
        el.volume = 1.0;
        el.autoplay = true;
        el.ontimeupdate = () => {
          const ct = Number((el.currentTime || 0).toFixed(2));
          if (ct > 0) {
            if (remoteFallbackGain) {
              remoteFallbackGain.gain.value = 0;
            }
            setWebrtcStats((prev) => ({
              ...prev,
              audioElementCurrentTimeSec: Math.max(prev.audioElementCurrentTimeSec || 0, ct),
              playbackProgressedSec: Math.max(prev.playbackProgressedSec || 0, ct),
            }));
          }
        };
        if (audioCtx && audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
        room.startAudio().catch(() => {});

        if (track.mediaStreamTrack && audioCtx) {
          try {
            const remoteStream = new MediaStream([track.mediaStreamTrack]);
            const sourceNode = audioCtx.createMediaStreamSource(remoteStream);
            remoteAnalyser = audioCtx.createAnalyser();
            remoteAnalyser.fftSize = 512;
            remoteFallbackGain = audioCtx.createGain();
            // Muted while `<audio>` plays normally; automatically promoted to 1.0 if `<audio>` is autoplay-paused!
            remoteFallbackGain.gain.value = 0;
            sourceNode.connect(remoteAnalyser);
            remoteAnalyser.connect(remoteFallbackGain);
            remoteFallbackGain.connect(audioCtx.destination);
          } catch { /* analyser optional */ }
        }

        Promise.resolve(el.play?.())
          .then(() => {
            if (remoteFallbackGain) remoteFallbackGain.gain.value = 0;
            maybeSendClientAudioReady();
          })
          .catch(() => {
            setAutoplayBlocked(true);
            // Audible WebAudio fallback through unlocked AudioContext so greeting is NEVER silent!
            if (remoteFallbackGain && audioCtx?.state === 'running') {
              remoteFallbackGain.gain.value = 1.0;
            }
            maybeSendClientAudioReady();
          });

        setTimeout(() => {
          if (el.paused && remoteFallbackGain && audioCtx?.state === 'running') {
            remoteFallbackGain.gain.value = 1.0;
          }
          maybeSendClientAudioReady();
        }, 180);

        const firstRecvEpochMs = Date.now();
        if (playbackStartWallMs === null) {
          playbackStartWallMs = firstRecvEpochMs;
        }
        setWebrtcStats((prev) => ({
          ...prev,
          trackState: track.mediaStreamTrack?.readyState || 'live',
          firstAudioReceivedAtMs: prev.firstAudioReceivedAtMs ?? firstRecvEpochMs,
        }));
      });

      room.on(RoomEvent.Disconnected, () => {
        setConnectionState('COMPLETED_DISCONNECTED');
        const sid = activeSessionIdRef.current;
        if (sid) {
          fetchVoiceLabSession(sid)
            .then((dto) => setBackendSessionDto(dto))
            .catch(() => {});
        }
      });

      setConnectionState('CONNECTING');
      await withTimeout(room.connect(created.wsUrl, created.participantToken), 15000, 'LiveKit WebRTC connect');
      setLastStartupDurationMs(Math.round(performance.now() - startWallMs));
      await Promise.race([
        room.startAudio().catch(() => { setAutoplayBlocked(true); }),
        new Promise((r) => setTimeout(r, 350)),
      ]);

      let outboundMediaTrack = preOpenedMicTrack;
      preOpenedMicTrack = null; // Ownership transferred to LocalAudioTrack

      if (!outboundMediaTrack) {
        setMicTrackSettings({
          sampleRate: audioCtx?.sampleRate || 48000,
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          synthetic: true,
        });
        const dest = audioCtx.createMediaStreamDestination();
        synthDestRef.current = dest;
        const keepAliveGain = audioCtx.createGain();
        keepAliveGain.gain.value = 0.00001;
        const keepAliveOsc = audioCtx.createOscillator();
        keepAliveOsc.frequency.value = 120;
        keepAliveOsc.connect(keepAliveGain);
        keepAliveGain.connect(dest);
        keepAliveOsc.start();
        outboundMediaTrack = dest.stream.getAudioTracks()[0];
      }

      if (audioCtx) {
        try {
          const localSrc = audioCtx.createMediaStreamSource(new MediaStream([outboundMediaTrack]));
          localAnalyser = audioCtx.createAnalyser();
          localAnalyser.fftSize = 512;
          const localZeroSink = audioCtx.createGain();
          localZeroSink.gain.value = 0;
          localSrc.connect(localAnalyser);
          localAnalyser.connect(localZeroSink);
          localZeroSink.connect(audioCtx.destination);
        } catch { /* optional */ }
      }

      const lkAudioTrack = new LocalAudioTrack(outboundMediaTrack, undefined, true, audioCtx || undefined);
      localTrackRef.current = lkAudioTrack;
      await room.localParticipant.publishTrack(lkAudioTrack, {
        name: 'voice-lab-caller-mic',
        source: Track.Source.Microphone,
      });

      roomConnectedReady = true;
      setConnectionState('CONNECTED');
      if (trackSubscribedReady) {
        maybeSendClientAudioReady();
      } else {
        setTimeout(maybeSendClientAudioReady, 900);
      }

      const timeBuf = new Float32Array(512);
      meterTimerRef.current = setInterval(() => {
        let inRms = 0;
        let outRms = 0;
        if (localAnalyser) {
          localAnalyser.getFloatTimeDomainData(timeBuf);
          let sum = 0;
          for (let i = 0; i < timeBuf.length; i++) sum += timeBuf[i] * timeBuf[i];
          inRms = Math.sqrt(sum / timeBuf.length);
          const roundedIn = Number(inRms.toFixed(4));
          setInputEnergy(roundedIn);
          if (roundedIn > 0.0005) {
            setWebrtcStats((prev) => ({
              ...prev,
              peakInputEnergy: Number(Math.max(prev.peakInputEnergy || 0, roundedIn).toFixed(4)),
              micFramesActive: (prev.micFramesActive || 0) + 1,
            }));
          }
        }
        if (remoteAnalyser) {
          remoteAnalyser.getFloatTimeDomainData(timeBuf);
          let sum = 0;
          for (let i = 0; i < timeBuf.length; i++) sum += timeBuf[i] * timeBuf[i];
          outRms = Math.sqrt(sum / timeBuf.length);
          setOutputEnergy(Number(outRms.toFixed(4)));
        }
        const elTime = Number((remoteAudioElRef.current?.currentTime || 0).toFixed(2));
        if (outRms > 0.005 || elTime > 0) {
          const wallProgressed = playbackStartWallMs !== null
            ? Math.max(0, (Date.now() - playbackStartWallMs) / 1000)
            : 0;
          const progressed = Math.max(elTime, outRms > 0.005 ? wallProgressed : 0);
          setWebrtcStats((prev) => ({
            ...prev,
            audioElementCurrentTimeSec: Math.max(prev.audioElementCurrentTimeSec || 0, elTime),
            playbackProgressedSec: Number(Math.max(prev.playbackProgressedSec || 0, progressed).toFixed(2)),
            peakOutputEnergy: Number(Math.max(prev.peakOutputEnergy, outRms).toFixed(4)),
          }));
        }
      }, 90);

      statsTimerRef.current = setInterval(async () => {
        if (!roomRef.current) return;
        try {
          const statsSource = remoteAudioTrackRef?.receiver ||
            roomRef.current.engine?.pcManager?.subscriber?._pc ||
            roomRef.current.engine?.pcManager?.subscriber?.pc;
          if (!statsSource || typeof statsSource.getStats !== 'function') return;
          const report = await statsSource.getStats();
          let packetsReceived = 0;
          let bytesReceived = 0;
          let packetsLost = 0;
          let jitterSeconds = 0;
          report.forEach((stat) => {
            if (stat.type === 'inbound-rtp' && (stat.kind === 'audio' || stat.mediaType === 'audio')) {
              packetsReceived += stat.packetsReceived || 0;
              bytesReceived += stat.bytesReceived || 0;
              packetsLost += stat.packetsLost || 0;
              jitterSeconds = stat.jitter || jitterSeconds;
            }
          });
          setWebrtcStats((prev) => {
            const next = {
              ...prev,
              packetsReceived: Math.max(prev.packetsReceived, packetsReceived),
              bytesReceived: Math.max(prev.bytesReceived, bytesReceived),
              packetsLost: Math.max(prev.packetsLost, packetsLost),
              jitterSeconds: Number((jitterSeconds || prev.jitterSeconds || 0).toFixed(4)),
            };
            const epoch = roomRef.current ? (workerState?.telemetry?.turnCount || 0) : 0;
            const elNow = remoteAudioElRef.current;
            const elSec = Number((elNow?.currentTime || next.audioElementCurrentTimeSec || 0).toFixed(2));
            const reportKey = next.peakOutputEnergy > 0.005 ? `${epoch}:audible` : `${epoch}:start`;
            if (packetsReceived > 0 && (elSec > 0 || next.peakOutputEnergy > 0.005) && !reportedSpeechEpochsRef.current.has(reportKey)) {
              reportedSpeechEpochsRef.current.add(reportKey);
              const metricCue = JSON.stringify({
                type: 'BROWSER_AUDIO_METRIC',
                turnEpoch: epoch,
                firstReceivedEpochMs: next.firstAudioReceivedAtMs || Date.now(),
                playbackProgressedEpochMs: Date.now(),
                packetsReceived,
                bytesReceived,
                audioEnergy: next.peakOutputEnergy,
                audioElementCurrentTimeSec: elSec,
                audioElementPaused: elNow ? Boolean(elNow.paused) : null,
              });
              roomRef.current.localParticipant
                .publishData(new TextEncoder().encode(metricCue), {
                  reliable: true,
                  topic: 'northstar.voice-lab.cue',
                })
                .catch(() => {});
            }
            return next;
          });
        } catch { /* ignore stats error */ }
      }, 350);

      return created;
    } catch (err) {
      if (preOpenedMicTrack) {
        try { preOpenedMicTrack.stop(); } catch { /* ignore */ }
      }
      const failedSid = activeSessionIdRef.current;
      activeSessionIdRef.current = null;
      await cleanupWebRtcResources();
      if (failedSid) {
        try { await stopVoiceLabSession(failedSid); } catch { /* ignore */ }
      }
      setActiveSession(null);
      setConnectionState('ERROR');
      setErrorBanner(err.message || 'Failed to start Voice Lab conversation.');
      await loadLabStatus();
      return null;
    } finally {
      startingLockRef.current = false;
    }
  }, [selectedMode, selectedLang, inputSource, selectedMicId, ensureAudioContext, cleanupWebRtcResources, loadLabStatus, workerState]);

  const handleStartConversation = useCallback(async () => {
    return startConversationInternal();
  }, [startConversationInternal]);

  // STAGE B — Production Worker + Local LiveKit SFU WebRTC Audio Probe (INR 0.00, Zero Sarvam)
  const handleTestLiveKitAudio = useCallback(async () => {
    if (activeSessionIdRef.current || startingLockRef.current) return { ok: false, error: 'Session busy' };
    setErrorBanner(null);
    setStageBDiag({ status: 'RUNNING', detail: 'Connecting to local LiveKit worker & verifying WebRTC greeting audio…' });
    const started = await startConversationInternal({
      overrideMode: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
      overrideInputSource: 'synthetic',
      overrideLang: selectedLang,
    });
    if (!started) {
      setStageBDiag({ status: 'FAILED', detail: 'FAILED: Could not initialize local LiveKit session.' });
      return { ok: false, error: 'Failed to initialize session' };
    }

    const deadline = Date.now() + 10500;
    let passedStats = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 180));
      const s = latestWebrtcStatsRef.current;
      if (s.trackState === 'live' && s.packetsReceived >= 30 && s.bytesReceived >= 4000 && s.peakOutputEnergy > 0.01 && s.playbackProgressedSec >= 1.0) {
        passedStats = { ...s };
        break;
      }
    }
    await stopAndCleanup();

    if (passedStats) {
      const detail = `PASSED (pkts ${passedStats.packetsReceived}, energy ${passedStats.peakOutputEnergy}, played ${passedStats.playbackProgressedSec}s)`;
      setStageBDiag({ status: 'PASSED', detail });
      return { ok: true, stats: passedStats };
    }
    const last = latestWebrtcStatsRef.current;
    const failMsg = `FAILED (track=${last.trackState}, pkts=${last.packetsReceived}, played=${last.playbackProgressedSec}s)`;
    setStageBDiag({ status: 'FAILED', detail: failMsg });
    setErrorBanner(`LiveKit Audio Test Failed: ${failMsg}. Check that local LiveKit SFU (:7880) and worker (:8081) are running.`);
    return { ok: false, stats: last };
  }, [selectedLang, startConversationInternal, stopAndCleanup]);

  // STAGE C — Standalone Sarvam TTS Synthesis & Browser Playback ("Namaste, main Kaveri Crafts ki AI assistant hoon.")
  const handleTestAiVoice = useCallback(async () => {
    setErrorBanner(null);
    if (!authorizePaidStageC) {
      const msg = 'Check "Authorize INR 0.10 Sarvam TTS Check" first to run the live cloud Stage C voice synthesis test (49 chars · INR 0.098).';
      setStageCDiag({ status: 'IDLE', detail: 'Awaiting explicit INR 0.10 authorization' });
      setErrorBanner(msg);
      return { ok: false, error: msg };
    }
    setStageCDiag({ status: 'RUNNING', detail: 'Synthesizing 49-char Hindi greeting via Sarvam Bulbul v4 Flash…' });
    try {
      await ensureAudioContext();
      const diag = await runVoiceLabTtsDiagnostic({
        mode: 'STAGE_C_SARVAM_WS',
        authorizePaidTts: true,
      });
      const blob = base64ToWavBlob(diag.wavBase64);
      const played = await playWavBlobAndVerifyProgression(blob, 7000);
      const detail = `PASSED (${played.progressedSec}s played · TTFB ${diag.firstFrameLatencyMs}ms · RMS ${diag.peakRms} · INR ${diag.estimatedCostInr})`;
      setStageCDiag({ status: 'PASSED', detail });
      await loadLabStatus();
      return { ok: true, diag, played };
    } catch (err) {
      const msg = err?.message || 'Sarvam TTS diagnostic failed.';
      setStageCDiag({ status: 'FAILED', detail: `FAILED: ${msg}` });
      setErrorBanner(`Sarvam AI Voice Test Failed: ${msg}`);
      await loadLabStatus();
      return { ok: false, error: msg };
    }
  }, [authorizePaidStageC, ensureAudioContext, loadLabStatus]);

  const sendLabUtterance = useCallback(async (overrideText = null, overrideLang = null) => {
    const textToSend = (overrideText ?? utteranceText).trim();
    const langToSend = overrideLang ?? selectedLang;
    if (!textToSend || !activeSession) return;

    if (activeSession.mode === 'OFFLINE_DETERMINISTIC') {
      try {
        const updated = await submitVoiceLabOfflineTurn(activeSession.sessionId, {
          customerUtterance: textToSend,
          language: langToSend,
        });
        setBackendSessionDto(updated);
      } catch (err) {
        setErrorBanner(err.message || 'Offline turn failed');
      }
      return;
    }

    if (!roomRef.current || !audioCtxRef.current || !synthDestRef.current) {
      setErrorBanner('Switch Input Source to Synthetic Voiced WebRTC Track to inject scripted utterances over WebRTC.');
      return;
    }

    const cue = JSON.stringify({
      type: 'QUEUE_UTTERANCE',
      text: textToSend,
      language: langToSend,
      confidence: 0.98,
    });
    await roomRef.current.localParticipant.publishData(new TextEncoder().encode(cue), {
      reliable: true,
      topic: 'northstar.voice-lab.cue',
    });

    const ctx = audioCtxRef.current;
    const now = ctx.currentTime;
    const durationSec = 0.44;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.38, now + 0.03);
    gain.gain.setValueAtTime(0.34, now + durationSec - 0.04);
    gain.gain.linearRampToValueAtTime(0.0001, now + durationSec);
    gain.connect(synthDestRef.current);

    for (const [freq, weight] of [[190, 0.65], [380, 0.25], [570, 0.1]]) {
      const osc = ctx.createOscillator();
      const partialGain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      partialGain.gain.setValueAtTime(weight, now);
      osc.connect(partialGain);
      partialGain.connect(gain);
      osc.start(now);
      osc.stop(now + durationSec + 0.01);
    }
  }, [utteranceText, selectedLang, activeSession]);

  const activeScenario = useMemo(
    () => HUMAN_ACCEPTANCE_SCENARIOS.find((s) => s.id === selectedScenarioId) || HUMAN_ACCEPTANCE_SCENARIOS[0],
    [selectedScenarioId],
  );

  const sanitizedDiagnostics = useMemo(() => {
    const turns = workerState?.transcriptTurns || backendSessionDto?.transcriptTurns || [];
    const transitions = workerState?.dialogueTransitions || [];
    const clarifications = transitions.filter((t) => String(t?.to || '').includes('CLARIF')).length;
    const preGst = Number(workerState?.usage?.cost?.totalEstimatedAttemptInr ?? 0);
    const gstPct = Number(envStatus?.gatewayReadiness?.budgetStatus?.gstRatePct ?? 18);
    const gstInclusive = Number((preGst * (1 + Math.max(0, gstPct) / 100)).toFixed(6));
    const tel = workerState?.telemetry || null;
    const normalizedRatings = Object.fromEntries(
      RATING_FIELDS.map(([k]) => [k, humanRatings[k] === '' ? null : Number(humanRatings[k])]),
    );
    return sanitizeDiagnosticExport({
      exportedAt: new Date().toISOString(),
      campaignId: envStatus?.gatewayReadiness?.budgetStatus?.campaignId || null,
      scenarioId: activeScenario.id,
      scenarioTitle: activeScenario.title,
      sessionId: activeSession?.sessionId || backendSessionDto?.sessionId || null,
      selectedMode,
      connectionState,
      startupDurationMs: lastStartupDurationMs,
      firstGreetingLatencyMs: tel?.greetingTtsFirstFrameMs ?? null,
      sttFinalizationLatencyMs: tel?.sttFinalLatencyMs ?? null,
      intentRecognitionLatencyMs: tel?.intentClassificationMs ?? null,
      ttsFirstAudioLatencyMs: tel?.ttsFirstFrameMs ?? null,
      browserAudibleLatencyMs: tel?.browserPlaybackLatencyMs ?? null,
      bargeInResponseMs: tel?.interruptionStopLatencyMs ?? null,
      totalDurationMs: tel?.totalSessionDurationMs ?? null,
      turnCount: turns.length,
      clarifications,
      repeatedQuestions: workerState?.sessionMemory?.repeatedQuestionCount ?? null,
      recognitionFailures: workerState?.providerStatus?.lastProviderError?.stage?.includes('STT') ? 1 : 0,
      languageSwitchFailures: null,
      finalProposedOutcome: workerState?.finalOutcome?.proposedOutcome || workerState?.recognizedIntent || null,
      backendAuthDecision: workerState?.finalOutcome?.workerResult || backendSessionDto?.finalDecision?.decision || null,
      sttBillableSec: workerState?.usage?.sttAudioSeconds ?? 0,
      ttsBillableChars: workerState?.usage?.ttsBillableCharacters ?? 0,
      estimatedPreGstInr: preGst,
      estimatedGstInclusiveInr: gstInclusive,
      providerErrors: workerState?.lastProviderError ? [workerState.lastProviderError] : [],
      cleanupStatus: lastCleanupStatus,
      rawAudioPersisted: false,
      humanRatings: {
        scale: '1-10 (null = unrated by human)',
        ...normalizedRatings,
        notes: humanRatings.notes || '',
      },
      micPermission,
      micTrackSettings,
      audioEnabled,
      speakerDiag,
      micDiag,
      stageBDiag,
      stageCDiag,
      activeSession,
      webrtcStats,
      workerState,
      backendSessionDto,
      gatewayReadiness: envStatus?.gatewayReadiness || null,
    });
  }, [activeScenario, activeSession, audioEnabled, backendSessionDto, connectionState, envStatus, humanRatings, lastCleanupStatus, lastStartupDurationMs, micDiag, micPermission, micTrackSettings, selectedMode, speakerDiag, stageBDiag, stageCDiag, webrtcStats, workerState]);

  const handleSaveScenarioLog = useCallback(() => {
    const entry = sanitizeDiagnosticExport(sanitizedDiagnostics);
    setSavedScenarioLogs((prev) => {
      const next = [...prev.filter((item) => item.scenarioId !== entry.scenarioId || item.sessionId !== entry.sessionId), entry];
      try { window.localStorage.setItem(CAMPAIGN_LOG_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, [sanitizedDiagnostics]);

  const handleExportAllScenarioLogs = useCallback(() => {
    const payload = {
      exportedAt: new Date().toISOString(),
      campaignId: envStatus?.gatewayReadiness?.budgetStatus?.campaignId || null,
      rawAudioPersisted: false,
      entries: savedScenarioLogs.length > 0 ? savedScenarioLogs : [sanitizedDiagnostics],
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `northstar-phase4d4-acceptance-report-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [envStatus, sanitizedDiagnostics, savedScenarioLogs]);

  useEffect(() => {
    if (!frontendAllowed || typeof window === 'undefined') return;
    if (activeSession || workerState || backendSessionDto) {
      try {
        window.sessionStorage.setItem(SESSION_DIAG_STORAGE_KEY, JSON.stringify(sanitizedDiagnostics));
      } catch { /* ignore storage quota */ }
    }
  }, [frontendAllowed, activeSession, workerState, backendSessionDto, sanitizedDiagnostics]);

  useEffect(() => {
    if (frontendAllowed && typeof window !== 'undefined') {
      window.__NORTHSTAR_VOICE_LAB_DIAGNOSTICS__ = sanitizedDiagnostics;
      window.__NORTHSTAR_VOICE_LAB_ACTIONS__ = {
        start: handleStartConversation,
        stop: stopAndCleanup,
        sendUtterance: sendLabUtterance,
        testSpeaker: handleTestSpeaker,
        testMicrophone: handleTestMicrophone,
        testLiveKitAudio: handleTestLiveKitAudio,
      };
    }
    return () => {
      if (typeof window !== 'undefined') {
        delete window.__NORTHSTAR_VOICE_LAB_DIAGNOSTICS__;
        delete window.__NORTHSTAR_VOICE_LAB_ACTIONS__;
      }
    };
  }, [frontendAllowed, sanitizedDiagnostics, handleStartConversation, stopAndCleanup, sendLabUtterance, handleTestSpeaker, handleTestMicrophone, handleTestLiveKitAudio]);

  const handleDownloadDiagnostics = () => {
    const blob = new Blob([JSON.stringify(sanitizedDiagnostics, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `northstar-voice-lab-diagnostics-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!frontendAllowed) {
    return (
      <div className="min-h-screen bg-[#F9FAFB] flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md text-center space-y-3 shadow-sm">
          <ShieldAlert className="w-8 h-8 text-rose-600 mx-auto" />
          <h1 className="text-lg font-bold text-slate-800">Developer Voice Laboratory Disabled</h1>
          <p className="text-sm text-slate-600">
            This laboratory is restricted to explicitly authorized development environments and is disabled in production builds.
          </p>
        </div>
      </div>
    );
  }

  const displayedTurns = workerState?.transcriptTurns || backendSessionDto?.transcriptTurns || [];
  const currentDialogueState = workerState?.dialogueState || backendSessionDto?.status || 'IDLE';
  const workerInputEnergy = workerState?.workerInputEnergy || workerState?.providerStatus?.sttStats || null;
  const workerFramesReceived = workerInputEnergy?.framesReceived ?? workerInputEnergy?.framesConsumed ?? 0;
  const workerFramesForwarded = workerInputEnergy?.framesForwarded ?? workerInputEnergy?.voicedFrames ?? 0;
  const workerPeakRms = Number(workerInputEnergy?.peakRms ?? 0);
  const workerRecentRms = Number(workerInputEnergy?.recentRms ?? 0);
  const vadSpeechDetected = Boolean(workerState?.vadSpeechDetected ?? workerState?.providerStatus?.vadSpeechDetected ?? false);
  const sttConnStatus = workerState?.sttConnectionStatus || workerState?.providerStatus?.sttConnectionStatus || (activeSession ? 'CONNECTING' : 'IDLE');
  const lastRecognizedTranscript = workerState?.lastRecognizedTranscript || workerState?.latestSttTranscript || null;
  const lastSanitizedProviderError = workerState?.lastProviderError || workerState?.providerStatus?.lastProviderError || null;
  const noMicAudioDetected = Boolean(workerState?.noMicAudioDetected) || (workerFramesReceived >= 40 && workerPeakRms < 0.0003);
  const currentLangDisplay = workerState?.language || backendSessionDto?.language || selectedLang;
  const recognizedIntent = workerState?.recognizedIntent || 'NONE';
  const routingSource = workerState?.routingSource || (selectedMode === 'OFFLINE_DETERMINISTIC' ? 'SPRING_INTENT_POLICY' : 'IDLE');
  const interruptionCount = workerState?.interruptionCount ?? 0;
  const recipientVerifDisplay = workerState?.recipientVerificationStatus ||
    (backendSessionDto?.recipientVerified ? 'BACKEND_VERIFIED' : 'UNVERIFIED');
  const terminationReasonDisplay = workerState?.terminationReason ||
    (backendSessionDto?.status === 'COMPLETED' ? 'OFFLINE_COMPLETED' : 'NONE');
  const selectedModels = workerState?.selectedModels || envStatus?.gatewayReadiness?.configuredLiveModels || null;
  const fixture = envStatus?.syntheticFixture || activeSession?.syntheticFixture || {
    buyerName: 'Rohan Verma',
    merchantName: 'Kaveri Crafts',
    itemSummary: 'Handwoven Cotton Kurta Set',
    totalAmount: '1499.00',
    currency: 'INR',
    paymentMethod: 'COD',
    orderReference: 'ORD-472951',
    deliveryDate: 'Unconfirmed',
    isolationScope: 'SYNTHETIC_IN_MEMORY_ONLY_ZERO_DB_WRITES',
  };
  const usage = workerState?.usage || null;
  const telemetry = workerState?.telemetry || null;
  const compatibilityMatrix = envStatus?.gatewayReadiness?.compatibilityMatrix || [];
  const budgetStatus = envStatus?.gatewayReadiness?.budgetStatus || null;
  const budgetHistory = envStatus?.gatewayReadiness?.budgetHistory || [];
  const exposureEstimate = envStatus?.gatewayReadiness?.exposureEstimate || null;
  const credentialVars = envStatus?.gatewayReadiness?.credentialReadiness?.variables || [];
  const sarvamKeyInfo = credentialVars.find((v) => v.name === 'SARVAM_API_KEY') || null;
  const workerHealthy = envStatus?.gatewayReadiness?.workerHealth?.reachable !== false;
  const lkReachable = envStatus?.gatewayReadiness?.liveKit?.reachable === true;
  const activePreflight = telephonyPreflight || envStatus?.gatewayReadiness?.telephonyPreflight || null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 p-6">
      {/* Offscreen (never display:none) audio output element so Chromium decodes & advances WebRTC audio reliably */}
      <audio
        ref={remoteAudioElRef}
        autoPlay
        playsInline
        aria-hidden="true"
        style={{ position: 'fixed', width: 1, height: 1, opacity: 0, pointerEvents: 'none', left: -9999 }}
      />

      <div className="max-w-5xl mx-auto space-y-5">
        {/* Clean Header & Live Status Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-5 py-4 shadow-sm">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 text-[11px] font-mono font-bold uppercase rounded bg-amber-100 text-amber-800 border border-amber-300">
                DEV VOICE LAB
              </span>
              <span className="px-2 py-0.5 text-[11px] font-mono font-bold uppercase rounded bg-rose-100 text-rose-800 border border-rose-300">
                TELEPHONY — DISABLED
              </span>
              <span className="px-2 py-0.5 text-[11px] font-mono rounded bg-slate-100 text-slate-700">
                SARVAM_API_KEY: <strong>{sarvamKeyInfo?.valid ? 'VALID' : (sarvamKeyInfo?.placeholderDetected ? 'PLACEHOLDER' : 'MISSING')}</strong>
              </span>
              <span className="px-2 py-0.5 text-[11px] font-mono rounded bg-slate-100 text-slate-700">
                Profile: <strong data-testid="provider-profile-badge">{selectedModels?.profile || 'SARVAM_ONLY'}</strong> · OpenAI: <strong>DISABLED</strong>
              </span>
              <span className="px-2 py-0.5 text-[11px] font-mono rounded bg-slate-100 text-slate-700">
                Spend: <strong data-testid="spend-cap-inr">INR {Number(budgetStatus?.committedSpendInr ?? 0).toFixed(2)} / {budgetStatus?.limits?.cumulativeSpendingLimitInr ?? 0}</strong> · Remaining: <strong data-testid="remaining-budget-inr">INR {Number(budgetStatus?.remainingBudgetInr ?? Math.max(0, (budgetStatus?.limits?.cumulativeSpendingLimitInr ?? 0) - (budgetStatus?.cumulativeExposureInr ?? 0))).toFixed(2)}</strong> · Attempts Left: <strong data-testid="attempts-used-badge">{Math.max(0, (budgetStatus?.limits?.maxAuthorizedAttempts ?? 1) - (budgetStatus?.totalAttemptsUsed ?? 0))}/{budgetStatus?.limits?.maxAuthorizedAttempts ?? 1}</strong>
              </span>
              {budgetStatus?.campaignId && (
                <span className="px-2 py-0.5 text-[11px] font-mono rounded bg-indigo-50 text-indigo-800 border border-indigo-200" data-testid="campaign-id-badge">
                  Campaign: <strong>{budgetStatus.campaignId}</strong>
                </span>
              )}
            </div>
            <h1 className="text-xl font-bold text-slate-900 mt-1.5">NORTHSTAR Voice Testing Laboratory</h1>
            <p className="text-xs text-slate-500" data-testid="selected-models">
              Models: <strong>{selectedModels ? `${selectedModels.sttModel} (${selectedModels.sttMode}) · ${selectedModels.ttsModel} (${selectedModels.ttsSpeaker}) · LLM:${selectedModels.llmEnabled ? selectedModels.llmModel : 'DISABLED'}` : 'default'}</strong>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadLabStatus}
              disabled={loadingStatus}
              data-testid="refresh-status-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} /> Refresh Status
            </button>
            <Link
              to="/app/calling"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Calling Console
            </Link>
          </div>
        </div>

        {/* Clear Actionable Error Banner */}
        {errorBanner && (
          <div
            role="alert"
            data-testid="voice-lab-error"
            className="bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-xs font-medium flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-[11px] font-bold text-rose-700 hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {(!lkReachable || !workerHealthy) && !loadingStatus && (
          <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-xl text-xs">
            <strong>Local Runtime Warning:</strong>{' '}
            {!lkReachable ? 'LiveKit SFU (:7880) is unreachable. ' : ''}
            {!workerHealthy ? 'LiveKit Worker (:8081) is unreachable or stopped. ' : ''}
            Click Refresh Status after starting local services.
          </div>
        )}

        {selectedMode === 'LIVE_PROVIDER_WEBRTC' &&
          budgetStatus &&
          (budgetStatus.totalAttemptsUsed ?? 0) >= (budgetStatus.limits?.maxAuthorizedAttempts ?? 1) && (
          <div
            data-testid="attempt-limit-banner"
            className="bg-amber-50 border border-amber-300 text-amber-900 px-4 py-3 rounded-xl text-xs"
          >
            <strong>Live Attempt Allowance Used ({budgetStatus.totalAttemptsUsed}/{budgetStatus.limits.maxAuthorizedAttempts} · INR {Number(budgetStatus.committedSpendInr || 0).toFixed(2)} / INR {budgetStatus.limits.cumulativeSpendingLimitInr} spent):</strong>{' '}
            Free audio checks (<strong>Test Speaker</strong>, <strong>Test Microphone</strong>, <strong>Test LiveKit Audio</strong>) remain available now. To authorize another live microphone call within your INR {budgetStatus.limits.cumulativeSpendingLimitInr} cap, increase <code>LIVE_BUDGET_MAX_ATTEMPTS</code> in <code>voice-service/.env</code>.
          </div>
        )}

        {/* SIMPLIFIED DEFAULT VIEW: Connection, Step-by-Step Audio Tests, Conversation Controls & Live Transcript */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">Connection Status</span>
                <span className="text-base font-mono font-bold text-slate-900" data-testid="connection-status">
                  {connectionState}
                </span>
              </div>
              <div className="text-right">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">Dialogue State</span>
                <span className="text-sm font-mono font-bold text-indigo-700" data-testid="dialogue-state">
                  {currentDialogueState}
                </span>
              </div>
            </div>

            {/* Step 1: Isolated Pre-Flight Audio Checks (Speaker -> Mic -> LiveKit -> Sarvam AI Voice) */}
            <div className="space-y-2.5">
              <div className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                Step 1 — Verify Audio Pipeline (Before Starting Call)
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={Boolean(activeSession) || speakerDiag.status === 'RUNNING'}
                  onClick={handleTestSpeaker}
                  data-testid="test-speaker-btn"
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 text-left"
                >
                  <div className="flex items-center justify-between">
                    <span><Volume2 className="w-3.5 h-3.5 inline mr-1.5 text-indigo-600" />Test Speaker</span>
                    <span className="text-[10px] font-mono text-emerald-700">FREE</span>
                  </div>
                  {speakerDiag.detail && (
                    <div className={`text-[10px] font-mono mt-1 truncate ${speakerDiag.status === 'PASSED' ? 'text-emerald-700' : speakerDiag.status === 'FAILED' ? 'text-rose-700' : 'text-slate-500'}`} data-testid="speaker-diag-result">
                      {speakerDiag.detail}
                    </div>
                  )}
                </button>

                <button
                  type="button"
                  disabled={Boolean(activeSession) || micDiag.status === 'RUNNING'}
                  onClick={handleTestMicrophone}
                  data-testid="test-microphone-btn"
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 text-left"
                >
                  <div className="flex items-center justify-between">
                    <span><Mic className="w-3.5 h-3.5 inline mr-1.5 text-emerald-600" />Test Microphone</span>
                    <span className="text-[10px] font-mono text-slate-600" data-testid="mic-permission-status">{micPermission}</span>
                  </div>
                  {micDiag.detail && (
                    <div className={`text-[10px] font-mono mt-1 break-words ${micDiag.status === 'PASSED' ? 'text-emerald-700' : micDiag.status === 'WARNING' ? 'text-amber-700' : micDiag.status === 'FAILED' ? 'text-rose-700' : 'text-slate-500'}`} data-testid="mic-diag-result">
                      {micDiag.detail}
                    </div>
                  )}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={Boolean(activeSession) || stageBDiag.status === 'RUNNING'}
                  onClick={handleTestLiveKitAudio}
                  data-testid="test-livekit-audio-btn"
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 text-left"
                >
                  <div className="flex items-center justify-between">
                    <span><Radio className="w-3.5 h-3.5 inline mr-1.5 text-indigo-600" />Test LiveKit Audio</span>
                    <span className="text-[10px] font-mono text-emerald-700">FREE</span>
                  </div>
                  {stageBDiag.detail && (
                    <div className={`text-[10px] font-mono mt-1 truncate ${stageBDiag.status === 'PASSED' ? 'text-emerald-700' : stageBDiag.status === 'FAILED' ? 'text-rose-700' : 'text-slate-500'}`} data-testid="stage-b-diag-result">
                      {stageBDiag.detail}
                    </div>
                  )}
                </button>

                <div className="p-2 rounded-lg border border-indigo-200 bg-indigo-50/40 space-y-1.5">
                  <button
                    type="button"
                    disabled={Boolean(activeSession) || stageCDiag.status === 'RUNNING' || Boolean(budgetStatus?.diagnosticsBlockedForCampaign)}
                    onClick={handleTestAiVoice}
                    data-testid="test-ai-voice-btn"
                    className="w-full px-2.5 py-1.5 rounded-md bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-50 flex items-center justify-between"
                  >
                    <span><Sparkles className="w-3.5 h-3.5 inline mr-1" />Test AI Voice</span>
                    <span className="text-[10px] font-mono bg-indigo-800/60 px-1.5 py-0.5 rounded">
                      {budgetStatus?.diagnosticsBlockedForCampaign ? 'LOCKED' : 'Est. INR 0.10'}
                    </span>
                  </button>
                  {budgetStatus?.diagnosticsBlockedForCampaign ? (
                    <div className="text-[10px] text-indigo-900">
                      Reserved exclusively for the 5 manual human acceptance conversations.
                    </div>
                  ) : (
                    <label className="flex items-center gap-1.5 text-[10px] text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={authorizePaidStageC}
                        onChange={(e) => setAuthorizePaidStageC(e.target.checked)}
                        data-testid="authorize-paid-tts-checkbox"
                      />
                      <span>Authorize ~INR 0.10 Sarvam TTS (49 chars)</span>
                    </label>
                  )}
                  {stageCDiag.detail && (
                    <div className={`text-[10px] font-mono truncate ${stageCDiag.status === 'PASSED' ? 'text-emerald-700' : stageCDiag.status === 'FAILED' ? 'text-rose-700' : 'text-slate-600'}`} data-testid="stage-c-diag-result">
                      {stageCDiag.detail}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Step 1B: Phase 4D.4 Five Manual Human Acceptance Scenarios (No transcript injection) */}
            <div className="border-t border-slate-100 pt-3 space-y-2" data-testid="scenario-selector">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">Acceptance Scenario</span>
                <span className="text-[10px] font-mono text-slate-500">{activeScenario.languageHint}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {HUMAN_ACCEPTANCE_SCENARIOS.map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    disabled={Boolean(activeSession)}
                    onClick={() => setSelectedScenarioId(sc.id)}
                    data-testid={`scenario-btn-${sc.id}`}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition ${
                      selectedScenarioId === sc.id
                        ? 'bg-indigo-600 text-white border-indigo-700'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    } disabled:opacity-50`}
                  >
                    {sc.shortLabel}
                  </button>
                ))}
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-[11px] space-y-1">
                <div className="font-bold text-slate-900">{activeScenario.title}</div>
                <ul className="list-disc list-inside text-slate-600 space-y-0.5">
                  {activeScenario.steps.map((s) => <li key={s}>{s}</li>)}
                </ul>
                <div className="text-emerald-800 pt-0.5"><strong>Expected:</strong> {activeScenario.expected}</div>
              </div>
            </div>

            {/* Step 2: Conversation Controls */}
            <div className="border-t border-slate-100 pt-3 space-y-3">
              <div className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                Step 2 — Conversation Controls
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Mode</label>
                  <select
                    value={selectedMode}
                    disabled={Boolean(activeSession)}
                    onChange={(e) => setSelectedMode(e.target.value)}
                    data-testid="mode-select"
                    className="w-full border border-slate-300 rounded-lg px-2 py-1.5 bg-white text-xs"
                  >
                    {MODE_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id} disabled={m.disabled}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Language</label>
                  <select
                    value={selectedLang}
                    disabled={Boolean(activeSession)}
                    onChange={(e) => setSelectedLang(e.target.value)}
                    data-testid="language-select"
                    className="w-full border border-slate-300 rounded-lg px-2 py-1.5 bg-white text-xs"
                  >
                    <option value="hi-IN">Hindi / Hinglish (hi-IN · codemix)</option>
                    <option value="en-IN">English (en-IN)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Input Source</label>
                  <select
                    value={inputSource}
                    disabled={Boolean(activeSession)}
                    onChange={(e) => setInputSource(e.target.value)}
                    data-testid="input-source-select"
                    className="w-full border border-slate-300 rounded-lg px-2 py-1.5 bg-white text-xs"
                  >
                    <option value="microphone">Real Browser Microphone</option>
                    <option value="synthetic">Synthetic Voiced WebRTC Track</option>
                  </select>
                </div>
              </div>

              {micDevices.length > 0 && inputSource === 'microphone' && (
                <div className="text-xs">
                  <label className="block font-semibold text-slate-600 mb-1">Microphone Device</label>
                  <select
                    value={selectedMicId}
                    disabled={Boolean(activeSession)}
                    onChange={(e) => setSelectedMicId(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2 py-1.5 bg-white text-xs"
                  >
                    <option value="default">System Default Microphone</option>
                    {micDevices.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Microphone ${idx + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-1">
                {autoplayBlocked && (
                  <button
                    type="button"
                    onClick={ensureAudioContext}
                    data-testid="autoplay-recovery-btn"
                    className="px-3 py-2.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700"
                  >
                    Resume Browser Audio
                  </button>
                )}
                <button
                  type="button"
                  disabled={Boolean(activeSession) || loadingStatus}
                  onClick={handleStartConversation}
                  data-testid="start-conversation-btn"
                  className="flex-1 px-4 py-2.5 rounded-lg bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Play className="w-4 h-4 inline mr-1.5" /> Start Conversation
                </button>
                <button
                  type="button"
                  disabled={!activeSession && connectionState !== 'INITIALIZING'}
                  onClick={stopAndCleanup}
                  data-testid="stop-cleanup-btn"
                  className="px-4 py-2.5 rounded-lg bg-rose-600 text-white text-sm font-bold hover:bg-rose-700 disabled:opacity-40"
                >
                  <Square className="w-4 h-4 inline mr-1.5" /> Stop Conversation
                </button>
                {['INITIALIZING', 'CONNECTING', 'STOPPING'].includes(connectionState) && (
                  <button
                    type="button"
                    onClick={forceResetStuckUi}
                    data-testid="force-reset-btn"
                    className="px-3 py-2.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-xs font-bold hover:bg-amber-100"
                  >
                    Force Reset UI
                  </button>
                )}
              </div>

              {/* Live Input/Output Audio Activity Bars */}
              <div className="grid grid-cols-2 gap-3 pt-2 text-[11px] font-mono">
                <div>
                  <div className="flex justify-between">
                    <span>Mic Level</span>
                    <span data-testid="input-audio-energy">{inputEnergy}</span>
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded overflow-hidden mt-1">
                    <div className="h-full bg-emerald-500 transition-all" style={{ width: `${Math.min(100, inputEnergy * 240)}%` }} />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between">
                    <span>Speaker Level</span>
                    <span data-testid="output-audio-energy">{outputEnergy}</span>
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded overflow-hidden mt-1">
                    <div className="h-full bg-indigo-500 transition-all" style={{ width: `${Math.min(100, outputEnergy * 240)}%` }} />
                  </div>
                </div>
              </div>

              {/* Phase 4D.4-R1 Live Inbound Audio Diagnostics (Always Visible) */}
              <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50 space-y-2 text-[11px]" data-testid="live-inbound-diagnostics">
                <div className="flex items-center justify-between">
                  <span className="font-bold uppercase tracking-wider text-slate-700 text-[10px]">
                    Live Inbound Audio Diagnostics
                  </span>
                  <span className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                    sttConnStatus === 'CONNECTED' || sttConnStatus === 'SIMULATED'
                      ? 'bg-emerald-100 text-emerald-800'
                      : sttConnStatus === 'ERROR'
                        ? 'bg-rose-100 text-rose-800'
                        : 'bg-slate-200 text-slate-700'
                  }`} data-testid="diag-stt-status">
                    STT: {sttConnStatus}
                  </span>
                </div>

                {noMicAudioDetected && (
                  <div className="bg-rose-50 border border-rose-300 text-rose-900 rounded px-2.5 py-1.5 text-[11px]" data-testid="no-mic-audio-warning">
                    <strong>NO MICROPHONE AUDIO REACHING WORKER</strong> (peak RMS {workerPeakRms} across {workerFramesReceived} frames).
                    Check Windows Sound Settings, headset mute switch, or laptop Fn+Mic-Mute key.
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 font-mono text-[10px]">
                  <div className="bg-white border border-slate-200 rounded px-2 py-1">
                    <span className="block font-sans text-slate-500">Microphone Energy</span>
                    <strong data-testid="diag-mic-energy">{inputEnergy} (pk {webrtcStats.peakInputEnergy ?? 0})</strong>
                  </div>
                  <div className="bg-white border border-slate-200 rounded px-2 py-1">
                    <span className="block font-sans text-slate-500">Worker Input Energy</span>
                    <strong data-testid="diag-worker-energy">{workerRecentRms} (pk {workerPeakRms} · {workerFramesForwarded}/{workerFramesReceived} fwd)</strong>
                  </div>
                  <div className="bg-white border border-slate-200 rounded px-2 py-1">
                    <span className="block font-sans text-slate-500">VAD Speech Detected</span>
                    <strong data-testid="diag-vad-detected" className={vadSpeechDetected ? 'text-emerald-700' : 'text-slate-700'}>
                      {vadSpeechDetected ? 'YES (SPEAKING)' : 'NO'}
                    </strong>
                  </div>
                  <div className="bg-white border border-slate-200 rounded px-2 py-1">
                    <span className="block font-sans text-slate-500">STT Connection</span>
                    <strong data-testid="diag-stt-connection">{sttConnStatus}</strong>
                  </div>
                  <div className="bg-white border border-slate-200 rounded px-2 py-1">
                    <span className="block font-sans text-slate-500">Dialogue State</span>
                    <strong data-testid="diag-dialogue-state">{currentDialogueState}</strong>
                  </div>
                  <div className="bg-white border border-slate-200 rounded px-2 py-1">
                    <span className="block font-sans text-slate-500">Last Provider Error</span>
                    <strong data-testid="diag-provider-error" className={lastSanitizedProviderError ? 'text-rose-700 break-words' : 'text-emerald-700'}>
                      {lastSanitizedProviderError ? `${lastSanitizedProviderError.stage}: ${lastSanitizedProviderError.message}` : 'None'}
                    </strong>
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded px-2 py-1 font-mono text-[10px]">
                  <span className="font-sans text-slate-500 mr-1.5">Last Recognized Transcript:</span>
                  <strong data-testid="diag-last-transcript">
                    {lastRecognizedTranscript?.text
                      ? `${lastRecognizedTranscript.text} (${lastRecognizedTranscript.isFinal === false ? 'interim' : 'final'})`
                      : '—'}
                  </strong>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Synthetic Test Order Reference + Current Transcript */}
          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex flex-col justify-between space-y-4">
            <div className="bg-indigo-50/50 border border-indigo-200 rounded-lg p-3 text-xs space-y-1.5" data-testid="synthetic-fixture-card">
              <div className="flex items-center justify-between">
                <span className="font-bold text-indigo-900 uppercase tracking-wider">Synthetic Test Order (Say Name + Order Ref)</span>
                <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-emerald-100 text-emerald-800">
                  ZERO_DB_WRITES
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                <div><span className="text-slate-500 block text-[10px] font-sans">Customer</span><strong>{fixture.buyerName}</strong></div>
                <div><span className="text-slate-500 block text-[10px] font-sans">Order Ref</span><strong className="text-indigo-700">{fixture.orderReference}</strong></div>
                <div><span className="text-slate-500 block text-[10px] font-sans">Amount</span><strong>{fixture.currency} {fixture.totalAmount} ({fixture.paymentMethod})</strong></div>
              </div>
              <div className="text-[11px] text-slate-600">
                Merchant: <strong>{fixture.merchantName}</strong> · Item: <strong>{fixture.itemSummary}</strong>
              </div>
            </div>

            <div className="flex-1 flex flex-col space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-900 uppercase tracking-wider">Current Transcript</span>
                <span className="font-mono text-[11px] text-slate-500">
                  Verified: <strong data-testid="recipient-verification-status">{recipientVerifDisplay}</strong> · Outcome: <strong data-testid="backend-decision">{workerState?.finalOutcome?.workerResult || backendSessionDto?.finalDecision?.decision || 'PENDING'}</strong>
                </span>
              </div>

              <div className="border border-slate-200 rounded-lg p-3 h-72 overflow-y-auto space-y-2 bg-slate-50/50" data-testid="synthetic-transcript">
                {displayedTurns.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">
                    {activeSession
                      ? 'Connected — waiting for greeting / speech turns…'
                      : 'Click "Test Speaker" to confirm audio output, then click "Start Conversation".'}
                  </p>
                ) : (
                  displayedTurns.map((t) => (
                    <div
                      key={t.turnIndex}
                      className={`p-2.5 rounded-lg text-xs ${
                        t.role === 'AGENT'
                          ? 'bg-indigo-50 border border-indigo-100 text-slate-800'
                          : 'bg-emerald-50 border border-emerald-100 text-slate-900 ml-4'
                      }`}
                    >
                      <div className="flex justify-between text-[10px] font-mono text-slate-500 mb-0.5">
                        <span>#{t.turnIndex} {t.role}</span>
                        <span>{t.language}</span>
                      </div>
                      <div>{t.text}</div>
                    </div>
                  ))
                )}
              </div>

              {/* Compact Phase 4D.2A Conversation Memory & Cache Telemetry */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-mono text-slate-600"
                data-testid="session-memory-telemetry"
              >
                <span>
                  Memory: <strong>{workerState?.sessionMemory?.answeredQuestionKinds?.length ?? 0}</strong> Q&amp;A · Holds: <strong>{workerState?.sessionMemory?.holdCount ?? 0}</strong> · Silence: <strong>{workerState?.sessionMemory?.silenceChecksIssued ?? 0}</strong>
                </span>
                <span data-testid="phrase-cache-telemetry">
                  Cache Hits/Miss: <strong>{telemetry?.phraseCache?.hits ?? 0}/{telemetry?.phraseCache?.misses ?? 0}</strong> · PII Blocked: <strong>{telemetry?.phraseCache?.blockedDynamic ?? 0}</strong>
                </span>
              </div>

              {/* Human Tester 1-10 Ratings (Starts blank — zero fabricated values) */}
              <div className="border border-slate-200 rounded-lg p-3 bg-white space-y-2" data-testid="human-rating-panel">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-800">
                    Human Evaluation (1–10 · Unrated Until You Enter Scores)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleSaveScenarioLog}
                      data-testid="save-scenario-log-btn"
                      className="px-2 py-1 rounded border border-indigo-200 bg-indigo-50 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100"
                    >
                      Save Scenario ({savedScenarioLogs.length}/5)
                    </button>
                    <button
                      type="button"
                      onClick={handleExportAllScenarioLogs}
                      data-testid="export-campaign-report-btn"
                      className="px-2 py-1 rounded border border-slate-300 bg-slate-50 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      Export Campaign JSON
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                  {RATING_FIELDS.map(([key, label]) => (
                    <label key={key} className="flex items-center justify-between gap-1 bg-slate-50 border border-slate-200 rounded px-2 py-1">
                      <span className="text-slate-600 truncate">{label}</span>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        placeholder="—"
                        value={humanRatings[key]}
                        onChange={(e) => setHumanRatings((prev) => ({ ...prev, [key]: e.target.value }))}
                        className="w-11 text-right font-mono bg-white border border-slate-300 rounded px-1 py-0.5 text-[11px]"
                      />
                    </label>
                  ))}
                </div>
                <input
                  type="text"
                  placeholder="Optional human observations for this scenario (no raw audio persisted)…"
                  value={humanRatings.notes}
                  onChange={(e) => setHumanRatings((prev) => ({ ...prev, notes: e.target.value }))}
                  className="w-full border border-slate-200 rounded px-2 py-1 text-[11px]"
                />
              </div>
            </div>
          </div>
        </div>

        {/* COLLAPSIBLE READ-ONLY TELEPHONY & LIVEKIT CLOUD + VOBIZ PREFLIGHT READINESS PANEL */}
        <div
          className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden"
          data-testid="telephony-readiness-panel"
        >
          <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setShowTelephonyPreflight((v) => !v)}
              data-testid="telephony-preflight-toggle"
              className="flex items-center gap-2 text-left hover:opacity-80 transition"
            >
              {showTelephonyPreflight ? (
                <ChevronDown className="w-4 h-4 text-slate-500" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-500" />
              )}
              <span className="text-xs font-bold uppercase tracking-wider text-slate-900">
                Cloud Telephony &amp; Vobiz Preflight (Read-Only · Zero Calls)
              </span>
              <span
                data-testid="telephony-preflight-status"
                className={`px-2 py-0.5 text-[11px] font-mono font-bold rounded border ${
                  activePreflight?.overallStatus === 'READY_FOR_AUTHORIZED_PILOT'
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                    : activePreflight?.overallStatus === 'BLOCKED'
                      ? 'bg-rose-100 text-rose-800 border-rose-300'
                      : 'bg-amber-100 text-amber-800 border-amber-300'
                }`}
              >
                {activePreflight?.overallStatus || 'UNCHECKED'}
              </span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={runningCloudPreflight}
                onClick={() => handleRunTelephonyPreflight(false)}
                data-testid="validate-pilot-config-btn"
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Validate Local Config
              </button>
              <button
                type="button"
                disabled={runningCloudPreflight}
                onClick={() => handleRunTelephonyPreflight(true)}
                data-testid="run-cloud-preflight-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${runningCloudPreflight ? 'animate-spin' : ''}`} />
                Run LiveKit Cloud Preflight
              </button>
            </div>
          </div>

          <div className={showTelephonyPreflight ? 'px-5 pb-5 pt-3 border-t border-slate-100 space-y-3.5' : 'hidden'}>
            <p className="text-[11px] text-slate-500">
              Inspects isolated <code>%LOCALAPPDATA%\Northstar\voice-pilot.env</code> without affecting local Browser Voice Lab (<code>ws://127.0.0.1:7880</code>) or placing PSTN calls.
              <strong> Supervised pilot lock:</strong> live origination is hard-disabled (<code>SANDBOX · DRY_RUN</code>), canonical order mutations are prevented, and <code>SARVAM_ONLY</code> Blind V5 accuracy is <strong>76.43%</strong> (5 false confirmations, 5 missed opt-outs).
            </p>
            <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-[11px] text-slate-700" data-testid="pilot-operator-workflow">
              <strong>Operator Workflow (6 steps):</strong>{' '}
              1. Check readiness → 2. Explicitly authorize (offline CLI) → 3. Start 1 call → 4. Monitor → 5. End call / Emergency Stop → 6. Inspect diagnostics.
            </div>
            {activePreflight && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[11px] font-mono">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Backend</span>
                  <strong data-testid="preflight-backend-status">{envStatus ? 'UP' : 'UNAVAILABLE'}</strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Gateway (:3104)</span>
                  <strong data-testid="preflight-gateway-status">
                    {envStatus?.gatewayReadiness ? (activePreflight.pilotAuthorization?.safeRuntimePosturePreserved ? 'UP · DRY_RUN' : 'UP · CHECK') : 'OFFLINE'}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Sarvam Key</span>
                  <strong data-testid="preflight-sarvam-status">
                    {activePreflight.pilotAuthorization?.sarvamApiKeyReady || sarvamKeyInfo?.valid ? 'CONFIGURED' : 'MISSING'}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Emergency Stop</span>
                  <strong data-testid="preflight-emergency-stop">
                    {activePreflight.ledgers?.pilotBudgetLedger?.emergencyShutdown ? 'HALTED_ACTIVE' : 'ARMED_READY'}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">LiveKit Cloud</span>
                  <strong data-testid="preflight-cloud-auth">
                    {activePreflight.liveKitCloud?.authenticated
                      ? 'AUTHENTICATED'
                      : activePreflight.liveKitCloud?.urlStructureValid
                        ? 'URL_VALID_OFFLINE'
                        : 'NOT_CONFIGURED'}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Voice Worker (:8081)</span>
                  <strong data-testid="preflight-worker-status">
                    {activePreflight.workerReadiness?.status || (workerHealthy ? 'UP' : 'DOWN')}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Vobiz SIP &amp; Auth</span>
                  <strong data-testid="preflight-vobiz-domain">
                    {activePreflight.sipTrunk?.sipDomainMatchesVobiz
                      ? (activePreflight.sipTrunk?.authUsernamePresent ? 'DOMAIN+USER_OK' : 'DOMAIN_OK_NO_USER')
                      : 'UNVERIFIED'}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Vobiz KYC / Trial</span>
                  <strong data-testid="preflight-vobiz-eligibility">
                    {activePreflight.vobizAccountEligibility?.kycStatus || 'UNVERIFIED'} / {activePreflight.vobizAccountEligibility?.trialOutboundEligible || 'UNVERIFIED'}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Caller ID (Masked)</span>
                  <strong data-testid="preflight-caller-id">
                    {activePreflight.sipTrunk?.maskedConfiguredCallerId || 'MISSING'}
                    {activePreflight.sipTrunk?.callerIdAssociatedOnTrunk ? ' (ON_TRUNK)' : ''}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Masked Destination</span>
                  <strong data-testid="preflight-masked-destination">
                    {activePreflight.pilotAuthorization?.maskedAllowlistedNumber || 'UNCONFIGURED'}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Remaining Attempts</span>
                  <strong data-testid="preflight-remaining-attempts">
                    {Math.max(0, (activePreflight.ledgers?.pilotBudgetLedger?.maxAuthorizedAttempts ?? 1) - (activePreflight.ledgers?.pilotBudgetLedger?.consumedAttempts ?? 0))}/{activePreflight.ledgers?.pilotBudgetLedger?.maxAuthorizedAttempts ?? 1}
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] font-sans text-slate-500">Pilot Budget Cap</span>
                  <strong data-testid="preflight-pilot-budget">
                    INR {activePreflight.ledgers?.pilotBudgetLedger?.configuredSpendingLimitInr ?? 0} ({activePreflight.telephonyMediaStatus || 'MEDIA_UNVERIFIED'})
                  </strong>
                </div>
              </div>

              {activePreflight.blockers?.length > 0 && (
                <div className="bg-rose-50/70 border border-rose-200 rounded-lg px-3 py-2 text-[11px] space-y-0.5" data-testid="preflight-blockers-list">
                  <div className="font-bold text-rose-900">Remaining Blockers ({activePreflight.blockers.length}):</div>
                  {activePreflight.blockers.map((b) => (
                    <div key={b.code} className="text-rose-800 font-mono">
                      • <strong>{b.code}</strong>: <span className="font-sans">{b.message}</span>
                    </div>
                  ))}
                </div>
              )}

              {activePreflight.warnings?.length > 0 && (
                <div className="bg-amber-50/70 border border-amber-200 rounded-lg px-3 py-2 text-[11px] space-y-0.5" data-testid="preflight-warnings-list">
                  <div className="font-bold text-amber-900">Routing &amp; Eligibility Advisories:</div>
                  {activePreflight.warnings.map((w) => (
                    <div key={w.code} className="text-amber-900 font-mono">
                      • <strong>{w.code}</strong>: <span className="font-sans">{w.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          </div>
        </div>

        {/* COLLAPSIBLE ADVANCED DIAGNOSTICS SECTION (Preserves All Detailed Telemetry, Credentials, Matrices & Utterance Injector) */}
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            data-testid="advanced-diagnostics-toggle"
            className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-slate-50 transition"
          >
            <div className="flex items-center gap-2">
              {showAdvanced ? <ChevronDown className="w-4 h-4 text-slate-600" /> : <ChevronRight className="w-4 h-4 text-slate-600" />}
              <span className="text-xs font-bold uppercase tracking-wider text-slate-800">
                Advanced Diagnostics (WebRTC RTP Stats, Latency, Budget Ledger, Credentials & Synthetic Cues)
              </span>
            </div>
            {restoredDiagnostics && !activeSession && (
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-600" data-testid="restored-diagnostics-badge">
                Last run preserved ({restoredDiagnostics.workerState?.terminationReason || restoredDiagnostics.connectionState})
              </span>
            )}
          </button>

          <div className={showAdvanced ? 'p-5 border-t border-slate-200 space-y-5' : 'hidden'} data-testid="advanced-diagnostics-panel">
            {/* Radio mode selector preserved for compatibility + Export button */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div className="flex flex-wrap gap-2 text-xs">
                {MODE_OPTIONS.map((m) => (
                  <label key={m.id} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 bg-slate-50 cursor-pointer">
                    <input
                      type="radio"
                      name="voiceLabMode"
                      value={m.id}
                      disabled={m.disabled || Boolean(activeSession)}
                      checked={selectedMode === m.id}
                      onChange={() => setSelectedMode(m.id)}
                    />
                    <span className="font-mono text-[11px]">{m.id}</span>
                  </label>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={ensureAudioContext}
                  data-testid="enable-audio-btn"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 inline mr-1" />
                  {audioEnabled ? 'Audio Context Active' : 'Enable Audio Context'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadDiagnostics}
                  data-testid="export-diagnostics-btn"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                >
                  <Download className="w-3.5 h-3.5" /> Export Sanitized Diagnostics
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* WebRTC RTP & Latency */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1 font-mono">
                <div className="font-sans font-bold text-slate-700 mb-1 flex items-center gap-1">
                  <Radio className="w-3.5 h-3.5 text-indigo-600" /> WebRTC RTP & Playout Telemetry
                </div>
                <div>packetsReceived: <strong data-testid="rtp-packets-received">{webrtcStats.packetsReceived}</strong> · bytes: <strong data-testid="rtp-bytes-received">{webrtcStats.bytesReceived}</strong></div>
                <div>packetsLost: <strong>{webrtcStats.packetsLost}</strong> · track: <strong>{webrtcStats.trackState}</strong></div>
                <div>peakIn/OutEnergy: <strong data-testid="rtp-peak-energy">{webrtcStats.peakInputEnergy ?? 0} / {webrtcStats.peakOutputEnergy}</strong></div>
                <div>audioElCurrentTime: <strong data-testid="audio-el-current-time">{webrtcStats.audioElementCurrentTimeSec ?? 0}s</strong> · playProgressed: <strong>{webrtcStats.playbackProgressedSec}s</strong></div>
                <div>lang: <strong data-testid="current-language">{currentLangDisplay}</strong> · intent: <strong data-testid="intent-routing">{recognizedIntent} ({routingSource})</strong></div>
                <div>term: <strong data-testid="termination-reason">{terminationReasonDisplay}</strong> · interrupts: <strong data-testid="interruption-count">{interruptionCount}</strong></div>
              </div>

              {/* Worker vs Browser Latency & Cost */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1 font-mono">
                <div className="font-sans font-bold text-slate-700 mb-1 flex items-center gap-1">
                  <Activity className="w-3.5 h-3.5 text-emerald-600" /> Latency & Spend Guardrails
                </div>
                <div>ttsFirstFrameP50/P95: <strong>{telemetry?.ttsFirstFrameMs?.p50 ?? '—'} / {telemetry?.ttsFirstFrameMs?.p95 ?? '—'}</strong></div>
                <div>workerAudibleP50/P95: <strong>{telemetry?.audibleResponseLatencyMs?.p50 ?? '—'} / {telemetry?.audibleResponseLatencyMs?.p95 ?? '—'}</strong></div>
                <div>sttSec: <strong>{usage?.sttAudioSeconds ?? 0}</strong> · ttsChars: <strong>{usage?.ttsBillableCharacters ?? 0}</strong></div>
                <div>attemptCost: <strong data-testid="estimated-cost-inr">INR {usage?.cost?.totalEstimatedAttemptInr ?? 0}</strong></div>
                <div>committed: <strong>INR {budgetStatus?.committedSpendInr ?? 0}</strong> · releasedUnused: <strong>{budgetStatus?.releasedUnusedAttempts ?? 0}</strong> · maxExposure: <strong>INR {exposureEstimate?.conservativeMaxAttemptExposureInr ?? '3.14'}</strong></div>
                {budgetHistory.length > 0 && (
                  <div className="pt-1 border-t border-slate-200 text-[10px]">
                    Latest Ledger: {budgetHistory[0].session_kind} · {budgetHistory[0].status} ({budgetHistory[0].lifecycle_stage})
                  </div>
                )}
              </div>

              {/* Credentials & Matrix */}
              <div className="space-y-2 text-xs">
                {credentialVars.length > 0 && (
                  <div className="max-h-28 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100 font-mono text-[10px]">
                    {credentialVars.map((cv) => (
                      <div key={cv.name} className="px-2 py-1 flex items-center justify-between">
                        <span>{cv.name}</span>
                        <span className={cv.valid ? 'text-emerald-700 font-bold' : 'text-slate-500'}>
                          {cv.valid ? 'VALID' : cv.placeholderDetected ? 'PLACEHOLDER' : 'MISSING'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="max-h-28 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {compatibilityMatrix.map((row, idx) => (
                    <div key={`${row.stage}-${row.provider}-${idx}`} className="px-2 py-1 flex items-center justify-between gap-2 text-[10px]">
                      <span><PhoneOff className="w-3 h-3 inline mr-1 text-slate-400" /><strong>{row.stage}</strong> · {row.provider} ({row.model})</span>
                      <span className="font-mono">{row.status}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Synthetic Utterance Injector & Guided Script */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  Synthetic Utterance Driver (Offline & Fake WebRTC Modes)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={utteranceText}
                    onChange={(e) => setUtteranceText(e.target.value)}
                    data-testid="utterance-input"
                    className="flex-1 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={!activeSession}
                    onClick={() => sendLabUtterance()}
                    data-testid="send-utterance-btn"
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-40"
                  >
                    <Zap className="w-3.5 h-3.5 inline mr-1" /> Speak
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_UTTERANCES.map((q) => (
                    <button
                      key={q.label}
                      type="button"
                      disabled={!activeSession}
                      onClick={() => {
                        setUtteranceText(q.text);
                        void sendLabUtterance(q.text, q.lang);
                      }}
                      className="px-2 py-1 text-[11px] rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-40"
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="text-xs space-y-1" data-testid="human-test-script">
                <div className="font-bold text-slate-800 uppercase tracking-wider">Guided Human Microphone Script</div>
                <ul className="space-y-0.5 text-[11px] text-slate-600 list-disc list-inside">
                  {HUMAN_TEST_SCRIPT_STEPS.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
