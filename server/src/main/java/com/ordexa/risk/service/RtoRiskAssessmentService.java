package com.ordexa.risk.service;

import com.ordexa.ai.entity.AiConversationAnalysis;
import com.ordexa.ai.entity.AiDetectedIntent;
import com.ordexa.ai.repository.AiConversationAnalysisRepository;
import com.ordexa.ai.repository.AiDetectedIntentRepository;
import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.calling.service.CallingDndPolicy;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.customer.entity.Customer;
import com.ordexa.intake.entity.OrderDraft;
import com.ordexa.intake.repository.OrderDraftRepository;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.PaymentMethod;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.risk.RtoRiskAssessmentDto;
import com.ordexa.risk.RtoRiskAssessmentDto.RiskFactorReasonDto;
import com.ordexa.risk.RtoRiskScoringService;
import com.ordexa.risk.entity.CourierEvent;
import com.ordexa.risk.entity.MerchantRiskConfiguration;
import com.ordexa.risk.entity.NormalizedCourierEvent;
import com.ordexa.risk.entity.PinCodePerformance;
import com.ordexa.risk.entity.RtoRiskAssessmentRecord;
import com.ordexa.risk.repository.CourierEventRepository;
import com.ordexa.risk.repository.RtoRiskAssessmentRepository;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class RtoRiskAssessmentService {

    public static final String ENGINE_VERSION = "RTO_ENGINE_V2";
    private static final Pattern PIN_EXTRACTOR = Pattern.compile("\\b([1-9][0-9]{5})\\b");

    public record RiskAnalyticsSummaryDto(
            long totalAssessments,
            long highRiskCount,
            long mediumRiskCount,
            long lowRiskCount,
            double averageRiskScore,
            long courierEventsIngested,
            List<PinCodePerformance> topPinCodes
    ) {
    }

    public record PersistedOrderRiskItemDto(
            UUID assessmentId,
            UUID orderId,
            String orderNumber,
            String orderStatus,
            String paymentMethod,
            String paymentStatus,
            BigDecimal totalAmount,
            String currency,
            String source,
            UUID customerId,
            String customerName,
            String maskedPhone,
            String shippingAddress,
            int riskScore,
            String riskBand,
            int behaviouralScore,
            int orderScore,
            int callingScore,
            int historicalScore,
            String dataCoverage,
            String engineVersion,
            List<Map<String, Object>> reasons,
            Map<String, Object> inputSnapshot,
            long verifiedCourierRtoCount,
            long verifiedCourierNdrCount,
            long verifiedCourierDeliveredCount,
            Map<String, Object> qwenIntelligence,
            OffsetDateTime assessedAt
    ) {
    }

    private final RtoRiskScoringService legacyScoringService;
    private final MerchantRiskConfigurationService configService;
    private final PinCodeIntelligenceService pinCodeService;
    private final CourierEventRepository courierEventRepository;
    private final RtoRiskAssessmentRepository assessmentRepository;
    private final OrderRepository orderRepository;
    private final CallSessionRepository callSessionRepository;
    private final Clock clock;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private OrderDraftRepository orderDraftRepository;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private AiConversationAnalysisRepository aiAnalysisRepository;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private AiDetectedIntentRepository aiIntentRepository;

    public RtoRiskAssessmentService(
            RtoRiskScoringService legacyScoringService,
            MerchantRiskConfigurationService configService,
            PinCodeIntelligenceService pinCodeService,
            CourierEventRepository courierEventRepository,
            RtoRiskAssessmentRepository assessmentRepository,
            OrderRepository orderRepository,
            CallSessionRepository callSessionRepository,
            Clock clock) {
        this.legacyScoringService = legacyScoringService;
        this.configService = configService;
        this.pinCodeService = pinCodeService;
        this.courierEventRepository = courierEventRepository;
        this.assessmentRepository = assessmentRepository;
        this.orderRepository = orderRepository;
        this.callSessionRepository = callSessionRepository;
        this.clock = clock;
    }

    @Transactional
    public RtoRiskAssessmentRecord assessAndPersist(UUID merchantId, UUID orderId) {
        Order order = orderRepository.findByIdAndMerchantIdWithCustomer(orderId, merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found in merchant workspace"));
        Customer customer = order.getCustomer();

        MerchantRiskConfiguration cfg = configService.getOrCreateForMerchant(merchantId);
        List<Order> customerOrders = orderRepository.findByMerchantIdAndCustomerIdOrderByCreatedAtDesc(merchantId, customer.getId());
        List<CallSession> callHistory = callSessionRepository.findByMerchantIdAndCustomer_IdOrderByCreatedAtDesc(merchantId, customer.getId());
        CallSession activeCall = callSessionRepository.findByMerchantIdAndOrder_Id(merchantId, order.getId())
                .orElse(null);
        var pendingActionType = legacyScoringService.resolvePendingEvidenceActionType(merchantId, order.getId());

        RtoRiskAssessmentDto base = legacyScoringService.computeAssessment(
                order, customer, customerOrders, activeCall, callHistory, pendingActionType);
        List<RiskFactorReasonDto> reasons = new ArrayList<>(base.reasons());

        int behavioural = base.behaviouralRiskPoints();
        int orderScore = base.orderRiskPoints();
        int callingScore = base.callingOutcomePoints();
        int historicalScore = base.historicalConfirmationPoints();

        // Distinguish actual courier RTO/refusal events from generic cancellations (deduplicated per prior Order)
        List<UUID> priorOrderIds = customerOrders.stream()
                .map(Order::getId)
                .filter(id -> !id.equals(order.getId()))
                .distinct()
                .toList();
        List<CourierEvent> customerPriorEvents = priorOrderIds.isEmpty()
                ? List.of()
                : courierEventRepository.findByMerchantIdAndOrderIdIn(merchantId, priorOrderIds);
        long actualRtoEvents = priorOrderIds.stream()
                .filter(priorId -> customerPriorEvents.stream()
                        .anyMatch(e -> e.getOrderId().equals(priorId) && e.getNormalizedEvent().isRtoOutcome()))
                .count();
        if (actualRtoEvents > 0) {
            int boost = (int) Math.min(25, actualRtoEvents * 15);
            behavioural += boost;
            reasons.add(new RiskFactorReasonDto(
                    "ACTUAL_COURIER_RTO_HISTORY", "BEHAVIOURAL", boost,
                    "Verified Courier RTO History",
                    "Customer has " + actualRtoEvents + " verified courier RTO / buyer refusal outcome(s)."));
        }

        // Merchant-specific high-ticket COD threshold adjustment
        if (order.getPaymentMethod() == PaymentMethod.COD
                && order.getTotalAmount().compareTo(cfg.getHighTicketCodThreshold()) >= 0
                && order.getTotalAmount().compareTo(new BigDecimal("2500.00")) < 0) {
            orderScore += 12;
            reasons.add(new RiskFactorReasonDto(
                    "MERCHANT_HIGH_TICKET_COD", "ORDER", 12,
                    "Merchant High-Ticket COD Threshold Exceeded",
                    "Order value exceeds merchant threshold of INR " + cfg.getHighTicketCodThreshold()));
        }

        // Sample-thresholded PIN-code intelligence
        String pin = extractPin(order.getShippingAddress());
        String dataCoverage = customerOrders.size() >= cfg.getMinHistoricalSampleSize() ? "SUFFICIENT" : "LIMITED_HISTORY";
        if (pin != null) {
            Optional<PinCodePerformance> pinPerfOpt = pinCodeService.getPinPerformance(merchantId, pin);
            if (pinPerfOpt.isPresent() && "SUFFICIENT".equals(pinPerfOpt.get().getDataCoverage())) {
                PinCodePerformance perf = pinPerfOpt.get();
                if (perf.getRtoRate() != null && perf.getRtoRate().compareTo(new BigDecimal("0.30")) >= 0) {
                    historicalScore += 15;
                    reasons.add(new RiskFactorReasonDto(
                            "HIGH_RTO_PINCODE", "HISTORICAL_PIN", 15,
                            "Elevated Historical PIN RTO Rate",
                            "PIN " + pin + " shows " + perf.getRtoRate().multiply(BigDecimal.valueOf(100))
                                    + "% RTO rate across " + perf.getTotalOrders() + " orders."));
                }
            }
        }

        int finalScore = Math.max(0, Math.min(100, behavioural + orderScore + callingScore + historicalScore));
        String band;
        if (finalScore <= cfg.getLowBandMaxScore()) {
            band = "LOW";
        } else if (finalScore <= cfg.getMediumBandMaxScore()) {
            band = "MEDIUM";
        } else {
            band = "HIGH";
        }

        List<Map<String, Object>> reasonMaps = reasons.stream().map(r -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("code", r.code());
            m.put("pillar", r.pillar());
            m.put("points", r.scoreDelta());
            m.put("title", r.label());
            m.put("detail", r.explanation());
            return m;
        }).toList();

        Map<String, Object> snapshot = new LinkedHashMap<>();
        snapshot.put("orderNumber", order.getOrderNumber());
        snapshot.put("orderStatus", order.getOrderStatus().name());
        snapshot.put("paymentMethod", order.getPaymentMethod().name());
        snapshot.put("totalAmount", order.getTotalAmount());
        snapshot.put("configVersion", cfg.getConfigVersion());
        snapshot.put("pinCode", pin);
        snapshot.put("customerOrderCount", customerOrders.size());
        snapshot.put("callStatus", activeCall != null ? activeCall.getStatus().name() : null);
        snapshot.put("callOutcome", activeCall != null && activeCall.getFinalOutcome() != null
                ? activeCall.getFinalOutcome().name() : null);
        snapshot.put("pendingActionType", pendingActionType != null ? pendingActionType.name() : null);

        List<RtoRiskAssessmentRecord> recentHistory =
                assessmentRepository.findByMerchantIdAndOrderIdOrderByAssessedAtDesc(merchantId, orderId);
        if (!recentHistory.isEmpty()) {
            Instant newestInstant = recentHistory.get(0).getAssessedAt() != null
                    ? recentHistory.get(0).getAssessedAt().toInstant()
                    : null;
            for (RtoRiskAssessmentRecord candidate : recentHistory) {
                if (newestInstant != null && candidate.getAssessedAt() != null
                        && candidate.getAssessedAt().toInstant().isBefore(newestInstant)) {
                    break;
                }
                if (isUnchangedAssessment(
                        candidate, finalScore, band, behavioural, orderScore, callingScore,
                        historicalScore, dataCoverage, reasonMaps, snapshot)) {
                    return candidate;
                }
            }
        }

        OffsetDateTime assessedAt = OffsetDateTime.now(clock);
        if (!recentHistory.isEmpty() && recentHistory.get(0).getAssessedAt() != null
                && !assessedAt.toInstant().isAfter(recentHistory.get(0).getAssessedAt().toInstant())) {
            // Guarantee strict microsecond monotonicity in PostgreSQL TIMESTAMPTZ when rapid transitions share a clock tick
            assessedAt = recentHistory.get(0).getAssessedAt().plusNanos(1_000);
        }

        RtoRiskAssessmentRecord record = new RtoRiskAssessmentRecord(
                UUID.randomUUID(),
                merchantId,
                order.getId(),
                customer.getId(),
                finalScore,
                band,
                behavioural,
                orderScore,
                callingScore,
                historicalScore,
                dataCoverage,
                ENGINE_VERSION,
                reasonMaps,
                snapshot,
                assessedAt);

        return assessmentRepository.save(record);
    }

    private static boolean isUnchangedAssessment(
            RtoRiskAssessmentRecord existing,
            int finalScore,
            String band,
            int behavioural,
            int orderScore,
            int callingScore,
            int historicalScore,
            String dataCoverage,
            List<Map<String, Object>> reasonMaps,
            Map<String, Object> snapshot) {
        if (existing.getRiskScore() != finalScore
                || !Objects.equals(existing.getRiskBand(), band)
                || existing.getBehaviouralScore() != behavioural
                || existing.getOrderScore() != orderScore
                || existing.getCallingScore() != callingScore
                || existing.getHistoricalScore() != historicalScore
                || !Objects.equals(existing.getDataCoverage(), dataCoverage)
                || !Objects.equals(existing.getEngineVersion(), ENGINE_VERSION)) {
            return false;
        }
        List<String> oldSig = existing.getReasonCodesJson() == null
                ? List.of()
                : existing.getReasonCodesJson().stream()
                        .map(m -> m.get("code") + ":" + m.get("points"))
                        .toList();
        List<String> newSig = reasonMaps.stream()
                .map(m -> m.get("code") + ":" + m.get("points"))
                .toList();
        if (!oldSig.equals(newSig)) {
            return false;
        }
        Map<String, Object> oldSnap = existing.getInputSnapshotJson();
        if (oldSnap == null) {
            return false;
        }
        return Objects.equals(oldSnap.get("orderStatus"), snapshot.get("orderStatus"))
                && Objects.equals(oldSnap.get("callStatus"), snapshot.get("callStatus"))
                && Objects.equals(oldSnap.get("callOutcome"), snapshot.get("callOutcome"))
                && Objects.equals(oldSnap.get("pendingActionType"), snapshot.get("pendingActionType"))
                && Objects.equals(oldSnap.get("pinCode"), snapshot.get("pinCode"));
    }

    @Transactional
    public RtoRiskAssessmentRecord getLatestOrAssess(UUID merchantId, UUID orderId) {
        return assessmentRepository.findTopByMerchantIdAndOrderIdOrderByAssessedAtDesc(merchantId, orderId)
                .orElseGet(() -> assessAndPersist(merchantId, orderId));
    }

    @Transactional(readOnly = true)
    public List<RtoRiskAssessmentRecord> getHistory(UUID merchantId, UUID orderId) {
        orderRepository.findByIdAndMerchantIdWithCustomer(orderId, merchantId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found in merchant workspace"));
        return assessmentRepository.findByMerchantIdAndOrderIdOrderByAssessedAtDesc(merchantId, orderId);
    }

    @Transactional(readOnly = true)
    public RiskAnalyticsSummaryDto getAnalytics(UUID merchantId) {
        List<RtoRiskAssessmentRecord> all = assessmentRepository.findByMerchantIdOrderByAssessedAtDesc(merchantId);
        // Deduplicate by orderId to get latest band distribution
        Map<UUID, RtoRiskAssessmentRecord> latestByOrder = new LinkedHashMap<>();
        for (RtoRiskAssessmentRecord r : all) {
            latestByOrder.putIfAbsent(r.getOrderId(), r);
        }
        long high = latestByOrder.values().stream().filter(r -> "HIGH".equals(r.getRiskBand())).count();
        long med = latestByOrder.values().stream().filter(r -> "MEDIUM".equals(r.getRiskBand())).count();
        long low = latestByOrder.values().stream().filter(r -> "LOW".equals(r.getRiskBand())).count();
        double avg = latestByOrder.values().stream().mapToInt(RtoRiskAssessmentRecord::getRiskScore).average().orElse(0.0);
        long eventsCount = courierEventRepository.findByMerchantIdOrderByEventTimestampDesc(merchantId).size();

        return new RiskAnalyticsSummaryDto(
                latestByOrder.size(),
                high,
                med,
                low,
                Math.round(avg * 10.0) / 10.0,
                eventsCount,
                pinCodeService.listTopPins(merchantId));
    }

    @Transactional(readOnly = true)
    public List<PersistedOrderRiskItemDto> listLatestAssessments(UUID merchantId, String bandFilter, int limit) {
        List<RtoRiskAssessmentRecord> all = assessmentRepository.findByMerchantIdOrderByAssessedAtDesc(merchantId);
        Map<UUID, RtoRiskAssessmentRecord> latestByOrder = new LinkedHashMap<>();
        for (RtoRiskAssessmentRecord r : all) {
            latestByOrder.putIfAbsent(r.getOrderId(), r);
        }

        int maxItems = Math.max(1, Math.min(limit, 100));
        List<PersistedOrderRiskItemDto> out = new ArrayList<>();
        for (RtoRiskAssessmentRecord rec : latestByOrder.values()) {
            if (bandFilter != null && !bandFilter.isBlank()
                    && !"ALL".equalsIgnoreCase(bandFilter)
                    && !bandFilter.equalsIgnoreCase(rec.getRiskBand())) {
                continue;
            }
            Optional<Order> orderOpt = orderRepository.findByIdAndMerchantIdWithCustomer(rec.getOrderId(), merchantId);
            if (orderOpt.isEmpty()) continue;
            Order o = orderOpt.get();
            Customer c = o.getCustomer();

            List<Order> custOrders = orderRepository.findByMerchantIdAndCustomerIdOrderByCreatedAtDesc(merchantId, c.getId());
            List<UUID> custOrderIds = custOrders.stream().map(Order::getId).toList();
            List<CourierEvent> custEvents = custOrderIds.isEmpty()
                    ? List.of()
                    : courierEventRepository.findByMerchantIdAndOrderIdIn(merchantId, custOrderIds);
            long rtoCount = custEvents.stream().filter(e -> e.getNormalizedEvent().isRtoOutcome()).count();
            long ndrCount = custEvents.stream().filter(e ->
                    e.getNormalizedEvent() == NormalizedCourierEvent.NDR_RAISED
                            || e.getNormalizedEvent() == NormalizedCourierEvent.DELIVERY_ATTEMPT_FAILED
                            || e.getNormalizedEvent() == NormalizedCourierEvent.ADDRESS_ISSUE
                            || e.getNormalizedEvent() == NormalizedCourierEvent.CUSTOMER_UNAVAILABLE).count();
            long dlvCount = custEvents.stream().filter(e -> e.getNormalizedEvent() == NormalizedCourierEvent.DELIVERED).count();

            Map<String, Object> qwenIntel = loadQwenIntelligenceForOrder(merchantId, o.getId());

            out.add(new PersistedOrderRiskItemDto(
                    rec.getId(),
                    o.getId(),
                    o.getOrderNumber(),
                    o.getOrderStatus().name(),
                    o.getPaymentMethod().name(),
                    o.getPaymentStatus().name(),
                    o.getTotalAmount(),
                    o.getCurrency(),
                    o.getSource().name(),
                    c.getId(),
                    c.getFullName(),
                    CallingDndPolicy.maskPhone(c.getPhoneNumber()),
                    o.getShippingAddress(),
                    rec.getRiskScore(),
                    rec.getRiskBand(),
                    rec.getBehaviouralScore(),
                    rec.getOrderScore(),
                    rec.getCallingScore(),
                    rec.getHistoricalScore(),
                    rec.getDataCoverage(),
                    rec.getEngineVersion(),
                    rec.getReasonCodesJson() != null ? rec.getReasonCodesJson() : List.of(),
                    rec.getInputSnapshotJson() != null ? rec.getInputSnapshotJson() : Map.of(),
                    rtoCount,
                    ndrCount,
                    dlvCount,
                    qwenIntel,
                    rec.getAssessedAt()));
            if (out.size() >= maxItems) break;
        }
        return out;
    }

    public Map<String, Object> loadQwenIntelligenceForOrder(UUID merchantId, UUID orderId) {
        if (orderDraftRepository == null || aiAnalysisRepository == null || aiIntentRepository == null) {
            return null;
        }
        Optional<OrderDraft> draftOpt = orderDraftRepository.findByApprovedOrderIdAndMerchantId(orderId, merchantId);
        if (draftOpt.isEmpty() || draftOpt.get().getConversationId() == null) {
            return null;
        }
        UUID convId = draftOpt.get().getConversationId();
        Optional<AiConversationAnalysis> analysisOpt = aiAnalysisRepository
                .findFirstByMerchantIdAndConversationIdOrderByCreatedAtDesc(merchantId, convId);
        if (analysisOpt.isEmpty()) {
            return null;
        }
        AiConversationAnalysis a = analysisOpt.get();
        List<AiDetectedIntent> intents = aiIntentRepository
                .findByAnalysisIdAndMerchantIdOrderByCreatedAtAsc(a.getId(), merchantId);
        List<Map<String, Object>> intentMaps = intents.stream().map(i -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("type", i.getIntentType() != null ? i.getIntentType().name() : "OTHER");
            m.put("status", i.getLifecycleStatus() != null ? i.getLifecycleStatus().name() : "DETECTED");
            m.put("confidence", i.getConfidence());
            m.put("evidence", i.getEvidence());
            return m;
        }).toList();

        Map<String, Object> qwen = new LinkedHashMap<>();
        qwen.put("signalSource", "AI_EXTRACTED");
        qwen.put("analysisId", a.getId());
        qwen.put("conversationId", convId);
        qwen.put("modelId", a.getModelId());
        qwen.put("processingStatus", a.getProcessingStatus().name());
        qwen.put("overallConfidence", a.getOverallConfidence());
        qwen.put("latencyMs", a.getLatencyMs());
        qwen.put("intents", intentMaps);
        return qwen;
    }

    private String extractPin(String address) {
        if (address == null) return null;
        Matcher m = PIN_EXTRACTOR.matcher(address);
        return m.find() ? m.group(1) : null;
    }
}
