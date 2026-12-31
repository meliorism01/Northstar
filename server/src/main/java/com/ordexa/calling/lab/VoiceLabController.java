package com.ordexa.calling.lab;

import com.ordexa.calling.lab.VoiceLabDtos.LabSessionStatusDto;
import com.ordexa.calling.lab.VoiceLabDtos.OfflineTurnRequest;
import com.ordexa.calling.lab.VoiceLabDtos.StartLabSessionRequest;
import com.ordexa.calling.lab.VoiceLabDtos.StartLabSessionResponse;
import com.ordexa.calling.lab.VoiceLabDtos.TtsDiagnosticRequest;
import com.ordexa.calling.lab.VoiceLabDtos.VoiceLabEnvironmentDto;
import com.ordexa.common.response.ApiResponse;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.time.Clock;
import java.util.Map;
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
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@Profile("!prod")
@RequestMapping("/api/v1/dev/voice-lab")
@ConditionalOnProperty(prefix = "ordexa.calling.voice-lab", name = "enabled", havingValue = "true")
@Tag(name = "Developer Voice Lab", description = "Isolated development-only WebRTC & conversational laboratory")
public class VoiceLabController {

    private final VoiceLabService voiceLabService;
    private final Clock clock;

    public VoiceLabController(VoiceLabService voiceLabService, Clock clock) {
        this.voiceLabService = voiceLabService;
        this.clock = clock;
    }

    @GetMapping("/status")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Inspect isolated Voice Lab readiness, provider matrix, budget guard, and active session")
    public ResponseEntity<ApiResponse<VoiceLabEnvironmentDto>> getStatus() {
        return ResponseEntity.ok(ApiResponse.success(
                "Voice Lab status retrieved",
                voiceLabService.getEnvironmentStatus(),
                clock));
    }

    @PostMapping("/sessions")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Start an isolated synthetic Voice Lab session (single-session lease enforced)")
    public ResponseEntity<ApiResponse<StartLabSessionResponse>> startSession(
            @Valid @RequestBody StartLabSessionRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(ApiResponse.success(
                "Voice Lab session initialized",
                voiceLabService.startSession(request),
                clock));
    }

    @GetMapping("/sessions/{sessionId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Retrieve synthetic Voice Lab session status and backend authorization result")
    public ResponseEntity<ApiResponse<LabSessionStatusDto>> getSession(@PathVariable UUID sessionId) {
        return ResponseEntity.ok(ApiResponse.success(
                "Voice Lab session status retrieved",
                voiceLabService.getSessionStatus(sessionId),
                clock));
    }

    @PostMapping("/sessions/{sessionId}/offline-turn")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Advance an OFFLINE_DETERMINISTIC Voice Lab session using the production intent policy")
    public ResponseEntity<ApiResponse<LabSessionStatusDto>> submitOfflineTurn(
            @PathVariable UUID sessionId,
            @Valid @RequestBody OfflineTurnRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                "Offline deterministic turn evaluated",
                voiceLabService.submitOfflineTurn(sessionId, request),
                clock));
    }

    @PostMapping("/sessions/{sessionId}/stop")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Stop and clean up an isolated Voice Lab session and delete its room")
    public ResponseEntity<ApiResponse<Map<String, Object>>> stopSession(@PathVariable UUID sessionId) {
        return ResponseEntity.ok(ApiResponse.success(
                "Voice Lab session stopped and cleaned up",
                voiceLabService.stopSession(sessionId),
                clock));
    }

    @PostMapping("/tts-diagnostic")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Execute isolated Stage B/C TTS audio synthesis diagnostic with explicit cost authorization")
    public ResponseEntity<ApiResponse<Map<String, Object>>> runTtsDiagnostic(
            @Valid @RequestBody TtsDiagnosticRequest request) {
        return ResponseEntity.ok(ApiResponse.success(
                "Voice Lab TTS diagnostic completed",
                voiceLabService.runTtsDiagnostic(request),
                clock));
    }

    @GetMapping("/telephony-preflight")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Execute read-only LiveKit Cloud + Vobiz outbound SIP preflight check (zero calls, zero secrets)")
    public ResponseEntity<ApiResponse<Map<String, Object>>> getTelephonyPreflight(
            @RequestParam(name = "liveCloud", defaultValue = "false") boolean liveCloud) {
        return ResponseEntity.ok(ApiResponse.success(
                "Read-only telephony preflight completed",
                voiceLabService.runTelephonyPreflight(liveCloud),
                clock));
    }
}
