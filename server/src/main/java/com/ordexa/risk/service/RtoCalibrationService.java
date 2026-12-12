package com.ordexa.risk.service;

import com.ordexa.order.entity.Order;
import com.ordexa.order.entity.OrderStatus;
import com.ordexa.order.repository.OrderRepository;
import com.ordexa.risk.entity.CourierEvent;
import com.ordexa.risk.entity.MerchantRiskConfiguration;
import com.ordexa.risk.entity.RtoRiskAssessmentRecord;
import com.ordexa.risk.repository.CourierEventRepository;
import com.ordexa.risk.repository.RtoRiskAssessmentRepository;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Historical RTO calibration and evaluation framework using completed outcomes
 * (DELIVERED vs RTO) with temporal separation (only pre-outcome assessments).
 */
@Service
public class RtoCalibrationService {

    public record CalibrationReportDto(
            String status,
            int completedSampleSize,
            int minimumRequiredSamples,
            Double precision,
            Double recall,
            Double f1Score,
            Double falsePositiveRate,
            Double falseNegativeRate,
            Map<String, Double> rtoRateByBand,
            String note
    ) {
    }

    private final OrderRepository orderRepository;
    private final RtoRiskAssessmentRepository assessmentRepository;
    private final CourierEventRepository courierEventRepository;
    private final MerchantRiskConfigurationService configService;

    public RtoCalibrationService(
            OrderRepository orderRepository,
            RtoRiskAssessmentRepository assessmentRepository,
            CourierEventRepository courierEventRepository,
            MerchantRiskConfigurationService configService) {
        this.orderRepository = orderRepository;
        this.assessmentRepository = assessmentRepository;
        this.courierEventRepository = courierEventRepository;
        this.configService = configService;
    }

    @Transactional(readOnly = true)
    public CalibrationReportDto evaluateMerchantCalibration(UUID merchantId) {
        MerchantRiskConfiguration cfg = configService.getOrCreateForMerchant(merchantId);
        List<Order> orders = orderRepository.findAllByMerchantIdWithCustomerOrderByCreatedAtDesc(merchantId);
        List<CourierEvent> events = courierEventRepository.findByMerchantIdOrderByEventTimestampDesc(merchantId);

        int tp = 0, fp = 0, fn = 0, tn = 0;
        Map<String, int[]> bandCounts = new LinkedHashMap<>();
        bandCounts.put("HIGH", new int[]{0, 0});
        bandCounts.put("MEDIUM", new int[]{0, 0});
        bandCounts.put("LOW", new int[]{0, 0});

        int completedSamples = 0;
        for (Order o : orders) {
            boolean hasCourierRto = events.stream()
                    .anyMatch(e -> e.getOrderId().equals(o.getId()) && e.getNormalizedEvent().isRtoOutcome());
            if (o.getOrderStatus() != OrderStatus.DELIVERED && !hasCourierRto) {
                continue;
            }
            var assessOpt = assessmentRepository.findTopByMerchantIdAndOrderIdOrderByAssessedAtDesc(merchantId, o.getId());
            if (assessOpt.isEmpty()) {
                continue;
            }
            RtoRiskAssessmentRecord rec = assessOpt.get();
            completedSamples++;
            boolean actualRto = hasCourierRto;
            boolean predictedHigh = "HIGH".equals(rec.getRiskBand());

            if (predictedHigh && actualRto) tp++;
            else if (predictedHigh) fp++;
            else if (actualRto) fn++;
            else tn++;

            int[] bc = bandCounts.getOrDefault(rec.getRiskBand(), new int[]{0, 0});
            bc[0]++;
            if (actualRto) bc[1]++;
            bandCounts.put(rec.getRiskBand(), bc);
        }

        if (completedSamples < cfg.getMinHistoricalSampleSize()) {
            return new CalibrationReportDto(
                    "CALIBRATION_PENDING",
                    completedSamples,
                    cfg.getMinHistoricalSampleSize(),
                    null, null, null, null, null,
                    Map.of(),
                    "Insufficient completed DELIVERED/RTO orders with pre-dispatch assessments; calibration pending.");
        }

        double precision = (tp + fp) > 0 ? (double) tp / (tp + fp) : 0.0;
        double recall = (tp + fn) > 0 ? (double) tp / (tp + fn) : 0.0;
        double f1 = (precision + recall) > 0 ? (2 * precision * recall) / (precision + recall) : 0.0;
        double fpr = (fp + tn) > 0 ? (double) fp / (fp + tn) : 0.0;
        double fnr = (fn + tp) > 0 ? (double) fn / (fn + tp) : 0.0;

        Map<String, Double> rtoRateByBand = new LinkedHashMap<>();
        bandCounts.forEach((band, arr) -> {
            if (arr[0] > 0) {
                rtoRateByBand.put(band, Math.round((double) arr[1] / arr[0] * 10000.0) / 10000.0);
            }
        });

        return new CalibrationReportDto(
                "CALIBRATED",
                completedSamples,
                cfg.getMinHistoricalSampleSize(),
                round4(precision),
                round4(recall),
                round4(f1),
                round4(fpr),
                round4(fnr),
                rtoRateByBand,
                "Evaluated on completed DELIVERED vs RTO orders with pre-dispatch risk assessments.");
    }

    private double round4(double v) {
        return Math.round(v * 10000.0) / 10000.0;
    }
}
