import { apiRequest } from './apiClient';

// ── Phase 4: RTO Risk Intelligence APIs ─────────────────────────────────────

export async function fetchOrderRiskAssessment(orderId) {
  const res = await apiRequest(`/risk/orders/${orderId}`, { method: 'GET' });
  return res.data;
}

export async function reassessOrderRisk(orderId) {
  const res = await apiRequest(`/risk/orders/${orderId}/assess`, { method: 'POST' });
  return res.data;
}

export async function fetchOrderRiskHistory(orderId) {
  const res = await apiRequest(`/risk/orders/${orderId}/history`, { method: 'GET' });
  return res.data;
}

export async function fetchRiskAnalytics() {
  const res = await apiRequest('/risk/analytics', { method: 'GET' });
  return res.data;
}

export async function fetchRiskAssessments({ band = 'ALL', limit = 50 } = {}) {
  const params = new URLSearchParams();
  if (band && band !== 'ALL') params.set('band', band);
  if (limit) params.set('limit', String(limit));
  const qs = params.toString();
  const res = await apiRequest(`/risk/assessments${qs ? `?${qs}` : ''}`, { method: 'GET' });
  return res.data;
}

export async function fetchRiskCalibration() {
  const res = await apiRequest('/risk/calibration', { method: 'GET' });
  return res.data;
}

export async function fetchRiskConfiguration() {
  const res = await apiRequest('/risk/configuration', { method: 'GET' });
  return res.data;
}

export async function updateRiskConfiguration(payload) {
  const res = await apiRequest('/risk/configuration', { method: 'PUT', body: payload });
  return res.data;
}

// ── Phase 5: NBIE Intelligent Rescue APIs ───────────────────────────────────

export async function recommendNbieForOrder(orderId, forceRefresh = false) {
  const res = await apiRequest(`/nbie/orders/${orderId}/recommend?forceRefresh=${forceRefresh}`, {
    method: 'POST',
  });
  return res.data;
}

export async function fetchNbieInterventions({ page = 0, size = 20 } = {}) {
  const res = await apiRequest(`/nbie/interventions?page=${page}&size=${size}`, { method: 'GET' });
  return res.data;
}

export async function approveNbieIntervention(itemId, note = '') {
  const res = await apiRequest(`/nbie/interventions/${itemId}/approve`, {
    method: 'POST',
    body: { note },
  });
  return res.data;
}

export async function rejectNbieIntervention(itemId, note = '') {
  const res = await apiRequest(`/nbie/interventions/${itemId}/reject`, {
    method: 'POST',
    body: { note },
  });
  return res.data;
}

export async function executeNbieIntervention(itemId) {
  const res = await apiRequest(`/nbie/interventions/${itemId}/execute`, {
    method: 'POST',
    body: {},
  });
  return res.data;
}

export async function sendWhatsAppRescue(payload) {
  const res = await apiRequest('/nbie/whatsapp/send', {
    method: 'POST',
    body: payload,
  });
  return res.data;
}

export async function fetchNbieAnalytics() {
  const res = await apiRequest('/nbie/analytics', { method: 'GET' });
  return res.data;
}
