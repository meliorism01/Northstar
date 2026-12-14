import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Inbox,
  Upload,
  FilePlus2,
  MessageSquarePlus,
  Store,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Plus,
  Trash2,
  Eye,
  Save,
  ShieldCheck,
  Clock,
  Sparkles,
  UserCheck,
  FileSpreadsheet,
  ArrowRight,
  Image as ImageIcon,
} from 'lucide-react';
import {
  PageHeader,
  KpiCard,
  Button,
  Tabs,
  Field,
  inputClass,
  SectionTitle,
  Hint,
  EmptyState,
  Badge,
} from '../components/ui/Primitives';
import {
  fetchIntakeOverview,
  fetchIntakeSources,
  fetchIntakeJobs,
  submitManualIntakeOrder,
  uploadIntakeCsvFile,
  updateCsvJobMapping,
  previewCsvJobRecords,
  processCsvImportJob,
  uploadWhatsAppScreenshots,
  fetchWhatsAppConversations,
  fetchWhatsAppConversationDetail,
  fetchOrderDrafts,
  fetchOrderDraftDetail,
  updateOrderDraft,
  approveOrderDraft,
  rejectOrderDraft,
  validateOrderDraft,
  fetchOrderDraftValidation,
  correctOrderDraftFields,
  requestOrderDraftClarification,
  fetchOrderDraftHistory,
} from '../services/api/intakeApi';
import { fetchCustomers } from '../services/api/customersApi';
import {
  fetchOcrHealth,
  fetchOcrDocuments,
  fetchOcrDocumentDetail,
  retryOcrDocument,
  uploadOcrDocumentWithProgress,
} from '../services/api/ocrApi';
import {
  fetchAiHealth,
  analyzeConversationWithAi,
  fetchConversationAiAnalysis,
  updateIntentLifecycle,
  reviewAiAnalysis,
} from '../services/api/aiApi';
import { useAuthStore, hasMinimumRole } from '../store/useAuthStore';
import { useOrdexaStore } from '../store/useOrdexaStore';
import { formatINR, formatDateTime } from '../utils/formatters';

const WORKSPACE_TABS = [
  { id: 'DASHBOARD', label: 'Intake Overview & Sources' },
  { id: 'MANUAL', label: 'Manual Order Entry' },
  { id: 'CSV', label: 'CSV Batch Import' },
  { id: 'WHATSAPP', label: 'WhatsApp Screenshots & Drafts' },
];

const STATUS_STYLE = {
  COMPLETED: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  COMPLETED_WITH_ERRORS: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  READY_TO_PROCESS: 'bg-[#EEF2FF] text-[#545C9E] border-[#DFE1F5]',
  PROCESSING: 'bg-[#EEF2FF] text-[#545C9E] border-[#DFE1F5]',
  FAILED: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
  REVIEW_REQUIRED: 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]',
  APPROVED: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  REJECTED: 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]',
  ACTIVE: 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]',
  FOUNDATION_READY: 'bg-[#EEF2FF] text-[#545C9E] border-[#DFE1F5]',
  COMING_SOON: 'bg-[#F1F2F9] text-[#6A7594] border-[#DFE1F5]',
};

function StatusPill({ value }) {
  if (!value) return <span className="text-[12px] text-[#8891AA]">—</span>;
  const cls = STATUS_STYLE[value] || 'bg-[#F1F2F9] text-[#465478] border-[#DFE1F5]';
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold border ${cls}`}>
      {String(value).replace(/_/g, ' ')}
    </span>
  );
}

function ProvenanceBadge({ meta }) {
  if (!meta) return null;
  const isMerchant = meta.origin === 'MERCHANT_CONFIRMED' || meta.origin === 'MERCHANT_MANUAL_DRAFT';
  const label = isMerchant
    ? 'MERCHANT CONFIRMED'
    : `${meta.stub ? 'DEV STUB' : (meta.origin || meta.source || 'AI EXTRACTED')} · ${Math.round(
        (Number(meta.confidence) || 0) * 100
      )}%`;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-display font-bold border ${
        isMerchant
          ? 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]'
          : meta.stub
          ? 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]'
          : 'bg-[#EEF2FF] text-[#4C56A8] border-[#CFD5F2]'
      }`}
    >
      {isMerchant ? <UserCheck className="w-2.5 h-2.5" /> : <Sparkles className="w-2.5 h-2.5" />}
      {label}
    </span>
  );
}

const EMPTY_MANUAL_ITEM = () => ({
  productName: '',
  sku: '',
  quantity: 1,
  unitPrice: '',
  discount: '0',
  variant: '',
  size: '',
  color: '',
});

export function OrderIntakePage() {
  const navigate = useNavigate();
  const currentRole = useAuthStore((s) => s.currentRole);
  const canOperate = hasMinimumRole(currentRole, 'OPERATOR');
  const addToast = useOrdexaStore((s) => s.addToast);

  const [activeTab, setActiveTab] = useState('DASHBOARD');
  const [overview, setOverview] = useState(null);
  const [sources, setSources] = useState([]);
  const [jobsHistory, setJobsHistory] = useState([]);
  const [loadingOverview, setLoadingOverview] = useState(true);

  // ── Manual Order State ────────────────────────────────────────────────────
  const [existingCustomers, setExistingCustomers] = useState([]);
  const [customerMode, setCustomerMode] = useState('NEW');
  const [manualForm, setManualForm] = useState({
    orderNumber: '',
    existingCustomerId: '',
    customerName: '',
    customerPhone: '',
    customerEmail: '',
    paymentMode: 'COD',
    currency: 'INR',
    shippingCharges: '0',
    taxAmount: '0',
    discount: '0',
    houseFlatNumber: '',
    addressLine1: '',
    addressLine2: '',
    locality: '',
    landmark: '',
    city: '',
    state: '',
    pincode: '',
    country: 'India',
    notes: '',
    customerInstructions: '',
  });
  const [manualItems, setManualItems] = useState([EMPTY_MANUAL_ITEM()]);
  const [submittingManual, setSubmittingManual] = useState(false);
  const [lastManualResult, setLastManualResult] = useState(null);

  // ── CSV Wizard State ──────────────────────────────────────────────────────
  const [csvUploadState, setCsvUploadState] = useState(null);
  const [csvMapping, setCsvMapping] = useState({});
  const [saveCsvProfileFlag, setSaveCsvProfileFlag] = useState(false);
  const [csvProfileName, setCsvProfileName] = useState('');
  const [csvPreview, setCsvPreview] = useState(null);
  const [csvProcessedJob, setCsvProcessedJob] = useState(null);
  const [csvBusy, setCsvBusy] = useState(false);

  // ── WhatsApp Screenshot & Draft State ─────────────────────────────────────
  const [waFiles, setWaFiles] = useState([]);
  const [waConvLabel, setWaConvLabel] = useState('');
  const [waHintName, setWaHintName] = useState('');
  const [waHintPhone, setWaHintPhone] = useState('');
  const [waAppendConvId, setWaAppendConvId] = useState('');
  const [waUploading, setWaUploading] = useState(false);

  const [conversations, setConversations] = useState([]);
  const [selectedConversation, setSelectedConversation] = useState(null);
  const [draftsList, setDraftsList] = useState([]);
  const [draftFilterStatus, setDraftFilterStatus] = useState('REVIEW_REQUIRED');
  const [selectedDraft, setSelectedDraft] = useState(null);
  const [draftEditState, setDraftEditState] = useState(null);
  const [reviewNote, setReviewNote] = useState('');
  const [draftBusy, setDraftBusy] = useState(false);

  // ── OCR Extraction Layer State ────────────────────────────────────────────
  const [ocrHealth, setOcrHealth] = useState(null);
  const [ocrDocs, setOcrDocs] = useState([]);
  const [selectedOcrDoc, setSelectedOcrDoc] = useState(null);
  const [ocrLanguage, setOcrLanguage] = useState('en');
  const [ocrPreprocessing, setOcrPreprocessing] = useState(true);
  const [ocrUploadPct, setOcrUploadPct] = useState(0);
  const [ocrBusy, setOcrBusy] = useState(false);

  // ── AI Conversation Intelligence (Qwen3-VL) State ─────────────────────────
  const [aiHealth, setAiHealth] = useState(null);
  const [aiAnalysis, setAiAnalysis] = useState(null);
  const [aiTextInput, setAiTextInput] = useState('');
  const [aiBusy, setAiBusy] = useState(false);

  // ── Phase 2 Canonical Data Validation & Correction History ────────────────
  const [canonicalValidation, setCanonicalValidation] = useState(null);
  const [draftHistory, setDraftHistory] = useState([]);

  const loadIntakeDashboard = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const [ov, src, jobsPage] = await Promise.all([
        fetchIntakeOverview(),
        fetchIntakeSources(),
        fetchIntakeJobs({ page: 0, size: 15 }),
      ]);
      setOverview(ov);
      setSources(src || []);
      setJobsHistory(jobsPage?.items || []);
    } catch (err) {
      addToast({
        title: 'Intake Load Error',
        message: err.message || 'Unable to load Unified Order Intake overview.',
        tone: 'error',
      });
    } finally {
      setLoadingOverview(false);
    }
  }, [addToast]);

  const loadCustomersForManual = useCallback(async () => {
    try {
      const page = await fetchCustomers({ page: 0, size: 50 });
      setExistingCustomers(page?.items || []);
    } catch {
      // Non-blocking
    }
  }, []);

  const loadWhatsAppAndDrafts = useCallback(async () => {
    try {
      const [convPage, draftPage, ocrPage, healthRes, aiHealthRes] = await Promise.all([
        fetchWhatsAppConversations({ page: 0, size: 20 }),
        fetchOrderDrafts({
          status: draftFilterStatus === 'ALL' ? '' : draftFilterStatus,
          page: 0,
          size: 20,
        }),
        fetchOcrDocuments({ page: 0, size: 10 }).catch(() => ({ items: [] })),
        fetchOcrHealth().catch(() => null),
        fetchAiHealth().catch(() => null),
      ]);
      setConversations(convPage?.items || []);
      setDraftsList(draftPage?.items || []);
      setOcrDocs(ocrPage?.items || []);
      if (healthRes) setOcrHealth(healthRes);
      if (aiHealthRes) setAiHealth(aiHealthRes);
    } catch (err) {
      addToast({
        title: 'Draft Queue Error',
        message: err.message || 'Failed to load WhatsApp conversations and drafts.',
        tone: 'error',
      });
    }
  }, [draftFilterStatus, addToast]);

  useEffect(() => {
    loadIntakeDashboard();
  }, [loadIntakeDashboard]);

  useEffect(() => {
    if (activeTab === 'MANUAL') {
      loadCustomersForManual();
    } else if (activeTab === 'WHATSAPP') {
      loadWhatsAppAndDrafts();
    }
  }, [activeTab, loadCustomersForManual, loadWhatsAppAndDrafts]);

  // Live poll whenever Qwen analysis is QUEUED or PROCESSING so UI auto-refreshes on completion
  useEffect(() => {
    const status = aiAnalysis?.processingStatus;
    const convId = aiAnalysis?.conversationId || selectedConversation?.conversation?.id;
    const draftId = selectedDraft?.id;
    if (!convId || (status !== 'PROCESSING' && status !== 'QUEUED')) {
      return undefined;
    }
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const latestAi = await fetchConversationAiAnalysis(convId);
        if (cancelled || !latestAi) return;
        setAiAnalysis(latestAi);
        if (latestAi.processingStatus !== 'PROCESSING' && latestAi.processingStatus !== 'QUEUED') {
          clearInterval(timer);
          if (draftId) {
            const refreshedDraft = await fetchOrderDraftDetail(draftId);
            if (!cancelled && refreshedDraft) {
              hydrateDraftEditor(refreshedDraft);
            }
          }
          if (!cancelled) {
            loadWhatsAppAndDrafts();
          }
        }
      } catch {
        // Ignore transient polling errors while inference is running
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [aiAnalysis?.processingStatus, aiAnalysis?.conversationId, selectedConversation?.conversation?.id, selectedDraft?.id, loadWhatsAppAndDrafts]);

  // Populate editable state when a draft is selected
  const hydrateDraftEditor = (draft) => {
    setSelectedDraft(draft);
    const c = draft.customerData || {};
    const s = draft.shippingAddressData || {};
    const f = draft.financialData || {};
    const items =
      Array.isArray(draft.itemsData) && draft.itemsData.length > 0
        ? draft.itemsData.map((it) => ({
            productName: it.productName || '',
            sku: it.sku || '',
            quantity: Number(it.quantity) || 1,
            unitPrice: it.unitPrice ?? '',
            discount: it.discount ?? '0',
            variant: it.variant || '',
            size: it.size || '',
            color: it.color || '',
          }))
        : [EMPTY_MANUAL_ITEM()];

    setDraftEditState({
      fullName: c.fullName || '',
      phone: c.phone || '',
      email: c.email || '',
      houseFlatNumber: s.houseFlatNumber || '',
      addressLine1: s.addressLine1 || '',
      addressLine2: s.addressLine2 || '',
      locality: s.locality || '',
      landmark: s.landmark || '',
      city: s.city || '',
      state: s.state || '',
      pincode: s.pincode || '',
      country: s.country || 'India',
      paymentMode: f.paymentMode || 'UNKNOWN',
      currency: f.currency || 'INR',
      shippingCharges: f.shippingCharges || '0',
      discount: f.discount || '0',
      taxAmount: f.taxAmount || '0',
      items,
      merchantNotes: draft.merchantNotes || '',
      customerInstructions: draft.customerInstructions || '',
    });

    if (draft?.id) {
      Promise.all([
        fetchOrderDraftValidation(draft.id).catch(() => null),
        fetchOrderDraftHistory(draft.id).catch(() => []),
      ]).then(([valRes, histRes]) => {
        setCanonicalValidation(valRes || null);
        setDraftHistory(Array.isArray(histRes) ? histRes : []);
      });
    } else {
      setCanonicalValidation(null);
      setDraftHistory([]);
    }
  };

  const handleOpenDraftById = async (draftId) => {
    try {
      setDraftBusy(true);
      const detail = await fetchOrderDraftDetail(draftId);
      hydrateDraftEditor(detail);
      if (detail.conversationId) {
        const [convDetail, existingAi] = await Promise.all([
          fetchWhatsAppConversationDetail(detail.conversationId),
          fetchConversationAiAnalysis(detail.conversationId).catch(() => null),
        ]);
        setSelectedConversation(convDetail);
        setAiAnalysis(existingAi);
      } else {
        setSelectedConversation(null);
        setAiAnalysis(null);
      }
      setActiveTab('WHATSAPP');
    } catch (err) {
      addToast({ title: 'Draft Load Failed', message: err.message, tone: 'error' });
    } finally {
      setDraftBusy(false);
    }
  };

  // ── Manual Order Handlers ─────────────────────────────────────────────────

  const handleManualSubmit = async (saveAsDraft) => {
    if (!canOperate) return;
    setSubmittingManual(true);
    setLastManualResult(null);
    try {
      const payload = {
        orderNumber: manualForm.orderNumber || null,
        existingCustomerId:
          customerMode === 'EXISTING' && manualForm.existingCustomerId
            ? manualForm.existingCustomerId
            : null,
        customerName: manualForm.customerName || null,
        customerPhone: manualForm.customerPhone || null,
        customerEmail: manualForm.customerEmail || null,
        paymentMode: manualForm.paymentMode,
        currency: manualForm.currency || 'INR',
        discount: Number(manualForm.discount || 0),
        shippingCharges: Number(manualForm.shippingCharges || 0),
        taxAmount: Number(manualForm.taxAmount || 0),
        shippingAddress: {
          houseFlatNumber: manualForm.houseFlatNumber || null,
          addressLine1: manualForm.addressLine1 || null,
          addressLine2: manualForm.addressLine2 || null,
          locality: manualForm.locality || null,
          landmark: manualForm.landmark || null,
          city: manualForm.city || null,
          state: manualForm.state || null,
          pincode: manualForm.pincode || null,
          country: manualForm.country || 'India',
        },
        items: manualItems.map((it) => ({
          productName: it.productName,
          sku: it.sku || null,
          quantity: Number(it.quantity || 1),
          unitPrice: it.unitPrice !== '' ? Number(it.unitPrice) : null,
          discount: Number(it.discount || 0),
          variant: it.variant || null,
          size: it.size || null,
          color: it.color || null,
        })),
        notes: manualForm.notes || null,
        customerInstructions: manualForm.customerInstructions || null,
        saveAsDraft,
      };

      const res = await submitManualIntakeOrder(payload);
      setLastManualResult(res);
      await loadIntakeDashboard();
      if (res.savedAsDraft) {
        addToast({
          title: 'Order Saved as Draft',
          message: 'Staged into Order Draft review queue without prematurely scoring RTO.',
          tone: 'info',
        });
      } else {
        addToast({
          title: 'Canonical Order Created',
          message: `Order ${res.order?.order?.orderNumber} ingested & assessed (${res.rtoAssessment?.riskBand || 'SCORED'}).`,
          tone: 'success',
        });
      }
    } catch (err) {
      addToast({
        title: 'Manual Intake Error',
        message: err.message || 'Validation failed for manual order.',
        tone: 'error',
      });
    } finally {
      setSubmittingManual(false);
    }
  };

  // ── CSV Handlers ──────────────────────────────────────────────────────────

  const handleDownloadCsvSample = () => {
    const sample = [
      'order_id,customer_name,customer_mobile,customer_email,product_name,sku,qty,unit_price,payment_type,address_line1,landmark,city,state,delivery_pincode,instructions',
      'CSV-9001,Aarav Kulkarni,9876543210,aarav@example.in,Classic Linen Kurta,KRT-LIN-M,1,1499,COD,"Flat 402, Shanti Residency, Baner","Near Balewadi High Street",Pune,Maharashtra,411045,"Call at gate"',
      'CSV-9002,Meera Nair,9823456712,meera@example.in,Handloom Cotton Saree,SAR-COT-01,2,2199,UPI,"12/B Indiranagar 2nd Stage","Opposite Metro Pillar 54",Bengaluru,Karnataka,560038,"Leave with security"',
    ].join('\n');
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ordexa_sample_orders.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCsvFileSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvBusy(true);
    setCsvPreview(null);
    setCsvProcessedJob(null);
    try {
      const uploaded = await uploadIntakeCsvFile(file);
      setCsvUploadState(uploaded);
      setCsvMapping(uploaded.suggestedMapping || {});
      addToast({
        title: 'CSV Headers Detected',
        message: `Detected ${uploaded.detectedHeaders?.length || 0} columns across ${uploaded.job?.totalRecords || 0} row(s).`,
        tone: 'info',
      });
    } catch (err) {
      addToast({ title: 'CSV Upload Failed', message: err.message, tone: 'error' });
    } finally {
      setCsvBusy(false);
      e.target.value = '';
    }
  };

  const handleSaveMappingAndPreview = async () => {
    if (!csvUploadState?.job?.id) return;
    setCsvBusy(true);
    try {
      await updateCsvJobMapping(csvUploadState.job.id, {
        columnToCanonicalField: csvMapping,
        saveAsProfile: saveCsvProfileFlag,
        profileName: csvProfileName || null,
        setAsDefault: false,
      });
      const preview = await previewCsvJobRecords(csvUploadState.job.id);
      setCsvPreview(preview);
      addToast({
        title: 'Normalized Preview Ready',
        message: `${preview.validCount} valid, ${preview.invalidCount} invalid, ${preview.duplicateCount} duplicate(s).`,
        tone: 'info',
      });
    } catch (err) {
      addToast({ title: 'Mapping / Preview Error', message: err.message, tone: 'error' });
    } finally {
      setCsvBusy(false);
    }
  };

  const handleExecuteCsvImport = async () => {
    if (!csvUploadState?.job?.id) return;
    setCsvBusy(true);
    try {
      const jobRes = await processCsvImportJob(csvUploadState.job.id);
      setCsvProcessedJob(jobRes);
      await loadIntakeDashboard();
      addToast({
        title: 'CSV Import Completed',
        message: `Imported ${jobRes.successfulRecords} canonical order(s); skipped ${jobRes.duplicateRecords} duplicate(s); failed ${jobRes.failedRecords}.`,
        tone: jobRes.failedRecords > 0 ? 'warning' : 'success',
      });
    } catch (err) {
      addToast({ title: 'CSV Import Failed', message: err.message, tone: 'error' });
    } finally {
      setCsvBusy(false);
    }
  };

  // ── WhatsApp Screenshot & Draft Handlers ──────────────────────────────────

  const handleUploadWhatsAppScreenshots = async (e) => {
    e.preventDefault();
    if (!waFiles.length) {
      addToast({
        title: 'Select Screenshots',
        message: 'Choose at least one PNG, JPG, JPEG, or WEBP screenshot.',
        tone: 'warning',
      });
      return;
    }
    setWaUploading(true);
    try {
      const convDetail = await uploadWhatsAppScreenshots({
        files: waFiles,
        conversationId: waAppendConvId || undefined,
        conversationLabel: waConvLabel,
        customerHintName: waHintName,
        customerHintPhone: waHintPhone,
      });
      setSelectedConversation(convDetail);
      if (convDetail.draft) {
        hydrateDraftEditor(convDetail.draft);
        await handleOpenDraftById(convDetail.draft.id);
      }
      setWaFiles([]);
      setWaConvLabel('');
      await Promise.all([loadWhatsAppAndDrafts(), loadIntakeDashboard()]);
      addToast({
        title: 'Screenshots Analyzed & Draft Populated',
        message: 'OCR, Qwen3-VL extraction, and Canonical Validation completed. Review fields before approving.',
        tone: 'success',
      });
    } catch (err) {
      // If browser/proxy timed out while backend inference continues, load latest draft so live polling tracks completion
      try {
        const latestDrafts = await fetchOrderDrafts({ page: 0, size: 5, status: 'REVIEW_REQUIRED' });
        await loadWhatsAppAndDrafts();
        const newest = latestDrafts?.items?.[0];
        if (newest?.id) {
          await handleOpenDraftById(newest.id);
          addToast({
            title: 'Qwen3-VL Analysis Running in Background',
            message: 'Draft staged; fields will auto-refresh as soon as Qwen3-VL completes.',
            tone: 'info',
          });
          return;
        }
      } catch {
        // Fall through to error toast
      }
      addToast({ title: 'Screenshot Upload Failed', message: err.message, tone: 'error' });
    } finally {
      setWaUploading(false);
    }
  };

  const handleOcrFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !canOperate) return;
    setOcrBusy(true);
    setOcrUploadPct(0);
    try {
      const detail = await uploadOcrDocumentWithProgress(file, {
        sourceType: 'WHATSAPP_SCREENSHOT',
        language: ocrLanguage,
        preprocessingEnabled: ocrPreprocessing,
        onProgress: (pct) => setOcrUploadPct(pct),
      });
      setSelectedOcrDoc(detail);
      await loadWhatsAppAndDrafts();
      const status = detail?.document?.processingStatus;
      addToast({
        title: status === 'COMPLETED' ? 'OCR Text Extraction Complete' : 'OCR Processing Recorded',
        message:
          status === 'COMPLETED'
            ? `Extracted ${detail?.document?.blockCount || 0} text region(s) (${Math.round(
                (Number(detail?.document?.overallConfidence) || 0) * 100
              )}% confidence).`
            : detail?.document?.errorMessage || `Status: ${status}`,
        tone: status === 'COMPLETED' ? 'success' : 'warning',
      });
    } catch (err) {
      addToast({ title: 'OCR Extraction Error', message: err.message, tone: 'error' });
    } finally {
      setOcrBusy(false);
      e.target.value = '';
    }
  };

  const handleSelectOcrDoc = async (docId) => {
    setOcrBusy(true);
    try {
      const detail = await fetchOcrDocumentDetail(docId);
      setSelectedOcrDoc(detail);
    } catch (err) {
      addToast({ title: 'OCR Load Failed', message: err.message, tone: 'error' });
    } finally {
      setOcrBusy(false);
    }
  };

  const handleRetryOcr = async (docId) => {
    if (!canOperate) return;
    setOcrBusy(true);
    try {
      const detail = await retryOcrDocument(docId, {
        language: ocrLanguage,
        preprocessingEnabled: ocrPreprocessing,
      });
      setSelectedOcrDoc(detail);
      await loadWhatsAppAndDrafts();
      addToast({
        title: 'OCR Retry Finished',
        message: `Document status: ${detail?.document?.processingStatus}`,
        tone: detail?.document?.processingStatus === 'COMPLETED' ? 'success' : 'warning',
      });
    } catch (err) {
      addToast({ title: 'OCR Retry Failed', message: err.message, tone: 'error' });
    } finally {
      setOcrBusy(false);
    }
  };

  // ── AI Conversation Intelligence Handlers ─────────────────────────────────

  const handleRunAiAnalysis = async (forceReanalyze = false) => {
    const convId = selectedConversation?.conversation?.id || selectedDraft?.conversationId;
    if (!convId || !canOperate) return;
    setAiBusy(true);
    try {
      const textLines = aiTextInput
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const res = await analyzeConversationWithAi(convId, {
        sourceType: textLines.length > 0 ? 'WHATSAPP_TEXT_EXPORT' : 'WHATSAPP_SCREENSHOT',
        textMessages: textLines.length > 0 ? textLines : null,
        includeImages: false,
        forceReanalyze,
      });
      setAiAnalysis(res);
      addToast({
        title:
          res.processingStatus === 'COMPLETED'
            ? 'Qwen3-VL Analysis Complete'
            : 'AI Analysis Recorded',
        message:
          res.processingStatus === 'COMPLETED'
            ? `Detected ${res.intents?.length || 0} intent(s) in ${res.latencyMs || 0} ms.`
            : res.errorMessage || `Status: ${res.processingStatus}`,
        tone: res.processingStatus === 'COMPLETED' ? 'success' : 'warning',
      });
    } catch (err) {
      addToast({ title: 'AI Analysis Error', message: err.message, tone: 'error' });
    } finally {
      setAiBusy(false);
    }
  };

  const handleIntentLifecycleUpdate = async (intentId, lifecycleStatus) => {
    if (!canOperate) return;
    setAiBusy(true);
    try {
      await updateIntentLifecycle(intentId, {
        lifecycleStatus,
        resolutionNote: `Marked ${lifecycleStatus} by merchant reviewer`,
      });
      const convId = selectedConversation?.conversation?.id || selectedDraft?.conversationId;
      if (convId) {
        const refreshed = await fetchConversationAiAnalysis(convId);
        setAiAnalysis(refreshed);
      }
      addToast({
        title: 'Intent Lifecycle Updated',
        message: `Intent transitioned to ${lifecycleStatus}.`,
        tone: 'info',
      });
    } catch (err) {
      addToast({ title: 'Intent Update Error', message: err.message, tone: 'error' });
    } finally {
      setAiBusy(false);
    }
  };

  const handleReviewAiAnalysis = async (reviewStatus, syncToOrderDraft) => {
    if (!aiAnalysis?.id || !canOperate) return;
    setAiBusy(true);
    try {
      const updated = await reviewAiAnalysis(aiAnalysis.id, {
        reviewStatus,
        reviewNote: reviewNote || `Merchant review: ${reviewStatus}`,
        syncToOrderDraft,
      });
      setAiAnalysis(updated);
      if (syncToOrderDraft && selectedDraft?.id) {
        const refreshedDraft = await fetchOrderDraftDetail(selectedDraft.id);
        hydrateDraftEditor(refreshedDraft);
      }
      addToast({
        title: syncToOrderDraft ? 'AI Extraction Synced to Draft' : 'AI Review Saved',
        message: `Review status: ${reviewStatus}. Complete draft approval to create canonical order.`,
        tone: 'success',
      });
    } catch (err) {
      addToast({ title: 'AI Review Failed', message: err.message, tone: 'error' });
    } finally {
      setAiBusy(false);
    }
  };

  const handleValidateDraftNow = async () => {
    if (!selectedDraft) return;
    setDraftBusy(true);
    try {
      const [valRes, histRes] = await Promise.all([
        validateOrderDraft(selectedDraft.id),
        fetchOrderDraftHistory(selectedDraft.id).catch(() => []),
      ]);
      setCanonicalValidation(valRes);
      setDraftHistory(Array.isArray(histRes) ? histRes : []);
      addToast({
        title: 'Canonical Validation Complete',
        message: `Status: ${valRes.status} (${valRes.completenessScore}% complete, ${valRes.errors?.length || 0} error(s), ${valRes.warnings?.length || 0} warning(s)).`,
        tone: valRes.errors?.length ? 'warning' : 'success',
      });
    } catch (err) {
      addToast({ title: 'Validation Error', message: err.message, tone: 'error' });
    } finally {
      setDraftBusy(false);
    }
  };

  const handleRequestClarification = async () => {
    if (!selectedDraft) return;
    setDraftBusy(true);
    try {
      const updated = await requestOrderDraftClarification(selectedDraft.id, {
        missingFields: selectedDraft.missingFields || [],
        message: reviewNote || 'Clarification requested from customer for missing/ambiguous order details.',
      });
      hydrateDraftEditor(updated);
      addToast({
        title: 'Clarification Logged',
        message: 'Draft flagged for customer clarification in audit history.',
        tone: 'info',
      });
    } catch (err) {
      addToast({ title: 'Clarification Failed', message: err.message, tone: 'error' });
    } finally {
      setDraftBusy(false);
    }
  };

  const handleSaveDraftEdits = async () => {
    if (!selectedDraft || !draftEditState) return;
    setDraftBusy(true);
    try {
      const updated = await correctOrderDraftFields(selectedDraft.id, {
        customer: {
          fullName: draftEditState.fullName,
          phone: draftEditState.phone,
          email: draftEditState.email || null,
        },
        shippingAddress: {
          houseFlatNumber: draftEditState.houseFlatNumber || null,
          addressLine1: draftEditState.addressLine1,
          addressLine2: draftEditState.addressLine2 || null,
          locality: draftEditState.locality || null,
          landmark: draftEditState.landmark || null,
          city: draftEditState.city,
          state: draftEditState.state,
          pincode: draftEditState.pincode,
          country: draftEditState.country || 'India',
        },
        financial: {
          paymentMode: draftEditState.paymentMode,
          currency: draftEditState.currency || 'INR',
          shippingCharges: String(draftEditState.shippingCharges || '0'),
          discount: String(draftEditState.discount || '0'),
          taxAmount: String(draftEditState.taxAmount || '0'),
        },
        items: draftEditState.items.map((it) => ({
          productName: it.productName,
          sku: it.sku || null,
          quantity: Number(it.quantity || 1),
          unitPrice: String(it.unitPrice || '0'),
          discount: String(it.discount || '0'),
          variant: it.variant || null,
          size: it.size || null,
          color: it.color || null,
        })),
        merchantNotes: draftEditState.merchantNotes,
        customerInstructions: draftEditState.customerInstructions,
        reason: reviewNote || 'Merchant field correction in Order Intake Review',
      });
      hydrateDraftEditor(updated);
      await loadWhatsAppAndDrafts();
      addToast({
        title: 'Draft Updated & Re-Validated',
        message: `Edited fields marked MERCHANT_CONFIRMED. Remaining issues: ${updated.validationIssues?.length || 0}.`,
        tone: 'success',
      });
    } catch (err) {
      addToast({ title: 'Draft Save Failed', message: err.message, tone: 'error' });
    } finally {
      setDraftBusy(false);
    }
  };

  const handleApproveDraft = async () => {
    if (!selectedDraft) return;
    setDraftBusy(true);
    try {
      const res = await approveOrderDraft(selectedDraft.id, reviewNote);
      hydrateDraftEditor(res.draft);
      await Promise.all([loadWhatsAppAndDrafts(), loadIntakeDashboard()]);
      addToast({
        title: 'Draft Approved into Canonical Order',
        message: `Created Order ${res.createdOrder?.order?.orderNumber} and ran 4-pillar RTO assessment.`,
        tone: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Draft Cannot Be Approved Yet',
        message: err.message || 'Complete missing required fields and save edits before approving.',
        tone: 'error',
      });
    } finally {
      setDraftBusy(false);
    }
  };

  const handleRejectDraft = async () => {
    if (!selectedDraft) return;
    setDraftBusy(true);
    try {
      const updated = await rejectOrderDraft(selectedDraft.id, reviewNote || 'Rejected by merchant reviewer');
      hydrateDraftEditor(updated);
      await Promise.all([loadWhatsAppAndDrafts(), loadIntakeDashboard()]);
      addToast({
        title: 'Draft Rejected',
        message: 'Draft rejected cleanly; no canonical order was created.',
        tone: 'info',
      });
    } catch (err) {
      addToast({ title: 'Reject Failed', message: err.message, tone: 'error' });
    } finally {
      setDraftBusy(false);
    }
  };

  return (
    <div className="space-y-7" data-testid="unified-order-intake-page">
      <PageHeader
        eyebrow="Phase 2 · Standardized Multi-Channel Ingestion"
        title="Unified Order"
        accentWord="Intake"
        subtitle="Ingest orders from Shopify, WooCommerce, CSV batches, Manual entry, and WhatsApp chat screenshots into one canonical normalization, validation, deduplication, Customer Graph, and RTO pipeline."
        icon={Inbox}
        iconTone="peri"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={loadIntakeDashboard}>
              <RefreshCw className="w-3.5 h-3.5" /> Refresh Metrics
            </Button>
            <Button variant="outline" size="sm" onClick={() => navigate('/app/integrations')}>
              <Store className="w-3.5 h-3.5 text-[#7584D6]" /> Store Connectors
            </Button>
            <Button variant="primary" size="sm" onClick={() => setActiveTab('MANUAL')}>
              <FilePlus2 className="w-3.5 h-3.5" /> New Manual Order
            </Button>
          </>
        }
      />

      <Tabs tabs={WORKSPACE_TABS} activeTab={activeTab} onChange={setActiveTab} />

      {/* ═══════════════════════════════════════════════════════════════════════
          TAB 1: UNIFIED INTAKE DASHBOARD & SOURCE SELECTION
          ═══════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'DASHBOARD' && (
        <div className="space-y-7">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
            <KpiCard
              label="Total Canonical Orders"
              value={loadingOverview ? '…' : String(overview?.totalOrdersReceived ?? 0)}
              subtext="Across all intake sources"
              icon={Inbox}
              tone="peri"
            />
            <KpiCard
              label="Drafts Awaiting Review"
              value={loadingOverview ? '…' : String(overview?.draftsAwaitingReviewCount ?? 0)}
              subtext="WhatsApp & manual drafts"
              icon={MessageSquarePlus}
              tone="amber"
            />
            <KpiCard
              label="Connected Storefronts"
              value={loadingOverview ? '…' : String(overview?.connectedStoresCount ?? 0)}
              subtext="Shopify & WooCommerce"
              icon={Store}
              tone="emerald"
            />
            <KpiCard
              label="Pending Import Jobs"
              value={loadingOverview ? '…' : String(overview?.pendingImportsCount ?? 0)}
              subtext="Awaiting mapping or run"
              icon={Clock}
              tone="peri"
            />
            <KpiCard
              label="Jobs With Row Errors"
              value={loadingOverview ? '…' : String(overview?.failedImportsCount ?? 0)}
              subtext="Inspect row error reports"
              icon={AlertTriangle}
              tone="coral"
            />
          </div>

          {/* Orders by Source Channel Breakdown */}
          {overview?.ordersBySource && (
            <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6">
              <SectionTitle
                title="Canonical Orders by Source Channel"
                subtitle="Every source maps to the exact same canonical order, structured address, Customer Intelligence Graph, and 4-Pillar RTO assessment."
              />
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {Object.entries(overview.ordersBySource).map(([src, count]) => (
                  <div
                    key={src}
                    className="rounded-[16px] bg-[#F9FAFE] border border-[#E7E9F7] px-4 py-3 flex items-center justify-between"
                  >
                    <span className="text-[12px] font-display font-bold text-[#5C6888]">
                      {src.replace(/_/g, ' ')}
                    </span>
                    <span className="text-[16px] font-display font-extrabold text-[#465478] num">
                      {count}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Source Selection Entry Grid */}
          <section className="space-y-4">
            <SectionTitle
              title="Order Intake Sources"
              subtitle="Launch an intake workflow or manage external store webhooks and synchronization."
            />
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {sources.map((src) => {
                const isComingSoon = src.status === 'COMING_SOON';
                return (
                  <div
                    key={src.sourceCode}
                    className={`rounded-[22px] bg-white border p-5 flex flex-col justify-between gap-4 shadow-rescale-card ${
                      isComingSoon ? 'border-[#ECEEF8] opacity-85' : 'border-[#DFE1F5]'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-display font-bold uppercase tracking-wider text-[#7D87A3]">
                          {src.category}
                        </span>
                        <StatusPill value={src.status} />
                      </div>
                      <h3 className="font-display text-[16px] font-extrabold text-[#465478]">
                        {src.displayName}
                      </h3>
                      <p className="text-[12.5px] text-[#6A7594] leading-relaxed">
                        {src.description}
                      </p>
                    </div>
                    <div>
                      {src.sourceCode === 'MANUAL' && (
                        <Button variant="primary" size="sm" onClick={() => setActiveTab('MANUAL')}>
                          Create Manual Order <ArrowRight className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {src.sourceCode === 'CSV' && (
                        <Button variant="primary" size="sm" onClick={() => setActiveTab('CSV')}>
                          Upload &amp; Map CSV <ArrowRight className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {src.sourceCode === 'WHATSAPP_SCREENSHOT' && (
                        <Button variant="primary" size="sm" onClick={() => setActiveTab('WHATSAPP')}>
                          Upload Screenshots <ArrowRight className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {(src.sourceCode === 'SHOPIFY' || src.sourceCode === 'WOOCOMMERCE') && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => navigate('/app/integrations')}
                        >
                          Configure {src.displayName.split(' ')[0]} <ArrowRight className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {isComingSoon && (
                        <span className="text-[11.5px] font-display font-semibold text-[#8E98B2]">
                          Adapter Contract Registered · Coming Soon
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Recent Ingestion Jobs & Draft Queue */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-4">
              <SectionTitle
                title="Recent Ingestion & Sync Jobs"
                subtitle="Tracked CSV uploads, WhatsApp screenshot batches, and storefront sync jobs."
              />
              {jobsHistory.length === 0 ? (
                <EmptyState
                  title="No ingestion jobs yet"
                  description="Upload a CSV batch, WhatsApp screenshot conversation, or run a store sync."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[12.5px]">
                    <thead>
                      <tr className="border-b border-[#EEF0FA] text-[#7D87A3] font-display text-[11px] uppercase">
                        <th className="py-2.5 pr-3">Source / File</th>
                        <th className="py-2.5 px-2">Status</th>
                        <th className="py-2.5 px-2">Imported / Dup / Fail</th>
                        <th className="py-2.5 pl-2">Created</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F4F5FC]">
                      {jobsHistory.slice(0, 8).map((job) => (
                        <tr key={job.id}>
                          <td className="py-2.5 pr-3">
                            <div className="font-display font-bold text-[#465478]">
                              {job.sourceType}
                            </div>
                            <div className="text-[11px] text-[#7D87A3] truncate max-w-[180px]">
                              {job.fileName || job.id}
                            </div>
                          </td>
                          <td className="py-2.5 px-2">
                            <StatusPill value={job.status} />
                          </td>
                          <td className="py-2.5 px-2 font-mono text-[12px] text-[#465478]">
                            {job.successfulRecords} / {job.duplicateRecords} / {job.failedRecords}
                          </td>
                          <td className="py-2.5 pl-2 text-[11.5px] text-[#7D87A3]">
                            {formatDateTime(job.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-4">
              <SectionTitle
                title="Order Drafts Awaiting Merchant Approval"
                subtitle="Drafts never trigger RTO scoring or calling until reviewed and approved."
              />
              {!overview?.recentDrafts?.length ? (
                <EmptyState
                  title="No order drafts staged"
                  description="WhatsApp screenshot extractions and saved manual drafts appear here for review."
                />
              ) : (
                <div className="space-y-2.5">
                  {overview.recentDrafts.slice(0, 6).map((d) => (
                    <div
                      key={d.id}
                      className="rounded-[16px] border border-[#E7E9F7] bg-[#F9FAFE] p-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-display font-bold text-[13px] text-[#465478] truncate">
                            {d.customerName || 'Customer Pending Review'}
                          </span>
                          <StatusPill value={d.status} />
                        </div>
                        <div className="text-[11.5px] text-[#7D87A3] mt-0.5">
                          {d.sourceType} · Missing fields: {d.missingFieldCount} · Payment:{' '}
                          {d.paymentMode || 'UNKNOWN'}
                        </div>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleOpenDraftById(d.id)}
                      >
                        <Eye className="w-3.5 h-3.5" /> Review
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
          TAB 2: MANUAL ORDER CREATION
          ═══════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'MANUAL' && (
        <div className="space-y-6">
          <Hint>
            <strong>Canonical Pipeline Guarantee:</strong> Manual orders pass through the exact same{' '}
            <code>ManualOrderAdapter → OrderNormalizationService → 10-Validator Engine → Customer Graph → 4-Pillar RTO Engine</code>{' '}
            workflow as Shopify, WooCommerce, and CSV orders. Payment mode is never silently assumed.
          </Hint>

          {lastManualResult && (
            <div className="rounded-[20px] bg-[#EEFCF6] border border-[#C3F3DE] p-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="font-display font-extrabold text-[14px] text-[#17825B]">
                  {lastManualResult.savedAsDraft
                    ? `Saved Manual Draft (${lastManualResult.draft?.id})`
                    : `Created Canonical Order ${lastManualResult.order?.order?.orderNumber}`}
                </div>
                <div className="text-[12.5px] text-[#226B50] mt-0.5">
                  {lastManualResult.savedAsDraft
                    ? 'Open the Drafts tab anytime to complete missing details and approve.'
                    : `Total: ${formatINR(lastManualResult.order?.order?.totalAmount || 0)} · 4-Pillar RTO Band: ${
                        lastManualResult.rtoAssessment?.riskBand || 'Evaluated'
                      } (Score ${lastManualResult.rtoAssessment?.totalRiskScore ?? '—'})`}
                </div>
              </div>
              {lastManualResult.savedAsDraft ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleOpenDraftById(lastManualResult.draft.id)}
                >
                  Open Draft Reviewer
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => navigate('/app/orders')}>
                  View in Order Management
                </Button>
              )}
            </div>
          )}

          <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-6">
            <SectionTitle
              title="1. Customer Association"
              subtitle="Select an existing merchant customer or create/associate by normalized 10-digit Indian mobile number."
            />
            <div className="flex items-center gap-3">
              <Button
                variant={customerMode === 'NEW' ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setCustomerMode('NEW')}
              >
                New / Match by Phone
              </Button>
              <Button
                variant={customerMode === 'EXISTING' ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setCustomerMode('EXISTING')}
              >
                Select Existing Customer ({existingCustomers.length})
              </Button>
            </div>

            {customerMode === 'EXISTING' && (
              <Field label="Existing Merchant Customer">
                <select
                  className={inputClass}
                  value={manualForm.existingCustomerId}
                  onChange={(e) => {
                    const id = e.target.value;
                    const found = existingCustomers.find((c) => c.id === id);
                    setManualForm((prev) => ({
                      ...prev,
                      existingCustomerId: id,
                      customerName: found?.fullName || prev.customerName,
                      customerPhone: found?.phoneNumber || prev.customerPhone,
                      customerEmail: found?.email || prev.customerEmail,
                    }));
                  }}
                >
                  <option value="">— Choose existing customer —</option>
                  {existingCustomers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.fullName} ({c.phoneNumber}) · {c.totalOrders} orders
                    </option>
                  ))}
                </select>
              </Field>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <Field label="Customer Full Name *">
                <input
                  className={inputClass}
                  placeholder="e.g. Rohan Deshmukh"
                  value={manualForm.customerName}
                  onChange={(e) => setManualForm({ ...manualForm, customerName: e.target.value })}
                />
              </Field>
              <Field label="Customer Mobile (10-digit Indian) *">
                <input
                  className={inputClass}
                  placeholder="e.g. +91 9876543210"
                  value={manualForm.customerPhone}
                  onChange={(e) => setManualForm({ ...manualForm, customerPhone: e.target.value })}
                />
              </Field>
              <Field label="Customer Email">
                <input
                  className={inputClass}
                  placeholder="rohan@example.in"
                  value={manualForm.customerEmail}
                  onChange={(e) => setManualForm({ ...manualForm, customerEmail: e.target.value })}
                />
              </Field>
              <Field label="Custom Order Number (Optional)">
                <input
                  className={inputClass}
                  placeholder="Auto-generated if blank"
                  value={manualForm.orderNumber}
                  onChange={(e) => setManualForm({ ...manualForm, orderNumber: e.target.value })}
                />
              </Field>
            </div>

            <SectionTitle
              title="2. Products & Line Items"
              subtitle="Add catalogue or custom products with quantities, unit prices, variants, sizes, and colors."
            />
            <div className="space-y-3">
              {manualItems.map((item, idx) => (
                <div
                  key={idx}
                  className="rounded-[16px] bg-[#F9FAFE] border border-[#E7E9F7] p-4 grid grid-cols-1 md:grid-cols-7 gap-3 items-end"
                >
                  <div className="md:col-span-2">
                    <Field label="Product Name *">
                      <input
                        className={inputClass}
                        placeholder="e.g. Indigo Handblock Shirt"
                        value={item.productName}
                        onChange={(e) => {
                          const next = [...manualItems];
                          next[idx] = { ...next[idx], productName: e.target.value };
                          setManualItems(next);
                        }}
                      />
                    </Field>
                  </div>
                  <Field label="SKU">
                    <input
                      className={inputClass}
                      placeholder="SHIRT-IND-L"
                      value={item.sku}
                      onChange={(e) => {
                        const next = [...manualItems];
                        next[idx] = { ...next[idx], sku: e.target.value };
                        setManualItems(next);
                      }}
                    />
                  </Field>
                  <Field label="Quantity *">
                    <input
                      type="number"
                      min="1"
                      className={inputClass}
                      value={item.quantity}
                      onChange={(e) => {
                        const next = [...manualItems];
                        next[idx] = { ...next[idx], quantity: e.target.value };
                        setManualItems(next);
                      }}
                    />
                  </Field>
                  <Field label="Unit Price (₹) *">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className={inputClass}
                      placeholder="1299"
                      value={item.unitPrice}
                      onChange={(e) => {
                        const next = [...manualItems];
                        next[idx] = { ...next[idx], unitPrice: e.target.value };
                        setManualItems(next);
                      }}
                    />
                  </Field>
                  <Field label="Variant / Size">
                    <input
                      className={inputClass}
                      placeholder="Large / Navy"
                      value={item.variant}
                      onChange={(e) => {
                        const next = [...manualItems];
                        next[idx] = { ...next[idx], variant: e.target.value };
                        setManualItems(next);
                      }}
                    />
                  </Field>
                  <div className="flex justify-end">
                    {manualItems.length > 1 && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setManualItems(manualItems.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-[#D13B56]" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setManualItems([...manualItems, EMPTY_MANUAL_ITEM()])}
              >
                <Plus className="w-3.5 h-3.5" /> Add Another Product
              </Button>
            </div>

            <SectionTitle
              title="3. Payment & Structured Shipping Address"
              subtitle="Include landmark and 6-digit PIN code for high pre-dispatch address completeness."
            />
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <Field label="Payment Mode *">
                <select
                  className={inputClass}
                  value={manualForm.paymentMode}
                  onChange={(e) => setManualForm({ ...manualForm, paymentMode: e.target.value })}
                >
                  <option value="COD">COD (Cash on Delivery)</option>
                  <option value="PREPAID">PREPAID</option>
                  <option value="UPI">UPI</option>
                  <option value="CARD">CARD</option>
                  <option value="NETBANKING">NETBANKING</option>
                </select>
              </Field>
              <Field label="Shipping Charges (₹)">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className={inputClass}
                  value={manualForm.shippingCharges}
                  onChange={(e) => setManualForm({ ...manualForm, shippingCharges: e.target.value })}
                />
              </Field>
              <Field label="Order Discount (₹)">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className={inputClass}
                  value={manualForm.discount}
                  onChange={(e) => setManualForm({ ...manualForm, discount: e.target.value })}
                />
              </Field>
              <Field label="Tax / GST (₹)">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className={inputClass}
                  value={manualForm.taxAmount}
                  onChange={(e) => setManualForm({ ...manualForm, taxAmount: e.target.value })}
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Field label="House / Flat Number">
                <input
                  className={inputClass}
                  placeholder="Flat 304, Tower B"
                  value={manualForm.houseFlatNumber}
                  onChange={(e) => setManualForm({ ...manualForm, houseFlatNumber: e.target.value })}
                />
              </Field>
              <div className="md:col-span-2">
                <Field label="Street Address Line 1 *">
                  <input
                    className={inputClass}
                    placeholder="Palm Meadows Road, Whitefield"
                    value={manualForm.addressLine1}
                    onChange={(e) => setManualForm({ ...manualForm, addressLine1: e.target.value })}
                  />
                </Field>
              </div>
              <Field label="Locality / Sector">
                <input
                  className={inputClass}
                  placeholder="Whitefield Phase 2"
                  value={manualForm.locality}
                  onChange={(e) => setManualForm({ ...manualForm, locality: e.target.value })}
                />
              </Field>
              <Field label="Landmark (Recommended for RTO Prevention)">
                <input
                  className={inputClass}
                  placeholder="Near Nexus Shantiniketan Mall"
                  value={manualForm.landmark}
                  onChange={(e) => setManualForm({ ...manualForm, landmark: e.target.value })}
                />
              </Field>
              <Field label="6-Digit Indian PIN Code *">
                <input
                  className={inputClass}
                  placeholder="560066"
                  maxLength={6}
                  value={manualForm.pincode}
                  onChange={(e) => setManualForm({ ...manualForm, pincode: e.target.value })}
                />
              </Field>
              <Field label="City *">
                <input
                  className={inputClass}
                  placeholder="Bengaluru"
                  value={manualForm.city}
                  onChange={(e) => setManualForm({ ...manualForm, city: e.target.value })}
                />
              </Field>
              <Field label="State *">
                <input
                  className={inputClass}
                  placeholder="Karnataka"
                  value={manualForm.state}
                  onChange={(e) => setManualForm({ ...manualForm, state: e.target.value })}
                />
              </Field>
              <Field label="Country">
                <input
                  className={inputClass}
                  value={manualForm.country}
                  onChange={(e) => setManualForm({ ...manualForm, country: e.target.value })}
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field label="Delivery / Customer Instructions">
                <input
                  className={inputClass}
                  placeholder="Deliver after 5 PM; call before arrival"
                  value={manualForm.customerInstructions}
                  onChange={(e) =>
                    setManualForm({ ...manualForm, customerInstructions: e.target.value })
                  }
                />
              </Field>
              <Field label="Internal Order Notes">
                <input
                  className={inputClass}
                  placeholder="Phone order confirmed by ops desk"
                  value={manualForm.notes}
                  onChange={(e) => setManualForm({ ...manualForm, notes: e.target.value })}
                />
              </Field>
            </div>

            <div className="pt-2 border-t border-[#EEF0FA] flex flex-wrap items-center justify-end gap-3">
              <Button
                variant="outline"
                disabled={!canOperate || submittingManual}
                onClick={() => handleManualSubmit(true)}
              >
                <Save className="w-4 h-4" /> Save as Order Draft
              </Button>
              <Button
                variant="primary"
                disabled={!canOperate || submittingManual}
                onClick={() => handleManualSubmit(false)}
              >
                <ShieldCheck className="w-4 h-4" />{' '}
                {submittingManual ? 'Ingesting…' : 'Confirm & Create Canonical Order'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
          TAB 3: CSV BATCH IMPORT WIZARD
          ═══════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'CSV' && (
        <div className="space-y-6">
          <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <SectionTitle
                title="Step 1 · Upload CSV File & Detect Headers"
                subtitle="Supports any Indian e-commerce CSV format (Shiprocket, Shopify export, D2C custom sheet). Reusable mapping profiles supported."
              />
              <Button variant="outline" size="sm" onClick={handleDownloadCsvSample}>
                <FileSpreadsheet className="w-3.5 h-3.5 text-[#7584D6]" /> Download Sample CSV
              </Button>
            </div>

            <label className="block cursor-pointer rounded-[20px] border-2 border-dashed border-[#CFD5F2] bg-[#F9FAFE] hover:bg-[#F2F4FC] transition-colors p-8 text-center">
              <Upload className="w-8 h-8 text-[#7584D6] mx-auto mb-2" />
              <div className="font-display font-bold text-[14px] text-[#465478]">
                {csvBusy ? 'Uploading & inspecting CSV…' : 'Click to upload a .csv order batch'}
              </div>
              <div className="text-[12px] text-[#7D87A3] mt-1">
                Stream-parsed on backend · UTF-8 CSV · Multi-item order grouping by Order ID
              </div>
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                disabled={!canOperate || csvBusy}
                onChange={handleCsvFileSelect}
              />
            </label>
          </div>

          {csvUploadState && (
            <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <SectionTitle
                  title={`Step 2 · Map Columns (${csvUploadState.job?.fileName})`}
                  subtitle={`Detected ${csvUploadState.detectedHeaders?.length || 0} headers across ${csvUploadState.job?.totalRecords || 0} row(s).`}
                />
                {csvUploadState.savedProfiles?.length > 0 && (
                  <select
                    className={`${inputClass} max-w-[260px]`}
                    onChange={(e) => {
                      const prof = csvUploadState.savedProfiles.find((p) => p.id === e.target.value);
                      if (prof?.fieldMappings) {
                        setCsvMapping(prof.fieldMappings);
                      }
                    }}
                    defaultValue=""
                  >
                    <option value="">Load Saved Mapping Profile…</option>
                    {csvUploadState.savedProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.profileName} {p.defaultProfile ? '(Default)' : ''}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {csvUploadState.detectedHeaders.map((header) => {
                  const sampleVal = csvUploadState.rawSampleRows?.[0]?.[header] || '';
                  return (
                    <div
                      key={header}
                      className="rounded-[14px] border border-[#E7E9F7] bg-[#F9FAFE] p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-[12.5px] font-bold text-[#465478] truncate">
                          {header}
                        </div>
                        <div className="text-[11px] text-[#7D87A3] truncate">
                          Sample: {sampleVal || '—'}
                        </div>
                      </div>
                      <select
                        className={`${inputClass} max-w-[240px]`}
                        value={csvMapping[header] || 'IGNORE'}
                        onChange={(e) =>
                          setCsvMapping((prev) => ({
                            ...prev,
                            [header]: e.target.value === 'IGNORE' ? '' : e.target.value,
                          }))
                        }
                      >
                        <option value="IGNORE">— Ignore Column —</option>
                        {csvUploadState.availableCanonicalFields.map((opt) => (
                          <option key={opt.canonicalField} value={opt.canonicalField}>
                            [{opt.group}] {opt.label} {opt.required ? '*' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[#EEF0FA]">
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-2 text-[12.5px] font-display font-semibold text-[#5C6888]">
                    <input
                      type="checkbox"
                      checked={saveCsvProfileFlag}
                      onChange={(e) => setSaveCsvProfileFlag(e.target.checked)}
                    />
                    Save as reusable mapping profile
                  </label>
                  {saveCsvProfileFlag && (
                    <input
                      className={`${inputClass} max-w-[220px]`}
                      placeholder="Profile name (e.g. Shiprocket CSV)"
                      value={csvProfileName}
                      onChange={(e) => setCsvProfileName(e.target.value)}
                    />
                  )}
                </div>
                <Button
                  variant="primary"
                  disabled={csvBusy || !canOperate}
                  onClick={handleSaveMappingAndPreview}
                >
                  <Eye className="w-4 h-4" /> Validate Mapping &amp; Preview Records
                </Button>
              </div>
            </div>
          )}

          {csvPreview && (
            <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <SectionTitle
                  title="Step 3 · Normalized Validation & Duplicate Preview"
                  subtitle={`Orders detected: ${csvPreview.totalGroupedOrders} · Valid: ${csvPreview.validCount} · Invalid: ${csvPreview.invalidCount} · Duplicates: ${csvPreview.duplicateCount}`}
                />
                <Button
                  variant="primary"
                  disabled={csvBusy || !canOperate || csvPreview.validCount === 0}
                  onClick={handleExecuteCsvImport}
                >
                  <CheckCircle2 className="w-4 h-4" /> Import {csvPreview.validCount} Valid Order(s)
                </Button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[#EEF0FA] text-[#7D87A3] font-display text-[11px] uppercase">
                      <th className="py-2 pr-3">Row / Key</th>
                      <th className="py-2 px-2">Customer &amp; Phone</th>
                      <th className="py-2 px-2">City / PIN</th>
                      <th className="py-2 px-2">Payment &amp; Total</th>
                      <th className="py-2 pl-2">Validation Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F4F5FC]">
                    {csvPreview.previewRecords.map((rec) => (
                      <tr key={rec.groupingKey}>
                        <td className="py-2.5 pr-3 font-mono text-[11.5px] text-[#465478]">
                          Row #{rec.primaryRowNumber} ({rec.groupingKey})
                        </td>
                        <td className="py-2.5 px-2">
                          <div className="font-bold text-[#465478]">{rec.customerName || '—'}</div>
                          <div className="text-[11px] text-[#7D87A3] font-mono">
                            {rec.normalizedPhone || 'INVALID / MISSING'}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-[#5C6888]">
                          {rec.city || '—'} · <span className="font-mono">{rec.pincode || '—'}</span>
                        </td>
                        <td className="py-2.5 px-2">
                          <span className="font-bold text-[#465478]">{rec.paymentMode}</span> ·{' '}
                          {formatINR(rec.totalAmount || 0)}
                        </td>
                        <td className="py-2.5 pl-2">
                          {rec.duplicateDetected ? (
                            <span className="text-[11.5px] font-bold text-[#B45309]">
                              DUPLICATE: {rec.duplicateReason}
                            </span>
                          ) : rec.validForImport ? (
                            <span className="text-[11.5px] font-bold text-[#17825B]">
                              VALID ({rec.itemCount} item)
                            </span>
                          ) : (
                            <div className="space-y-0.5">
                              {rec.validationIssues.map((iss, i) => (
                                <div key={i} className="text-[11px] text-[#D13B56]">
                                  [{iss.state}] {iss.field}: {iss.message}
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {csvProcessedJob && (
            <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-4">
              <SectionTitle
                title="Step 4 · Batch Import Execution Report"
                subtitle={`Status: ${csvProcessedJob.status} · Imported: ${csvProcessedJob.successfulRecords} · Duplicates Skipped: ${csvProcessedJob.duplicateRecords} · Failed: ${csvProcessedJob.failedRecords}`}
              />
              {csvProcessedJob.errorReport?.length > 0 && (
                <div className="rounded-[16px] bg-[#FFF8F8] border border-[#FECDD6] p-4 space-y-1.5">
                  <div className="font-display font-bold text-[12.5px] text-[#D13B56]">
                    Row-Level Error &amp; Duplicate Report
                  </div>
                  {csvProcessedJob.errorReport.map((err, idx) => (
                    <div key={idx} className="text-[12px] text-[#7A283B] font-mono">
                      Row #{err.row} [{err.code}]: {err.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
          TAB 4: WHATSAPP SCREENSHOT INTAKE & ORDER DRAFT REVIEW
          ═══════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'WHATSAPP' && (
        <div className="space-y-6">
          <Hint>
            <strong>ORDEXA Vision OCR &amp; Draft Pipeline:</strong> Screenshots are validated by magic bytes, stored in{' '}
            <strong>private merchant-scoped object storage</strong> with expiring HMAC-signed access URLs (zero binary data in PostgreSQL, zero public URLs), and processed by ORDEXA&apos;s{' '}
            <code>OcrProvider</code> before staging editable <code>OrderDraft</code> records. Merchant confirmation and approval are always required before canonical order creation.
          </Hint>

          {/* Dedicated OCR Extraction & Side-by-Side Verification Card */}
          <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SectionTitle
                title="Screenshot OCR Extraction Inspector"
                subtitle="Upload a chat screenshot to inspect extracted text regions, confidence scores, quality warnings, or retry failed jobs."
              />
              <div className="flex flex-wrap items-center gap-2">
                {ocrHealth && (
                  <span
                    className={`px-3 py-1 rounded-full text-[11px] font-display font-bold border ${
                      ocrHealth.modelReady
                        ? 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]'
                        : 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]'
                    }`}
                  >
                    OCR Engine: {ocrHealth.status} ({ocrHealth.deviceUsed?.toUpperCase() || 'CPU'})
                  </span>
                )}
                <select
                  className={`${inputClass} max-w-[140px]`}
                  value={ocrLanguage}
                  onChange={(e) => setOcrLanguage(e.target.value)}
                >
                  <option value="en">English / Hinglish</option>
                  <option value="hi">Hindi (Devanagari)</option>
                </select>
                <label className="inline-flex items-center gap-1.5 text-[12px] font-display font-semibold text-[#5C6888]">
                  <input
                    type="checkbox"
                    checked={ocrPreprocessing}
                    onChange={(e) => setOcrPreprocessing(e.target.checked)}
                  />
                  Preprocess
                </label>
                <label className="cursor-pointer inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#4F5CEB] text-white text-[12px] font-display font-bold hover:bg-[#434ED8] transition-colors">
                  <Upload className="w-3.5 h-3.5" />
                  {ocrBusy ? `Processing (${ocrUploadPct}%)…` : 'Extract Text (OCR)'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    disabled={!canOperate || ocrBusy}
                    onChange={handleOcrFileUpload}
                  />
                </label>
              </div>
            </div>

            {ocrBusy && ocrUploadPct > 0 && (
              <div className="w-full h-2 rounded-full bg-[#EEF0FA] overflow-hidden">
                <div
                  className="h-full bg-[#4F5CEB] transition-all"
                  style={{ width: `${ocrUploadPct}%` }}
                />
              </div>
            )}

            {ocrDocs.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {ocrDocs.slice(0, 6).map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => handleSelectOcrDoc(doc.id)}
                    className={`px-3 py-1.5 rounded-full text-[11.5px] font-display font-semibold border transition-all ${
                      selectedOcrDoc?.document?.id === doc.id
                        ? 'bg-[#EEF2FF] border-[#7584D6] text-[#465478]'
                        : 'bg-[#F9FAFE] border-[#E7E9F7] text-[#5C6888] hover:border-[#CFD5F2]'
                    }`}
                  >
                    {doc.originalFilename} · {doc.processingStatus}
                    {doc.overallConfidence != null
                      ? ` (${Math.round(Number(doc.overallConfidence) * 100)}%)`
                      : ''}
                  </button>
                ))}
              </div>
            )}

            {selectedOcrDoc && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2 border-t border-[#EEF0FA]">
                <div className="lg:col-span-5 space-y-2">
                  <div className="flex items-center justify-between text-[12px] font-display font-bold text-[#5C6888]">
                    <span>Original Screenshot (Signed Private URL)</span>
                    <StatusPill value={selectedOcrDoc.document?.processingStatus} />
                  </div>
                  <img
                    src={selectedOcrDoc.signedImageUrl}
                    alt={selectedOcrDoc.document?.originalFilename}
                    className="w-full max-h-[340px] object-contain rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7]"
                  />
                  {selectedOcrDoc.result?.qualityReport?.warnings?.length > 0 && (
                    <div className="rounded-[12px] bg-[#FFF7ED] border border-[#FDE6C9] p-2.5 text-[11.5px] text-[#B45309]">
                      {selectedOcrDoc.result.qualityReport.warnings.map((w, idx) => (
                        <div key={idx}>• {w}</div>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-mono text-[#7D87A3]">
                      Model: {selectedOcrDoc.document?.modelVersion || '—'} · Blocks:{' '}
                      {selectedOcrDoc.document?.blockCount ?? 0}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!canOperate || ocrBusy}
                      onClick={() => handleRetryOcr(selectedOcrDoc.document.id)}
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Retry OCR
                    </Button>
                  </div>
                </div>

                <div className="lg:col-span-7 space-y-2.5">
                  <div className="flex items-center justify-between text-[12px] font-display font-bold text-[#5C6888]">
                    <span>
                      Extracted Text Regions (Reading Order) — Overall Confidence:{' '}
                      {selectedOcrDoc.document?.overallConfidence != null
                        ? `${Math.round(Number(selectedOcrDoc.document.overallConfidence) * 100)}%`
                        : '—'}
                    </span>
                    {selectedOcrDoc.document?.requiresReview && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-[#FFF7ED] text-[#B45309] border border-[#FDE6C9]">
                        REVIEW RECOMMENDED
                      </span>
                    )}
                  </div>

                  {selectedOcrDoc.document?.processingStatus === 'FAILED' ? (
                    <div className="rounded-[14px] bg-[#FFF0F2] border border-[#FECDD6] p-4 text-[12.5px] text-[#D13B56]">
                      <strong>Extraction Failed ({selectedOcrDoc.document?.errorCode}):</strong>{' '}
                      {selectedOcrDoc.document?.errorMessage}
                    </div>
                  ) : !selectedOcrDoc.result?.extractedText?.length ? (
                    <EmptyState
                      title="No readable text regions detected"
                      description="Try toggling preprocessing or retrying with Hindi/English language selection."
                    />
                  ) : (
                    <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                      {selectedOcrDoc.result.extractedText.map((reg) => (
                        <div
                          key={reg.sequence}
                          className={`rounded-[12px] border p-2.5 text-[12px] flex items-start justify-between gap-3 ${
                            reg.uncertain
                              ? 'bg-[#FFF8F6] border-[#FDD6C8]'
                              : 'bg-[#F9FAFE] border-[#E7E9F7]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#465478] break-words">
                              #{reg.sequence}. {reg.text}
                            </div>
                            <div className="text-[10.5px] font-mono text-[#7D87A3] mt-0.5">
                              {reg.probableRole} · {reg.regionType} · bbox({reg.boundingBox?.x},
                              {reg.boundingBox?.y},{reg.boundingBox?.width}x
                              {reg.boundingBox?.height})
                            </div>
                          </div>
                          <span
                            className={`flex-shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-display font-bold border ${
                              reg.uncertain
                                ? 'bg-[#FFF0F2] text-[#D13B56] border-[#FECDD6]'
                                : 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]'
                            }`}
                          >
                            {Math.round((Number(reg.confidence) || 0) * 100)}%
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            {/* Left Column: Upload + Conversations & Draft List */}
            <div className="xl:col-span-5 space-y-6">
              <form
                onSubmit={handleUploadWhatsAppScreenshots}
                className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-5 space-y-4"
              >
                <SectionTitle
                  title="Upload WhatsApp Chat Screenshots"
                  subtitle="PNG, JPG, JPEG, WEBP (up to 8 MB each, multiple screenshots per conversation)."
                />
                <label className="block cursor-pointer rounded-[18px] border-2 border-dashed border-[#CFD5F2] bg-[#F9FAFE] hover:bg-[#F2F4FC] p-5 text-center">
                  <ImageIcon className="w-6 h-6 text-[#7584D6] mx-auto mb-1.5" />
                  <div className="font-display font-bold text-[13px] text-[#465478]">
                    {waFiles.length > 0
                      ? `${waFiles.length} screenshot(s) selected`
                      : 'Select or drop WhatsApp chat screenshot(s)'}
                  </div>
                  <input
                    type="file"
                    multiple
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    disabled={!canOperate || waUploading}
                    onChange={(e) => setWaFiles(Array.from(e.target.files || []))}
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="Conversation Label">
                    <input
                      className={inputClass}
                      placeholder="e.g. Priya Bridal Lehenga Chat"
                      value={waConvLabel}
                      onChange={(e) => setWaConvLabel(e.target.value)}
                    />
                  </Field>
                  <Field label="Append to Existing Conversation">
                    <select
                      className={inputClass}
                      value={waAppendConvId}
                      onChange={(e) => setWaAppendConvId(e.target.value)}
                    >
                      <option value="">— Start New Conversation —</option>
                      {conversations
                        .filter((c) => c.processingStatus !== 'APPROVED')
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.conversationLabel} ({c.screenshotCount} shots)
                          </option>
                        ))}
                    </select>
                  </Field>
                  <Field label="Customer Name Hint (Optional)">
                    <input
                      className={inputClass}
                      placeholder="Priya Sharma"
                      value={waHintName}
                      onChange={(e) => setWaHintName(e.target.value)}
                    />
                  </Field>
                  <Field label="Customer Mobile Hint (Optional)">
                    <input
                      className={inputClass}
                      placeholder="9876501234"
                      value={waHintPhone}
                      onChange={(e) => setWaHintPhone(e.target.value)}
                    />
                  </Field>
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!canOperate || waUploading}
                >
                  <Upload className="w-3.5 h-3.5" />{' '}
                  {waUploading ? 'Uploading & Staging Draft…' : 'Upload & Stage Order Draft'}
                </Button>
              </form>

              {/* Draft Queue Selector */}
              <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <SectionTitle
                    title="Order Draft Review Queue"
                    subtitle="Select a draft to verify, edit, approve, or reject."
                  />
                  <select
                    className={`${inputClass} max-w-[165px]`}
                    value={draftFilterStatus}
                    onChange={(e) => setDraftFilterStatus(e.target.value)}
                  >
                    <option value="REVIEW_REQUIRED">Review Required</option>
                    <option value="APPROVED">Approved</option>
                    <option value="REJECTED">Rejected</option>
                    <option value="ALL">All Drafts</option>
                  </select>
                </div>

                {draftsList.length === 0 ? (
                  <EmptyState
                    title="No drafts in this filter"
                    description="Upload WhatsApp screenshots or save a manual order as draft."
                  />
                ) : (
                  <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                    {draftsList.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => handleOpenDraftById(d.id)}
                        className={`w-full text-left rounded-[16px] border p-3.5 transition-all ${
                          selectedDraft?.id === d.id
                            ? 'border-[#7584D6] bg-[#EEF2FF]'
                            : 'border-[#E7E9F7] bg-[#F9FAFE] hover:border-[#CFD5F2]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-display font-bold text-[13px] text-[#465478] truncate">
                            {d.customerName || 'Buyer Name Pending'}
                          </span>
                          <StatusPill value={d.status} />
                        </div>
                        <div className="text-[11.5px] text-[#6A7594] mt-1">
                          {d.sourceType} ·{' '}
                          {d.stubProvider
                            ? 'DEV_STUB_NON_AI'
                            : d.extractionProviderInfo || (d.aiExtracted ? 'AI_EXTRACTED' : 'MANUAL')}{' '}
                          · Missing: <strong>{d.missingFieldCount}</strong>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Draft Review & Provenance Editor */}
            <div className="xl:col-span-7">
              {!selectedDraft || !draftEditState ? (
                <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-10">
                  <EmptyState
                    title="Select an Order Draft to Review"
                    description="Upload WhatsApp screenshots on the left or choose an existing draft from the queue to inspect provenance, edit missing fields, and approve canonical order creation."
                  />
                </div>
              ) : (
                <div className="rounded-[24px] bg-white border border-[#DFE1F5] shadow-rescale-card p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#EEF0FA]">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-display text-[17px] font-extrabold text-[#465478]">
                          Order Draft Inspector
                        </h3>
                        <StatusPill value={selectedDraft.status} />
                      </div>
                      <div className="text-[12px] text-[#7D87A3] mt-0.5">
                        Source: <strong>{selectedDraft.sourceType}</strong> · Provider:{' '}
                        <code>{selectedDraft.extractionProviderInfo || 'MERCHANT'}</code>
                      </div>
                    </div>
                    {selectedDraft.stubProvider && (
                      <span className="px-3 py-1 rounded-full text-[11px] font-display font-bold bg-[#FFF7ED] text-[#B45309] border border-[#FDE6C9]">
                        NON-AI DEV STUB · MERCHANT CONFIRMATION REQUIRED
                      </span>
                    )}
                  </div>

                  {/* Grouped Conversation Screenshots via Expiring Signed URLs */}
                  {selectedConversation?.screenshots?.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[12px] font-display font-bold text-[#5C6888]">
                        Conversation Screenshots ({selectedConversation.screenshots.length}) — Private Signed URLs
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        {selectedConversation.screenshots.map((shot) => (
                          <div
                            key={shot.id}
                            className="rounded-[14px] border border-[#E7E9F7] bg-[#F9FAFE] p-2 space-y-1.5"
                          >
                            <img
                              src={shot.signedContentPath}
                              alt={shot.originalFilename}
                              className="w-full h-28 object-cover rounded-[10px] bg-white border border-[#ECEEF8]"
                            />
                            <div className="text-[10.5px] font-mono text-[#6A7594] truncate">
                              #{shot.sequenceIndex} · {shot.originalFilename}
                            </div>
                            {shot.ocrSummary && (
                              <div className="text-[10px] font-display font-semibold text-[#545C9E]">
                                OCR: {shot.ocrSummary.blockCount ?? 0} blocks ·{' '}
                                {Math.round((Number(shot.ocrSummary.overallConfidence) || 0) * 100)}%
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* AI Conversation Intelligence Panel (Qwen3-VL) */}
                  {(selectedConversation?.conversation?.id || selectedDraft?.conversationId) && (
                    <div className="rounded-[18px] border border-[#D9DEF7] bg-[#F8F9FE] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <Sparkles className="w-4 h-4 text-[#4F5CEB]" />
                            <span className="font-display font-extrabold text-[13.5px] text-[#465478]">
                              AI Conversation Intelligence (Qwen3-VL-2B)
                            </span>
                            {aiHealth && (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-display font-bold border ${
                                  aiHealth.modelReady
                                    ? 'bg-[#EEFCF6] text-[#17825B] border-[#CCF4E3]'
                                    : 'bg-[#FFF7ED] text-[#B45309] border-[#FDE6C9]'
                                }`}
                              >
                                {aiHealth.status} · {aiHealth.quantizationMode || 'auto'}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#6A7594] mt-0.5">
                            Reconstructs OCR/text bubbles, tracks 23 customer intent lifecycles, and detects contradictions without bypassing merchant approval.
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            disabled={!canOperate || aiBusy}
                            onClick={() => handleRunAiAnalysis(Boolean(aiAnalysis))}
                          >
                            <Sparkles className="w-3.5 h-3.5" />{' '}
                            {aiBusy
                              ? 'Analyzing…'
                              : aiAnalysis
                              ? 'Re-run Qwen3-VL Analysis'
                              : 'Analyze Conversation'}
                          </Button>
                        </div>
                      </div>

                      <Field label="Optional WhatsApp Chat Text Export (leave blank to reconstruct directly from OCR)">
                        <textarea
                          rows={2}
                          className={inputClass}
                          placeholder="Customer: I want 2 black kurtas size XL&#10;Customer: Actually make it 3, COD to Sector 62 Noida"
                          value={aiTextInput}
                          onChange={(e) => setAiTextInput(e.target.value)}
                        />
                      </Field>

                      {aiAnalysis && (
                        <div className="space-y-3 pt-2 border-t border-[#E4E7F7]">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                            <div className="flex items-center gap-2">
                              <StatusPill value={aiAnalysis.processingStatus} />
                              <StatusPill value={aiAnalysis.reviewStatus} />
                            </div>
                            <span className="font-mono text-[#6A7594]">
                              {aiAnalysis.modelId || 'Qwen/Qwen3-VL-2B-Instruct'} ·{' '}
                              {aiAnalysis.processingStatus === 'PROCESSING' || aiAnalysis.processingStatus === 'QUEUED'
                                ? 'Inference in progress…'
                                : `${aiAnalysis.latencyMs ?? 0}ms`}
                            </span>
                          </div>

                          {aiAnalysis.processingStatus === 'FAILED' && (
                            <div className="rounded-[12px] bg-[#FFF0F2] border border-[#FECDD6] p-2.5 text-[11.5px] text-[#D13B56]">
                              <strong>AI Inference Error ({aiAnalysis.errorCode}):</strong> {aiAnalysis.errorMessage}
                            </div>
                          )}

                          {/* Reconstructed Messages */}
                          {aiAnalysis.reconstructedMessages?.length > 0 && (
                            <div className="space-y-1">
                              <div className="text-[11px] font-display font-bold uppercase text-[#5C6888]">
                                Reconstructed Conversation ({aiAnalysis.reconstructedMessages.length})
                              </div>
                              <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                                {aiAnalysis.reconstructedMessages.map((m) => (
                                  <div
                                    key={m.messageId}
                                    className="rounded-[10px] bg-white border border-[#E7E9F7] px-2.5 py-1.5 text-[11.5px] flex items-start justify-between gap-2"
                                  >
                                    <div>
                                      <span className="font-mono text-[10px] text-[#7D87A3] mr-1.5">
                                        {m.messageId}
                                      </span>
                                      <span className="font-display font-bold text-[#4F5CEB] mr-1.5">
                                        [{m.senderRole}{m.ambiguousSpeaker ? '?' : ''}]
                                      </span>
                                      <span className="text-[#465478]">{m.text}</span>
                                    </div>
                                    {m.timestampHint && (
                                      <span className="text-[10px] font-mono text-[#7D87A3] flex-shrink-0">
                                        {m.timestampHint}
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Multi-Intent & Lifecycle Tracking */}
                          {aiAnalysis.intents?.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[11px] font-display font-bold uppercase text-[#5C6888]">
                                Detected Intents &amp; Lifecycle States ({aiAnalysis.intents.length})
                              </div>
                              <div className="space-y-1.5">
                                {aiAnalysis.intents.map((it) => (
                                  <div
                                    key={it.id}
                                    className="rounded-[12px] bg-white border border-[#E7E9F7] p-2.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
                                  >
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-2">
                                        <span className="font-display font-bold text-[#465478]">
                                          {it.intentType}
                                        </span>
                                        <StatusPill value={it.lifecycleStatus} />
                                        <span className="font-mono text-[10.5px] text-[#7D87A3]">
                                          {Math.round(Number(it.confidence || 0) * 100)}%
                                        </span>
                                      </div>
                                      {it.evidence?.length > 0 && (
                                        <div className="text-[11px] text-[#6A7594] truncate max-w-md mt-0.5">
                                          Evidence: &ldquo;{it.evidence.join(' | ')}&rdquo; ({it.messageReferences?.join(', ')})
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={!canOperate || aiBusy}
                                        onClick={() => handleIntentLifecycleUpdate(it.id, 'VERIFIED')}
                                      >
                                        Verify
                                      </Button>
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={!canOperate || aiBusy}
                                        onClick={() => handleIntentLifecycleUpdate(it.id, 'REJECTED')}
                                      >
                                        Reject
                                      </Button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* Contradictions, Ambiguities, Missing Fields & Validation Warnings */}
                          {(aiAnalysis.structuredExtraction?.contradictions?.length > 0 ||
                            aiAnalysis.structuredExtraction?.ambiguities?.length > 0 ||
                            aiAnalysis.validationReport?.warnings?.length > 0) && (
                            <div className="rounded-[12px] bg-[#FFF7ED] border border-[#FDE6C9] p-3 space-y-1 text-[11.5px] text-[#9A3412]">
                              {aiAnalysis.structuredExtraction?.contradictions?.map((c, idx) => (
                                <div key={`c-${idx}`}>
                                  • <strong>Revision ({c.field}):</strong> {c.earlierValue} → {c.latestValue} ({c.resolution})
                                </div>
                              ))}
                              {aiAnalysis.structuredExtraction?.ambiguities?.map((a, idx) => (
                                <div key={`a-${idx}`}>• <strong>Ambiguity:</strong> {a}</div>
                              ))}
                              {aiAnalysis.validationReport?.warnings?.map((w, idx) => (
                                <div key={`w-${idx}`}>• <strong>Validation Warning:</strong> {w}</div>
                              ))}
                            </div>
                          )}

                          {/* Merchant Review & Draft Sync Actions */}
                          {aiAnalysis.processingStatus === 'COMPLETED' && (
                            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!canOperate || aiBusy}
                                onClick={() => handleReviewAiAnalysis('FOLLOW_UP_MARKED', false)}
                              >
                                Mark Follow-up
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!canOperate || aiBusy}
                                onClick={() => handleReviewAiAnalysis('REJECTED', false)}
                              >
                                Reject AI Output
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="primary"
                                disabled={!canOperate || aiBusy}
                                onClick={() => handleReviewAiAnalysis('APPROVED', true)}
                              >
                                Approve &amp; Sync to Order Draft
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Validation & Missing Field Banner */}
                  {selectedDraft.validationIssues?.length > 0 && (
                    <div className="rounded-[16px] bg-[#FFF8F6] border border-[#FDD6C8] p-3.5 space-y-1">
                      <div className="text-[12px] font-display font-bold text-[#C2410C]">
                        Fields Requiring Merchant Completion / Validation Before Approval (
                        {selectedDraft.validationIssues.length})
                      </div>
                      {selectedDraft.validationIssues.map((iss, idx) => (
                        <div key={idx} className="text-[11.5px] text-[#9A3412]">
                          • <strong>{iss.field}</strong> [{iss.state}]: {iss.message}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Editable Customer Fields with Provenance */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[11.5px] font-display font-bold text-[#5C6888]">
                          Customer Name *
                        </span>
                        <ProvenanceBadge
                          meta={selectedDraft.fieldProvenance?.['customer.fullName']}
                        />
                      </div>
                      <input
                        className={inputClass}
                        value={draftEditState.fullName}
                        onChange={(e) =>
                          setDraftEditState({ ...draftEditState, fullName: e.target.value })
                        }
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[11.5px] font-display font-bold text-[#5C6888]">
                          Mobile Phone *
                        </span>
                        <ProvenanceBadge meta={selectedDraft.fieldProvenance?.['customer.phone']} />
                      </div>
                      <input
                        className={inputClass}
                        value={draftEditState.phone}
                        onChange={(e) =>
                          setDraftEditState({ ...draftEditState, phone: e.target.value })
                        }
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[11.5px] font-display font-bold text-[#5C6888]">
                          Payment Mode *
                        </span>
                        <ProvenanceBadge
                          meta={selectedDraft.fieldProvenance?.['payment.paymentMode']}
                        />
                      </div>
                      <select
                        className={inputClass}
                        value={draftEditState.paymentMode}
                        onChange={(e) =>
                          setDraftEditState({ ...draftEditState, paymentMode: e.target.value })
                        }
                      >
                        <option value="UNKNOWN">— Select Confirmed Payment Mode —</option>
                        <option value="COD">COD</option>
                        <option value="PREPAID">PREPAID</option>
                        <option value="UPI">UPI</option>
                        <option value="CARD">CARD</option>
                        <option value="NETBANKING">NETBANKING</option>
                      </select>
                    </div>
                  </div>

                  {/* Editable Shipping Address */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="Shipping Address Line 1 *">
                      <input
                        className={inputClass}
                        value={draftEditState.addressLine1}
                        onChange={(e) =>
                          setDraftEditState({ ...draftEditState, addressLine1: e.target.value })
                        }
                      />
                    </Field>
                    <Field label="Landmark">
                      <input
                        className={inputClass}
                        value={draftEditState.landmark}
                        onChange={(e) =>
                          setDraftEditState({ ...draftEditState, landmark: e.target.value })
                        }
                      />
                    </Field>
                    <Field label="City *">
                      <input
                        className={inputClass}
                        value={draftEditState.city}
                        onChange={(e) =>
                          setDraftEditState({ ...draftEditState, city: e.target.value })
                        }
                      />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="State *">
                        <input
                          className={inputClass}
                          value={draftEditState.state}
                          onChange={(e) =>
                            setDraftEditState({ ...draftEditState, state: e.target.value })
                          }
                        />
                      </Field>
                      <Field label="6-Digit PIN *">
                        <input
                          className={inputClass}
                          maxLength={6}
                          value={draftEditState.pincode}
                          onChange={(e) =>
                            setDraftEditState({ ...draftEditState, pincode: e.target.value })
                          }
                        />
                      </Field>
                    </div>
                  </div>

                  {/* Editable Draft Line Items */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-display font-bold text-[#5C6888]">
                        Extracted / Confirmed Products *
                      </span>
                      <ProvenanceBadge meta={selectedDraft.fieldProvenance?.items} />
                    </div>
                    {draftEditState.items.map((it, idx) => (
                      <div
                        key={idx}
                        className="rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7] p-3 grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-end"
                      >
                        <div className="sm:col-span-2">
                          <Field label="Product Name">
                            <input
                              className={inputClass}
                              value={it.productName}
                              onChange={(e) => {
                                const next = [...draftEditState.items];
                                next[idx] = { ...next[idx], productName: e.target.value };
                                setDraftEditState({ ...draftEditState, items: next });
                              }}
                            />
                          </Field>
                        </div>
                        <Field label="Qty">
                          <input
                            type="number"
                            min="1"
                            className={inputClass}
                            value={it.quantity}
                            onChange={(e) => {
                              const next = [...draftEditState.items];
                              next[idx] = { ...next[idx], quantity: e.target.value };
                              setDraftEditState({ ...draftEditState, items: next });
                            }}
                          />
                        </Field>
                        <Field label="Unit Price (₹)">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            className={inputClass}
                            value={it.unitPrice}
                            onChange={(e) => {
                              const next = [...draftEditState.items];
                              next[idx] = { ...next[idx], unitPrice: e.target.value };
                              setDraftEditState({ ...draftEditState, items: next });
                            }}
                          />
                        </Field>
                        <div className="flex justify-end gap-1">
                          {draftEditState.items.length > 1 && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setDraftEditState({
                                  ...draftEditState,
                                  items: draftEditState.items.filter((_, i) => i !== idx),
                                })
                              }
                            >
                              <Trash2 className="w-3.5 h-3.5 text-[#D13B56]" />
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setDraftEditState({
                          ...draftEditState,
                          items: [...draftEditState.items, EMPTY_MANUAL_ITEM()],
                        })
                      }
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Product Line
                    </Button>
                  </div>

                  {/* Extracted / Computed Financials & Payment Summary */}
                  {(() => {
                    const computedSubtotal = (draftEditState.items || []).reduce(
                      (acc, it) => acc + (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0),
                      0
                    );
                    const fin = selectedDraft?.financialData || {};
                    const subtotalVal = computedSubtotal > 0 ? computedSubtotal : Number(fin.subtotal || 0);
                    const discountVal = Number(draftEditState.discount || fin.discount || 0);
                    const shippingVal = Number(draftEditState.shippingCharges || fin.shippingCharges || 0);
                    const taxVal = Number(draftEditState.taxAmount || fin.taxAmount || 0);
                    const totalVal =
                      subtotalVal > 0
                        ? Math.max(0, subtotalVal - discountVal + shippingVal + taxVal)
                        : Number(fin.totalAmount || 0);
                    return (
                      <div className="rounded-[16px] bg-[#F9FAFE] border border-[#E7E9F7] px-4 py-3 grid grid-cols-2 sm:grid-cols-5 gap-3 text-[12px]">
                        <div>
                          <div className="text-[10.5px] uppercase tracking-wider text-[#7D87A3] font-semibold">Subtotal</div>
                          <div className="font-mono font-bold text-[#222B45] mt-0.5">{formatINR(subtotalVal)}</div>
                        </div>
                        <div>
                          <div className="text-[10.5px] uppercase tracking-wider text-[#7D87A3] font-semibold">Discount</div>
                          <div className="font-mono font-semibold text-[#465478] mt-0.5">{formatINR(discountVal)}</div>
                        </div>
                        <div>
                          <div className="text-[10.5px] uppercase tracking-wider text-[#7D87A3] font-semibold">Shipping</div>
                          <div className="font-mono font-semibold text-[#465478] mt-0.5">{formatINR(shippingVal)}</div>
                        </div>
                        <div>
                          <div className="text-[10.5px] uppercase tracking-wider text-[#7D87A3] font-semibold">Total Payable</div>
                          <div className="font-mono font-extrabold text-[#4C56A8] mt-0.5">{formatINR(totalVal)}</div>
                        </div>
                        <div>
                          <div className="text-[10.5px] uppercase tracking-wider text-[#7D87A3] font-semibold">Payment</div>
                          <div className="font-display font-bold text-[#222B45] mt-0.5">
                            {draftEditState.paymentMode || fin.paymentMode || 'UNKNOWN'} · {fin.paymentStatus || 'PENDING'}
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  <Field label="Reviewer Note (Audit Trail)">
                    <input
                      className={inputClass}
                      placeholder="Verified address and product quantities against WhatsApp chat screenshots"
                      value={reviewNote}
                      onChange={(e) => setReviewNote(e.target.value)}
                    />
                  </Field>

                  {/* Phase 2 Canonical Data Validation & Field Provenance */}
                  <div className="rounded-[16px] bg-[#F9FAFE] border border-[#E7E9F7] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-[12.5px] font-display font-bold text-[#222B45]">
                          Phase 2 Canonical Data Validation
                        </p>
                        <p className="text-[11px] text-[#667397]">
                          Deterministic customer, address, product, payment, duplicate &amp; cross-field checks
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {canonicalValidation && (
                          <Badge
                            tone={
                              canonicalValidation.status === 'VALID'
                                ? 'success'
                                : canonicalValidation.status === 'INVALID'
                                ? 'danger'
                                : 'warning'
                            }
                          >
                            {canonicalValidation.status} · {canonicalValidation.completenessScore}%
                          </Badge>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!canOperate || draftBusy}
                          onClick={handleValidateDraftNow}
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Validate Draft
                        </Button>
                      </div>
                    </div>

                    {canonicalValidation?.duplicateWarnings?.length > 0 && (
                      <div className="rounded-[12px] bg-[#FFF8EB] border border-[#F2D59B] px-3 py-2 text-[11.5px] text-[#7B5200]">
                        {canonicalValidation.duplicateWarnings.map((d, idx) => (
                          <div key={idx}>
                            <strong>{d.matchType}:</strong> {d.reason} ({d.existingOrderNumber})
                          </div>
                        ))}
                      </div>
                    )}

                    {canonicalValidation?.fieldResults?.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {canonicalValidation.fieldResults.map((fr, idx) => (
                          <div
                            key={`${fr.field}-${idx}`}
                            className="rounded-[12px] bg-white border border-[#E7E9F7] px-3 py-2 text-[11.5px] space-y-0.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-[#222B45]">{fr.field}</span>
                              <Badge
                                tone={
                                  fr.verificationState === 'EXTERNALLY_VERIFIED' ||
                                  fr.verificationState === 'MERCHANT_APPROVED'
                                    ? 'success'
                                    : fr.verificationState === 'DETERMINISTICALLY_VALIDATED'
                                    ? 'info'
                                    : 'warning'
                                }
                              >
                                {fr.verificationState}
                              </Badge>
                            </div>
                            <div className="text-[#465478] truncate">
                              Value: <strong>{fr.normalizedValue || fr.value || '—'}</strong> · Source: {fr.source}
                              {fr.confidence != null ? ` · ${(fr.confidence * 100).toFixed(0)}%` : ''}
                            </div>
                            <div className="text-[10.5px] text-[#667397]">{fr.note}</div>
                          </div>
                        ))}
                      </div>
                    )}

                    {draftHistory.length > 0 && (
                      <div className="pt-2 border-t border-[#E7E9F7] space-y-1">
                        <p className="text-[11px] font-display font-bold uppercase tracking-wider text-[#667397]">
                          Correction &amp; Validation History
                        </p>
                        <div className="max-h-28 overflow-y-auto space-y-1 text-[11px] text-[#465478]">
                          {draftHistory.slice(0, 6).map((h) => (
                            <div key={h.id} className="flex items-center justify-between gap-2">
                              <span className="truncate">
                                <strong className="font-mono">{h.actionType}</strong> [{h.fieldPath}]:{' '}
                                {h.previousValue ? `${h.previousValue} → ` : ''}
                                {h.newValue}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {selectedDraft.status !== 'APPROVED' && selectedDraft.status !== 'REJECTED' ? (
                    <div className="pt-3 border-t border-[#EEF0FA] flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          disabled={!canOperate || draftBusy}
                          onClick={handleRejectDraft}
                        >
                          <XCircle className="w-4 h-4 text-[#D13B56]" /> Reject Draft
                        </Button>
                        <Button
                          variant="outline"
                          disabled={!canOperate || draftBusy}
                          onClick={handleRequestClarification}
                        >
                          Request Clarification
                        </Button>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <Button
                          variant="outline"
                          disabled={!canOperate || draftBusy}
                          onClick={handleSaveDraftEdits}
                        >
                          <Save className="w-4 h-4" /> Save &amp; Validate Edits
                        </Button>
                        <Button
                          variant="primary"
                          disabled={!canOperate || draftBusy}
                          onClick={handleApproveDraft}
                        >
                          <CheckCircle2 className="w-4 h-4" /> Approve &amp; Create Order
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-[14px] bg-[#F9FAFE] border border-[#E7E9F7] p-3.5 text-[12.5px] text-[#465478]">
                      Draft is in terminal status <strong>{selectedDraft.status}</strong>.
                      {selectedDraft.approvedOrderId && (
                        <span>
                          {' '}
                          Promoted to canonical order ID{' '}
                          <code className="font-mono">{selectedDraft.approvedOrderId}</code>.
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
