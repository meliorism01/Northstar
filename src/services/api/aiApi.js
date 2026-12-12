import { apiRequest } from './apiClient';

export async function fetchAiHealth() {
  const res = await apiRequest('/ai/health', { method: 'GET' });
  return res.data;
}

export async function analyzeConversationWithAi(conversationId, payload = {}) {
  const res = await apiRequest(`/ai/conversations/${conversationId}/analyze`, {
    method: 'POST',
    body: payload,
  });
  return res.data;
}

export async function fetchConversationAiAnalysis(conversationId) {
  const res = await apiRequest(`/ai/conversations/${conversationId}/analysis`, {
    method: 'GET',
  });
  return res.data;
}

export async function fetchConversationIntents(conversationId) {
  const res = await apiRequest(`/ai/conversations/${conversationId}/intents`, {
    method: 'GET',
  });
  return res.data;
}

export async function updateIntentLifecycle(intentId, { lifecycleStatus, resolutionNote }) {
  const res = await apiRequest(`/ai/intents/${intentId}`, {
    method: 'PATCH',
    body: { lifecycleStatus, resolutionNote },
  });
  return res.data;
}

export async function reviewAiAnalysis(analysisId, payload) {
  const res = await apiRequest(`/ai/analyses/${analysisId}/review`, {
    method: 'POST',
    body: payload,
  });
  return res.data;
}
