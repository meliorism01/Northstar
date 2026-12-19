import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  PhoneCall,
  PhoneForwarded,
  PhoneOff,
  PhoneMissed,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  UserCheck,
  RefreshCw,
  Search,
  SlidersHorizontal,
  ShieldCheck,
  MessageSquare,
  Clock,
  ArrowUpRight,
  Settings2,
  Play,
  Square,
  ChevronLeft,
  ChevronRight,
  Sparkles,
} from 'lucide-react';
import {
  PageHeader,
  Button,
  IconTile,
  Drawer,
  Modal,
  Field,
  inputClass,
  EmptyState,
} from '../components/ui/Primitives';
import {
  fetchCallingOverview,
  fetchCallingSessions,
  fetchCallingSessionDetail,
  retryCallingSession,
  stopCallingSession,
  escalateCallingSession,
  simulateCallingOutcome,
  syncEligibleCodOrders,
  fetchCallingConfiguration,
  updateCallingConfiguration,
  fetchCallingActionSummary,
  fetchCallingActions,
  scheduleCallingCallback,
  approveCallingCancellation,
  approveCallingAddressChange,
  approveCallingOptOut,
  assignCallingEscalation,
  resolveCallingEscalation,
  rejectCallingBusinessAction,
} from '../services/api/callingApi';
import { useAuthStore, hasMinimumRole } from '../store/useAuthStore';
import { useOrdexaStore } from '../store/useOrdexaStore';
import { formatINR, formatDateTime } from '../utils/formatters';

const STATUS_STYLE = {
  QUEUED: 'bg-[#EEF2FF] text-[#545C9E] border-[#DFE1F5]',
  DISPATCHING: 'bg-[#EEFBFF] text-[#0E7490] border-[#CCF2FE]',
  IN_PROGRESS: 'bg-[#EEFBFF] text-[#0E7490] border-[#CCF2FE]',
  RETRY_SCHEDULED: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  COMPLETED: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  ESCALATED: 'bg-[#F6F5FF] text-[#6D28D9] border-[#E6E5FD]',
  STOPPED: 'bg-[#F1F2F9] text-[#5C6888] border-[#DFE1F5]',
  FAILED: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
};

const OUTCOME_STYLE = {
  CONFIRMED: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  REJECTED: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
  CANCELLATION_REQUESTED: 'bg-[#FFF5F0] text-[#CC3F14] border-[#FFE4D8]',
  NO_ANSWER: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  BUSY: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  UNCERTAIN: 'bg-[#F1F2F9] text-[#465478] border-[#DFE1F5]',
  INVALID_NUMBER: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
  HUMAN_ESCALATION: 'bg-[#F6F5FF] text-[#6D28D9] border-[#E6E5FD]',
  CALL_FAILED: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
};

const RISK_STYLE = {
  LOW: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  MEDIUM: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  HIGH: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
};

const ACTION_STATUS_STYLE = {
  PENDING_REVIEW: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  SCHEDULED: 'bg-[#EEFBFF] text-[#0E7490] border-[#CCF2FE]',
  APPLIED_AUTOMATICALLY: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  APPROVED: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  RESOLVED: 'bg-[#EEF2FF] text-[#545C9E] border-[#DFE1F5]',
  REJECTED: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
  SUPERSEDED: 'bg-[#F1F2F9] text-[#5C6888] border-[#DFE1F5]',
  CANCELLED: 'bg-[#F1F2F9] text-[#5C6888] border-[#DFE1F5]',
};

const ACTION_TYPE_STYLE = {
  COD_CONFIRMATION: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  CALLBACK_REQUEST: 'bg-[#EEFBFF] text-[#0E7490] border-[#CCF2FE]',
  CANCELLATION_REQUEST: 'bg-[#FFF5F0] text-[#CC3F14] border-[#FFE4D8]',
  DELIVERY_DISPUTE: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
  ADDRESS_CHANGE_REQUEST: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  OPT_OUT: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
  WRONG_RECIPIENT: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
  HUMAN_ESCALATION: 'bg-[#F6F5FF] text-[#6D28D9] border-[#E6E5FD]',
  CLARIFICATION_REQUIRED: 'bg-[#F6F5FF] text-[#6D28D9] border-[#E6E5FD]',
};

function BadgePill({ text, map = {}, fallback = 'bg-[#F1F2F9] text-[#465478] border-[#DFE1F5]' }) {
  if (!text) return <span className="text-[12px] text-[#8891AA]">—</span>;
  const cls = map[text] || fallback;
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-display font-bold border ${cls}`}>
      {String(text).replace(/_/g, ' ')}
    </span>
  );
}

export function CallingIntelligencePage() {
  const currentRole = useAuthStore((s) => s.currentRole);
  const addToast = useOrdexaStore((s) => s.addToast);
  const canOperate = hasMinimumRole(currentRole, 'OPERATOR');
  const canConfigure = hasMinimumRole(currentRole, 'ADMIN');

  const [overview, setOverview] = useState(null);
  const [overviewLoading, setOverviewLoading] = useState(true);

  const [queuePage, setQueuePage] = useState(null);
  const [queueLoading, setQueueLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [riskFilter, setRiskFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(0);

  // Selected session detail drawer
  const [selectedSessionId, setSelectedSessionId] = useState(null);
  const [sessionDetail, setSessionDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTab, setDetailTab] = useState('transcript');
  const [actionBusy, setActionBusy] = useState(false);
  const [stopOptOut, setStopOptOut] = useState(false);
  const [simulationPreview, setSimulationPreview] = useState(null);

  // Configuration modal
  const [configOpen, setConfigOpen] = useState(false);
  const [configForm, setConfigForm] = useState(null);
  const [configSaving, setConfigSaving] = useState(false);

  // Phase 3D: Business Action & Human Escalation Console state
  const [workspaceView, setWorkspaceView] = useState('queue');
  const [actionSummary, setActionSummary] = useState(null);
  const [actionsPage, setActionsPage] = useState(null);
  const [actionsLoading, setActionsLoading] = useState(true);
  const [actionTypeFilter, setActionTypeFilter] = useState('');
  const [actionStatusFilter, setActionStatusFilter] = useState('');
  const [actionSearch, setActionSearch] = useState('');
  const [actionPageIdx, setActionPageIdx] = useState(0);

  // Selected Business Action Review Modal state
  const [selectedAction, setSelectedAction] = useState(null);
  const [callbackWindowDraft, setCallbackWindowDraft] = useState('EVENING');
  const [verifiedAddressDraft, setVerifiedAddressDraft] = useState('');
  const [addressScheduleCallbackDraft, setAddressScheduleCallbackDraft] = useState(false);
  const [escalationOutcomeDraft, setEscalationOutcomeDraft] = useState('CONFIRMED_BY_HUMAN');
  const [actionNoteDraft, setActionNoteDraft] = useState('');

  const openActionReviewModal = useCallback((act) => {
    setSelectedAction(act);
    setCallbackWindowDraft(act?.callbackPreference || 'EVENING');
    setVerifiedAddressDraft(act?.verifiedShippingAddress || act?.currentShippingAddress || '');
    setAddressScheduleCallbackDraft(false);
    setEscalationOutcomeDraft(
      act?.actionType === 'WRONG_RECIPIENT' ? 'WRONG_RECIPIENT_CONFIRMED' : 'CONFIRMED_BY_HUMAN'
    );
    setActionNoteDraft('');
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    setErrorMsg('');
    setOverviewLoading(true);
    setQueueLoading(true);
    setActionsLoading(true);
    try {
      const [ov, q, actSum, acts] = await Promise.all([
        fetchCallingOverview(),
        fetchCallingSessions({
          search,
          status: statusFilter || undefined,
          outcome: outcomeFilter || undefined,
          riskBand: riskFilter || undefined,
          fromDate: fromDate ? new Date(`${fromDate}T00:00:00Z`).toISOString() : undefined,
          toDate: toDate ? new Date(`${toDate}T23:59:59Z`).toISOString() : undefined,
          page,
          size: 15,
          sortBy: 'createdAt',
          sortDir: 'desc',
        }),
        fetchCallingActionSummary(),
        fetchCallingActions({
          actionType: actionTypeFilter || undefined,
          status: actionStatusFilter || undefined,
          search: actionSearch || undefined,
          page: actionPageIdx,
          size: 15,
        }),
      ]);
      setOverview(ov);
      setQueuePage(q);
      setActionSummary(actSum);
      setActionsPage(acts);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to load Calling Intelligence data');
    } finally {
      setOverviewLoading(false);
      setQueueLoading(false);
      setActionsLoading(false);
    }
  }, [
    search,
    statusFilter,
    outcomeFilter,
    riskFilter,
    fromDate,
    toDate,
    page,
    actionTypeFilter,
    actionStatusFilter,
    actionSearch,
    actionPageIdx,
  ]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const openSessionDetail = useCallback(async (sessionId) => {
    setSelectedSessionId(sessionId);
    setSimulationPreview(null);
    setDetailLoading(true);
    try {
      const detail = await fetchCallingSessionDetail(sessionId);
      setSessionDetail(detail);
    } catch (err) {
      addToast({
        title: 'Unable to load call details',
        message: err?.message || 'Request failed',
        tone: 'danger',
      });
    } finally {
      setDetailLoading(false);
    }
  }, [addToast]);

  const handleSyncEligible = async () => {
    setActionBusy(true);
    try {
      const res = await syncEligibleCodOrders(true);
      addToast({
        title: 'COD Queue Synchronized',
        message: `Enrolled ${res.newlyEnrolledCount} unverified COD order(s) (${res.alreadyEnrolledCount} already in queue).`,
        tone: 'success',
      });
      await loadWorkspaceData();
    } catch (err) {
      addToast({ title: 'Sync failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleRetry = async (sessionId) => {
    setActionBusy(true);
    try {
      const updated = await retryCallingSession(sessionId, {});
      setSessionDetail(updated);
      addToast({ title: 'Call Initiated', message: 'Outbound COD verification attempt started.', tone: 'success' });
      await loadWorkspaceData();
    } catch (err) {
      addToast({ title: 'Retry blocked', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleStopCalls = async (sessionId) => {
    setActionBusy(true);
    try {
      const updated = await stopCallingSession(sessionId, {
        reason: stopOptOut ? 'Customer DNC opt-out recorded by operator' : 'Stopped manually by merchant operator',
        optOutCustomer: stopOptOut,
      });
      setSessionDetail(updated);
      addToast({ title: 'Future Calls Stopped', message: 'Automated retries disabled for this order.', tone: 'info' });
      await loadWorkspaceData();
    } catch (err) {
      addToast({ title: 'Stop action failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleEscalate = async (sessionId) => {
    setActionBusy(true);
    try {
      const updated = await escalateCallingSession(sessionId, {
        reason: 'Escalated to human operations specialist from Calling Intelligence console',
      });
      setSessionDetail(updated);
      addToast({ title: 'Escalated to Human', message: 'Routed to support specialist queue.', tone: 'info' });
      await loadWorkspaceData();
    } catch (err) {
      addToast({ title: 'Escalation failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleSimulateOutcome = async (sessionId, outcome) => {
    setActionBusy(true);
    setSimulationPreview(null);
    try {
      const result = await simulateCallingOutcome(sessionId, { outcome });
      setSimulationPreview({ sessionId, result });
    } catch (err) {
      addToast({ title: 'Simulation failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const openConfigModal = async () => {
    try {
      const cfg = await fetchCallingConfiguration();
      setConfigForm({
        ...cfg,
        supportedLanguagesText: (cfg.supportedLanguages || []).join(','),
      });
      setConfigOpen(true);
    } catch (err) {
      addToast({ title: 'Failed to load settings', message: err?.message || 'Error', tone: 'danger' });
    }
  };

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    if (!configForm) return;
    setConfigSaving(true);
    try {
      await updateCallingConfiguration({
        enabled: Boolean(configForm.enabled),
        provider: configForm.provider,
        defaultLanguage: configForm.defaultLanguage,
        supportedLanguages: configForm.supportedLanguagesText || 'hi-IN,en-IN',
        maxAttempts: Number(configForm.maxAttempts),
        retryBackoffMinutes1: Number(configForm.retryBackoffMinutes1),
        retryBackoffMinutes2: Number(configForm.retryBackoffMinutes2),
        callTimeoutSeconds: Number(configForm.callTimeoutSeconds),
        dndStartHourIst: Number(configForm.dndStartHourIst),
        dndEndHourIst: Number(configForm.dndEndHourIst),
        autoConfirmOrderOnYes: Boolean(configForm.autoConfirmOrderOnYes),
        autoCancelOrderOnRequest: Boolean(configForm.autoCancelOrderOnRequest),
      });
      setConfigOpen(false);
      addToast({ title: 'Configuration Saved', message: 'Merchant calling policy updated.', tone: 'success' });
      await loadWorkspaceData();
    } catch (err) {
      addToast({ title: 'Save failed', message: err?.message || 'Validation error', tone: 'danger' });
    } finally {
      setConfigSaving(false);
    }
  };

  const refreshAfterActionExecution = async (updatedAction, title, message, tone = 'success') => {
    await loadWorkspaceData();
    if (selectedSessionId) {
      try {
        const refreshedSession = await fetchCallingSessionDetail(selectedSessionId);
        setSessionDetail(refreshedSession);
      } catch {
        // Keep existing drawer state if session refresh fails transiently
      }
    }
    setSelectedAction(updatedAction);
    addToast({ title, message, tone });
  };

  const handleScheduleCallbackAction = async () => {
    if (!selectedAction) return;
    setActionBusy(true);
    try {
      const updated = await scheduleCallingCallback(selectedAction.actionId, {
        preferredWindow: callbackWindowDraft || 'EVENING',
        expectedOrderVersion: selectedAction.currentOrderVersion,
        note: actionNoteDraft || undefined,
      });
      await refreshAfterActionExecution(
        updated,
        'Callback Scheduled',
        `Scheduled callback (${updated.callbackPreference || callbackWindowDraft}) for ${updated.orderNumber} within merchant calling window.`
      );
    } catch (err) {
      addToast({ title: 'Callback scheduling blocked', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleApproveCancellationAction = async () => {
    if (!selectedAction) return;
    setActionBusy(true);
    try {
      const updated = await approveCallingCancellation(selectedAction.actionId, {
        expectedOrderVersion: selectedAction.currentOrderVersion,
        note: actionNoteDraft || 'Approved cancellation after operator review',
      });
      await refreshAfterActionExecution(
        updated,
        'Order Cancelled',
        `Order ${updated.orderNumber} transitioned to CANCELLED and post-call RTO/NBIE updated.`
      );
    } catch (err) {
      addToast({ title: 'Cancellation approval failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleApproveAddressAction = async () => {
    if (!selectedAction) return;
    setActionBusy(true);
    try {
      const updated = await approveCallingAddressChange(selectedAction.actionId, {
        expectedOrderVersion: selectedAction.currentOrderVersion,
        verifiedShippingAddress: verifiedAddressDraft,
        scheduleVerificationCallback: addressScheduleCallbackDraft,
        note: actionNoteDraft || 'Verified shipping address applied by operator',
      });
      await refreshAfterActionExecution(
        updated,
        'Shipping Address Updated',
        `Updated shipping address on ${updated.orderNumber} (RTO V2 score: ${updated.rtoRiskScore ?? '—'}).`
      );
    } catch (err) {
      addToast({ title: 'Address approval failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleApproveOptOutAction = async () => {
    if (!selectedAction) return;
    setActionBusy(true);
    try {
      const updated = await approveCallingOptOut(selectedAction.actionId, {
        note: actionNoteDraft || 'Workspace customer DNC opt-out verified and enforced',
      });
      await refreshAfterActionExecution(
        updated,
        'Customer Opt-Out Enforced',
        `Enforced workspace Do-Not-Call across Calling, NBIE, and WhatsApp for ${updated.customerName}.`,
        'info'
      );
    } catch (err) {
      addToast({ title: 'Opt-out enforcement failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleClaimEscalationAction = async () => {
    if (!selectedAction) return;
    setActionBusy(true);
    try {
      const updated = await assignCallingEscalation(selectedAction.actionId, {
        slaMinutes: 30,
        note: actionNoteDraft || 'Claimed by specialist from Calling Intelligence console',
      });
      await refreshAfterActionExecution(
        updated,
        'Escalation Claimed',
        `Assigned ${updated.orderNumber} to ${updated.assignedToName || 'you'}.`,
        'info'
      );
    } catch (err) {
      addToast({ title: 'Assignment failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleResolveEscalationAction = async () => {
    if (!selectedAction) return;
    setActionBusy(true);
    try {
      const updated = await resolveCallingEscalation(selectedAction.actionId, {
        outcome: escalationOutcomeDraft,
        expectedOrderVersion: selectedAction.currentOrderVersion,
        note: actionNoteDraft.trim() || `Resolved by specialist (${escalationOutcomeDraft})`,
      });
      await refreshAfterActionExecution(
        updated,
        'Escalation Resolved',
        `Resolved ${updated.orderNumber} (${escalationOutcomeDraft.replace(/_/g, ' ')}).`
      );
    } catch (err) {
      addToast({ title: 'Escalation resolution failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleRejectBusinessAction = async () => {
    if (!selectedAction) return;
    setActionBusy(true);
    try {
      const updated = await rejectCallingBusinessAction(selectedAction.actionId, {
        note: actionNoteDraft.trim() || 'Proposal rejected after operator review without order mutation',
      });
      await refreshAfterActionExecution(
        updated,
        'Proposal Rejected',
        `Marked ${updated.actionType.replace(/_/g, ' ')} as REJECTED without mutating canonical order state.`,
        'info'
      );
    } catch (err) {
      addToast({ title: 'Rejection failed', message: err?.message || 'Error', tone: 'danger' });
    } finally {
      setActionBusy(false);
    }
  };

  const kpiCards = [
    {
      label: 'COD Orders Requiring Verification',
      value: overview?.totalCodOrdersRequiringVerification ?? '—',
      sub: `${overview?.callsQueuedOrScheduled ?? 0} currently queued / scheduled`,
      icon: PhoneCall,
      tone: 'peri',
      color: 'text-[#465478]',
    },
    {
      label: 'Calls Initiated',
      value: overview?.callsInitiated ?? '—',
      sub: 'Total outbound dial attempts',
      icon: PhoneForwarded,
      tone: 'cyan',
      color: 'text-[#0E7490]',
    },
    {
      label: 'Calls Completed',
      value: overview?.callsCompleted ?? '—',
      sub: `${overview?.escalatedCalls ?? 0} escalated to human`,
      icon: UserCheck,
      tone: 'indigo',
      color: 'text-[#545C9E]',
    },
    {
      label: 'Confirmed Orders',
      value: overview?.confirmedOrders ?? '—',
      sub: 'Verified COD intent & address',
      icon: CheckCircle2,
      tone: 'emerald',
      color: 'text-[#17825B]',
    },
    {
      label: 'Rejected Orders',
      value: overview?.rejectedOrders ?? '—',
      sub: 'Buyer denied placing order',
      icon: XCircle,
      tone: 'rose',
      color: 'text-[#D13B56]',
    },
    {
      label: 'Unanswered Calls',
      value: overview?.unansweredCalls ?? '—',
      sub: 'No answer / busy (neutral signal)',
      icon: PhoneMissed,
      tone: 'amber',
      color: 'text-[#B45309]',
    },
    {
      label: 'Cancellation Requests',
      value: overview?.cancellationRequests ?? '—',
      sub: 'Pre-dispatch buyer cancellations',
      icon: PhoneOff,
      tone: 'coral',
      color: 'text-[#CC3F14]',
    },
    {
      label: 'Failed / Invalid Calls',
      value: overview?.failedCalls ?? '—',
      sub: 'Invalid numbers or trunk errors',
      icon: AlertTriangle,
      tone: 'rose',
      color: 'text-[#D13B56]',
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="AI Voice Verification · Hindi & English"
        title="Calling Intelligence"
        description="Automated outbound voice verification for every eligible Cash-on-Delivery order—independent of RTO risk score—with structured outcomes, transcripts, and 4-pillar risk feedback."
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            {canOperate && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleSyncEligible}
                loading={actionBusy}
              >
                <RefreshCw className="w-3.5 h-3.5" /> Sync Eligible COD Orders
              </Button>
            )}
            {canConfigure && (
              <Button variant="secondary" size="sm" onClick={openConfigModal}>
                <Settings2 className="w-3.5 h-3.5" /> Calling Policy
              </Button>
            )}
          </div>
        }
      />

      {/* Universal COD Invariant & Quiet-Hours Window Strip */}
      <div className="rescale-card px-5 py-3.5 border border-[#DFE1F5] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <IconTile icon={ShieldCheck} tone="emerald" size="sm" />
          <div className="text-[13px] text-[#465478]">
            <strong className="font-display font-extrabold">Universal COD Verification Active:</strong>{' '}
            Every eligible COD order (Low, Medium, and High RTO risk) enters the calling workflow automatically.
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] font-display font-bold">
          <span className="px-3 py-1 rounded-full bg-[#F4F5FC] text-[#545C9E] border border-[#DFE1F5]">
            Provider: {overview?.activeProvider || 'SANDBOX'}
          </span>
          <span
            className={`px-3 py-1 rounded-full border ${
              overview?.inDndWindowNow
                ? 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]'
                : 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]'
            }`}
          >
            {overview?.inDndWindowNow
              ? 'Quiet-Hours Window Active (Deferring to Next Open Slot)'
              : 'Merchant Calling Window Open (09:05–21:00)'}
          </span>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-[18px] bg-[#FFF0F2] border border-[#FECDD6] px-4 py-3 flex items-center justify-between gap-3 text-[13px] text-[#D13B56]">
          <span>{errorMsg}</span>
          <Button variant="outline" size="xs" onClick={loadWorkspaceData}>
            Retry
          </Button>
        </div>
      )}

      {/* 8 Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {kpiCards.map((kpi) => (
          <div
            key={kpi.label}
            className="rescale-card rescale-card-hover min-h-[112px] px-4 py-3.5 flex items-center gap-3.5 border border-[#E3E6FA]"
          >
            <IconTile icon={kpi.icon} tone={kpi.tone} size="md" />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11.5px] font-display font-extrabold uppercase tracking-[0.06em] text-[#5C6888] truncate">
                  {kpi.label}
                </span>
                <span className={`font-display text-[24px] font-black num leading-none shrink-0 ${kpi.color}`}>
                  {overviewLoading ? '…' : kpi.value}
                </span>
              </div>
              <div className="text-[12px] text-[#6E7896] truncate mt-1.5">{kpi.sub}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Workspace Queue Switcher: COD Calling Queue vs Business Action & Review Queue */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-full bg-[#F1F2F9] p-1 border border-[#DFE1F5]">
          <button
            type="button"
            data-testid="tab-calling-queue"
            onClick={() => setWorkspaceView('queue')}
            className={`px-4 py-1.5 rounded-full text-[12.5px] font-display font-bold transition-colors ${
              workspaceView === 'queue'
                ? 'bg-white text-[#465478] shadow-sm'
                : 'text-[#6E7896] hover:text-[#465478]'
            }`}
          >
            COD Calling Queue ({queuePage?.totalElements ?? 0})
          </button>
          <button
            type="button"
            data-testid="tab-business-actions"
            onClick={() => setWorkspaceView('actions')}
            className={`inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-[12.5px] font-display font-bold transition-colors ${
              workspaceView === 'actions'
                ? 'bg-white text-[#465478] shadow-sm'
                : 'text-[#6E7896] hover:text-[#465478]'
            }`}
          >
            <span>Business Action & Escalation Queue</span>
            <span
              data-testid="pending-actions-badge"
              className={`px-2 py-0.5 rounded-full text-[11px] font-mono ${
                (actionSummary?.pendingReviewCount ?? 0) > 0
                  ? 'bg-[#FFF7ED] text-[#B45309] border border-[#FDE6C9]'
                  : 'bg-[#EEFCF6] text-[#17825B] border border-[#CCF4E3]'
              }`}
            >
              {actionSummary?.pendingReviewCount ?? 0} pending
            </span>
          </button>
        </div>

        {(actionSummary?.slaBreachedCount ?? 0) > 0 && (
          <span className="px-3 py-1 rounded-full text-[11.5px] font-display font-bold bg-[#FFF0F2] text-[#D13B56] border border-[#FECDD6]">
            {actionSummary.slaBreachedCount} Action(s) Past SLA
          </span>
        )}
      </div>

      {workspaceView === 'actions' && (
        <div className="rescale-card p-5 border border-[#E3E6FA] space-y-4" data-testid="business-actions-panel">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[17px] font-extrabold text-[#465478]">
                Post-Call Business Action & Human Escalation Queue
              </h2>
              <p className="text-[12.5px] text-[#7C86A2]">
                Authoritative operator workflows for callbacks, cancellation & address approvals, workspace DNC opt-outs, and specialist escalations with live RTO V2 & NBIE provenance.
              </p>
            </div>
            <Button variant="ghost" size="xs" onClick={loadWorkspaceData}>
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </Button>
          </div>

          {/* Summary Strip */}
          <div
            data-testid="action-summary-strip"
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-[12px]"
          >
            {[
              { label: 'Pending Review', val: actionSummary?.pendingReviewCount ?? 0, tone: 'text-[#B45309]' },
              { label: 'Callback Requests', val: actionSummary?.pendingCallbacksCount ?? 0, sub: `${actionSummary?.scheduledCallbacksCount ?? 0} scheduled`, tone: 'text-[#0E7490]' },
              { label: 'Cancellations / Disputes', val: actionSummary?.pendingCancellationsCount ?? 0, tone: 'text-[#CC3F14]' },
              { label: 'Address Reviews', val: actionSummary?.pendingAddressReviewsCount ?? 0, tone: 'text-[#B45309]' },
              { label: 'DNC Opt-Outs', val: actionSummary?.pendingOptOutsCount ?? 0, tone: 'text-[#D13B56]' },
              { label: 'Human Escalations', val: actionSummary?.pendingHumanEscalationsCount ?? 0, sub: `${actionSummary?.resolvedCount ?? 0} resolved`, tone: 'text-[#6D28D9]' },
            ].map((item) => (
              <div key={item.label} className="rounded-2xl bg-[#F9FAFB] border border-[#E6E9F8] px-3.5 py-2.5">
                <div className="text-[10.5px] font-display font-extrabold uppercase tracking-wider text-[#7C86A2]">
                  {item.label}
                </div>
                <div className={`font-display text-[20px] font-black num mt-0.5 ${item.tone}`}>
                  {item.val}
                </div>
                {item.sub && <div className="text-[11px] text-[#8891AA]">{item.sub}</div>}
              </div>
            ))}
          </div>

          {/* Action Filters */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="relative">
              <Search className="w-4 h-4 text-[#8891AA] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                data-testid="filter-action-search"
                value={actionSearch}
                onChange={(e) => {
                  setActionSearch(e.target.value);
                  setActionPageIdx(0);
                }}
                placeholder="Search order ID, buyer, or phone…"
                className={`${inputClass} pl-9`}
              />
            </div>
            <select
              data-testid="filter-action-type"
              value={actionTypeFilter}
              onChange={(e) => {
                setActionTypeFilter(e.target.value);
                setActionPageIdx(0);
              }}
              className={inputClass}
            >
              <option value="">All Action Types</option>
              <option value="CALLBACK_REQUEST">Callback Request</option>
              <option value="CANCELLATION_REQUEST">Cancellation Request</option>
              <option value="DELIVERY_DISPUTE">Delivery Dispute</option>
              <option value="ADDRESS_CHANGE_REQUEST">Address Change Request</option>
              <option value="OPT_OUT">Customer Opt-Out</option>
              <option value="HUMAN_ESCALATION">Human Escalation</option>
              <option value="WRONG_RECIPIENT">Wrong Recipient</option>
              <option value="CLARIFICATION_REQUIRED">Clarification Required</option>
              <option value="COD_CONFIRMATION">Auto-Confirmed COD</option>
            </select>
            <select
              data-testid="filter-action-status"
              value={actionStatusFilter}
              onChange={(e) => {
                setActionStatusFilter(e.target.value);
                setActionPageIdx(0);
              }}
              className={inputClass}
            >
              <option value="">All Action Statuses</option>
              <option value="PENDING_REVIEW">Pending Review</option>
              <option value="SCHEDULED">Scheduled Callback</option>
              <option value="APPROVED">Approved</option>
              <option value="RESOLVED">Resolved</option>
              <option value="APPLIED_AUTOMATICALLY">Applied Automatically</option>
              <option value="REJECTED">Rejected</option>
            </select>
          </div>

          {actionsLoading ? (
            <div className="py-12 text-center text-[13.5px] text-[#7C86A2]">
              Loading post-call business actions…
            </div>
          ) : !actionsPage?.items?.length ? (
            <EmptyState
              icon={ShieldCheck}
              title="No calling business actions match your filters"
              description="Post-call confirmations, callback requests, cancellation/address proposals, DNC opt-outs, and human escalations appear here automatically."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E6E9F8] text-[11px] font-display font-extrabold uppercase tracking-wider text-[#7C86A2]">
                    <th className="py-3 px-3">Order</th>
                    <th className="py-3 px-3">Customer</th>
                    <th className="py-3 px-3">Action Proposal</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3">RTO V2 / NBIE</th>
                    <th className="py-3 px-3">Specialist / SLA</th>
                    <th className="py-3 px-3 text-right">Execute</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF0FA] text-[13px]">
                  {actionsPage.items.map((act) => (
                    <tr
                      key={act.actionId}
                      data-testid="business-action-row"
                      onClick={() => openActionReviewModal(act)}
                      className="hover:bg-[#F7F8FE] cursor-pointer transition-colors"
                    >
                      <td className="py-3.5 px-3 font-mono font-bold text-[#465478]">
                        <div>{act.orderNumber}</div>
                        <div className="text-[11px] font-sans font-normal text-[#8891AA]">
                          {act.orderStatus} · v{act.currentOrderVersion}
                        </div>
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="font-semibold text-[#465478]">{act.customerName}</div>
                        <div className="text-[11.5px] font-mono text-[#7C86A2]">
                          {act.maskedPhone}
                          {act.customerOptedOut ? ' · DNC' : ''}
                        </div>
                      </td>
                      <td className="py-3.5 px-3">
                        <BadgePill text={act.actionType} map={ACTION_TYPE_STYLE} />
                        <div className="text-[11px] text-[#7C86A2] mt-1">
                          {act.decisionReason}
                          {act.callbackPreference ? ` · ${act.callbackPreference}` : ''}
                        </div>
                      </td>
                      <td className="py-3.5 px-3">
                        <BadgePill text={act.status} map={ACTION_STATUS_STYLE} />
                        {act.scheduledCallbackAt && (
                          <div className="text-[11px] text-[#0E7490] mt-1">
                            Callback: {formatDateTime(act.scheduledCallbackAt)}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-[12px] text-[#465478]">
                            {act.rtoRiskScore ?? '—'}
                          </span>
                          {act.rtoRiskBand && <BadgePill text={act.rtoRiskBand} map={RISK_STYLE} />}
                        </div>
                        {act.nbiePrimaryAction && (
                          <div className="text-[11px] text-[#545C9E] mt-1">
                            NBIE: {act.nbiePrimaryAction.replace(/_/g, ' ')}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-[12px] text-[#6E7896]">
                        <div>{act.assignedToName || act.resolvedByName || 'Unassigned'}</div>
                        {act.slaDueAt && act.status === 'PENDING_REVIEW' && (
                          <div className={`text-[11px] ${act.slaBreached ? 'text-[#D13B56] font-bold' : 'text-[#8891AA]'}`}>
                            {act.slaBreached ? 'SLA Breached · ' : 'Due '}
                            {formatDateTime(act.slaDueAt)}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <Button
                          variant={act.status === 'PENDING_REVIEW' ? 'primary' : 'outline'}
                          size="xs"
                          data-testid={`review-action-btn-${act.actionId}`}
                          onClick={() => openActionReviewModal(act)}
                        >
                          {act.status === 'PENDING_REVIEW' ? 'Review & Act' : 'Inspect'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Filters & Calling Queue */}
      {workspaceView === 'queue' && (
      <div className="rescale-card p-5 border border-[#E3E6FA] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[17px] font-extrabold text-[#465478]">
              COD Verification Calling Queue
            </h2>
            <p className="text-[12.5px] text-[#7C86A2]">
              Click any call session to inspect conversation transcripts, attempts, timeline, and 4-pillar RTO risk signals.
            </p>
          </div>
          <Button variant="ghost" size="xs" onClick={loadWorkspaceData}>
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-[#8891AA] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              placeholder="Search order ID, buyer name, or phone…"
              className={`${inputClass} pl-9`}
            />
          </div>

          <select
            value={outcomeFilter}
            onChange={(e) => {
              setOutcomeFilter(e.target.value);
              setPage(0);
            }}
            className={inputClass}
            aria-label="Filter by outcome"
          >
            <option value="">All Outcomes</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="REJECTED">Rejected</option>
            <option value="CANCELLATION_REQUESTED">Cancellation Requested</option>
            <option value="NO_ANSWER">No Answer</option>
            <option value="BUSY">Busy</option>
            <option value="UNCERTAIN">Uncertain</option>
            <option value="HUMAN_ESCALATION">Human Escalation</option>
            <option value="INVALID_NUMBER">Invalid Number</option>
            <option value="CALL_FAILED">Call Failed</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(0);
            }}
            className={inputClass}
            aria-label="Filter by status"
          >
            <option value="">All Queue Statuses</option>
            <option value="QUEUED">Queued</option>
            <option value="IN_PROGRESS">In Progress</option>
            <option value="RETRY_SCHEDULED">Retry Scheduled</option>
            <option value="COMPLETED">Completed</option>
            <option value="ESCALATED">Escalated</option>
            <option value="STOPPED">Stopped</option>
            <option value="FAILED">Failed</option>
          </select>

          <select
            value={riskFilter}
            onChange={(e) => {
              setRiskFilter(e.target.value);
              setPage(0);
            }}
            className={inputClass}
            aria-label="Filter by RTO risk level"
          >
            <option value="">All Risk Levels</option>
            <option value="LOW">Low Risk</option>
            <option value="MEDIUM">Medium Risk</option>
            <option value="HIGH">High Risk</option>
          </select>

          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setPage(0);
            }}
            className={inputClass}
            title="Filter from date"
          />
        </div>

        {queueLoading ? (
          <div className="py-12 text-center text-[13.5px] text-[#7C86A2]">
            Loading COD calling queue…
          </div>
        ) : !queuePage?.items?.length ? (
          <EmptyState
            icon={PhoneCall}
            title="No COD call sessions match your current filters"
            description="Every newly created Cash-on-Delivery order automatically appears here. You can also click 'Sync Eligible COD Orders' to enroll existing CREATED COD orders."
            action={
              canOperate && (
                <Button variant="primary" size="sm" onClick={handleSyncEligible}>
                  <Sparkles className="w-4 h-4" /> Sync Eligible COD Orders
                </Button>
              )
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E6E9F8] text-[11px] font-display font-extrabold uppercase tracking-wider text-[#7C86A2]">
                  <th className="py-3 px-3">Order ID</th>
                  <th className="py-3 px-3">Customer</th>
                  <th className="py-3 px-3">Order Value</th>
                  <th className="py-3 px-3">RTO Risk</th>
                  <th className="py-3 px-3">Calling Status</th>
                  <th className="py-3 px-3">Outcome</th>
                  <th className="py-3 px-3">Attempts</th>
                  <th className="py-3 px-3">Last Call</th>
                  <th className="py-3 px-3">Next Attempt</th>
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF0FA] text-[13px]">
                {queuePage.items.map((row) => (
                  <tr
                    key={row.sessionId}
                    onClick={() => openSessionDetail(row.sessionId)}
                    className="hover:bg-[#F7F8FE] cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-3 font-mono font-bold text-[#465478]">
                      <div>{row.orderNumber}</div>
                      <div className="text-[11px] font-sans font-normal text-[#8891AA]">
                        {row.orderStatus}
                      </div>
                    </td>
                    <td className="py-3.5 px-3">
                      <div className="font-semibold text-[#465478]">{row.customerName}</div>
                      <div className="text-[11.5px] font-mono text-[#7C86A2]">{row.maskedPhone}</div>
                    </td>
                    <td className="py-3.5 px-3 font-display font-bold text-[#465478] num">
                      {formatINR(row.orderAmount, true)}
                    </td>
                    <td className="py-3.5 px-3">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-[12px] text-[#465478] num">
                          {row.rtoRiskScore}
                        </span>
                        <BadgePill text={row.rtoRiskBand} map={RISK_STYLE} />
                      </div>
                    </td>
                    <td className="py-3.5 px-3">
                      <BadgePill text={row.status} map={STATUS_STYLE} />
                    </td>
                    <td className="py-3.5 px-3">
                      <BadgePill text={row.outcome} map={OUTCOME_STYLE} />
                    </td>
                    <td className="py-3.5 px-3 font-mono text-[12.5px] text-[#545C9E]">
                      {row.attemptCount} / {row.maxAttempts}
                    </td>
                    <td className="py-3.5 px-3 text-[12px] text-[#6E7896]">
                      {row.lastAttemptAt ? formatDateTime(row.lastAttemptAt) : '—'}
                    </td>
                    <td className="py-3.5 px-3 text-[12px] text-[#6E7896]">
                      {row.nextAttemptAt ? formatDateTime(row.nextAttemptAt) : '—'}
                    </td>
                    <td
                      className="py-3.5 px-3 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => openSessionDetail(row.sessionId)}
                      >
                        Inspect
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {queuePage && queuePage.totalPages > 1 && (
          <div className="pt-3 border-t border-[#EEF0FA] flex items-center justify-between text-[12.5px] text-[#6E7896]">
            <span>
              Page {queuePage.page + 1} of {queuePage.totalPages} ({queuePage.totalElements} COD sessions)
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="xs"
                disabled={page <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Prev
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={!queuePage.hasNext}
                onClick={() => setPage((p) => p + 1)}
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        )}
      </div>
      )}

      {/* Call Session Detail Drawer */}
      <Drawer
        open={Boolean(selectedSessionId)}
        onClose={() => {
          setSelectedSessionId(null);
          setSessionDetail(null);
        }}
        title={
          sessionDetail
            ? `Call Verification · ${sessionDetail.session.orderNumber}`
            : 'Call Session Details'
        }
        subtitle={
          sessionDetail
            ? `${sessionDetail.session.customerName} (${sessionDetail.session.maskedPhone}) · Language: ${sessionDetail.session.language}`
            : 'Loading session…'
        }
      >
        {detailLoading || !sessionDetail ? (
          <div className="py-12 text-center text-[13.5px] text-[#7C86A2]">
            Loading call session intelligence…
          </div>
        ) : (
          <div className="space-y-5">
            {/* Top Status & Quick Links */}
            <div className="rounded-[18px] bg-[#F9FAFB] border border-[#DFE1F5] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <BadgePill text={sessionDetail.session.status} map={STATUS_STYLE} />
                  {sessionDetail.session.outcome && (
                    <BadgePill text={sessionDetail.session.outcome} map={OUTCOME_STYLE} />
                  )}
                  {sessionDetail.customerOptedOut && (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#FFF0F2] text-[#D13B56] border border-[#FECDD6]">
                      DNC Opt-Out Active
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Link to="/app/orders">
                    <Button variant="outline" size="xs">
                      View Order <ArrowUpRight className="w-3.5 h-3.5" />
                    </Button>
                  </Link>
                  <Link to="/app/graph">
                    <Button variant="ghost" size="xs">
                      Customer 360
                    </Button>
                  </Link>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[12.5px]">
                <div className="rounded-xl bg-white border border-[#E6E9F8] p-2.5">
                  <div className="text-[10.5px] uppercase font-bold text-[#8891AA]">Order Amount</div>
                  <div className="font-display font-extrabold text-[#465478] mt-0.5 num">
                    {formatINR(sessionDetail.session.orderAmount, true)} (COD)
                  </div>
                </div>
                <div className="rounded-xl bg-white border border-[#E6E9F8] p-2.5">
                  <div className="text-[10.5px] uppercase font-bold text-[#8891AA]">Order Status</div>
                  <div className="font-display font-extrabold text-[#545C9E] mt-0.5">
                    {sessionDetail.session.orderStatus}
                  </div>
                </div>
                <div className="rounded-xl bg-white border border-[#E6E9F8] p-2.5">
                  <div className="text-[10.5px] uppercase font-bold text-[#8891AA]">Attempts</div>
                  <div className="font-mono font-bold text-[#465478] mt-0.5">
                    {sessionDetail.session.attemptCount} / {sessionDetail.session.maxAttempts}
                  </div>
                </div>
              </div>

              <div className="text-[12px] text-[#5C6888]">
                <strong>Shipping Address:</strong> {sessionDetail.shippingAddress}
              </div>
              {sessionDetail.orderItems?.length > 0 && (
                <div className="text-[12px] text-[#5C6888]">
                  <strong>Items:</strong>{' '}
                  {sessionDetail.orderItems
                    .map((i) => `${i.productName} ×${i.quantity} (${i.sku})`)
                    .join(', ')}
                </div>
              )}
            </div>

            {/* AI Conversation Summary, Customer Intent & Recommended Next Action */}
            <div className="rounded-[18px] bg-white border border-[#DFE1F5] p-4 space-y-2.5">
              <div className="text-[11px] font-display font-extrabold uppercase tracking-wider text-[#545C9E]">
                AI Verification Summary & Next Action
              </div>
              <div className="text-[13px] text-[#465478] leading-relaxed">
                {sessionDetail.aiSummary ||
                  'Call has not yet concluded with a conversational summary. Initiate or await scheduled verification call.'}
              </div>
              {sessionDetail.customerIntent && (
                <div className="text-[12.5px] text-[#5C6888]">
                  <strong>Detected Customer Intent:</strong> {sessionDetail.customerIntent}
                </div>
              )}
              <div className="rounded-xl bg-[#F4F5FC] border border-[#DFE1F5] px-3.5 py-2.5 text-[12.5px] text-[#465478]">
                <strong>Recommended Action:</strong>{' '}
                {sessionDetail.rtoAssessment?.recommendedAction || sessionDetail.session.recommendedAction}
              </div>
              {sessionDetail.businessActions?.some((a) => a.status === 'PENDING_REVIEW') && (
                <div
                  data-testid="drawer-pending-action-banner"
                  className="rounded-xl bg-[#FFF7ED] border border-[#FDE6C9] px-3.5 py-2.5 flex items-center justify-between gap-2 text-[12px] text-[#B45309]"
                >
                  <span>
                    <strong>Pending Business Action:</strong>{' '}
                    {sessionDetail.businessActions
                      .filter((a) => a.status === 'PENDING_REVIEW')
                      .map((a) => a.actionType.replace(/_/g, ' '))
                      .join(', ')}
                  </span>
                  <Button
                    variant="primary"
                    size="xs"
                    onClick={() =>
                      openActionReviewModal(
                        sessionDetail.businessActions.find((a) => a.status === 'PENDING_REVIEW')
                      )
                    }
                  >
                    Review & Act
                  </Button>
                </div>
              )}
            </div>

            {/* 4-Pillar RTO Intelligence Assessment */}
            {sessionDetail.rtoAssessment && (
              <div className="rounded-[18px] bg-white border border-[#DFE1F5] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-display font-extrabold uppercase tracking-wider text-[#545C9E]">
                    4-Pillar RTO Risk Intelligence
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[14px] font-extrabold text-[#465478]">
                      Score: {sessionDetail.rtoAssessment.totalRiskScore}/100
                    </span>
                    <BadgePill text={sessionDetail.rtoAssessment.riskBand} map={RISK_STYLE} />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px]">
                  <div className="rounded-xl bg-[#F9FAFB] border border-[#E6E9F8] p-2.5">
                    <div className="text-[#8891AA] font-bold">Behavioural</div>
                    <div className="font-mono font-bold text-[#465478] mt-0.5">
                      {sessionDetail.rtoAssessment.behaviouralRiskPoints >= 0 ? '+' : ''}
                      {sessionDetail.rtoAssessment.behaviouralRiskPoints}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#F9FAFB] border border-[#E6E9F8] p-2.5">
                    <div className="text-[#8891AA] font-bold">Order Risk</div>
                    <div className="font-mono font-bold text-[#465478] mt-0.5">
                      {sessionDetail.rtoAssessment.orderRiskPoints >= 0 ? '+' : ''}
                      {sessionDetail.rtoAssessment.orderRiskPoints}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#F9FAFB] border border-[#E6E9F8] p-2.5">
                    <div className="text-[#8891AA] font-bold">Call Outcome</div>
                    <div className="font-mono font-bold text-[#545C9E] mt-0.5">
                      {sessionDetail.rtoAssessment.callingOutcomePoints >= 0 ? '+' : ''}
                      {sessionDetail.rtoAssessment.callingOutcomePoints}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#F9FAFB] border border-[#E6E9F8] p-2.5">
                    <div className="text-[#8891AA] font-bold">Call History</div>
                    <div className="font-mono font-bold text-[#465478] mt-0.5">
                      {sessionDetail.rtoAssessment.historicalConfirmationPoints >= 0 ? '+' : ''}
                      {sessionDetail.rtoAssessment.historicalConfirmationPoints}
                    </div>
                  </div>
                </div>

                {sessionDetail.rtoAssessment.reasons?.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {sessionDetail.rtoAssessment.reasons.map((r) => (
                      <div
                        key={r.code}
                        className="flex items-start justify-between gap-2 text-[12px] bg-[#F9FAFB] rounded-lg px-3 py-2 border border-[#EEF0FA]"
                      >
                        <div>
                          <span className="font-semibold text-[#465478]">{r.label}</span>{' '}
                          <span className="text-[10.5px] uppercase text-[#8891AA]">({r.pillar})</span>
                          <div className="text-[11.5px] text-[#6E7896]">{r.explanation}</div>
                        </div>
                        <span
                          className={`font-mono font-bold shrink-0 ${
                            r.scoreDelta < 0
                              ? 'text-[#17825B]'
                              : r.scoreDelta > 0
                              ? 'text-[#D13B56]'
                              : 'text-[#6E7896]'
                          }`}
                        >
                          {r.scoreDelta > 0 ? `+${r.scoreDelta}` : r.scoreDelta}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Operator Controls */}
            {canOperate && (
              <div className="rounded-[18px] bg-[#F9FAFB] border border-[#DFE1F5] p-4 space-y-3">
                <div className="text-[11px] font-display font-extrabold uppercase tracking-wider text-[#545C9E]">
                  Merchant Call Controls
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="xs"
                    disabled={actionBusy || sessionDetail.session.doNotCallFurther}
                    onClick={() => handleRetry(sessionDetail.session.sessionId)}
                  >
                    <Play className="w-3.5 h-3.5" /> Retry / Initiate Call
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={actionBusy}
                    onClick={() => handleEscalate(sessionDetail.session.sessionId)}
                  >
                    <UserCheck className="w-3.5 h-3.5" /> Escalate to Human
                  </Button>
                  <Button
                    variant="danger"
                    size="xs"
                    disabled={actionBusy || sessionDetail.session.doNotCallFurther}
                    onClick={() => handleStopCalls(sessionDetail.session.sessionId)}
                  >
                    <Square className="w-3.5 h-3.5" /> Stop Future Calls
                  </Button>
                </div>
                <label className="inline-flex items-center gap-2 text-[12px] text-[#6E7896] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stopOptOut}
                    onChange={(e) => setStopOptOut(e.target.checked)}
                    className="rounded border-[#C5CAEC]"
                  />
                  Also add customer phone to workspace Do-Not-Call (opt-out) when stopping calls
                </label>

                {overview?.activeProvider === 'SANDBOX' && (
                  <div className="pt-3 border-t border-[#E6E9F8] space-y-2">
                    <div className="text-[11px] font-display font-bold uppercase text-[#0E7490]">
                      Sandbox Outcome Preview
                    </div>
                    <p className="text-[12px] text-[#6E7896]">
                      Preview a synthetic outcome. This does not contact a customer or change order, calling, or risk records.
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { id: 'CONFIRMED', label: 'Simulate Confirmed' },
                        { id: 'REJECTED', label: 'Simulate Rejected' },
                        { id: 'NO_ANSWER', label: 'Simulate No Answer' },
                        { id: 'CANCELLATION_REQUESTED', label: 'Simulate Cancellation' },
                        { id: 'HUMAN_ESCALATION', label: 'Simulate Escalation' },
                      ].map((sim) => (
                        <Button
                          key={sim.id}
                          variant="outline"
                          size="xs"
                          disabled={actionBusy}
                          onClick={() =>
                            handleSimulateOutcome(sessionDetail.session.sessionId, sim.id)
                          }
                        >
                          {sim.label}
                        </Button>
                      ))}
                    </div>
                    {simulationPreview?.sessionId === sessionDetail.session.sessionId && (
                      <div role="status" className="rounded-xl border border-[#DFE1F5] bg-white p-3 text-[12px]">
                        <p className="font-semibold text-[#0E7490]">
                          Preview · {simulationPreview.result.outcome.replace(/_/g, ' ')}
                        </p>
                        <p className="text-[#6E7896]">{simulationPreview.result.summary}</p>
                        <ul className="mt-2 space-y-1 text-[#545C9E]">
                          {simulationPreview.result.transcript.map((turn) => (
                            <li key={turn.role}>{turn.role}: {turn.text}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tabs: Transcript | Call Attempts | Timeline | Actions */}
            <div className="space-y-3">
              <div className="inline-flex flex-wrap rounded-full bg-[#F1F2F9] p-1 border border-[#DFE1F5]">
                {[
                  { id: 'transcript', label: `Transcript (${sessionDetail.transcript?.length || 0})` },
                  { id: 'attempts', label: `Attempts (${sessionDetail.attempts?.length || 0})` },
                  { id: 'timeline', label: `Timeline (${sessionDetail.timeline?.length || 0})` },
                  { id: 'actions', label: `Actions (${sessionDetail.businessActions?.length || 0})` },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`drawer-tab-${t.id}`}
                    onClick={() => setDetailTab(t.id)}
                    className={`px-3.5 py-1.5 rounded-full text-[12px] font-display font-bold transition-colors ${
                      detailTab === t.id
                        ? 'bg-white text-[#465478] shadow-sm'
                        : 'text-[#6E7896] hover:text-[#465478]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {detailTab === 'transcript' && (
                <div className="space-y-2.5">
                  {!sessionDetail.transcript?.length ? (
                    <div className="rounded-2xl bg-[#F9FAFB] border border-[#EEF0FA] p-6 text-center text-[13px] text-[#7C86A2]">
                      No conversation utterances recorded yet for this session.
                    </div>
                  ) : (
                    sessionDetail.transcript.map((turn) => (
                      <div
                        key={turn.transcriptId}
                        className={`rounded-2xl p-3.5 border text-[13px] ${
                          turn.speakerRole === 'AGENT'
                            ? 'bg-[#F4F5FC] border-[#DFE1F5] text-[#465478]'
                            : turn.speakerRole === 'CUSTOMER'
                            ? 'bg-white border-[#CCF4E3] text-[#1E293B]'
                            : 'bg-[#F9FAFB] border-[#EEF0FA] text-[#6E7896]'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px] font-bold uppercase text-[#7C86A2] mb-1">
                          <span>
                            {turn.speakerRole === 'AGENT'
                              ? 'NORTHSTAR Voice Agent (Priya)'
                              : turn.speakerRole === 'CUSTOMER'
                              ? sessionDetail.session.customerName
                              : turn.speakerRole}
                          </span>
                          <span>
                            {turn.language || ''}
                            {turn.confidence != null ? ` · STT ${Math.round(turn.confidence * 100)}%` : ''}
                          </span>
                        </div>
                        <div className="leading-relaxed">{turn.utteranceText}</div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {detailTab === 'attempts' && (
                <div className="space-y-2.5">
                  {!sessionDetail.attempts?.length ? (
                    <div className="rounded-2xl bg-[#F9FAFB] border border-[#EEF0FA] p-6 text-center text-[13px] text-[#7C86A2]">
                      No dial attempts initiated yet.
                    </div>
                  ) : (
                    sessionDetail.attempts.map((att) => (
                      <div
                        key={att.attemptId}
                        className="rounded-2xl bg-white border border-[#DFE1F5] p-3.5 text-[12.5px] space-y-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-display font-extrabold text-[#465478]">
                            Attempt #{att.attemptNumber} · {att.provider}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <BadgePill text={att.status} map={STATUS_STYLE} />
                            {att.outcome && <BadgePill text={att.outcome} map={OUTCOME_STYLE} />}
                          </div>
                        </div>
                        <div className="text-[#6E7896] flex flex-wrap gap-x-4 gap-y-1">
                          <span>Language: {att.language}</span>
                          <span>
                            Duration: {att.durationSeconds != null ? `${att.durationSeconds}s` : '—'}
                          </span>
                          <span>Started: {formatDateTime(att.startedAt)}</span>
                        </div>
                        {att.roomName && (
                          <div className="font-mono text-[11px] text-[#8891AA]">
                            Room: {att.roomName}
                          </div>
                        )}
                        {att.failureReason && (
                          <div className="text-[12px] text-[#D13B56]">Reason: {att.failureReason}</div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {detailTab === 'timeline' && (
                <div className="space-y-2">
                  {sessionDetail.timeline?.map((ev) => (
                    <div
                      key={ev.eventId}
                      className="rounded-xl bg-[#F9FAFB] border border-[#EEF0FA] px-3.5 py-2.5 text-[12.5px]"
                    >
                      <div className="flex items-center justify-between text-[11px] text-[#7C86A2]">
                        <span className="font-mono font-bold text-[#545C9E]">{ev.eventType}</span>
                        <span>{formatDateTime(ev.createdAt)}</span>
                      </div>
                      <div className="text-[#465478] mt-0.5">{ev.details}</div>
                      <div className="text-[11px] text-[#8891AA] mt-0.5">Actor: {ev.actor}</div>
                    </div>
                  ))}
                </div>
              )}

              {detailTab === 'actions' && (
                <div className="space-y-2.5">
                  {!sessionDetail.businessActions?.length ? (
                    <div className="rounded-2xl bg-[#F9FAFB] border border-[#EEF0FA] p-6 text-center text-[13px] text-[#7C86A2]">
                      No post-call business actions recorded for this session yet.
                    </div>
                  ) : (
                    sessionDetail.businessActions.map((act) => (
                      <div
                        key={act.actionId}
                        className="rounded-2xl bg-white border border-[#DFE1F5] p-3.5 text-[12.5px] space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <BadgePill text={act.actionType} map={ACTION_TYPE_STYLE} />
                            <BadgePill text={act.status} map={ACTION_STATUS_STYLE} />
                          </div>
                          <Button
                            variant={act.status === 'PENDING_REVIEW' ? 'primary' : 'outline'}
                            size="xs"
                            onClick={() => openActionReviewModal(act)}
                          >
                            {act.status === 'PENDING_REVIEW' ? 'Review & Act' : 'Inspect'}
                          </Button>
                        </div>
                        <div className="text-[#5C6888]">
                          Reason: <span className="font-mono">{act.decisionReason}</span> · Source:{' '}
                          <span className="font-mono">{act.recognitionSource}</span>
                          {act.nbiePrimaryAction ? ` · NBIE: ${act.nbiePrimaryAction}` : ''}
                        </div>
                        {act.resolutionNote && (
                          <div className="text-[12px] text-[#465478]">
                            Resolution: {act.resolutionNote} ({act.resolvedByName || 'SYSTEM'})
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* Phase 3D: Business Action Review & Execution Modal */}
      <Modal
        open={Boolean(selectedAction)}
        onClose={() => setSelectedAction(null)}
        title={
          selectedAction
            ? `Business Action · ${selectedAction.orderNumber} (${selectedAction.actionType.replace(/_/g, ' ')})`
            : 'Business Action Review'
        }
        subtitle={
          selectedAction
            ? `${selectedAction.customerName} (${selectedAction.maskedPhone}) · Order Status: ${selectedAction.orderStatus} (v${selectedAction.currentOrderVersion})`
            : ''
        }
      >
        {selectedAction && (
          <div className="space-y-4 text-[13px]" data-testid="business-action-modal">
            <div className="rounded-2xl bg-[#F9FAFB] border border-[#DFE1F5] p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <BadgePill text={selectedAction.actionType} map={ACTION_TYPE_STYLE} />
                  <BadgePill text={selectedAction.status} map={ACTION_STATUS_STYLE} />
                  {selectedAction.customerOptedOut && (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#FFF0F2] text-[#D13B56] border border-[#FECDD6]">
                      DNC Opt-Out Active
                    </span>
                  )}
                </div>
                <span className="font-mono text-[11.5px] text-[#6E7896]">
                  Attempts: {selectedAction.attemptCount}/{selectedAction.maxAttempts}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[12px]">
                <div className="rounded-xl bg-white border border-[#E6E9F8] p-2.5">
                  <div className="text-[10.5px] uppercase font-bold text-[#8891AA]">Order Amount</div>
                  <div className="font-display font-extrabold text-[#465478] mt-0.5 num">
                    {selectedAction.orderAmount != null ? formatINR(selectedAction.orderAmount, true) : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-white border border-[#E6E9F8] p-2.5">
                  <div className="text-[10.5px] uppercase font-bold text-[#8891AA]">Post-Call RTO V2</div>
                  <div className="font-mono font-extrabold text-[#465478] mt-0.5">
                    {selectedAction.rtoRiskScore ?? '—'} ({selectedAction.rtoRiskBand || '—'})
                  </div>
                </div>
                <div className="rounded-xl bg-white border border-[#E6E9F8] p-2.5">
                  <div className="text-[10.5px] uppercase font-bold text-[#8891AA]">Post-Call NBIE</div>
                  <div className="font-display font-extrabold text-[#545C9E] mt-0.5">
                    {selectedAction.nbiePrimaryAction
                      ? selectedAction.nbiePrimaryAction.replace(/_/g, ' ')
                      : '—'}
                  </div>
                </div>
              </div>

              {selectedAction.currentShippingAddress && (
                <div className="text-[12px] text-[#5C6888]">
                  <strong>Current Shipping Address:</strong> {selectedAction.currentShippingAddress}
                </div>
              )}
              {selectedAction.verifiedShippingAddress && (
                <div className="text-[12px] text-[#17825B]">
                  <strong>Verified Address Applied:</strong> {selectedAction.verifiedShippingAddress}
                </div>
              )}
              {selectedAction.scheduledCallbackAt && (
                <div className="text-[12px] text-[#0E7490]">
                  <strong>Scheduled Callback Slot:</strong> {formatDateTime(selectedAction.scheduledCallbackAt)} (
                  {selectedAction.callbackPreference || 'LATER'})
                </div>
              )}
              <div className="text-[11.5px] text-[#7C86A2]">
                Decision: <span className="font-mono">{selectedAction.decisionCategory}</span> /{' '}
                <span className="font-mono">{selectedAction.decisionReason}</span> · Specialist:{' '}
                <strong>{selectedAction.assignedToName || 'Unassigned'}</strong>
              </div>
              {selectedAction.resolutionNote && (
                <div className="rounded-xl bg-white border border-[#E6E9F8] px-3 py-2 text-[12px] text-[#465478]">
                  <strong>Resolution ({selectedAction.resolutionCode}):</strong> {selectedAction.resolutionNote} —{' '}
                  {selectedAction.resolvedByName || 'SYSTEM'}
                </div>
              )}
            </div>

            {canOperate && selectedAction.status === 'PENDING_REVIEW' && (
              <div className="space-y-3.5 pt-1">
                {selectedAction.actionType === 'CALLBACK_REQUEST' && (
                  <Field label="Preferred Callback Window (Merchant Timezone)">
                    <select
                      data-testid="callback-window-select"
                      value={callbackWindowDraft}
                      onChange={(e) => setCallbackWindowDraft(e.target.value)}
                      className={inputClass}
                    >
                      <option value="MORNING">MORNING (09:30 IST)</option>
                      <option value="AFTERNOON">AFTERNOON (14:00 IST)</option>
                      <option value="EVENING">EVENING (18:00 IST)</option>
                      <option value="LATER">LATER (Standard Retry Backoff)</option>
                    </select>
                  </Field>
                )}

                {selectedAction.actionType === 'ADDRESS_CHANGE_REQUEST' && (
                  <div className="space-y-2.5">
                    <Field label="Verified Shipping Address (Must include Landmark & 6-digit Indian PIN)">
                      <textarea
                        rows={2}
                        data-testid="verified-address-input"
                        value={verifiedAddressDraft}
                        onChange={(e) => setVerifiedAddressDraft(e.target.value)}
                        placeholder="Flat / House, Street, Near Landmark, City 560001"
                        className={inputClass}
                      />
                    </Field>
                    <label className="inline-flex items-center gap-2 text-[12px] text-[#5C6888] cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="address-schedule-callback-checkbox"
                        checked={addressScheduleCallbackDraft}
                        onChange={(e) => setAddressScheduleCallbackDraft(e.target.checked)}
                        className="rounded border-[#C5CAEC]"
                      />
                      Schedule follow-up COD verification call after updating shipping address
                    </label>
                  </div>
                )}

                {(selectedAction.actionType === 'HUMAN_ESCALATION' ||
                  selectedAction.actionType === 'CLARIFICATION_REQUIRED' ||
                  selectedAction.actionType === 'WRONG_RECIPIENT') && (
                  <Field label="Specialist Escalation Resolution">
                    <select
                      data-testid="escalation-outcome-select"
                      value={escalationOutcomeDraft}
                      onChange={(e) => setEscalationOutcomeDraft(e.target.value)}
                      className={inputClass}
                    >
                      <option value="CONFIRMED_BY_HUMAN">CONFIRMED BY HUMAN (Transition Order to CONFIRMED)</option>
                      <option value="CANCELLED_BY_HUMAN">CANCELLED BY HUMAN (Transition Order to CANCELLED)</option>
                      <option value="WRONG_RECIPIENT_CONFIRMED">WRONG RECIPIENT CONFIRMED (Mark Unreachable)</option>
                      <option value="RETAINED_PENDING">RETAINED PENDING (Close Escalation, Keep Order Status)</option>
                    </select>
                  </Field>
                )}

                <Field label="Operator Audit Note">
                  <input
                    type="text"
                    data-testid="action-note-input"
                    value={actionNoteDraft}
                    onChange={(e) => setActionNoteDraft(e.target.value)}
                    placeholder="Record verification rationale for immutable audit trail…"
                    className={inputClass}
                  />
                </Field>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#EEF0FA]">
                  <div className="flex flex-wrap items-center gap-2">
                    {(selectedAction.actionType === 'HUMAN_ESCALATION' ||
                      selectedAction.actionType === 'CLARIFICATION_REQUIRED' ||
                      selectedAction.actionType === 'WRONG_RECIPIENT') && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="btn-claim-escalation"
                        loading={actionBusy}
                        onClick={handleClaimEscalationAction}
                      >
                        <UserCheck className="w-3.5 h-3.5" /> Claim Ownership
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      data-testid="btn-reject-action"
                      loading={actionBusy}
                      onClick={handleRejectBusinessAction}
                    >
                      Reject Proposal
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {selectedAction.actionType === 'CALLBACK_REQUEST' && (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        data-testid="btn-schedule-callback"
                        loading={actionBusy}
                        onClick={handleScheduleCallbackAction}
                      >
                        <Clock className="w-3.5 h-3.5" /> Schedule Callback
                      </Button>
                    )}

                    {(selectedAction.actionType === 'CANCELLATION_REQUEST' ||
                      selectedAction.actionType === 'DELIVERY_DISPUTE') && (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        data-testid="btn-approve-cancellation"
                        loading={actionBusy}
                        onClick={handleApproveCancellationAction}
                      >
                        Approve Cancellation
                      </Button>
                    )}

                    {selectedAction.actionType === 'ADDRESS_CHANGE_REQUEST' && (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        data-testid="btn-approve-address"
                        loading={actionBusy}
                        onClick={handleApproveAddressAction}
                      >
                        Approve Verified Address
                      </Button>
                    )}

                    {selectedAction.actionType === 'OPT_OUT' && (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        data-testid="btn-approve-opt-out"
                        loading={actionBusy}
                        onClick={handleApproveOptOutAction}
                      >
                        Enforce Workspace DNC
                      </Button>
                    )}

                    {(selectedAction.actionType === 'HUMAN_ESCALATION' ||
                      selectedAction.actionType === 'CLARIFICATION_REQUIRED' ||
                      selectedAction.actionType === 'WRONG_RECIPIENT') && (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        data-testid="btn-resolve-escalation"
                        loading={actionBusy}
                        onClick={handleResolveEscalationAction}
                      >
                        Resolve Escalation
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-[#EEF0FA]">
              <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedAction(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Merchant Calling Policy Configuration Modal */}
      <Modal
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        title="Merchant AI Calling Policy"
        subtitle="Configure voice provider, retry intervals, merchant quiet hours, and order automation."
      >
        {configForm && (
          <form onSubmit={handleSaveConfig} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <Field label="Voice Provider">
                <select
                  value={configForm.provider}
                  onChange={(e) => setConfigForm({ ...configForm, provider: e.target.value })}
                  className={inputClass}
                >
                  <option value="SANDBOX">SANDBOX (No External Calls)</option>
                  <option value="VOICE_SERVICE">VOICE_SERVICE (LiveKit + Sarvam AI)</option>
                </select>
              </Field>
              <Field label="Default Language">
                <select
                  value={configForm.defaultLanguage}
                  onChange={(e) => setConfigForm({ ...configForm, defaultLanguage: e.target.value })}
                  className={inputClass}
                >
                  <option value="hi-IN">Hindi / Hinglish (hi-IN)</option>
                  <option value="en-IN">Indian English (en-IN)</option>
                </select>
              </Field>
              <Field label="Max Call Attempts">
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={configForm.maxAttempts}
                  onChange={(e) => setConfigForm({ ...configForm, maxAttempts: e.target.value })}
                  className={inputClass}
                />
              </Field>
              <Field label="Call Ring/Session Timeout (sec)">
                <input
                  type="number"
                  min={15}
                  max={600}
                  value={configForm.callTimeoutSeconds}
                  onChange={(e) =>
                    setConfigForm({ ...configForm, callTimeoutSeconds: e.target.value })
                  }
                  className={inputClass}
                />
              </Field>
              <Field label="Retry #1 Backoff (minutes)">
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={configForm.retryBackoffMinutes1}
                  onChange={(e) =>
                    setConfigForm({ ...configForm, retryBackoffMinutes1: e.target.value })
                  }
                  className={inputClass}
                />
              </Field>
              <Field label="Retry #2 Backoff (minutes)">
                <input
                  type="number"
                  min={1}
                  max={2880}
                  value={configForm.retryBackoffMinutes2}
                  onChange={(e) =>
                    setConfigForm({ ...configForm, retryBackoffMinutes2: e.target.value })
                  }
                  className={inputClass}
                />
              </Field>
            </div>

            <div className="space-y-2 pt-1 text-[13px] text-[#465478]">
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={configForm.enabled}
                  onChange={(e) => setConfigForm({ ...configForm, enabled: e.target.checked })}
                />
                <span>Enable automatic COD calling queue enrollment for all new COD orders</span>
              </label>
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={configForm.autoConfirmOrderOnYes}
                  onChange={(e) =>
                    setConfigForm({ ...configForm, autoConfirmOrderOnYes: e.target.checked })
                  }
                />
                <span>Confirm eligible COD orders only after recipient and intent checks pass</span>
              </label>
              <p>Cancellation requests always require human review.</p>
            </div>

            <div className="flex justify-end gap-2.5 pt-3 border-t border-[#EEF0FA]">
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfigOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={configSaving}>
                Save Policy
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
