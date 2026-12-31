import { apiRequest, getAccessToken, getApiBaseUrl } from './apiClient';

export async function fetchVoiceLabStatus() {
  const res = await apiRequest(`/dev/voice-lab/status?_t=${Date.now()}`, { method: 'GET' });
  return res.data;
}

export async function startVoiceLabSession(body) {
  const res = await apiRequest('/dev/voice-lab/sessions', {
    method: 'POST',
    body,
  });
  return res.data;
}

export async function fetchVoiceLabSession(sessionId) {
  const res = await apiRequest(`/dev/voice-lab/sessions/${sessionId}`, { method: 'GET' });
  return res.data;
}

export async function submitVoiceLabOfflineTurn(sessionId, body) {
  const res = await apiRequest(`/dev/voice-lab/sessions/${sessionId}/offline-turn`, {
    method: 'POST',
    body,
  });
  return res.data;
}

export async function stopVoiceLabSession(sessionId) {
  const res = await apiRequest(`/dev/voice-lab/sessions/${sessionId}/stop`, {
    method: 'POST',
  });
  return res.data;
}

export async function runVoiceLabTtsDiagnostic(body) {
  const res = await apiRequest('/dev/voice-lab/tts-diagnostic', {
    method: 'POST',
    body,
  });
  return res.data;
}

export async function fetchVoiceLabTelephonyPreflight({ liveCloud = false } = {}) {
  const res = await apiRequest(`/dev/voice-lab/telephony-preflight?liveCloud=${liveCloud ? 'true' : 'false'}&_t=${Date.now()}`, {
    method: 'GET',
  });
  return res.data;
}

export function stopVoiceLabSessionKeepalive(sessionId) {
  if (!sessionId) return;
  const token = getAccessToken();
  if (!token) return;
  const baseUrl = getApiBaseUrl();
  fetch(`${baseUrl}/dev/voice-lab/sessions/${sessionId}/stop`, {
    method: 'POST',
    keepalive: true,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
  }).catch(() => {});
}
