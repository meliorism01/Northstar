import json
import os
from pathlib import Path
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient

from app.config import AiServiceSettings
from app.engine import PersistentQwenAiEngine
from app.main import app
from app.prompt_builder import SYSTEM_PROMPT, build_user_prompt, extract_and_sanitize_json
from app.schemas import AiAnalyzeRequest, BusinessContextInput, ReconstructedMessageInput


EVALUATION_CASES: List[Dict[str, Any]] = [
    {
        "id": "EN-01-quantity-and-address-mod",
        "language": "en",
        "messages": [
            {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "I want two black shirts."},
            {"messageId": "MSG-002", "sequence": 2, "senderRole": "SELLER", "text": "Which size?"},
            {"messageId": "MSG-003", "sequence": 3, "senderRole": "CUSTOMER", "text": "XL."},
            {"messageId": "MSG-004", "sequence": 4, "senderRole": "SELLER", "text": "COD available."},
            {"messageId": "MSG-005", "sequence": 5, "senderRole": "CUSTOMER", "text": "Yes, confirm my order."},
            {"messageId": "MSG-006", "sequence": 6, "senderRole": "CUSTOMER", "text": "Actually, make it three."},
            {"messageId": "MSG-007", "sequence": 7, "senderRole": "CUSTOMER", "text": "Change my address to Sector 62, Noida 201301."},
        ],
        "expected": {
            "intents": {"ORDER_INTENT", "QUANTITY_UPDATE", "PAYMENT_PREFERENCE", "ORDER_CONFIRMATION", "ADDRESS_UPDATE"},
            "productName": "shirt",
            "quantity": 3,
            "size": "XL",
            "colour": "black",
            "paymentPreference": "COD",
            "pinCode": "201301",
            "orderConfirmed": True,
        },
    },
    {
        "id": "HI-01-hindi-order",
        "language": "hi",
        "messages": [
            {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "मुझे 2 सफेद कुर्ते चाहिए साइज L में"},
            {"messageId": "MSG-002", "sequence": 2, "senderRole": "SELLER", "text": "जी बिल्कुल, कैश ऑन डिलीवरी उपलब्ध है।"},
            {"messageId": "MSG-003", "sequence": 3, "senderRole": "CUSTOMER", "text": "ठीक है COD से भेज दीजिए, पिन कोड 110001 दिल्ली।"},
        ],
        "expected": {
            "intents": {"ORDER_INTENT", "PAYMENT_PREFERENCE"},
            "quantity": 2,
            "size": "L",
            "paymentPreference": "COD",
            "pinCode": "110001",
        },
    },
    {
        "id": "HINGLISH-01-variant-and-landmark",
        "language": "hinglish",
        "messages": [
            {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "Bhaiya 1 blue denim jacket M size dena"},
            {"messageId": "MSG-002", "sequence": 2, "senderRole": "CUSTOMER", "text": "Nahi M nahi L size kar do"},
            {"messageId": "MSG-003", "sequence": 3, "senderRole": "CUSTOMER", "text": "Address: Flat 402, MG Road, near Metro Station, Gurugram 122002"},
            {"messageId": "MSG-004", "sequence": 4, "senderRole": "CUSTOMER", "text": "Phone 9876543210, COD ok hai"},
        ],
        "expected": {
            "intents": {"ORDER_INTENT", "VARIANT_UPDATE", "PAYMENT_PREFERENCE"},
            "quantity": 1,
            "size": "L",
            "paymentPreference": "COD",
            "pinCode": "122002",
        },
    },
    {
        "id": "CANCEL-01-cancellation-request",
        "language": "en",
        "messages": [
            {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "Please cancel my order ORD-1009, I ordered by mistake."},
        ],
        "expected": {
            "intents": {"CANCELLATION_INTENT"},
            "cancellationRequested": True,
        },
    },
    {
        "id": "CONTRADICTION-01-ambiguous-cod-prepaid",
        "language": "en",
        "messages": [
            {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "Send 1 pair of sneakers size 9 on COD."},
            {"messageId": "MSG-002", "sequence": 2, "senderRole": "CUSTOMER", "text": "Actually I will pay online via UPI, wait no keep it COD."},
        ],
        "expected": {
            "intents": {"ORDER_INTENT", "PAYMENT_PREFERENCE"},
            "quantity": 1,
            "requiresMerchantReview": True,
        },
    },
    {
        "id": "LOW-OCR-01-incomplete-info",
        "language": "en",
        "messages": [
            {"messageId": "MSG-001", "sequence": 1, "senderRole": "UNKNOWN", "text": "Send 1 hoodie", "ocrConfidence": 0.42, "ambiguousSpeaker": True, "unreadable": True},
        ],
        "expected": {
            "intents": {"ORDER_INTENT"},
            "quantity": 1,
            "requiresMerchantReview": True,
        },
    },
]


def test_extract_json_object_handles_fences_and_invalid_json():
    raw_fenced = "Here is the analysis:\n```json\n{\"detectedIntents\": [{\"type\": \"ORDER_INTENT\", \"status\": \"DETECTED\", \"confidence\": 0.9}], \"requiresMerchantReview\": true}\n```"
    parsed = extract_and_sanitize_json(raw_fenced)
    assert parsed["requiresMerchantReview"] is True
    assert parsed["detectedIntents"][0]["type"] == "ORDER_INTENT"

    with pytest.raises(ValueError):
        extract_and_sanitize_json("No JSON at all in this response")


def test_prompt_builder_preserves_early_context_and_tenant_scope():
    msgs = [
        ReconstructedMessageInput(
            messageId=f"MSG-{i:03d}",
            sequence=i,
            senderRole="CUSTOMER" if i % 2 == 1 else "SELLER",
            text=f"Message number {i} about shirts and address Sector {i}",
        )
        for i in range(1, 35)
    ]
    req = AiAnalyzeRequest(
        conversationId="CONV-100",
        messages=msgs,
        context=BusinessContextInput(
            matchedCustomerId="CUST-1",
            matchedCustomerName="Aarav",
            existingVerifiedAddresses=["Sector 18, Noida 201301"],
            activeOrders=[],
            merchantPolicies={"codConfirmationEnabled": True},
        ),
    )
    usr_prompt = build_user_prompt(req, 10)
    assert "NEVER calculate RTO risk scores" in SYSTEM_PROMPT
    assert "CONV-100" in usr_prompt
    assert "Aarav" in usr_prompt
    assert "MSG-001" in usr_prompt
    assert "MSG-034" in usr_prompt


def test_fastapi_health_and_ready_endpoints():
    with TestClient(app) as client:
        # In TestClient without weights on mock test or with real weights, /health must respond cleanly
        resp = client.get("/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["service"] == "ordexa-ai-intelligence-service"
        assert "modelId" in body


def test_engine_handles_long_and_ambiguous_request_schema():
    raw_bad = json.dumps({
        "detectedIntents": [
            {"type": "ORDER_INTENT", "status": "DETECTED", "confidence": 0.91, "evidence": ["2 black shirts XL"], "messageReferences": ["MSG-001"]},
            {"type": "HALLUCINATED_INTENT", "status": "BOGUS_STATE", "confidence": 0.5, "evidence": [], "messageReferences": []},
        ],
        "order": {
            "items": [{"productName": "Black Shirt", "quantity": 2, "size": "XL", "colour": "Black", "confidence": 0.9}],
            "paymentPreference": "COD",
            "orderConfirmation": "PENDING",
        },
        "requiresMerchantReview": True,
    })
    sanitized = extract_and_sanitize_json(raw_bad)
    assert len(sanitized["detectedIntents"]) == 2
    assert sanitized["detectedIntents"][1]["type"] == "OTHER"
    assert sanitized["detectedIntents"][1]["status"] == "DETECTED"


def _local_weights_present() -> bool:
    model_dir = Path(__file__).resolve().parent.parent / "models"
    return model_dir.exists() and any(model_dir.rglob("*.safetensors"))


@pytest.mark.skipif(
    not _local_weights_present() and os.getenv("ORDEXA_RUN_LIVE_QWEN_TESTS", "false").lower() != "true",
    reason="Local Qwen3-VL-2B-Instruct weights not downloaded yet",
)
def test_live_qwen3_vl_evaluation_dataset():
    settings = AiServiceSettings()
    engine = PersistentQwenAiEngine(settings)
    engine.initialize()
    try:
        assert engine.is_ready

        json_valid = 0
        intent_hits = 0
        total_expected_intents = 0
        qty_checks = 0
        qty_hits = 0

        for case in EVALUATION_CASES:
            req = AiAnalyzeRequest(
                conversationId=case["id"],
                sourceType="WHATSAPP_SCREENSHOT",
                messages=[ReconstructedMessageInput(**m) for m in case["messages"]],
            )
            parsed, _latency_ms = engine.analyze(req)
            if isinstance(parsed, dict) and "detectedIntents" in parsed:
                json_valid += 1

            predicted_intents = {i.get("type") for i in (parsed.get("detectedIntents") or []) if isinstance(i, dict)}
            expected_intents = case["expected"].get("intents", set())
            total_expected_intents += len(expected_intents)
            intent_hits += len(predicted_intents & expected_intents)

            items_list = (parsed.get("order") or {}).get("items") or []
            if "quantity" in case["expected"]:
                qty_checks += 1
                if items_list and items_list[0].get("quantity") == case["expected"]["quantity"]:
                    qty_hits += 1

        assert json_valid == len(EVALUATION_CASES)
        assert intent_hits / max(1, total_expected_intents) >= 0.30
        if qty_checks > 0:
            assert qty_hits / qty_checks >= 0.6
    finally:
        engine.shutdown()
