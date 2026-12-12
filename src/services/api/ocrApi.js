import { apiRequest, getApiBaseUrl, getAccessToken } from './apiClient';

export async function fetchOcrHealth() {
  const res = await apiRequest('/ocr/health', { method: 'GET' });
  return res.data;
}

export async function fetchOcrDocuments({ page = 0, size = 20 } = {}) {
  const res = await apiRequest(`/ocr/documents?page=${page}&size=${size}`, {
    method: 'GET',
  });
  return res.data;
}

export async function fetchOcrDocumentDetail(documentId) {
  const res = await apiRequest(`/ocr/documents/${documentId}`, {
    method: 'GET',
  });
  return res.data;
}

export async function fetchOcrDocumentResult(documentId) {
  const res = await apiRequest(`/ocr/documents/${documentId}/result`, {
    method: 'GET',
  });
  return res.data;
}

export async function retryOcrDocument(documentId, { language = '', preprocessingEnabled = true } = {}) {
  const params = new URLSearchParams();
  if (language) params.set('language', language);
  params.set('preprocessingEnabled', String(preprocessingEnabled));
  const res = await apiRequest(`/ocr/documents/${documentId}/retry?${params.toString()}`, {
    method: 'POST',
  });
  return res.data;
}

/**
 * Upload an image for OCR extraction with real XHR upload-progress tracking.
 */
export function uploadOcrDocumentWithProgress(
  file,
  {
    sourceType = 'WHATSAPP_SCREENSHOT',
    language = 'en',
    preprocessingEnabled = true,
    asyncMode = false,
    onProgress,
  } = {}
) {
  return new Promise((resolve, reject) => {
    const baseUrl = getApiBaseUrl();
    const params = new URLSearchParams({
      sourceType,
      language,
      preprocessingEnabled: String(preprocessingEnabled),
      async: String(asyncMode),
    });

    const formData = new FormData();
    formData.append('file', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${baseUrl}/ocr/documents?${params.toString()}`, true);
    xhr.withCredentials = true;

    const token = getAccessToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }
    xhr.setRequestHeader('Accept', 'application/json');

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && typeof onProgress === 'function') {
        onProgress(Math.round((evt.loaded / evt.total) * 100));
      }
    };

    xhr.onload = () => {
      let payload = null;
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        payload = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && payload?.success !== false) {
        resolve(payload?.data);
      } else {
        reject(new Error(payload?.message || `OCR upload failed (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error reaching ORDEXA backend for OCR upload.'));
    };

    xhr.send(formData);
  });
}
