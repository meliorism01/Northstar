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
  ['zero', '0'], ['oh', '0'], ['ओह', '0'], ['shunya', '0'], ['shoonya', '0'], ['sifar', '0'], ['शून्य', '0'], ['सिफर', '0'], ['जीरो', '0'],
  ['one', '1'], ['ek', '1'], ['एक', '1'], ['वन', '1'],
  ['two', '2'], ['do', '2'], ['दो', '2'], ['टू', '2'],
  ['three', '3'], ['teen', '3'], ['तीन', '3'], ['थ्री', '3'],
  ['four', '4'], ['char', '4'], ['chaar', '4'], ['चार', '4'], ['फोर', '4'],
  ['five', '5'], ['panch', '5'], ['paanch', '5'], ['पाँच', '5'], ['पांच', '5'], ['फाइव', '5'],
  ['six', '6'], ['chhe', '6'], ['cheh', '6'], ['chhah', '6'], ['छह', '6'], ['छः', '6'], ['सिक्स', '6'],
  ['seven', '7'], ['saat', '7'], ['sat', '7'], ['सात', '7'], ['सेवन', '7'], ['सेवेन', '7'],
  ['eight', '8'], ['aath', '8'], ['ath', '8'], ['आठ', '8'], ['एट', '8'], ['ऐट', '8'],
  ['nine', '9'], ['nau', '9'], ['नौ', '9'], ['नाइन', '9'], ['नाईन', '9'],
]);

const TWO_DIGIT_WORDS = new Map([
  ['ten', '10'], ['टेन', '10'], ['das', '10'], ['दस', '10'],
  ['eleven', '11'], ['gyarah', '11'], ['ग्यारह', '11'],
  ['twelve', '12'], ['barah', '12'], ['बारह', '12'],
  ['thirteen', '13'], ['terah', '13'], ['तेरह', '13'],
  ['fourteen', '14'], ['chaudah', '14'], ['चौदह', '14'],
  ['fifteen', '15'], ['pandrah', '15'], ['पंद्रह', '15'],
  ['sixteen', '16'], ['solah', '16'], ['सोलह', '16'],
  ['seventeen', '17'], ['satrah', '17'], ['सत्रह', '17'],
  ['eighteen', '18'], ['atharah', '18'], ['अठारह', '18'],
  ['nineteen', '19'], ['unnis', '19'], ['उन्नीस', '19'],
  ['twenty', '20'], ['bees', '20'], ['बीस', '20'],
  ['ikkees', '21'], ['इक्कीस', '21'], ['baais', '22'], ['बाइस', '22'], ['बाईस', '22'],
  ['teis', '23'], ['तेइस', '23'], ['तेईस', '23'], ['chaubees', '24'], ['चौबीस', '24'],
  ['pachchees', '25'], ['pachis', '25'], ['पच्चीस', '25'], ['chhabbees', '26'], ['छब्बीस', '26'],
  ['sattais', '27'], ['सत्ताइस', '27'], ['सत्ताईस', '27'], ['atthais', '28'], ['अट्ठाइस', '28'],
  ['untees', '29'], ['उनतीस', '29'], ['thirty', '30'], ['tees', '30'], ['तीस', '30'],
  ['ikteees', '31'], ['इकतीस', '31'], ['battees', '32'], ['बत्तीस', '32'], ['taintees', '33'], ['तैंतीस', '33'],
  ['chautees', '34'], ['चौंतीस', '34'], ['paintees', '35'], ['पैंतीस', '35'], ['chattees', '36'], ['छत्तीस', '36'],
  ['saintees', '37'], ['सैंतीस', '37'], ['adtees', '38'], ['अड़तीस', '38'], ['untaalees', '39'], ['उनतालीस', '39'],
  ['chalis', '40'], ['forty', '40'], ['चालीस', '40'],
  ['iktaalees', '41'], ['इकतालीस', '41'], ['bayalees', '42'], ['बयालीस', '42'], ['taintalees', '43'], ['तैंतालीस', '43'],
  ['chawalis', '44'], ['चवालीस', '44'], ['paintalis', '45'], ['पैंतालीस', '45'], ['chhiyalees', '46'], ['छियालीस', '46'],
  ['saintalis', '47'], ['सैंतालीस', '47'], ['adtalis', '48'], ['अड़तालीस', '48'], ['unchas', '49'], ['उनचास', '49'],
  ['fifty', '50'], ['pachas', '50'], ['पचास', '50'],
  ['ikyavan', '51'], ['इक्यावन', '51'], ['bavan', '52'], ['बावन', '52'], ['tirpan', '53'], ['तिरपन', '53'],
  ['chauvan', '54'], ['चौवन', '54'], ['pachpan', '55'], ['पचपन', '55'], ['chhappan', '56'], ['छप्पन', '56'],
  ['sattavan', '57'], ['सत्तावन', '57'], ['atthavan', '58'], ['अट्ठावन', '58'], ['unsath', '59'], ['उनसठ', '59'],
  ['sixty', '60'], ['saath', '60'], ['साठ', '60'],
  ['iksath', '61'], ['इकसठ', '61'], ['basath', '62'], ['बासठ', '62'], ['tirsath', '63'], ['तिरसठ', '63'],
  ['chausath', '64'], ['चौंसठ', '64'], ['painsath', '65'], ['पैंसठ', '65'], ['chhiyasath', '66'], ['छियासठ', '66'],
  ['sadsath', '67'], ['सड़सठ', '67'], ['adsath', '68'], ['अड़सठ', '68'], ['unhattar', '69'], ['उनहत्तर', '69'],
  ['seventy', '70'], ['sattar', '70'], ['सत्तर', '70'],
  ['ikhattar', '71'], ['इकहत्तर', '71'], ['bahattar', '72'], ['बहत्तर', '72'], ['tihattar', '73'], ['तिहत्तर', '73'],
  ['chauhattar', '74'], ['चौहत्तर', '74'], ['pachhattar', '75'], ['पचहत्तर', '75'], ['chhihattar', '76'], ['छिहत्तर', '76'],
  ['sathattar', '77'], ['सतहत्तर', '77'], ['athhattar', '78'], ['अठहत्तर', '78'], ['unasi', '79'], ['उनासी', '79'],
  ['eighty', '80'], ['assi', '80'], ['अस्सी', '80'],
  ['ikyasi', '81'], ['इक्यासी', '81'], ['bayasi', '82'], ['बयासी', '82'], ['tirasi', '83'], ['तिरासी', '83'],
  ['chaurasi', '84'], ['चौरासी', '84'], ['pachasi', '85'], ['पचासी', '85'], ['chhiyasi', '86'], ['छियासी', '86'],
  ['satasi', '87'], ['सतासी', '87'], ['athasi', '88'], ['अठासी', '88'], ['navasi', '89'], ['नवासी', '89'],
  ['ninety', '90'], ['nabbe', '90'], ['नब्बे', '90'],
  ['ikyanve', '91'], ['इक्यानवे', '91'], ['banve', '92'], ['बानवे', '92'], ['tiranve', '93'], ['तिरानवे', '93'],
  ['chauranve', '94'], ['चौरानवे', '94'], ['pachanve', '95'], ['पचानवे', '95'], ['chhiyanve', '96'], ['छियानवे', '96'],
  ['satanve', '97'], ['सतानवे', '97'], ['athanve', '98'], ['अट्ठानवे', '98'], ['ninyanve', '99'], ['निन्यानवे', '99'],
]);

const TENS_BASE = new Map([
  ['twenty', 20], ['thirty', 30], ['forty', 40], ['fifty', 50],
  ['sixty', 60], ['seventy', 70], ['eighty', 80], ['ninety', 90],
]);

const SPOKEN_LETTERS = new Map([
  ['a', 'a'], ['ए', 'a'], ['ऐ', 'a'],
  ['b', 'b'], ['bee', 'b'], ['बी', 'b'],
  ['c', 'c'], ['see', 'c'], ['सी', 'c'],
  ['d', 'd'], ['dee', 'd'], ['डी', 'd'],
  ['e', 'e'], ['ई', 'e'], ['इ', 'e'],
  ['f', 'f'], ['ef', 'f'], ['एफ', 'f'], ['ऍफ', 'f'], ['ऐफ', 'f'],
  ['g', 'g'], ['jee', 'g'], ['जी', 'g'],
  ['h', 'h'], ['aitch', 'h'], ['एच', 'h'],
  ['i', 'i'], ['आई', 'i'], ['आइ', 'i'],
  ['j', 'j'], ['jay', 'j'], ['जे', 'j'],
  ['k', 'k'], ['kay', 'k'], ['के', 'k'],
  ['l', 'l'], ['el', 'l'], ['एल', 'l'], ['ऐल', 'l'],
  ['m', 'm'], ['em', 'm'], ['एम', 'm'], ['ऐम', 'm'],
  ['n', 'n'], ['en', 'n'], ['एन', 'n'], ['ऐन', 'n'],
  ['o', 'o'], ['ओ', 'o'],
  ['p', 'p'], ['pee', 'p'], ['पी', 'p'],
  ['q', 'q'], ['cue', 'q'], ['क्यू', 'q'],
  ['r', 'r'], ['ar', 'r'], ['आर', 'r'],
  ['s', 's'], ['es', 's'], ['एस', 's'], ['ऐस', 's'],
  ['t', 't'], ['tee', 't'], ['टी', 't'],
  ['u', 'u'], ['यू', 'u'],
  ['v', 'v'], ['vee', 'v'], ['वी', 'v'], ['व्ही', 'v'],
  ['w', 'w'], ['doubleu', 'w'], ['डब्ल्यू', 'w'], ['डब्लू', 'w'],
  ['x', 'x'], ['ex', 'x'], ['एक्स', 'x'], ['ऐक्स', 'x'],
  ['y', 'y'], ['why', 'y'], ['वाई', 'y'], ['वाय', 'y'],
  ['z', 'z'], ['zed', 'z'], ['zee', 'z'], ['जेड', 'z'],
]);

const SPOKEN_SEPARATORS = new Set([
  '-', '—', '–', 'dash', 'hyphen', 'minus', 'slash', 'डैश', 'हाइफन', 'स्लैश',
]);

const COMPACT_DEVANAGARI_PREFIXES = new Map([
  ['आरईएफ', 'ref'],
  ['आरइएफ', 'ref'],
  ['आरेफ', 'ref'],
  ['रेफ', 'ref'],
  ['ओआरडी', 'ord'],
  ['ऑर्ड', 'ord'],
  ['एनएस', 'ns'],
  ['सीओडी', 'cod'],
  ['पायलट', 'pilot'],
]);

const COMPOUND_PILOT_TOKENS = new Set(['pilot', 'पायलट']);
const COMPOUND_ORD_SUBTOKENS = new Set(['ord', 'order', 'ऑर्डर', 'आर्डर']);

const REPEAT_MULTIPLIERS = new Map([
  ['double', 2], ['डबल', 2],
  ['triple', 3], ['ट्रिपल', 3],
]);

export const IDENTITY_FRAMING_WORDS = new Set([
  'hello', 'hi', 'hey', 'there', 'namaste', 'namaskar', 'haan', 'han', 'haanji', 'hanji', 'ji', 'jee', 'yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'sure', 'sorry', 'maaf', 'kijiye',
  'madam', 'maam', "ma'am", 'mam', 'sir', 'sirji', 'bhaiya', 'bhai', 'didi', 'sister', 'brother', 'please', 'kripya', 'uh', 'uhh', 'um', 'umm', 'hmm', 'hm', 'well', 'actually', 'just',
  'good', 'morning', 'afternoon', 'evening', 'myself', 'me', 'your', 'so', 'then', 'full', 'complete', 'registered', 'linked', 'printed', 'called',
  'my', 'name', 'is', 'i', 'am', "i'm", 'im', "it's", "that's", 'this', 'here', 'from', 'side', 'speaking', 'calling', 'talking', 'telling', 'reading', 'reads', 'says', 'listed', 'written', 'shows', 'showing', 'mention', 'mentioned', 'shared', 'given', 'you', 'reached', 'directly', 'holding', 'front', 'tracking', 'back', 'line', 'now', 'person', 'phone', 'and', 'the', 'a', 'an', 'of', 'on', 'in', 'at', 'to', 'by', 'as', 'it', 'only',
  'for', 'regarding', 'about', 'with', 'note', 'its', 'that', 'mr', 'mr.', 'mrs', 'mrs.', 'ms', 'miss', 'dr', 'shri', 'shrimati', 'caller', 'recipient', 'buyer', 'customer', 'client', 'holder', 'self',
  'order', 'oder', 'aarder', 'booking', 'confirmation', 'parcel', 'slip', 'receipt', 'invoice', 'code', 'reference', 'ref', 'serial', 'number', 'num', 'nambar', 'no', 'id', 'pin', 'pincode', 'digit', 'digits', 'letter', 'letters', 'alphanumeric', 'verify', 'verified', 'verification', 'check', 'thank', 'thanks', 'right', 'correct', 'same', 'available', 'details',
  'mera', 'meri', 'mere', 'naam', 'poora', 'poori', 'pura', 'puri', 'hai', 'hain', 'main', 'mai', 'hoon', 'hun', 'hu', 'hum', 'apna', 'apni', 'apne', 'khud', 'bol', 'raha', 'rahi', 'rahe', 'baat', 'kar', 'lijiye', 'karo', 'bataya', 'batata', 'batati', 'diya', 'likho', 'likh', 'likha', 'dikha', 'dikh', 'darj', 'parchi', 'aaya', 'hua', 'tha', 'laga', 'jagah', 'sahi', 'bilkul', 'aur', 'ka', 'ki', 'ke', 'se', 'ko', 'ne', 'me', 'mein', 'toh', 'hi', 'bhi', 'yeh', 'ye', 'yahi', 'wo', 'woh', 'wohi', 'liye', 'baare', 'wala', 'wali', 'wale', 'par', 'pe', 'achha', 'accha', 'theek', 'thik', 'suno', 'dekho', 'arre', 'arey', 'screen', 'app', 'sms', 'message',
  'नमस्ते', 'नमस्कार', 'अरे', 'हाँ', 'हाँजी', 'जीहाँ', 'जी', 'माफ', 'सॉरी', 'कीजिए', 'कीजिये', 'करिए', 'करिये', 'करें', 'लीजिए', 'लीजिये', 'दीजिए', 'दीजिये', 'लिखिए', 'लिख', 'लिखो', 'लिखा', 'लिखी', 'दिखा', 'दिख', 'दिखता', 'दिखती', 'दर्ज', 'रजिस्टर्ड', 'प्रिंट', 'मिला', 'मिली', 'नोट', 'बता', 'बताइए', 'बताइये', 'बताता', 'बताती', 'सुनो', 'सुनिए', 'सुनिये', 'देखो', 'देखिए', 'देखिये', 'नं', 'संदर्भ', 'सन्दर्भ', 'पहचान', 'सत्यापन', 'ठीक', 'अच्छा', 'बिल्कुल', 'बिलकुल', 'सही', 'चेक', 'वेरीफाई', 'धन्यवाद', 'शुक्रिया', 'बोलिए', 'बोलिये', 'कहिए', 'कहिये', 'पूछिए', 'पूछिये',
  'मेरा', 'मेरी', 'मेरे', 'नाम', 'पूरा', 'पूरी', 'है', 'हैं', 'मैं', 'हूँ', 'हूं', 'हम', 'हमारा', 'हमारी', 'हमारे', 'अपना', 'अपनी', 'अपने', 'खुद', 'स्वयं', 'बोल', 'रहा', 'रही', 'रहे', 'बात', 'हो', 'रही', 'किया', 'कॉल', 'व्यक्ति', 'कर', 'और', 'का', 'की', 'के', 'को', 'ने', 'में', 'से', 'तो', 'ही', 'भी', 'बस', 'जरा', 'यहाँ', 'तरफ', 'लिए', 'बारे', 'पर', 'पे', 'इस', 'उस', 'यह', 'वह', 'ये', 'वो', 'यही', 'वही', 'आया', 'आई', 'हुआ', 'हुई', 'रखा', 'गया', 'वाला', 'वाली', 'वाले', 'अंक', 'अक्षर', 'पर्ची', 'रसीद', 'मैसेज', 'संदेश', 'स्क्रीन', 'ऐप', 'शुभ', 'प्रभात', 'भइया', 'भाईसाहब', 'साहब',
  'ऑर्डर', 'आर्डर', 'बुकिंग', 'कोड', 'नंबर', 'नम्बर', 'संख्या', 'क्रमांक', 'रेफरेंस', 'रिफरेंस', 'आईडी', 'आइडी', 'मैडम', 'मैम', 'सर', 'सरजी', 'साहब', 'भैया', 'भाई', 'भाईसाहब', 'दीदी', 'श्री', 'श्रीमती', 'कृपया', 'हम्म', 'पिन', 'पिनकोड',
]);

const TIME_FILLER_UNITS = new Set([
  'sec', 'second', 'seconds', 'min', 'minute', 'minutes', 'moment', 'bit',
  'सेकंड', 'मिनट', 'पल',
]);
const TIME_FILLER_COUNTS = new Set([
  'one', 'two', 'a', 'ek', 'do', 'एक', 'दो', 'just', 'बस',
]);

const REPAIR_TOKENS = new Set(['sorry', 'actually', 'माफ', 'सॉरी']);

export function replaceDevanagariDigits(text) {
  if (typeof text !== 'string') return '';
  let out = '';
  for (const ch of text) {
    out += DEVANAGARI_DIGITS.get(ch) ?? ch;
  }
  return out;
}

function isFramingOrTimeFillerAt(tokens, index) {
  if (IDENTITY_FRAMING_WORDS.has(tokens[index])) return true;
  if (TIME_FILLER_COUNTS.has(tokens[index]) && TIME_FILLER_UNITS.has(tokens[index + 1])) return true;
  if (TIME_FILLER_UNITS.has(tokens[index]) && index > 0 && TIME_FILLER_COUNTS.has(tokens[index - 1])) return true;
  return false;
}

export function tokenizeIdentityUtterance(raw) {
  if (typeof raw !== 'string') return [];
  return replaceDevanagariDigits(raw)
    .normalize('NFKC')
    .replace(/\u093C/gu, '')
    .replace(/'s\b/giu, '')
    .replace(/[—–/]+/gu, ' ')
    .replace(/(?<=[\u0900-\u097F])(?=\d)|(?<=\d)(?=[\u0900-\u097F])/gu, ' ')
    .replace(/([a-z\u0900-\u097F])\.(?=[a-z\u0900-\u097F\d])/giu, '$1 ')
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
function consumeReferenceAtom(tokens, index, currentAcc = '', targetSkeleton = null) {
  const tok = tokens[index];
  if (!tok) return null;

  if (SPOKEN_SEPARATORS.has(tok)) {
    return { chars: '', consumed: 1, separator: true };
  }

  // Spoken 4-digit year / number compounds ("one thousand [and] one" -> 1001, "एक हजार एक" -> 1001, "two thousand twenty six" -> 2026)
  const UNIT_MAGNITUDE = new Map([
    ['one', 1], ['ek', 1], ['एक', 1],
    ['two', 2], ['do', 2], ['दो', 2],
    ['three', 3], ['teen', 3], ['तीन', 3],
    ['four', 4], ['char', 4], ['chaar', 4], ['चार', 4],
    ['five', 5], ['panch', 5], ['paanch', 5], ['पाँच', 5], ['पांच', 5],
    ['six', 6], ['chhe', 6], ['छह', 6],
    ['seven', 7], ['saat', 7], ['सात', 7],
    ['eight', 8], ['aath', 8], ['आठ', 8],
    ['nine', 9], ['nau', 9], ['नौ', 9],
  ]);
  const thousandTokens = new Set(['thousand', 'थाउजेंड', 'थाउजेन्ड', 'हजार']);
  const leadUnit = UNIT_MAGNITUDE.get(tok);
  const hasBareThousandAfterPrefix =
    leadUnit === undefined &&
    thousandTokens.has(tok) &&
    /[a-z]$/i.test(currentAcc);
  if ((leadUnit !== undefined && thousandTokens.has(tokens[index + 1])) || hasBareThousandAfterPrefix) {
    let cursor = hasBareThousandAfterPrefix ? index + 1 : index + 2;
    if (tokens[cursor] === 'and' || tokens[cursor] === 'और') cursor++;
    let remainder = 0;
    let extraConsumed = 0;
    const t1 = tokens[cursor];
    if (t1 && UNIT_MAGNITUDE.has(t1)) {
      remainder = UNIT_MAGNITUDE.get(t1);
      extraConsumed = cursor - (hasBareThousandAfterPrefix ? index + 1 : index + 2) + 1;
    } else if (t1 && TWO_DIGIT_WORDS.has(t1)) {
      remainder = Number(TWO_DIGIT_WORDS.get(t1));
      extraConsumed = cursor - (hasBareThousandAfterPrefix ? index + 1 : index + 2) + 1;
    } else if (t1 && TENS_BASE.has(t1) && tokens[cursor + 1] && UNIT_MAGNITUDE.has(tokens[cursor + 1])) {
      remainder = TENS_BASE.get(t1) + UNIT_MAGNITUDE.get(tokens[cursor + 1]);
      extraConsumed = cursor - (hasBareThousandAfterPrefix ? index + 1 : index + 2) + 2;
    }
    const base = hasBareThousandAfterPrefix ? 1 : leadUnit;
    const baseStep = hasBareThousandAfterPrefix ? 1 : 2;
    return { chars: String(base * 1000 + remainder), consumed: baseStep + extraConsumed, separator: false };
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
    if ((nextTok === 'o' || nextTok === 'ओ') &&
        ((targetSkeleton && targetSkeleton[currentAcc.length] === '0') || (!targetSkeleton && /\d/.test(currentAcc)))) {
      return { chars: '0'.repeat(repeat), consumed: 2, separator: false };
    }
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

  if ((tok === 'o' || tok === 'ओ') &&
      ((targetSkeleton && targetSkeleton[currentAcc.length] === '0') || (!targetSkeleton && /\d/.test(currentAcc)))) {
    return { chars: '0', consumed: 1, separator: false };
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
  // Compact Devanagari/Hinglish prefix before digits/separator (e.g. "आरईएफ 1001")
  const compactPrefix = COMPACT_DEVANAGARI_PREFIXES.get(tok);
  if (compactPrefix && index + 1 < tokens.length) {
    const next = tokens[index + 1];
    if (SPOKEN_SEPARATORS.has(next) || SINGLE_DIGIT_WORDS.has(next) || TWO_DIGIT_WORDS.has(next) ||
        REPEAT_MULTIPLIERS.has(next) || /^\d+$/.test(next) || SPOKEN_LETTERS.has(next)) {
      return { chars: compactPrefix, consumed: 1, separator: false, prefixOnly: true };
    }
  }
  // Short prefix before digits/separator (e.g. "ord" in "ord 1001", "ref" in "ref 1001" when followed directly by digits/separator)
  if (/^[a-z]{2,5}$/.test(tok) && (!IDENTITY_FRAMING_WORDS.has(tok) || tok === 'ref') && index + 1 < tokens.length) {
    const next = tokens[index + 1];
    if (SPOKEN_SEPARATORS.has(next) || SINGLE_DIGIT_WORDS.has(next) || TWO_DIGIT_WORDS.has(next) ||
        REPEAT_MULTIPLIERS.has(next) || /^\d+$/.test(next) ||
        ['thousand', 'हजार', 'थाउजेंड', 'थाउजेन्ड'].includes(next)) {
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
    const atom = consumeReferenceAtom(tokens, idx, acc, targetSkeleton);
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
/**
 * Helper to check if tokens `[from..to)` after buyer name contain ONLY allowable framing words
 * and an aborted spoken reference attempt (when followed by an explicit self-repair marker like `"sorry"`).
 */
function isAbortedReferenceAttemptSpan(tokens, from, to) {
  let sawRefAtom = false;
  let i = from;
  while (i < to) {
    if (IDENTITY_FRAMING_WORDS.has(tokens[i]) || REPAIR_TOKENS.has(tokens[i])) {
      i++;
      continue;
    }
    const atom = consumeReferenceAtom(tokens, i, '');
    if (!atom) return false;
    sawRefAtom = true;
    i += atom.consumed;
  }
  return sawRefAtom;
}

function collectAbortedPrefixLetters(tokens, from, to) {
  let letters = '';
  let i = from;
  while (i < to) {
    if (IDENTITY_FRAMING_WORDS.has(tokens[i]) || REPAIR_TOKENS.has(tokens[i])) {
      i++;
      continue;
    }
    const atom = consumeReferenceAtom(tokens, i, letters);
    if (!atom) return null;
    if (!/\d/.test(atom.chars) && atom.chars) {
      letters += atom.chars;
    }
    i += atom.consumed;
  }
  return letters;
}

export function hasPlausibleSpokenRecipientIdentity(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('?')) return false;
  if (/\b(not|nahi|nahin|mat|wrong|galat|refuse|cancel)\b|(?<!(?:order|ref|reference|booking|serial|id|code)\s+)\bno\b(?!\s*(?:\.|:|#|\d|(?:ref|ord|pilot)\b))|नहीं|मत|गलत|कैंसिल|रद्द/iu.test(raw)) {
    return false;
  }
  const tokens = tokenizeIdentityUtterance(raw);
  if (tokens.length < 2) return false;

  // Check self-repaired utterance shape: `<name tokens> <false start ref atoms> <REPAIR_TOKEN> <clean ref>`
  let lastRepairIdx = -1;
  for (let idx = 1; idx < tokens.length - 1; idx++) {
    if (REPAIR_TOKENS.has(tokens[idx])) lastRepairIdx = idx;
  }
  if (lastRepairIdx > 1) {
    let sawAlphaName = false;
    let firstRefStart = -1;
    for (let i = 0; i < lastRepairIdx; i++) {
      if (IDENTITY_FRAMING_WORDS.has(tokens[i])) continue;
      if (firstRefStart < 0 && consumeReferenceAtom(tokens, i, '') && sawAlphaName) {
        firstRefStart = i;
        break;
      }
      if (/^[a-z\p{L}]+$/u.test(tokens[i]) && !SINGLE_DIGIT_WORDS.has(tokens[i]) && !TWO_DIGIT_WORDS.has(tokens[i])) {
        sawAlphaName = true;
      }
    }
    if (sawAlphaName && firstRefStart > 0 && isAbortedReferenceAttemptSpan(tokens, firstRefStart, lastRepairIdx)) {
      const prefixFromBefore = collectAbortedPrefixLetters(tokens, firstRefStart, lastRepairIdx);
      for (let j = lastRepairIdx + 1; j < tokens.length; j++) {
        const span = extractSpokenReferenceAt(tokens, j, null);
        if (span) {
          let trailingOk = true;
          for (let k = span.endIndex; k < tokens.length; k++) {
            if (!IDENTITY_FRAMING_WORDS.has(tokens[k])) { trailingOk = false; break; }
          }
          if (trailingOk) return true;
        } else if (prefixFromBefore && prefixFromBefore.length >= 2) {
          // Handle digit-only repair after explicit prefix (e.g. "R E F 1 0 0 0 sorry 1 0 0 1")
          let acc = '';
          let idx2 = j;
          while (idx2 < tokens.length) {
            const atom = consumeReferenceAtom(tokens, idx2, acc);
            if (!atom) break;
            acc += atom.chars;
            idx2 += atom.consumed;
          }
          if (acc.length >= 3 && /\d/.test(acc) && `${prefixFromBefore}${acc}`.length >= 6) {
            let trailingOk = true;
            for (let k = idx2; k < tokens.length; k++) {
              if (!IDENTITY_FRAMING_WORDS.has(tokens[k])) { trailingOk = false; break; }
            }
            if (trailingOk) return true;
          }
        }
      }
    }
  }

  // Standard scan: at least 1 alphabetic non-framing name token followed by exactly ONE valid ref span
  let nonFramingNameCount = 0;
  let invalidPreRefDigit = false;
  const candidateSpans = [];
  for (let i = 0; i < tokens.length; i++) {
    if (i > 0 && nonFramingNameCount >= 1 && !invalidPreRefDigit) {
      const span = extractSpokenReferenceAt(tokens, i, null);
      if (span) {
        let trailingAllFraming = true;
        for (let k = span.endIndex; k < tokens.length; k++) {
          if (!isFramingOrTimeFillerAt(tokens, k)) {
            trailingAllFraming = false;
            break;
          }
        }
        if (trailingAllFraming) {
          candidateSpans.push(span);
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
      const nextTok = tokens[i + 1] || '';
      const isTimeFiller = /^(?:sec|second|seconds|min|minute|minutes|moment|pal|सेकंड|मिनट|पल)$/u.test(nextTok);
      if (!isTimeFiller) {
        invalidPreRefDigit = true;
      }
    } else if (!isFramingOrTimeFillerAt(tokens, i)) {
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
  if (matchedSpan) {
    let allClean = true;
    for (let i = 0; i < uTokens.length; i++) {
      if ((i >= nameIdx && i < afterName) || (i >= matchedSpan.startIndex && i < matchedSpan.endIndex)) {
        continue;
      }
      if (!isFramingOrTimeFillerAt(uTokens, i)) {
        allClean = false;
        break;
      }
    }
    if (allClean) return true;
  }

  // Fallback for explicit self-repaired spoken reference (`<false start> <REPAIR_TOKEN> <corrected ref/suffix>`)
  let lastRepairIdx = -1;
  for (let idx = afterName + 1; idx < uTokens.length - 1; idx++) {
    if (REPAIR_TOKENS.has(uTokens[idx])) lastRepairIdx = idx;
  }
  if (lastRepairIdx > afterName) {
    for (let i = 0; i < nameIdx; i++) {
      if (!IDENTITY_FRAMING_WORDS.has(uTokens[i])) return false;
    }
    if (!isAbortedReferenceAttemptSpan(uTokens, afterName, lastRepairIdx)) return false;

    const fullPostRepair = [];
    for (let i = lastRepairIdx + 1; i < uTokens.length; i++) {
      const span = extractSpokenReferenceAt(uTokens, i, refSkeleton);
      if (span) {
        let tailOk = true;
        for (let k = span.endIndex; k < uTokens.length; k++) {
          if (!IDENTITY_FRAMING_WORDS.has(uTokens[k])) { tailOk = false; break; }
        }
        if (tailOk) return true;
      }
      fullPostRepair.push(uTokens[i]);
    }
    // Check suffix-digit repair when prefix letters before repair matched target prefix (e.g. "R E F 1 0 0 0 sorry 1 0 0 1")
    const beforeLetters = collectAbortedPrefixLetters(uTokens, afterName, lastRepairIdx);
    const digitsMatch = refSkeleton.match(/^([a-z]+)(\d+[a-z0-9]*)$/);
    if (digitsMatch && beforeLetters === digitsMatch[1]) {
      const suffixTarget = digitsMatch[2];
      for (let i = 0; i < fullPostRepair.length; i++) {
        const sufSpan = extractSpokenReferenceAt(fullPostRepair, i, suffixTarget);
        if (sufSpan) {
          let ok = true;
          for (let k = 0; k < fullPostRepair.length; k++) {
            if (k >= sufSpan.startIndex && k < sufSpan.endIndex) continue;
            if (!IDENTITY_FRAMING_WORDS.has(fullPostRepair[k])) { ok = false; break; }
          }
          if (ok) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Disabled-by-default experimental lower-friction recipient verification modes (Phase 4D.2A Section 5).
 * NEVER alters production `FULL_ORDER_REF` unless explicitly enabled for isolated synthetic research.
 */
export const ExperimentalVerificationMode = Object.freeze({
  FULL_ORDER_REF: 'FULL_ORDER_REF',
  LAST_FOUR_DIGITS: 'LAST_FOUR_DIGITS',
  POSTAL_PIN_PLUS_NAME: 'POSTAL_PIN_PLUS_NAME',
});

export function resolveExperimentalVerificationMode(env = process.env) {
  if (env?.CALLING_EXPERIMENTAL_VERIFICATION_ENABLED !== 'true') {
    return ExperimentalVerificationMode.FULL_ORDER_REF;
  }
  const requested = String(env?.CALLING_EXPERIMENTAL_VERIFICATION_MODE || '').trim().toUpperCase();
  return Object.hasOwn(ExperimentalVerificationMode, requested)
    ? ExperimentalVerificationMode[requested]
    : ExperimentalVerificationMode.FULL_ORDER_REF;
}

export function verifyExperimentalRecipientIdentity(
  utterance,
  { expectedName, expectedReference, expectedPostalPin = null } = {},
  mode = ExperimentalVerificationMode.FULL_ORDER_REF,
) {
  if (mode === ExperimentalVerificationMode.FULL_ORDER_REF) {
    const verified = verifySpokenRecipientIdentity(utterance, expectedName, expectedReference);
    return { verified, mode, experimental: false };
  }
  if (typeof utterance !== 'string' || typeof expectedName !== 'string' || utterance.includes('?')) {
    return { verified: false, mode, experimental: true };
  }
  if (/\b(not|no|nahi|nahin|mat|wrong|galat|refuse|cancel)\b|नहीं|मत|गलत|कैंसिल|रद्द/iu.test(utterance)) {
    return { verified: false, mode, experimental: true };
  }
  const uTokens = tokenizeIdentityUtterance(utterance);
  const nameTokens = tokenizeIdentityUtterance(expectedName);
  if (nameTokens.length === 0 || uTokens.length < nameTokens.length + 1) {
    return { verified: false, mode, experimental: true };
  }
  let nameIdx = -1;
  for (let i = 0; i <= uTokens.length - nameTokens.length; i++) {
    if (nameTokens.every((t, j) => uTokens[i + j] === t)) {
      nameIdx = i;
      break;
    }
  }
  if (nameIdx < 0) return { verified: false, mode, experimental: true };
  const afterName = nameIdx + nameTokens.length;

  const targetFactor = mode === ExperimentalVerificationMode.POSTAL_PIN_PLUS_NAME
    ? String(expectedPostalPin || '').replace(/\D/g, '')
    : canonicalReferenceSkeleton(expectedReference || '').slice(-4);
  if ((mode === ExperimentalVerificationMode.POSTAL_PIN_PLUS_NAME && targetFactor.length !== 6) ||
      (mode === ExperimentalVerificationMode.LAST_FOUR_DIGITS && targetFactor.length !== 4)) {
    return { verified: false, mode, experimental: true };
  }

  for (let i = afterName; i < uTokens.length; i++) {
    const span = extractSpokenReferenceAt(uTokens, i, targetFactor);
    if (span) {
      let clean = true;
      for (let k = 0; k < uTokens.length; k++) {
        if ((k >= nameIdx && k < afterName) || (k >= span.startIndex && k < span.endIndex)) continue;
        if (!IDENTITY_FRAMING_WORDS.has(uTokens[k])) { clean = false; break; }
      }
      if (clean) return { verified: true, mode, experimental: true };
    }
  }
  return { verified: false, mode, experimental: true };
}
