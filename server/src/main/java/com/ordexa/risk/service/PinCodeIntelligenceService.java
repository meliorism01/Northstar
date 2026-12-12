package com.ordexa.risk.service;

import com.ordexa.risk.entity.MerchantRiskConfiguration;
import com.ordexa.risk.entity.NormalizedCourierEvent;
import com.ordexa.risk.entity.PinCodePerformance;
import com.ordexa.risk.repository.PinCodePerformanceRepository;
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
 * Merchant-scoped PIN-code & geographic logistics intelligence.
 * Never fabricates PIN performance when historical sample size is below threshold.
 */
@Service
public class PinCodeIntelligenceService {

    private final PinCodePerformanceRepository repository;
    private final MerchantRiskConfigurationService configService;
    private final Clock clock;

    public PinCodeIntelligenceService(
            PinCodePerformanceRepository repository,
            MerchantRiskConfigurationService configService,
            Clock clock) {
        this.repository = repository;
        this.configService = configService;
        this.clock = clock;
    }

    @Transactional
    public PinCodePerformance recordOutcome(UUID merchantId, String pinCode, NormalizedCourierEvent event) {
        if (pinCode == null || pinCode.isBlank()) {
            return null;
        }
        String cleanPin = pinCode.trim();
        OffsetDateTime now = OffsetDateTime.now(clock);
        MerchantRiskConfiguration cfg = configService.getOrCreateForMerchant(merchantId);

        PinCodePerformance perf = repository.findByMerchantIdAndPinCode(merchantId, cleanPin)
                .orElseGet(() -> new PinCodePerformance(UUID.randomUUID(), merchantId, cleanPin, now));

        if (event == NormalizedCourierEvent.DELIVERED || event.isRtoOutcome()) {
            perf.setTotalOrders(perf.getTotalOrders() + 1);
        }
        if (event == NormalizedCourierEvent.DELIVERED) {
            perf.setDeliveredCount(perf.getDeliveredCount() + 1);
        } else if (event == NormalizedCourierEvent.RTO_DELIVERED || event == NormalizedCourierEvent.RTO_INITIATED) {
            perf.setRtoCount(perf.getRtoCount() + 1);
        }
        if (event.isNdrOutcome()) {
            perf.setNdrCount(perf.getNdrCount() + 1);
        }

        int denom = Math.max(1, perf.getDeliveredCount() + perf.getRtoCount());
        if (perf.getTotalOrders() >= cfg.getMinHistoricalSampleSize()) {
            perf.setDataCoverage("SUFFICIENT");
            perf.setDeliverySuccessRate(BigDecimal.valueOf(perf.getDeliveredCount())
                    .divide(BigDecimal.valueOf(denom), 4, RoundingMode.HALF_UP));
            perf.setRtoRate(BigDecimal.valueOf(perf.getRtoCount())
                    .divide(BigDecimal.valueOf(denom), 4, RoundingMode.HALF_UP));
            perf.setNdrFrequency(BigDecimal.valueOf(perf.getNdrCount())
                    .divide(BigDecimal.valueOf(Math.max(1, perf.getTotalOrders())), 4, RoundingMode.HALF_UP));
        } else {
            perf.setDataCoverage("INSUFFICIENT_DATA");
        }
        perf.setUpdatedAt(now);
        return repository.save(perf);
    }

    @Transactional(readOnly = true)
    public Optional<PinCodePerformance> getPinPerformance(UUID merchantId, String pinCode) {
        if (pinCode == null || pinCode.isBlank()) {
            return Optional.empty();
        }
        return repository.findByMerchantIdAndPinCode(merchantId, pinCode.trim());
    }

    @Transactional(readOnly = true)
    public List<PinCodePerformance> listTopPins(UUID merchantId) {
        return repository.findByMerchantIdOrderByTotalOrdersDesc(merchantId);
    }
}
