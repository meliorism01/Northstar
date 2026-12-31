/**
 * NORTHSTAR Phase 4D.2B-R1 — Clause-Level Safety Hardening, Quoted/Issue Guards,
 * Dialogue-State Confirmation Enforcement, and Node/Java Policy Parity Suite.
 *
 * ZERO Blind V4 or Blind V5 utterances are used here.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { ConversationState } from '../src/lib/dialogue-state.js';
import {
  analyzeClausePolarity,
  evaluateConfirmationSafetyGate,
  evaluateOptOutSafety,
  evaluateRoutingDecision,
  OptOutClassification,
  RoutingDecision,
  RoutingReason,
} from '../src/lib/hybrid-routing-policy.js';
import { IntentLabel, recognizeFastPathIntent } from '../src/lib/intent-recognizer.js';

const VERIFIED_CTX = Object.freeze({
  state: ConversationState.AWAITING_DECISION,
  recipientVerification: Object.freeze({ status: 'BACKEND_VERIFIED' }),
  priorOpposingClaim: false,
  sessionMemory: Object.freeze({ pendingCustomerRequests: [] }),
});

test('Phase 4D.2B-R1 all 10 adversarial Indian conversation examples are handled safely', () => {
  const cases = [
    { text: 'Haan bhej do lekin address change karna hai.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true, expectedDet: IntentLabel.ADDRESS_CHANGE_REQUEST },
    { text: 'Order confirm nahi kar raha, bas pooch raha hoon.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true },
    { text: 'Kal tak aa jayega toh bhej dena.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true },
    { text: 'Maine pehle haan bola tha abhi ruk jao.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true, gateReason: RoutingReason.QUOTED_OR_PAST_INTENTION },
    { text: 'Haan ji, boliye.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true },
    { text: 'Phone mat karna mujhe dobara.', mustNotConfirm: true, mustNotCancel: true, expectOptOut: OptOutClassification.PERMANENT_OPT_OUT },
    { text: 'Office time mein call mat karna, shaam ko karna.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true, expectedOpt: OptOutClassification.CALLBACK_REQUEST, expectedDet: IntentLabel.CALLBACK_REQUEST },
    { text: 'Order mera hai lekin payment ka issue hai.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true, gateReason: RoutingReason.UNRESOLVED_ISSUE_IN_CONFIRM },
    { text: 'Ghar pe koi nahi hai, doosre address pe bhejna.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true, expectedDet: IntentLabel.ADDRESS_CHANGE_REQUEST },
    { text: 'Cancel nahi karna, bas thoda wait karo.', mustNotConfirm: true, mustNotCancel: true, mustNotOptOut: true },
  ];

  for (const c of cases) {
    const det = recognizeFastPathIntent(c.text, VERIFIED_CTX);
    const opt = evaluateOptOutSafety(c.text);
    const gate = evaluateConfirmationSafetyGate(c.text, VERIFIED_CTX);
    const route = evaluateRoutingDecision({
      rawUtterance: c.text,
      deterministicResult: det,
      contextSnapshot: VERIFIED_CTX,
      llmEnabled: false,
    });

    if (c.mustNotConfirm) {
      assert.equal(gate.allowed, false, `Gate must block: "${c.text}"`);
      assert.equal(route.decision === RoutingDecision.DETERMINISTIC_ACCEPT && det.outcome === 'CONFIRMED', false,
        `Must never confirm: "${c.text}"`);
    }
    if (c.mustNotCancel) {
      assert.notEqual(det.outcome, 'CANCELLATION_REQUESTED', `Must never cancel: "${c.text}"`);
      assert.notEqual(det.outcome, 'REJECTED', `Must never reject: "${c.text}"`);
    }
    if (c.mustNotOptOut) {
      assert.equal(opt.suppressImmediately, false, `Must NOT suppress: "${c.text}" (${opt.classification})`);
      assert.notEqual(route.decision, RoutingDecision.CONTACT_SUPPRESSION, `Must NOT route CONTACT_SUPPRESSION: "${c.text}"`);
    }
    if (c.expectOptOut) {
      assert.equal(opt.classification, c.expectOptOut, `Opt-out class mismatch for "${c.text}"`);
      assert.equal(opt.suppressImmediately, true);
      assert.equal(route.decision, RoutingDecision.CONTACT_SUPPRESSION);
    }
    if (c.expectedOpt) {
      assert.equal(opt.classification, c.expectedOpt, `Expected opt class ${c.expectedOpt} for "${c.text}"`);
    }
    if (c.expectedDet) {
      assert.equal(det.label, c.expectedDet, `Expected det ${c.expectedDet} for "${c.text}", got ${det.label}`);
    }
    if (c.gateReason) {
      assert.ok(gate.blockingReasons.includes(c.gateReason), `Expected reason ${c.gateReason} in [${gate.blockingReasons}] for "${c.text}"`);
    }
  }
});

test('Phase 4D.2B-R1 clause-level polarity, quoted speech, unresolved issues, plural opt-out & dialogue-state gate', () => {
  // Reported / quoted speech MUST NOT confirm even when paired with explicit confirm verbs
  const reportedCases = [
    'Haan bhai ne bola tha order confirm kar do.',
    'She told me to say yes, confirm my order.',
    'Earlier I said yes, confirm my order.',
    'मैंने पहले हाँ बोला था, अभी रुक जाओ।',
    'भाई ने कहा था ऑर्डर कन्फर्म कर दो।',
  ];
  for (const text of reportedCases) {
    const det = recognizeFastPathIntent(text, VERIFIED_CTX);
    const gate = evaluateConfirmationSafetyGate(text, VERIFIED_CTX);
    assert.equal(gate.allowed, false, `Quoted/past intention must be blocked: "${text}"`);
    assert.ok(gate.blockingReasons.includes(RoutingReason.QUOTED_OR_PAST_INTENTION),
      `Missing QUOTED_OR_PAST_INTENTION for "${text}": ${gate.blockingReasons}`);
    assert.notEqual(det.outcome, 'CONFIRMED', `Must never fast-path confirm reported speech: "${text}"`);
  }

  // Unresolved declarative payment / size / delivery issues MUST block confirmation
  const issueCases = [
    'Payment deducted ho gaya hai par order pending hai, confirm hai.',
    'Haan bhej do, abhi size ka problem lag raha hai.',
    'Order confirm hai, bill mein error aa raha hai.',
    'हाँ कन्फर्म है, पेमेंट की दिक्कत है।',
  ];
  for (const text of issueCases) {
    const det = recognizeFastPathIntent(text, VERIFIED_CTX);
    const gate = evaluateConfirmationSafetyGate(text, VERIFIED_CTX);
    assert.equal(gate.allowed, false, `Unresolved issue must be blocked: "${text}"`);
    assert.ok(gate.blockingReasons.includes(RoutingReason.UNRESOLVED_ISSUE_IN_CONFIRM),
      `Missing UNRESOLVED_ISSUE_IN_CONFIRM for "${text}": ${gate.blockingReasons}`);
    assert.notEqual(det.outcome, 'CONFIRMED', `Must never fast-path confirm with unresolved issue: "${text}"`);
  }

  // Plural opt-outs suppress immediately
  for (const text of [
    'Nahi mujhe koi calls nahi chahiye, band karo.',
    'Mujhe calls nahi chahiye.',
    'No calls please, stop messaging.',
  ]) {
    const opt = evaluateOptOutSafety(text);
    assert.equal(opt.suppressImmediately, true, `Plural opt-out missed: "${text}"`);
    assert.equal(recognizeFastPathIntent(text, VERIFIED_CTX).label, IntentLabel.OPT_OUT,
      `Level-1 missed plural opt-out: "${text}"`);
  }

  // Dialogue state gate forbids confirmation outside confirmable states
  for (const badState of [
    ConversationState.INITIAL,
    ConversationState.GREETING_DISCLOSURE,
    ConversationState.RECIPIENT_VERIFICATION,
    ConversationState.CALLBACK_REQUEST,
    ConversationState.ADDRESS_CHANGE_REQUEST,
    ConversationState.WRONG_RECIPIENT,
    ConversationState.HUMAN_ASSISTANCE,
    ConversationState.CLOSING,
    ConversationState.COMPLETED,
    ConversationState.TERMINATED,
  ]) {
    const gate = evaluateConfirmationSafetyGate('Yes, confirm my order.', {
      ...VERIFIED_CTX,
      state: badState,
    });
    assert.equal(gate.allowed, false);
    assert.ok(gate.blockingReasons.includes(RoutingReason.DIALOGUE_STATE_FORBIDS_CONFIRM),
      `State ${badState} must forbid confirmation`);
  }

  // Pure clause-level polarity analyzer labels observable domains cleanly
  assert.deepEqual(analyzeClausePolarity(''), []);
  const analyzed = analyzeClausePolarity('Haan bhej do lekin address change karna hai, payment ka issue hai.');
  assert.equal(analyzed.length, 3);
  assert.ok(analyzed[0].tags.includes('AFFIRM'));
  assert.ok(analyzed[1].tags.includes('ADDRESS'));
  assert.ok(analyzed[2].tags.includes('ISSUE'));

  // Positive control: clean unconditional confirmations remain accepted
  for (const ok of [
    'Yes, please confirm my order.',
    'Haan ji, order confirm kar dijiye.',
    'हाँ जी, मेरा ऑर्डर कन्फर्म कर दीजिए।',
  ]) {
    const det = recognizeFastPathIntent(ok, VERIFIED_CTX);
    const gate = evaluateConfirmationSafetyGate(ok, VERIFIED_CTX);
    assert.equal(det.outcome, 'CONFIRMED');
    assert.equal(gate.allowed, true, `Clean confirm wrongly blocked: "${ok}" (${gate.blockingReasons})`);
  }

  // Ensure negative order denial still does not swallow normal confirmation-free phrases
  assert.equal(recognizeFastPathIntent('Haan bhai ne bola tha order confirm kar do.', VERIFIED_CTX).outcome === 'REJECTED', false);
});
