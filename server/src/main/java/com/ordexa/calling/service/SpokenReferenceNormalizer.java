package com.ordexa.calling.service;

import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Deterministic, non-fuzzy normalization for spoken alphanumeric order references
 * across English, Hindi, Hinglish, and Devanagari transcripts.
 *
 * Security invariants:
 * - Never fuzzy-matches wrong digits or wrong letters (100% character/digit equality required).
 * - Only normalizes multi-token spoken references when canonical alphanumeric skeleton has >= 6 chars and >= 1 digit.
 * - Rejects partial matches or trailing unapproved tokens.
 */
final class SpokenReferenceNormalizer {

    record SpanMatch(int startIndex, int endIndex) {}

    private record Atom(String chars, int consumed, boolean separator, boolean ambiguousFraming, boolean prefixOnly, boolean compactWithDigits) {}

    private static final Pattern COMPACT_ALNUM_TOKEN = Pattern.compile("^[a-z0-9]+(?:-[a-z0-9]+)*$");
    private static final Pattern SHORT_PREFIX_TOKEN = Pattern.compile("^[a-z]{2,5}$");
    private static final Pattern ALL_DIGITS_TOKEN = Pattern.compile("^\\d+$");

    private static final Set<String> SPOKEN_SEPARATORS = Set.of(
            "-", "—", "–", "dash", "hyphen", "minus", "slash", "डैश", "हाइफ़न", "हाइफन", "स्लैश");

    private static final Map<String, String> COMPACT_DEVANAGARI_PREFIXES = Map.of(
            "आरईएफ", "ref",
            "रेफ", "ref",
            "ओआरडी", "ord",
            "पायलट", "pilot");

    private static final Set<String> THOUSAND_WORDS = Set.of("thousand", "hajar", "hazaar", "हजार", "थाउजेंड", "थाउजेन्ड");

    private static final Set<String> COMPOUND_PILOT_TOKENS = Set.of("pilot", "पायलट");
    private static final Set<String> COMPOUND_ORD_SUBTOKENS = Set.of("ord", "order", "ऑर्डर", "आर्डर");

    private static final Map<String, Integer> REPEAT_MULTIPLIERS = Map.of(
            "double", 2, "डबल", 2,
            "triple", 3, "ट्रिपल", 3);

    private static final Map<String, Integer> TENS_BASE = Map.of(
            "twenty", 20, "thirty", 30, "forty", 40, "fifty", 50,
            "sixty", 60, "seventy", 70, "eighty", 80, "ninety", 90);

    private static final Map<String, String> SINGLE_DIGIT_WORDS;
    private static final Map<String, String> TWO_DIGIT_WORDS;
    private static final Map<String, String> SPOKEN_LETTERS;

    static {
        Map<String, String> digits = new HashMap<>();
        putAll(digits, "0", "zero", "oh", "shunya", "shoonya", "sifar", "शून्य", "सिफर", "जीरो", "ओह");
        putAll(digits, "1", "one", "ek", "एक", "वन");
        putAll(digits, "2", "two", "do", "दो", "टू");
        putAll(digits, "3", "three", "teen", "तीन", "थ्री");
        putAll(digits, "4", "four", "char", "chaar", "चार", "फोर");
        putAll(digits, "5", "five", "panch", "paanch", "पाँच", "पांच", "फाइव");
        putAll(digits, "6", "six", "chhe", "cheh", "chhah", "छह", "छः", "सिक्स");
        putAll(digits, "7", "seven", "saat", "sat", "सात", "सेवन", "सेवेन");
        putAll(digits, "8", "eight", "aath", "ath", "आठ", "एट", "ऐट");
        putAll(digits, "9", "nine", "nau", "नौ", "नाइन", "नाईन");
        SINGLE_DIGIT_WORDS = Map.copyOf(digits);

        Map<String, String> twoDigits = new HashMap<>();
        putAll(twoDigits, "10", "ten", "das", "दस", "टेन");
        putAll(twoDigits, "11", "eleven", "gyarah", "ग्यारह");
        putAll(twoDigits, "12", "twelve", "barah", "बारह");
        putAll(twoDigits, "13", "thirteen", "terah", "तेरह");
        putAll(twoDigits, "14", "fourteen", "chaudah", "चौदह");
        putAll(twoDigits, "15", "fifteen", "pandrah", "पंद्रह");
        putAll(twoDigits, "16", "sixteen", "solah", "सोलह");
        putAll(twoDigits, "17", "seventeen", "satrah", "सत्रह");
        putAll(twoDigits, "18", "eighteen", "atharah", "अठारह");
        putAll(twoDigits, "19", "nineteen", "unnis", "उन्नीस");
        putAll(twoDigits, "20", "twenty", "bees", "बीस");
        putAll(twoDigits, "21", "ikkees", "इक्कीस");
        putAll(twoDigits, "22", "baais", "बाइस", "बाईस");
        putAll(twoDigits, "23", "teis", "तेइस", "तेईस");
        putAll(twoDigits, "24", "chaubees", "चौबीस");
        putAll(twoDigits, "25", "pachchees", "pachis", "पच्चीस");
        putAll(twoDigits, "26", "chhabbees", "छब्बीस");
        putAll(twoDigits, "27", "sattais", "सत्ताइस", "सत्ताईस");
        putAll(twoDigits, "28", "atthais", "अट्ठाइस");
        putAll(twoDigits, "29", "untees", "उनतीस");
        putAll(twoDigits, "30", "thirty", "tees", "तीस");
        putAll(twoDigits, "31", "ikteees", "इकतीस");
        putAll(twoDigits, "32", "battees", "बत्तीस");
        putAll(twoDigits, "33", "taintees", "तैंतीस");
        putAll(twoDigits, "34", "chautees", "चौंतीस");
        putAll(twoDigits, "35", "paintees", "पैंतीस");
        putAll(twoDigits, "36", "chattees", "छत्तीस");
        putAll(twoDigits, "37", "saintees", "सैंतीस");
        putAll(twoDigits, "38", "adtees", "अड़तीस");
        putAll(twoDigits, "39", "untaalees", "उनतालीस");
        putAll(twoDigits, "40", "forty", "chalis", "चालीस");
        putAll(twoDigits, "41", "iktaalees", "इकतालीस");
        putAll(twoDigits, "42", "bayalees", "बयालीस");
        putAll(twoDigits, "43", "taintalees", "तैंतालीस");
        putAll(twoDigits, "44", "chawalis", "चवालीस");
        putAll(twoDigits, "45", "paintalis", "पैंतालीस");
        putAll(twoDigits, "46", "chhiyalees", "छियालीस");
        putAll(twoDigits, "47", "saintalis", "सैंतालीस");
        putAll(twoDigits, "48", "adtalis", "अड़तालीस");
        putAll(twoDigits, "49", "unchas", "उनचास");
        putAll(twoDigits, "50", "fifty", "pachas", "पचास");
        putAll(twoDigits, "51", "ikyavan", "इक्यावन");
        putAll(twoDigits, "52", "bavan", "बावन");
        putAll(twoDigits, "53", "tirpan", "तिरपन");
        putAll(twoDigits, "54", "chauvan", "चौवन");
        putAll(twoDigits, "55", "pachpan", "पचपन");
        putAll(twoDigits, "56", "chhappan", "छप्पन");
        putAll(twoDigits, "57", "sattavan", "सत्तावन");
        putAll(twoDigits, "58", "atthavan", "अट्ठावन");
        putAll(twoDigits, "59", "unsath", "उनसठ");
        putAll(twoDigits, "60", "sixty", "saath", "साठ");
        putAll(twoDigits, "61", "iksath", "इकसठ");
        putAll(twoDigits, "62", "basath", "बासठ");
        putAll(twoDigits, "63", "tirsath", "तिरसठ");
        putAll(twoDigits, "64", "chausath", "चौंसठ");
        putAll(twoDigits, "65", "painsath", "पैंसठ");
        putAll(twoDigits, "66", "chhiyasath", "छियासठ");
        putAll(twoDigits, "67", "sadsath", "सड़सठ");
        putAll(twoDigits, "68", "adsath", "अड़सठ");
        putAll(twoDigits, "69", "unhattar", "उनहत्तर");
        putAll(twoDigits, "70", "seventy", "sattar", "सत्तर");
        putAll(twoDigits, "71", "ikhattar", "इकहत्तर");
        putAll(twoDigits, "72", "bahattar", "बहत्तर");
        putAll(twoDigits, "73", "tihattar", "तिहत्तर");
        putAll(twoDigits, "74", "chauhattar", "चौहत्तर");
        putAll(twoDigits, "75", "pachhattar", "पचहत्तर");
        putAll(twoDigits, "76", "chhihattar", "छिहत्तर");
        putAll(twoDigits, "77", "sathattar", "सतहत्तर");
        putAll(twoDigits, "78", "athhattar", "अठहत्तर");
        putAll(twoDigits, "79", "unasi", "उनासी");
        putAll(twoDigits, "80", "eighty", "assi", "अस्सी");
        putAll(twoDigits, "81", "ikyasi", "इक्यासी");
        putAll(twoDigits, "82", "bayasi", "बयासी");
        putAll(twoDigits, "83", "tirasi", "तिरासी");
        putAll(twoDigits, "84", "chaurasi", "चौरासी");
        putAll(twoDigits, "85", "pachasi", "पचासी");
        putAll(twoDigits, "86", "chhiyasi", "छियासी");
        putAll(twoDigits, "87", "satasi", "सतासी");
        putAll(twoDigits, "88", "athasi", "अठासी");
        putAll(twoDigits, "89", "navasi", "नवासी");
        putAll(twoDigits, "90", "ninety", "nabbe", "नब्बे");
        putAll(twoDigits, "91", "ikyanve", "इक्यानवे");
        putAll(twoDigits, "92", "banve", "बानवे");
        putAll(twoDigits, "93", "tiranve", "तिरानवे");
        putAll(twoDigits, "94", "chauranve", "चौरानवे");
        putAll(twoDigits, "95", "pachanve", "पचानवे");
        putAll(twoDigits, "96", "chhiyanve", "छियानवे");
        putAll(twoDigits, "97", "satanve", "सतानवे");
        putAll(twoDigits, "98", "athanve", "अट्ठानवे");
        putAll(twoDigits, "99", "ninyanve", "निन्यानवे");
        TWO_DIGIT_WORDS = Map.copyOf(twoDigits);

        Map<String, String> letters = new HashMap<>();
        putAll(letters, "a", "a", "ए");
        putAll(letters, "b", "b", "bee", "बी");
        putAll(letters, "c", "c", "see", "सी");
        putAll(letters, "d", "d", "dee", "डी");
        putAll(letters, "e", "e", "ई", "इ");
        putAll(letters, "f", "f", "ef", "एफ़", "एफ", "ऍफ");
        putAll(letters, "g", "g", "jee", "जी");
        putAll(letters, "h", "h", "aitch", "एच");
        putAll(letters, "i", "i", "आई");
        putAll(letters, "j", "j", "jay", "जे");
        putAll(letters, "k", "k", "kay", "के");
        putAll(letters, "l", "l", "el", "एल");
        putAll(letters, "m", "m", "em", "एम");
        putAll(letters, "n", "n", "en", "एन");
        putAll(letters, "o", "o", "ओ");
        putAll(letters, "p", "p", "pee", "पी");
        putAll(letters, "q", "q", "cue", "क्यू");
        putAll(letters, "r", "r", "ar", "आर");
        putAll(letters, "s", "s", "es", "एस");
        putAll(letters, "t", "t", "tee", "टी");
        putAll(letters, "u", "u", "यू");
        putAll(letters, "v", "v", "vee", "वी", "व्ही");
        putAll(letters, "w", "w", "doubleu", "डब्ल्यू", "डब्लू");
        putAll(letters, "x", "x", "ex", "एक्स");
        putAll(letters, "y", "y", "why", "वाई", "वाय");
        putAll(letters, "z", "z", "zed", "zee", "ज़ेड", "जेड");
        SPOKEN_LETTERS = Map.copyOf(letters);
    }

    private SpokenReferenceNormalizer() {}

    private static void putAll(Map<String, String> map, String value, String... keys) {
        for (String key : keys) {
            map.put(key.replace("\u093C", ""), value);
        }
    }

    static String replaceDevanagariDigits(String raw) {
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char ch = raw.charAt(i);
            if (ch >= '०' && ch <= '९') {
                sb.append((char) ('0' + (ch - '०')));
            } else {
                sb.append(ch);
            }
        }
        return sb.toString();
    }

    static String canonicalSkeleton(String cleanRef) {
        String normalized = replaceDevanagariDigits(cleanRef).toLowerCase(Locale.ROOT);
        StringBuilder sb = new StringBuilder(normalized.length());
        for (int i = 0; i < normalized.length(); i++) {
            char c = normalized.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    static boolean hasDigit(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= '0' && c <= '9') return true;
        }
        return false;
    }

    private static final Set<String> REPAIR_TOKENS = Set.of("sorry", "actually", "माफ़", "सॉरी");

    static SpanMatch matchTargetReference(List<String> tokens, int startFrom, String cleanRef, Set<String> framingWords) {
        String exactToken = replaceDevanagariDigits(cleanRef).toLowerCase(Locale.ROOT);
        for (int i = startFrom; i < tokens.size(); i++) {
            if (tokens.get(i).equals(exactToken)) {
                return new SpanMatch(i, i + 1);
            }
        }
        String skeleton = canonicalSkeleton(cleanRef);
        if (skeleton.length() < 6 || !hasDigit(skeleton)) {
            return null;
        }
        for (int i = startFrom; i < tokens.size(); i++) {
            SpanMatch span = matchAt(tokens, i, skeleton, framingWords);
            if (span != null) {
                return span;
            }
        }
        return null;
    }

    static SpanMatch matchRepairedReference(
            List<String> tokens, int startFrom, String cleanRef, Set<String> framingWords) {
        String skeleton = canonicalSkeleton(cleanRef);
        if (skeleton.length() < 6 || !hasDigit(skeleton)) {
            return null;
        }
        int lastRepairIdx = -1;
        for (int i = startFrom + 1; i < tokens.size() - 1; i++) {
            if (REPAIR_TOKENS.contains(tokens.get(i))) {
                lastRepairIdx = i;
            }
        }
        if (lastRepairIdx <= startFrom) {
            return null;
        }
        // Verify all tokens in [startFrom .. lastRepairIdx) are framing tokens or valid reference atoms
        boolean sawRefAtom = false;
        StringBuilder abortedLetters = new StringBuilder();
        int idx = startFrom;
        while (idx < lastRepairIdx) {
            String tok = tokens.get(idx);
            if (framingWords.contains(tok) || REPAIR_TOKENS.contains(tok)) {
                idx++;
                continue;
            }
            Atom atom = consumeAtom(tokens, idx, framingWords, abortedLetters.toString());
            if (atom == null) {
                return null;
            }
            sawRefAtom = true;
            if (!hasDigit(atom.chars()) && !atom.chars().isEmpty()) {
                abortedLetters.append(atom.chars());
            }
            idx += atom.consumed();
        }
        if (!sawRefAtom) {
            return null;
        }
        // Case A: Full corrected reference after repair token
        for (int i = lastRepairIdx + 1; i < tokens.size(); i++) {
            SpanMatch fullMatch = matchAt(tokens, i, skeleton, framingWords);
            if (fullMatch != null) {
                boolean tailClean = true;
                for (int k = fullMatch.endIndex(); k < tokens.size(); k++) {
                    if (!framingWords.contains(tokens.get(k))) {
                        tailClean = false;
                        break;
                    }
                }
                if (tailClean) {
                    return new SpanMatch(startFrom, fullMatch.endIndex());
                }
            }
        }
        // Case B: Corrected digit suffix after repair token when aborted segment stated matching alpha prefix
        int splitAt = -1;
        for (int i = 0; i < skeleton.length(); i++) {
            char c = skeleton.charAt(i);
            if (c >= '0' && c <= '9') {
                splitAt = i;
                break;
            }
        }
        if (splitAt > 0 && skeleton.substring(0, splitAt).equals(abortedLetters.toString())) {
            String suffixTarget = skeleton.substring(splitAt);
            for (int i = lastRepairIdx + 1; i < tokens.size(); i++) {
                SpanMatch sufMatch = matchAt(tokens, i, suffixTarget, framingWords);
                if (sufMatch != null) {
                    boolean cleanBetweenAndTail = true;
                    for (int k = lastRepairIdx + 1; k < tokens.size(); k++) {
                        if (k >= sufMatch.startIndex() && k < sufMatch.endIndex()) continue;
                        if (!framingWords.contains(tokens.get(k))) {
                            cleanBetweenAndTail = false;
                            break;
                        }
                    }
                    if (cleanBetweenAndTail) {
                        return new SpanMatch(startFrom, sufMatch.endIndex());
                    }
                }
            }
        }
        return null;
    }

    private static SpanMatch matchAt(List<String> tokens, int startIndex, String targetSkeleton, Set<String> framingWords) {
        StringBuilder acc = new StringBuilder();
        int idx = startIndex;
        boolean seenCompactWithDigits = false;
        while (idx < tokens.size()) {
            Atom atom = consumeAtom(tokens, idx, framingWords, acc.toString());
            if (atom == null) break;
            if (acc.isEmpty() && (atom.separator() || atom.ambiguousFraming())) break;
            if (atom.prefixOnly() && !acc.isEmpty()) break;
            if (atom.compactWithDigits() && (seenCompactWithDigits || (acc.length() >= 6 && hasDigit(acc.toString())))) break;
            acc.append(atom.chars());
            if (atom.compactWithDigits()) seenCompactWithDigits = true;
            idx += atom.consumed();
            if (!targetSkeleton.startsWith(acc.toString())) {
                return null;
            }
            if (acc.length() == targetSkeleton.length()) {
                return new SpanMatch(startIndex, idx);
            }
        }
        return null;
    }

    private static Atom consumeAtom(List<String> tokens, int index, Set<String> framingWords, String currentAcc) {
        String tok = tokens.get(index);
        if (SPOKEN_SEPARATORS.contains(tok)) {
            return new Atom("", 1, true, false, false, false);
        }
        if (currentAcc.isEmpty() && COMPOUND_PILOT_TOKENS.contains(tok) && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1);
            if (SPOKEN_SEPARATORS.contains(next) || COMPOUND_ORD_SUBTOKENS.contains(next)
                    || SINGLE_DIGIT_WORDS.containsKey(next) || TWO_DIGIT_WORDS.containsKey(next)
                    || REPEAT_MULTIPLIERS.containsKey(next) || "o".equals(SPOKEN_LETTERS.get(next))
                    || ALL_DIGITS_TOKEN.matcher(next).matches()
                    || next.startsWith("ord-") || (next.startsWith("ord") && hasDigit(next))) {
                return new Atom("pilot", 1, false, false, true, false);
            }
        }
        if ("pilot".equals(currentAcc) && COMPOUND_ORD_SUBTOKENS.contains(tok) && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1);
            if (SPOKEN_SEPARATORS.contains(next) || SINGLE_DIGIT_WORDS.containsKey(next)
                    || TWO_DIGIT_WORDS.containsKey(next) || REPEAT_MULTIPLIERS.containsKey(next)
                    || ALL_DIGITS_TOKEN.matcher(next).matches()) {
                return new Atom("ord", 1, false, false, false, false);
            }
        }
        Integer repeat = REPEAT_MULTIPLIERS.get(tok);
        if (repeat != null && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1);
            String singleDigit = SINGLE_DIGIT_WORDS.get(next);
            if (singleDigit == null && next.length() == 1 && next.charAt(0) >= '0' && next.charAt(0) <= '9') {
                singleDigit = next;
            }
            if (singleDigit != null) {
                return new Atom(singleDigit.repeat(repeat), 2, false, false, false, false);
            }
            String singleLetter = SPOKEN_LETTERS.get(next);
            if (singleLetter != null) {
                return new Atom(singleLetter.repeat(repeat), 2, false, false, false, false);
            }
            return null;
        }
        // Spoken thousand compounding after alpha prefix or digit ("one thousand one", "ref thousand one")
        String normTok = tok.replace("\u093C", "");
        String leadNum = SINGLE_DIGIT_WORDS.get(normTok);
        if (leadNum == null && normTok.length() == 1 && normTok.charAt(0) >= '1' && normTok.charAt(0) <= '9') {
            leadNum = normTok;
        }
        boolean isLeadThousand = leadNum != null && !"0".equals(leadNum) && index + 1 < tokens.size()
                && THOUSAND_WORDS.contains(tokens.get(index + 1).replace("\u093C", ""));
        boolean isBareThousand = !isLeadThousand && THOUSAND_WORDS.contains(normTok) && !currentAcc.isEmpty()
                && currentAcc.chars().allMatch(c -> c >= 'a' && c <= 'z');
        if (isLeadThousand || isBareThousand) {
            int accVal = isLeadThousand ? Integer.parseInt(leadNum) * 1000 : 1000;
            int consumed = isLeadThousand ? 2 : 1;
            if (index + consumed < tokens.size()) {
                String tailTok = tokens.get(index + consumed).replace("\u093C", "");
                int tailVal = 0;
                if (ALL_DIGITS_TOKEN.matcher(tailTok).matches() && tailTok.length() <= 3) {
                    tailVal = Integer.parseInt(tailTok);
                } else if (TWO_DIGIT_WORDS.containsKey(tailTok)) {
                    tailVal = Integer.parseInt(TWO_DIGIT_WORDS.get(tailTok));
                } else if (SINGLE_DIGIT_WORDS.containsKey(tailTok)) {
                    tailVal = Integer.parseInt(SINGLE_DIGIT_WORDS.get(tailTok));
                }
                if (tailVal > 0) {
                    accVal += tailVal;
                    consumed++;
                }
            }
            return new Atom(String.valueOf(accVal), consumed, false, false, false, false);
        }
        // Contextual 'o' / 'ओ' -> '0' coercion once reference prefix/digits are already started
        if (("o".equals(normTok) || "ओ".equals(normTok)) && !currentAcc.isEmpty()) {
            boolean inNumericSuffix = hasDigit(currentAcc)
                    || (index + 1 < tokens.size() && (SINGLE_DIGIT_WORDS.containsKey(tokens.get(index + 1).replace("\u093C", ""))
                            || ALL_DIGITS_TOKEN.matcher(tokens.get(index + 1)).matches()
                            || "o".equals(tokens.get(index + 1)) || "ओ".equals(tokens.get(index + 1))));
            if (inNumericSuffix) {
                return new Atom("0", 1, false, false, false, false);
            }
        }
        Integer tens = TENS_BASE.get(tok);
        if (tens != null && index + 1 < tokens.size()) {
            String unit = SINGLE_DIGIT_WORDS.get(tokens.get(index + 1));
            if (unit != null && !"0".equals(unit)) {
                return new Atom(String.valueOf(tens + Integer.parseInt(unit)), 2, false, false, false, false);
            }
        }
        String singleDigit = SINGLE_DIGIT_WORDS.get(normTok);
        if (singleDigit == null && tok.length() == 1 && tok.charAt(0) >= '0' && tok.charAt(0) <= '9') {
            singleDigit = tok;
        }
        if (singleDigit != null) {
            return new Atom(singleDigit, 1, false, false, false, false);
        }
        String twoDigit = TWO_DIGIT_WORDS.get(normTok);
        if (twoDigit != null) {
            return new Atom(twoDigit, 1, false, false, false, false);
        }
        String letter = SPOKEN_LETTERS.get(normTok);
        if (letter != null) {
            return new Atom(letter, 1, false, framingWords.contains(tok), false, false);
        }
        if (COMPACT_ALNUM_TOKEN.matcher(tok).matches() && !framingWords.contains(tok) && hasDigit(tok)) {
            return new Atom(tok.replace("-", ""), 1, false, false, false, true);
        }
        String compactPrefix = COMPACT_DEVANAGARI_PREFIXES.get(normTok);
        if (compactPrefix != null && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1).replace("\u093C", "");
            if (SPOKEN_SEPARATORS.contains(next) || SINGLE_DIGIT_WORDS.containsKey(next)
                    || TWO_DIGIT_WORDS.containsKey(next) || REPEAT_MULTIPLIERS.containsKey(next)
                    || THOUSAND_WORDS.contains(next)
                    || ALL_DIGITS_TOKEN.matcher(next).matches() || SPOKEN_LETTERS.containsKey(next)) {
                return new Atom(compactPrefix, 1, false, false, true, false);
            }
        }
        if (SHORT_PREFIX_TOKEN.matcher(tok).matches()
                && (!framingWords.contains(tok) || "ref".equals(tok))
                && index + 1 < tokens.size()) {
            String next = tokens.get(index + 1).replace("\u093C", "");
            if (SPOKEN_SEPARATORS.contains(next) || SINGLE_DIGIT_WORDS.containsKey(next)
                    || TWO_DIGIT_WORDS.containsKey(next) || REPEAT_MULTIPLIERS.containsKey(next)
                    || THOUSAND_WORDS.contains(next)
                    || ALL_DIGITS_TOKEN.matcher(next).matches()) {
                return new Atom(tok, 1, false, false, true, false);
            }
        }
        return null;
    }
}
