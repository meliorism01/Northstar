import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { AppShell } from './layouts/AppShell';

const LandingPage = lazy(() => import('./pages/LandingPage').then((m) => ({ default: m.LandingPage })));
const RegisterPage = lazy(() => import('./pages/auth/RegisterPage').then((m) => ({ default: m.RegisterPage })));
const LoginPage = lazy(() => import('./pages/auth/LoginPage').then((m) => ({ default: m.LoginPage })));
const WorkspaceSelectPage = lazy(() =>
  import('./pages/auth/WorkspaceSelectPage').then((m) => ({ default: m.WorkspaceSelectPage }))
);
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })));
const OrderIntakePage = lazy(() => import('./pages/OrderIntakePage').then((m) => ({ default: m.OrderIntakePage })));
const CustomerGraphPage = lazy(() =>
  import('./pages/CustomerGraphPage').then((m) => ({ default: m.CustomerGraphPage }))
);
const CallingIntelligencePage = lazy(() =>
  import('./pages/CallingIntelligencePage').then((m) => ({ default: m.CallingIntelligencePage }))
);
const InterventionsPage = lazy(() =>
  import('./pages/InterventionsPage').then((m) => ({ default: m.InterventionsPage }))
);
const RescueCentrePage = lazy(() =>
  import('./pages/RescueCentrePage').then((m) => ({ default: m.RescueCentrePage }))
);
const NdrRecoveryPage = lazy(() => import('./pages/NdrRecoveryPage').then((m) => ({ default: m.NdrRecoveryPage })));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })));
const FinancialIntelligencePage = lazy(() =>
  import('./pages/FinancialIntelligencePage').then((m) => ({ default: m.FinancialIntelligencePage }))
);
const IntegrationsPage = lazy(() =>
  import('./pages/IntegrationsPage').then((m) => ({ default: m.IntegrationsPage }))
);
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const VoiceLabPage = lazy(() => import('./pages/dev/VoiceLabPage').then((m) => ({ default: m.VoiceLabPage })));

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="min-h-[40vh] flex items-center justify-center text-[13px] font-medium text-[#667397]"
    >
      Loading workspace module…
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<RouteLoadingFallback />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/workspaces"
            element={
              <ProtectedRoute requireWorkspace={false}>
                <WorkspaceSelectPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/app"
            element={
              <ProtectedRoute requireWorkspace={true}>
                <AppShell />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/app/dashboard" replace />} />
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="orders" element={<OrdersPage />} />
            <Route path="intake" element={<OrderIntakePage />} />
            <Route path="interventions" element={<InterventionsPage />} />
            <Route path="calling" element={<CallingIntelligencePage />} />
            <Route path="graph" element={<CustomerGraphPage />} />
            <Route path="rescue" element={<RescueCentrePage />} />
            <Route path="ndr" element={<NdrRecoveryPage />} />
            <Route path="analytics" element={<AnalyticsPage />} />
            <Route path="financial" element={<FinancialIntelligencePage />} />
            <Route path="integrations" element={<IntegrationsPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route
            path="/dev/voice-lab"
            element={
              <ProtectedRoute requireWorkspace={true} minimumRole="ADMIN">
                <VoiceLabPage />
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
