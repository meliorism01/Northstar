package com.ordexa.calling.controller;

import com.ordexa.calling.dto.CallBusinessActionDtos.ApproveAddressChangeActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.ApproveCancellationActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.ApproveOptOutActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.AssignEscalationActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.CallBusinessActionDto;
import com.ordexa.calling.dto.CallBusinessActionDtos.CallBusinessActionSummaryDto;
import com.ordexa.calling.dto.CallBusinessActionDtos.CustomerContactEligibilityDto;
import com.ordexa.calling.dto.CallBusinessActionDtos.RejectBusinessActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.ResolveEscalationActionRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.RestoreCustomerContactRequest;
import com.ordexa.calling.dto.CallBusinessActionDtos.ScheduleCallbackActionRequest;
import com.ordexa.calling.dto.CallingDtos.CallQueueItemDto;
import com.ordexa.calling.dto.CallingDtos.CallSessionDetailDto;
import com.ordexa.calling.dto.CallingDtos.CallSimulationResultDto;
import com.ordexa.calling.dto.CallingDtos.CallingConfigurationDto;
import com.ordexa.calling.dto.CallingDtos.CallingOverviewDto;
import com.ordexa.calling.dto.CallingDtos.ManualCallActionRequest;
import com.ordexa.calling.dto.CallingDtos.SimulateCallOutcomeRequest;
import com.ordexa.calling.dto.CallingDtos.SyncEligibleOrdersResponse;
import com.ordexa.calling.dto.CallingDtos.UpdateCallingConfigurationRequest;
import com.ordexa.calling.entity.CallBusinessActionStatus;
import com.ordexa.calling.entity.CallBusinessActionType;
import com.ordexa.calling.entity.CallOutcome;
import com.ordexa.calling.entity.CallSessionStatus;
import com.ordexa.calling.service.CallingBusinessActionService;
import com.ordexa.calling.service.CallingWorkflowService;
import com.ordexa.calling.service.CallingSimulatorService;
import com.ordexa.common.response.ApiResponse;
import com.ordexa.common.response.PagedResponse;
import com.ordexa.risk.RtoRiskAssessmentDto;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.springframework.format.annotation.DateTimeFormat;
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
@RequestMapping("/api/v1/calling")
@Tag(name = "Calling Intelligence", description = "Merchant-scoped AI COD Calling Queue, Transcripts, Controls, and RTO Risk Integration")
public class CallingController {

    private final CallingWorkflowService callingService;
    private final CallingBusinessActionService businessActionService;
    private final CallingSimulatorService simulator;
    private final Clock clock;

    public CallingController(
            CallingWorkflowService callingService,
            CallingBusinessActionService businessActionService,
            CallingSimulatorService simulator,
            Clock clock) {
        this.callingService = callingService;
        this.businessActionService = businessActionService;
        this.simulator = simulator;
        this.clock = clock;
    }

    @GetMapping("/overview")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get merchant-scoped AI COD calling overview KPIs")
    public ResponseEntity<ApiResponse<CallingOverviewDto>> getOverview() {
        return ResponseEntity.ok(ApiResponse.success(
                "Calling intelligence overview retrieved",
                callingService.getOverview(),
                clock));
    }

    @GetMapping("/sessions")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List COD calling queue with filtering by outcome, status, RTO risk band, date, and search")
    public ResponseEntity<ApiResponse<PagedResponse<CallQueueItemDto>>> listSessions(
            @RequestParam(required = false) String search,
            @RequestParam(required = false) CallSessionStatus status,
            @RequestParam(required = false) CallOutcome outcome,
            @RequestParam(required = false) String riskBand,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) OffsetDateTime fromDate,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) OffsetDateTime toDate,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(defaultValue = "createdAt") String sortBy,
            @RequestParam(defaultValue = "desc") String sortDir) {
        PagedResponse<CallQueueItemDto> result = callingService.listQueue(
                search, status, outcome, riskBand, fromDate, toDate, page, size, sortBy, sortDir);
        return ResponseEntity.ok(ApiResponse.success("Calling queue retrieved", result, clock));
    }

    @GetMapping("/sessions/{sessionId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get full call session details including attempts, transcript turns, timeline, and 4-pillar RTO assessment")
    public ResponseEntity<ApiResponse<CallSessionDetailDto>> getSessionDetail(@PathVariable UUID sessionId) {
        return ResponseEntity.ok(ApiResponse.success(
                "Call session details retrieved",
                callingService.getSessionDetail(sessionId),
                clock));
    }

    @PostMapping("/sessions/{sessionId}/retry")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Manually initiate or retry an eligible COD verification call")
    public ResponseEntity<ApiResponse<CallSessionDetailDto>> retrySession(
            @PathVariable UUID sessionId,
            @RequestBody(required = false) ManualCallActionRequest request,
            HttpServletRequest servletRequest) {
        CallSessionDetailDto updated = callingService.manualRetryOrDispatch(
                sessionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Dispatch eligibility evaluated", updated, clock));
    }

    @PostMapping("/sessions/{sessionId}/stop")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Stop all future automated calls for this session (and optionally opt out customer)")
    public ResponseEntity<ApiResponse<CallSessionDetailDto>> stopSession(
            @PathVariable UUID sessionId,
            @RequestBody(required = false) ManualCallActionRequest request,
            HttpServletRequest servletRequest) {
        CallSessionDetailDto updated = callingService.stopFurtherCalls(
                sessionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Future calls stopped", updated, clock));
    }

    @PostMapping("/sessions/{sessionId}/escalate")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Escalate COD verification session to a human operations specialist")
    public ResponseEntity<ApiResponse<CallSessionDetailDto>> escalateSession(
            @PathVariable UUID sessionId,
            @RequestBody(required = false) ManualCallActionRequest request,
            HttpServletRequest servletRequest) {
        CallSessionDetailDto updated = callingService.escalateToHuman(
                sessionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Call session escalated to human specialist", updated, clock));
    }

    @PostMapping("/sessions/{sessionId}/simulate-outcome")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Preview a sandbox conversational outcome without dispatch or business writes")
    public ResponseEntity<ApiResponse<CallSimulationResultDto>> simulateOutcome(
            @PathVariable UUID sessionId,
            @Valid @RequestBody SimulateCallOutcomeRequest request) {
        return ResponseEntity.ok(ApiResponse.success("Sandbox preview created",
                simulator.preview(sessionId, request), clock));
    }

    @PostMapping("/sync-eligible-orders")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Idempotently enroll any existing CREATED COD orders in the workspace into the calling queue")
    public ResponseEntity<ApiResponse<SyncEligibleOrdersResponse>> syncEligibleOrders(
            @RequestParam(defaultValue = "true") boolean dispatchImmediate) {
        SyncEligibleOrdersResponse res = callingService.syncEligibleCodOrdersForActiveMerchant(dispatchImmediate);
        return ResponseEntity.ok(ApiResponse.success("Eligible COD orders synchronized", res, clock));
    }

    @GetMapping("/orders/{orderId}/rto-assessment")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Evaluate 4-pillar RTO risk breakdown (behavioural, order, call outcome, historical confirmation)")
    public ResponseEntity<ApiResponse<RtoRiskAssessmentDto>> getOrderRtoAssessment(@PathVariable UUID orderId) {
        return ResponseEntity.ok(ApiResponse.success(
                "RTO risk assessment computed",
                callingService.getOrderRtoAssessment(orderId),
                clock));
    }

    @GetMapping("/configuration")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get merchant-scoped AI calling configuration")
    public ResponseEntity<ApiResponse<CallingConfigurationDto>> getConfiguration() {
        return ResponseEntity.ok(ApiResponse.success(
                "Calling configuration retrieved",
                callingService.getConfiguration(),
                clock));
    }

    @PutMapping("/configuration")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Update merchant-scoped AI calling configuration (ADMIN or OWNER)")
    public ResponseEntity<ApiResponse<CallingConfigurationDto>> updateConfiguration(
            @Valid @RequestBody UpdateCallingConfigurationRequest request,
            HttpServletRequest servletRequest) {
        CallingConfigurationDto updated = callingService.updateConfiguration(
                request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Calling configuration updated", updated, clock));
    }

    // ── Phase 3D: Durable Business Action Queue & Operator Execution ─────────

    @GetMapping("/actions/summary")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get merchant-scoped calling business action queue summary KPIs")
    public ResponseEntity<ApiResponse<CallBusinessActionSummaryDto>> getBusinessActionSummary() {
        return ResponseEntity.ok(ApiResponse.success(
                "Calling business action summary retrieved",
                businessActionService.getSummary(),
                clock));
    }

    @GetMapping("/actions")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "List merchant-scoped calling business actions (callbacks, cancellations, address reviews, opt-outs, escalations)")
    public ResponseEntity<ApiResponse<PagedResponse<CallBusinessActionDto>>> listBusinessActions(
            @RequestParam(required = false) CallBusinessActionType actionType,
            @RequestParam(required = false) CallBusinessActionStatus status,
            @RequestParam(required = false) String search,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        return ResponseEntity.ok(ApiResponse.success(
                "Calling business actions retrieved",
                businessActionService.listActions(actionType, status, search, page, size),
                clock));
    }

    @GetMapping("/actions/{actionId}")
    @PreAuthorize("@tenantAuth.hasMinimumRole('VIEWER')")
    @Operation(summary = "Get calling business action detail")
    public ResponseEntity<ApiResponse<CallBusinessActionDto>> getBusinessAction(@PathVariable UUID actionId) {
        return ResponseEntity.ok(ApiResponse.success(
                "Calling business action retrieved",
                businessActionService.getActionDetail(actionId),
                clock));
    }

    @PostMapping("/actions/{actionId}/schedule-callback")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Schedule a callback within merchant quiet-hours window and bounded session attempts")
    public ResponseEntity<ApiResponse<CallBusinessActionDto>> scheduleCallback(
            @PathVariable UUID actionId,
            @Valid @RequestBody(required = false) ScheduleCallbackActionRequest request,
            HttpServletRequest servletRequest) {
        CallBusinessActionDto updated = businessActionService.scheduleCallback(
                actionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Callback scheduled", updated, clock));
    }

    @PostMapping("/actions/{actionId}/approve-cancellation")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Approve customer cancellation or delivery-dispute proposal with optimistic order version check")
    public ResponseEntity<ApiResponse<CallBusinessActionDto>> approveCancellation(
            @PathVariable UUID actionId,
            @Valid @RequestBody ApproveCancellationActionRequest request,
            HttpServletRequest servletRequest) {
        CallBusinessActionDto updated = businessActionService.approveCancellation(
                actionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Order cancellation approved", updated, clock));
    }

    @PostMapping("/actions/{actionId}/approve-address")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Approve verified shipping address update with PIN validation and optimistic order version check")
    public ResponseEntity<ApiResponse<CallBusinessActionDto>> approveAddressChange(
            @PathVariable UUID actionId,
            @Valid @RequestBody ApproveAddressChangeActionRequest request,
            HttpServletRequest servletRequest) {
        CallBusinessActionDto updated = businessActionService.approveAddressChange(
                actionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Shipping address update approved", updated, clock));
    }

    @PostMapping("/actions/{actionId}/approve-opt-out")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Enforce workspace-wide customer Do-Not-Call opt-out across calling, NBIE, and WhatsApp")
    public ResponseEntity<ApiResponse<CallBusinessActionDto>> approveOptOut(
            @PathVariable UUID actionId,
            @Valid @RequestBody(required = false) ApproveOptOutActionRequest request,
            HttpServletRequest servletRequest) {
        CallBusinessActionDto updated = businessActionService.approveOptOut(
                actionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Customer Do-Not-Call opt-out enforced", updated, clock));
    }

    @PostMapping("/actions/{actionId}/assign")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Claim or assign human specialist ownership on a calling business action")
    public ResponseEntity<ApiResponse<CallBusinessActionDto>> assignEscalation(
            @PathVariable UUID actionId,
            @Valid @RequestBody(required = false) AssignEscalationActionRequest request,
            HttpServletRequest servletRequest) {
        CallBusinessActionDto updated = businessActionService.assignEscalation(
                actionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Business action assigned", updated, clock));
    }

    @PostMapping("/actions/{actionId}/resolve-escalation")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Resolve human specialist escalation with verified customer outcome")
    public ResponseEntity<ApiResponse<CallBusinessActionDto>> resolveEscalation(
            @PathVariable UUID actionId,
            @Valid @RequestBody ResolveEscalationActionRequest request,
            HttpServletRequest servletRequest) {
        CallBusinessActionDto updated = businessActionService.resolveEscalation(
                actionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Escalation resolved", updated, clock));
    }

    @PostMapping("/actions/{actionId}/reject")
    @PreAuthorize("@tenantAuth.hasMinimumRole('OPERATOR')")
    @Operation(summary = "Reject calling business action proposal without mutating canonical order or customer DNC state")
    public ResponseEntity<ApiResponse<CallBusinessActionDto>> rejectBusinessAction(
            @PathVariable UUID actionId,
            @Valid @RequestBody RejectBusinessActionRequest request,
            HttpServletRequest servletRequest) {
        CallBusinessActionDto updated = businessActionService.rejectAction(
                actionId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Business action proposal rejected", updated, clock));
    }

    @PostMapping("/customers/{customerId}/restore-contact-eligibility")
    @PreAuthorize("@tenantAuth.hasMinimumRole('ADMIN')")
    @Operation(summary = "Restore automated voice contact eligibility for a customer (ADMIN or OWNER with mandatory audit reason)")
    public ResponseEntity<ApiResponse<CustomerContactEligibilityDto>> restoreCustomerContactEligibility(
            @PathVariable UUID customerId,
            @Valid @RequestBody RestoreCustomerContactRequest request,
            HttpServletRequest servletRequest) {
        CustomerContactEligibilityDto restored = businessActionService.restoreCustomerContactEligibility(
                customerId, request, servletRequest.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success("Customer automated contact eligibility restored", restored, clock));
    }
}
