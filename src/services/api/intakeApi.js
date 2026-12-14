import { apiRequest } from './apiClient';

export async function fetchIntakeOverview() {
  const res = await apiRequest('/intake/overview', { method: 'GET' });
  return res.data;
}

export async function fetchIntakeSources() {
  const res = await apiRequest('/intake/sources', { method: 'GET' });
  return res.data;
}

export async function fetchIntakeJobs({ page = 0, size = 20 } = {}) {
  const res = await apiRequest(`/intake/jobs?page=${page}&size=${size}`, { method: 'GET' });
  return res.data;
}

export async function fetchIntakeJobDetail(jobId) {
  const res = await apiRequest(`/intake/jobs/${jobId}`, { method: 'GET' });
  return res.data;
}

export async function submitManualIntakeOrder(payload) {
  const res = await apiRequest('/intake/manual', {
    method: 'POST',
    body: payload,
  });
  return res.data;
}

// ── CSV Import ──────────────────────────────────────────────────────────────

export async function uploadIntakeCsvFile(file) {
  const formData = new FormData();
  formData.append('file', file);
  const res = await apiRequest('/intake/csv/upload', {
    method: 'POST',
    body: formData,
  });
  return res.data;
}

export async function fetchCsvMappingProfiles() {
  const res = await apiRequest('/intake/csv/profiles', { method: 'GET' });
  return res.data;
}

export async function saveCsvMappingProfile(payload) {
  const res = await apiRequest('/intake/csv/profiles', {
    method: 'POST',
    body: payload,
  });
  return res.data;
}

export async function updateCsvJobMapping(jobId, payload) {
  const res = await apiRequest(`/intake/csv/${jobId}/mapping`, {
    method: 'POST',
    body: payload,
  });
  return res.data;
}

export async function previewCsvJobRecords(jobId) {
  const res = await apiRequest(`/intake/csv/${jobId}/preview`, {
    method: 'GET',
  });
  return res.data;
}

export async function processCsvImportJob(jobId) {
  const res = await apiRequest(`/intake/csv/${jobId}/process`, {
    method: 'POST',
  });
  return res.data;
}

export async function fetchCsvJobErrors(jobId) {
  const res = await apiRequest(`/intake/csv/${jobId}/errors`, {
    method: 'GET',
  });
  return res.data;
}

// ── WhatsApp Screenshots & Order Drafts ─────────────────────────────────────

export async function uploadWhatsAppScreenshots({
  files,
  conversationId,
  conversationLabel,
  customerHintName,
  customerHintPhone,
}) {
  const formData = new FormData();
  for (const f of files) {
    formData.append('files', f);
  }
  const params = new URLSearchParams();
  if (conversationId) params.set('conversationId', conversationId);
  if (conversationLabel?.trim()) params.set('conversationLabel', conversationLabel.trim());
  if (customerHintName?.trim()) params.set('customerHintName', customerHintName.trim());
  if (customerHintPhone?.trim()) params.set('customerHintPhone', customerHintPhone.trim());

  const qs = params.toString();
  const res = await apiRequest(`/intake/whatsapp/screenshots${qs ? `?${qs}` : ''}`, {
    method: 'POST',
    body: formData,
    timeoutMs: 300000,
  });
  return res.data;
}

export async function fetchWhatsAppConversations({ page = 0, size = 20 } = {}) {
  const res = await apiRequest(`/intake/whatsapp/conversations?page=${page}&size=${size}`, {
    method: 'GET',
  });
  return res.data;
}

export async function fetchWhatsAppConversationDetail(conversationId) {
  const res = await apiRequest(`/intake/whatsapp/conversations/${conversationId}`, {
    method: 'GET',
  });
  return res.data;
}

export async function fetchOrderDrafts({ status = '', page = 0, size = 20 } = {}) {
  const params = new URLSearchParams({ page: String(page), size: String(size) });
  if (status) params.set('status', status);
  const res = await apiRequest(`/intake/whatsapp/drafts?${params.toString()}`, {
    method: 'GET',
  });
  return res.data;
}

export async function fetchOrderDraftDetail(draftId) {
  const res = await apiRequest(`/intake/whatsapp/drafts/${draftId}`, {
    method: 'GET',
  });
  return res.data;
}

export async function updateOrderDraft(draftId, payload) {
  const res = await apiRequest(`/intake/whatsapp/drafts/${draftId}`, {
    method: 'PATCH',
    body: payload,
  });
  return res.data;
}

export async function approveOrderDraft(draftId, reviewNote = '') {
  const res = await apiRequest(`/intake/whatsapp/drafts/${draftId}/approve`, {
    method: 'POST',
    body: { reviewNote },
  });
  return res.data;
}

export async function rejectOrderDraft(draftId, reviewNote = '') {
  const res = await apiRequest(`/intake/whatsapp/drafts/${draftId}/reject`, {
    method: 'POST',
    body: { reviewNote },
  });
  return res.data;
}

// ── Phase 2 Canonical Data Validation & Correction History ──────────────────

export async function validateOrderDraft(draftId) {
  const res = await apiRequest(`/intake/drafts/${draftId}/validate`, {
    method: 'POST',
  });
  return res.data;
}

export async function fetchOrderDraftValidation(draftId) {
  const res = await apiRequest(`/intake/drafts/${draftId}/validation`, {
    method: 'GET',
  });
  return res.data;
}

export async function correctOrderDraftFields(draftId, payload) {
  const res = await apiRequest(`/intake/drafts/${draftId}/fields`, {
    method: 'PATCH',
    body: payload,
  });
  return res.data;
}

export async function requestOrderDraftClarification(draftId, payload) {
  const res = await apiRequest(`/intake/drafts/${draftId}/clarification`, {
    method: 'POST',
    body: payload,
  });
  return res.data;
}

export async function fetchOrderDraftHistory(draftId) {
  const res = await apiRequest(`/intake/drafts/${draftId}/history`, {
    method: 'GET',
  });
  return res.data;
}
