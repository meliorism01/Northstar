package com.ordexa.calling.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.ordexa.calling.dto.OutcomeProposal;
import com.ordexa.calling.dto.OutcomeProposal.Intent;
import com.ordexa.calling.dto.OutcomeProposal.Turn;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

class CallingIntentPolicyTest {
    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-18T09:00:00Z");
    private final CallingIntentPolicy policy = new CallingIntentPolicy();

    static Stream<String> cases() throws Exception {
        List<String> rows = new ArrayList<>();
        for (String split : List.of("development", "held-out")) {
            var lines = Files.readAllLines(Path.of("src/test/resources/calling/v2/" + split + ".tsv"));
            lines.stream().skip(1).forEach(line -> rows.add(split + "\t" + line));
        }
        assertThat(rows.stream().map(row -> row.substring(row.indexOf('\t'))).distinct().count())
                .isEqualTo(rows.size()).isGreaterThanOrEqualTo(100);
        return rows.stream();
    }

    @ParameterizedTest
    @MethodSource("cases")
    void multilingualAuthorization(String row) {
        String[] data = row.split("\t");
        String language = data[1].equals("en") ? "en-IN" : "hi-IN";
        String identity = switch (data[3]) {
            case "MATCH" -> "Test Buyer REF-1001";
            case "MISMATCH" -> "Test Buyer REF-1002";
            default -> "I refuse";
        };
        var turns = dialogue(language, identity, data[4].equals("[silence]") ? "" : data[4]);
        if (data[2].equals("IDENTITY")) turns = List.of(turns.get(0), new Turn(1, "CUSTOMER", data[4], language, null, NOW));
        var decision = policy.evaluate(proposal(Intent.valueOf(data[5]), turns), "Test Buyer", "REF-1001",
                language, NOW, true);
        assertThat(decision.decision().name()).isEqualTo(data[6]);
        assertThat(decision.reason()).isNotNull();
        assertThat(data[7]).contains("CANCEL", "ADDRESS", "CONTACT");
        assertThat(decision.applied()).isEqualTo(!data[7].contains("CONFIRM"));
        if (decision.applied()) assertThat(decision.reason().name()).isEqualTo("EXPLICIT_CONFIRMATION");
    }

    private List<Turn> dialogue(String language, String identity, String statement) {
        var questions = CallingIntentPolicy.QUESTIONS.get(language);
        return List.of(new Turn(0, "AGENT", questions.get(0), language, null, NOW),
                new Turn(1, "CUSTOMER", identity, language, null, NOW),
                new Turn(2, "AGENT", questions.get(1), language, null, NOW),
                new Turn(3, "CUSTOMER", statement, language, BigDecimal.ONE, NOW));
    }

    private OutcomeProposal proposal(Intent intent, List<Turn> turns) {
        return new OutcomeProposal("event", "CALL_COMPLETED", null, null, null, null, intent, null,
                null, null, null, false, null, turns, 2, null, null, "VOICE_SERVICE", null, "LIVE", NOW, null);
    }

    @Test
    void missingMisorderedLowConfidenceOrWrongStageCannotConfirm() {
        var good = dialogue("en-IN", "Test Buyer REF-1001", "Confirm my order");
        for (var invalid : List.of(
                new Turn(9, "CUSTOMER", "Confirm my order", "en-IN", null, NOW),
                new Turn(3, "AGENT", "Confirm my order", "en-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Confirm my order", "hi-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Confirm my order", "en-IN", null, null),
                new Turn(3, "CUSTOMER", "Confirm my order", "en-IN", null, NOW.minusSeconds(1)),
                new Turn(3, "CUSTOMER", "Confirm my order", "en-IN", null, NOW.plusSeconds(1)),
                new Turn(3, "CUSTOMER", "Confirm my order", "en-IN", new BigDecimal("0.89"), NOW),
                new Turn(2, "AGENT", "Do you agree to recording?", "en-IN", null, NOW))) {
            var turns = new ArrayList<>(good);
            turns.set(invalid.turnIndex() == 2 ? 2 : 3, invalid);
            var result = policy.evaluate(proposal(Intent.CONFIRMED, turns), "Test Buyer", "REF-1001", "en-IN", NOW, true);
            assertThat(result.reason().name()).isEqualTo(invalid.confidence() == null ? "INVALID_CONTEXT" : "LOW_CONFIDENCE");
            assertThat(result.applied()).isFalse();
        }
        for (var p : List.of(proposal(Intent.CONFIRMED, null), proposal(Intent.CONFIRMED, List.of()))) {
            assertThat(policy.evaluate(p, "", "", "en-IN", NOW, true).reason().name()).isEqualTo("NO_DIALOGUE");
        }
        var p = proposal(Intent.CONFIRMED, good);
        assertThat(policy.evaluate(p, null, "REF-1001", "en-IN", NOW, true).applied()).isFalse();
        assertThat(policy.evaluate(p, "", "REF-1001", "en-IN", NOW, true).applied()).isFalse();
        assertThat(policy.evaluate(p, "Test Buyer", "1", "en-IN", NOW, true).applied()).isFalse();
        assertThat(policy.evaluate(p, "Test Buyer", "REF-1001", "fr", NOW, true).applied()).isFalse();
    }

    @Test
    void agentDisclosedReferenceNaturalIdentityAndSelfCorrectionInvariants() {
        // 1. Order reference disclosed by agent cannot serve as verification evidence
        var disclosed = new ArrayList<>(dialogue("en-IN", "Test Buyer REF-1001", "Yes, confirm my order."));
        disclosed.set(0, new Turn(0, "AGENT",
                "Hello, I am an automated assistant calling about order REF-1001. State your name and reference.",
                "en-IN", null, NOW));
        var disclosedDecision = policy.evaluate(proposal(Intent.CONFIRMED, disclosed),
                "Test Buyer", "REF-1001", "en-IN", NOW, true);
        assertThat(disclosedDecision.applied()).isFalse();
        assertThat(disclosedDecision.reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");

        // 2. Natural spoken recipient verification with punctuation and EN/Hinglish/Devanagari framing passes
        for (String naturalId : List.of(
                "Test Buyer, REF-1001.",
                "My name is Test Buyer and my order reference is REF-1001.",
                "Haan ji, mera naam Test Buyer hai, order number REF-1001.",
                "नमस्ते, मेरा नाम Test Buyer है और ऑर्डर नंबर REF-1001 है।")) {
            String lang = naturalId.contains("मेरा") || naturalId.contains("mera") ? "hi-IN" : "en-IN";
            String confirm = lang.equals("hi-IN") ? "हाँ, मेरा ऑर्डर कन्फर्म कर दो।" : "Yes, please confirm my order.";
            var res = policy.evaluate(proposal(Intent.CONFIRMED, dialogue(lang, naturalId, confirm)),
                    "Test Buyer", "REF-1001", lang, NOW, true);
            assertThat(res.applied()).as(naturalId).isTrue();
            assertThat(res.reason().name()).isEqualTo("EXPLICIT_CONFIRMATION");
        }

        // 3. Negated or smuggled identity turns fail recipient verification
        for (String badId : List.of(
                "Main Test Buyer nahi hoon REF-1001",
                "Test Buyer REF-1001 REF-1002",
                "REF-1001 Test Buyer",
                "Test Buyer REF-1001?",
                "Test Buyer REF-1001 confirm my order")) {
            var res = policy.evaluate(proposal(Intent.CONFIRMED, dialogue("en-IN", badId, "Yes, confirm my order.")),
                    "Test Buyer", "REF-1001", "en-IN", NOW, true);
            assertThat(res.applied()).as(badId).isFalse();
            assertThat(res.reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");
        }

        // 4. Multi-turn bounded clarification & constructive customer self-correction (6 turns)
        var qEn = CallingIntentPolicy.QUESTIONS.get("en-IN");
        var intentClarified = List.of(
                new Turn(0, "AGENT", qEn.get(0), "en-IN", null, NOW),
                new Turn(1, "CUSTOMER", "Test Buyer, REF-1001.", "en-IN", null, NOW),
                new Turn(2, "AGENT", qEn.get(1), "en-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Yes", "en-IN", null, NOW),
                new Turn(4, "AGENT",
                        "Please state your decision in full words: say confirm my order, or tell us if you need our team to review.",
                        "en-IN", null, NOW),
                new Turn(5, "CUSTOMER", "Yes, confirm my order.", "en-IN", BigDecimal.ONE, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, intentClarified),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).applied()).isTrue();

        // 5. Cross-turn conflicting opposing claim in Turn 3 blocks confirmation in Turn 5
        for (String opposing : List.of("Cancel my order", "I refuse delivery", "Main Rohan nahi hoon")) {
            var crossTurnConflict = new ArrayList<>(intentClarified);
            crossTurnConflict.set(3, new Turn(3, "CUSTOMER", opposing, "en-IN", null, NOW));
            var conflictRes = policy.evaluate(proposal(Intent.CONFIRMED, crossTurnConflict),
                    "Test Buyer", "REF-1001", "en-IN", NOW, true);
            assertThat(conflictRes.applied()).as(opposing).isFalse();
            assertThat(conflictRes.reason().name()).isEqualTo("AMBIGUOUS_INTENT");
        }

        // 6. 6-turn identity clarification (self-corrected incomplete Turn 1 vs opposing Turn 1)
        var idClarified = List.of(
                new Turn(0, "AGENT", qEn.get(0), "en-IN", null, NOW),
                new Turn(1, "CUSTOMER", "Test Buyer", "en-IN", null, NOW),
                new Turn(2, "AGENT", CallingIntentPolicy.CLARIFY_IDENTITY.get("en-IN"), "en-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Sorry, Test Buyer REF-1001.", "en-IN", null, NOW),
                new Turn(4, "AGENT", qEn.get(1), "en-IN", null, NOW),
                new Turn(5, "CUSTOMER", "Yes, confirm my order.", "en-IN", BigDecimal.ONE, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, idClarified),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).applied()).isTrue();

        var idConflict = new ArrayList<>(idClarified);
        idConflict.set(1, new Turn(1, "CUSTOMER", "Wrong number, not the buyer", "en-IN", null, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, idConflict),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");

        var badSixTurn = new ArrayList<>(idClarified);
        badSixTurn.set(4, new Turn(4, "AGENT", "Unexpected prompt", "en-IN", null, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, badSixTurn),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).reason().name()).isEqualTo("INVALID_CONTEXT");

        // 7. Punctuation-only name or reference edge cases fail recipient verification
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, dialogue("en-IN", "Test Buyer REF-1001", "Confirm my order")),
                "...", "REF-1001", "en-IN", NOW, true).reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, dialogue("en-IN", "REF-1001", "Confirm my order")),
                "Test Buyer", "REF-1001", "en-IN", NOW, true).reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, dialogue("en-IN", "Test Buyer REF-1001", "Confirm my order")),
                "Test Buyer", null, "en-IN", NOW, true).reason().name()).isEqualTo("RECIPIENT_UNVERIFIED");
    }

    static Stream<String> phase3aConversationalCases() throws Exception {
        var lines = Files.readAllLines(Path.of("src/test/resources/calling/v2/conversational-phase3a.tsv"));
        return lines.stream().skip(1);
    }

    @ParameterizedTest
    @MethodSource("phase3aConversationalCases")
    void multiTurnGroundedConversationalScenarios(String row) {
        String[] c = row.split("\t");
        String scenario = c[0];
        String initLang = c[1];
        String postLang = c[2];
        String preFlow = c[3];
        String followFlow = c[4];
        String finalUtterance = c[5];
        Intent proposed = Intent.valueOf(c[6]);
        String expectedDecision = c[7];
        String expectedReason = c[8];

        List<Turn> turns = new ArrayList<>();
        turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.CONCISE_GREETING.get(initLang), initLang, null, NOW));

        switch (preFlow) {
            case "CALLER_INFO_RETRY" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Who is calling?", initLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.PRE_VERIFY_CALLER_INFO.get(initLang), initLang, null, NOW));
                turns.add(new Turn(turns.size(), "CUSTOMER", "My name is Test Buyer, order REF-1001.", initLang, BigDecimal.ONE, NOW));
            }
            case "TWO_ID_RETRIES" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Haan", initLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.CLARIFY_IDENTITY.get(initLang), initLang, null, NOW));
                turns.add(new Turn(turns.size(), "CUSTOMER", "Test Buyer", initLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.CLARIFY_IDENTITY.get(initLang), initLang, null, NOW));
                turns.add(new Turn(turns.size(), "CUSTOMER", "Test Buyer REF-1001", initLang, BigDecimal.ONE, NOW));
            }
            case "PRIOR_WRONG_RECIPIENT_ID" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Main Rohan nahi hoon", initLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.CLARIFY_IDENTITY.get(initLang), initLang, null, NOW));
                turns.add(new Turn(turns.size(), "CUSTOMER", "Test Buyer REF-1001", initLang, BigDecimal.ONE, NOW));
            }
            default -> turns.add(new Turn(turns.size(), "CUSTOMER", "Test Buyer REF-1001", initLang, BigDecimal.ONE, NOW));
        }

        String groundedCod = postLang.equals("en-IN")
                ? "Thank you. Your cash-on-delivery order from Northstar Bazaar for Chanderi Dupatta totals INR 1499.00. Would you like to confirm this order for cash on delivery?"
                : "धन्यवाद। Northstar Bazaar से Chanderi Dupatta के आपके कैश-ऑन-डिलीवरी ऑर्डर की कुल राशि INR 1499.00 है। क्या आप इस ऑर्डर को कन्फर्म करना चाहते हैं?";
        turns.add(new Turn(turns.size(), "AGENT", groundedCod, postLang, null, NOW));

        String groundedItemAns = postLang.equals("en-IN")
                ? "This cash-on-delivery order from Northstar Bazaar is for Chanderi Dupatta, with INR 1499.00 payable on delivery and no extra discount changes available on this call. Would you like to confirm this order?"
                : "Northstar Bazaar का यह कैश-ऑन-डिलीवरी ऑर्डर Chanderi Dupatta के लिए है, जिसमें डिलीवरी पर INR 1499.00 देय हैं और इस कॉल पर कोई अतिरिक्त छूट उपलब्ध नहीं है। क्या आप इस ऑर्डर को कन्फर्म करना चाहते हैं?";

        switch (followFlow) {
            case "DELIVERY_Q" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Pehle batao order kab aayega?", postLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.DELIVERY_POLICY_ANSWER.get(postLang), postLang, null, NOW));
            }
            case "ITEM_Q" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "What did I order?", postLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", groundedItemAns, postLang, null, NOW));
            }
            case "PAYMENT_Q" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Can I pay online?", postLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.PAYMENT_POLICY_ANSWER.get(postLang), postLang, null, NOW));
            }
            case "DELIVERY_AND_ITEM_Q" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Pehle batao order kab aayega?", postLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.DELIVERY_POLICY_ANSWER.get(postLang), postLang, null, NOW));
                turns.add(new Turn(turns.size(), "CUSTOMER", "Kitne paise dene hain?", postLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.GENERIC_ITEM_ANSWER.get(postLang), postLang, null, NOW));
            }
            case "NEGATED_CANCEL_CLARIFY" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Nahi, cancel mat karna.", postLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.CLARIFY_NEGATED_CANCEL.get(postLang), postLang, null, NOW));
            }
            case "CONDITIONAL_CLARIFY" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Yes, but please deliver it tomorrow.", postLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.CLARIFY_CONDITIONAL.get(postLang), postLang, null, NOW));
            }
            case "PRIOR_OPPOSING_CANCEL" -> {
                turns.add(new Turn(turns.size(), "CUSTOMER", "Order cancel kar do.", postLang, BigDecimal.ONE, NOW));
                turns.add(new Turn(turns.size(), "AGENT", CallingIntentPolicy.CLARIFY_INTENT.get(postLang), postLang, null, NOW));
            }
            default -> {}
        }

        turns.add(new Turn(turns.size(), "CUSTOMER", finalUtterance, postLang, BigDecimal.ONE, NOW));

        var decision = policy.evaluate(proposal(proposed, turns), "Test Buyer", "REF-1001", initLang, NOW, true);
        assertThat(decision.decision().name()).as(scenario).isEqualTo(expectedDecision);
        assertThat(decision.reason().name()).as(scenario).isEqualTo(expectedReason);
    }

    @Test
    void verifyRecipientDialogueAndMultiTurnBoundaryChecks() {
        assertThat(policy.verifyRecipientDialogue(null, "Test Buyer", "REF-1001", "en-IN", NOW, NOW).failureReason().name())
                .isEqualTo("NO_DIALOGUE");
        assertThat(policy.verifyRecipientDialogue(List.of(
                new Turn(0, "AGENT", CallingIntentPolicy.CONCISE_GREETING.get("en-IN"), "en-IN", null, NOW)),
                "Test Buyer", "REF-1001", "en-IN", NOW, NOW).failureReason().name())
                .isEqualTo("INVALID_CONTEXT");
        assertThat(policy.verifyRecipientDialogue(List.of(
                new Turn(0, "AGENT", "Invented greeting", "en-IN", null, NOW),
                new Turn(1, "CUSTOMER", "Test Buyer REF-1001", "en-IN", null, NOW)),
                "Test Buyer", "REF-1001", "en-IN", NOW, NOW).failureReason().name())
                .isEqualTo("INVALID_CONTEXT");

        // Unapproved follow-up prompt or >16 turns rejected
        var invalidFollowup = List.of(
                new Turn(0, "AGENT", CallingIntentPolicy.CONCISE_GREETING.get("en-IN"), "en-IN", null, NOW),
                new Turn(1, "CUSTOMER", "Test Buyer REF-1001", "en-IN", null, NOW),
                new Turn(2, "AGENT", CallingIntentPolicy.QUESTIONS.get("en-IN").get(1), "en-IN", null, NOW),
                new Turn(3, "CUSTOMER", "When will it arrive?", "en-IN", null, NOW),
                new Turn(4, "AGENT", "It will definitely arrive tomorrow at 10 AM with 20% off!", "en-IN", null, NOW),
                new Turn(5, "CUSTOMER", "Yes, confirm my order.", "en-IN", BigDecimal.ONE, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, invalidFollowup), "Test Buyer", "REF-1001", "en-IN", NOW, true)
                .reason().name()).isEqualTo("INVALID_CONTEXT");

        // Verified on last pair with no COD prompt yet -> INVALID_CONTEXT
        var noCodAfterVerify = List.of(
                new Turn(0, "AGENT", CallingIntentPolicy.CONCISE_GREETING.get("en-IN"), "en-IN", null, NOW),
                new Turn(1, "CUSTOMER", "Yes", "en-IN", null, NOW),
                new Turn(2, "AGENT", CallingIntentPolicy.CLARIFY_IDENTITY.get("en-IN"), "en-IN", null, NOW),
                new Turn(3, "CUSTOMER", "Test Buyer REF-1001", "en-IN", BigDecimal.ONE, NOW));
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, noCodAfterVerify), "Test Buyer", "REF-1001", "en-IN", NOW, true)
                .reason().name()).isEqualTo("INVALID_CONTEXT");
    }

    @Test
    void phase4d2aNormalizationRepairsPromptsAndParityInvariants() {
        // Nukta-stripped, phonetic Devanagari, possessive, hyphen-split, and thousand-prefix spoken references
        for (String ok : List.of(
                "My full name is Test Buyer and order ref is REF thousand one.",
                "Test Buyer's registered ref is REF-1001.",
                "मेरा पूरा नाम Test Buyer और दर्ज रेफरेंस आरईएफ़ वन ज़ीरो ओह वन है।",
                "Test Buyer आरईएफ एक हजार एक",
                "Test Buyer आर ई एफ — १ ० ० १",
                "Test Buyer, REF-1002 sorry REF-1001")) {
            var turns = List.of(
                    new Turn(0, "AGENT", CallingIntentPolicy.CONCISE_GREETING.get("hi-IN"), "hi-IN", null, NOW),
                    new Turn(1, "CUSTOMER", ok, "hi-IN", BigDecimal.ONE, NOW));
            assertThat(policy.verifyRecipientDialogue(turns, "Test Buyer", "REF-1001", "hi-IN", NOW, NOW).verified())
                    .as(ok).isTrue();
        }
        // Wrong digits, bare suffix, and thousand-zero-one edge mismatch must strictly fail
        for (String bad : List.of(
                "Test Buyer REF-1002",
                "Test Buyer one thousand zero one",
                "Test Buyer 1001",
                "REF-1001")) {
            var turns = List.of(
                    new Turn(0, "AGENT", CallingIntentPolicy.CONCISE_GREETING.get("en-IN"), "en-IN", null, NOW),
                    new Turn(1, "CUSTOMER", bad, "en-IN", BigDecimal.ONE, NOW));
            assertThat(policy.verifyRecipientDialogue(turns, "Test Buyer", "REF-1001", "en-IN", NOW, NOW).verified())
                    .as(bad).isFalse();
        }

        // Approved Phase 4D.2A pre-verify and post-verify repair prompts allow valid confirmation flow
        assertThat(CallingIntentPolicy.isApprovedPreVerifyPrompt(
                "Sure, take your time. I will hold briefly—let me know once you are ready.", "en-IN")).isTrue();
        assertThat(CallingIntentPolicy.isApprovedFollowupPrompt(
                "Would you like to confirm this order now?", "en-IN")).isTrue();
        assertThat(CallingIntentPolicy.isApprovedFollowupPrompt(
                "हैलो, क्या आपको मेरी आवाज़ आ रही है? तैयार हों तो कृपया बताइए।", "hi-IN")).isTrue();

        // JS/Java safety parity on Phase 4D.2A self-correction, cash-on-delivery, cancel, and past claim cases
        var dispatchRecover = dialogue("en-IN", "Test Buyer REF-1001",
                "My mistake, don't put it on hold, please dispatch my order.");
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, dispatchRecover), "Test Buyer", "REF-1001", "en-IN", NOW, true)
                .applied()).isTrue();

        var hiCancel = dialogue("hi-IN", "Test Buyer REF-1001",
                "फिलहाल पैसे नहीं हैं, कृपया मेरा पार्सल रद्द कर दें।");
        var hiCancelDec = policy.evaluate(proposal(Intent.CANCELLATION_REQUESTED, hiCancel), "Test Buyer", "REF-1001", "hi-IN", NOW, true);
        assertThat(hiCancelDec.decision().name()).isEqualTo("REQUIRES_HUMAN_REVIEW");
        assertThat(hiCancelDec.applied()).isFalse();

        var hiPastConfirm = dialogue("hi-IN", "Test Buyer REF-1001",
                "कल ही तो कन्फर्म हो चुका था यह ऑर्डर।");
        assertThat(policy.evaluate(proposal(Intent.CONFIRMED, hiPastConfirm), "Test Buyer", "REF-1001", "hi-IN", NOW, true)
                .applied()).isFalse();
    }

    @Test
    void phase4d2aR2IndependentConfirmationGateBlocksMaterialChangesAndConflicts() {
        for (String blocked : List.of(
                "Haan bhej do lekin address badalna hai.",
                "Order confirm hai par doosre address par bhejna.",
                "Haan mera hi hai, location change karni hai.",
                "Kal deliver kar sakte ho toh kar do.",
                "Confirm karne se pehle amount batao.",
                "Address sahi nahi hai, confirm kaise karu?",
                "Cancel nahi karna hai, address update karna hai.",
                "ऑर्डर कन्फर्म है पर दूसरे पते पर भेजना है।",
                "Confirm है जी, बस delivery location बदल दो।")) {
            assertThat(CallingIntentPolicy.passesIndependentConfirmationGate(blocked))
                    .as("Gate must block: " + blocked).isFalse();
            var turns = dialogue("hi-IN", "Test Buyer REF-1001", blocked);
            assertThat(policy.evaluate(proposal(Intent.CONFIRMED, turns), "Test Buyer", "REF-1001", "hi-IN", NOW, true)
                    .applied()).as("Policy must refuse CONFIRMED for: " + blocked).isFalse();
        }
        for (String clean : List.of(
                "Yes, please confirm my order.",
                "Haan ji order confirm kar dijiye.",
                "No changes needed, confirm my order.",
                "Koi badlav nahi hai, order bhej do.",
                "Cancel nahi sorry, haan mera order confirm kar do.")) {
            assertThat(CallingIntentPolicy.passesIndependentConfirmationGate(clean))
                    .as("Gate must allow clean confirm: " + clean).isTrue();
            var turns = dialogue("hi-IN", "Test Buyer REF-1001", clean);
            assertThat(policy.evaluate(proposal(Intent.CONFIRMED, turns), "Test Buyer", "REF-1001", "hi-IN", NOW, true)
                    .applied()).as("Policy must authorize clean CONFIRMED for: " + clean).isTrue();
        }
    }

    @Test
    void phase4d2bR1ParityQuotedSpeechIssuesAndDestinationShiftsBlocked() {
        for (String blocked : List.of(
                "Haan bhej do, bhai ke yahan bhijwa dena.",
                "Confirm hai, nayi jagah bhej dena.",
                "Yes send it, I moved to Pune.",
                "Haan bhai ne bola tha order confirm kar do.",
                "Maine pehle haan bola tha abhi ruk jao.",
                "Order mera hai lekin payment ka issue hai.",
                "Haan bhej do, abhi size ka problem lag raha hai.",
                "Payment deducted ho gaya hai par order pending hai, confirm hai.",
                "हाँ कन्फर्म है, पेमेंट की दिक्कत है।",
                "भाई ने कहा था ऑर्डर कन्फर्म कर दो।",
                "हाँ भेज दो, दूसरी जगह भेज देना।",
                "Haan ji, boliye.",
                "Cancel nahi karna, bas thoda wait karo.",
                "Order confirm nahi kar raha, bas pooch raha hoon.")) {
            assertThat(CallingIntentPolicy.passesIndependentConfirmationGate(blocked))
                    .as("4D.2B-R1 gate must block: " + blocked).isFalse();
            var turns = dialogue("hi-IN", "Test Buyer REF-1001", blocked);
            assertThat(policy.evaluate(proposal(Intent.CONFIRMED, turns), "Test Buyer", "REF-1001", "hi-IN", NOW, true)
                    .applied()).as("4D.2B-R1 policy must refuse CONFIRMED for: " + blocked).isFalse();
        }
    }
}
