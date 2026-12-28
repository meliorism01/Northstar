package com.ordexa.calling.controller;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.cfg.CoercionAction;
import com.fasterxml.jackson.databind.cfg.CoercionInputShape;
import com.fasterxml.jackson.databind.type.LogicalType;
import com.ordexa.calling.config.CallingProperties;
import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextRequest;
import com.ordexa.calling.dto.RecipientContextDtos.RecipientContextResponse;
import com.ordexa.calling.integration.WebhookSignatureVerifier;
import com.ordexa.calling.lab.VoiceLabService;
import com.ordexa.calling.pilot.PstnPilotService;
import com.ordexa.calling.service.CallingWorkflowService;
import com.ordexa.common.exception.ErrorCode;
import com.ordexa.common.exception.OrdexaException;
import com.ordexa.common.response.ApiResponse;
import io.micrometer.core.instrument.MeterRegistry;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validator;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Authenticated webhook receiver for the AI Voice Service / telephony provider.
 * Verifies HMAC-SHA256 signatures over the exact raw request body before
 * deserializing or mutating any database state.
 */
@RestController
@RequestMapping("/api/v1/calling/webhooks")
@Tag(name = "Calling Webhooks", description = "HMAC-SHA256 authenticated voice provider callbacks")
public class CallingWebhookController {

    private final WebhookSignatureVerifier signatureVerifier;
    private final CallingWorkflowService callingService;
    private final ObjectMapper objectMapper;
    private final Validator validator;
    private final Clock clock;
    private final String evidenceSecret;
    private final VoiceLabService voiceLabService;
    private final PstnPilotService pstnPilotService;
    private final MeterRegistry meterRegistry;

    public CallingWebhookController(
            WebhookSignatureVerifier signatureVerifier,
            CallingWorkflowService callingService,
            ObjectMapper objectMapper,
            Validator validator,
            Clock clock,
            CallingProperties settings,
            String evidenceSecret) {
        this(signatureVerifier, callingService, objectMapper, validator, clock, settings, evidenceSecret,
                Optional.empty(), Optional.empty(), Optional.empty());
    }

    public CallingWebhookController(
            WebhookSignatureVerifier signatureVerifier,
            CallingWorkflowService callingService,
            ObjectMapper objectMapper,
            Validator validator,
            Clock clock,
            CallingProperties settings,
            String evidenceSecret,
            Optional<VoiceLabService> voiceLabService) {
        this(signatureVerifier, callingService, objectMapper, validator, clock, settings, evidenceSecret,
                voiceLabService, Optional.empty(), Optional.empty());
    }

    public CallingWebhookController(
            WebhookSignatureVerifier signatureVerifier,
            CallingWorkflowService callingService,
            ObjectMapper objectMapper,
            Validator validator,
            Clock clock,
            CallingProperties settings,
            String evidenceSecret,
            Optional<VoiceLabService> voiceLabService,
            Optional<PstnPilotService> pstnPilotService) {
        this(signatureVerifier, callingService, objectMapper, validator, clock, settings, evidenceSecret,
                voiceLabService, pstnPilotService, Optional.empty());
    }

    @Autowired
    public CallingWebhookController(
            WebhookSignatureVerifier signatureVerifier,
            CallingWorkflowService callingService,
            ObjectMapper objectMapper,
            Validator validator,
            Clock clock,
            CallingProperties settings,
            @Value("${ordexa.calling.evidence-secret:}") String evidenceSecret,
            Optional<VoiceLabService> voiceLabService,
            Optional<PstnPilotService> pstnPilotService,
            Optional<MeterRegistry> meterRegistry) {
        this.voiceLabService = voiceLabService.orElse(null);
        this.pstnPilotService = pstnPilotService.orElse(null);
        this.meterRegistry = meterRegistry.orElse(null);
        String webhookSecret = settings.webhookSecret();
        this.evidenceSecret = evidenceSecret != null && !evidenceSecret.isBlank()
                && evidenceSecret.length() >= 32 && !evidenceSecret.startsWith("northstar-dev-")
                && webhookSecret != null && !evidenceSecret.equals(webhookSecret)
                && webhookSecret.length() >= 32 && !webhookSecret.startsWith("northstar-dev-")
                ? evidenceSecret : null;
        this.signatureVerifier = signatureVerifier;
        this.callingService = callingService;
        this.objectMapper = objectMapper.copy()
                .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION)
                .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS, DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
                        DeserializationFeature.FAIL_ON_NUMBERS_FOR_ENUMS)
                .disable(DeserializationFeature.ACCEPT_FLOAT_AS_INT);
        for (var type : List.of(LogicalType.Integer, LogicalType.Float, LogicalType.Boolean)) {
            this.objectMapper.coercionConfigFor(type).setCoercion(CoercionInputShape.String, CoercionAction.Fail);
        }
        for (var shape : List.of(CoercionInputShape.Integer, CoercionInputShape.Float, CoercionInputShape.Boolean)) {
            this.objectMapper.coercionConfigFor(LogicalType.Textual).setCoercion(shape, CoercionAction.Fail);
        }
        this.objectMapper.coercionConfigFor(LogicalType.Boolean)
                .setCoercion(CoercionInputShape.Integer, CoercionAction.Fail);
        this.validator = validator;
        this.clock = clock;
    }

    @PostMapping("/provider")
    @Operation(summary = "Receive signed call outcome & transcript webhook from the AI Voice Service")
    public ResponseEntity<ApiResponse<OutcomeDecision>> receiveProviderWebhook(
            @RequestHeader(value = "X-Northstar-Timestamp", required = false) String timestampHeader,
            @RequestHeader(value = "X-Northstar-Signature", required = false) String signatureHeader,
            @RequestHeader(value = "X-Northstar-Evidence-Signature", required = false) String evidenceSignature,
            @RequestBody(required = false) String rawBody) {

        if (!signatureVerifier.verify(timestampHeader, signatureHeader, rawBody)) {
            countMetric("calling.webhooks.signature_invalid", "endpoint", "provider");
            throw new OrdexaException(
                    "Invalid or expired webhook signature",
                    ErrorCode.WEBHOOK_SIGNATURE_INVALID,
                    HttpStatus.UNAUTHORIZED);
        }

        OutcomeProposal payload;
        try {
            if (rawBody == null || rawBody.length() > 65536) throw new IllegalArgumentException();
            payload = java.util.Objects.requireNonNull(objectMapper.readValue(rawBody, OutcomeProposal.class));
        } catch (Exception ex) {
            throw new OrdexaException(
                    "Malformed webhook JSON payload",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }

        Set<ConstraintViolation<OutcomeProposal>> violations = validator.validate(payload);
        if (!violations.isEmpty()) {
            String msg = violations.stream()
                    .map(v -> v.getPropertyPath() + ": " + v.getMessage())
                    .collect(Collectors.joining("; "));
            throw new OrdexaException(msg, ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }

        boolean attested = evidenceSecret != null && evidenceSignature != null && MessageDigest.isEqual(
                WebhookSignatureVerifier.computeSignatureWithSecret(evidenceSecret, Long.parseLong(timestampHeader.trim()), rawBody)
                        .getBytes(StandardCharsets.UTF_8), evidenceSignature.getBytes(StandardCharsets.UTF_8));
        String fingerprint = signatureVerifier.computeSignature(0, (attested ? "attested:" : "unattested:") + rawBody);
        OutcomeDecision result;
        if (voiceLabService != null && voiceLabService.isLabRoom(payload.roomName())) {
            result = voiceLabService.handleLabOutcomeProposal(payload, attested, fingerprint);
        } else if (payload.roomName() != null && payload.roomName().startsWith("northstar-pilot-")) {
            result = pstnPilotService != null
                    ? pstnPilotService.handlePilotOutcomeProposal(payload, attested, fingerprint)
                    : OutcomeDecision.of(payload, OutcomeDecision.Category.REJECTED, OutcomeDecision.Reason.BINDING_MISMATCH);
        } else {
            result = callingService.processProviderWebhook(payload, attested, fingerprint);
        }
        if (result != null) {
            countMetric("calling.webhooks.outcomes",
                    "decision", result.decision() != null ? result.decision().name() : "UNKNOWN",
                    "reason", result.reason() != null ? result.reason().name() : "UNKNOWN");
            if (Boolean.TRUE.equals(payload.customerOptOut())) {
                countMetric("calling.outcomes.opt_out", "scope", "REQUESTED");
            }
        }
        if (result != null && result.decision() == OutcomeDecision.Category.PENDING_DISPATCH) {
            return ResponseEntity.accepted().body(ApiResponse.success("Retry identical event", result, clock));
        }
        return ResponseEntity.ok(ApiResponse.success("Webhook processed", result, clock));
    }

    private void countMetric(String name, String... tags) {
        if (meterRegistry != null) {
            meterRegistry.counter(name, tags).increment();
        }
    }

    @PostMapping("/context")
    @Operation(summary = "Verify attested recipient dialogue and retrieve sanitized post-verification order context")
    public ResponseEntity<ApiResponse<RecipientContextResponse>> verifyRecipientContext(
            @RequestHeader(value = "X-Northstar-Timestamp", required = false) String timestampHeader,
            @RequestHeader(value = "X-Northstar-Signature", required = false) String signatureHeader,
            @RequestHeader(value = "X-Northstar-Evidence-Signature", required = false) String evidenceSignature,
            @RequestBody(required = false) String rawBody) {

        if (!signatureVerifier.verify(timestampHeader, signatureHeader, rawBody)) {
            countMetric("calling.webhooks.signature_invalid", "endpoint", "provider");
            throw new OrdexaException(
                    "Invalid or expired webhook signature",
                    ErrorCode.WEBHOOK_SIGNATURE_INVALID,
                    HttpStatus.UNAUTHORIZED);
        }

        RecipientContextRequest payload;
        try {
            if (rawBody == null || rawBody.length() > 16384) throw new IllegalArgumentException();
            payload = java.util.Objects.requireNonNull(objectMapper.readValue(rawBody, RecipientContextRequest.class));
        } catch (Exception ex) {
            throw new OrdexaException(
                    "Malformed context request payload",
                    ErrorCode.VALIDATION_ERROR,
                    HttpStatus.BAD_REQUEST);
        }

        Set<ConstraintViolation<RecipientContextRequest>> violations = validator.validate(payload);
        if (!violations.isEmpty()) {
            String msg = violations.stream()
                    .map(v -> v.getPropertyPath() + ": " + v.getMessage())
                    .collect(Collectors.joining("; "));
            throw new OrdexaException(msg, ErrorCode.VALIDATION_ERROR, HttpStatus.BAD_REQUEST);
        }

        boolean attested = evidenceSecret != null && evidenceSignature != null && MessageDigest.isEqual(
                WebhookSignatureVerifier.computeSignatureWithSecret(
                        evidenceSecret, Long.parseLong(timestampHeader.trim()), rawBody).getBytes(StandardCharsets.UTF_8),
                evidenceSignature.getBytes(StandardCharsets.UTF_8));
        RecipientContextResponse response;
        if (voiceLabService != null && voiceLabService.isLabRoom(payload.roomName())) {
            response = voiceLabService.handleLabRecipientContext(payload, attested);
        } else if (payload.roomName() != null && payload.roomName().startsWith("northstar-pilot-")) {
            response = pstnPilotService != null
                    ? pstnPilotService.handlePilotRecipientContext(payload, attested)
                    : RecipientContextResponse.denied(payload.requestId(), OutcomeDecision.Reason.BINDING_MISMATCH);
        } else {
            response = callingService.verifyRecipientAndLoadOrderContext(payload, attested);
        }
        return ResponseEntity.ok(ApiResponse.success("Recipient verification evaluated", response, clock));
    }
}
