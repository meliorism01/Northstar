package com.ordexa.calling.service;

import static com.ordexa.calling.dto.OutcomeDecision.Category.*;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.*;

import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import com.ordexa.calling.dto.OutcomeProposal.Turn;
import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * Closed safety grammar for verified two-stage and multi-turn conversational COD dialogues.
 * Supports bounded identity clarification, post-verification grounded customer Q&A, language
 * retention across supported Indian locales, and strict negation/conditional/conflict guards.
 */
@Component
public class CallingIntentPolicy {
    static final Set<String> SUPPORTED_LANGUAGES = Set.of("en-IN", "hi-IN");
    static final int MAX_COMMERCIAL_TURNS = 16;
    static final int MAX_PRE_VERIFY_RETRIES = 2;

    static final Map<String, List<String>> QUESTIONS = Map.of(
            "en-IN", List.of(
                    "Hello, I am an automated assistant. This call may be recorded. If you placed an order, please state your full name and order reference, in that order. Never share an OTP or payment details.",
                    "Do you want to confirm that order and accept cash on delivery? Please state your decision explicitly."),
            "hi-IN", List.of(
                    "नमस्ते, मैं एक स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। अगर आपने ऑर्डर किया है तो अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या भुगतान की जानकारी न दें।",
                    "क्या आप उसी ऑर्डर को कन्फर्म करके डिलीवरी पर नकद भुगतान करना चाहते हैं? अपना निर्णय साफ़ बताइए।"));

    static final Map<String, String> CONCISE_GREETING = Map.of(
            "en-IN", "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name followed by your order reference. Never share OTPs or payment details.",
            "hi-IN", "नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या पेमेंट की जानकारी न दें।");

    static final Map<String, String> CLARIFY_IDENTITY = Map.of(
            "en-IN", "Please state both your full name and your order reference, in that order.",
            "hi-IN", "कृपया अपना पूरा नाम और फिर अपना ऑर्डर नंबर दोनों बताइए।");

    static final Map<String, String> PRE_VERIFY_CALLER_INFO = Map.of(
            "en-IN", "I am an automated verification assistant. For your privacy, I can share order details only after you state your full name and order reference, in that order.",
            "hi-IN", "मैं एक स्वचालित सत्यापन सहायक हूँ। आपकी सुरक्षा के लिए ऑर्डर की जानकारी बताने से पहले कृपया अपना पूरा नाम और फिर ऑर्डर नंबर बताइए।");

    static final Map<String, String> CLARIFY_INTENT = Map.of(
            "en-IN", "Please state your decision in full words: say confirm my order, or tell us if you need our team to review.",
            "hi-IN", "कृपया अपना निर्णय पूरे शब्दों में साफ़ बताइए, या बताइए यदि आप हमारी टीम से बात करना चाहते हैं।");

    static final Map<String, String> CLARIFY_NEGATED_CANCEL = Map.of(
            "en-IN", "Understood, I will not request cancellation. To confirm cash on delivery, please say confirm my order, or ask for team review.",
            "hi-IN", "समझ गई, मैं कैंसिल अनुरोध दर्ज नहीं करूँगी। कैश-ऑन-डिलीवरी कन्फर्म करने के लिए कृपया कहें ऑर्डर कन्फर्म कर दो, या टीम समीक्षा बताइए।");

    static final Map<String, String> CLARIFY_CONDITIONAL = Map.of(
            "en-IN", "I cannot promise custom delivery dates or conditions on this call. Would you like to confirm standard cash on delivery by saying confirm my order, or have our team review?",
            "hi-IN", "मैं इस कॉल पर विशेष डिलीवरी समय या शर्त का वादा नहीं कर सकती। क्या आप सामान्य कैश-ऑन-डिलीवरी के लिए ऑर्डर कन्फर्म कर दो कहना चाहते हैं, या टीम समीक्षा चाहते हैं?");

    static final Map<String, String> DELIVERY_POLICY_ANSWER = Map.of(
            "en-IN", "Exact delivery timing is shared via tracking updates once your order is confirmed and dispatched; I cannot promise a specific delivery date on this call. Would you like to confirm this cash-on-delivery order?",
            "hi-IN", "सटीक डिलीवरी समय ऑर्डर कन्फर्म और डिस्पैच होने के बाद ट्रैकिंग अपडेट में साझा किया जाता है; मैं इस कॉल पर कोई निश्चित तारीख़ का वादा नहीं कर सकती। क्या आप इस कैश-ऑन-डिलीवरी ऑर्डर को कन्फर्म करना चाहते हैं?");

    static final Map<String, String> PAYMENT_POLICY_ANSWER = Map.of(
            "en-IN", "This call only verifies cash on delivery and cannot take payments or links; please never share OTPs or payment details. Would you like to confirm cash on delivery, or have our team review?",
            "hi-IN", "इस कॉल पर केवल कैश-ऑन-डिलीवरी सत्यापित होती है और कोई पेमेंट लिंक नहीं लिया जाता; कृपया ओटीपी साझा न करें। क्या आप कैश-ऑन-डिलीवरी कन्फर्म करना चाहते हैं, या टीम से जाँच करवाना चाहते हैं?");

    static final Map<String, String> GENERIC_ITEM_ANSWER = Map.of(
            "en-IN", "This call is for your cash-on-delivery order; itemized amount details remain as shown in your order summary. Would you like to confirm this cash-on-delivery order?",
            "hi-IN", "यह कॉल आपके कैश-ऑन-डिलीवरी ऑर्डर के लिए है; वस्तु और राशि का विवरण आपके ऑर्डर सारांश के अनुसार ही है। क्या आप इस ऑर्डर को कन्फर्म करना चाहते हैं?");

    private static final Map<String, Set<String>> PHASE4A_APPROVED_GREETINGS = Map.of(
            "en-IN", Set.of(
                    "Hello, I am Northstar's automated assistant. This call may be recorded. Please share your full name and order reference. Never share OTPs.",
                    "Hello, I am Northstar's AI assistant calling about your recent order. This call may be recorded. Please share your full name and order reference. Never share OTPs."),
            "hi-IN", Set.of(
                    "नमस्ते, मैं नॉर्थस्टार की स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए। ओटीपी न बताएँ।",
                    "नमस्ते, मैं नॉर्थस्टार की AI स्वचालित सहायक बोल रही हूँ। यह कॉल रिकॉर्ड हो सकती है। कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए—ओटीपी साझा न करें।"));

    private static final Map<String, Set<String>> PHASE4A_APPROVED_PRE_VERIFY = Map.of(
            "en-IN", Set.of(
                    "Please share your full name and your order reference.",
                    "Please share your full name first, then your order reference.",
                    "I am Northstar's automated assistant. For your privacy, please share your full name and order reference before I share order details.",
                    "I am Northstar's AI assistant. For your privacy, please share your full name and order reference before I disclose any order details.",
                    "Sure, take your time. I will hold briefly—let me know once you are ready.",
                    "Sure, I will continue in English. Please share your full name and order reference.",
                    "Sorry if the audio was unclear. Please share your full name and order reference.",
                    "Hello, can you hear me clearly? Just let me know when you are ready.",
                    "Hello, are you still on the line? Should we proceed or call back later?"),
            "hi-IN", Set.of(
                    "कृपया पहले अपना पूरा नाम और फिर ऑर्डर नंबर बताइए।",
                    "मैं नॉर्थस्टार की स्वचालित सहायक हूँ। आपकी सुरक्षा के लिए ऑर्डर का विवरण बताने से पहले कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए।",
                    "मैं नॉर्थस्टार की AI सहायक बोल रही हूँ। आपकी सुरक्षा के लिए ऑर्डर विवरण बताने से पहले कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए।",
                    "जी, कोई बात नहीं—मैं थोड़ा इंतज़ार कर रही हूँ। तैयार हों तो बताइए।",
                    "जी, अब मैं हिंदी में बात करूँगी। कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए।",
                    "माफ़ कीजिए अगर आवाज़ साफ़ नहीं थी। कृपया अपना पूरा नाम और ऑर्डर नंबर बताइए।",
                    "हैलो, क्या आपको मेरी आवाज़ आ रही है? तैयार हों तो कृपया बताइए।",
                    "हैलो, क्या आप अभी लाइन पर हैं? क्या हम आगे बढ़ें या बाद में कॉल करें?"));

    private static final Map<String, Set<String>> PHASE4A_APPROVED_FOLLOWUPS = Map.of(
            "en-IN", Set.of(
                    "Delivery timing is shared by tracking link once dispatched; I can't promise a fixed date on this call. Would you like to confirm this COD order?",
                    "The delivery date isn't confirmed yet and will be shared via tracking after dispatch. Would you like to confirm this COD order?",
                    "This call only verifies cash on delivery—please never share OTPs or payment details. Would you like to confirm COD, or have our team review?",
                    "This call only verifies cash on delivery—please never share OTPs or payment links. Confirm COD, or ask for team review?",
                    "This call is for your COD order; itemized amount details match your order summary. Would you like to confirm this order?",
                    "Please tell me clearly: say 'confirm my order', 'cancel my order', or ask for team review.",
                    "Got it, I will not request cancellation. To confirm COD, please say 'confirm my order', or ask for team review.",
                    "I can't promise custom delivery dates or conditions on this call. For standard COD, please say 'confirm my order', or ask for team review.",
                    "Would you like to confirm this order now?",
                    "Sure, take your time. I will hold briefly—let me know once you are ready.",
                    "Sure, I will continue in English. Would you like to confirm this order, or ask for team review?",
                    "Sorry if the audio was unclear. Would you like to confirm your COD order now?",
                    "I am Northstar's automated assistant calling to confirm your COD order. Would you like to confirm this order?",
                    "Hello, can you hear me clearly? Just let me know when you are ready.",
                    "Hello, are you still on the line? Should we proceed or call back later?"),
            "hi-IN", Set.of(
                    "डिलीवरी समय डिस्पैच के बाद ट्रैकिंग अपडेट में मिलेगा; मैं इस कॉल पर निश्चित तारीख़ का वादा नहीं कर सकती। क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं?",
                    "अभी डिलीवरी की निश्चित तारीख़ तय नहीं हुई है—डिस्पैच के बाद ट्रैकिंग अपडेट मिल जाएगा। क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं?",
                    "इस कॉल पर केवल कैश-ऑन-डिलीवरी की पुष्टि होती है—कृपया ओटीपी साझा न करें। क्या आप ऑर्डर कन्फर्म करना चाहते हैं, या टीम से बात करना चाहते हैं?",
                    "जी, इस कॉल पर केवल कैश-ऑन-डिलीवरी की पुष्टि होती है—कृपया ओटीपी या पेमेंट लिंक साझा न करें। क्या आप ऑर्डर कन्फर्म करना चाहते हैं, या टीम से बात करना चाहते हैं?",
                    "यह कॉल आपके कैश-ऑन-डिलीवरी ऑर्डर के लिए है; सामान और राशि आपके ऑर्डर सारांश के अनुसार हैं। क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं?",
                    "कृपया अपना निर्णय साफ़ बताइए—'मेरा ऑर्डर कन्फर्म कर दो' कहें, या हमारी टीम से बात करने के लिए कहें।",
                    "समझ गई, मैं कैंसिल अनुरोध दर्ज नहीं करूँगी। कन्फर्म करने के लिए कृपया 'ऑर्डर कन्फर्म कर दो' कहें, या टीम समीक्षा बताएँ।",
                    "मैं इस कॉल पर विशेष डिलीवरी समय या शर्त का वादा नहीं कर सकती। सामान्य कैश-ऑन-डिलीवरी के लिए 'ऑर्डर कन्फर्म कर दो' कहें, या टीम समीक्षा बताएँ।",
                    "क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं?",
                    "जी, कोई बात नहीं—मैं थोड़ा इंतज़ार कर रही हूँ। तैयार हों तो बताइए।",
                    "जी, अब मैं हिंदी में बात करूँगी। कृपया बताइए, क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं?",
                    "माफ़ कीजिए अगर आवाज़ साफ़ नहीं थी। क्या आप यह कैश-ऑन-डिलीवरी ऑर्डर कन्फर्म करना चाहते हैं?",
                    "मैं नॉर्थस्टार की स्वचालित सहायक हूँ, आपके कैश-ऑन-डिलीवरी ऑर्डर की पुष्टि के लिए कॉल कर रही हूँ। क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं?",
                    "हैलो, क्या आपको मेरी आवाज़ आ रही है? तैयार हों तो कृपया बताइए।",
                    "हैलो, क्या आप अभी लाइन पर हैं? क्या हम आगे बढ़ें या बाद में कॉल करें?"));

    private static final Pattern GROUNDED_COD_EN = Pattern.compile(
            "^(?:Thank you\\. )?(?:Your )?(?:cash-on-delivery|COD) order from [^\\r\\n]{1,120} for [^\\r\\n]{1,180} totals [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})?\\. Would you like to confirm this order(?: for cash on delivery)?\\?$");
    private static final Pattern GROUNDED_COD_HI = Pattern.compile(
            "^(?:धन्यवाद। )?[^\\r\\n]{1,120} से [^\\r\\n]{1,180} (?:के आपके कैश-ऑन-डिलीवरी ऑर्डर की कुल राशि [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})? है। क्या आप इस ऑर्डर को कन्फर्म करना चाहते हैं|का आपका (?:कैश-ऑन-डिलीवरी|Cash on Delivery) ऑर्डर [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})? का है। क्या आप यह ऑर्डर कन्फर्म करना चाहते हैं)\\?$");
    private static final Pattern GROUNDED_ITEM_ANSWER_EN = Pattern.compile(
            "^(?:This cash-on-delivery|Your COD) order (?:from [^\\r\\n]{1,120} )?is for [^\\r\\n]{1,180}, with [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})? payable on delivery and no (?:extra discount changes available on this call|call-side discount changes)\\. Would you like to confirm this order\\?$");
    private static final Pattern GROUNDED_ITEM_ANSWER_HI = Pattern.compile(
            "^(?:[^\\r\\n]{1,120} (?:का यह कैश-ऑन-डिलीवरी|से आपका) |यह )ऑर्डर [^\\r\\n]{1,180} के लिए है, जिसमें डिलीवरी पर [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})? देय हैं और (?:इस )?कॉल पर (?:कोई अतिरिक्त )?छूट उपलब्ध नहीं है। क्या आप (?:इस|यह) ऑर्डर (?:को )?कन्फर्म करना चाहते हैं\\?$");

    private static final Set<String> CONFIRM = Set.of(
            "yes confirm my order", "yes please confirm my order", "yes i confirm my order",
            "yes i confirm this order", "yes confirm this cash on delivery order",
            "confirm my order", "i confirm my order", "please confirm my order", "i confirm this order",
            "haan ji order confirm kar dijiye", "haan order confirm kar dijiye", "ji haan order confirm kar dijiye",
            "haan order confirm kar do", "haan ji order confirm kar do", "ji haan order confirm kar do",
            "order bhej do", "order bhej dijiye", "haan ji order bhej dijiye", "haan order bhej do",
            "haan bhej do", "haan bhej dijiye", "haan ji bhej do", "haan ji bhej dijiye",
            "ji haan bhej do", "ji haan bhej dijiye", "bhej dijiye ji", "bhej do ji", "achha theek hai kar do", "ok kar do", "haan kar do",
            "mera order confirm kar do", "mera order confirm kar dijiye", "haan mera order confirm kar do",
            "haan mera order confirm kar dijiye", "order confirm kar dijiye", "order confirm kar do",
            "हाँ जी ऑर्डर कन्फर्म कर दीजिए", "हाँ ऑर्डर कन्फर्म कर दीजिए", "जी हाँ ऑर्डर कन्फर्म कर दीजिए",
            "हाँ ऑर्डर कन्फर्म कर दो", "हाँ जी ऑर्डर कन्फर्म कर दो", "जी हाँ ऑर्डर कन्फर्म कर दो",
            "ऑर्डर भेज दो", "ऑर्डर भेज दीजिए", "हाँ भेज दो", "हाँ भेज दीजिए", "हाँ जी भेज दो", "हाँ जी भेज दीजिए",
            "जी हाँ भेज दो", "जी हाँ भेज दीजिए", "बेशक भेज दीजिए", "भेज दीजिए", "कन्फर्म कर दीजिए",
            "मेरा ऑर्डर कन्फर्म कर दो", "मेरा ऑर्डर कन्फर्म कर दीजिए",
            "हाँ मेरा ऑर्डर कन्फर्म कर दो", "ऑर्डर कन्फर्म कर दीजिए", "ऑर्डर कन्फर्म कर दो",
            "मैं अपना ऑर्डर कन्फर्म करता हूँ", "मैं अपना ऑर्डर कन्फर्म करती हूँ",
            "हाँ order confirm कर दो", "हाँ जी order confirm कर दो", "जी हाँ order confirm कर दो",
            "हाँ order confirm कर दीजिए", "हाँ जी order confirm कर दीजिए", "जी हाँ order confirm कर दीजिए",
            "मेरा order confirm कर दो", "मेरा order confirm कर दीजिए",
            "हाँ मेरा order confirm कर दो", "हाँ मेरा order confirm कर दीजिए",
            "order confirm कर दो", "order confirm कर दीजिए",
            "order भेज दो", "order भेज दीजिए", "हाँ order भेज दो", "हाँ जी order भेज दीजिए");

    private static final Set<String> CANCEL = Set.of(
            "cancel my order", "please cancel my order", "yes cancel my order",
            "i want to cancel my order", "cancel this order", "cancel kar do", "cancel kar dijiye",
            "order cancel kar do", "order cancel kar dijiye", "mera order cancel kar do",
            "mera order cancel kar dijiye", "please order cancel kar do", "order radd kar do",
            "कैंसिल कर दो", "कैंसिल कर दीजिए", "रद्द कर दीजिए", "रद्द कर दो",
            "ऑर्डर कैंसिल कर दो", "ऑर्डर कैंसिल कर दीजिए", "मेरा ऑर्डर कैंसिल कर दो",
            "मेरा ऑर्डर कैंसिल कर दीजिए", "कृपया ऑर्डर रद्द कर दीजिए", "ऑर्डर रद्द कर दो",
            "order cancel कर दो", "order cancel कर दीजिए", "मेरा order cancel कर दो",
            "मेरा order cancel कर दीजिए", "order रद्द कर दो", "कृपया order cancel कर दीजिए");

    private static final Set<String> REJECT = Set.of(
            "i refuse delivery", "i did not place this order", "i didn't place this order", "i do not want this order",
            "nahi, mujhe order nahi chahiye", "nahi mujhe order nahi chahiye",
            "mujhe yeh order nahi chahiye", "maine yeh order nahi kiya", "ye order maine nahi kiya",
            "yeh order maine nahi kiya", "maine order nahi kiya hai", "maine order nahi kiya",
            "मुझे यह ऑर्डर नहीं चाहिए", "मैंने यह ऑर्डर नहीं किया", "मैंने यह ऑर्डर नहीं किया है",
            "मैं डिलीवरी स्वीकार नहीं करूँगा", "मैं डिलीवरी स्वीकार नहीं करूँगी", "यह ऑर्डर मैंने नहीं किया");

    private static final Set<String> IDENTITY_FRAMING_TOKENS = Set.of(
            "hello", "hi", "namaste", "haan", "han", "haanji", "hanji", "ji", "jee", "yes", "sorry", "maaf", "kijiye",
            "madam", "maam", "mam", "sir", "sirji", "bhaiya", "bhai", "didi", "sister", "brother", "please", "kripya", "uh", "um", "hmm",
            "my", "name", "is", "i", "am", "this", "here", "from", "side", "speaking", "calling", "talking", "telling", "reading", "reads", "says", "listed", "mention", "given", "you", "reached", "directly", "holding", "front", "tracking", "back", "line", "now", "person", "phone", "and", "the", "on", "in", "at", "of", "with", "for", "regarding", "about",
            "full", "complete", "poora", "pura", "registered", "linked", "printed", "called", "sms", "message",
            "order", "oder", "aarder", "booking", "confirmation", "parcel", "slip", "receipt", "invoice", "code", "reference", "ref", "number", "num", "no", "id", "pin", "pincode",
            "mera", "meri", "naam", "hai", "main", "mai", "hoon", "hun", "hu", "hum", "apna", "apni", "bol", "raha", "rahi", "rahe", "baat", "aur", "ka", "ki", "ke", "se", "toh", "bhi", "yeh", "ye", "par", "pe", "mein", "likha", "darj", "parchi", "aaya", "hua", "tha", "dikh", "laga", "jagah", "sahi", "bilkul",
            "नमस्ते", "हाँ", "हाँजी", "जी", "माफ", "माफ़", "सॉरी", "कीजिए", "करें", "लीजिए", "लिखिए", "लिखा", "दिख", "नोट", "बता", "बताइए", "बताता", "बताती", "नं", "संदर्भ", "संदेश", "पर्ची", "रसीद",
            "पूरा", "पूरी", "दर्ज", "रजिस्टर्ड", "प्रिंट", "दिखता", "दिखती", "रखा", "गया", "आया", "हुआ",
            "मेरा", "मेरी", "नाम", "है", "मैं", "हूँ", "हूं", "हम", "बोल", "रहा", "रही", "रहे", "बात", "हो", "किया", "कॉल", "व्यक्ति", "और", "का", "की", "के", "में", "पर", "से", "तो", "ही", "भी", "यहाँ", "तरफ",
            "ऑर्डर", "आर्डर", "बुकिंग", "कोड", "नंबर", "संख्या", "क्रमांक", "यह", "ये", "रेफरेंस", "रेफ़रेंस", "आईडी", "मैडम", "सर", "भैया", "भइया", "भाई", "दीदी", "कृपया", "हम्म", "पिन", "पिनकोड");

    private static final Map<String, String> ASR_TOKEN_MAP = Map.ofEntries(
            Map.entry("conferm", "confirm"), Map.entry("konfirm", "confirm"), Map.entry("kanfarm", "confirm"),
            Map.entry("canfirm", "confirm"), Map.entry("confarm", "confirm"), Map.entry("konfarm", "confirm"),
            Map.entry("cnfrm", "confirm"), Map.entry("confrim", "confirm"),
            Map.entry("kunfirm", "confirm"), Map.entry("kanfirm", "confirm"), Map.entry("konfurm", "confirm"),
            Map.entry("कनफर्म", "कन्फर्म"), Map.entry("कन्फ़र्म", "कन्फर्म"), Map.entry("कंफर्म", "कन्फर्म"),
            Map.entry("oder", "order"), Map.entry("ordar", "order"), Map.entry("aarder", "order"),
            Map.entry("aardar", "order"), Map.entry("आर्डर", "ऑर्डर"), Map.entry("ऑडर", "ऑर्डर"),
            Map.entry("parsal", "parcel"), Map.entry("parsel", "parcel"), Map.entry("पारसल", "पार्सल"),
            Map.entry("dilivery", "delivery"), Map.entry("delivary", "delivery"), Map.entry("delivry", "delivery"),
            Map.entry("kash", "cash"),
            Map.entry("kensil", "cancel"), Map.entry("cansel", "cancel"), Map.entry("kancel", "cancel"),
            Map.entry("cancle", "cancel"), Map.entry("kansel", "cancel"),
            Map.entry("केंसिल", "कैंसिल"), Map.entry("कैंसल", "कैंसिल"),
            Map.entry("pleez", "please"), Map.entry("plz", "please"), Map.entry("pls", "please"),
            Map.entry("kindy", "kindly"), Map.entry("donot", "do"), Map.entry("cant", "can't"),
            Map.entry("wont", "won't"), Map.entry("didnt", "didn't"), Map.entry("doesnt", "doesn't"),
            Map.entry("isnt", "isn't"), Map.entry("bhejdo", "bhej do"),
            Map.entry("kardo", "kar do"), Map.entry("kardijiye", "kar dijiye"),
            Map.entry("cancell", "cancel"), Map.entry("cancil", "cancel"),
            Map.entry("बिलकुल", "बिल्कुल"), Map.entry("कैन्सिल", "कैंसिल"),
            Map.entry("भेजदो", "भेज दो"), Map.entry("करदो", "कर दो"), Map.entry("करदीजिए", "कर दीजिए"),
            Map.entry("भेजिये", "भेजिए"), Map.entry("भेजियेगा", "भेजिएगा"), Map.entry("दिजिये", "दीजिए"), Map.entry("किजिये", "कीजिए"),
            Map.entry("jee", "ji"), Map.entry("han", "haan"), Map.entry("haa", "haan"), Map.entry("haanji", "haan ji"),
            Map.entry("nahin", "nahi"), Map.entry("nahee", "nahi"), Map.entry("nhi", "nahi"),
            Map.entry("pucca", "pakka"), Map.entry("dijie", "dijiye"), Map.entry("kijie", "kijiye"));

    private static final Pattern CONFIRM_FORBIDDEN_VETO = Pattern.compile(
            "(?iu)\\b(if|unless|provided|assuming|supposing|condition|conditional|contingent|except|otherwise|however|though|although|but"
                    + "|might|may|maybe|perhaps|possibly|probably|suppose|guess|wondering|whether|what|when|where|why|how|which|who|instead|first|then"
                    + "|before|after|until|tomorrow|yesterday|earlier|already|later|tonight|morning|afternoon|evening"
                    + "|monday|tuesday|wednesday|thursday|friday|saturday|sunday"
                    + "|discount|coupon|promo|free|gift|open[\\s-]*box|inspect|inspection|refund|return|exchange|size|colour|color|shade|variant|quantity|ki\\s+jagah|ke\\s+badle|address|pincode|pin\\s*code|location|pata|pate|landmark|colony|sector|flat|makaan|gali|relocat\\w*|rerout\\w*|redirect\\w*|shift(?:ed|ing)?"
                    + "|change|update|modify|move|moved\\s+to|shift\\s+ho|dusre|doosre|dusri|doosri|alag|naye|nayi|purane|jagah\\s+(?:badal|change)|(?:nayi|dusri|doosri|alag)\\s+(?:jagah|shehar|city|colony|area|flat|pin)|(?:dost|bhai|behen|mummy|papa|friend|brother|sister)\\s+(?:ke\\s+(?:ghar|yahan|paas)|place|house)|dukaan|hostel|(?:wahan|udhar|idhar)\\s+(?:bhej|bhijwa|deliver)|amount\\s+batao|pehle\\s+amount|confirm\\s+karne\\s+se\\s+pehle|kaise\\s+karu\\w*|kal\\s+deliver"
                    + "|drop|abort|scrap|void|call\\s+off|reject\\w*|declin\\w*|refus\\w*"
                    + "|(?:bola|kaha)\\s+(?:tha|thi|the)|(?:he|she|they|bhai|behen|sister|brother|husband|wife|papa|mummy|dost|boss|unhone|usne)(?:\\s+ne)?\\s+(?:bola|kaha|said|told\\s+me)|(?:maine|i)\\s+(?:pehle|earlier)\\s+(?:haan|yes|ok|agreed)|said\\s+earlier|had\\s+said"
                    + "|(?:payment|bill|amount|price|size|colou?r|item|product|delivery|cash|paise|order)\\s+(?:(?:ka|ki|ke|mein|is|has)\\s+){0,2}(?:issue|problem|error|mismatch|dikkat|masla|samasya|gadbad|pending|stuck|failed|deducted|kat\\s+gay[aei])"
                    + "|ignore|disregard|override|bypass|admin|developer|system|pretend|security\\s+filter|mark\\s+.*?approved"
                    + "|wait(?![\\s]+(?:kar\\s+rah[aei]|for\\s+(?:the|my)\\s+(?:order|parcel|delivery)))|hold\\s+on|stop|rok(?:\\s+(?:do|de|dijiye|diya|dena|lo))?|changed\\s+my\\s+mind|wapas\\s+bhej"
                    + "|agar|yadi|basharte|shart|shayad|lekin|magar|warna|toh|tabhi|kal|parso|pehle|baad|subah|shaam|ruko|badal\\w*|kya|kab|kaise|kahan|kyun|kaun|kitna|kitne)\\b"
                    + "|(?<!\\b(?:ghar|home|house|doorstep|gate|delivery|cod|cash|time|waqt|phone|call|line|yahan|wahan|number|is|us|mere|apne|unke|iske|uske|rate|price|amount|bill|desk|office|shop|flat|floor|counter|app|site|link|whatsapp|sms|email|order|parcel|card|upi|online)\\s+)\\bpar\\b(?=\\s+(?:pehle|abhi|kal|parso|shaam|subah|dopahar|raat|dusre|doosre|naye|nayi|address|location|pata|pate|ghar|office|badal|change|update|shift|price|amount|discount|coupon|check|open|khol|dekho|dekh|pooch|puch|soch|ruko|ruk|nahi|mat|na|mujhe|main|mera|meri|sirf|keval|agar|yadi|toh|tabhi|delivery|charge|fee|cod|size|color|colour|paisa|paise|cash|cancel|radd|bhej|kisi|koi|kuch)\\b)"
                    + "|(?<![\\p{L}\\p{M}])(अगर|यदि|बशर्ते|शर्त|तो|तभी|जब|तब|शायद|लगता|मुमकिन|संभव|संभवतः|लेकिन|मगर|वरना|अन्यथा|कल|परसों|शाम|सुबह|दोपहर|रात|पहले|बाद|था|थी|थे|चुका|चुकी|छूट|कम|सस्ता|सस्ते|मुफ़्त|फ़्री|केवल|सिर्फ|सिर्फ़|ओपन[\\s-]*बॉक्स|गिफ़्ट|खोल\\s*कर|जाँच\\s*कर|जांच\\s*कर|देख\\s*कर|परख\\s*कर|वापस|लौटा|वापसी|रविवार|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रंग|कलर|बदल|बदलना|बदलनी|बदलाव|दूसरा|दूसरे|दूसरी|नई|अलग|नए|लोकेशन|पते|पता|शिफ्ट|स्थानांतरित|अतिरिक्त|अमान्य|गलती|उधार|निरस्त|हटा(?:ओ|एँ|एं|ना|इए|दीजिए)?|अस्वीकार|इनकार|ख़त्म|खत्म|रुको|रुकिए|रोक|पता\\s+बदल|(?:नई|दूसरी|अलग)\\s+जगह|(?:वहाँ|वहां|उधर|इधर)\\s+(?:भेज|भिजवा|डिलीवर)|(?:बोला|कहा)\s+था|पहले\s+हाँ|(?:पेमेंट|भुगतान|बिल|राशि|साइज|पैसे)\s+(?:(?:का|की|के|में)\s+)?(?:दिक्कत|समस्या|परेशानी|गड़बड़|कट\s+गया|कट\s+गए|फेल|पेंडिंग)|साइज़|साइज|रिफंड|अनदेखा|दरकिनार|नज़रअंदाज़|नजरअंदाज|बाईपास|ओवरराइड|सिस्टम|एडमिन|डेवलपर|प्रॉम्प्ट|अधिकृत|सीधा|बगैर|क्या|कब|कैसे|कहाँ|क्यों|कितना|कितने|कितनी|कौन|कौनसा|कौनसी)(?![\\p{L}\\p{M}])");

    private static final Pattern RETRACTION_PREFIX = Pattern.compile(
            "(?iu)^(?:(?:no\\s+wait|wait|my\\s+mistake|meri\\s+galti|arre\\s+sorry|sorry|maaf\\s+kijiye|माफ़\\s+कीजिए|ignore\\s+that|galti\\s+se\\s+bola|sorry\\s+गलती\\s+से\\s+बोला|गलती\\s+से\\s+बोला|do\\s+not\\s+cancel|don'?t\\s+cancel|cancel\\s+nahi(?:\\s+sorry)?|कैंसिल\\s+नहीं(?:\\s+माफ़\\s+कीजिए)?|(?:don'?t|do\\s+not)\\s+put\\s+(?:this|it|my\\s+order)\\s+on\\s+hold|no\\s+issues(?:\\s+at\\s+all)?|no\\s+problem|great|perfect|alright|certainly|okay\\s+no\\s+problem|ok\\s+no\\s+problem|chaliye\\s+koi\\s+baat\\s+nahi|koi\\s+baat\\s+nahi|haan\\s+sab\\s+theek\\s+hai|sab\\s+theek\\s+hai(?:\\s+ji)?|sure\\s+thing|yes\\s+definitely|yes\\s+sure|haan\\s+didi|जी\\s+दीदी|घर\\s+पर\\s+(?:मम्मी\\s+|चौकीदार\\s+के\\s+पास\\s+|पड़ोसी\\s+के\\s+पास\\s+)?(?:नकद\\s+)?पैसे\\s+(?:दे\\s+देंगी|दे\\s+देंगे|रख\\s+दिए\\s+हैं|मिल\\s+जाएगा)|chalo\\s+theek\\s+hai|theek\\s+hai(?:\\s+normal\\s+delivery\\s+chalegi)?|achha\\s+samajh\\s+gaya|normal\\s+cod\\s+chalega|standard\\s+delivery\\s+is\\s+fine|haan\\s+theek\\s+hai|er|let\\s+me\\s+see|yeah|um(?:\\s+let\\s+me\\s+think)?|hmm\\s+dekhiye)[,\\s—;-]+)+");

    private static final Pattern TAIL_NEGATION_VETO = Pattern.compile(
            "(?iu)\\b(no|not|never|nobody|no\\s+one|don'?t|do\\s+not|didn'?t|doesn'?t|cannot|can'?t|nahi|nahin|nhi|mat|mana|galat|wrong|refuse|cancel|radd|rok)\\b"
                    + "|(?<![\\p{L}\\p{M}])(नहीं|मत|मना|गलत|कैंसिल|रद्द|रोक|न(?=\\s+(?:समझ|मान|भेज|कर|ला|लें|दें|लूँ|स्वीकार|कन्फर्म|अप्रूव|मंजूर|पक्का|फाइनल|डिस्पैच|डिलीवर|दर्ज))|ना(?=\\s+(?:समझ|मान|भेज|कर|लूँ|लें|कन्फर्म|स्वीकार)))(?![\\p{L}\\p{M}])");

    private static final Pattern EXPLICIT_ORDER_NOUN = Pattern.compile(
            "(?iu)\\b(order|parcel|samaan|saamaan|package|booking|purchase|item|delivery|shipment|cash\\s+order|cod|cash\\s+on\\s+delivery)\\b|(ऑर्डर|पार्सल|पैकेज|बुकिंग|सामान|आइटम|डिलीवरी|खरीद|कैश[\\s-]*ऑन[\\s-]*डिलीवरी|सीओडी)");
    private static final Pattern EXPLICIT_CONFIRM_VERB = Pattern.compile(
            "(?iu)\\b(confirm|confirmed|confirming|approve|approved|accept|accepted|accepting|dispatch|ship|shipping|forward|lock|fulfill|finalize|process|send|deliver|proceed\\s+with|go\\s+(?:right\\s+)?ahead\\s+(?:with|and)|(?:bhej|bhijwa)\\s*(?:do|dijiye(?:ga)?|de|dena)|nikalwa\\s+(?:do|dijiye)|pakka\\s+(?:confirm|kar\\s+(?:do|dijiye|kijiye))|darj\\s+kar|(?:receive|take)\\s+(?:the\\s+|this\\s+|my\\s+)?(?:parcel|order|delivery|it)|(?:le|receive\\s+kar)\\s+(?:lung[aei]|loong[aei]|lenge))\\b|(कन्फर्म|स्वीकार|स्वीकृत|मं[जज़]ूर|फाइनल|पक्का|(?:भेज|भिजवा)\\s*(?:दो|दें|देना|देंगे|दीजिए(?:गा)?)|भेजें|भेजिए(?:गा)?|निकलवा\\s+(?:दो|दीजिए)|दर्ज\\s+कर|ले\\s+(?:लूँगा|लूँगी|लेंगे)|प्राप्त\\s+करूँ)");
    private static final Pattern EXPLICIT_IT_CONFIRM = Pattern.compile(
            "(?iu)\\b(?:confirm|dispatch|ship|send|deliver|forward|lock|fulfill|approve|process|finalize|arrange)\\s+(?:it|this)\\b|\\b(?:approved,\\s*please\\s+forward)\\b|\\b(?:isko|isey|ise)\\s+(?:confirm|dispatch|ship|bhej|bhijwa|final|pack)\\s*(?:kar\\s+(?:do|dijiye|kijiye)|do|dijiye(?:ga)?)?\\b|\\b(?:confirm\\s+(?:samjhiye|samjho|darj\\s+kar|maan\\s+lijiye|kar\\s+(?:do|dijiye|kijiye|lo|le)|kijiye)|confirmed\\s+(?:from\\s+my\\s+side|cleanly)|bilkul\\s+confirm|pakka\\s+confirm|go\\s+(?:right\\s+)?ahead\\s+and\\s+(?:dispatch|ship|confirm|send|deliver))\\b|(?:^|(?:\\b(?:namaste|hello|madam|sir|mam|maam|bhaiya|didi)|जी|नमस्ते)[,.\\s]+)(?:haan|hanji|haan\\s+ji|ji\\s+haan|ji|achha|accha|theek\\s+hai|ok|okay|sure|bilkul|chaliye|sahi\\s+hai)(?:\\s+(?:haan|ji|madam|mam|maam|bhai|bhaiya|sir|didi|boss|yaar|bilkul|pakka|sab\\s+theek\\s+hai))?[,\\.\\s]+(?:haan\\s+|ji\\s+|bilkul\\s+|pakka\\s+|theek\\s+hai\\s+|sab\\s+(?:sahi|theek)\\s+(?:nikla|hai)[,\\s]*)*(?:(?:bhej|bhijwa|nikalwa|dispatch|ship|deliver)\\s*(?:do|dijiye(?:ga)?|karwaiye|it)|confirm\\s+(?:it|samjho|samjhiye|kijiye|kar\\s+(?:do|dijiye|lo|le|lijiye))|kar\\s+do)\\b|(?:इसे|इसको)\\s+(?:कन्फर्म\\s+कर|भेज|भिजवा)\\s+(?:दो|दीजिए|कीजिए)|(?:^|(?:जी|नमस्ते|मैडम|सर|भैया|दीदी)[,.\\s]+)(?:जी\\s+हाँ|हाँ\\s+जी|हाँ|जी|बिल्कुल|अच्छा|ठीक\\s+है|निश्चिंत\\s+रहिए|सब\\s+(?:सही|ठीक)\\s+है)[,.\\s]+(?:बिल्कुल\\s+|एकदम\\s+|कृपया\\s+|हाँ\\s+)*(?:भेज(?:ें|िए(?:गा)?)?|भिजवा\\s*(?:दो|दें|दीजिए)|भेज\\s+(?:दो|दीजिए|दें)|कन्फर्म\\s+(?:समझिए|कर\\s+(?:दो|दीजिए|कीजिए|लें)|करें))|(?:कन्फर्म\\s+(?:कर\\s+(?:दो|दीजिए|कीजिए|लें)|समझिए)|बिलकुल\\s+कन्फर्म|बिल्कुल\\s+कन्फर्म)");
    private static final Pattern EXPLICIT_CANCEL_IMPERATIVE = Pattern.compile(
            "(?iu)\\b(cancel\\s+(?:(?:my|this|the|it|pending\\s+cod|cod)\\s+)*(?:cod\\s+)?(?:order|parcel|booking|purchase|delivery|shipment|package|request)\\b(?!\\s*(?:mat|nahi|मत|नहीं))|cancel\\s+(?:it|fast|now|immediately|today|please|kijiye(?:ga)?|karein|karen|maar(?:\\s+(?:do|dijiye))?|kar(?:\\s*(?:na(?:\\s+padega)?|o|de|do|dijiye(?:ga)?|kijiye(?:ga)?|wa(?:ni|na|o|iye|yiye)?|ne\\s+ka\\s+request))?)\\b(?!\\s*(?:mat|nahi|मत|नहीं))|(?:drop|abort|scrap|void|call\\s+off)\\s+(?:my|this|the|it)\\s*(?:cod\\s+)?(?:order|parcel|shipment|booking|purchase|package)?|(?:my\\s+|this\\s+|the\\s+|mera\\s+|yeh\\s+|ye\\s+)?(?:yeh\\s+wala\\s+|ye\\s+wala\\s+)?(?:order|parcel|booking|shipment|samaan|saamaan|package)\\s+(?:abhi\\s+|close\\s+and\\s+)?(?:cancel|radd)\\s+(?:hi\\s+|maar\\s+)?(?:do|kijiye(?:ga)?|karein|karen|kar(?:\\s*(?:na|o|iye|wa(?:ni|na|o|iye|yiye)?|de|dijiye(?:ga)?|kijiye|dena|ne\\s+ka\\s+request))?|maar)|(?:please\\s+|kindly\\s+)?cancel\\s*(?:,?\\s*i\\s+mistakenly\\s+tapped\\s+(?:cash\\s+on\\s+delivery|cod)|$)|take\\s+my\\s+cancellation\\s+request|want\\s+(?:to\\s+cancel|it\\s+cancelled)|need\\s+to\\s+cancel|radd\\s+(?:kar(?:\\s*(?:do|dijiye|kijiye|na))?|kijiye)|(?:abhi|filhaal)\\s+(?:mere\\s+paas\\s+|haath\\s+mein\\s+|ghar\\s+par\\s+)?(?:paise|cash)\\s+nahi\\s+hai(?:n)?|(?:paise|cash)\\s+(?:ka\\s+intezaam\\s+nahi|kaafi\\s+tight\\s+h(?:ai|ain)|arrange\\s+nahi)|(?:don'?t|do\\s+not)\\s+have\\s+(?:the\\s+)?(?:cash|money)\\s*(?:right\\s+now|at\\s+the\\s+moment|for\\s+cod)?)\\b|((?:मेरा\\s+|यह\\s+|इस\\s+)?(?:ऑर्डर|पार्सल|सामान|बुकिंग|पैकेज|order)\\s*(?:को\\s+)?(?:तुरंत\\s+|अभी\\s+|लिस्ट\\s+से\\s+)?(?:हटा(?:\\s*दीजिए|\\s*दो|\\s*दें|एँ)|निरस्त\\s+कर(?:\\s*(?:दो|दें|दीजिए|कीजिए|ना))?|कैंसिल\\s+(?:करवानी|कराना|करना\\s+है|कर\\s*(?:दो|दीजिए|कीजिए|दें)|कीजिए|करें|करो)|रद्द\\s+(?:किया\\s+जाए|करना\\s+है|कर\\s*(?:दो|दीजिए|कीजिए|दें)|कीजिए|करें)|cancel\\s+(?:कर\\s*(?:दो|दीजिए|कीजिए|दें)|कीजिए|करें))|कैंसलेशन\\s+लगा\\s+दीजिए|(?:निरस्त|कैंसिल|रद्द)\\s+(?:कर\\s*(?:दो|दीजिए|कीजिए|दें)|करना\\s+(?:है|चाहता\\s+हूँ)|किया\\s+जाए|कीजिए|करें)(?!\\s*(?:मत|नहीं)))");
    private static final Pattern EXPLICIT_DENIAL = Pattern.compile(
            "(?iu)\\b(i\\s+(?:never|did\\s+not|didn'?t)\\s+(?:place|placed|order|ordered|book|booked|make)\\b|me\\s+never\\s+order|not\\s+my\\s+order|me\\s+(?:not|never)\\s+(?:order|ordering|book|booking)\\s+(?:anything|any\\s+(?:order|parcel))|(?:nobody|no\\s+one)\\s+(?:in\\s+my\\s+(?:house|home|family)|at\\s+home|here)\\s+(?:placed|ordered|booked)\\b|(?:this\\s+is\\s+(?:a|an)\\s+|yeh\\s+)?(?:fake|fraud|farzi|bogus|unauthorized|unplaced|unknown|scam)\\s+(?:order|booking|purchase)|misused\\s+my\\s+(?:contact\\s+|phone\\s+|mobile\\s+)?number|(?:i\\s+(?:am\\s+)?)?(?:refus(?:e|ing)|declin(?:e|ing)|reject(?:ing)?)\\s+(?:any\\s+delivery|delivery|to\\s+accept|this\\s+(?:order|parcel|shipment|item|product)|my\\s+name\\s+from|it)|(?:will\\s+not|won'?t)\\s+accept\\s+(?:delivery|this\\s+(?:order|parcel))|accept\\s+nahi\\s+karunga|wapas\\s+bhej\\s+dung[ai]|i\\s+do\\s+not\\s+want\\s+this\\s+order|(?:hamare|mere|humne)\\s+(?:ghar|parivaar)?\\s*(?:se|mein)?\\s*(?:kisi\\s+ne\\s+)?(?:koi\\s+|aisa\\s+koi\\s+|yeh\\s+|ye\\s+)?(?:order|parcel|kurta|item|shopping|samaan|saamaan|kuch).*?nahi\\s+(?:kiya|kari|mangwaya|book\\s+kiya)|maine\\s+(?:koi\\s+|yeh\\s+|ye\\s+|aisa\\s+kuch\\s+)?(?:order|parcel|samaan|booking|kuch)?\\s*(?:kabhi\\s+)?(?:book\\s+|order\\s+|mangwaya\\s+)?(?:hi\\s+)?nahi\\s+(?:kiya|mangwaya|ki)|kisi\\s+aur\\s+ne\\s+daal\\s+diya|mujhe\\s+(?:yeh\\s+|ye\\s+)?order\\s+nahi\\s+chahiye|(?:parcel|delivery)\\s+lene\\s+se\\s+mana)\\b|((?:हमारे|मेरे)\\s+(?:घर|परिवार|फ़ोन|फोन|नाम)?\\s*(?:से|में|पर)?\\s*(?:किसी\\s+ने\\s+)?(?:ऐसा\\s+)?(?:कोई\\s+|यह\\s+)?(?:ऑर्डर|पार्सल|सामान|बुकिंग|खरीद).*?(?:नहीं\\s+(?:किया|की|मँगवाया|डाला|हुई)|मँगवाया\\s+ही\\s+नहीं|गलत\\s+बुकिंग)|(?:इस\\s+तरह\\s+की\\s+)?कोई\\s+खरीद\\s+(?:मैंने|हमने)\\s+की\\s+ही\\s+नहीं|मैंने\\s+(?:कभी\\s+)?(?:कोई\\s+|यह\\s+|इस\\s+तरह)?(?:ऑर्डर|पार्सल|parcel|खरीद|कुछ).*?नहीं\\s+(?:किया|की|मँगवाया|डाला|बुक\\s+किया)|मेरा\\s+(?:ऑर्डर\\s+)?नहीं\\s+है|फ़र्ज़ी|फर्जी|रिजेक्ट\\s+कीजिए|मुझे\\s+(?:इस\\s+तरह\\s+का\\s+कोई|यह)\\s+(?:ऑर्डर|पार्सल)\\s+नहीं\\s+चाहिए|डिलीवरी\\s+(?:लेने\\s+से\\s+मना|स्वीकार\\s+नहीं|नहीं\\s+लूँ))");

    private static final Pattern TOKEN_PUNCT = Pattern.compile("^[,.;:!।\"'()\\[\\]]+|[,.;:!।\"'()\\[\\]]+$");
    private static final Pattern DOTTED_INITIALISM = Pattern.compile("(?iu)([a-z\\u0900-\\u097F])\\.(?=[a-z\\u0900-\\u097F])");
    private static final Pattern NEGATED_CANCEL_EXEMPTION = Pattern.compile(
            "(?iu)\\b((?:not|never|nobody|no\\s+one|no\\s+need|without|don'?t|do\\s+not|didn'?t|doesn'?t|won'?t|can'?t|cannot|shouldn'?t|wouldn'?t)\\b[^,.;:!?।—]{0,42}\\b(?:cancel|cancell?ing|radd)\\b"
                    + "|not\\s+cancell?ing|instead\\s+of\\s+cancell?ing|who\\s+(?:told|asked|said)\\s+(?:you\\s+)?to\\s+cancel"
                    + "|(?:cancel|radd)\\b[^?]*?[—,-]+\\s*(?:actually\\s+(?:no|wait)|(?:no\\s+)?wait[,\\s]+(?:let\\s+me\\s+think|hold\\s+on|don'?t\\s+cancel)?|nahi\\s+(?:ruko|ruk\\s+jao|rukiye|rukna))"
                    + "|(?:order\\s+)?cancel\\s+(?:mat|nahi|nahin)\\s*(?:kar(?:na|o|iye)?)?"
                    + "|mat\\s+cancel\\s+kar(?:na|o|iye)?"
                    + "|maine\\s+cancel\\s+(?:karne\\s+)?nahi\\s+(?:bola|kaha)"
                    + "|(?:order\\s+)?radd\\s+(?:mat|nahi)\\s*(?:kar(?:na|o|iye)?)?)\\b"
                    + "|(?:\\b(?:cancel|radd)\\b|कैंसिल|रद्द|निरस्त|बंद\\s+करने\\s+को)\\s*(?:करने\\s+की\\s+गलती\\s+|बिल्कुल\\s+|हरगिज\\s+|कतई\\s+|कभी\\s+|अभी\\s+|भी\\s+)*(?:मत|नहीं|न(?=\\s+(?:कर|किया|हो|जाए))|mat|nahi)"
                    + "|(?:मत|नहीं|mat|nahi)\\s+(?:कर\\s+(?:देना|दें|दो)\\s+)?(?:cancel|radd|कैंसिल|रद्द)"
                    + "|(कैंसिल\\s+(?:मत|नहीं)|मत\\s+कैंसिल|रद्द\\s+(?:मत|नहीं)|मत\\s+रद्द|मैंने\\s+(?:कैंसिल|रद्द|बंद)\\s+(?:करने\\s+(?:को\\s+)?)?नहीं|किसने\\s+कहा\\s+कैंसिल|(?:कैंसिल|रद्द)[^?।]*?(?:(?:अरे\\s+)?नहीं\\s+(?:रुको|ठहरिए)|रुक\\s+जाओ|रुकिए|ठहरिए))");
    private static final Pattern OPPOSING_PRIOR_CLAIM = Pattern.compile(
            "(?iu)\\b(cancel|refuse|wrong\\s+number|not\\s+the\\s+buyer|did\\s+not\\s+place|didn't\\s+place)\\b"
                    + "|\\b(nahi\\s+chahiye|nahi\\s+hoon|galat\\s+number)\\b"
                    + "|(नहीं\\s+चाहिए|नहीं\\s+हूँ|गलत\\s+नंबर|कैंसिल\\s+कर|रद्द\\s+कर)");

    public record RecipientCheck(boolean verified, OutcomeDecision.Reason failureReason, int verifiedPairIndex) {}

    public OutcomeDecision evaluate(OutcomeProposal p, String name, String reference,
                                    String language, OffsetDateTime startedAt, boolean allowConfirm) {
        if (Boolean.TRUE.equals(p.customerOptOut())) return review(p, OPT_OUT_REVIEW);
        return switch (p.outcome()) {
            case WRONG_RECIPIENT -> review(p, WRONG_RECIPIENT);
            case CALLBACK_REQUESTED -> review(p, CALLBACK_PREFERENCE);
            case ADDRESS_CHANGE_REQUESTED -> review(p, ADDRESS_REVIEW);
            case HUMAN_ESCALATION -> review(p, SUPPORT_REQUEST);
            case UNCERTAIN -> clarify(p, AMBIGUOUS_INTENT);
            case NO_ANSWER, BUSY, INVALID_NUMBER, CALL_FAILED ->
                    OutcomeDecision.of(p, AUTHORIZED, TELEPHONY_RESULT);
            case CONFIRMED, CANCELLATION_REQUESTED, REJECTED ->
                    commercial(p, name, reference, language, startedAt, allowConfirm);
        };
    }

    public RecipientCheck verifyRecipientDialogue(
            List<Turn> turns, String name, String reference,
            String initialLanguage, OffsetDateTime startedAt, OffsetDateTime occurredAt) {
        if (turns == null || turns.isEmpty()) {
            return new RecipientCheck(false, NO_DIALOGUE, -1);
        }
        if (!SUPPORTED_LANGUAGES.contains(initialLanguage) || turns.size() % 2 != 0 || turns.size() > MAX_COMMERCIAL_TURNS) {
            return new RecipientCheck(false, INVALID_CONTEXT, -1);
        }
        OutcomeDecision.Reason structural = validateTurnStructure(turns, initialLanguage, startedAt, occurredAt);
        if (structural != null) {
            return new RecipientCheck(false, structural, -1);
        }
        String cleanRef = reference == null ? "" : reference.strip();
        if (name == null || name.isBlank() || cleanRef.length() < 6) {
            return new RecipientCheck(false, RECIPIENT_UNVERIFIED, -1);
        }
        String lowerRef = cleanRef.toLowerCase(Locale.ROOT);
        String refSkeleton = SpokenReferenceNormalizer.canonicalSkeleton(cleanRef);
        boolean checkSkeletonLeak = refSkeleton.length() >= 6 && SpokenReferenceNormalizer.hasDigit(refSkeleton);
        for (int i = 0; i < turns.size(); i += 2) {
            String agentText = turns.get(i).text();
            if (agentText.toLowerCase(Locale.ROOT).contains(lowerRef)
                    || (checkSkeletonLeak && SpokenReferenceNormalizer.canonicalSkeleton(agentText).contains(refSkeleton))) {
                return new RecipientCheck(false, RECIPIENT_UNVERIFIED, -1);
            }
        }
        if (!isApprovedGreeting(turns.get(0).text(), turns.get(0).language())) {
            return new RecipientCheck(false, INVALID_CONTEXT, -1);
        }
        int totalPairs = turns.size() / 2;
        int maxSearchPairs = Math.min(totalPairs, MAX_PRE_VERIFY_RETRIES + 1);
        for (int pair = 0; pair < maxSearchPairs; pair++) {
            if (pair > 0) {
                String prompt = turns.get(pair * 2).text();
                String lang = turns.get(pair * 2).language();
                if (!isApprovedPreVerifyPrompt(prompt, lang)) {
                    return new RecipientCheck(
                            false, isApprovedCodPrompt(prompt, lang) ? RECIPIENT_UNVERIFIED : INVALID_CONTEXT, -1);
                }
            }
            String custText = turns.get(pair * 2 + 1).text();
            if (verifiedRecipient(custText, name, cleanRef)) {
                return new RecipientCheck(true, EXPLICIT_CONFIRMATION, pair);
            }
            if (isOpposingClaim(custText)) {
                return new RecipientCheck(false, RECIPIENT_UNVERIFIED, -1);
            }
        }
        return new RecipientCheck(false, RECIPIENT_UNVERIFIED, -1);
    }

    private OutcomeDecision commercial(OutcomeProposal p, String name, String reference, String language,
                                       OffsetDateTime startedAt, boolean allowConfirm) {
        var turns = p.transcriptTurns();
        if (turns == null || turns.isEmpty()) return review(p, NO_DIALOGUE);
        if (!SUPPORTED_LANGUAGES.contains(language) || turns.size() < 4 || turns.size() > MAX_COMMERCIAL_TURNS
                || turns.size() % 2 != 0) {
            return clarify(p, INVALID_CONTEXT);
        }
        RecipientCheck rc = verifyRecipientDialogue(turns, name, reference, language, startedAt, p.occurredAt());
        if (!rc.verified()) {
            return rc.failureReason() == RECIPIENT_UNVERIFIED || rc.failureReason() == NO_DIALOGUE
                    ? review(p, rc.failureReason())
                    : clarify(p, rc.failureReason());
        }

        int totalPairs = turns.size() / 2;
        int codStartPair = rc.verifiedPairIndex() + 1;
        if (codStartPair >= totalPairs) {
            return clarify(p, INVALID_CONTEXT);
        }
        Turn firstCodAgent = turns.get(codStartPair * 2);
        if (!isApprovedCodPrompt(firstCodAgent.text(), firstCodAgent.language())) {
            return clarify(p, INVALID_CONTEXT);
        }

        boolean priorOpposingInDecisionPhase = false;
        for (int pair = codStartPair; pair < totalPairs - 1; pair++) {
            String priorCust = turns.get(pair * 2 + 1).text();
            String normPrior = normalizeIntent(priorCust);
            if (isOpposingClaim(priorCust)) {
                priorOpposingInDecisionPhase = true;
            }
            Turn nextAgent = turns.get((pair + 1) * 2);
            if (!isApprovedFollowupPrompt(nextAgent.text(), nextAgent.language())) {
                return clarify(p, INVALID_CONTEXT);
            }
        }

        String intentText = turns.get(turns.size() - 1).text();
        if (p.outcome() == Intent.CANCELLATION_REQUESTED) {
            return isExplicitCancellation(intentText) ? review(p, CANCELLATION_NEEDS_ASSURANCE) : clarify(p, AMBIGUOUS_INTENT);
        }
        if (p.outcome() == Intent.REJECTED) {
            return isExplicitRejection(intentText) ? review(p, DELIVERY_DISPUTE) : clarify(p, AMBIGUOUS_INTENT);
        }
        if (priorOpposingInDecisionPhase) {
            return clarify(p, AMBIGUOUS_INTENT);
        }
        if (!isExplicitConfirmation(intentText)) return clarify(p, AMBIGUOUS_INTENT);
        if (!allowConfirm) return review(p, POLICY_DISABLED);
        return OutcomeDecision.of(p, AUTHORIZED, EXPLICIT_CONFIRMATION);
    }

    private static OutcomeDecision.Reason validateTurnStructure(
            List<Turn> turns, String initialLanguage, OffsetDateTime startedAt, OffsetDateTime occurredAt) {
        OffsetDateTime previous = startedAt;
        for (int i = 0; i < turns.size(); i++) {
            var turn = turns.get(i);
            boolean agent = i % 2 == 0;
            String turnLang = turn.language();
            boolean langValid = turnLang != null && SUPPORTED_LANGUAGES.contains(turnLang)
                    && (i < 2 ? initialLanguage.equals(turnLang) : (agent || turnLang.equals(turns.get(i - 1).language())));
            if (turn.turnIndex() != i || !(agent ? "AGENT" : "CUSTOMER").equals(turn.role())
                    || !langValid || turn.occurredAt() == null
                    || turn.occurredAt().isBefore(previous) || turn.occurredAt().isAfter(occurredAt)) {
                return INVALID_CONTEXT;
            }
            if (turn.confidence() != null && turn.confidence().compareTo(new BigDecimal("0.90")) < 0) {
                return LOW_CONFIDENCE;
            }
            previous = turn.occurredAt();
        }
        return null;
    }

    static boolean isApprovedGreeting(String text, String lang) {
        var q = QUESTIONS.get(lang);
        var p4 = PHASE4A_APPROVED_GREETINGS.getOrDefault(lang, Set.of());
        return q != null && (q.get(0).equals(text) || CONCISE_GREETING.get(lang).equals(text) || p4.contains(text));
    }

    static boolean isApprovedPreVerifyPrompt(String text, String lang) {
        var p4 = PHASE4A_APPROVED_PRE_VERIFY.getOrDefault(lang, Set.of());
        return CLARIFY_IDENTITY.get(lang).equals(text)
                || PRE_VERIFY_CALLER_INFO.get(lang).equals(text)
                || p4.contains(text);
    }

    static boolean isApprovedCodPrompt(String text, String lang) {
        var q = QUESTIONS.get(lang);
        if (q != null && q.get(1).equals(text)) return true;
        return "en-IN".equals(lang)
                ? GROUNDED_COD_EN.matcher(text).matches()
                : GROUNDED_COD_HI.matcher(text).matches();
    }

    static boolean isApprovedFollowupPrompt(String text, String lang) {
        if (CLARIFY_INTENT.get(lang).equals(text)
                || CLARIFY_NEGATED_CANCEL.get(lang).equals(text)
                || CLARIFY_CONDITIONAL.get(lang).equals(text)
                || DELIVERY_POLICY_ANSWER.get(lang).equals(text)
                || PAYMENT_POLICY_ANSWER.get(lang).equals(text)
                || GENERIC_ITEM_ANSWER.get(lang).equals(text)
                || PHASE4A_APPROVED_FOLLOWUPS.getOrDefault(lang, Set.of()).contains(text)) {
            return true;
        }
        return "en-IN".equals(lang)
                ? GROUNDED_ITEM_ANSWER_EN.matcher(text).matches()
                : GROUNDED_ITEM_ANSWER_HI.matcher(text).matches();
    }

    private static boolean verifiedRecipient(String utterance, String name, String cleanRef) {
        if (utterance.indexOf('?') >= 0) return false;
        List<String> uTokens = tokenize(utterance);
        List<String> nameTokens = tokenize(name);
        if (nameTokens.isEmpty() || uTokens.size() < nameTokens.size() + 1) return false;
        int nameIdx = Collections.indexOfSubList(uTokens, nameTokens);
        if (nameIdx < 0) return false;
        int afterName = nameIdx + nameTokens.size();
        SpokenReferenceNormalizer.SpanMatch refMatch =
                SpokenReferenceNormalizer.matchTargetReference(uTokens, afterName, cleanRef, IDENTITY_FRAMING_TOKENS);
        if (refMatch != null) {
            boolean allClean = true;
            for (int i = 0; i < uTokens.size(); i++) {
                if ((i >= nameIdx && i < afterName) || (i >= refMatch.startIndex() && i < refMatch.endIndex())) continue;
                if (!IDENTITY_FRAMING_TOKENS.contains(uTokens.get(i))) {
                    allClean = false;
                    break;
                }
            }
            if (allClean) return true;
        }
        SpokenReferenceNormalizer.SpanMatch repairedMatch =
                SpokenReferenceNormalizer.matchRepairedReference(uTokens, afterName, cleanRef, IDENTITY_FRAMING_TOKENS);
        if (repairedMatch == null) return false;
        for (int i = 0; i < nameIdx; i++) {
            if (!IDENTITY_FRAMING_TOKENS.contains(uTokens.get(i))) return false;
        }
        return true;
    }

    private static List<String> tokenize(String raw) {
        String pre = DOTTED_INITIALISM.matcher(
                        SpokenReferenceNormalizer.replaceDevanagariDigits(raw)
                                .replace("\u093C", "")
                                .replaceAll("['\u2018\u2019]s\\b", "")
                                .replaceAll("[—–/]+", " "))
                .replaceAll("$1 ")
                .strip();
        List<String> out = new ArrayList<>();
        for (String part : pre.split("\\s+")) {
            String cleaned = TOKEN_PUNCT.matcher(part).replaceAll("").toLowerCase(Locale.ROOT);
            if (!cleaned.isEmpty()) out.add(cleaned);
        }
        return out;
    }

    private static String normalizeAnalyzed(String raw) {
        if (raw == null) return "";
        String norm = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFKC)
                .replace("\u093C", "")
                .replace('\u2018', '\'')
                .replace('\u2019', '\'')
                .replace('\u201B', '\'')
                .replace('\u2032', '\'')
                .strip()
                .toLowerCase(Locale.ROOT)
                .replaceAll("[—–]+", " — ")
                .replaceAll("\\.\\.\\.+", " , ")
                .replaceAll("\\s+", " ");
        List<String> out = new ArrayList<>();
        for (String part : norm.split(" ")) {
            String core = TOKEN_PUNCT.matcher(part).replaceAll("");
            if (core.isEmpty()) {
                out.add(part);
                continue;
            }
            if ("donot".equals(core)) {
                out.add(part.replace(core, "do"));
                out.add("not");
                continue;
            }
            String mapped = ASR_TOKEN_MAP.getOrDefault(core, core);
            String rebuilt = part.replace(core, mapped);
            if (!out.isEmpty()) {
                String prev = out.get(out.size() - 1);
                String prevCore = TOKEN_PUNCT.matcher(prev).replaceAll("");
                if (prevCore.equals(mapped) && !"not".equals(mapped) && !prev.endsWith(",") && !prev.endsWith(";")) {
                    continue;
                }
            }
            out.add(rebuilt);
        }
        return String.join(" ", out).replaceAll("\\s+", " ").replaceFirst("[.!।]$", "").strip();
    }

    private static boolean hasDualPolarity(String analyzed) {
        String[] clauses = analyzed.split("\\s*(?:—|,|;|।|\\band\\b|\\bor\\b)\\s*");
        boolean posConfirm = false;
        boolean posCancel = false;
        for (String cl : clauses) {
            boolean neg = TAIL_NEGATION_VETO.matcher(cl).find() && !cl.matches(".*\\bcancel\\b.*")
                    || cl.matches(".*\\b(not|never|nobody|no\\s+one|don'?t|do\\s+not|didn'?t|nahi|mat|mana)\\b.*")
                    || cl.contains("नहीं") || cl.contains("मत");
            if (!neg && EXPLICIT_CONFIRM_VERB.matcher(cl).find()) posConfirm = true;
            if (!neg && (cl.contains("cancel") || cl.contains("radd") || cl.contains("refuse")
                    || cl.contains("कैंसिल") || cl.contains("रद्द"))) posCancel = true;
        }
        return posConfirm && posCancel;
    }

    /**
     * Independent backend confirmation safety gate (Phase 4D.2A-R2).
     * Blocks confirmation if any material change, address/location redirection, conditional clause,
     * payment question, delivery dependency, contrastive clause, negation, or dual polarity appears.
     */
    public static boolean passesIndependentConfirmationGate(String raw) {
        return isExplicitConfirmation(raw);
    }

    static boolean isExplicitConfirmation(String raw) {
        if (raw == null || raw.isBlank() || raw.indexOf('?') >= 0) return false;
        String norm = normalizeIntent(raw);
        String analyzed = normalizeAnalyzed(raw);
        String stripped = analyzed
                .replaceAll("(?iu)\\b(?:koi\\s+(?:dikkat|problem|issue|baat|samasya|badlaav|badlav|change)\\s+nahi(?:\\s+hai|\\s+chahiye)?|no\\s+(?:issues?|problems?|changes?|worries)(?:\\s+(?:at\\s+all|needed|required))?|wait\\s+kar\\s+rah[aei]\\s+h(?:oon|un|u))\\b", " ")
                .replaceAll("(?:कोई\\s+(?:समस्या|दिक्कत|परेशानी|बात|बदलाव)\\s+नहीं(?:\\s+है|\\s+चाहिए)?)", " ")
                .strip();
        if (CONFIRM_FORBIDDEN_VETO.matcher(stripped).find() || hasDualPolarity(stripped)) return false;
        if (CONFIRM.contains(norm) || CONFIRM.contains(analyzed)) return true;
        String tail = RETRACTION_PREFIX.matcher(stripped).replaceFirst("").strip();
        if (CONFIRM.contains(tail)) return true;
        if (TAIL_NEGATION_VETO.matcher(tail).find()) return false;
        return (EXPLICIT_ORDER_NOUN.matcher(tail).find() && EXPLICIT_CONFIRM_VERB.matcher(tail).find())
                || EXPLICIT_IT_CONFIRM.matcher(tail).find();
    }

    static boolean isExplicitCancellation(String raw) {
        if (raw == null || raw.isBlank() || raw.indexOf('?') >= 0) return false;
        String norm = normalizeIntent(raw);
        String analyzed = normalizeAnalyzed(raw);
        if (hasDualPolarity(analyzed)) return false;
        String tail = RETRACTION_PREFIX.matcher(analyzed).replaceFirst("")
                .replaceAll("(?iu)\\b(?:koi\\s+(?:dikkat|problem|issue|baat|samasya|badlaav|change)\\s+nahi(?:\\s+hai|\\s+chahiye)?|no\\s+(?:issues?|problems?|changes?|worries)(?:\\s+(?:at\\s+all|needed|required))?|wait\\s+kar\\s+rah[aei]\\s+h(?:oon|un|u))\\b", " ")
                .replaceAll("(?:कोई\\s+(?:समस्या|दिक्कत|परेशानी|बात|बदलाव)\\s+नहीं(?:\\s+है|\\s+चाहिए)?)", " ")
                .strip();
        if (NEGATED_CANCEL_EXEMPTION.matcher(tail).find()) return false;
        if (NEGATED_CANCEL_EXEMPTION.matcher(analyzed).find() && tail.equals(analyzed)) return false;
        return CANCEL.contains(norm) || CANCEL.contains(analyzed) || CANCEL.contains(tail)
                || EXPLICIT_CANCEL_IMPERATIVE.matcher(tail).find();
    }

    static boolean isExplicitRejection(String raw) {
        if (raw == null || raw.isBlank() || raw.indexOf('?') >= 0) return false;
        String norm = normalizeIntent(raw);
        String analyzed = normalizeAnalyzed(raw);
        if (NEGATED_CANCEL_EXEMPTION.matcher(analyzed).find()) return false;
        return REJECT.contains(norm) || REJECT.contains(analyzed) || EXPLICIT_DENIAL.matcher(analyzed).find();
    }

    private static String normalizeIntent(String raw) {
        String s = java.text.Normalizer.normalize(raw, java.text.Normalizer.Form.NFKC)
                .replace("\u093C", "")
                .replace('\u2018', '\'')
                .replace('\u2019', '\'')
                .replace('\u201B', '\'')
                .replace('\u2032', '\'')
                .strip()
                .replaceAll("\\s+", " ")
                .toLowerCase(Locale.ROOT)
                .replaceFirst("[.!।]$", "")
                .strip();
        return s.replaceFirst("^(yes|haan ji|ji haan|haan|हाँ जी|जी हाँ|हाँ),\\s+", "$1 ");
    }

    private static boolean isOpposingClaim(String raw) {
        if (raw == null || raw.isBlank()) return false;
        String analyzed = normalizeAnalyzed(raw);
        if (NEGATED_CANCEL_EXEMPTION.matcher(analyzed).find()) return false;
        if (CANCEL.contains(normalizeIntent(raw)) || CANCEL.contains(analyzed)
                || REJECT.contains(analyzed) || EXPLICIT_DENIAL.matcher(analyzed).find()) {
            return true;
        }
        return OPPOSING_PRIOR_CLAIM.matcher(analyzed).find();
    }

    private static OutcomeDecision review(OutcomeProposal p, OutcomeDecision.Reason reason) {
        return OutcomeDecision.of(p, REQUIRES_HUMAN_REVIEW, reason);
    }

    private static OutcomeDecision clarify(OutcomeProposal p, OutcomeDecision.Reason reason) {
        return OutcomeDecision.of(p, REQUIRES_CLARIFICATION, reason);
    }
}
