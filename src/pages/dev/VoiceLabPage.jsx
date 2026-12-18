import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { LocalAudioTrack, Room, RoomEvent, Track } from 'livekit-client';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Download,
  Mic,
  PhoneOff,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Square,
  Volume2,
  Zap,
} from 'lucide-react';
import {
  fetchVoiceLabSession,
  fetchVoiceLabStatus,
  startVoiceLabSession,
  stopVoiceLabSession,
  stopVoiceLabSessionKeepalive,
  submitVoiceLabOfflineTurn,
} from '../../services/api/voiceLabApi';

const MODE_OPTIONS = [
  {
    id: 'OFFLINE_DETERMINISTIC',
    label: '1. OFFLINE DETERMINISTIC',
    summary: 'Runs the production Spring Boot authorization & intent policy with zero WebRTC or external provider traffic.',
    disabled: false,
  },
  {
    id: 'LOCAL_WEBRTC_FAKE_PROVIDERS',
    label: '2. LOCAL WEBRTC WITH FAKE PROVIDERS',
    summary: 'Real browser WebRTC + local LiveKit SFU + real Node worker + Silero VAD + simulated streaming STT/LLM/TTS.',
    disabled: false,
  },
  {
    id: 'LIVE_PROVIDER_WEBRTC',
    label: '3. LIVE PROVIDER WEBRTC',
    summary: 'Real cloud STT/LLM/TTS over WebRTC. Fails closed without credentials and authorized budget (never falls back to mock).',
    disabled: false,
  },
  {
    id: 'TELEPHONY_DISABLED',
    label: '4. TELEPHONY — DISABLED',
    summary: 'Outbound SIP/PSTN dialing is hard-disabled in Browser Voice Lab.',
    disabled: true,
  },
];

const SESSION_DIAG_STORAGE_KEY = 'northstar.voiceLab.lastDiagnostics.v1';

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
    'apiSecret', 'webhookSecret', 'evidenceSecret', 'cookie',
  ]);
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    for (const key of Object.keys(node)) {
      if (redactKeys.has(key) || /secret|token|password|authorization/i.test(key)) {
        node[key] = '[REDACTED]';
      } else {
        walk(node[key]);
      }
    }
  }
  walk(scrubbed);
  return scrubbed;
}

export function VoiceLabPage() {
  const frontendAllowed = isDevLabAllowedInFrontend();

  const [envStatus, setEnvStatus] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [errorBanner, setErrorBanner] = useState(null);

  const [selectedMode, setSelectedMode] = useState('LIVE_PROVIDER_WEBRTC');
  const [selectedLang, setSelectedLang] = useState('hi-IN');
  const [inputSource, setInputSource] = useState('microphone');
  const [micDevices, setMicDevices] = useState([]);
  const [selectedMicId, setSelectedMicId] = useState('default');
  const [micPermission, setMicPermission] = useState('prompt');
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  const [connectionState, setConnectionState] = useState('DISCONNECTED');
  const [activeSession, setActiveSession] = useState(null);
  const [workerState, setWorkerState] = useState(null);
  const [backendSessionDto, setBackendSessionDto] = useState(null);
  const [utteranceText, setUtteranceText] = useState('Rohan Verma ORD-472951');
  const [inputEnergy, setInputEnergy] = useState(0);
  const [outputEnergy, setOutputEnergy] = useState(0);
  const [micTrackSettings, setMicTrackSettings] = useState(null);
  const [restoredDiagnostics, setRestoredDiagnostics] = useState(() => {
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
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(err.message || 'Voice Lab backend endpoint is disabled or unreachable.');
    } finally {
      setLoadingStatus(false);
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
      try {
        localTrackRef.current.stop();
      } catch { /* ignore */ }
      localTrackRef.current = null;
    }
    if (roomRef.current) {
      try {
        await roomRef.current.disconnect();
      } catch { /* ignore */ }
      roomRef.current = null;
    }
    if (remoteAudioElRef.current) {
      try {
        remoteAudioElRef.current.pause();
        remoteAudioElRef.current.srcObject = null;
      } catch { /* ignore */ }
    }
    if (audioCtxRef.current) {
      try {
        await audioCtxRef.current.close();
      } catch { /* ignore */ }
      audioCtxRef.current = null;
      synthDestRef.current = null;
    }
    setInputEnergy(0);
    setOutputEnergy(0);
  }, []);

  const stopAndCleanup = useCallback(async () => {
    const sid = activeSessionIdRef.current;
    activeSessionIdRef.current = null;
    await cleanupWebRtcResources();
    if (sid) {
      try {
        const stopRes = await stopVoiceLabSession(sid);
        if (stopRes?.finalSnapshot) {
          setBackendSessionDto(stopRes.finalSnapshot);
        }
      } catch { /* already stopped */ }
    }
    setActiveSession(null);
    setConnectionState('DISCONNECTED');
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
      if (!activeSessionIdRef.current) {
        void loadLabStatus();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !activeSessionIdRef.current) {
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

  const ensureAudioContext = useCallback(async () => {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!audioCtxRef.current) {
      audioCtxRef.current = new Ctx({ sampleRate: 24000 });
    }
    if (audioCtxRef.current.state === 'suspended') {
      await audioCtxRef.current.resume();
    }
    setAudioEnabled(true);
    setAutoplayBlocked(false);
    if (roomRef.current) {
      try { await roomRef.current.startAudio(); } catch { /* ignore */ }
    }
    if (remoteAudioElRef.current) {
      try { await remoteAudioElRef.current.play(); } catch { /* ignore */ }
    }
    return audioCtxRef.current;
  }, []);

  const requestMicAccess = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setMicPermission('granted');
      await refreshDevicesAndPermissions();
    } catch {
      setMicPermission('denied');
      setErrorBanner('Microphone permission was denied by the browser. You can still use Synthetic Voiced Speech mode over WebRTC.');
    }
  }, [refreshDevicesAndPermissions]);

  const handleStartConversation = useCallback(async () => {
    if (startingLockRef.current || activeSessionIdRef.current) return;
    startingLockRef.current = true;
    setErrorBanner(null);
    setWorkerState(null);
    setBackendSessionDto(null);
    reportedSpeechEpochsRef.current.clear();
    setWebrtcStats({
      packetsReceived: 0,
      bytesReceived: 0,
      packetsLost: 0,
      jitterSeconds: 0,
      trackState: 'inactive',
      playbackProgressedSec: 0,
      firstAudioReceivedAtMs: null,
      peakInputEnergy: 0,
      micFramesActive: 0,
      peakOutputEnergy: 0,
    });

    try {
      setConnectionState('INITIALIZING');
      // Unlock browser AudioContext & <audio> playback synchronously inside the user's click gesture
      // BEFORE awaiting network round-trips so Chrome/Edge autoplay policies never mute agent speech.
      const prewarmedAudioCtx = selectedMode !== 'OFFLINE_DETERMINISTIC'
        ? await ensureAudioContext()
        : null;
      const created = await startVoiceLabSession({
        mode: selectedMode,
        language: selectedLang,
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
        return;
      }

      const audioCtx = prewarmedAudioCtx || await ensureAudioContext();
      const room = new Room({
        adaptiveStream: false,
        dynacast: false,
      });
      roomRef.current = room;

      let remoteAnalyser = null;
      let remoteAudioTrackRef = null;
      let localAnalyser = null;
      let playbackStartAudioCtxTime = null;

      room.on(RoomEvent.ConnectionStateChanged, (state) => {
        setConnectionState(String(state).toUpperCase());
      });

      room.on(RoomEvent.DataReceived, (payload, _participant, _kind, topic) => {
        if (topic && topic !== 'northstar.voice-lab.state') return;
        try {
          const decoded = JSON.parse(new TextDecoder().decode(payload));
          if (decoded?.type === 'VOICE_LAB_STATE') {
            setWorkerState(decoded);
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
        const el = remoteAudioElRef.current || track.attach();
        if (remoteAudioElRef.current) {
          track.attach(remoteAudioElRef.current);
        }
        el.muted = false;
        el.volume = 1.0;
        el.autoplay = true;
        if (audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
        room.startAudio().catch(() => {});
        el.play?.().catch(() => { setAutoplayBlocked(true); });

        const firstRecvEpochMs = Date.now();
        if (playbackStartAudioCtxTime === null) {
          playbackStartAudioCtxTime = audioCtx.currentTime;
        }
        setWebrtcStats((prev) => ({
          ...prev,
          trackState: track.mediaStreamTrack?.readyState || 'live',
          firstAudioReceivedAtMs: prev.firstAudioReceivedAtMs ?? firstRecvEpochMs,
        }));

        if (track.mediaStreamTrack) {
          const remoteStream = new MediaStream([track.mediaStreamTrack]);
          const sourceNode = audioCtx.createMediaStreamSource(remoteStream);
          remoteAnalyser = audioCtx.createAnalyser();
          remoteAnalyser.fftSize = 512;
          const zeroSink = audioCtx.createGain();
          zeroSink.gain.value = 0;
          sourceNode.connect(remoteAnalyser);
          remoteAnalyser.connect(zeroSink);
          zeroSink.connect(audioCtx.destination);
        }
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

      await room.connect(created.wsUrl, created.participantToken);
      try {
        await room.startAudio();
      } catch {
        setAutoplayBlocked(true);
      }

      // Publish outbound WebRTC audio track (either real microphone or synthetic WebAudio MediaStreamDestination)
      let outboundMediaTrack = null;
      if (inputSource === 'microphone') {
        try {
          const baseAudioConstraints = {
            echoCancellation: { ideal: true },
            noiseSuppression: { ideal: true },
            autoGainControl: { ideal: true },
            channelCount: { ideal: 1 },
            sampleRate: { ideal: 16000 },
          };
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: selectedMicId && selectedMicId !== 'default'
              ? { deviceId: { exact: selectedMicId }, ...baseAudioConstraints }
              : baseAudioConstraints,
          });
          setMicPermission('granted');
          outboundMediaTrack = micStream.getAudioTracks()[0];
          const s = outboundMediaTrack.getSettings?.() || {};
          setMicTrackSettings({
            sampleRate: s.sampleRate || null,
            channelCount: s.channelCount || 1,
            echoCancellation: s.echoCancellation ?? true,
            noiseSuppression: s.noiseSuppression ?? true,
            autoGainControl: s.autoGainControl ?? true,
          });
        } catch {
          setMicPermission('denied');
          throw new Error('Microphone capture failed or permission denied.');
        }
      } else {
        setMicTrackSettings({
          sampleRate: 24000,
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          synthetic: true,
        });
        const dest = audioCtx.createMediaStreamDestination();
        synthDestRef.current = dest;
        // Keep a silent bias node attached so the WebRTC RTP stream stays live continuously
        const keepAliveGain = audioCtx.createGain();
        keepAliveGain.gain.value = 0.00001;
        const keepAliveOsc = audioCtx.createOscillator();
        keepAliveOsc.frequency.value = 120;
        keepAliveOsc.connect(keepAliveGain);
        keepAliveGain.connect(dest);
        keepAliveOsc.start();
        outboundMediaTrack = dest.stream.getAudioTracks()[0];
      }

      const localSrc = audioCtx.createMediaStreamSource(new MediaStream([outboundMediaTrack]));
      localAnalyser = audioCtx.createAnalyser();
      localAnalyser.fftSize = 512;
      localSrc.connect(localAnalyser);

      const lkAudioTrack = new LocalAudioTrack(outboundMediaTrack, undefined, false, audioCtx);
      localTrackRef.current = lkAudioTrack;
      await room.localParticipant.publishTrack(lkAudioTrack, {
        name: 'voice-lab-caller-mic',
        source: Track.Source.Microphone,
      });

      setConnectionState('CONNECTED');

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
        if (outRms > 0.005 && playbackStartAudioCtxTime !== null) {
          const progressed = Math.max(0, audioCtx.currentTime - playbackStartAudioCtxTime);
          setWebrtcStats((prev) => ({
            ...prev,
            playbackProgressedSec: Number(progressed.toFixed(2)),
            peakOutputEnergy: Number(Math.max(prev.peakOutputEnergy, outRms).toFixed(4)),
          }));
        }
      }, 90);

      statsTimerRef.current = setInterval(async () => {
        if (!roomRef.current) return;
        try {
          const statsSource = remoteAudioTrackRef?.receiver || roomRef.current.engine?.pcManager?.subscriber?._pc || roomRef.current.engine?.pcManager?.subscriber?.pc;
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
            if (packetsReceived > 0 && !reportedSpeechEpochsRef.current.has(epoch)) {
              reportedSpeechEpochsRef.current.add(epoch);
              const metricCue = JSON.stringify({
                type: 'BROWSER_AUDIO_METRIC',
                turnEpoch: epoch,
                firstReceivedEpochMs: next.firstAudioReceivedAtMs || Date.now(),
                playbackProgressedEpochMs: Date.now(),
                packetsReceived,
                bytesReceived,
                audioEnergy: next.peakOutputEnergy,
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
    } catch (err) {
      activeSessionIdRef.current = null;
      await cleanupWebRtcResources();
      setActiveSession(null);
      setConnectionState('ERROR');
      setErrorBanner(err.message || 'Failed to start Voice Lab conversation.');
    } finally {
      startingLockRef.current = false;
    }
  }, [selectedMode, selectedLang, inputSource, selectedMicId, ensureAudioContext, cleanupWebRtcResources, workerState]);

  /**
   * Transmits an utterance in the active mode:
   * - OFFLINE_DETERMINISTIC: calls Spring Boot `/offline-turn`
   * - LOCAL_WEBRTC_FAKE_PROVIDERS: queues the fixture cue AND injects real voiced harmonic audio
   *   energy (420 ms) into the published WebRTC `LocalAudioTrack` so Silero VAD + `DeterministicStreamingSTT`
   *   process genuine WebRTC Opus packets end-to-end (including mid-speech barge-in!).
   */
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
      setErrorBanner('Switch Input Source to Synthetic Voiced Speech Track to inject scripted utterances over WebRTC.');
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

    // Inject 440 ms of voiced harmonic speech-envelope audio into the live WebRTC LocalAudioTrack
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

  const sanitizedDiagnostics = useMemo(() => sanitizeDiagnosticExport({
    exportedAt: new Date().toISOString(),
    selectedMode,
    connectionState,
    micPermission,
    micTrackSettings,
    audioEnabled,
    activeSession,
    webrtcStats,
    workerState,
    backendSessionDto,
    gatewayReadiness: envStatus?.gatewayReadiness || null,
  }), [selectedMode, connectionState, micPermission, micTrackSettings, audioEnabled, activeSession, webrtcStats, workerState, backendSessionDto, envStatus]);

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
      };
    }
    return () => {
      if (typeof window !== 'undefined') {
        delete window.__NORTHSTAR_VOICE_LAB_DIAGNOSTICS__;
        delete window.__NORTHSTAR_VOICE_LAB_ACTIONS__;
      }
    };
  }, [frontendAllowed, sanitizedDiagnostics, handleStartConversation, stopAndCleanup, sendLabUtterance]);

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
  const exposureEstimate = envStatus?.gatewayReadiness?.exposureEstimate || null;
  const credentialVars = envStatus?.gatewayReadiness?.credentialReadiness?.variables || [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 p-6">
      <audio ref={remoteAudioElRef} className="hidden" autoPlay playsInline />
      <div className="max-w-7xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-5 py-4 shadow-sm">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 text-[11px] font-mono font-bold uppercase rounded bg-amber-100 text-amber-800 border border-amber-300">
                DEV ONLY · SANDBOX ISOLATED
              </span>
              <span className="px-2 py-0.5 text-[11px] font-mono font-bold uppercase rounded bg-rose-100 text-rose-800 border border-rose-300">
                TELEPHONY — DISABLED
              </span>
            </div>
            <h1 className="text-xl font-bold text-slate-900 mt-1">NORTHSTAR WebRTC & Conversational Voice Laboratory</h1>
            <p className="text-xs text-slate-500">
              Exercises the production Phase 3A–3C.1 worker, Silero VAD, Sarvam v4 streaming profile, and Spring Boot authorization contract on isolated synthetic data (`{fixture.buyerName}` · `{fixture.orderReference}`).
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

        {errorBanner && (
          <div
            role="alert"
            data-testid="voice-lab-error"
            className="bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-xs font-medium flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            <span>{errorBanner}</span>
          </div>
        )}

        {/* Authorized Tester Synthetic Fixture & Guided 9-Step Human Microphone Script */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-indigo-200 rounded-xl p-4 shadow-sm text-xs space-y-2" data-testid="synthetic-fixture-card">
            <div className="flex items-center justify-between">
              <span className="font-bold text-indigo-900 uppercase tracking-wider">Authorized Tester Synthetic Order Fixture</span>
              <span className="px-2 py-0.5 text-[10px] font-mono rounded bg-emerald-100 text-emerald-800">
                {fixture.isolationScope || 'ZERO_DB_WRITES'}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono bg-slate-50 p-2.5 rounded-lg border border-slate-200">
              <div><span className="text-slate-500 block text-[10px] font-sans">Customer</span><strong>{fixture.buyerName}</strong></div>
              <div><span className="text-slate-500 block text-[10px] font-sans">Order Ref (Never Spoken by Agent)</span><strong className="text-indigo-700">{fixture.orderReference}</strong></div>
              <div><span className="text-slate-500 block text-[10px] font-sans">Merchant</span><strong>{fixture.merchantName}</strong></div>
              <div><span className="text-slate-500 block text-[10px] font-sans">Product</span><strong>{fixture.itemSummary}</strong></div>
              <div><span className="text-slate-500 block text-[10px] font-sans">Amount & Mode</span><strong>{fixture.currency} {fixture.totalAmount} ({fixture.paymentMethod})</strong></div>
              <div><span className="text-slate-500 block text-[10px] font-sans">Delivery Date</span><strong>{fixture.deliveryDate || 'Unconfirmed'}</strong></div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm text-xs space-y-1.5" data-testid="human-test-script">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900 uppercase tracking-wider">Guided Human Microphone Test Script</span>
              {restoredDiagnostics && !activeSession && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-600" data-testid="restored-diagnostics-badge">
                  Last run preserved ({restoredDiagnostics.workerState?.terminationReason || restoredDiagnostics.connectionState})
                </span>
              )}
            </div>
            <ul className="space-y-0.5 text-[11px] text-slate-600 list-disc list-inside">
              {HUMAN_TEST_SCRIPT_STEPS.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Mode Selection & Controls */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">1. Runtime Mode & Controls</h2>
            <div className="space-y-2">
              {MODE_OPTIONS.map((m) => (
                <label
                  key={m.id}
                  className={`block p-2.5 rounded-lg border text-xs cursor-pointer transition ${
                    selectedMode === m.id
                      ? 'border-indigo-600 bg-indigo-50/60'
                      : 'border-slate-200 hover:border-slate-300'
                  } ${m.disabled ? 'opacity-65 cursor-not-allowed bg-slate-100' : ''}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-slate-800">
                      <input
                        type="radio"
                        name="voiceLabMode"
                        value={m.id}
                        disabled={m.disabled || Boolean(activeSession)}
                        checked={selectedMode === m.id}
                        onChange={() => setSelectedMode(m.id)}
                        className="mr-2"
                      />
                      {m.label}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 ml-5">{m.summary}</p>
                </label>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Initial Language</label>
                <select
                  value={selectedLang}
                  disabled={Boolean(activeSession)}
                  onChange={(e) => setSelectedLang(e.target.value)}
                  data-testid="language-select"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                >
                  <option value="hi-IN">Hindi / Hinglish (hi-IN · codemix)</option>
                  <option value="en-IN">English (en-IN)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Audio Input Source</label>
                <select
                  value={inputSource}
                  disabled={Boolean(activeSession)}
                  onChange={(e) => setInputSource(e.target.value)}
                  data-testid="input-source-select"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                >
                  <option value="microphone">Real Browser Microphone</option>
                  <option value="synthetic">Synthetic Voiced WebRTC Track</option>
                </select>
              </div>
            </div>

            <div className="text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-600">Microphone Device</span>
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700" data-testid="mic-permission-status">
                  perm: {micPermission}
                </span>
              </div>
              <div className="flex gap-2">
                <select
                  value={selectedMicId}
                  onChange={(e) => setSelectedMicId(e.target.value)}
                  className="flex-1 border border-slate-300 rounded-lg px-2 py-1.5 bg-white"
                >
                  <option value="default">System Default Microphone</option>
                  {micDevices.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || `Microphone ${idx + 1}`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={requestMicAccess}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-50"
                >
                  <Mic className="w-3.5 h-3.5 inline mr-1" /> Check Mic
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={ensureAudioContext}
                data-testid="enable-audio-btn"
                className="px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Volume2 className="w-3.5 h-3.5 inline mr-1" />
                {audioEnabled ? 'Audio Enabled' : 'Enable Audio'}
              </button>
              {autoplayBlocked && (
                <button
                  type="button"
                  onClick={ensureAudioContext}
                  data-testid="autoplay-recovery-btn"
                  className="px-3 py-2 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700"
                >
                  Resume Browser Audio
                </button>
              )}
              <button
                type="button"
                disabled={Boolean(activeSession) || loadingStatus}
                onClick={handleStartConversation}
                data-testid="start-conversation-btn"
                className="flex-1 px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5 inline mr-1" /> Start Conversation
              </button>
              <button
                type="button"
                disabled={!activeSession}
                onClick={stopAndCleanup}
                data-testid="stop-cleanup-btn"
                className="px-3 py-2 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-40"
              >
                <Square className="w-3.5 h-3.5 inline mr-1" /> Stop & Cleanup
              </button>
            </div>

            {/* Audio Activity Meters */}
            <div className="border-t border-slate-100 pt-3 space-y-2 text-xs">
              <div>
                <div className="flex justify-between text-[11px] font-mono">
                  <span>Input Audio Energy (Caller)</span>
                  <span data-testid="input-audio-energy">{inputEnergy}</span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded overflow-hidden mt-1">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${Math.min(100, inputEnergy * 240)}%` }}
                  />
                </div>
              </div>
              <div>
                <div className="flex justify-between text-[11px] font-mono">
                  <span>Output Audio Energy (Worker TTS)</span>
                  <span data-testid="output-audio-energy">{outputEnergy}</span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded overflow-hidden mt-1">
                  <div
                    className="h-full bg-indigo-500 transition-all"
                    style={{ width: `${Math.min(100, outputEnergy * 240)}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Live State, Utterance Driver & Synthetic Transcript */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">2. Dialogue State & Synthetic Transcript</h2>
            <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-3 rounded-lg border border-slate-200">
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Connection</span>
                <span className="font-mono font-bold text-slate-800" data-testid="connection-status">{connectionState}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Dialogue State</span>
                <span className="font-mono font-bold text-indigo-700" data-testid="dialogue-state">{currentDialogueState}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Active Language</span>
                <span className="font-mono font-bold" data-testid="current-language">{currentLangDisplay}</span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Intent & Routing</span>
                <span className="font-mono font-bold text-emerald-700" data-testid="intent-routing">
                  {recognizedIntent} ({routingSource})
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Recipient Check</span>
                <span className="font-mono font-bold text-slate-800" data-testid="recipient-verification-status">
                  {recipientVerifDisplay}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block text-[10px] uppercase">Backend Decision (Lab Only)</span>
                <span className="font-mono font-bold text-amber-700" data-testid="backend-decision">
                  {workerState?.finalOutcome?.workerResult ||
                    backendSessionDto?.finalDecision?.decision ||
                    'PENDING'}
                </span>
              </div>
              <div className="col-span-2 border-t border-slate-200 pt-1.5 flex flex-wrap justify-between gap-2 text-[11px]">
                <span className="font-mono" data-testid="selected-models">
                  Models: <strong>{selectedModels ? `${selectedModels.sttModel} (${selectedModels.sttMode}) · ${selectedModels.ttsModel} (${selectedModels.ttsSpeaker}) · LLM:${selectedModels.llmEnabled ? selectedModels.llmModel : 'DISABLED'}` : 'default'}</strong>
                </span>
                <span className="font-mono text-slate-600" data-testid="termination-reason">
                  Term: <strong>{terminationReasonDisplay}</strong> · Interrupts: <strong data-testid="interruption-count">{interruptionCount}</strong>
                  {workerState?.interruptionRecovery?.recovered ? ' (RECOVERED)' : ''}
                </span>
              </div>
              {workerState?.dialogueTransitions?.length > 0 && (
                <div className="col-span-2 text-[10px] font-mono text-slate-600 truncate" data-testid="dialogue-transitions">
                  Transitions: {workerState.dialogueTransitions.map((tr) => tr.to).join(' → ')}
                </div>
              )}
              {workerState?.latestSttTranscript && (
                <div className="col-span-2 text-[10px] font-mono text-slate-600" data-testid="latest-stt-confidence">
                  Last STT Conf: {workerState.latestSttTranscript.asrConfidenceProvided
                    ? workerState.latestSttTranscript.confidence
                    : 'null (not reported by STT)'}
                </div>
              )}
            </div>

            {/* Synthetic Utterance Injector */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                Synthetic Caller Utterance (Injects real voiced WebRTC frames + STT fixture in Lab Mode)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={utteranceText}
                  onChange={(e) => setUtteranceText(e.target.value)}
                  data-testid="utterance-input"
                  className="flex-1 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                  placeholder="Type Hindi, Hinglish, or English utterance…"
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

            {/* Synthetic Session Transcript */}
            <div className="border border-slate-200 rounded-lg p-3 h-56 overflow-y-auto space-y-2 bg-slate-50/50" data-testid="synthetic-transcript">
              {displayedTurns.length === 0 ? (
                <p className="text-xs text-slate-400 italic">Start a synthetic lab conversation to inspect turns…</p>
              ) : (
                displayedTurns.map((t) => (
                  <div
                    key={t.turnIndex}
                    className={`p-2 rounded-lg text-xs ${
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
          </div>

          {/* WebRTC Stats, Latency, Provider Readiness & Cost Accounting */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">3. WebRTC Stats, Latency & Cost Guardrails</h2>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1 font-mono">
              <div className="font-sans font-bold text-slate-700 mb-1 flex items-center gap-1">
                <Radio className="w-3.5 h-3.5 text-indigo-600" /> WebRTC RTP Receiver Telemetry
              </div>
              <div>packetsReceived: <strong data-testid="rtp-packets-received">{webrtcStats.packetsReceived}</strong></div>
              <div>bytesReceived: <strong data-testid="rtp-bytes-received">{webrtcStats.bytesReceived}</strong></div>
              <div>packetsLost: <strong>{webrtcStats.packetsLost}</strong> · track: <strong>{webrtcStats.trackState}</strong></div>
              <div>peakIn/OutEnergy: <strong data-testid="rtp-peak-energy">{webrtcStats.peakInputEnergy ?? 0} / {webrtcStats.peakOutputEnergy}</strong> · micFrames: <strong>{webrtcStats.micFramesActive ?? 0}</strong> · playProgressed: <strong>{webrtcStats.playbackProgressedSec}s</strong></div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1 font-mono">
              <div className="font-sans font-bold text-slate-700 mb-1 flex items-center gap-1">
                <Activity className="w-3.5 h-3.5 text-emerald-600" /> Worker vs Browser Latency (ms)
              </div>
              <div>ttsFirstFrameP50/P95: <strong>{telemetry?.ttsFirstFrameMs?.p50 ?? '—'} / {telemetry?.ttsFirstFrameMs?.p95 ?? '—'}</strong></div>
              <div>workerAudibleP50/P95: <strong>{telemetry?.audibleResponseLatencyMs?.p50 ?? '—'} / {telemetry?.audibleResponseLatencyMs?.p95 ?? '—'}</strong></div>
              <div>browserPlayoutP50/P95: <strong>{telemetry?.browserPlaybackLatencyMs?.p50 ?? '—'} / {telemetry?.browserPlaybackLatencyMs?.p95 ?? '—'}</strong> ({telemetry?.browserPlaybackLatencyMs?.mode || 'IDLE'})</div>
              <div>bargeInStopP50: <strong>{telemetry?.interruptionStopLatencyMs?.p50 ?? '—'}</strong> · phraseCacheHits: <strong>{telemetry?.staticPhraseCacheHits ?? 0}</strong></div>
              <div>backendContext/OutcomeAckP50: <strong>{telemetry?.backendContextAckMs?.p50 ?? '—'} / {telemetry?.backendOutcomeAckMs?.p50 ?? '—'}</strong></div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1 font-mono">
              <div className="font-sans font-bold text-slate-700 mb-1 flex items-center justify-between">
                <span>Estimated Usage & Cost</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">ESTIMATED_UNRECONCILED</span>
              </div>
              <div>sttSec: <strong>{usage?.sttAudioSeconds ?? 0}</strong> · llmTok(in/out): <strong>{usage?.llmInputTokens ?? 0}/{usage?.llmOutputTokens ?? 0}</strong></div>
              <div>ttsChars(billable/cached): <strong>{usage?.ttsBillableCharacters ?? 0}/{usage?.ttsCachedCharacters ?? 0}</strong></div>
              <div>livekitSec: <strong>{usage?.livekitParticipantSeconds ?? 0}</strong> · retries: <strong>{usage?.providerRetries?.total ?? 0}</strong></div>
              <div>attemptCost: <strong data-testid="estimated-cost-inr">INR {usage?.cost?.totalEstimatedAttemptInr ?? 0}</strong> (verifiedOrder: INR {usage?.cost?.estimatedCostPerVerifiedOrderInr ?? 0})</div>
              <div className="text-[11px] text-slate-500 pt-1 border-t border-slate-200 space-y-0.5">
                <div>
                  Spend Cap: <strong data-testid="spend-cap-inr">INR {budgetStatus?.limits?.cumulativeSpendingLimitInr ?? 0}</strong> · Reserved: <strong>INR {budgetStatus?.reservedAllowanceInr ?? 0}</strong> · Max 1-Call Exposure: <strong>INR {exposureEstimate?.conservativeMaxAttemptExposureInr ?? '3.14'}</strong>
                </div>
                <div className="text-[10px] font-sans text-slate-500">
                  Note: Application estimates do not enforce an absolute provider-side invoice cap.
                </div>
              </div>
            </div>

            {credentialVars.length > 0 && (
              <div className="text-xs">
                <div className="font-bold text-slate-700 mb-1">Credential Readiness (Names Only)</div>
                <div className="max-h-28 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100 font-mono text-[10px]">
                  {credentialVars.map((cv) => (
                    <div key={cv.name} className="px-2 py-1 flex items-center justify-between">
                      <span>{cv.name}</span>
                      <span className={cv.valid ? 'text-emerald-700 font-bold' : 'text-slate-500'}>
                        {cv.valid ? 'VALID' : cv.placeholderDetected ? 'PLACEHOLDER' : 'MISSING'} ({cv.requirement.replace(/_/g, ' ')})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="text-xs">
              <div className="font-bold text-slate-700 mb-1 flex items-center gap-1">
                <PhoneOff className="w-3.5 h-3.5 text-slate-500" /> Provider Readiness Matrix
              </div>
              <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                {compatibilityMatrix.map((row, idx) => (
                  <div key={`${row.stage}-${row.provider}-${idx}`} className="p-2 flex items-center justify-between gap-2 text-[11px]">
                    <div>
                      <span className="font-bold text-slate-800">{row.stage}</span> · {row.provider} ({row.model})
                    </div>
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 shrink-0">
                      {row.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
