from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field

ALLOWED_INTENTS = {
    "ORDER_INTENT",
    "PRODUCT_SELECTION",
    "QUANTITY_UPDATE",
    "VARIANT_UPDATE",
    "PRICE_ENQUIRY",
    "AVAILABILITY_ENQUIRY",
    "ADDRESS_UPDATE",
    "PHONE_NUMBER_UPDATE",
    "LANDMARK_CLARIFICATION",
    "CUSTOMER_DETAILS_UPDATE",
    "PAYMENT_PREFERENCE",
    "COD_ENQUIRY",
    "PAYMENT_CONFIRMATION",
    "PAYMENT_ISSUE",
    "ORDER_CONFIRMATION",
    "CANCELLATION_INTENT",
    "ORDER_STATUS_QUERY",
    "DELIVERY_ENQUIRY",
    "RETURN_REQUEST",
    "GREETING",
    "GENERAL_ENQUIRY",
    "COMPLAINT",
    "OTHER",
}

ALLOWED_LIFECYCLE_STATES = {
    "DETECTED",
    "IN_PROGRESS",
    "AWAITING_INFORMATION",
    "CUSTOMER_CONFIRMED",
    "MERCHANT_REVIEW_REQUIRED",
    "VERIFIED",
    "REJECTED",
    "SUPERSEDED",
}


class ReconstructedMessageInput(BaseModel):
    messageId: str
    sequence: int
    senderRole: str = "UNKNOWN"
    text: str
    timestampHint: Optional[str] = None
    ocrConfidence: Optional[float] = None
    screenshotId: Optional[str] = None
    ocrRegionSequences: List[int] = Field(default_factory=list)
    ambiguousSpeaker: bool = False
    unreadable: bool = False


class ActiveOrderContextItem(BaseModel):
    orderId: str
    orderNumber: str
    status: str
    paymentMethod: Optional[str] = None
    totalAmount: Optional[str] = None
    shippingAddressSummary: Optional[str] = None


class BusinessContextInput(BaseModel):
    matchedCustomerId: Optional[str] = None
    matchedCustomerName: Optional[str] = None
    existingVerifiedAddresses: List[str] = Field(default_factory=list)
    activeOrders: List[ActiveOrderContextItem] = Field(default_factory=list)
    merchantPolicies: Dict[str, Any] = Field(default_factory=dict)


class AiAnalyzeRequest(BaseModel):
    conversationId: str
    sourceType: str = "WHATSAPP_SCREENSHOT"
    conversationLabel: Optional[str] = None
    customerHintName: Optional[str] = None
    customerHintPhone: Optional[str] = None
    messages: List[ReconstructedMessageInput] = Field(default_factory=list)
    context: Optional[BusinessContextInput] = None
    screenshotImagesBase64: List[str] = Field(default_factory=list)


class DetectedIntentDto(BaseModel):
    type: str
    status: str = "DETECTED"
    confidence: float = 0.0
    evidence: List[str] = Field(default_factory=list)
    messageReferences: List[str] = Field(default_factory=list)
    requiresVerification: bool = True


class ExtractedOrderItemDto(BaseModel):
    productName: Optional[str] = None
    productId: Optional[str] = None
    quantity: Optional[int] = None
    size: Optional[str] = None
    colour: Optional[str] = None
    variant: Optional[str] = None
    specifications: Optional[str] = None
    unitPrice: Optional[str] = None
    confidence: float = 0.0


class ContradictionRecordDto(BaseModel):
    field: str
    earlierValue: Optional[str] = None
    latestValue: Optional[str] = None
    earlierMessageRef: Optional[str] = None
    latestMessageRef: Optional[str] = None
    resolution: str


class ExtractedOrderPayloadDto(BaseModel):
    items: List[ExtractedOrderItemDto] = Field(default_factory=list)
    paymentPreference: Optional[str] = None
    codOrPrepaid: Optional[str] = None
    paymentAmount: Optional[str] = None
    advancePaymentInfo: Optional[str] = None
    paymentConfirmationEvidence: Optional[str] = None
    orderIntent: Optional[str] = None
    orderConfirmation: Optional[str] = None
    modifications: List[str] = Field(default_factory=list)
    cancellationRequests: List[str] = Field(default_factory=list)
    customerInstructions: Optional[str] = None


class ExtractedCustomerDto(BaseModel):
    name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    customerIdentifiers: List[str] = Field(default_factory=list)
    confidence: float = 0.0


class ExtractedAddressDto(BaseModel):
    houseNumber: Optional[str] = None
    building: Optional[str] = None
    street: Optional[str] = None
    locality: Optional[str] = None
    landmark: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    pinCode: Optional[str] = None
    country: Optional[str] = None
    confidence: float = 0.0


class AiAnalyzeResponse(BaseModel):
    conversationId: str
    processingStatus: str
    modelId: str
    quantizationMode: str
    deviceUsed: str
    schemaVersion: str = "AI_ANALYSIS_V1"
    detectedIntents: List[DetectedIntentDto] = Field(default_factory=list)
    order: ExtractedOrderPayloadDto = Field(default_factory=ExtractedOrderPayloadDto)
    customer: ExtractedCustomerDto = Field(default_factory=ExtractedCustomerDto)
    address: ExtractedAddressDto = Field(default_factory=ExtractedAddressDto)
    fieldConfidence: Dict[str, float] = Field(default_factory=dict)
    missingFields: List[str] = Field(default_factory=list)
    ambiguities: List[str] = Field(default_factory=list)
    contradictions: List[ContradictionRecordDto] = Field(default_factory=list)
    requiresMerchantReview: bool = True
    overallConfidence: float = 0.0
    latencyMs: int = 0
    gpuMemoryAllocatedMb: float = 0.0
    ramUsageMb: float = 0.0
    errorCode: Optional[str] = None
    errorMessage: Optional[str] = None
    analyzedAt: str


class AiHealthResponse(BaseModel):
    status: str
    service: str
    version: str
    modelReady: bool
    modelId: str
    quantizationMode: str
    deviceUsed: str
    startupDurationMs: int
    gpuMemoryAllocatedMb: float = 0.0
