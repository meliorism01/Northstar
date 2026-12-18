package com.ordexa.risk.service;

import com.ordexa.merchant.entity.Merchant;
import com.ordexa.risk.entity.MerchantRiskConfiguration;
import com.ordexa.risk.repository.MerchantRiskConfigurationRepository;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class MerchantRiskConfigurationService {

    public record UpdateRiskConfigRequest(
            BigDecimal highTicketCodThreshold,
            BigDecimal codConfirmThreshold,
            Integer lowBandMaxScore,
            Integer mediumBandMaxScore,
            Integer minHistoricalSampleSize,
            Boolean requireLandmarkForCod,
            Boolean requireCodConfirmation
    ) {
    }

    private final MerchantRiskConfigurationRepository repository;
    private final EntityManager entityManager;
    private final Clock clock;

    public MerchantRiskConfigurationService(
            MerchantRiskConfigurationRepository repository,
            EntityManager entityManager,
            Clock clock) {
        this.repository = repository;
        this.entityManager = entityManager;
        this.clock = clock;
    }

    @Transactional
    public MerchantRiskConfiguration getOrCreateForMerchant(UUID merchantId) {
        Optional<MerchantRiskConfiguration> existing = repository.findByMerchantId(merchantId);
        if (existing.isPresent()) {
            return existing.get();
        }
        entityManager.find(Merchant.class, merchantId, LockModeType.PESSIMISTIC_WRITE);
        return repository.findByMerchantId(merchantId)
                .orElseGet(() -> repository.saveAndFlush(
                        new MerchantRiskConfiguration(UUID.randomUUID(), merchantId, OffsetDateTime.now(clock))));
    }

    @Transactional
    public MerchantRiskConfiguration updateForActiveMerchant(UpdateRiskConfigRequest req) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        MerchantRiskConfiguration cfg = getOrCreateForMerchant(ctx.merchantId());
        if (req.highTicketCodThreshold() != null && req.highTicketCodThreshold().compareTo(BigDecimal.ZERO) >= 0) {
            cfg.setHighTicketCodThreshold(req.highTicketCodThreshold());
        }
        if (req.codConfirmThreshold() != null && req.codConfirmThreshold().compareTo(BigDecimal.ZERO) >= 0) {
            cfg.setCodConfirmThreshold(req.codConfirmThreshold());
        }
        if (req.lowBandMaxScore() != null && req.lowBandMaxScore() >= 10 && req.lowBandMaxScore() <= 50) {
            cfg.setLowBandMaxScore(req.lowBandMaxScore());
        }
        if (req.mediumBandMaxScore() != null && req.mediumBandMaxScore() > cfg.getLowBandMaxScore() && req.mediumBandMaxScore() <= 90) {
            cfg.setMediumBandMaxScore(req.mediumBandMaxScore());
        }
        if (req.minHistoricalSampleSize() != null && req.minHistoricalSampleSize() >= 1) {
            cfg.setMinHistoricalSampleSize(req.minHistoricalSampleSize());
        }
        if (req.requireLandmarkForCod() != null) {
            cfg.setRequireLandmarkForCod(req.requireLandmarkForCod());
        }
        if (req.requireCodConfirmation() != null) {
            cfg.setRequireCodConfirmation(req.requireCodConfirmation());
        }
        cfg.setConfigVersion(cfg.getConfigVersion() + 1);
        cfg.setUpdatedByUserId(ctx.userId());
        cfg.setUpdatedAt(OffsetDateTime.now(clock));
        return repository.save(cfg);
    }
}
