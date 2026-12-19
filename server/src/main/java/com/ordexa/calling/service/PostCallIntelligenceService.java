package com.ordexa.calling.service;

import com.ordexa.calling.entity.CallSession;
import com.ordexa.intervention.assembler.InterventionInputAssembler;
import com.ordexa.intervention.assembler.InterventionInputAssembler.AssembledOrderBundle;
import com.ordexa.intervention.assembler.InterventionInputContext.RtoAssessmentSnapshot;
import com.ordexa.intervention.dto.InterventionDtos.RecommendationResponseDto;
import com.ordexa.intervention.model.InterventionEnums.DispatchLifecycleState;
import com.ordexa.intervention.service.InterventionEngineService;
import com.ordexa.order.entity.Order;
import com.ordexa.risk.RtoRiskAssessmentDto;
import com.ordexa.risk.RtoRiskScoringService;
import com.ordexa.risk.entity.RtoRiskAssessmentRecord;
import com.ordexa.risk.service.RtoRiskAssessmentService;
import jakarta.persistence.EntityManager;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Event-driven post-call intelligence coordinator.
 *
 * Ensures every committed calling outcome or operator business-action resolution
 * synchronously refreshes:
 *   1. Versioned {@code RTO_ENGINE_V2} risk assessment ({@code rto_risk_assessments})
 *      and aligns {@code CallSession.updatedRtoRiskScore/Band} provenance.
 *   2. Deterministic NBIE recommendation ({@code intervention_recommendations}),
 *      superseding stale active recommendations and suppressing duplicate voice outreach.
 */
@Service
public class PostCallIntelligenceService {

    private static final Logger log = LoggerFactory.getLogger(PostCallIntelligenceService.class);

    public record PostCallSyncResult(
            UUID rtoAssessmentId,
            int rtoRiskScore,
            String rtoRiskBand,
            UUID nbieRecommendationId,
            String nbiePrimaryAction
    ) {}

    private final RtoRiskAssessmentService rtoRiskAssessmentService;
    private final RtoRiskScoringService legacyScoringService;
    private final InterventionInputAssembler inputAssembler;
    private final InterventionEngineService interventionEngineService;
    private final EntityManager entityManager;

    public PostCallIntelligenceService(
            RtoRiskAssessmentService rtoRiskAssessmentService,
            RtoRiskScoringService legacyScoringService,
            InterventionInputAssembler inputAssembler,
            InterventionEngineService interventionEngineService,
            EntityManager entityManager) {
        this.rtoRiskAssessmentService = rtoRiskAssessmentService;
        this.legacyScoringService = legacyScoringService;
        this.inputAssembler = inputAssembler;
        this.interventionEngineService = interventionEngineService;
        this.entityManager = entityManager;
    }

    @Transactional
    public PostCallSyncResult synchronize(
            CallSession session,
            UUID actorUserId,
            String actorLabel,
            String clientIp,
            boolean overwriteSessionRecommendedAction) {
        Order order = session.getOrder();
        UUID merchantId = session.getMerchantId();
        UUID orderId = order.getId();
        entityManager.flush();

        UUID rtoAssessmentId = null;
        int effectiveScore;
        String effectiveBand;
        RecommendationResponseDto nbieRec = null;

        DispatchLifecycleState lifecycle =
                InterventionInputAssembler.deriveDispatchLifecycleState(order.getOrderStatus());
        String resolvedActor = (actorLabel != null && !actorLabel.isBlank()) ? actorLabel : "CALLING_WORKFLOW";

        try {
            if (lifecycle == DispatchLifecycleState.PRE_DISPATCH) {
                AssembledOrderBundle bundle = inputAssembler.assembleForOrder(merchantId, orderId);
                nbieRec = interventionEngineService.evaluateAssembledBundle(
                        bundle.order(), bundle.customer(), bundle.context(),
                        actorUserId, resolvedActor, true, clientIp);
                RtoAssessmentSnapshot snap = bundle.context().rtoSnapshot();
                if (snap != null && snap.assessmentId() != null) {
                    rtoAssessmentId = snap.assessmentId();
                    effectiveScore = snap.score();
                    effectiveBand = snap.band();
                } else {
                    RtoRiskAssessmentRecord fallback = rtoRiskAssessmentService.assessAndPersist(merchantId, orderId);
                    rtoAssessmentId = fallback.getId();
                    effectiveScore = fallback.getRiskScore();
                    effectiveBand = fallback.getRiskBand();
                }
            } else {
                RtoRiskAssessmentRecord rtoRecord = rtoRiskAssessmentService.assessAndPersist(merchantId, orderId);
                rtoAssessmentId = rtoRecord.getId();
                effectiveScore = rtoRecord.getRiskScore();
                effectiveBand = rtoRecord.getRiskBand();
                nbieRec = interventionEngineService.evaluateInternal(
                        merchantId, orderId, actorUserId, resolvedActor, true, clientIp);
            }
        } catch (Exception ex) {
            log.warn("[post-call-intel] Fallback scoring for orderId={}: {}", orderId, ex.getMessage());
            RtoRiskAssessmentRecord fallback = rtoRiskAssessmentService.assessAndPersist(merchantId, orderId);
            rtoAssessmentId = fallback.getId();
            effectiveScore = fallback.getRiskScore();
            effectiveBand = fallback.getRiskBand();
        }

        session.setUpdatedRtoRiskScore(effectiveScore);
        session.setUpdatedRtoRiskBand(effectiveBand);

        if (overwriteSessionRecommendedAction) {
            RtoRiskAssessmentDto baseDto = legacyScoringService.assessOrder(order, session.getCustomer(), session);
            session.setRecommendedAction(baseDto.recommendedAction());
        }

        String primaryAction = (nbieRec != null && nbieRec.primaryRecommendation() != null
                && nbieRec.primaryRecommendation().type() != null)
                ? nbieRec.primaryRecommendation().type().name()
                : (nbieRec != null && nbieRec.evaluationStatus() != null
                        ? nbieRec.evaluationStatus().name()
                        : null);

        return new PostCallSyncResult(
                rtoAssessmentId,
                effectiveScore,
                effectiveBand,
                nbieRec != null ? nbieRec.recommendationId() : null,
                primaryAction);
    }
}
