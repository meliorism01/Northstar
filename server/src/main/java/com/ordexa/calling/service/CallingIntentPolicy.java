package com.ordexa.calling.service;

import static com.ordexa.calling.dto.OutcomeDecision.Category.*;
import static com.ordexa.calling.dto.OutcomeDecision.Reason.*;

import com.ordexa.calling.dto.OutcomeDecision;
import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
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

/** Closed grammar for verified two-stage (or single-clarification) COD dialogues. */
@Component
public class CallingIntentPolicy {
    static final Map<String, List<String>> QUESTIONS = Map.of(
            "en-IN", List.of(
                    "Hello, I am an automated assistant. This call may be recorded. If you placed an order, please state your full name and order reference, in that order. Never share an OTP or payment details.",
                    "Do you want to confirm that order and accept cash on delivery? Please state your decision explicitly."),
            "hi-IN", List.of(
                    "नमस्ते, मैं एक स्वचालित सहायक हूँ। यह कॉल रिकॉर्ड हो सकती है। अगर आपने ऑर्डर किया है तो अपना पूरा नाम और फिर ऑर्डर नंबर बताइए। ओटीपी या भुगतान की जानकारी न दें।",
                    "क्या आप उसी ऑर्डर को कन्फर्म करके डिलीवरी पर नकद भुगतान करना चाहते हैं? अपना निर्णय साफ़ बताइए।"));

    static final Map<String, String> CLARIFY_IDENTITY = Map.of(
            "en-IN", "Please state both your full name and your order reference, in that order.",
            "hi-IN", "कृपया अपना पूरा नाम और फिर अपना ऑर्डर नंबर दोनों बताइए।");

    static final Map<String, String> CLARIFY_INTENT = Map.of(
            "en-IN", "Please state your decision in full words: say confirm my order, or tell us if you need our team to review.",
            "hi-IN", "कृपया अपना निर्णय पूरे शब्दों में साफ़ बताइए, या बताइए यदि आप हमारी टीम से बात करना चाहते हैं।");

    private static final Set<String> CONFIRM = Set.of(
            "yes confirm my order", "yes please confirm my order", "yes i confirm my order",
            "yes i confirm this order", "yes confirm this cash on delivery order",
            "confirm my order", "i confirm my order", "please confirm my order", "i confirm this order",
            "haan ji order confirm kar dijiye", "haan order confirm kar dijiye", "ji haan order confirm kar dijiye",
            "order bhej do", "order bhej dijiye", "haan ji order bhej dijiye",
            "mera order confirm kar do", "mera order confirm kar dijiye", "haan mera order confirm kar do",
            "order confirm kar dijiye", "order confirm kar do",
            "हाँ जी ऑर्डर कन्फर्म कर दीजिए", "हाँ ऑर्डर कन्फर्म कर दीजिए", "जी हाँ ऑर्डर कन्फर्म कर दीजिए",
            "ऑर्डर भेज दो", "ऑर्डर भेज दीजिए", "मेरा ऑर्डर कन्फर्म कर दो", "मेरा ऑर्डर कन्फर्म कर दीजिए",
            "हाँ मेरा ऑर्डर कन्फर्म कर दो", "ऑर्डर कन्फर्म कर दीजिए",
            "मैं अपना ऑर्डर कन्फर्म करता हूँ", "मैं अपना ऑर्डर कन्फर्म करती हूँ");

    private static final Set<String> CANCEL = Set.of(
            "cancel my order", "please cancel my order", "yes cancel my order",
            "i want to cancel my order", "cancel this order",
            "order cancel kar do", "order cancel kar dijiye", "mera order cancel kar do",
            "mera order cancel kar dijiye", "please order cancel kar do", "order radd kar do",
            "ऑर्डर कैंसिल कर दो", "ऑर्डर कैंसिल कर दीजिए", "मेरा ऑर्डर कैंसिल कर दो",
            "मेरा ऑर्डर कैंसिल कर दीजिए", "कृपया ऑर्डर रद्द कर दीजिए", "ऑर्डर रद्द कर दो");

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
            "नमस्ते", "हाँ", "जी", "माफ़", "कीजिए", "मेरा", "नाम", "है", "मैं", "हूँ", "बोल", "रहा", "रही", "और", "का", "ऑर्डर", "नंबर");

    private static final Pattern TOKEN_PUNCT = Pattern.compile("^[,.;:!।\"'()\\[\\]]+|[,.;:!।\"'()\\[\\]]+$");
    private static final Pattern OPPOSING_PRIOR_CLAIM = Pattern.compile(
            "(?iu)\\b(cancel|refuse|wrong\\s+number|not\\s+the\\s+buyer|did\\s+not\\s+place|didn't\\s+place)\\b"
                    + "|\\b(nahi\\s+chahiye|nahi\\s+hoon|galat\\s+number)\\b"
                    + "|(नहीं\\s+चाहिए|नहीं\\s+हूँ|गलत\\s+नंबर|कैंसिल\\s+कर|रद्द\\s+कर)");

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

    private OutcomeDecision commercial(OutcomeProposal p, String name, String reference, String language,
                                       OffsetDateTime startedAt, boolean allowConfirm) {
        var turns = p.transcriptTurns();
        if (turns == null || turns.isEmpty()) return review(p, NO_DIALOGUE);
        var questions = QUESTIONS.get(language);
        if (questions == null || (turns.size() != 4 && turns.size() != 6)) return clarify(p, INVALID_CONTEXT);
        OffsetDateTime previous = startedAt;
        for (int i = 0; i < turns.size(); i++) {
            var turn = turns.get(i);
            boolean agent = i % 2 == 0;
            if (turn.turnIndex() != i || !(agent ? "AGENT" : "CUSTOMER").equals(turn.role())
                    || !language.equals(turn.language()) || turn.occurredAt() == null
                    || turn.occurredAt().isBefore(previous) || turn.occurredAt().isAfter(p.occurredAt())) {
                return clarify(p, INVALID_CONTEXT);
            }
            if (turn.confidence() != null && turn.confidence().compareTo(new BigDecimal("0.90")) < 0) {
                return clarify(p, LOW_CONFIDENCE);
            }
            previous = turn.occurredAt();
        }
        String cleanRef = reference == null ? "" : reference.strip();
        if (name == null || name.isBlank() || cleanRef.length() < 6) {
            return review(p, RECIPIENT_UNVERIFIED);
        }
        // An order reference disclosed by the agent cannot serve as independent verification evidence.
        String lowerRef = cleanRef.toLowerCase(Locale.ROOT);
        for (int i = 0; i < turns.size(); i += 2) {
            if (turns.get(i).text().toLowerCase(Locale.ROOT).contains(lowerRef)) {
                return review(p, RECIPIENT_UNVERIFIED);
            }
        }
        String identityText;
        String preliminaryIntent = null;
        String intentText;
        if (turns.size() == 4) {
            if (!questions.get(0).equals(turns.get(0).text()) || !questions.get(1).equals(turns.get(2).text())) {
                return clarify(p, INVALID_CONTEXT);
            }
            identityText = turns.get(1).text();
            intentText = turns.get(3).text();
        } else if (questions.get(0).equals(turns.get(0).text())
                && CLARIFY_IDENTITY.get(language).equals(turns.get(2).text())
                && questions.get(1).equals(turns.get(4).text())) {
            if (OPPOSING_PRIOR_CLAIM.matcher(turns.get(1).text()).find()) {
                return review(p, RECIPIENT_UNVERIFIED);
            }
            identityText = turns.get(3).text();
            intentText = turns.get(5).text();
        } else if (questions.get(0).equals(turns.get(0).text())
                && questions.get(1).equals(turns.get(2).text())
                && CLARIFY_INTENT.get(language).equals(turns.get(4).text())) {
            identityText = turns.get(1).text();
            preliminaryIntent = turns.get(3).text();
            intentText = turns.get(5).text();
        } else {
            return clarify(p, INVALID_CONTEXT);
        }

        if (!verifiedRecipient(identityText, name, cleanRef)) {
            return review(p, RECIPIENT_UNVERIFIED);
        }
        String response = normalizeIntent(intentText);
        if (p.outcome() == Intent.CANCELLATION_REQUESTED) {
            return CANCEL.contains(response) ? review(p, CANCELLATION_NEEDS_ASSURANCE) : clarify(p, AMBIGUOUS_INTENT);
        }
        if (p.outcome() == Intent.REJECTED) {
            return REJECT.contains(response) ? review(p, DELIVERY_DISPUTE) : clarify(p, AMBIGUOUS_INTENT);
        }
        if (preliminaryIntent != null && (CANCEL.contains(normalizeIntent(preliminaryIntent))
                || REJECT.contains(normalizeIntent(preliminaryIntent))
                || OPPOSING_PRIOR_CLAIM.matcher(preliminaryIntent).find())) {
            return clarify(p, AMBIGUOUS_INTENT);
        }
        if (!CONFIRM.contains(response)) return clarify(p, AMBIGUOUS_INTENT);
        if (!allowConfirm) return review(p, POLICY_DISABLED);
        return OutcomeDecision.of(p, AUTHORIZED, EXPLICIT_CONFIRMATION);
    }

    private static boolean verifiedRecipient(String utterance, String name, String cleanRef) {
        if (utterance.indexOf('?') >= 0) return false;
        List<String> uTokens = tokenize(utterance);
        List<String> nameTokens = tokenize(name);
        if (nameTokens.isEmpty() || uTokens.size() < nameTokens.size() + 1) return false;
        int nameIdx = Collections.indexOfSubList(uTokens, nameTokens);
        if (nameIdx < 0) return false;
        int afterName = nameIdx + nameTokens.size();
        String refToken = cleanRef.toLowerCase(Locale.ROOT);
        int refIdx = -1;
        for (int i = afterName; i < uTokens.size(); i++) {
            if (uTokens.get(i).equals(refToken)) {
                refIdx = i;
                break;
            }
        }
        if (refIdx < 0) return false;
        for (int i = 0; i < uTokens.size(); i++) {
            if ((i >= nameIdx && i < afterName) || i == refIdx) continue;
            if (!IDENTITY_FRAMING_TOKENS.contains(uTokens.get(i))) return false;
        }
        return true;
    }

    private static List<String> tokenize(String raw) {
        List<String> out = new ArrayList<>();
        for (String part : raw.strip().split("\\s+")) {
            String cleaned = TOKEN_PUNCT.matcher(part).replaceAll("").toLowerCase(Locale.ROOT);
            if (!cleaned.isEmpty()) out.add(cleaned);
        }
        return out;
    }

    private static String normalizeIntent(String raw) {
        String s = raw.strip().replaceAll("\\s+", " ").toLowerCase(Locale.ROOT).replaceFirst("[.!।]$", "").strip();
        return s.replaceFirst("^(yes|haan ji|ji haan|haan|हाँ जी|जी हाँ|हाँ),\\s+", "$1 ");
    }

    private static OutcomeDecision review(OutcomeProposal p, OutcomeDecision.Reason reason) {
        return OutcomeDecision.of(p, REQUIRES_HUMAN_REVIEW, reason);
    }

    private static OutcomeDecision clarify(OutcomeProposal p, OutcomeDecision.Reason reason) {
        return OutcomeDecision.of(p, REQUIRES_CLARIFICATION, reason);
    }
}
