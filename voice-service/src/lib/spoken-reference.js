/**
 * Safe deterministic normalization for spoken alphanumeric order references in English,
 * Hindi, Hinglish, and Devanagari speech transcripts.
 *
 * Security invariants:
 * - Never fuzzy-matches wrong digits or wrong letters (100% character/digit match required).
 * - Requires canonical reference skeleton length >= 6 alphanumeric characters with >= 1 digit.
 * - Requires exact full buyer name tokens in order BEFORE the order reference.
 * - Rejects questions, negations, extra trailing words, or smuggled intent tokens.
 */

const TOKEN_STRIP = /^[,.;:!।"'()[\]]+|[,.;:!।"'()[\]]+$/gu;

const DEVANAGARI_DIGITS = new Map([
  ['०', '0'], ['१', '1'], ['२', '2'], ['३', '3'], ['४', '4'],
  ['५', '5'], ['६', '6'], ['७', '7'], ['८', '8'], ['९', '9'],
]);

const SINGLE_DIGIT_WORDS = new Map([
  ['zero', '0'], ['oh', '0'], ['shunya', '0'], ['shoonya', '0'], ['sifar', '0'], ['शून्य', '0'], ['सिफर', '0'], ['ज़ीरो', '0'], ['जीरो', '0'],
  ['one', '1'], ['ek', '1'], ['एक', '1'], ['वन', '1'],
  ['two', '2'], ['do', '2'], ['दो', '2'], ['टू', '2'],
  ['three', '3'], ['teen', '3'], ['तीन', '3'], ['थ्री', '3'],
  ['four', '4'], ['char', '4'], ['chaar', '4'], ['चार', '4'], ['फ़ोर', '4'], ['फोर', '4'],
  ['five', '5'], ['panch', '5'], ['paanch', '5'], ['पाँच', '5'], ['पांच', '5'], ['फ़ाइव', '5'], ['फाइव', '5'],
  ['six', '6'], ['chhe', '6'], ['cheh', '6'], ['chhah', '6'], ['छह', '6'], ['छः', '6'], ['सिक्स', '6'],
  ['seven', '7'], ['saat', '7'], ['sat', '7'], ['सात', '7'], ['सेवन', '7'],
  ['eight', '8'], ['aath', '8'], ['ath', '8'], ['आठ', '8'], ['एट', '8'],
  ['nine', '9'], ['nau', '9'], ['नौ', '9'], ['नाइन', '9'],
]);

const TWO_DIGIT_WORDS = new Map([
  ['ten', '10'], ['das', '10'], ['दस', '10'],
  ['eleven', '11'], ['gyarah', '11'], ['ग्यारह', '11'],
  ['twelve', '12'], ['barah', '12'], ['बारह', '12'],
  ['thirteen', '13'], ['terah', '13'], ['तेरह', '13'],
  ['fourteen', '14'], ['chaudah', '14'], ['चौदह', '14'],
  ['fifteen', '15'], ['pandrah', '15'], ['पंद्रह', '15'],
  ['sixteen', '16'], ['solah', '16'], ['सोलह', '16'],
  ['seventeen', '17'], ['satrah', '17'], ['सत्रह', '17'],
  ['十八', '18'], ['eighteen', '18'], ['atharah', '18'], ['अठारह', '18'],
  ['nineteen', '19'], ['unnis', '19'], ['उन्नीस', '19'],
  ['twenty', '20'], ['bees', '20'], ['बीस', '20'],
  ['thirty', '30'], ['tees', '30'], ['तीस', '30'],
  ['forty', '40'], ['chalis', '40'], ['चालीस', '40'],
  ['fifty', '50'], ['pachas', '50'], ['पचास', '50'],
  ['sixty', '60'], ['saath', '60'], ['साठ', '60'],
  ['seventy', '70'], ['sattar', '70'], ['सत्तर', '70'],
  ['eighty', '80'], ['assi', '80'], ['अस्सी', '80'],
  ['ninety', '90'], ['nabbe', '90'], ['नब्बे', '90'],
]);

const TENS_BASE = new Map([
  ['twenty', 20], ['thirty', 30], ['forty', 40], ['fifty', 50],
  ['sixty', 60], ['seventy', 70], ['eighty', 80], ['ninety', 90],
]);

const SPOKEN_LETTERS = new Map([
  ['a', 'a'], ['ए', 'a'],
  ['b', 'b'], ['bee', 'b'], ['बी', 'b'],
  ['c', 'c'], ['see', 'c'], ['सी', 'c'],
  ['d', 'd'], ['dee', 'd'], ['डी', 'd'],
  ['e', 'e'], ['ई', 'e'],
  ['f', 'f'], ['ef', 'f'], ['एफ़', 'f'], ['एफ', 'f'],
  ['g', 'g'], ['jee', 'g'], ['जी', 'g'],
  ['h', 'h'], ['aitch', 'h'], ['एच', 'h'],
  ['i', 'i'], ['आई', 'i'],
  ['j', 'j'], ['jay', 'j'], ['जे', 'j'],
  ['k', 'k'], ['kay', 'k'], ['के', 'k'],
  ['l', 'l'], ['el', 'l'], ['एल', 'l'],
  ['m', 'm'], ['em', 'm'], ['एम', 'm'],
  ['n', 'n'], ['en', 'n'], ['एन', 'n'],
  ['o', 'o'], ['ओ', 'o'],
  ['p', 'p'], ['pee', 'p'], ['पी', 'p'],
  ['q', 'q'], ['cue', 'q'], ['क्यू', 'q'],
  ['r', 'r'], ['ar', 'r'], ['आर', 'r'],
  ['s', 's'], ['es', 's'], ['एस', 's'],
  ['t', 't'], ['tee', 't'], ['टी', 't'],
  ['u', 'u'], ['यू', 'u'],
  ['v', 'v'], ['vee', 'v'], ['वी', 'v'],
  ['w', 'w'], ['doubleu', 'w'], ['डब्ल्यू', 'w'],
  ['x', 'x'], ['ex', 'x'], ['एक्स', 'x'],
  ['y', 'y'], ['why', 'y'], ['वाई', 'y'],
  ['z', 'z'], ['zed', 'z'], ['zee', 'z'], ['ज़ेड', 'z'], ['जेड', 'z'],
]);

const SPOKEN_SEPARATORS = new Set([
  '-', 'dash', 'hyphen', 'minus', 'slash', 'डैश', 'हाइफ़न', 'हाइफन',
]);

const COMPOUND_PILOT_TOKENS = new Set(['pilot', 'पायलट']);
const COMPOUND_ORD_SUBTOKENS = new Set(['ord', 'order', 'ऑर्डर', 'आर्डर']);

const REPEAT_MULTIPLIERS = new Map([
  ['double', 2], ['डबल', 2],
  ['triple', 3], ['ट्रिपल', 3],
]);

export const IDENTITY_FRAMING_WORDS = new Set([
  'hello', 'hi', 'namaste', 'haan', 'han', 'ji', 'jee', 'yes', 'sorry', 'maaf', 'kijiye',
  'madam', 'maam', 'sir', 'bhaiya', 'bhai', 'please', 'kripya', 'uh', 'um', 'hmm',
  'my', 'name', 'is', 'i', 'am', 'this', 'speaking', 'and', 'the',
  'order', 'oder', 'aarder', 'booking', 'reference', 'ref', 'number', 'no', 'id',
  'mera', 'naam', 'hai', 'main', 'mai', 'hoon', 'hun', 'hu', 'bol', 'raha', 'rahi', 'aur', 'ka',
  'नमस्ते', 'हाँ', 'जी', 'माफ़', 'कीजिए', 'मेरा', 'नाम', 'है', 'मैं', 'हूँ', 'बोल', 'रहा', 'रही', 'और', 'का', 'ऑर्डर', 'आर्डर', 'बुकिंग', 'नंबर',
  'यह', 'ये', 'रेफरेंस', 'आईडी', 'मैडम', 'सर', 'भैया', 'कृपया', 'हम्म',
]);

export function replaceDevanagariDigits(text) {
  if (typeof text !== 'string') return '';
  let out = '';
  for (const ch of text) {
    out += DEVANAGARI_DIGITS.get(ch) ?? ch;
  }
  return out;
}

export function tokenizeIdentityUtterance(raw) {
  if (typeof raw !== 'string') return [];
  return replaceDevanagariDigits(raw)
    .trim()
    .split(/\s+/)
    .map(part => part.replace(TOKEN_STRIP, '').toLowerCase())
    .filter(Boolean);
}

export function canonicalReferenceSkeleton(ref) {
  if (typeof ref !== 'string') return '';
  return replaceDevanagariDigits(ref).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Attempts to convert a single token (or pair like "double zero" / "twenty four") into
 * canonical lowercase alphanumeric characters for an order reference.
 * Returns { chars, consumed } or null if the token cannot belong to a spoken order reference.
 */
function consumeReferenceAtom(tokens, index, currentAcc = '') {
  const tok = tokens[index];
  if (!tok) return null;

  if (SPOKEN_SEPARATORS.has(tok)) {
    return { chars: '', consumed: 1, separator: true };
  }

  if (currentAcc === '' && COMPOUND_PILOT_TOKENS.has(tok) && index + 1 < tokens.length) {
    const next = tokens[index + 1];
    if (
      SPOKEN_SEPARATORS.has(next) ||
      COMPOUND_ORD_SUBTOKENS.has(next) ||
      SINGLE_DIGIT_WORDS.has(next) ||
      TWO_DIGIT_WORDS.has(next) ||
      REPEAT_MULTIPLIERS.has(next) ||
      SPOKEN_LETTERS.get(next) === 'o' ||
      /^\d+$/.test(next) ||
      /^ord-?\d+$/i.test(next)
    ) {
      return { chars: 'pilot', consumed: 1, separator: false, prefixOnly: true };
    }
  }

  if (currentAcc === 'pilot' && COMPOUND_ORD_SUBTOKENS.has(tok) && index + 1 < tokens.length) {
    const next = tokens[index + 1];
    if (
      SPOKEN_SEPARATORS.has(next) ||
      SINGLE_DIGIT_WORDS.has(next) ||
      TWO_DIGIT_WORDS.has(next) ||
      REPEAT_MULTIPLIERS.has(next) ||
      /^\d+$/.test(next)
    ) {
      return { chars: 'ord', consumed: 1, separator: false, prefixOnly: false };
    }
  }

  const repeat = REPEAT_MULTIPLIERS.get(tok);
  if (repeat && index + 1 < tokens.length) {
    const nextTok = tokens[index + 1];
    const singleDigit = SINGLE_DIGIT_WORDS.get(nextTok) ?? (/^[0-9]$/.test(nextTok) ? nextTok : null);
    if (singleDigit !== null) {
      return { chars: singleDigit.repeat(repeat), consumed: 2, separator: false };
    }
    const singleLetter = SPOKEN_LETTERS.get(nextTok);
    if (singleLetter) {
      return { chars: singleLetter.repeat(repeat), consumed: 2, separator: false };
    }
    return null;
  }

  const tensVal = TENS_BASE.get(tok);
  if (tensVal !== undefined && index + 1 < tokens.length) {
    const unitDigit = SINGLE_DIGIT_WORDS.get(tokens[index + 1]);
    if (unitDigit !== undefined && unitDigit !== '0') {
      return { chars: String(tensVal + Number(unitDigit)), consumed: 2, separator: false };
    }
  }

  if (/^[0-9]$/.test(tok) || SINGLE_DIGIT_WORDS.has(tok)) {
    return { chars: SINGLE_DIGIT_WORDS.get(tok) ?? tok, consumed: 1, separator: false };
  }
  if (TWO_DIGIT_WORDS.has(tok)) {
    return { chars: TWO_DIGIT_WORDS.get(tok), consumed: 1, separator: false };
  }
  // Note: avoid consuming framing words like 'ji'/'जी' unless part of an explicit multi-token reference span
  if (SPOKEN_LETTERS.has(tok)) {
    return { chars: SPOKEN_LETTERS.get(tok), consumed: 1, separator: false, ambiguousFraming: IDENTITY_FRAMING_WORDS.has(tok), isWord: false };
  }
  // Compact alphanumeric reference token (e.g. "ref-1001", "1001", "ord1001")
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tok) && !IDENTITY_FRAMING_WORDS.has(tok) && /\d/.test(tok)) {
    return { chars: tok.replace(/-/g, ''), consumed: 1, separator: false, compactWithDigits: true };
  }
  // Short prefix before digits/separator (e.g. "ord" in "ord 1001", "ref" in "ref 1001" when followed directly by digits/separator)
  if (/^[a-z]{2,5}$/.test(tok) && (!IDENTITY_FRAMING_WORDS.has(tok) || tok === 'ref') && index + 1 < tokens.length) {
    const next = tokens[index + 1];
    if (SPOKEN_SEPARATORS.has(next) || SINGLE_DIGIT_WORDS.has(next) || TWO_DIGIT_WORDS.has(next) ||
        REPEAT_MULTIPLIERS.has(next) || /^\d+$/.test(next)) {
      return { chars: tok, consumed: 1, separator: false, prefixOnly: true };
    }
  }
  return null;
}

/**
 * Extracts a normalized alphanumeric order-reference span starting at `startIndex`.
 * Returns { skeleton, endIndex } when a valid >=6 char alphanumeric reference with >=1 digit is formed.
 */
export function extractSpokenReferenceAt(tokens, startIndex, targetSkeleton = null) {
  if (!Array.isArray(tokens) || startIndex < 0 || startIndex >= tokens.length) return null;
  let acc = '';
  let idx = startIndex;
  let bestMatch = null;
  let seenCompactWithDigits = false;

  while (idx < tokens.length) {
    const atom = consumeReferenceAtom(tokens, idx, acc);
    if (!atom) break;
    // Do not start a reference on a separator or a framing word like "ji"
    if (acc.length === 0 && (atom.separator || atom.ambiguousFraming)) break;
    // Do not allow a multi-letter prefix after characters have already accumulated, or two separate compact reference tokens (e.g. "REF-1001 REF-1002")
    if (atom.prefixOnly && acc.length > 0) break;
    if (atom.compactWithDigits && (seenCompactWithDigits || (acc.length >= 6 && /\d/.test(acc)))) break;
    // Stop before trailing framing words like "hai" / "ji" once target skeleton is already matched
    if (targetSkeleton && acc === targetSkeleton) break;
    if (atom.ambiguousFraming && acc.length >= 6 && /\d/.test(acc) && !targetSkeleton) break;

    acc += atom.chars;
    if (atom.compactWithDigits) seenCompactWithDigits = true;
    idx += atom.consumed;

    if (targetSkeleton) {
      if (!targetSkeleton.startsWith(acc)) return null;
      if (acc === targetSkeleton) {
        return { skeleton: acc, startIndex, endIndex: idx };
      }
    } else if (acc.length >= 6 && acc.length <= 64 && /\d/.test(acc)) {
      bestMatch = { skeleton: acc, startIndex, endIndex: idx };
    }
    if (acc.length > 64) return null;
  }
  return targetSkeleton ? null : bestMatch;
}

/**
 * Local worker-side check (before backend context call, where canonical name/reference are still withheld):
 * verifies that the utterance contains at least one plausible buyer name token followed by
 * exactly one plausible spoken/compact order reference (>=6 alphanumeric chars with >=1 digit)
 * and no smuggled intent verbs or negations.
 */
export function hasPlausibleSpokenRecipientIdentity(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('?')) return false;
  if (/\b(not|no|nahi|nahin|mat|wrong|galat|refuse|cancel)\b|नहीं|मत|गलत|कैंसिल|रद्द/iu.test(raw)) {
    return false;
  }
  const tokens = tokenizeIdentityUtterance(raw);
  if (tokens.length < 2) return false;

  // Try each possible reference start position after at least 1 alphabetic non-framing name token;
  // name tokens may never contain digits, and multiple order references in one utterance must be rejected.
  let nonFramingNameCount = 0;
  let invalidPreRefDigit = false;
  const candidateSpans = [];
  for (let i = 0; i < tokens.length; i++) {
    if (i > 0 && nonFramingNameCount >= 1 && !invalidPreRefDigit) {
      const span = extractSpokenReferenceAt(tokens, i, null);
      if (span) {
        let trailingAllFraming = true;
        for (let k = span.endIndex; k < tokens.length; k++) {
          if (!IDENTITY_FRAMING_WORDS.has(tokens[k])) {
            trailingAllFraming = false;
            break;
          }
        }
        if (trailingAllFraming) {
          candidateSpans.push(span);
          // Advance past this matched reference span so suffixes of the same span (e.g. "R D 1 0 0 1" inside "O R D 1 0 0 1") are not double-counted,
          // while a second disjoint reference (e.g. "REF-1001 REF-1002") is still detected at span.endIndex.
          for (let consumedIdx = i; consumedIdx < span.endIndex; consumedIdx++) {
            if (/\d/.test(tokens[consumedIdx]) || SINGLE_DIGIT_WORDS.has(tokens[consumedIdx]) || TWO_DIGIT_WORDS.has(tokens[consumedIdx])) {
              invalidPreRefDigit = true;
            }
          }
          i = span.endIndex - 1;
          continue;
        }
      }
    }
    if (/\d/.test(tokens[i]) || SINGLE_DIGIT_WORDS.has(tokens[i]) || TWO_DIGIT_WORDS.has(tokens[i])) {
      invalidPreRefDigit = true;
    } else if (!IDENTITY_FRAMING_WORDS.has(tokens[i])) {
      nonFramingNameCount++;
    }
  }
  return candidateSpans.length === 1;
}

/**
 * Authoritative exact-match verification against canonical buyer full name and order reference.
 */
export function verifySpokenRecipientIdentity(utterance, expectedName, expectedReference) {
  if (typeof utterance !== 'string' || typeof expectedName !== 'string' || typeof expectedReference !== 'string') {
    return false;
  }
  if (utterance.includes('?')) return false;
  const cleanRef = expectedReference.trim();
  const refSkeleton = canonicalReferenceSkeleton(cleanRef);
  if (cleanRef.length < 6 || refSkeleton.length < 6 || !/\d/.test(refSkeleton)) return false;

  const uTokens = tokenizeIdentityUtterance(utterance);
  const nameTokens = tokenizeIdentityUtterance(expectedName);
  if (nameTokens.length === 0 || uTokens.length < nameTokens.length + 1) return false;

  let nameIdx = -1;
  for (let i = 0; i <= uTokens.length - nameTokens.length; i++) {
    let ok = true;
    for (let j = 0; j < nameTokens.length; j++) {
      if (uTokens[i + j] !== nameTokens[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      nameIdx = i;
      break;
    }
  }
  if (nameIdx < 0) return false;

  const afterName = nameIdx + nameTokens.length;
  let matchedSpan = null;
  for (let i = afterName; i < uTokens.length; i++) {
    const span = extractSpokenReferenceAt(uTokens, i, refSkeleton);
    if (span) {
      matchedSpan = span;
      break;
    }
  }
  if (!matchedSpan) return false;

  for (let i = 0; i < uTokens.length; i++) {
    if ((i >= nameIdx && i < afterName) || (i >= matchedSpan.startIndex && i < matchedSpan.endIndex)) {
      continue;
    }
    if (!IDENTITY_FRAMING_WORDS.has(uTokens[i])) {
      return false;
    }
  }
  return true;
}
