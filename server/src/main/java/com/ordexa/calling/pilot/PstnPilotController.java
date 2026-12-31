package com.ordexa.calling.pilot;

import com.ordexa.calling.pilot.PstnPilotDtos.EmergencyShutdownRequest;
import com.ordexa.calling.pilot.PstnPilotDtos.PilotOutcomeEvaluationRequest;
import com.ordexa.calling.pilot.PstnPilotDtos.PilotReadinessDto;
import com.ordexa.calling.pilot.PstnPilotDtos.PilotSessionDto;
import com.ordexa.calling.pilot.PstnPilotDtos.StartPilotCallRequest;
import com.ordexa.calling.pilot.PstnPilotDtos.TerminatePilotSessionRequest;
import com.ordexa.common.response.ApiResponse;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.time.Clock;
import java.util.UUID;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@Profile("!prod")
@RequestMapping("/api/v1/dev/pstn-pilot")
@ConditionalOnProperty(prefix = "ordexa.calling.pstn-pilot", name = "enabled", havingValue = "true")
@Tag(name = "Controlled PSTN Pilot", description = "Developer-only single-destination controlled PSTN pilot coordinator")
public class PstnPilotController {

    private final PstnPilotService pilotService;
    private final Clock clock;

    public PstnPilotController(PstnPilotService pilotService, Clock clock) {
        this.pilotService = pilotService;
        this.clock = clock;
    }

    @GetMapping("/readiness")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Inspect Controlled PSTN Pilot readiness, allowlist status, budget guard, and isolation status")
    public ResponseEntity<ApiResponse<PilotReadinessDto>> getReadiness() {
        return ResponseEntity.ok(ApiResponse.success(
                "Controlled PSTN pilot readiness retrieved",
                pilotService.getReadiness(),
                clock));
    }

    @PostMapping("/sessions")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Admit one controlled synthetic PSTN pilot session to the single allowlisted developer phone")
    public ResponseEntity<ApiResponse<PilotSessionDto>> startPilotCall(
            @Valid @RequestBody StartPilotCallRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.success(
                "Controlled PSTN pilot session admitted",
                pilotService.admitPilotCall(request),
                clock));
    }

    @PostMapping("/sessions/{sessionId}/evaluate-outcome")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Evaluate a pilot session outcome through CallingIntentPolicy without mutating canonical orders")
    public ResponseEntity<ApiResponse<PilotSessionDto>> evaluatePilotOutcome(
            @PathVariable UUID sessionId,
            @Valid @RequestBody PilotOutcomeEvaluationRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                "Controlled PSTN pilot outcome evaluated",
                pilotService.evaluatePilotOutcome(sessionId, request),
                clock));
    }

    @PostMapping("/sessions/{sessionId}/terminate")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Manually terminate an active controlled PSTN pilot session with zero automatic redials")
    public ResponseEntity<ApiResponse<PilotSessionDto>> terminatePilotSession(
            @PathVariable UUID sessionId,
            @RequestBody(required = false) TerminatePilotSessionRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                "Controlled PSTN pilot session terminated manually",
                pilotService.terminatePilotSession(sessionId, request != null ? request.reason() : null),
                clock));
    }

    @PostMapping("/emergency-shutdown")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Immediately halt all controlled PSTN pilot dialing and abort active reservations")
    public ResponseEntity<ApiResponse<PilotReadinessDto>> triggerEmergencyShutdown(
            @RequestBody(required = false) EmergencyShutdownRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                "Controlled PSTN pilot emergency shutdown activated",
                pilotService.triggerEmergencyShutdown(request != null ? request.reason() : null),
                clock));
    }
}
