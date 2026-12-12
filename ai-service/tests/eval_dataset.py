"""Synthetic, clearly labelled 100-case evaluation dataset for ORDEXA Qwen3-VL AI Intelligence Layer.

All cases are synthetic fixtures designed to measure multi-intent precision/recall/F1,
correction precedence, contradiction detection, speaker attribution, request-vs-event boundaries,
entity extraction (quantity, PIN, phone, payment preference), and JSON/schema validity.
"""
from typing import Any, Dict, List


def build_100_case_evaluation_dataset() -> List[Dict[str, Any]]:
    cases: List[Dict[str, Any]] = [
        {
            "id": "SYN-EN-001",
            "category": "quantity_and_address_mod",
            "language": "en",
            "synthetic": True,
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
                "intents": ["ORDER_INTENT", "QUANTITY_UPDATE", "ORDER_CONFIRMATION", "ADDRESS_UPDATE"],
                "quantity": 3,
                "pinCode": "201301",
                "paymentPreference": "COD",
                "expectContradiction": True,
                "requiresMerchantReview": True,
            },
        },
        {
            "id": "SYN-HI-002",
            "category": "hindi_order_cod",
            "language": "hi",
            "synthetic": True,
            "messages": [
                {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "मुझे 2 सफेद कुर्ते चाहिए साइज L में"},
                {"messageId": "MSG-002", "sequence": 2, "senderRole": "SELLER", "text": "जी बिल्कुल, कैश ऑन डिलीवरी उपलब्ध है।"},
                {"messageId": "MSG-003", "sequence": 3, "senderRole": "CUSTOMER", "text": "ठीक है COD से भेज दीजिए, पिन कोड 110001 दिल्ली।"},
            ],
            "expected": {
                "intents": ["ORDER_INTENT", "PAYMENT_PREFERENCE"],
                "quantity": 2,
                "pinCode": "110001",
                "paymentPreference": "COD",
                "expectContradiction": False,
                "requiresMerchantReview": True,
            },
        },
        {
            "id": "SYN-HG-003",
            "category": "hinglish_multi_intent",
            "language": "hinglish",
            "synthetic": True,
            "messages": [
                {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "2 shirts chahiye, blue colour mein. Actually 3 kar do. COD available hai? Address mein landmark near Metro Station bhi add kar dena. Pin 122002."},
            ],
            "expected": {
                "intents": ["ORDER_INTENT", "QUANTITY_UPDATE", "COD_ENQUIRY", "LANDMARK_CLARIFICATION"],
                "quantity": 3,
                "pinCode": "122002",
                "paymentPreference": "COD",
                "expectContradiction": True,
                "requiresMerchantReview": True,
            },
        },
        {
            "id": "SYN-SPK-004",
            "category": "seller_attribution_not_customer_confirm",
            "language": "en",
            "synthetic": True,
            "messages": [
                {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "Is this blue saree available for 1499?"},
                {"messageId": "MSG-002", "sequence": 2, "senderRole": "SELLER", "text": "Your order has been confirmed. We will ship tomorrow."},
            ],
            "expected": {
                "intents": ["AVAILABILITY_ENQUIRY", "PRICE_ENQUIRY"],
                "forbiddenIntents": ["ORDER_CONFIRMATION"],
                "expectContradiction": False,
                "requiresMerchantReview": True,
            },
        },
        {
            "id": "SYN-CAN-005",
            "category": "cancellation_request_not_executed",
            "language": "en",
            "synthetic": True,
            "messages": [
                {"messageId": "MSG-001", "sequence": 1, "senderRole": "CUSTOMER", "text": "Please cancel my order ORD-1009, I ordered by mistake."},
            ],
            "expected": {
                "intents": ["CANCELLATION_INTENT"],
                "expectContradiction": False,
                "requiresMerchantReview": True,
            },
        },
    ]

    # Generate 95 diverse, deterministic synthetic cases covering all 23 intents & edge cases
    templates = [
        # Multi-intent English / Hinglish / Hindi
        ("en", "multi_intent_product_variant_cod", ["PRODUCT_SELECTION", "VARIANT_UPDATE", "COD_ENQUIRY"],
         [("CUSTOMER", "I want {q} {color} {item} in size M."), ("CUSTOMER", "Change size to L instead. Is COD available? Pin {pin}.")],
         {"quantity": "{q}", "pinCode": "{pin}", "paymentPreference": "COD", "expectContradiction": True}),
        ("hinglish", "hinglish_qty_phone_update", ["ORDER_INTENT", "QUANTITY_UPDATE", "PHONE_NUMBER_UPDATE"],
         [("CUSTOMER", "Bhaiya {q} {item} bhejna."), ("CUSTOMER", "Nahi {q2} kar do, mera new phone {phone} hai. Pin {pin}.")],
         {"quantity": "{q2}", "pinCode": "{pin}", "phone": "{phone}", "expectContradiction": True}),
        ("hi", "hindi_address_landmark", ["ORDER_INTENT", "ADDRESS_UPDATE", "LANDMARK_CLARIFICATION"],
         [("CUSTOMER", "मुझे {q} {item} चाहिए।"), ("CUSTOMER", "मेरा पता बदलकर सेक्टर 18, मंदिर के पास कर दें, पिन {pin}।")],
         {"quantity": "{q}", "pinCode": "{pin}", "expectContradiction": False}),
        ("en", "price_availability_enquiry", ["PRICE_ENQUIRY", "AVAILABILITY_ENQUIRY"],
         [("CUSTOMER", "How much is the {color} {item}? Is size XL in stock?")],
         {"expectContradiction": False}),
        ("en", "payment_confirmation_upi", ["ORDER_INTENT", "PAYMENT_CONFIRMATION"],
         [("CUSTOMER", "I want {q} {item}, paid Rs 1299 via UPI, txn ref UPI882199. Deliver to {pin}.")],
         {"quantity": "{q}", "pinCode": "{pin}", "paymentPreference": "UPI", "expectContradiction": False}),
        ("hinglish", "payment_issue", ["PAYMENT_ISSUE", "ORDER_STATUS_QUERY"],
         [("CUSTOMER", "UPI payment fail ho gaya par paise kat gaye, mere order ka status kya hai?")],
         {"expectContradiction": False}),
        ("en", "delivery_enquiry", ["DELIVERY_ENQUIRY"],
         [("CUSTOMER", "When will my {item} reach {pin}? Need it before Friday.")],
         {"pinCode": "{pin}", "expectContradiction": False}),
        ("en", "return_request", ["RETURN_REQUEST", "COMPLAINT"],
         [("CUSTOMER", "The {item} stitching is torn, please arrange a return pickup.")],
         {"expectContradiction": False}),
        ("en", "contradictory_city", ["ADDRESS_UPDATE"],
         [("CUSTOMER", "Please deliver to Delhi 110001."), ("CUSTOMER", "Actually send it to Gurgaon {pin}.")],
         {"pinCode": "{pin}", "expectContradiction": True}),
        ("en", "contradictory_payment", ["ORDER_INTENT", "PAYMENT_PREFERENCE"],
         [("CUSTOMER", "Send {q} {item} on COD."), ("CUSTOMER", "Actually I will pay online, wait no keep it COD.")],
         {"quantity": "{q}", "paymentPreference": "COD", "expectContradiction": True}),
        ("en", "low_ocr_incomplete", ["ORDER_INTENT"],
         [("UNKNOWN", "Send {q} {item}", 0.41, True, True)],
         {"quantity": "{q}", "expectContradiction": False}),
        ("hinglish", "noisy_ocr_repeated", ["ORDER_INTENT", "ORDER_CONFIRMATION"],
         [("CUSTOMER", "1 {item} bhej do jaldi"), ("CUSTOMER", "Confirm kar do please 1 {item} pin {pin}")],
         {"quantity": 1, "pinCode": "{pin}", "expectContradiction": False}),
        ("en", "greeting_only", ["GREETING", "GENERAL_ENQUIRY"],
         [("CUSTOMER", "Hi, do you ship to {pin}?")],
         {"pinCode": "{pin}", "expectContradiction": False}),
        ("en", "customer_details_update", ["CUSTOMER_DETAILS_UPDATE", "PHONE_NUMBER_UPDATE"],
         [("CUSTOMER", "Update my name to Rohan Verma and phone {phone}.")],
         {"phone": "{phone}", "expectContradiction": False}),
        ("en", "out_of_order_messages", ["ORDER_INTENT", "ORDER_CONFIRMATION"],
         [("CUSTOMER", "Yes confirm it, pin {pin}."), ("CUSTOMER", "I want {q} {color} {item}.")],
         {"quantity": "{q}", "pinCode": "{pin}", "expectContradiction": False}),
    ]

    items = ["t-shirt", "kurta", "sneakers", "denim jacket", "handbag", "saree", "watch", "hoodie"]
    colors = ["black", "blue", "white", "red", "green", "navy"]
    pins = ["201301", "110001", "400001", "560001", "122002", "302001", "700001", "600001"]
    phones = ["9876543210", "9811223344", "9988776655", "9123456789", "9765432109"]

    idx = 6
    while len(cases) < 100:
        tpl = templates[(idx - 6) % len(templates)]
        lang, cat, intents, raw_msgs, exp_tpl = tpl
        q = ((idx % 3) + 1)
        q2 = q + 1
        item = items[idx % len(items)]
        color = colors[idx % len(colors)]
        pin = pins[idx % len(pins)]
        phone = phones[idx % len(phones)]

        fmt = {"q": q, "q2": q2, "item": item, "color": color, "pin": pin, "phone": phone}
        msgs = []
        for seq, m in enumerate(raw_msgs, start=1):
            role = m[0]
            txt = m[1].format(**fmt)
            entry: Dict[str, Any] = {
                "messageId": f"MSG-{seq:03d}",
                "sequence": seq,
                "senderRole": role,
                "text": txt,
            }
            if len(m) >= 5:
                entry["ocrConfidence"] = m[2]
                entry["ambiguousSpeaker"] = m[3]
                entry["unreadable"] = m[4]
            msgs.append(entry)

        exp: Dict[str, Any] = {
            "intents": list(intents),
            "expectContradiction": exp_tpl.get("expectContradiction", False),
            "requiresMerchantReview": True,
        }
        if "quantity" in exp_tpl:
            qv = exp_tpl["quantity"]
            exp["quantity"] = int(qv.format(**fmt)) if isinstance(qv, str) else qv
        if "pinCode" in exp_tpl:
            exp["pinCode"] = exp_tpl["pinCode"].format(**fmt)
        if "phone" in exp_tpl:
            exp["phone"] = exp_tpl["phone"].format(**fmt)
        if "paymentPreference" in exp_tpl:
            exp["paymentPreference"] = exp_tpl["paymentPreference"]

        cases.append({
            "id": f"SYN-{lang.upper()}-{idx:03d}",
            "category": cat,
            "language": lang,
            "synthetic": True,
            "messages": msgs,
            "expected": exp,
        })
        idx += 1

    return cases
