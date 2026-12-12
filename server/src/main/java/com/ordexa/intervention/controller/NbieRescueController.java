package com.ordexa.intervention.controller;

import com.ordexa.common.response.ApiResponse;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.intervention.dto.InterventionDtos.ActionDecisionRequest;
import com.ordexa.intervention.dto.InterventionDtos.ExecuteInterventionRequest;
import com.ordexa.intervention.dto.InterventionDtos.InterventionPolicyDto;
import com.ordexa.intervention.dto.InterventionDtos.QueueItemDto;
import com.ordexa.intervention.dto.InterventionDtos.RecommendationResponseDto;
import com.ordexa.intervention.dto.InterventionDtos.UpdateInterventionPolicyRequest;
import com.ordexa.intervention.entity.RescueEffectivenessRecord;
import com.ordexa.intervention.entity.WhatsAppRescueMessage;
import com.ordexa.intervention.model.InterventionPriority;
import com.ordexa.intervention.model.InterventionStatus;
import com.ordexa.intervention.model.InterventionType;
import com.ordexa.intervention.service.InterventionApprovalService;
import com.ordexa.intervention.service.InterventionEngineService;
import com.ordexa.intervention.service.InterventionExecutionCoordinator;
import com.ordexa.intervention.service.InterventionRecommendationService;
import com.ordexa.intervention.service.RescueAnalyticsService;
import com.ordexa.intervention.service.RescueAnalyticsService.RescueAnalyticsSummaryDto;
import com.ordexa.intervention.service.WhatsAppRescueService;
import com.ordexa.intervention.service.WhatsAppRescueService.SendWhatsAppRescueRequest;
import com.ordexa.intervention.service.WhatsAppRescueService.WhatsAppResponseRequest;
import com.ordexa.tenant.context.TenantContext;
import com.ordexa.tenant.context.TenantContextHolder;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.time.Clock;
import java.util.List;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/nbie")
@Tag(name = "Phase 5 NBIE Rescue Engine", description = "Intelligent RTO rescue recommendations, WhatsApp/calling workflows, policy, and closed-loop analytics")
public class NbieRescueController {

    private final InterventionEngineService engineService;
    private final InterventionRecommendationService recommendationService;
    private final InterventionApprovalService approvalService;
    private final InterventionExecutionCoordinator executionCoordinator;
    private final WhatsAppRescueService whatsAppRescueService;
    private final RescueAnalyticsService rescueAnalyticsService;
    private final Clock clock;

    public NbieRescueController(
            InterventionEngineService engineService,
            InterventionRecommendationService recommendationService,
            InterventionApprovalService approvalService,
            InterventionExecutionCoordinator executionCoordinator,
            WhatsAppRescueService whatsAppRescueService,
            RescueAnalyticsService rescueAnalyticsService,
            Clock clock) {
        this.engineService = engineService;
        this.recommendationService = recommendationService;
        this.approvalService = approvalService;
        this.executionCoordinator = executionCoordinator;
        this.whatsAppRescueService = whatsAppRescueService;
        this.rescueAnalyticsService = rescueAnalyticsService;
        this.clock = clock;
    }

    @PostMapping("/orders/{orderId}/recommend")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Generate explainable NBIE rescue recommendation for an order")
    public ResponseEntity<ApiResponse<RecommendationResponseDto>> recommend(
            @PathVariable UUID orderId,
            @RequestParam(defaultValue = "false") boolean forceRefresh,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                engineService.evaluateForActiveMerchant(orderId, forceRefresh, req.getRemoteAddr()),
                clock));
    }

    @GetMapping("/orders/{orderId}/recommendations")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List NBIE rescue recommendations for an order")
    public ResponseEntity<ApiResponse<List<RecommendationResponseDto>>> getOrderRecommendations(
            @PathVariable UUID orderId) {
        return ResponseEntity.ok(ApiResponse.success(
                recommendationService.getRecommendationsForOrder(orderId), clock));
    }

    @GetMapping("/interventions")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List merchant-scoped NBIE rescue intervention queue")
    public ResponseEntity<ApiResponse<PagedResponse<QueueItemDto>>> listInterventions(
            @RequestParam(required = false) InterventionStatus status,
            @RequestParam(required = false) InterventionType type,
            @RequestParam(required = false) InterventionPriority priority,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        return ResponseEntity.ok(ApiResponse.success(
                recommendationService.listQueue(null, null, status, type, priority, null, page, size, "evaluatedAt", "desc"),
                clock));
    }

    @PostMapping("/interventions/{id}/approve")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    public ResponseEntity<ApiResponse<Object>> approve(
            @PathVariable UUID id,
            @RequestBody(required = false) ActionDecisionRequest body,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                approvalService.approveAction(id, body != null ? body : new ActionDecisionRequest(null), req.getRemoteAddr()),
                clock));
    }

    @PostMapping("/interventions/{id}/reject")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    public ResponseEntity<ApiResponse<Object>> reject(
            @PathVariable UUID id,
            @RequestBody(required = false) ActionDecisionRequest body,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                approvalService.rejectAction(id, body != null ? body : new ActionDecisionRequest(null), req.getRemoteAddr()),
                clock));
    }

    @PostMapping("/interventions/{id}/cancel")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    public ResponseEntity<ApiResponse<Object>> cancel(
            @PathVariable UUID id,
            @RequestBody(required = false) ActionDecisionRequest body,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                approvalService.rejectAction(id, body != null ? body : new ActionDecisionRequest("Cancelled by merchant"), req.getRemoteAddr()),
                clock));
    }

    @PostMapping("/interventions/{id}/execute")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    public ResponseEntity<ApiResponse<Object>> execute(
            @PathVariable UUID id,
            @RequestBody(required = false) ExecuteInterventionRequest body,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                executionCoordinator.executeApprovedItem(id, body != null ? body : new ExecuteInterventionRequest(null, null), req.getRemoteAddr()),
                clock));
    }

    @PostMapping("/whatsapp/send")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Send sandbox WhatsApp rescue message (EN/HI/HINGLISH) respecting consent & DND")
    public ResponseEntity<ApiResponse<WhatsAppRescueMessage>> sendWhatsApp(
            @Valid @RequestBody SendWhatsAppRescueRequest request) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(
                whatsAppRescueService.sendRescueMessage(ctx.merchantId(), request), clock));
    }

    @PostMapping("/whatsapp/{messageId}/respond")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Record customer response to a WhatsApp rescue message")
    public ResponseEntity<ApiResponse<WhatsAppRescueMessage>> respondWhatsApp(
            @PathVariable UUID messageId,
            @RequestBody WhatsAppResponseRequest request) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(
                whatsAppRescueService.recordCustomerResponse(ctx.merchantId(), messageId, request), clock));
    }

    @GetMapping("/whatsapp/orders/{orderId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    public ResponseEntity<ApiResponse<List<WhatsAppRescueMessage>>> listOrderWhatsApp(
            @PathVariable UUID orderId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(
                whatsAppRescueService.listOrderMessages(ctx.merchantId(), orderId), clock));
    }

    @PostMapping("/outcomes/{orderId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Sync final order delivery outcome into rescue effectiveness attribution")
    public ResponseEntity<ApiResponse<RescueEffectivenessRecord>> syncOutcome(@PathVariable UUID orderId) {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(
                rescueAnalyticsService.recordFinalDeliveryOutcome(ctx.merchantId(), orderId).orElse(null),
                clock));
    }

    @GetMapping("/analytics")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get closed-loop rescue effectiveness analytics")
    public ResponseEntity<ApiResponse<RescueAnalyticsSummaryDto>> getAnalytics() {
        TenantContext ctx = TenantContextHolder.requireActiveWorkspace();
        return ResponseEntity.ok(ApiResponse.success(
                rescueAnalyticsService.getSummary(ctx.merchantId()), clock));
    }

    @GetMapping("/policies")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    public ResponseEntity<ApiResponse<InterventionPolicyDto>> getPolicies() {
        return ResponseEntity.ok(ApiResponse.success(recommendationService.getPolicy(), clock));
    }

    @PutMapping("/policies")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    public ResponseEntity<ApiResponse<InterventionPolicyDto>> updatePolicies(
            @Valid @RequestBody UpdateInterventionPolicyRequest request,
            HttpServletRequest req) {
        return ResponseEntity.ok(ApiResponse.success(
                recommendationService.updatePolicy(request, req.getRemoteAddr()), clock));
    }
}
