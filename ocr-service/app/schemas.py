from typing import List, Optional
from pydantic import BaseModel, Field


class BoundingBox(BaseModel):
    x: int
    y: int
    width: int
    height: int


class ExtractedTextRegion(BaseModel):
    text: str
    confidence: float
    detectionConfidence: Optional[float] = None
    recognitionConfidence: float
    boundingBox: BoundingBox
    sequence: int
    regionType: str = "TEXT_LINE"
    probableRole: str = "UNKNOWN"
    timestampHint: Optional[str] = None
    uncertain: bool = False


class ImageQualityReport(BaseModel):
    width: int
    height: int
    blurScore: float
    contrastScore: float
    meanBrightness: float
    isBlank: bool = False
    isBlurry: bool = False
    isLowResolution: bool = False
    warnings: List[str] = Field(default_factory=list)


class OcrExtractionResponse(BaseModel):
    documentId: str
    sourceType: str = "WHATSAPP_SCREENSHOT"
    processingStatus: str
    language: str
    modelVersion: str
    deviceUsed: str
    imageWidth: int
    imageHeight: int
    extractedText: List[ExtractedTextRegion] = Field(default_factory=list)
    fullText: str = ""
    overallConfidence: float = 0.0
    requiresReview: bool = False
    processingTimeMs: int = 0
    preprocessingApplied: bool = False
    qualityReport: Optional[ImageQualityReport] = None
    errorCode: Optional[str] = None
    errorMessage: Optional[str] = None
    extractedAt: str


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    modelReady: bool
    modelVersion: str
    deviceUsed: str
    preprocessingEnabled: bool
    activeConcurrencyLimit: int
    startupDurationMs: int
