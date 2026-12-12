package com.ordexa.intervention.service;

import com.ordexa.intervention.entity.RescueEffectivenessRecord;
import com.ordexa.intervention.repository.RescueEffectivenessRecordRepository;
import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.risk.entity.CourierEvent;
import com.ordexa.risk.entity.RtoRiskAssessmentRecord;
import com.ordexa.risk.repository.CourierEventRepository;
import com.ordexa.risk.repository.RtoRiskAssessmentRepository;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Closed-loop intervention effectiveness & carefully qualified rescue attribution.
 * Never claims causal ROI without holdout/comparison evidence.
 */
@Service
public class RescueAnalyticsService {

    public record RescueAnalyticsSummaryDto(
            long totalInterventions,
            long customerRespondedCount,
            long customerConfirmedCount,
            long deliveredAfterInterventionCount,
            long rtoAfterInterventionCount,
            double responseRate,
            double confirmationRate,
            BigDecimal totalCostInr,
            BigDecimal interventionAssociatedDeliveredValueInr,
            String attributionDisclaimer
    ) {
    }

    private final RescueEffectivenessRecordRepository effectivenessRepository;
    private final RtoRiskAssessmentRepository assessmentRepository;
    private final CourierEventRepository courierEventRepository;
    private final OrderRepository orderRepository;
    private final Clock clock;

    public RescueAnalyticsService(
            RescueEffectivenessRecordRepository effectivenessRepository,
            RtoRiskAssessmentRepository assessmentRepository,
            CourierEventRepository courierEventRepository,
            OrderRepository orderRepository,
            Clock clock) {
        this.effectivenessRepository = effectivenessRepository;
        this.assessmentRepository = assessmentRepository;
        this.courierEventRepository = courierEventRepository;
        this.orderRepository = orderRepository;
        this.clock = clock;
    }

    @Transactional
    public RescueEffectivenessRecord recordAttempt(
            UUID merchantId,
            Order order,
            UUID recommendationId,
            String action,
            String channel) {

        Optional<RtoRiskAssessmentRecord> riskOpt = assessmentRepository
                .findTopByMerchantIdAndOrderIdOrderByAssessedAtDesc(merchantId, order.getId());
        Integer score = riskOpt.map(RtoRiskAssessmentRecord::getRiskScore).orElse(null);
        String band = riskOpt.map(RtoRiskAssessmentRecord::getRiskBand).orElse(null);
        BigDecimal estCost = channel != null && channel.contains("VOICE")
                ? new BigDecimal("2.50")
                : new BigDecimal("0.65");

        return effectivenessRepository.save(new RescueEffectivenessRecord(
                UUID.randomUUID(),
                merchantId,
                order.getId(),
                recommendationId,
                score,
                band,
                action,
                channel,
                estCost,
                order.getTotalAmount() != null ? order.getTotalAmount() : BigDecimal.ZERO,
                OffsetDateTime.now(clock)));
    }

    @Transactional
    public void recordCustomerResponse(UUID merchantId, UUID orderId, boolean confirmed) {
        effectivenessRepository.findTopByMerchantIdAndOrderIdOrderByCreatedAtDesc(merchantId, orderId)
                .ifPresent(rec -> {
                    rec.setCustomerResponded(true);
                    rec.setCustomerConfirmed(confirmed);
                    rec.setUpdatedAt(OffsetDateTime.now(clock));
                    effectivenessRepository.save(rec);
                });
    }

    @Transactional
    public Optional<RescueEffectivenessRecord> recordFinalDeliveryOutcome(UUID merchantId, UUID orderId) {
        Order order = orderRepository.findByIdAndMerchantIdWithCustomer(orderId, merchantId).orElse(null);
        if (order == null) {
            return Optional.empty();
        }
        List<CourierEvent> orderEvents = courierEventRepository.findByMerchantIdAndOrderIdOrderByEventTimestampDesc(merchantId, orderId);
        boolean hasRto = orderEvents.stream().anyMatch(e -> e.getNormalizedEvent().isRtoOutcome());
        return effectivenessRepository.findTopByMerchantIdAndOrderIdOrderByCreatedAtDesc(merchantId, orderId)
                .map(rec -> {
                    OrderStatus st = order.getOrderStatus();
                    rec.setFinalDeliveryOutcome(hasRto ? "RTO" : st.name());
                    if (hasRto) {
                        rec.setAttributionStatus("RTO_OCCURRED");
                    } else if (st == OrderStatus.DELIVERED) {
                        rec.setAttributionStatus(rec.isCustomerConfirmed()
                                ? "CONFIRMED_INTERVENTION_ASSISTED_DELIVERY"
                                : "INTERVENTION_ASSOCIATED_DELIVERY");
                    } else if (st == OrderStatus.CANCELLED) {
                        rec.setAttributionStatus("CANCELLED_PRE_DISPATCH");
                    }
                    rec.setUpdatedAt(OffsetDateTime.now(clock));
                    return effectivenessRepository.save(rec);
                });
    }

    @Transactional(readOnly = true)
    public RescueAnalyticsSummaryDto getSummary(UUID merchantId) {
        List<RescueEffectivenessRecord> all = effectivenessRepository.findByMerchantIdOrderByCreatedAtDesc(merchantId);
        long total = all.size();
        long responded = all.stream().filter(RescueEffectivenessRecord::isCustomerResponded).count();
        long confirmed = all.stream().filter(RescueEffectivenessRecord::isCustomerConfirmed).count();
        long delivered = all.stream().filter(r -> "DELIVERED".equals(r.getFinalDeliveryOutcome())).count();
        long rto = all.stream().filter(r -> "RTO".equals(r.getFinalDeliveryOutcome())).count();

        BigDecimal totalCost = all.stream()
                .map(RescueEffectivenessRecord::getEstimatedCostInr)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        BigDecimal assocDeliveredValue = all.stream()
                .filter(r -> "DELIVERED".equals(r.getFinalDeliveryOutcome()))
                .map(RescueEffectivenessRecord::getEstimatedOrderValInr)
                .reduce(BigDecimal.ZERO, BigDecimal::add);

        double respRate = total > 0 ? round4((double) responded / total) : 0.0;
        double confRate = total > 0 ? round4((double) confirmed / total) : 0.0;

        return new RescueAnalyticsSummaryDto(
                total,
                responded,
                confirmed,
                delivered,
                rto,
                respRate,
                confRate,
                totalCost.setScale(2, RoundingMode.HALF_UP),
                assocDeliveredValue.setScale(2, RoundingMode.HALF_UP),
                "Metrics reflect intervention-associated outcomes; causal RTO reduction requires holdout comparison.");
    }

    private double round4(double v) {
        return Math.round(v * 10000.0) / 10000.0;
    }
}
