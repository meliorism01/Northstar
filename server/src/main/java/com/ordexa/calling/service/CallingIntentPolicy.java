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

    private static final Pattern GROUNDED_COD_EN = Pattern.compile(
            "^Thank you\\. Your cash-on-delivery order from [^\\r\\n]{1,120} for [^\\r\\n]{1,160} totals [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})?\\. Would you like to confirm this order for cash on delivery\\?$");
    private static final Pattern GROUNDED_COD_HI = Pattern.compile(
            "^धन्यवाद। [^\\r\\n]{1,120} से [^\\r\\n]{1,160} के आपके कैश-ऑन-डिलीवरी ऑर्डर की कुल राशि [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})? है। क्या आप इस ऑर्डर को कन्फर्म करना चाहते हैं\\?$");
    private static final Pattern GROUNDED_ITEM_ANSWER_EN = Pattern.compile(
            "^This cash-on-delivery order from [^\\r\\n]{1,120} is for [^\\r\\n]{1,160}, with [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})? payable on delivery and no extra discount changes available on this call\\. Would you like to confirm this order\\?$");
    private static final Pattern GROUNDED_ITEM_ANSWER_HI = Pattern.compile(
            "^[^\\r\\n]{1,120} का यह कैश-ऑन-डिलीवरी ऑर्डर [^\\r\\n]{1,160} के लिए है, जिसमें डिलीवरी पर [A-Z]{3} [0-9]+(?:\\.[0-9]{1,2})? देय हैं और इस कॉल पर कोई अतिरिक्त छूट उपलब्ध नहीं है। क्या आप इस ऑर्डर को कन्फर्म करना चाहते हैं\\?$");

    private static final Set<String> CONFIRM = Set.of(
            "yes confirm my order", "yes please confirm my order", "yes i confirm my order",
            "yes i confirm this order", "yes confirm this cash on delivery order",
            "confirm my order", "i confirm my order", "please confirm my order", "i confirm this order",
            "haan ji order confirm kar dijiye", "haan order confirm kar dijiye", "ji haan order confirm kar dijiye",
            "haan order confirm kar do", "haan ji order confirm kar do", "ji haan order confirm kar do",
            "order bhej do", "order bhej dijiye", "haan ji order bhej dijiye", "haan order bhej do",
            "mera order confirm kar do", "mera order confirm kar dijiye", "haan mera order confirm kar do",
            "haan mera order confirm kar dijiye", "order confirm kar dijiye", "order confirm kar do",
            "हाँ जी ऑर्डर कन्फर्म कर दीजिए", "हाँ ऑर्डर कन्फर्म कर दीजिए", "जी हाँ ऑर्डर कन्फर्म कर दीजिए",
            "हाँ ऑर्डर कन्फर्म कर दो", "हाँ जी ऑर्डर कन्फर्म कर दो", "जी हाँ ऑर्डर कन्फर्म कर दो",
            "ऑर्डर भेज दो", "ऑर्डर भेज दीजिए", "मेरा ऑर्डर कन्फर्म कर दो", "मेरा ऑर्डर कन्फर्म कर दीजिए",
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
            "i want to cancel my order", "cancel this order",
            "order cancel kar do", "order cancel kar dijiye", "mera order cancel kar do",
            "mera order cancel kar dijiye", "please order cancel kar do", "order radd kar do",
            "ऑर्डर कैंसिल कर दो", "ऑर्डर कैंसिल कर दीजिए", "मेरा ऑर्डर कैंसिल कर दो",
            "मेरा ऑर्डर कैंसिल कर दीजिए", "कृपया ऑर्डर रद्द कर दीजिए", "ऑर्डर रद्द कर दो",
            "order cancel कर दो", "order cancel कर दीजिए", "मेरा order cancel कर दो",
            "मेरा order cancel कर दीजिए", "order रद्द कर दो", "कृपया order cancel कर दीजिए");

    private static final Set<String> REJECT = Set.of(
            "i refuse delivery", "i did not place this order", "i didn't place this order", "i do not want this order",
            "nahi, mujhe order nahi chahiye", "nahi mujhe order nahi chahiye",
            "mujhe yeh order nahi chahiye", "maine yeh order nahi kiya", "maine order nahi kiya hai",
            "मुझे यह ऑर्डर नहीं चाहिए", "मैंने यह ऑर्डर नहीं किया", "मैंने यह ऑर्डर नहीं किया है",
            "मैं डिलीवरी स्वीकार नहीं करूँगा");

    private static final Set<String> IDENTITY_FRAMING_TOKENS = Set.of(
            "hello", "hi", "namaste", "haan", "han", "ji", "yes", "sorry", "maaf", "kijiye",
            "my", "name", "is", "i", "am", "this", "speaking", "and", "the",
            "order", "reference", "ref", "number", "id",
            "mera", "naam", "hai", "main", "mai", "hoon", "hun", "hu", "bol", "raha", "rahi", "aur", "ka",
            "नमस्ते", "हाँ", "जी", "माफ़", "कीजिए", "मेरा", "नाम", "है", "मैं", "हूँ", "बोल", "रहा", "रही", "और", "का", "ऑर्डर", "नंबर",
            "यह", "ये", "रेफरेंस", "आईडी");

    private static final Pattern TOKEN_PUNCT = Pattern.compile("^[,.;:!।\"'()\\[\\]]+|[,.;:!।\"'()\\[\\]]+$");
    private static final Pattern NEGATED_CANCEL_EXEMPTION = Pattern.compile(
            "(?iu)\\b(don'?t\\s+cancel|do\\s+not\\s+cancel|not\\s+to\\s+cancel|never\\s+said\\s+cancel"
                    + "|(?:order\\s+)?cancel\\s+(?:mat|nahi|nahin)\\s+kar(?:na|o|iye)?"
                    + "|maine\\s+cancel\\s+nahi\\s+bola"
                    + "|(?:order\\s+)?radd\\s+(?:mat|nahi)\\s+kar(?:na|o|iye)?)\\b"
                    + "|(कैंसिल\\s+(?:मत|नहीं)|रद्द\\s+(?:मत|नहीं)|मैंने\\s+कैंसिल\\s+नहीं)");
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
        String response = normalizeIntent(intentText);
        if (p.outcome() == Intent.CANCELLATION_REQUESTED) {
            return CANCEL.contains(response) ? review(p, CANCELLATION_NEEDS_ASSURANCE) : clarify(p, AMBIGUOUS_INTENT);
        }
        if (p.outcome() == Intent.REJECTED) {
            return REJECT.contains(response) ? review(p, DELIVERY_DISPUTE) : clarify(p, AMBIGUOUS_INTENT);
        }
        if (priorOpposingInDecisionPhase) {
            return clarify(p, AMBIGUOUS_INTENT);
        }
        if (!CONFIRM.contains(response)) return clarify(p, AMBIGUOUS_INTENT);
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
        return q != null && (q.get(0).equals(text) || CONCISE_GREETING.get(lang).equals(text));
    }

    static boolean isApprovedPreVerifyPrompt(String text, String lang) {
        return CLARIFY_IDENTITY.get(lang).equals(text) || PRE_VERIFY_CALLER_INFO.get(lang).equals(text);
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
                || GENERIC_ITEM_ANSWER.get(lang).equals(text)) {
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
        if (refMatch == null) return false;
        for (int i = 0; i < uTokens.size(); i++) {
            if ((i >= nameIdx && i < afterName) || (i >= refMatch.startIndex() && i < refMatch.endIndex())) continue;
            if (!IDENTITY_FRAMING_TOKENS.contains(uTokens.get(i))) return false;
        }
        return true;
    }

    private static List<String> tokenize(String raw) {
        List<String> out = new ArrayList<>();
        for (String part : SpokenReferenceNormalizer.replaceDevanagariDigits(raw).strip().split("\\s+")) {
            String cleaned = TOKEN_PUNCT.matcher(part).replaceAll("").toLowerCase(Locale.ROOT);
            if (!cleaned.isEmpty()) out.add(cleaned);
        }
        return out;
    }

    private static String normalizeIntent(String raw) {
        String s = raw.strip().replaceAll("\\s+", " ").toLowerCase(Locale.ROOT).replaceFirst("[.!।]$", "").strip();
        return s.replaceFirst("^(yes|haan ji|ji haan|haan|हाँ जी|जी हाँ|हाँ),\\s+", "$1 ");
    }

    private static boolean isOpposingClaim(String raw) {
        if (raw == null || raw.isBlank()) return false;
        String norm = normalizeIntent(raw);
        if (CANCEL.contains(norm) || REJECT.contains(norm)) return true;
        if (NEGATED_CANCEL_EXEMPTION.matcher(raw).find()) return false;
        return OPPOSING_PRIOR_CLAIM.matcher(raw).find();
    }

    private static OutcomeDecision review(OutcomeProposal p, OutcomeDecision.Reason reason) {
        return OutcomeDecision.of(p, REQUIRES_HUMAN_REVIEW, reason);
    }

    private static OutcomeDecision clarify(OutcomeProposal p, OutcomeDecision.Reason reason) {
        return OutcomeDecision.of(p, REQUIRES_CLARIFICATION, reason);
    }
}
