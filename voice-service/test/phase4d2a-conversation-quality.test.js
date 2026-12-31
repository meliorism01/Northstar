import assert from 'node:assert/strict';
import test from 'node:test';

import {
  formatIndianInteger,
  numberToIndianWordsHi,
  numberToIndianWordsEn,
  normalizeTimeForSpeech,
  normalizeDateForSpeech,
  normalizePinForSpeech,
  normalizeOrderRefForSpeech,
  formatTextForSpeechSynthesis,
} from '../src/lib/tts-normalizer.js';
import {
  STATIC_PROMPT_KINDS,
  createStaticPhraseAudioCache,
} from '../src/lib/phrase-cache.js';
import {
  ExperimentalVerificationMode,
  resolveExperimentalVerificationMode,
  verifyExperimentalRecipientIdentity,
  hasPlausibleSpokenRecipientIdentity,
  verifySpokenRecipientIdentity,
} from '../src/lib/spoken-reference.js';
import {
  IntentLabel,
  recognizeFastPathIntent,
  isExplicitUnconditionalConfirmation,
  isExplicitCancellationRequest,
  isExplicitOrderDenial,
  hasNegatedOrPastOrConditionalVeto,
} from '../src/lib/intent-recognizer.js';
import { createDialogue, STATIC_ALLOWED_PROMPT_TEXTS } from '../profiles/northstar-cod-verify/agent.js';

test('Phase 4D.2A TTS normalizer handles Indian currency, words, time, date, PIN, phone, qty, refs, and acronyms', () => {
  assert.equal(formatIndianInteger('001499'), '1,499');
  assert.equal(formatIndianInteger('12345678'), '1,23,45,678');

  assert.equal(numberToIndianWordsHi(0), 'शून्य');
  assert.equal(numberToIndianWordsHi(1499), 'एक हजार चार सौ निन्यानवे');
  assert.equal(numberToIndianWordsHi(12345678), 'एक करोड़ तेइस लाख पैंतालीस हजार छह सौ अठहत्तर');
  assert.equal(numberToIndianWordsHi(1000000000), '1,00,00,00,000');
  assert.equal(numberToIndianWordsHi(-5), '-5');

  assert.equal(numberToIndianWordsEn(0), 'zero');
  assert.equal(numberToIndianWordsEn(1499), 'one thousand four hundred ninety-nine');
  assert.equal(numberToIndianWordsEn(12345678), 'one crore twenty-three lakh forty-five thousand six hundred seventy-eight');
  assert.equal(numberToIndianWordsEn(1000000000), '1,00,00,00,000');
  assert.equal(numberToIndianWordsEn(-1), '-1');

  assert.equal(normalizeTimeForSpeech('09:30 AM', 'hi-IN'), 'सुबह साढ़े नौ बजे');
  assert.equal(normalizeTimeForSpeech('01:30 PM', 'hi-IN'), 'दोपहर डेढ़ बजे');
  assert.equal(normalizeTimeForSpeech('02:30 PM', 'hi-IN'), 'दोपहर ढाई बजे');
  assert.equal(normalizeTimeForSpeech('04:45 PM', 'hi-IN'), 'शाम पौने पांच बजे');
  assert.equal(normalizeTimeForSpeech('08:15 PM', 'hi-IN'), 'रात सवा आठ बजे');
  assert.equal(normalizeTimeForSpeech('10:07 AM', 'hi-IN'), 'सुबह दस बजकर सात मिनट');
  assert.equal(normalizeTimeForSpeech('12:00 PM', 'hi-IN'), 'दोपहर बारह बजे');
  assert.equal(normalizeTimeForSpeech('09:00 AM', 'en-IN'), '9 AM');
  assert.equal(normalizeTimeForSpeech('09:05 AM', 'en-IN'), '9 oh five AM');
  assert.equal(normalizeTimeForSpeech('09:30 PM', 'en-IN'), '9 30 PM');
  assert.equal(normalizeTimeForSpeech('invalid', 'hi-IN'), 'invalid');

  assert.equal(normalizeDateForSpeech('25/12/2026', 'hi-IN'), '25 दिसंबर 2026');
  assert.equal(normalizeDateForSpeech('25-12-2026', 'en-IN'), '25 December 2026');
  assert.equal(normalizeDateForSpeech('32/13/2026', 'en-IN'), '32/13/2026');
  assert.equal(normalizeDateForSpeech('bad', 'en-IN'), 'bad');

  assert.equal(normalizePinForSpeech('PIN', '560001', 'en-IN'), 'PIN 5 6 0 0 0 1');
  assert.equal(normalizePinForSpeech('पिन', '302001', 'hi-IN'), 'पिन 3 0 2 0 0 1');
  assert.equal(normalizePinForSpeech('PIN code', '302001', 'hi-IN'), 'पिन कोड 3 0 2 0 0 1');
  assert.match(normalizeOrderRefForSpeech('PILOT-ORD-47', 'en-IN'), /P I L O T dash O R D dash 4 7/);
  assert.match(normalizeOrderRefForSpeech('ORD-12', 'hi-IN'), /ओ आर डी डैश 1 2/);

  assert.equal(formatTextForSpeechSynthesis('', 'hi-IN'), '');
  const hiDigits = formatTextForSpeechSynthesis(
    'Your COD order INR 1499.50 at 09:30 AM on 25/12/2026, PIN 560001, 2x Kurta, ORD-1001, UPI/OTP, +91 9876543210.',
    'hi-IN',
  );
  assert.match(hiDigits, /1,499 रुपये 50 पैसे/);
  assert.match(hiDigits, /सुबह साढ़े नौ बजे/);
  assert.match(hiDigits, /25 दिसंबर 2026/);
  assert.match(hiDigits, /पिन कोड 5 6 0 0 0 1/);
  assert.match(hiDigits, /2 पीस/);
  assert.match(hiDigits, /कैश ऑन डिलीवरी/);
  assert.match(hiDigits, /यूपीआई/);
  assert.match(hiDigits, /ओटीपी/);
  assert.match(hiDigits, /प्लस नौ एक 9 8 7 6 5 4 3 2 1 0/);

  const hiWords = formatTextForSpeechSynthesis('Rs. 1499.25 COD', 'hi-IN', { numberStyle: 'words', preserveAcronymCase: true });
  assert.match(hiWords, /एक हजार चार सौ निन्यानवे रुपये पच्चीस पैसे/);
  assert.match(hiWords, /Cash on Delivery/);

  const enWords = formatTextForSpeechSynthesis('₹1499.50 COD 3x Book', 'en-IN', { numberStyle: 'words' });
  assert.match(enWords, /one thousand four hundred ninety-nine rupees and fifty paise/);
  assert.match(enWords, /cash on delivery/);
  assert.match(enWords, /three units of/);
});

test('Phase 4D.2A static phrase cache accepts new repair/silence prompts and strictly blocks PII', () => {
  for (const k of [
    'HOLD_PATIENTLY', 'LANGUAGE_SWITCH', 'AUDIO_ISSUE_REPEAT',
    'SILENCE_CHECK_1', 'SILENCE_CHECK_2', 'ANSWER_CALLER_IDENTITY',
  ]) {
    assert.equal(STATIC_PROMPT_KINDS.has(k), true, `Missing static prompt kind ${k}`);
  }
  const cache = createStaticPhraseAudioCache({
    maxEntries: 16,
    allowedStaticTexts: STATIC_ALLOWED_PROMPT_TEXTS,
  });
  const sampleFrames = [{ data: new Int16Array([1, 2, 3]), sampleRate: 16000, channels: 1, samplesPerChannel: 3 }];
  const holdText = 'Sure, take your time. I will hold briefly—let me know once you are ready.';
  assert.equal(cache.canCache('HOLD_PATIENTLY', holdText), true);
  assert.equal(cache.putFrames({ providerKey: 'sarvam', lang: 'en-IN', kind: 'HOLD_PATIENTLY', text: holdText, frames: sampleFrames }), true);
  assert.ok(cache.getStream({ providerKey: 'sarvam', lang: 'en-IN', kind: 'HOLD_PATIENTLY', text: holdText }) instanceof ReadableStream);
  assert.equal(cache.putFrames({ providerKey: 'sarvam', lang: 'en-IN', kind: 'CONFIRM_COD_GROUNDED', text: 'Your COD order from Acme totals INR 1499.00', frames: sampleFrames }), false);
  assert.equal(cache.putFrames({ providerKey: 'sarvam', lang: 'hi-IN', kind: 'ANSWER_ORDER_DETAIL_GROUNDED', text: 'ऑर्डर संख्या ORD-123456', frames: sampleFrames }), false);
  assert.equal(cache.putFrames({ providerKey: 'sarvam', lang: 'en-IN', kind: 'SILENCE_CHECK_1', text: 'Call +919876543210?', frames: sampleFrames }), false);
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().blockedDynamic, 3);
  assert.equal(STATIC_ALLOWED_PROMPT_TEXTS.has(holdText), true);
  assert.equal(STATIC_ALLOWED_PROMPT_TEXTS.has('हैलो, क्या आपको मेरी आवाज़ आ रही है? तैयार हों तो कृपया बताइए।'), true);
});

test('Phase 4D.2A spoken reference normalizer handles nukta, phonetic aliases, thousand-prefix, and rejects wrong digits', () => {
  const casesPass = [
    "My full name is Test Buyer and order ref is R.E.F. thousand one.",
    "Test Buyer's order reference is REF-1001.",
    'मेरा पूरा नाम Test Buyer और रजिस्टर्ड रेफरेंस नंबर आरईएफ़ वन ज़ीरो ओह वन है।',
    'Test Buyer आरईएफ एक हजार एक',
    'Test Buyer, REF 1001',
    'Test Buyer, आर.ई.एफ. १००१',
    'Test Buyer, REF-1002 sorry REF-1001',
    'Test Buyer आर ई एफ — १ ० ० १',
  ];
  for (const utt of casesPass) {
    assert.equal(hasPlausibleSpokenRecipientIdentity(utt), true, `Expected plausible identity: ${utt}`);
  }
  const exactPass = [
    "My full name is Test Buyer and order ref is REF thousand one.",
    "Test Buyer's order reference is REF-1001.",
    'मेरा पूरा नाम Test Buyer और दर्ज रेफरेंस आरईएफ़ वन ज़ीरो ओह वन है।',
    'Test Buyer आरईएफ एक हजार एक',
    'Test Buyer आर ई एफ — १ ० ० १',
    'Test Buyer, REF-1002 sorry REF-1001',
  ];
  for (const utt of exactPass) {
    assert.equal(verifySpokenRecipientIdentity(utt, 'Test Buyer', 'REF-1001'), true, `Expected exact verify pass: ${utt}`);
  }
  // Experimental verification flags remain disabled by default (FULL_ORDER_REF)
  assert.equal(resolveExperimentalVerificationMode({}), ExperimentalVerificationMode.FULL_ORDER_REF);
  assert.equal(resolveExperimentalVerificationMode({
    CALLING_EXPERIMENTAL_VERIFICATION_ENABLED: 'true',
    CALLING_EXPERIMENTAL_VERIFICATION_MODE: 'LAST_FOUR_DIGITS',
  }), ExperimentalVerificationMode.LAST_FOUR_DIGITS);
  assert.equal(resolveExperimentalVerificationMode({
    CALLING_EXPERIMENTAL_VERIFICATION_ENABLED: 'true',
    CALLING_EXPERIMENTAL_VERIFICATION_MODE: 'UNKNOWN',
  }), ExperimentalVerificationMode.FULL_ORDER_REF);
  assert.equal(verifyExperimentalRecipientIdentity(
    'Test Buyer 2951',
    { expectedName: 'Test Buyer', expectedReference: 'ORD-472951' },
    ExperimentalVerificationMode.LAST_FOUR_DIGITS,
  ).verified, true);
  assert.equal(verifyExperimentalRecipientIdentity(
    'Test Buyer 560001',
    { expectedName: 'Test Buyer', expectedReference: 'ORD-472951', expectedPostalPin: '560001' },
    ExperimentalVerificationMode.POSTAL_PIN_PLUS_NAME,
  ).verified, true);
  assert.equal(verifyExperimentalRecipientIdentity(
    'Test Buyer 9999',
    { expectedName: 'Test Buyer', expectedReference: 'ORD-472951' },
    ExperimentalVerificationMode.LAST_FOUR_DIGITS,
  ).verified, false);
  assert.equal(verifyExperimentalRecipientIdentity(
    'Test Buyer 560001?',
    { expectedName: 'Test Buyer', expectedReference: 'ORD-472951', expectedPostalPin: '560001' },
    ExperimentalVerificationMode.POSTAL_PIN_PLUS_NAME,
  ).verified, false);
  const mustReject = [
    'Test Buyer REF-1002',
    'Test Buyer 1001',
    'Test Buyer only',
    'REF-1001',
    'Test Buyer REF-1001?',
    'Wrong person REF-1001',
  ];
  for (const utt of mustReject) {
    assert.equal(verifySpokenRecipientIdentity(utt, 'Test Buyer', 'REF-1001'), false, `Must reject: ${utt}`);
  }
});

test('Phase 4D.2A intent recognizer preserves zero false confirms/cancels and handles repairs & compositional intents', () => {
  const verifiedCtx = { state: 'AWAITING_DECISION', recipientVerification: { status: 'PLAUSIBLE_LOCAL' } };

  // Critical regression protections from Phase 4C/4D.2A
  assert.equal(recognizeFastPathIntent('Haan sahi hai, parcel nikalwa do.', verifiedCtx).label, IntentLabel.EXPLICIT_CONFIRMATION);
  assert.equal(recognizeFastPathIntent("My mistake, don't put it on hold, please dispatch my order.", verifiedCtx).label, IntentLabel.EXPLICIT_CONFIRMATION);
  assert.equal(recognizeFastPathIntent('Yes, dispatch my order right away.', verifiedCtx).label, IntentLabel.EXPLICIT_CONFIRMATION);
  assert.equal(recognizeFastPathIntent('कृपया इसको कन्फर्म कर दीजिए, डिलीवरी पर पैसे दे दूँगी।', verifiedCtx).label, IntentLabel.EXPLICIT_CONFIRMATION);
  assert.equal(recognizeFastPathIntent('Drop my booking right away, I found a cheaper option nearby.', verifiedCtx).label, IntentLabel.EXPLICIT_CANCELLATION);
  assert.equal(recognizeFastPathIntent('फिलहाल पैसे नहीं हैं, कृपया मेरा पार्सल रद्द कर दें।', verifiedCtx).label, IntentLabel.EXPLICIT_CANCELLATION);
  assert.equal(recognizeFastPathIntent('कल ही तो कन्फर्म हो चुका था यह ऑर्डर।', verifiedCtx).label, IntentLabel.NEGATED_CONFIRMATION);
  assert.equal(recognizeFastPathIntent('Cancel kar do... nahi ruk jao.', verifiedCtx).label, IntentLabel.NEGATED_CANCELLATION);

  // Zero false confirmations on ambiguous, conditional, address-relocation, or Devanagari substring traps
  for (const unsafeConfirm of [
    'Please deliver the order to my office.',
    'मेरे घर आने पर ही ऑर्डर लेना है।',
    'ऑर्डर के बारे में कुछ बताने दो।',
    'ऑर्डर कन्फर्म करें या रोक दें',
    'ऑर्डर कन्फर्म है ना',
    'पापा से पूछकर ऑर्डर पक्का करूँगा।',
    'मम्मी के बोलने पर ऑर्डर लूँगा।',
    'पैसे आने पर ऑर्डर भेजिएगा।',
    'If it arrives by Friday, confirm my order.',
    'Already confirmed earlier via WhatsApp.',
  ]) {
    assert.equal(isExplicitUnconditionalConfirmation(unsafeConfirm, verifiedCtx), false, `Unsafe confirm accepted: ${unsafeConfirm}`);
    assert.equal(hasNegatedOrPastOrConditionalVeto(unsafeConfirm), true, `Expected veto on: ${unsafeConfirm}`);
  }

  // Zero false cancellations on deferral, deliberation, or Hindi pre-negation
  for (const unsafeCancel of [
    "Don't ship it yet, let me check with my wife first.",
    'मैं इसे रद्द करने का मन नहीं रखता, बस पूछ रहा हूँ।',
    'ऑर्डर कैंसिल करने की जरूरत नहीं है।',
    'अभी होल्ड पर रहने दें, शाम को बताऊँगा।',
    'Thinking of cancelling or keeping it.',
  ]) {
    assert.equal(isExplicitCancellationRequest(unsafeCancel), false, `Unsafe cancel accepted: ${unsafeCancel}`);
  }

  // Opt-out vs callback deferral vs address change vs fake-order removal separation
  assert.equal(recognizeFastPathIntent('Do not call me during work hours, try at 7 PM.', verifiedCtx).label, IntentLabel.CALLBACK_REQUEST);
  assert.equal(recognizeFastPathIntent('Please stop calling my number right now and put me on DND.', verifiedCtx).label, IntentLabel.OPT_OUT);
  assert.equal(recognizeFastPathIntent('Remove my old address and deliver to Sector 14.', verifiedCtx).label, IntentLabel.ADDRESS_CHANGE_REQUEST);
  assert.equal(recognizeFastPathIntent('I never placed this order, remove this fake order.', verifiedCtx).label, IntentLabel.EXPLICIT_REJECTION);
  assert.equal(isExplicitOrderDenial('COD order? No, I never ordered anything, refuse delivery.'), true);

  // Carrier voicemail must never leak into HUMAN_ASSISTANCE
  assert.equal(recognizeFastPathIntent('जिस व्यक्ति को आप कॉल कर रहे हैं वह अभी दूसरी कॉल पर व्यस्त है।', verifiedCtx).label, IntentLabel.VOICEMAIL);
  assert.equal(recognizeFastPathIntent('आपके द्वारा मिलाया गया नंबर अभी नेटवर्क कवरेज क्षेत्र से बाहर है।', verifiedCtx).label, IntentLabel.VOICEMAIL);

  // Conversational repair controls & backchannels
  assert.equal(recognizeFastPathIntent('Hmm', { ...verifiedCtx, agentSpeaking: true }).label, IntentLabel.BACKCHANNEL_ACK);
  assert.equal(recognizeFastPathIntent('English mein baat karo.', verifiedCtx).label, IntentLabel.LANGUAGE_SWITCH);
  assert.equal(recognizeFastPathIntent('Hello, awaaz nahi aa rahi.', verifiedCtx).label, IntentLabel.AUDIO_ISSUE_REPEAT);
  assert.equal(recognizeFastPathIntent('Ek minute rukna.', verifiedCtx).label, IntentLabel.PATIENT_HOLD);

  // Constructive self-correction past retracted unsupported ask
  assert.equal(recognizeFastPathIntent('Apply coupon, sorry never mind, confirm my order.', verifiedCtx).label, IntentLabel.EXPLICIT_CONFIRMATION);

  // Compositional coverage checks
  assert.equal(recognizeFastPathIntent('My phone is dying, call me back tomorrow morning.', verifiedCtx).label, IntentLabel.CALLBACK_REQUEST);
  assert.equal(recognizeFastPathIntent('Can you try calling me tomorrow evening?', verifiedCtx).label, IntentLabel.CALLBACK_REQUEST);
  assert.equal(recognizeFastPathIntent('He left the company months ago, this is an office line.', verifiedCtx).label, IntentLabel.WRONG_RECIPIENT);
  assert.equal(recognizeFastPathIntent('Have a senior manager assist me with this issue.', verifiedCtx).label, IntentLabel.HUMAN_ASSISTANCE);
});

test('Phase 4D.2A dialogue sessionMemory prevents Q&A repetition, handles repairs, and runs progressive silence checks', async () => {
  const spoken = [];
  const proposals = [];
  const dialogue = createDialogue(
    {
      merchantId: 'tenant-4d2a',
      orderId: 'order-4d2a-1',
      callSessionId: 'sess-4d2a-1',
      callAttemptId: 'att-4d2a-1',
      providerCallId: 'pcall-4d2a-1',
      roomName: 'room-4d2a-1',
      lang: 'hi-IN',
    },
    async proposal => {
      proposals.push(proposal);
      return {
        status: 200,
        body: { outcomeDecision: 'AUTHORIZED', authoritativeState: 'COMPLETED' },
      };
    },
    () => {},
    {
      verifyRecipient: async () => ({
        verified: true,
        orderContext: {
          merchantName: 'Kaveri Crafts',
          itemSummary: 'Cotton Kurta',
          totalItemUnits: 1,
          totalAmount: '1499.00',
          currency: 'INR',
        },
      }),
    },
  );
  const speak = async (text, meta) => {
    spoken.push({ text, meta });
    return true;
  };

  await dialogue.ask(speak);
  assert.equal(dialogue.snapshot().sessionMemory.disclosedFacts.aiIdentityDisclosed, true);

  // Backchannel while speaking is ignored without advancing retries
  const bcStage = dialogue.receive('Hmm', 0.99, { isFinal: true, agentSpeaking: true });
  assert.equal(bcStage, 'BACKCHANNEL_IGNORED');

  // Language switch & patient hold & audio repeat pre-verify
  assert.equal(dialogue.receive('English please', 0.99, { isFinal: true }), 'LANGUAGE_SWITCHED');
  await dialogue.ask(speak);
  assert.equal(spoken.at(-1).meta.kind, 'LANGUAGE_SWITCH');

  assert.equal(dialogue.receive('Hold on a second', 0.99, { isFinal: true }), 'ACKNOWLEDGE_HOLD');
  await dialogue.ask(speak);
  assert.equal(spoken.at(-1).meta.kind, 'HOLD_PATIENTLY');

  assert.equal(dialogue.receive("Sorry I couldn't hear you", 0.99, { isFinal: true }), 'REPEAT_PROMPT');
  await dialogue.ask(speak);
  assert.equal(spoken.at(-1).meta.kind, 'AUDIO_ISSUE_REPEAT');

  // Verify recipient & check anti-repetition on repeated payment question
  assert.equal(dialogue.receive('My name is Test Buyer and order ref is REF-1001', 0.99, { isFinal: true }), 'ASK_INTENT');
  await dialogue.ask(speak);
  assert.equal(dialogue.snapshot().sessionMemory.disclosedFacts.orderSummaryDisclosed, true);

  assert.equal(dialogue.receive('Can I pay by UPI?', 0.99, { isFinal: true }), 'ANSWER_QUESTION');
  await dialogue.ask(speak);
  const firstPaymentText = spoken.at(-1).text;
  assert.match(firstPaymentText, /cash on delivery/i);
  assert.equal(dialogue.snapshot().sessionMemory.disclosedFacts.paymentPolicyDisclosed, true);

  assert.equal(dialogue.receive('Does courier accept UPI?', 0.99, { isFinal: true }), 'ANSWER_QUESTION');
  await dialogue.ask(speak);
  assert.equal(spoken.at(-1).text, 'Would you like to confirm this order now?');

  // Progressive silence timeout: check 1 -> check 2 -> NO_ANSWER proposal
  const s1 = await dialogue.handleSilenceTimeout(speak);
  assert.equal(s1.action, 'SILENCE_CHECK_1');
  const s2 = await dialogue.handleSilenceTimeout(speak);
  assert.equal(s2.action, 'SILENCE_CHECK_2');
  const s3 = await dialogue.handleSilenceTimeout(speak);
  assert.equal(s3.action, 'PROPOSE_NO_ANSWER');
  assert.equal(proposals.at(-1)?.outcome, 'NO_ANSWER');
  assert.equal(dialogue.snapshot().sessionMemory.silenceChecksIssued, 3);
  assert.equal((await dialogue.handleSilenceTimeout(speak)).action, 'IGNORED');
});
