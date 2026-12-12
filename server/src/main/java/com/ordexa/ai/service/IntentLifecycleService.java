package com.ordexa.ai.service;

import com.ordexa.ai.dto.AiDtos.AiIntentRecordDto;
import com.ordexa.ai.dto.AiDtos.DetectedIntentDto;
import com.ordexa.ai.dto.AiDtos.UpdateIntentLifecycleRequest;
import com.ordexa.ai.entity.AiDetectedIntent;
import com.ordexa.ai.repository.AiDetectedIntentRepository;
import com.ordexa.auth.entity.AuditLog;
import com.ordexa.auth.token.AuditLogRepository;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.exception.ResourceNotFoundException;
import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.IntentLifecycleStatus;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Dedicated Intent Lifecycle Management component.
 * Keeps communication intents strictly separate from authoritative order/customer mutations:
 * a detected cancellation or address-update intent NEVER executes an order cancellation
 * or overwrites a verified customer address automatically.
 */
@Service
public class IntentLifecycleService {

    private final AiDetectedIntentRepository intentRepository;
    private final AuditLogRepository auditLogRepository;

    public IntentLifecycleService(
            AiDetectedIntentRepository intentRepository,
            AuditLogRepository auditLogRepository) {
        this.intentRepository = intentRepository;
        this.auditLogRepository = auditLogRepository;
    }

    @Transactional
    public List<AiDetectedIntent> persistDetectedIntents(
            UUID merchantId,
            UUID analysisId,
            UUID conversationId,
            List<DetectedIntentDto> rawIntents) {

        List<AiDetectedIntent> saved = new ArrayList<>();
        if (rawIntents == null) return saved;

        Map<ConversationIntent, AiDetectedIntent> latestByType = new HashMap<>();

        for (DetectedIntentDto dto : rawIntents) {
            ConversationIntent type = parseIntentSafe(dto.type());
            IntentLifecycleStatus status = parseStatusSafe(dto.status(), type);
            BigDecimal conf = BigDecimal.valueOf(Math.max(0.0, Math.min(1.0, dto.confidence())))
                    .setScale(4, RoundingMode.HALF_UP);

            AiDetectedIntent entity = new AiDetectedIntent(
                    merchantId,
                    analysisId,
                    conversationId,
                    type,
                    status,
                    conf,
                    dto.requiresVerification(),
                    dto.evidence(),
                    dto.messageReferences());

            // If a prior active intent of the same type exists in this analysis, mark prior SUPERSEDED
            AiDetectedIntent previous = latestByType.get(type);
            if (previous != null && status != IntentLifecycleStatus.SUPERSEDED) {
                previous.setLifecycleStatus(IntentLifecycleStatus.SUPERSEDED);
                previous.setResolutionNote("Superseded by subsequent " + type.name() + " instruction");
                intentRepository.save(previous);
                entity.setSupersedesIntentId(previous.getId());
            }

            AiDetectedIntent persisted = intentRepository.save(entity);
            latestByType.put(type, persisted);
            saved.add(persisted);
        }
        return saved;
    }

    @Transactional
    public AiIntentRecordDto updateIntentLifecycle(
            UUID intentId,
            UpdateIntentLifecycleRequest request,
            String clientIp) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        if (request == null || request.lifecycleStatus() == null) {
            throw new OrdexaException("Target lifecycleStatus is required", ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }

        AiDetectedIntent intent = intentRepository.findByIdAndMerchantId(intentId, ctx.merchantId())
                .orElseThrow(() -> new ResourceNotFoundException("Detected intent not found"));

        IntentLifecycleStatus prev = intent.getLifecycleStatus();
        intent.setLifecycleStatus(request.lifecycleStatus());
        if (request.resolutionNote() != null && !request.resolutionNote().isBlank()) {
            intent.setResolutionNote(request.resolutionNote().trim());
        }
        AiDetectedIntent saved = intentRepository.save(intent);

        auditLogRepository.save(new AuditLog(
                ctx.merchantId(),
                ctx.userId(),
                "AI_INTENT_LIFECYCLE_UPDATED",
                "AI_DETECTED_INTENT",
                saved.getId().toString(),
                "Intent " + saved.getIntentType() + " transitioned " + prev + " -> " + saved.getLifecycleStatus(),
                clientIp));

        return toDto(saved);
    }

    @Transactional(readOnly = true)
    public List<AiIntentRecordDto> listConversationIntents(UUID conversationId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return intentRepository
                .findByMerchantIdAndConversationIdOrderByCreatedAtDesc(ctx.merchantId(), conversationId)
                .stream()
                .map(this::toDto)
                .toList();
    }

    public AiIntentRecordDto toDto(AiDetectedIntent e) {
        return new AiIntentRecordDto(
                e.getId(),
                e.getIntentType(),
                e.getLifecycleStatus(),
                e.getConfidence(),
                e.isRequiresVerification(),
                e.getEvidence(),
                e.getMessageReferences(),
                e.getSupersedesIntentId(),
                e.getResolutionNote(),
                e.getCreatedAt(),
                e.getUpdatedAt());
    }

    private ConversationIntent parseIntentSafe(String raw) {
        if (raw == null) return ConversationIntent.OTHER;
        try {
            return ConversationIntent.valueOf(raw.trim().toUpperCase());
        } catch (Exception ex) {
            return ConversationIntent.OTHER;
        }
    }

    private IntentLifecycleStatus parseStatusSafe(String raw, ConversationIntent intentType) {
        IntentLifecycleStatus parsed = IntentLifecycleStatus.DETECTED;
        if (raw != null) {
            try {
                parsed = IntentLifecycleStatus.valueOf(raw.trim().toUpperCase());
            } catch (Exception ignored) {
            }
        }
        // Safety guard: mutations/cancellations cannot start as VERIFIED before merchant review
        if (parsed == IntentLifecycleStatus.VERIFIED
                && (intentType == ConversationIntent.ADDRESS_UPDATE
                        || intentType == ConversationIntent.CANCELLATION_INTENT
                        || intentType == ConversationIntent.PAYMENT_CONFIRMATION)) {
            return IntentLifecycleStatus.MERCHANT_REVIEW_REQUIRED;
        }
        return parsed;
    }
}
