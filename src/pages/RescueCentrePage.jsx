import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Sparkles,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Activity,
} from 'lucide-react';
import {
  PageHeader,
  KpiCard,
  Button,
  Tabs,
  AttentionBadge,
  Badge,
  EmptyState,
} from '../components/ui/Primitives';
import { useOrdexaStore } from '../store/useOrdexaStore';
import { formatINR, formatDateTime } from '../utils/formatters';
import {
  fetchRiskAssessments,
  fetchRiskAnalytics,
  fetchRiskCalibration,
  reassessOrderRisk,
  recommendNbieForOrder,
  fetchNbieInterventions,
  fetchNbieAnalytics,
  approveNbieIntervention,
  rejectNbieIntervention,
  executeNbieIntervention,
  sendWhatsAppRescue,
} from '../services/api/riskNbieApi';

export function RescueCentrePage() {
  const addToast = useOrdexaStore((s) => s.addToast);

  const [bandTab, setBandTab] = useState('ALL'); // 'ALL' | 'HIGH' | 'MEDIUM' | 'LOW'
  const [assessments, setAssessments] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [liveRiskAnalytics, setLiveRiskAnalytics] = useState(null);
  const [liveCalibration, setLiveCalibration] = useState(null);
  const [liveInterventions, setLiveInterventions] = useState([]);
  const [liveNbieAnalytics, setLiveNbieAnalytics] = useState(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const loadLiveIntelligence = useCallback(async () => {
    setLoading(true);
    try {
      const [assessRes, riskRes, calRes, intRes, nbieRes] = await Promise.all([
        fetchRiskAssessments({ band: 'ALL', limit: 60 }).catch(() => []),
        fetchRiskAnalytics().catch(() => null),
        fetchRiskCalibration().catch(() => null),
        fetchNbieInterventions({ page: 0, size: 15 }).catch(() => null),
        fetchNbieAnalytics().catch(() => null),
      ]);
      const list = Array.isArray(assessRes) ? assessRes : [];
      setAssessments(list);
      setLiveRiskAnalytics(riskRes);
      setLiveCalibration(calRes);
      setLiveInterventions(intRes?.items || []);
      setLiveNbieAnalytics(nbieRes);
      setSelectedOrderId((prev) => {
        if (prev && list.some((a) => a.orderId === prev)) return prev;
        return list[0]?.orderId || null;
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLiveIntelligence();
  }, [loadLiveIntelligence]);

  const filteredAssessments = useMemo(() => {
    if (bandTab === 'ALL') return assessments;
    return assessments.filter((a) => a.riskBand === bandTab);
  }, [assessments, bandTab]);

  const activeAssessment = useMemo(() => {
    return (
      filteredAssessments.find((a) => a.orderId === selectedOrderId) ||
      filteredAssessments[0] ||
      assessments[0] ||
      null
    );
  }, [filteredAssessments, assessments, selectedOrderId]);

  const handleReassessOrder = async (orderId) => {
    setActionBusy(true);
    try {
      await reassessOrderRisk(orderId);
      await loadLiveIntelligence();
      addToast({
        title: 'RTO Risk Re-Assessed',
        message: 'Persisted a fresh deterministic RTO_ENGINE_V2 risk assessment from Supabase.',
        tone: 'success',
      });
    } catch (err) {
      addToast({ title: 'Re-Assessment Failed', message: err.message, tone: 'error' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleEvaluateNbie = async (orderId) => {
    setActionBusy(true);
    try {
      const rec = await recommendNbieForOrder(orderId, true);
      await loadLiveIntelligence();
      addToast({
        title: 'NBIE Recommendation Persisted',
        message: `Primary action: ${rec?.primaryRecommendation?.type || rec?.evaluationStatus} (merchant approval required).`,
        tone: 'success',
      });
    } catch (err) {
      addToast({ title: 'NBIE Evaluation Failed', message: err.message, tone: 'error' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleLiveInterventionAction = async (item, action) => {
    setActionBusy(true);
    try {
      if (action === 'APPROVE') {
        await approveNbieIntervention(item.itemId, 'Approved from AI RTO Rescue');
      } else if (action === 'REJECT') {
        await rejectNbieIntervention(item.itemId, 'Rejected from AI RTO Rescue');
      } else if (action === 'EXECUTE') {
        await executeNbieIntervention(item.itemId);
      } else if (action === 'WHATSAPP') {
        await sendWhatsAppRescue({
          orderId: item.orderId,
          recommendationId: item.recommendationId,
          workflowType: item.interventionType || 'COD_CONFIRMATION',
          languageCode: 'hinglish',
        });
      }
      await loadLiveIntelligence();
      addToast({
        title: 'Intervention Updated',
        message: `Action ${action} persisted (SANDBOX / DRY_RUN guardrails active).`,
        tone: 'success',
      });
    } catch (err) {
      addToast({ title: 'Action Failed', message: err.message, tone: 'error' });
    } finally {
      setActionBusy(false);
    }
  };

  const counts = useMemo(() => {
    const high = assessments.filter((a) => a.riskBand === 'HIGH').length;
    const med = assessments.filter((a) => a.riskBand === 'MEDIUM').length;
    const low = assessments.filter((a) => a.riskBand === 'LOW').length;
    return { total: assessments.length, high, med, low };
  }, [assessments]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="AI RTO Rescue · Live Backend Engine"
        title="AI RTO Rescue & Risk Intelligence"
        subtitle="100% persisted backend Four-Pillar RTO_ENGINE_V2 assessments (0–24 LOW · 25–54 MEDIUM · 55–100 HIGH) and NBIE rescue queue — zero frontend mock scoring."
        actions={
          <Button variant="outline" size="sm" disabled={loading} onClick={loadLiveIntelligence}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Persisted Data
          </Button>
        }
      />

      {/* Live Backend KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Persisted Assessments"
          value={liveRiskAnalytics?.totalAssessments ?? counts.total}
          subValue={`Avg Score: ${liveRiskAnalytics?.averageRiskScore ?? 0}/100`}
          icon={Activity}
          accent="indigo"
        />
        <KpiCard
          label="High Risk Orders"
          value={liveRiskAnalytics?.highRiskCount ?? counts.high}
          subValue="Score 55–100 (Backend Threshold)"
          icon={AlertTriangle}
          accent="coral"
        />
        <KpiCard
          label="Medium / Low Risk"
          value={`${liveRiskAnalytics?.mediumRiskCount ?? counts.med} / ${liveRiskAnalytics?.lowRiskCount ?? counts.low}`}
          subValue="25–54 MEDIUM · 0–24 LOW"
          icon={ShieldCheck}
          accent="mint"
        />
        <KpiCard
          label="NBIE Rescue Queue"
          value={liveNbieAnalytics?.totalInterventions ?? liveInterventions.length}
          subValue={`Confirmed: ${liveNbieAnalytics?.customerConfirmedCount ?? 0} · Calibration: ${liveCalibration?.status || 'PENDING'}`}
          icon={Sparkles}
          accent="indigo"
        />
      </div>

      {/* Main Split: Live Persisted Risk Assessments Queue + Evidence Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Persisted Per-Order RTO Risk Queue */}
        <div className="lg:col-span-5 space-y-3">
          <div className="bg-white rounded-[22px] border border-[#E7E9F7] shadow-[0_1px_2px_rgba(34,43,69,0.03),0_12px_30px_-14px_rgba(68,78,128,0.12)] p-4 space-y-3">
            <Tabs
              tabs={[
                { id: 'ALL', label: `All (${counts.total})` },
                { id: 'HIGH', label: `High (${counts.high})` },
                { id: 'MEDIUM', label: `Medium (${counts.med})` },
                { id: 'LOW', label: `Low (${counts.low})` },
              ]}
              activeTab={bandTab}
              onChange={setBandTab}
            />

            {filteredAssessments.length === 0 ? (
              <EmptyState
                icon={ShieldCheck}
                title="No persisted assessments in this band"
                description="Approve an Order Draft or re-assess an order in Order Management to persist a Four-Pillar RTO assessment."
              />
            ) : (
              <div className="space-y-2 max-h-[620px] overflow-y-auto pr-1">
                {filteredAssessments.map((item) => {
                  const selected = activeAssessment?.orderId === item.orderId;
                  return (
                    <div
                      key={item.assessmentId}
                      onClick={() => setSelectedOrderId(item.orderId)}
                      className={`p-3.5 rounded-[16px] border cursor-pointer transition-all ${
                        selected
                          ? 'bg-[#EEF2FF] border-[#7584D6] shadow-sm'
                          : 'bg-[#F9FAFE] border-[#E7E9F7] hover:border-[#CFD5F2]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-bold text-[12.5px] text-[#222B45]">
                            {item.orderNumber}
                          </span>
                          <AttentionBadge level={item.riskBand} />
                        </div>
                        <span className="font-mono font-extrabold text-[13px] text-[#465478]">
                          {item.riskScore}/100
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[12px] text-[#465478]">
                        <span className="font-semibold truncate">{item.customerName}</span>
                        <span className="font-mono font-bold shrink-0">
                          {formatINR(item.totalAmount)} · {item.paymentMethod}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-[#667397] flex items-center justify-between">
                        <span>
                          {item.source} · {item.dataCoverage}
                        </span>
                        <span>{formatDateTime(item.assessedAt)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Complete Backend Risk & Evidence Inspector */}
        <div className="lg:col-span-7">
          {!activeAssessment ? (
            <div className="bg-white rounded-[22px] border border-[#E7E9F7] p-10">
              <EmptyState
                icon={ShieldCheck}
                title="Select an Assessed Order"
                description="Click any order on the left to inspect its persisted Four-Pillar RTO score, reason-code contributions, courier telemetry, and Qwen intents."
              />
            </div>
          ) : (
            <div className="bg-white rounded-[22px] border border-[#E7E9F7] shadow-[0_1px_2px_rgba(34,43,69,0.03),0_12px_30px_-14px_rgba(68,78,128,0.12)] p-5 space-y-4">
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#EEF0FA]">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-[17px] font-extrabold text-[#222B45]">
                      {activeAssessment.orderNumber} · {activeAssessment.customerName}
                    </h3>
                    <AttentionBadge level={activeAssessment.riskBand} />
                    <Badge tone="info">{activeAssessment.engineVersion}</Badge>
                  </div>
                  <div className="text-[12px] text-[#667397] mt-1">
                    {activeAssessment.maskedPhone} · {formatINR(activeAssessment.totalAmount)} ·{' '}
                    <strong>{activeAssessment.paymentMethod}</strong> ({activeAssessment.paymentStatus}) · Status:{' '}
                    <strong>{activeAssessment.orderStatus}</strong>
                  </div>
                  <div className="text-[11.5px] text-[#667397] mt-0.5">
                    Address: {activeAssessment.shippingAddress || '—'}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-[26px] font-extrabold text-[#222B45] leading-none">
                    {activeAssessment.riskScore}
                    <span className="text-[13px] font-semibold text-[#7D87A3]">/100</span>
                  </div>
                  <div className="text-[11px] text-[#667397] mt-1">
                    Coverage: <strong>{activeAssessment.dataCoverage}</strong>
                  </div>
                </div>
              </div>

              {/* Action Controls */}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleReassessOrder(activeAssessment.orderId)}
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Re-assess Risk
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleEvaluateNbie(activeAssessment.orderId)}
                >
                  <Sparkles className="w-3.5 h-3.5" /> Evaluate NBIE Rescue
                </Button>
                <span className="text-[11px] text-[#667397] ml-auto">
                  Assessed: {formatDateTime(activeAssessment.assessedAt)}
                </span>
              </div>

              {/* Four-Pillar Breakdown */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[12px]">
                <div className="rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7] p-3">
                  <div className="text-[10.5px] uppercase text-[#667397] font-semibold">Behavioural</div>
                  <div className="font-mono text-[16px] font-extrabold text-[#222B45] mt-0.5">
                    {activeAssessment.behaviouralScore > 0
                      ? `+${activeAssessment.behaviouralScore}`
                      : activeAssessment.behaviouralScore}
                  </div>
                </div>
                <div className="rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7] p-3">
                  <div className="text-[10.5px] uppercase text-[#667397] font-semibold">Order Signals</div>
                  <div className="font-mono text-[16px] font-extrabold text-[#222B45] mt-0.5">
                    {activeAssessment.orderScore > 0
                      ? `+${activeAssessment.orderScore}`
                      : activeAssessment.orderScore}
                  </div>
                </div>
                <div className="rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7] p-3">
                  <div className="text-[10.5px] uppercase text-[#667397] font-semibold">Calling Outcome</div>
                  <div className="font-mono text-[16px] font-extrabold text-[#222B45] mt-0.5">
                    {activeAssessment.callingScore > 0
                      ? `+${activeAssessment.callingScore}`
                      : activeAssessment.callingScore}
                  </div>
                </div>
                <div className="rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7] p-3">
                  <div className="text-[10.5px] uppercase text-[#667397] font-semibold">Historical / PIN</div>
                  <div className="font-mono text-[16px] font-extrabold text-[#222B45] mt-0.5">
                    {activeAssessment.historicalScore > 0
                      ? `+${activeAssessment.historicalScore}`
                      : activeAssessment.historicalScore}
                  </div>
                </div>
              </div>

              {/* Exact Deterministic Reason Codes & Point Contributions */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-display font-bold text-[#465478]">
                    Deterministic Risk Factor Contributions
                  </span>
                  <Badge tone="neutral">DETERMINISTIC_RTO_ENGINE</Badge>
                </div>
                {Array.isArray(activeAssessment.reasons) && activeAssessment.reasons.length > 0 ? (
                  <div className="space-y-1.5">
                    {activeAssessment.reasons.map((r, idx) => {
                      const pts = Number(r.points || 0);
                      return (
                        <div
                          key={`${r.code}-${idx}`}
                          className={`rounded-[12px] border px-3 py-2 text-[12px] flex items-start justify-between gap-3 ${
                            pts > 0
                              ? 'bg-[#FFF5F6] border-[#FCD6DC] text-[#7F1D1D]'
                              : pts < 0
                              ? 'bg-[#EEFCF6] border-[#C9F4E2] text-[#14532D]'
                              : 'bg-[#F9FAFE] border-[#E7E9F7] text-[#465478]'
                          }`}
                        >
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold text-[11px]">{r.code}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/80 border border-current/15 font-semibold">
                                {r.pillar}
                              </span>
                              <span className="font-display font-bold">{r.title}</span>
                            </div>
                            <div className="text-[11.5px] opacity-90 mt-0.5">{r.detail}</div>
                          </div>
                          <span className="font-mono font-extrabold text-[13px] shrink-0">
                            {pts > 0 ? `+${pts}` : pts}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-[12px] bg-[#EEFCF6] border border-[#C9F4E2] px-3 py-2 text-[12px] text-[#14532D] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4" />
                    No elevated RTO risk factors detected for this order (Score 0 · LOW).
                  </div>
                )}
              </div>

              {/* Courier Telemetry & Customer History */}
              <div className="rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7] p-3 text-[12px] text-[#465478] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-display font-bold">Customer &amp; Courier Telemetry:</span>{' '}
                  Orders in Workspace: <strong>{activeAssessment.inputSnapshot?.customerOrderCount ?? 1}</strong> ·
                  Verified Courier RTO: <strong>{activeAssessment.verifiedCourierRtoCount ?? 0}</strong> · NDR:{' '}
                  <strong>{activeAssessment.verifiedCourierNdrCount ?? 0}</strong> · Delivered:{' '}
                  <strong>{activeAssessment.verifiedCourierDeliveredCount ?? 0}</strong>
                </div>
                <Badge tone="neutral">COURIER_TELEMETRY</Badge>
              </div>

              {/* Linked Qwen3-VL Intelligence (when WhatsApp-sourced) */}
              {activeAssessment.qwenIntelligence && (
                <div className="rounded-[14px] bg-[#EEF2FF] border border-[#CFD5F2] p-3 text-[12px] text-[#373F6E] space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-display font-bold">
                      Linked Qwen3-VL Conversation Intelligence
                    </span>
                    <Badge tone="info">
                      AI_EXTRACTED · {activeAssessment.qwenIntelligence.modelId}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(activeAssessment.qwenIntelligence.intents || []).map((it, idx) => (
                      <span
                        key={`${it.type}-${idx}`}
                        className="px-2 py-0.5 rounded-md bg-white border border-[#CFD5F2] text-[11px] font-mono"
                      >
                        {it.type} ({it.status} · {Math.round((Number(it.confidence) || 0) * 100)}%)
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Persisted NBIE Rescue Interventions Queue */}
      <div className="bg-white rounded-[22px] border border-[#E7E9F7] shadow-[0_1px_2px_rgba(34,43,69,0.03),0_12px_30px_-14px_rgba(68,78,128,0.12)] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-display font-bold text-[#222B45]">
              Persisted NBIE Rescue Interventions Queue
            </h3>
            <p className="text-[12px] text-[#667397]">
              Merchant-approved pre-dispatch interventions only (Calling SANDBOX · DRY_RUN · WhatsApp Sandbox)
            </p>
          </div>
          <Badge tone="neutral">
            Calibration: {liveCalibration?.status || 'CALIBRATION_PENDING'} ({liveCalibration?.completedSampleSize ?? 0} samples)
          </Badge>
        </div>

        {liveInterventions.length === 0 ? (
          <EmptyState
            icon={Sparkles}
            title="No NBIE rescue interventions yet"
            description="Click 'Evaluate NBIE Rescue' on any assessed order above to generate an explainable recommendation."
          />
        ) : (
          <div className="space-y-2">
            {liveInterventions.map((item) => (
              <div
                key={item.itemId}
                className="rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7] p-3 flex flex-wrap items-center justify-between gap-3 text-[12px]"
              >
                <div className="space-y-0.5">
                  <div className="font-display font-bold text-[#222B45]">
                    {item.orderNumber} · {item.interventionType} ·{' '}
                    <span className="text-[#4C56A8]">{item.status}</span>
                  </div>
                  <div className="text-[#667397] text-[11.5px]">
                    {item.explanation || item.reasonCodes}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.status === 'ACTION_APPROVAL_PENDING' && (
                    <>
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={actionBusy}
                        onClick={() => handleLiveInterventionAction(item, 'APPROVE')}
                      >
                        Approve
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={actionBusy}
                        onClick={() => handleLiveInterventionAction(item, 'REJECT')}
                      >
                        Reject
                      </Button>
                    </>
                  )}
                  {item.status === 'ACTION_APPROVED' && (
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={actionBusy}
                      onClick={() => handleLiveInterventionAction(item, 'EXECUTE')}
                    >
                      Execute (Sandbox)
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={actionBusy}
                    onClick={() => handleLiveInterventionAction(item, 'WHATSAPP')}
                  >
                    WhatsApp Sandbox
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
