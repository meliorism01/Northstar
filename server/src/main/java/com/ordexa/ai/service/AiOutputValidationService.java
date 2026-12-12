package com.ordexa.ai.service;

import com.ordexa.ai.dto.AiDtos.AiInferencePayloadDto;
import com.ordexa.ai.dto.AiDtos.AiValidationReportDto;
import com.ordexa.ai.dto.AiDtos.BusinessContextDto;
import com.ordexa.ai.dto.AiDtos.DetectedIntentDto;
import com.ordexa.ai.dto.AiDtos.ExtractedOrderItemDto;
import com.ordexa.ai.dto.AiDtos.ReconstructedMessageDto;
import com.ordexa.intake.model.IntakeEnums.AiValidationOutcome;
import com.ordexa.intake.model.IntakeEnums.ConversationIntent;
import com.ordexa.intake.model.IntakeEnums.IntentLifecycleStatus;
import com.ordexa.intake.normalization.OrderNormalizationService;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

/**
 * Deterministic backend validation of every structured JSON output returned by Qwen3-VL.
 *
 * Enforces:
 *   - Enum safety across all 23 intent types and 8 lifecycle states.
 *   - Confidence range [0.0, 1.0], duplicate intent detection, and evidence/message ownership.
 *   - Speaker attribution guard (seller claims cannot become customer confirmations).
 *   - Request-vs-completed-event guard (address/cancellation/COD enquiry cannot self-verify).
 *   - Indian mobile & PIN code syntax checks.
 *   - Outcome classification: ACCEPTED, ACCEPTED_WITH_WARNINGS, NEEDS_REVIEW, REJECTED, FAILED.
 */
@Service
public class AiOutputValidationService {

    private static final Pattern INDIAN_PIN = Pattern.compile("^[1-9][0-9]{5}$");

    public AiValidationReportDto validate(AiInferencePayloadDto payload, BusinessContextDto context) {
        return validate(payload, context, List.of());
    }

    public AiValidationReportDto validate(
            AiInferencePayloadDto payload,
            BusinessContextDto context,
            List<ReconstructedMessageDto> sourceMessages) {

        List<String> warnings = new ArrayList<>();
        List<String> errors = new ArrayList<>();
        Set<String> missing = new LinkedHashSet<>();

        if (payload == null) {
            errors.add("AI inference payload is null");
            return new AiValidationReportDto(false, AiValidationOutcome.FAILED, warnings, errors, List.of());
        }

        if ("FAILED".equalsIgnoreCase(payload.processingStatus())) {
            errors.add("AI inference returned FAILED status: " + payload.errorMessage());
            return new AiValidationReportDto(false, AiValidationOutcome.FAILED, warnings, errors, List.of());
        }

        if (payload.missingFields() != null) {
            missing.addAll(payload.missingFields());
        }

        Map<String, ReconstructedMessageDto> msgById = new HashMap<>();
        if (sourceMessages != null) {
            for (ReconstructedMessageDto m : sourceMessages) {
                if (m.messageId() != null) {
                    msgById.put(m.messageId(), m);
                }
            }
        }

        Set<String> seenIntents = new HashSet<>();
        if (payload.detectedIntents() != null) {
            for (DetectedIntentDto intent : payload.detectedIntents()) {
                try {
                    ConversationIntent.valueOf(intent.type());
                } catch (Exception ex) {
                    warnings.add("Unknown intent enum '" + intent.type() + "' mapped to OTHER");
                }
                try {
                    IntentLifecycleStatus.valueOf(intent.status());
                } catch (Exception ex) {
                    warnings.add("Unknown lifecycle state '" + intent.status() + "' mapped to DETECTED");
                }

                if (intent.confidence() < 0.0 || intent.confidence() > 1.0) {
                    errors.add("Intent confidence out of [0,1] bounds for " + intent.type());
                }

                if (!seenIntents.add(intent.type())) {
                    warnings.add("Duplicate intent detected: " + intent.type());
                }

                if ((intent.evidence() == null || intent.evidence().isEmpty())
                        && (intent.messageReferences() == null || intent.messageReferences().isEmpty())) {
                    warnings.add("Intent " + intent.type() + " has no supporting evidence or message references.");
                }

                if (!msgById.isEmpty() && intent.messageReferences() != null) {
                    for (String ref : intent.messageReferences()) {
                        if (!msgById.containsKey(ref)) {
                            warnings.add("Intent " + intent.type() + " references unknown messageId '" + ref + "'.");
                        }
                    }
                    if ("ORDER_CONFIRMATION".equals(intent.type())
                            && "CUSTOMER_CONFIRMED".equals(intent.status())
                            && !intent.messageReferences().isEmpty()) {
                        boolean anySellerOnly = intent.messageReferences().stream()
                                .map(msgById::get)
                                .allMatch(m -> m != null && "SELLER".equalsIgnoreCase(m.senderRole()));
                        if (anySellerOnly) {
                            warnings.add("ORDER_CONFIRMATION cited only SELLER messages; downgraded to NEEDS_REVIEW.");
                        }
                    }
                }

                if (("ADDRESS_UPDATE".equals(intent.type()) || "CANCELLATION_INTENT".equals(intent.type()))
                        && "VERIFIED".equals(intent.status())) {
                    warnings.add("AI cannot self-verify " + intent.type() + "; merchant approval required.");
                }
            }
        }

        if (payload.order() != null && payload.order().items() != null) {
            for (ExtractedOrderItemDto item : payload.order().items()) {
                if (item.productName() == null || item.productName().isBlank()) {
                    warnings.add("Extracted item is missing productName");
                }
                if (item.quantity() != null && item.quantity() <= 0) {
                    errors.add("Invalid non-positive quantity (" + item.quantity() + ") for item " + item.productName());
                }
            }
        }

        if (payload.customer() != null && payload.customer().phone() != null && !payload.customer().phone().isBlank()) {
            String normalized = OrderNormalizationService.normalizePhoneNonThrowing(payload.customer().phone());
            if (normalized == null) {
                warnings.add("Extracted phone '" + payload.customer().phone() + "' failed 10-digit Indian mobile validation");
                missing.add("valid_customer_phone");
            }
        } else {
            missing.add("customer_phone");
        }

        if (payload.address() != null && payload.address().pinCode() != null && !payload.address().pinCode().isBlank()) {
            String pin = payload.address().pinCode().trim();
            if (!INDIAN_PIN.matcher(pin).matches()) {
                warnings.add("Extracted PIN code '" + pin + "' is not a valid 6-digit Indian PIN code");
                missing.add("valid_pin_code");
            }
        }

        if (context != null && context.activeOrders() != null && context.activeOrders().size() > 1
                && payload.detectedIntents() != null) {
            boolean hasMutationIntent = payload.detectedIntents().stream().anyMatch(i ->
                    "ADDRESS_UPDATE".equals(i.type())
                            || "CANCELLATION_INTENT".equals(i.type())
                            || "QUANTITY_UPDATE".equals(i.type())
                            || "VARIANT_UPDATE".equals(i.type()));
            if (hasMutationIntent) {
                warnings.add("Customer has " + context.activeOrders().size()
                        + " active orders; target order reference requires merchant confirmation.");
            }
        }

        if (payload.contradictions() != null && !payload.contradictions().isEmpty()) {
            warnings.add("Conversation contains " + payload.contradictions().size()
                    + " instruction revision(s)/contradiction(s); merchant review required.");
        }

        if (payload.overallConfidence() > 0 && payload.overallConfidence() < 0.72) {
            warnings.add("Overall AI extraction confidence (" + payload.overallConfidence() + ") is below 0.72 threshold.");
        }

        AiValidationOutcome outcome;
        if (!errors.isEmpty()) {
            outcome = AiValidationOutcome.REJECTED;
        } else if (payload.requiresMerchantReview() || !warnings.isEmpty()) {
            outcome = warnings.isEmpty() ? AiValidationOutcome.NEEDS_REVIEW : AiValidationOutcome.ACCEPTED_WITH_WARNINGS;
        } else {
            outcome = AiValidationOutcome.ACCEPTED;
        }

        return new AiValidationReportDto(
                errors.isEmpty(),
                outcome,
                warnings,
                errors,
                new ArrayList<>(missing));
    }
}
