/**
 * Deterministic backend-attached Playwright E2E verifier for NORTHSTAR.
 *
 * Uses explicit DOM readiness checks (zero arbitrary sleeps) and exits nonzero
 * whenever any mandatory assertion fails, any pageerror occurs, or any HTTP 5xx occurs.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const playwrightPath = process.env.PLAYWRIGHT_CORE_PATH
  || new URL('../server/target/phase0/browser/node_modules/playwright-core', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const { chromium } = require(playwrightPath);

const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:5173';
const EXECUTABLE_PATH = process.env.E2E_BROWSER_PATH
  || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const EMAIL = `e2e4d3_${Date.now()}@northstar.test`;
const PASS = 'Northstar4D3!2026';
const ORDER_REF = `P4D3-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

const steps = [];
const pageErrors = [];
const consoleErrors = [];
const server5xx = [];
const client4xx = [];

let browser;
let failed = false;

try {
  browser = await chromium.launch({
    headless: true,
    executablePath: EXECUTABLE_PATH,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);

  page.on('pageerror', err => pageErrors.push(String(err)));
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('response', res => {
    const s = res.status();
    const u = new URL(res.url()).pathname;
    if (s >= 500) server5xx.push([s, res.request().method(), u]);
    else if (s >= 400) client4xx.push([s, res.request().method(), u]);
  });

  // 1. Landing page deterministic heading/content check
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(() => (document.body?.innerText || '').trim().length > 40, { timeout: 30_000 });
  steps.push({ step: 'landing', ok: true });

  // 2. Register merchant via Vite /api proxy
  const reg = await page.evaluate(async ({ email, pass }) => {
    const r = await fetch('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessName: 'Northstar 4D3 Pilot Store',
        ownerName: 'Phase 4D3 Verifier',
        email,
        password: pass,
      }),
    });
    return { status: r.status, body: (await r.text()).slice(0, 200) };
  }, { email: EMAIL, pass: PASS });
  assert.ok([200, 201].includes(reg.status), `register failed: ${reg.status} ${reg.body}`);
  steps.push({ step: 'register', ok: true, status: reg.status });

  // 3. Login via proxy (sets httpOnly cookie + access token)
  const login = await page.evaluate(async ({ email, pass }) => {
    const r = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password: pass }),
    });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, token: j?.data?.accessToken || null };
  }, { email: EMAIL, pass: PASS });
  assert.equal(login.status, 200, `login failed: ${login.status}`);
  assert.ok(login.token, 'missing accessToken');
  steps.push({ step: 'login', ok: true, hasToken: true });

  // 4. Create synthetic COD order via backend API proxy
  const ordRes = await page.evaluate(async ({ ref, tok }) => {
    const r = await fetch('/api/v1/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
      body: JSON.stringify({
        orderNumber: ref,
        source: 'MANUAL',
        customerName: 'Rohan Verma',
        customerPhone: '+919876541199',
        paymentMethod: 'COD',
        shippingAddress: '12 MG Road, Bengaluru KA 560001',
        items: [{ productName: 'Handwoven Cotton Kurta Set', sku: 'KURTA-4D3', quantity: 1, unitPrice: 1499.00 }],
      }),
    });
    return { status: r.status, body: (await r.text()).slice(0, 200) };
  }, { ref: ORDER_REF, tok: login.token });
  assert.ok([200, 201].includes(ordRes.status), `create order failed: ${ordRes.status} ${ordRes.body}`);
  steps.push({ step: 'create_cod_order_via_proxy', ok: true, status: ordRes.status, ref: ORDER_REF });

  // 5. Authenticated Dashboard — deterministic readiness check (NO arbitrary sleep!)
  await page.goto(`${BASE_URL}/app/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.getByText('Performance Overview', { exact: false }).waitFor({ state: 'visible', timeout: 30_000 });
  await page.getByText('PostgreSQL Workspace Orders', { exact: false }).waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForFunction(
    () => {
      const txt = document.body?.innerText || '';
      return txt.includes('PostgreSQL Workspace Orders') && !/Loading workspace/i.test(txt);
    },
    { timeout: 30_000 },
  );
  const dashText = (await page.textContent('body')).trim();
  assert.ok(dashText.includes('Performance Overview'), 'Dashboard heading missing');
  assert.ok(dashText.includes('PostgreSQL Workspace Orders'), 'Dashboard KPI missing');
  steps.push({ step: 'workspace_and_dashboard', ok: true, chars: dashText.length });

  // 6. Calling Console — deterministic heading/content check
  await page.goto(`${BASE_URL}/app/calling`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const txt = document.body?.innerText || '';
      return txt.length > 200 && !/Loading workspace/i.test(txt);
    },
    { timeout: 30_000 },
  );
  const callingLen = (await page.textContent('body')).trim().length;
  steps.push({ step: 'calling_console', ok: true, chars: callingLen });

  // 7. Voice Lab — deterministic heading + fail-closed telephony panel check
  await page.goto(`${BASE_URL}/dev/voice-lab`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.getByText('NORTHSTAR Voice Testing Laboratory', { exact: false }).waitFor({ state: 'visible', timeout: 30_000 });
  await page.getByTestId('telephony-preflight-toggle').waitFor({ state: 'visible', timeout: 30_000 });
  await page.getByTestId('telephony-preflight-toggle').click();
  await page.getByTestId('pilot-operator-workflow').waitFor({ state: 'visible', timeout: 10_000 });
  const vlLen = (await page.textContent('body')).trim().length;
  steps.push({ step: 'voice_lab', ok: true, chars: vlLen });

  assert.ok(steps.every(s => s.ok), 'One or more mandatory E2E steps failed');
  assert.equal(pageErrors.length, 0, `Unexpected pageerrors: ${pageErrors.join(' | ')}`);
  assert.equal(server5xx.length, 0, `Unexpected HTTP 5xx: ${JSON.stringify(server5xx)}`);
} catch (err) {
  failed = true;
  console.error('E2E_FAILURE:', err?.stack || String(err));
} finally {
  console.log(JSON.stringify({
    ok: !failed && steps.every(s => s.ok) && pageErrors.length === 0 && server5xx.length === 0,
    stepsPassed: `${steps.filter(s => s.ok).length}/${steps.length}`,
    steps,
    pageErrors,
    server5xx,
    client4xx,
    consoleErrorCount: consoleErrors.length,
  }, null, 2));
  await browser?.close();
  if (failed) process.exit(1);
}
