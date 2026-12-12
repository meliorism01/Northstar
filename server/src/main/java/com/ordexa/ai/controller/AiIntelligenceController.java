package com.ordexa.ai.controller;

import com.ordexa.ai.dto.AiDtos.AiAnalysisDetailDto;
import com.ordexa.ai.dto.AiDtos.AiHealthDto;
import com.ordexa.ai.dto.AiDtos.AiIntentRecordDto;
import com.ordexa.ai.dto.AiDtos.AnalyzeConversationRequest;
import com.ordexa.ai.dto.AiDtos.ReviewAiAnalysisRequest;
import com.ordexa.ai.dto.AiDtos.UpdateIntentLifecycleRequest;
import com.ordexa.ai.service.AiProcessingOrchestrator;
import com.ordexa.ai.service.IntentLifecycleService;
import com.ordexa.common.response.ApiResponse;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Clock;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/ai")
@Tag(name = "AI Conversation Intelligence", description = "Qwen3-VL conversation reconstruction, multi-intent classification, lifecycle tracking, and merchant review")
public class AiIntelligenceController {

    private final AiProcessingOrchestrator orchestrator;
    private final IntentLifecycleService intentLifecycleService;
    private final Clock clock;

    public AiIntelligenceController(
            AiProcessingOrchestrator orchestrator,
            IntentLifecycleService intentLifecycleService,
            Clock clock) {
        this.orchestrator = orchestrator;
        this.intentLifecycleService = intentLifecycleService;
        this.clock = clock;
    }

    @PostMapping("/conversations/{conversationId}/analyze")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Reconstruct conversation from OCR/text and run Qwen3-VL intent + structured order analysis")
    public ResponseEntity<ApiResponse<AiAnalysisDetailDto>> analyzeConversation(
            @PathVariable UUID conversationId,
            @RequestBody(required = false) AnalyzeConversationRequest request,
            HttpServletRequest req) {
        AiAnalysisDetailDto detail = orchestrator.analyzeConversation(conversationId, request, req.getRemoteAddr());
        HttpStatus status = detail.duplicateReused() ? HttpStatus.OK : HttpStatus.CREATED;
        return ResponseEntity.status(status).body(ApiResponse.success(detail, clock));
    }

    @GetMapping("/conversations/{conversationId}/analysis")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get the latest AI conversation analysis, reconstructed messages, intents, and validation report")
    public ResponseEntity<ApiResponse<AiAnalysisDetailDto>> getConversationAnalysis(
            @PathVariable UUID conversationId) {
        return ResponseEntity.ok(ApiResponse.success(orchestrator.getLatestConversationAnalysis(conversationId), clock));
    }

    @GetMapping("/conversations/{conversationId}/intents")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List detected customer intents and lifecycle states for a conversation")
    public ResponseEntity<ApiResponse<List<AiIntentRecordDto>>> getConversationIntents(
            @PathVariable UUID conversationId) {
        return ResponseEntity.ok(ApiResponse.success(intentLifecycleService.listConversationIntents(conversationId), clock));
    }

    @PatchMapping("/intents/{intentId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Update an individual detected intent lifecycle state (e.g., VERIFIED, REJECTED, SUPERSEDED)")
    public ResponseEntity<ApiResponse<AiIntentRecordDto>> updateIntentLifecycle(
            @PathVariable UUID intentId,
            @RequestBody UpdateIntentLifecycleRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                intentLifecycleService.updateIntentLifecycle(intentId, request, req.getRemoteAddr()),
                clock));
    }

    @PostMapping("/analyses/{analysisId}/review")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Approve, correct, reject, or flag an AI analysis for follow-up and optionally sync to OrderDraft")
    public ResponseEntity<ApiResponse<AiAnalysisDetailDto>> reviewAnalysis(
            @PathVariable UUID analysisId,
            @RequestBody ReviewAiAnalysisRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                orchestrator.reviewAnalysis(analysisId, request, req.getRemoteAddr()),
                clock));
    }

    @GetMapping("/health")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Check Qwen3-VL AI microservice health, quantization mode, and GPU VRAM telemetry")
    public ResponseEntity<ApiResponse<AiHealthDto>> getHealth() {
        return ResponseEntity.ok(ApiResponse.success(orchestrator.checkHealth(), clock));
    }
}
