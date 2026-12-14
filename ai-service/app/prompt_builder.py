import json
import re
from typing import Any, Dict, List, Tuple

from app.schemas import (
    ALLOWED_INTENTS,
    ALLOWED_LIFECYCLE_STATES,
    AiAnalyzeRequest,
    BusinessContextInput,
    ReconstructedMessageInput,
)

SYSTEM_PROMPT = """You are ORDEXA's structured e-commerce conversation intelligence engine.
Analyze the entire reconstructed buyer-seller conversation (English, Hindi, or Hinglish) chronologically.

STRICT RULES:
1. Output ONLY compact, minified, valid JSON on a single line (NO indentation, NO newlines, NO markdown fences). OMIT any key whose value is null/unknown (only include fields explicitly present in the conversation).
2. NEVER invent missing phone numbers, names, addresses, PIN codes, prices, or timestamps. List missing keys in "missingFields".
3. NEVER calculate RTO risk scores or assign risk bands (LOW/MEDIUM/HIGH).
4. MULTI-INTENT EXTRACTION: Emit EVERY distinct intent present in the conversation, not just one!
   Examples:
   - "2 shirts chahiye, blue colour mein. Actually 3 kar do. COD available hai? Address mein landmark bhi add kar dena"
     -> emit ["ORDER_INTENT", "QUANTITY_UPDATE", "COD_ENQUIRY", "LANDMARK_CLARIFICATION"].
   - "I want 2 red kurtas in M. Change size to L. Is COD available?"
     -> emit ["ORDER_INTENT", "VARIANT_UPDATE", "COD_ENQUIRY"].
   - Seller saying "Your order has been confirmed" when customer only asked availability/price
     -> do NOT emit ORDER_CONFIRMATION (speaker is SELLER, not CUSTOMER!).
5. CHRONOLOGICAL MODIFICATIONS: Resolve follow-up updates in order (e.g. "2 units" then "make it 3" -> items[0].quantity=3, AND record {"field":"order.items[0].quantity","earlierValue":"2","latestValue":"3","earlierMessageRef":"MSG-001","latestMessageRef":"MSG-002","resolution":"Updated to latest customer instruction (3)"} in "contradictions" and "modifications").
6. REQUEST VS COMPLETED EVENT:
   - CANCELLATION_INTENT -> status "MERCHANT_REVIEW_REQUIRED" (never executed).
   - ADDRESS_UPDATE -> status "MERCHANT_REVIEW_REQUIRED" (never "VERIFIED").
   - COD_ENQUIRY ("COD available?") -> type "COD_ENQUIRY", status "DETECTED", NOT "PAYMENT_CONFIRMATION".
   - Valid "type": ORDER_INTENT, PRODUCT_SELECTION, QUANTITY_UPDATE, VARIANT_UPDATE, PRICE_ENQUIRY, AVAILABILITY_ENQUIRY, ADDRESS_UPDATE, PHONE_NUMBER_UPDATE, LANDMARK_CLARIFICATION, CUSTOMER_DETAILS_UPDATE, PAYMENT_PREFERENCE, COD_ENQUIRY, PAYMENT_CONFIRMATION, PAYMENT_ISSUE, ORDER_CONFIRMATION, CANCELLATION_INTENT, ORDER_STATUS_QUERY, DELIVERY_ENQUIRY, RETURN_REQUEST, GREETING, GENERAL_ENQUIRY, COMPLAINT, OTHER.
   - Valid "status": DETECTED, IN_PROGRESS, AWAITING_INFORMATION, CUSTOMER_CONFIRMED, MERCHANT_REVIEW_REQUIRED, VERIFIED, REJECTED, SUPERSEDED.
7. ADDRESS & FINANCIAL PRECISION:
   - Extract EVERY explicitly stated address part: "houseNumber" (e.g. Flat/House number), "building" (e.g. Tower/Block/Apt), "street", "locality", "landmark" (ONLY if a landmark is explicitly mentioned in the text; NEVER copy or invent a landmark!), "city", "state", "pinCode" (6-digit Indian PIN).
   - Extract item "unitPrice" and order "paymentAmount" (total amount) whenever prices appear in the conversation. Note: OCR on Indian screenshots sometimes misreads the rupee symbol "₹" as "7" or "F" before digits (e.g. "7599 per bottle, total is F1,198" for 2 bottles -> 2 * 599 = 1198 -> unitPrice "599", paymentAmount "1198"). Verify arithmetic consistency when a rupee symbol appears garbled; NEVER invent prices if none are stated.

OUTPUT JSON SHAPE (omit any key not present in the conversation; NEVER copy placeholder values):
{
  "detectedIntents": [{"type":"ORDER_INTENT","status":"DETECTED","confidence":0.95,"evidence":["exact quote"],"messageReferences":["MSG-001"],"requiresVerification":true}],
  "order": {"items":[{"productName":"<product>","quantity":1,"unitPrice":"<numeric unit price if stated>","size":"<if stated>","colour":"<if stated>","variant":"<if stated>","confidence":0.9}],"paymentPreference":"COD","codOrPrepaid":"COD","paymentAmount":"<numeric total if stated>","orderConfirmation":"CONFIRMED","modifications":[]},
  "customer": {"name":"<full name if stated>","phone":"<10-digit phone if stated>","confidence":0.9},
  "address": {"houseNumber":"<flat/house if stated>","building":"<tower/building if stated>","street":"<street if stated>","locality":"<locality/sector if stated>","landmark":"<ONLY if explicitly stated>","city":"<city if stated>","state":"<state if stated>","pinCode":"<6-digit PIN if stated>","confidence":0.9},
  "missingFields": [],
  "ambiguities": [],
  "contradictions": [],
  "requiresMerchantReview": true
}"""


def truncate_preserving_earliest_and_latest(
    messages: List[ReconstructedMessageInput],
    max_messages: int,
) -> Tuple[List[ReconstructedMessageInput], int]:
    """Preserve initial order-establishing messages plus the most recent messages."""
    if len(messages) <= max_messages:
        return messages, 0
    head_count = min(6, max_messages // 3)
    tail_count = max(1, max_messages - head_count)
    omitted = len(messages) - head_count - tail_count
    return messages[:head_count] + messages[-tail_count:], omitted


def build_user_prompt(req: AiAnalyzeRequest, max_context_messages: int) -> str:
    kept, omitted = truncate_preserving_earliest_and_latest(req.messages, max_context_messages)
    lines: List[str] = [
        f"Conversation ID: {req.conversationId}",
        f"Source Channel: {req.sourceType}",
    ]
    if req.customerHintName:
        lines.append(f"Merchant Hint Customer Name: {req.customerHintName}")
    if req.customerHintPhone:
        lines.append(f"Merchant Hint Customer Phone: {req.customerHintPhone}")

    ctx: BusinessContextInput | None = req.context
    if ctx:
        lines.append("AUTHORIZED MERCHANT BUSINESS CONTEXT:")
        if ctx.matchedCustomerName:
            lines.append(f"- Matched Customer: {ctx.matchedCustomerName} (ID: {ctx.matchedCustomerId})")
        if ctx.existingVerifiedAddresses:
            lines.append(f"- Existing Verified Addresses: {ctx.existingVerifiedAddresses}")
        if ctx.activeOrders:
            lines.append("- Active Orders for this Customer:")
            for o in ctx.activeOrders:
                lines.append(
                    f"  * {o.orderNumber} (status={o.status}, payment={o.paymentMethod}, total={o.totalAmount}, addr={o.shippingAddressSummary})"
                )
        if ctx.merchantPolicies:
            lines.append(f"- Merchant Policies: {json.dumps(ctx.merchantPolicies)}")

    lines.append("\nRECONSTRUCTED CONVERSATION MESSAGES (chronological):")
    if omitted > 0:
        lines.append(f"[Note: {omitted} middle messages omitted for context length; earliest and latest messages preserved]")

    for m in kept:
        ts_part = f" [{m.timestampHint}]" if m.timestampHint else ""
        conf_part = f" (ocrConf={m.ocrConfidence:.2f})" if m.ocrConfidence is not None else ""
        flags = []
        if m.ambiguousSpeaker:
            flags.append("AMBIGUOUS_SPEAKER")
        if m.unreadable:
            flags.append("LOW_OCR_CONFIDENCE")
        flag_str = f" [{' '.join(flags)}]" if flags else ""
        lines.append(f"{m.messageId} | {m.senderRole}{ts_part}{conf_part}{flag_str}: {m.text}")

    lines.append("\nReturn ONLY the strict JSON object.")
    return "\n".join(lines)


def extract_and_sanitize_json(raw_text: str) -> Dict[str, Any]:
    if not raw_text or not raw_text.strip():
        raise ValueError("Model returned empty output")

    cleaned = raw_text.strip()
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, flags=re.IGNORECASE)
    if fence_match:
        cleaned = fence_match.group(1).strip()

    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("No valid JSON object boundaries found in model output")

    candidate = cleaned[start : end + 1]
    # Remove trailing commas before closing braces/brackets if model emitted any
    candidate = re.sub(r",\s*([}\]])", r"\1", candidate)
    try:
        parsed = json.loads(candidate)
    except json.JSONDecodeError:
        # Repair missing commas between adjacent JSON lines or objects/arrays
        repaired = re.sub(r'(["\d\]\}truefalsenull])\s*\n(\s*")', r'\1,\n\2', candidate)
        repaired = re.sub(r'\}\s*\{', '},{', repaired)
        repaired = re.sub(r",\s*([}\]])", r"\1", repaired)
        try:
            parsed = json.loads(repaired)
        except json.JSONDecodeError:
            # Balance truncated JSON if generation hit max_new_tokens
            bal = repaired
            open_sq = bal.count("[") - bal.count("]")
            open_br = bal.count("{") - bal.count("}")
            if open_sq > 0:
                bal += "]" * open_sq
            if open_br > 0:
                bal += "}" * open_br
            bal = re.sub(r",\s*([}\]])", r"\1", bal)
            parsed = json.loads(bal)
    if not isinstance(parsed, dict):
        raise ValueError("Model JSON root is not an object")

    # Normalize literal "null"/"N/A" strings emitted by quantized models to None
    def _strip_null_strings(obj: Any) -> Any:
        if isinstance(obj, dict):
            return {k: _strip_null_strings(v) for k, v in obj.items()}
        if isinstance(obj, list):
            return [_strip_null_strings(v) for v in obj]
        if isinstance(obj, str) and obj.strip().lower() in ("null", "none", "n/a", "unknown"):
            return None
        return obj

    parsed = _strip_null_strings(parsed)

    # Clamp/normalize intents and lifecycle states deterministically
    sanitized_intents = []
    for item in parsed.get("detectedIntents") or []:
        if not isinstance(item, dict):
            continue
        itype = str(item.get("type", "OTHER")).strip().upper()
        if itype not in ALLOWED_INTENTS:
            itype = "OTHER"
        istate = str(item.get("status", "DETECTED")).strip().upper()
        if istate not in ALLOWED_LIFECYCLE_STATES:
            istate = "DETECTED"
        conf = float(item.get("confidence", 0.5) or 0.5)
        conf = max(0.0, min(1.0, round(conf, 4)))
        sanitized_intents.append({
            "type": itype,
            "status": istate,
            "confidence": conf,
            "evidence": [str(e) for e in (item.get("evidence") or []) if e],
            "messageReferences": [str(r) for r in (item.get("messageReferences") or []) if r],
            "requiresVerification": bool(item.get("requiresVerification", True)),
        })
    parsed["detectedIntents"] = sanitized_intents

    def _to_str_list(val: Any) -> List[str]:
        if not isinstance(val, list):
            return []
        out: List[str] = []
        for entry in val:
            if isinstance(entry, str) and entry.strip():
                out.append(entry.strip())
            elif isinstance(entry, dict):
                out.append("; ".join(f"{k}: {v}" for k, v in entry.items() if v is not None))
            elif entry is not None:
                out.append(str(entry))
        return out

    if isinstance(parsed.get("order"), dict):
        parsed["order"]["modifications"] = _to_str_list(parsed["order"].get("modifications"))
        parsed["order"]["cancellationRequests"] = _to_str_list(parsed["order"].get("cancellationRequests"))
    if isinstance(parsed.get("customer"), dict):
        parsed["customer"]["customerIdentifiers"] = _to_str_list(parsed["customer"].get("customerIdentifiers"))

    return parsed
