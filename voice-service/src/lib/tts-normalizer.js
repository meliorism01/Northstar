/**
 * Indian Multilingual TTS Pronunciation Normalizer (Phase 4D.2A).
 *
 * Transforms raw UI/canonical text immediately prior to Sarvam `bulbul:v4-flash` synthesis
 * without EVER mutating stored canonical order values (amounts, dates, references, PINs).
 *
 * Supports two formatting modes:
 *   - `'indian_digits'` (default): comma-grouped Indian numerals (`INR 1499.00` -> `1,499 रुपये` /
 *     `1,499 rupees`) plus normalized clock times, Indian dates, PINs, order references, quantities,
 *     and loanwords — preserving 100% compatibility with Phase 4A numeric expectations.
 *   - `'words'`: converts Indian currency rupees/paise & quantities into natural spoken words
 *     (`INR 1499.00` -> `एक हजार चार सौ निन्यानवे रुपये` / `one thousand four hundred ninety-nine rupees`).
 */

const HINDI_0_TO_99 = Object.freeze([
  'शून्य', 'एक', 'दो', 'तीन', 'चार', 'पांच', 'छह', 'सात', 'आठ', 'नौ',
  'दस', 'ग्यारह', 'बारह', 'तेरह', 'चौदह', 'पंद्रह', 'सोलह', 'सत्रह', 'अठारह', 'उन्नीस',
  'बीस', 'इक्कीस', 'बाइस', 'तेइस', 'चौबीस', 'पच्चीस', 'छब्बीस', 'सत्ताइस', 'अट्ठाइस', 'उनतीस',
  'तीस', 'इकतीस', 'बत्तीस', 'तैंतीस', 'चौंतीस', 'पैंतीस', 'छत्तीस', 'सैंतीस', 'अड़तीस', 'उनतालीस',
  'चालीस', 'इकतालीस', 'बयालीस', 'तैंतालीस', 'चवालीस', 'पैंतालीस', 'छियालीस', 'सैंतालीस', 'अड़तालीस', 'उनचास',
  'पचास', 'इक्यावन', 'बावन', 'तिरेपन', 'चौवन', 'पचपन', 'छप्पन', 'सत्तावन', 'अट्ठावन', 'उनसठ',
  'साठ', 'इकसठ', 'बासठ', 'तिरेसठ', 'चौंसठ', 'पैंसठ', 'छियासठ', 'सड़सठ', 'अड़सठ', 'उनहत्तर',
  'सत्तर', 'इकहत्तर', 'बहत्तर', 'तिहत्तर', 'चौहत्तर', 'पचहत्तर', 'छिहत्तर', 'सतहत्तर', 'अठहत्तर', 'उनासी',
  'अस्सी', 'इक्यासी', 'बयासी', 'तिरासी', 'चौरासी', 'पचासी', 'छियासी', 'सत्तासी', 'अट्ठासी', 'नवासी',
  'नब्बे', 'इक्यानवे', 'बानवे', 'तिरानवे', 'चौरानवे', 'पचानवे', 'छियानवे', 'सत्तानवे', 'अट्ठानवे', 'निन्यानवे',
]);

const EN_ONES = Object.freeze([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
]);
const EN_TENS = Object.freeze([
  '', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
]);

const HINDI_MONTHS = Object.freeze([
  '', 'जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून',
  'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर',
]);
const ENGLISH_MONTHS = Object.freeze([
  '', 'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]);

const LETTER_PRONUNCIATION_HI = Object.freeze({
  A: 'ए', B: 'बी', C: 'सी', D: 'डी', E: 'ई', F: 'एफ', G: 'जी', H: 'एच',
  I: 'आई', J: 'जे', K: 'के', L: 'एल', M: 'एम', N: 'एन', O: 'ओ', P: 'पी',
  Q: 'क्यू', R: 'आर', S: 'एस', T: 'टी', U: 'यू', V: 'वी', W: 'डब्ल्यू', X: 'एक्स',
  Y: 'वाई', Z: 'ज़ेड',
});

export function formatIndianInteger(digitsStr) {
  const clean = String(digitsStr || '0').replace(/^0+(?=\d)/, '');
  if (clean.length <= 3) return clean;
  const lastThree = clean.slice(-3);
  const leading = clean.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${leading},${lastThree}`;
}

export function numberToIndianWordsHi(numInput) {
  let n = Math.trunc(Number(numInput));
  if (!Number.isFinite(n) || n < 0) return String(numInput);
  if (n === 0) return HINDI_0_TO_99[0];
  if (n > 999999999) return formatIndianInteger(String(n));

  const parts = [];
  const crores = Math.floor(n / 10000000);
  n %= 10000000;
  const lakhs = Math.floor(n / 100000);
  n %= 100000;
  const thousands = Math.floor(n / 1000);
  n %= 1000;
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;

  if (crores > 0) parts.push(`${HINDI_0_TO_99[crores]} करोड़`);
  if (lakhs > 0) parts.push(`${HINDI_0_TO_99[lakhs]} लाख`);
  if (thousands > 0) parts.push(`${HINDI_0_TO_99[thousands]} हजार`);
  if (hundreds > 0) parts.push(`${HINDI_0_TO_99[hundreds]} सौ`);
  if (rest > 0) parts.push(HINDI_0_TO_99[rest]);
  return parts.join(' ');
}

export function numberToIndianWordsEn(numInput) {
  let n = Math.trunc(Number(numInput));
  if (!Number.isFinite(n) || n < 0) return String(numInput);
  if (n === 0) return EN_ONES[0];
  if (n > 999999999) return formatIndianInteger(String(n));

  const twoDigitsEn = v => {
    if (v < 20) return EN_ONES[v];
    const t = Math.floor(v / 10);
    const u = v % 10;
    return u > 0 ? `${EN_TENS[t]}-${EN_ONES[u]}` : EN_TENS[t];
  };

  const parts = [];
  const crores = Math.floor(n / 10000000);
  n %= 10000000;
  const lakhs = Math.floor(n / 100000);
  n %= 100000;
  const thousands = Math.floor(n / 1000);
  n %= 1000;
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;

  if (crores > 0) parts.push(`${twoDigitsEn(crores)} crore`);
  if (lakhs > 0) parts.push(`${twoDigitsEn(lakhs)} lakh`);
  if (thousands > 0) parts.push(`${twoDigitsEn(thousands)} thousand`);
  if (hundreds > 0) parts.push(`${EN_ONES[hundreds]} hundred`);
  if (rest > 0) parts.push(twoDigitsEn(rest));
  return parts.join(' ');
}

export function normalizeTimeForSpeech(timeStr, lang = 'hi-IN') {
  const m = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return timeStr;
  let hour24 = Number(m[1]) % 12;
  const minute = Number(m[2]);
  const ampm = m[3].toUpperCase();
  if (ampm === 'PM') hour24 += 12;
  const hour12 = Number(m[1]) === 0 ? 12 : (Number(m[1]) > 12 ? Number(m[1]) - 12 : Number(m[1]));

  if (lang !== 'hi-IN') {
    if (minute === 0) return `${hour12} ${ampm}`;
    const minStr = minute < 10 ? `oh ${EN_ONES[minute]}` : String(minute);
    return `${hour12} ${minStr} ${ampm}`;
  }

  let period = 'सुबह';
  if (hour24 >= 12 && hour24 < 16) period = 'दोपहर';
  else if (hour24 >= 16 && hour24 < 20) period = 'शाम';
  else if (hour24 >= 20 || hour24 < 4) period = 'रात';

  const hourWord = HINDI_0_TO_99[hour12] || String(hour12);
  if (minute === 0) return `${period} ${hourWord} बजे`;
  if (minute === 15) return `${period} सवा ${hourWord} बजे`;
  if (minute === 30) {
    if (hour12 === 1) return `${period} डेढ़ बजे`;
    if (hour12 === 2) return `${period} ढाई बजे`;
    return `${period} साढ़े ${hourWord} बजे`;
  }
  if (minute === 45) {
    const nextHour = hour12 === 12 ? 1 : hour12 + 1;
    return `${period} पौने ${HINDI_0_TO_99[nextHour] || nextHour} बजे`;
  }
  const minWord = HINDI_0_TO_99[minute] || String(minute);
  return `${period} ${hourWord} बजकर ${minWord} मिनट`;
}

export function normalizeDateForSpeech(dateStr, lang = 'hi-IN') {
  const m = String(dateStr || '').trim().match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (!m) return dateStr;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = m[3];
  if (day < 1 || day > 31 || month < 1 || month > 12) return dateStr;
  if (lang === 'hi-IN') {
    return `${day} ${HINDI_MONTHS[month]} ${year}`;
  }
  return `${day} ${ENGLISH_MONTHS[month]} ${year}`;
}

export function normalizePinForSpeech(prefix, digits, lang = 'hi-IN') {
  const spaced = String(digits).split('').join(' ');
  const label = lang === 'hi-IN' ? (/पिन/u.test(prefix) ? 'पिन' : 'पिन कोड') : 'PIN';
  return `${label} ${spaced}`;
}

export function normalizeOrderRefForSpeech(refStr, lang = 'hi-IN') {
  const sep = lang === 'hi-IN' ? ' डैश ' : ' dash ';
  return String(refStr || '')
    .toUpperCase()
    .split(/(-) */)
    .filter(tok => tok && tok !== '-')
    .map(part => part.split('').map(ch => (lang === 'hi-IN' ? (LETTER_PRONUNCIATION_HI[ch] || ch) : ch)).join(' '))
    .join(sep);
}

/**
 * Formats prompt text immediately before passing to Sarvam `bulbul:v4-flash`.
 * Canonical order records remain strictly untouched.
 */
export function formatTextForSpeechSynthesis(
  text,
  lang = 'hi-IN',
  { numberStyle = 'indian_digits', preserveAcronymCase = false } = {},
) {
  if (typeof text !== 'string' || !text) return '';
  const hi = lang === 'hi-IN';
  const useWords = numberStyle === 'words';

  let spoken = text;

  // 1. Indian Currency (`INR 1499.00`, `INR 1,499.00`, `Rs. 1499.50`, `₹1499.00`)
  spoken = spoken.replace(/(?:\b(?:INR|Rs\.?)|₹)\s*([0-9][0-9,]*)(?:\.([0-9]{1,2}))?\b/g, (_m, rupeesStr, paiseStr) => {
    const rupeesClean = String(rupeesStr || '0').replace(/,/g, '');
    const paiseNum = paiseStr ? Number(paiseStr.padEnd(2, '0')) : 0;
    const rupeesText = useWords
      ? (hi ? numberToIndianWordsHi(rupeesClean) : numberToIndianWordsEn(rupeesClean))
      : formatIndianInteger(rupeesClean);
    if (paiseNum > 0) {
      const paiseText = useWords
        ? (hi ? numberToIndianWordsHi(paiseNum) : numberToIndianWordsEn(paiseNum))
        : String(paiseNum);
      return hi ? `${rupeesText} रुपये ${paiseText} पैसे` : `${rupeesText} rupees and ${paiseText} paise`;
    }
    return hi ? `${rupeesText} रुपये` : `${rupeesText} rupees`;
  });

  // 2. Clock time windows (`09:30 AM` -> `सुबह साढ़े नौ बजे`)
  spoken = spoken.replace(/\b(\d{1,2}:\d{2}\s*(?:AM|PM))\b/gi, match => normalizeTimeForSpeech(match, lang));

  // 3. Indian Dates (`DD/MM/YYYY` or `DD-MM-YYYY`)
  spoken = spoken.replace(/\b(\d{1,2}[\/\-]\d{1,2}[\/\-](?:19|20)\d{2})\b/g, match =>
    normalizeDateForSpeech(match, lang),
  );

  // 4. Explicit Indian PIN codes (`PIN 560001`, `PIN code 302001`, `पिन 560001`)
  spoken = spoken.replace(/\b(PIN(?:\s+code)?|पिन(?:\s+कोड)?)\s+(\d{6})\b/giu, (_m, prefix, pinDigits) =>
    normalizePinForSpeech(prefix, pinDigits, lang),
  );

  // 5. Authorized disclosed mobile numbers (`+91 9876543210` / `+91-98765-43210`) -> paired spaced digits
  spoken = spoken.replace(/(?<!\*)\+91[-\s]?([6-9]\d{4})[-\s]?(\d{5})\b/g, (_m, a, b) =>
    `${hi ? 'प्लस नौ एक' : 'plus nine one'} ${a.split('').join(' ')} ${b.split('').join(' ')}`,
  );

  // 6. Item quantities (`2x `, `3 pcs`)
  spoken = spoken.replace(/\b([2-9]|[1-9][0-9]+)\s*x\s+/gi, (_m, qty) => {
    const q = useWords ? (hi ? numberToIndianWordsHi(qty) : numberToIndianWordsEn(qty)) : qty;
    return hi ? `${q} पीस ` : `${q} units of `;
  });

  // 7. Order reference IDs if present in authorized status/repeat strings (`ORD-472951`, `PILOT-ORD-472951`)
  spoken = spoken.replace(/\b((?:PILOT-)?ORD-[A-Z0-9-]+)\b/g, match => normalizeOrderRefForSpeech(match, lang));

  // 8. Acronyms (`COD`, `UPI`, `OTP`, `GST`)
  if (hi) {
    spoken = spoken.replace(/\bCOD\b/g, preserveAcronymCase ? 'Cash on Delivery' : 'कैश ऑन डिलीवरी');
    spoken = spoken.replace(/\bUPI\b/g, 'यूपीआई');
    spoken = spoken.replace(/\bOTP\b/g, 'ओटीपी');
  } else {
    spoken = spoken.replace(/\bCOD\b/g, preserveAcronymCase ? 'Cash on Delivery' : 'cash on delivery');
  }

  return spoken.replace(/\s+/g, ' ').trim();
}
