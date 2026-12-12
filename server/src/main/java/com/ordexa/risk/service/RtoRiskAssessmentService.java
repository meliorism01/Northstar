package com.ordexa.risk.service;

import com.ordexa.calling.entity.CallSession;
import com.ordexa.calling.repository.CallSessionRepository;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.customer.entity.Customer;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderStatus;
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
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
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

    private final RtoRiskScoringService legacyScoringService;
    private final MerchantRiskConfigurationService configService;
    private final PinCodeIntelligenceService pinCodeService;
    private final CourierEventRepository courierEventRepository;
    private final RtoRiskAssessmentRepository assessmentRepository;
    private final OrderRepository orderRepository;
    private final CallSessionRepository callSessionRepository;
    private final Clock clock;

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
        CallSession activeCall = callHistory.isEmpty() ? null : callHistory.get(0);

        RtoRiskAssessmentDto base = legacyScoringService.computeAssessment(order, customer, customerOrders, activeCall, callHistory);
        List<RiskFactorReasonDto> reasons = new ArrayList<>(base.reasons());

        int behavioural = base.behaviouralRiskPoints();
        int orderScore = base.orderRiskPoints();
        int callingScore = base.callingOutcomePoints();
        int historicalScore = base.historicalConfirmationPoints();

        // Distinguish actual courier RTO/refusal events from generic cancellations (query only this customer's prior orders)
        List<UUID> priorOrderIds = customerOrders.stream()
                .map(Order::getId)
                .filter(id -> !id.equals(order.getId()))
                .toList();
        List<CourierEvent> customerPriorEvents = priorOrderIds.isEmpty()
                ? List.of()
                : courierEventRepository.findByMerchantIdAndOrderIdIn(merchantId, priorOrderIds);
        long actualRtoEvents = customerOrders.stream()
                .filter(o -> !o.getId().equals(order.getId()))
                .filter(o -> customerPriorEvents.stream()
                        .anyMatch(e -> e.getOrderId().equals(o.getId()) && e.getNormalizedEvent().isRtoOutcome()))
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
        snapshot.put("paymentMethod", order.getPaymentMethod().name());
        snapshot.put("totalAmount", order.getTotalAmount());
        snapshot.put("configVersion", cfg.getConfigVersion());
        snapshot.put("pinCode", pin);
        snapshot.put("customerOrderCount", customerOrders.size());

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
                OffsetDateTime.now(clock));

        return assessmentRepository.save(record);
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

    private String extractPin(String address) {
        if (address == null) return null;
        Matcher m = PIN_EXTRACTOR.matcher(address);
        return m.find() ? m.group(1) : null;
    }
}
