import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  PlugZap,
  Store,
  RefreshCw,
  ShieldCheck,
  Inbox,
  Unplug,
  Link2,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ExternalLink,
} from 'lucide-react';
import {
  PageHeader,
  Button,
  Field,
  inputClass,
  SectionTitle,
  Hint,
  EmptyState,
} from '../components/ui/Primitives';
import {
  fetchIntegrationsOverview,
  initiateShopifyOAuth,
  connectShopifyCustomApp,
  triggerShopifySync,
  connectWooCommerceStore,
  triggerWooCommerceSync,
  disconnectStoreConnection,
} from '../services/api/integrationsApi';
import { useAuthStore, hasMinimumRole } from '../store/useAuthStore';
import { useOrdexaStore } from '../store/useOrdexaStore';
import { formatDateTime } from '../utils/formatters';

const CONN_BADGE = {
  CONNECTED: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  OAUTH_PENDING: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  DISCONNECTED: 'bg-[#F1F2F9] text-[#6A7594] border-[#DFE1F5]',
  ERROR: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
};

const HEALTH_BADGE = {
  HEALTHY: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  UNVERIFIED: 'bg-[#EEF2FF] text-[#545C9E] border-[#DFE1F5]',
  DEGRADED: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
};

function Badge({ value, map }) {
  const cls = map[value] || 'bg-[#F1F2F9] text-[#465478] border-[#DFE1F5]';
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold border ${cls}`}>
      {String(value || 'UNKNOWN').replace(/_/g, ' ')}
    </span>
  );
}

export function IntegrationsPage() {
  const navigate = useNavigate();
  const currentRole = useAuthStore((s) => s.currentRole);
  const canOperate = hasMinimumRole(currentRole, 'OPERATOR');
  const canAdmin = hasMinimumRole(currentRole, 'ADMIN');
  const addToast = useOrdexaStore((s) => s.addToast);

  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);

  // Shopify Connect State
  const [shopifyMode, setShopifyMode] = useState('CUSTOM_APP');
  const [shopifyForm, setShopifyForm] = useState({
    shopDomain: '',
    storeName: '',
    adminAccessToken: '',
    webhookSecret: '',
  });
  const [oauthInitResult, setOauthInitResult] = useState(null);

  // WooCommerce Connect State
  const [wooForm, setWooForm] = useState({
    storeName: '',
    storeUrl: '',
    consumerKey: '',
    consumerSecret: '',
    webhookSecret: '',
  });

  const loadIntegrations = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchIntegrationsOverview();
      setOverview(data);
    } catch (err) {
      addToast({
        title: 'Integrations Load Failed',
        message: err.message || 'Unable to load storefront connections.',
        tone: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadIntegrations();
  }, [loadIntegrations]);

  const handleShopifySubmit = async (e) => {
    e.preventDefault();
    if (!canAdmin) return;
    setBusyId('shopify-connect');
    setOauthInitResult(null);
    try {
      if (shopifyMode === 'OAUTH') {
        const res = await initiateShopifyOAuth({
          shopDomain: shopifyForm.shopDomain,
          storeName: shopifyForm.storeName,
        });
        setOauthInitResult(res);
        await loadIntegrations();
        addToast({
          title: 'Shopify OAuth State Created',
          message: res.oauthClientConfigured
            ? 'Authorization URL generated with cryptographic state nonce.'
            : 'Store registered in OAUTH_PENDING; configure SHOPIFY_CLIENT_ID/SECRET or use Custom App credentials.',
          tone: 'info',
        });
      } else {
        await connectShopifyCustomApp(shopifyForm);
        setShopifyForm({ shopDomain: '', storeName: '', adminAccessToken: '', webhookSecret: '' });
        await loadIntegrations();
        addToast({
          title: 'Shopify Store Connected',
          message: 'Credentials encrypted with AES-256-GCM; HMAC webhook verification active.',
          tone: 'success',
        });
      }
    } catch (err) {
      addToast({ title: 'Shopify Connection Error', message: err.message, tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const handleWooSubmit = async (e) => {
    e.preventDefault();
    if (!canAdmin) return;
    setBusyId('woo-connect');
    try {
      await connectWooCommerceStore(wooForm);
      setWooForm({
        storeName: '',
        storeUrl: '',
        consumerKey: '',
        consumerSecret: '',
        webhookSecret: '',
      });
      await loadIntegrations();
      addToast({
        title: 'WooCommerce Store Connected',
        message: 'Consumer key, secret, and webhook secret stored encrypted via AES-256-GCM.',
        tone: 'success',
      });
    } catch (err) {
      addToast({ title: 'WooCommerce Connection Error', message: err.message, tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncStore = async (store) => {
    if (!canOperate) return;
    setBusyId(store.id);
    try {
      const res =
        store.platform === 'SHOPIFY'
          ? await triggerShopifySync(store.id, 50)
          : await triggerWooCommerceSync(store.id, 50);
      await loadIntegrations();
      addToast({
        title: 'Store Synchronization Complete',
        message: res.message,
        tone: 'success',
      });
    } catch (err) {
      await loadIntegrations();
      addToast({
        title: `${store.platform} Sync Error`,
        message: err.message,
        tone: 'error',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnectStore = async (store) => {
    if (!canAdmin) return;
    setBusyId(store.id);
    try {
      await disconnectStoreConnection(store.id);
      await loadIntegrations();
      addToast({
        title: 'Store Disconnected',
        message: `Disconnected ${store.storeDomain} and scrubbed encrypted credentials.`,
        tone: 'info',
      });
    } catch (err) {
      addToast({ title: 'Disconnect Failed', message: err.message, tone: 'error' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-8" data-testid="integrations-page">
      <PageHeader
        eyebrow="Phase 2 · Encrypted Multi-Tenant Storefront Connectors"
        title="Storefront &"
        accentWord="Integrations"
        subtitle="Connect Shopify (GraphQL 2025-01 + OAuth / Custom App HMAC Webhooks) and WooCommerce (REST wc/v3 + X-WC-Webhook-Signature) directly into the Canonical Unified Order Intake pipeline."
        icon={PlugZap}
        iconTone="peri"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={loadIntegrations}>
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </Button>
            <Button variant="primary" size="sm" onClick={() => navigate('/app/intake')}>
              <Inbox className="w-3.5 h-3.5" /> Open Unified Order Intake
            </Button>
          </>
        }
      />

      <Hint>
        <strong>Zero-Plaintext Credential Security:</strong> Access tokens, WooCommerce consumer secrets, and webhook HMAC secrets are encrypted at rest with{' '}
        <code>AES-256-GCM</code> in PostgreSQL and are <strong>never</strong> returned to the browser. Webhooks verify raw byte HMAC-SHA256 signatures and enforce idempotent event deduplication + out-of-order timestamp protection.
      </Hint>

      {/* Connected Stores Table / Cards */}
      <section className="space-y-4">
        <SectionTitle
          title="Connected Workspace Storefronts"
          subtitle={`Active tenant store connections (${overview?.stores?.length || 0}) · Shopify API ${overview?.shopifyApiVersion || '2025-01'} · WooCommerce ${overview?.wooCommerceApiVersion || 'wc/v3'}`}
        />

        {loading ? (
          <div className="rounded-[22px] bg-white border border-[#DFE1F5] p-8 text-center text-[13px] text-[#7D87A3]">
            Loading PostgreSQL storefront connections…
          </div>
        ) : !overview?.stores?.length ? (
          <div className="rounded-[24px] bg-white border border-[#DFE1F5] p-8">
            <EmptyState
              title="No storefronts connected yet"
              description="Connect a Shopify or WooCommerce store below to enable verified webhook ingestion and paginated API order synchronization."
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {overview.stores.map((store) => (
              <div
                key={store.id}
                className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Store className="w-4 h-4 text-[#7584D6]" />
                      <h3 className="font-display text-[16px] font-extrabold text-[#465478]">
                        {store.storeName}
                      </h3>
                      <span className="text-[10.5px] font-mono font-bold px-2 py-0.5 rounded bg-[#EEF2FF] text-[#545C9E]">
                        {store.platform}
                      </span>
                    </div>
                    <div className="text-[12.5px] font-mono text-[#6A7594] mt-1">
                      {store.storeDomain}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <Badge value={store.connectionStatus} map={CONN_BADGE} />
                    <Badge value={store.webhookHealthStatus} map={HEALTH_BADGE} />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 rounded-[16px] bg-[#F9FAFE] border border-[#E7E9F7] p-3 text-[12px]">
                  <div>
                    <div className="text-[#7D87A3] text-[10.5px] uppercase font-display font-bold">
                      Orders Synced
                    </div>
                    <div className="font-display font-extrabold text-[#465478] text-[15px] num">
                      {store.ordersSyncedCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#7D87A3] text-[10.5px] uppercase font-display font-bold">
                      Last Sync
                    </div>
                    <div className="text-[#465478] font-semibold">
                      {store.lastSyncAt ? formatDateTime(store.lastSyncAt) : 'Never'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#7D87A3] text-[10.5px] uppercase font-display font-bold">
                      Last Webhook
                    </div>
                    <div className="text-[#465478] font-semibold">
                      {store.lastWebhookAt ? formatDateTime(store.lastWebhookAt) : 'Awaiting'}
                    </div>
                  </div>
                </div>

                <div className="text-[11.5px] text-[#6A7594] space-y-1">
                  <div>
                    <strong>Webhook Target:</strong>{' '}
                    <code className="font-mono bg-[#F4F5FC] px-1.5 py-0.5 rounded">
                      {store.webhookEndpointUrl}
                    </code>
                  </div>
                  <div>
                    <strong>Encrypted Vault:</strong> Token:{' '}
                    {store.hasAccessToken || store.hasApiCredentials ? 'Stored (AES-256-GCM)' : 'Not set'}{' '}
                    · Webhook Secret: {store.hasWebhookSecret ? 'Stored (AES-256-GCM)' : 'Not set'}
                  </div>
                  {store.lastErrorMessage && (
                    <div className="text-[#D13B56] font-semibold">
                      Last Error: {store.lastErrorMessage}
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-[#EEF0FA] flex flex-wrap items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canOperate || busyId === store.id || store.connectionStatus !== 'CONNECTED'}
                    onClick={() => handleSyncStore(store)}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />{' '}
                    {busyId === store.id ? 'Syncing…' : 'Sync Orders Now'}
                  </Button>
                  {store.connectionStatus !== 'DISCONNECTED' ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!canAdmin || busyId === store.id}
                      onClick={() => handleDisconnectStore(store)}
                    >
                      <Unplug className="w-3.5 h-3.5 text-[#D13B56]" /> Disconnect
                    </Button>
                  ) : (
                    <span className="text-[11.5px] text-[#7D87A3]">
                      Re-enter credentials below to reconnect
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Connect New Shopify or WooCommerce Store */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Shopify Connector Card */}
        <form
          onSubmit={handleShopifySubmit}
          className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <SectionTitle
              title="Connect Shopify Store"
              subtitle="Supports OAuth 2.0 installation flow or Custom App encrypted Admin API token + Webhook HMAC secret."
            />
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={shopifyMode === 'CUSTOM_APP' ? 'primary' : 'outline'}
              onClick={() => setShopifyMode('CUSTOM_APP')}
            >
              Custom App Credentials
            </Button>
            <Button
              type="button"
              size="sm"
              variant={shopifyMode === 'OAUTH' ? 'primary' : 'outline'}
              onClick={() => setShopifyMode('OAUTH')}
            >
              OAuth 2.0 Flow
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Shopify Domain (.myshopify.com) *">
              <input
                required
                className={inputClass}
                placeholder="your-brand.myshopify.com"
                value={shopifyForm.shopDomain}
                onChange={(e) => setShopifyForm({ ...shopifyForm, shopDomain: e.target.value })}
              />
            </Field>
            <Field label="Display Name">
              <input
                className={inputClass}
                placeholder="Your Brand India"
                value={shopifyForm.storeName}
                onChange={(e) => setShopifyForm({ ...shopifyForm, storeName: e.target.value })}
              />
            </Field>
          </div>

          {shopifyMode === 'CUSTOM_APP' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Admin API Access Token (Encrypted)">
                <input
                  type="password"
                  className={inputClass}
                  placeholder="shpat_..."
                  value={shopifyForm.adminAccessToken}
                  onChange={(e) =>
                    setShopifyForm({ ...shopifyForm, adminAccessToken: e.target.value })
                  }
                />
              </Field>
              <Field label="Webhook Signing Secret (HMAC) *">
                <input
                  type="password"
                  required
                  className={inputClass}
                  placeholder="Shopify webhook secret"
                  value={shopifyForm.webhookSecret}
                  onChange={(e) =>
                    setShopifyForm({ ...shopifyForm, webhookSecret: e.target.value })
                  }
                />
              </Field>
            </div>
          )}

          {oauthInitResult && (
            <div className="rounded-[14px] bg-[#EEF2FF] border border-[#DFE1F5] p-3.5 text-[12px] text-[#465478] space-y-1.5">
              <div className="font-bold">{oauthInitResult.setupInstructions}</div>
              {oauthInitResult.authorizationUrl && (
                <a
                  href={oauthInitResult.authorizationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-bold text-[#545C9E] underline"
                >
                  Continue to Shopify OAuth Consent <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!canAdmin || busyId === 'shopify-connect'}
          >
            <Link2 className="w-3.5 h-3.5" />{' '}
            {shopifyMode === 'OAUTH' ? 'Initiate Shopify OAuth' : 'Connect Encrypted Shopify Store'}
          </Button>
        </form>

        {/* WooCommerce Connector Card */}
        <form
          onSubmit={handleWooSubmit}
          className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-4"
        >
          <SectionTitle
            title="Connect WooCommerce Store"
            subtitle="Connect via WooCommerce REST API v3 consumer key/secret and X-WC-Webhook-Signature secret."
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Store Display Name *">
              <input
                required
                className={inputClass}
                placeholder="Jaipur Crafts WooStore"
                value={wooForm.storeName}
                onChange={(e) => setWooForm({ ...wooForm, storeName: e.target.value })}
              />
            </Field>
            <Field label="Store Domain / HTTPS URL *">
              <input
                required
                className={inputClass}
                placeholder="https://shop.jaipurcrafts.in"
                value={wooForm.storeUrl}
                onChange={(e) => setWooForm({ ...wooForm, storeUrl: e.target.value })}
              />
            </Field>
            <Field label="REST Consumer Key (ck_...) *">
              <input
                type="password"
                required
                className={inputClass}
                placeholder="ck_..."
                value={wooForm.consumerKey}
                onChange={(e) => setWooForm({ ...wooForm, consumerKey: e.target.value })}
              />
            </Field>
            <Field label="REST Consumer Secret (cs_...) *">
              <input
                type="password"
                required
                className={inputClass}
                placeholder="cs_..."
                value={wooForm.consumerSecret}
                onChange={(e) => setWooForm({ ...wooForm, consumerSecret: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Webhook Signing Secret (X-WC-Webhook-Signature)">
            <input
              type="password"
              className={inputClass}
              placeholder="Secret configured in WooCommerce -> Settings -> Advanced -> Webhooks"
              value={wooForm.webhookSecret}
              onChange={(e) => setWooForm({ ...wooForm, webhookSecret: e.target.value })}
            />
          </Field>

          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!canAdmin || busyId === 'woo-connect'}
          >
            <ShieldCheck className="w-3.5 h-3.5" /> Connect Encrypted WooCommerce Store
          </Button>
        </form>
      </div>

      {/* Webhook & Synchronization Audit History */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-4">
          <SectionTitle
            title="Verified Webhook Event Ledger"
            subtitle="Idempotent webhook tracking across orders/create, orders/updated, orders/cancelled, and fulfillments."
          />
          {!overview?.recentWebhookEvents?.length ? (
            <EmptyState
              title="No webhook deliveries recorded yet"
              description="Incoming HMAC-verified Shopify and WooCommerce webhooks will be logged here."
            />
          ) : (
            <div className="space-y-2">
              {overview.recentWebhookEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-[14px] border border-[#E7E9F7] bg-[#F9FAFE] p-3 flex items-center justify-between gap-2 text-[12px]"
                >
                  <div>
                    <div className="font-display font-bold text-[#465478]">
                      {ev.platform} · {ev.topic}
                    </div>
                    <div className="font-mono text-[11px] text-[#7D87A3]">
                      Event: {ev.webhookEventId} · Ext ID: {ev.externalResourceId || '—'}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="font-display font-bold text-[11px] text-[#17825B]">
                      {ev.processingStatus}
                    </span>
                    <div className="text-[10.5px] text-[#7D87A3]">
                      {formatDateTime(ev.receivedAt)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-4">
          <SectionTitle
            title="Store Synchronization History"
            subtitle="Paginated Shopify GraphQL and WooCommerce REST v3 synchronization runs."
          />
          {!overview?.recentSyncJobs?.length ? (
            <EmptyState
              title="No synchronization runs yet"
              description="Trigger 'Sync Orders Now' on a connected store to pull historical orders."
            />
          ) : (
            <div className="space-y-2">
              {overview.recentSyncJobs.map((job) => (
                <div
                  key={job.id}
                  className="rounded-[14px] border border-[#E7E9F7] bg-[#F9FAFE] p-3 flex items-center justify-between gap-2 text-[12px]"
                >
                  <div>
                    <div className="font-display font-bold text-[#465478]">{job.fileName}</div>
                    <div className="text-[11px] text-[#7D87A3]">
                      New: {job.successfulRecords} · Duplicates: {job.duplicateRecords} · Errors:{' '}
                      {job.failedRecords}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="font-display font-bold text-[11px] text-[#545C9E]">
                      {job.status}
                    </span>
                    <div className="text-[10.5px] text-[#7D87A3]">
                      {formatDateTime(job.createdAt)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
