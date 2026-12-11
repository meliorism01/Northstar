import { apiRequest } from './apiClient';

export async function fetchIntegrationsOverview() {
  const res = await apiRequest('/integrations/stores', { method: 'GET' });
  return res.data;
}

export async function disconnectStoreConnection(storeId) {
  const res = await apiRequest(`/integrations/stores/${storeId}/disconnect`, {
    method: 'POST',
  });
  return res.data;
}

export async function initiateShopifyOAuth({ shopDomain, storeName }) {
  const params = new URLSearchParams({ shopDomain });
  if (storeName?.trim()) params.set('storeName', storeName.trim());
  const res = await apiRequest(`/integrations/shopify/connect?${params.toString()}`, {
    method: 'GET',
  });
  return res.data;
}

export async function connectShopifyCustomApp(payload) {
  const res = await apiRequest('/integrations/shopify/connect-custom', {
    method: 'POST',
    body: payload,
  });
  return res.data;
}

export async function triggerShopifySync(storeConnectionId, maxOrders = 50) {
  const res = await apiRequest('/integrations/shopify/sync', {
    method: 'POST',
    body: { storeConnectionId, maxOrders },
  });
  return res.data;
}

export async function connectWooCommerceStore(payload) {
  const res = await apiRequest('/integrations/woocommerce/connect', {
    method: 'POST',
    body: payload,
  });
  return res.data;
}

export async function triggerWooCommerceSync(storeConnectionId, maxOrders = 50) {
  const res = await apiRequest('/integrations/woocommerce/sync', {
    method: 'POST',
    body: { storeConnectionId, maxOrders },
  });
  return res.data;
}
