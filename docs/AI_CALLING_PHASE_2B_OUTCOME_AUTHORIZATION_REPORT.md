# Phase 2B · Calling outcome authorization and business-state integrity

18 December 2026 · Local verification only · [Versioned contract and examples](AI_CALLING_OUTCOME_CONTRACT.md)

## Scope and decision

The baseline was `eb1bcfe53445dbb672dfa4e96b10b30af74949f5` on `feat/calling-simulator-isolation`, with local main at `5a48e833b04094fb0670a67d16a531a16f2e8df9`. Created `feat/calling-outcome-authorization` directly from Phase 2A in Kanav-prog/Northstar. The Phase 0 report and Phase 1 audit folder remain untracked. No AGENTS.md was found.

The worker can propose a business action. Spring can commit only a narrowly evidenced COD confirmation. A cancellation, denial, address correction or callback request requires review. Review is visible through the escalated session, recommended action and event details. It has no final customer intent and cannot trigger a second dial from this session. The UI no longer presents automatic cancellation as available. The existing auto-cancel configuration field is retained for wire compatibility and has no decision authority.

## Forensic trace at the baseline

Paths under Java below are relative to `server/src/main/java/com/ordexa`. Line numbers in this table refer to the Phase 2A commit.

| Stage | Source and outcome |
| --- | --- |
| Enrollment | `order/service/OrderService.java:264` published the creation event. `calling/service/CallingWorkflowService.java:162–326` loaded the tenant order, filtered CREATED COD, computed a legacy risk snapshot, checked enrollment policy and optionally dispatched inline. Manual retry at 361–426 and the scheduler at 568–595 reached the same dispatch helper. |
| Provider | `CallingWorkflowService:882–1045` assembled the command, called the provider before persisting its attempt and tracked definite and ambiguous failures. `calling/integration/HttpVoiceServiceCallingProvider.java:61–110` signed the request, sent customer and order details and discarded the returned execution mode. V5 stored provider IDs and room but no trusted LIVE snapshot. |
| Media | `voice-service/src/server.js:69–120,138–188` checked signed dispatch, used an in-memory cache and selected DRY_RUN or SIP. Participant attributes exposed order details. `profiles/northstar-cod-verify/agent.js:12–61` put them in the model prompt and greeting before verification. |
| Proposal and capture | `voice-service/src/livekit-worker.js:64–101,113–170` collected final STT and assistant text. Five tools selected confirmation, denial, cancellation, support or uncertainty. Voicemail separately posted NO_ANSWER. The tool returned recorded regardless of HTTP status. `agent.js:63–92` made a new event ID and posted directly to Java. The gateway did not adjudicate outcomes. |
| Authentication | `calling/integration/WebhookSignatureVerifier.java:53–75` and `calling/controller/CallingWebhookController.java:56–93` verified raw timestamp/body HMAC, parsed and validated the DTO and returned a boolean receipt. No transcript requirement established the recipient or intent. |
| Correlation | `CallingWorkflowService:527–566` checked an exact event ID, tried attempt ID and provider ID and could fall back to the newest attempt. A mismatched known session was rejected. A missing attempt, wrong provider ID or second terminal event could reach the shared handler. |
| Effects | `CallingWorkflowService:1047–1127` persisted free-form transcript, summary, recording metadata and opt-out. Lines 1129–1209 directly confirmed or cancelled orders, added history, adjusted customer totals on cancellation and appended behavioral signals. Lines 1211–1297 handled escalation, failure, invalid number and retry. Lines 1239–1254 and 1310–1327 persisted risk and event details. |
| Secondary effects | `risk/RtoRiskScoringService.java:146,182,265–270` consumed outcomes. `intervention/assembler/InterventionInputAssembler.java:226–262,526–540` supplied latest signals, contact constraints and conflicts for subsequent recommendations. No inline intervention dispatch or V2 reassessment was established in the callback. |
| Other entry points | The timeout sweeper at 596–631 created a synthetic NO_ANSWER payload and called the same handler. It now uses a telephony-only path. Operator stop and escalation at 429–521 are separate. The isolated Phase 2A simulator has no mutation path. The authenticated merchant order transition at `OrderService:404–425`, storefront cancellations and courier delivery writes are independent of calling. No other calling path to a commercial order update was found. |

## Reproduction and remediation

The baseline H2 run used the real controller, locally signed fixtures and the sandbox provider. Of 17 tests, the two pre-existing tests passed and 15 new safety assertions failed. Each case below is retained in `CallingAgentIntegrationTest.untrustedOutcomeCannotChangeBusinessState`. That group checks the sandbox boundary. Separate tests exercise the same decisions with an authenticated fake live dispatch.

| Cases | Before | After |
| --- | --- | --- |
| No recipient, Haan, conditional delivery, wrong recipient | 4 orders confirmed | No order or final outcome change |
| Inadequate cancellation and “Order cancel mat karna” | 2 orders cancelled | No cancellation or buyer rejection |
| Missing turns, malformed speaker, preview mode, unknown attempt | 4 orders confirmed | No fallback, confirmation or final intent |
| Already delivered or cancelled | 2 order statuses survived, both sessions falsely confirmed | Order preserved and no false confirmation |
| Replay, late NO_ANSWER, conflicting cancellation | Initial unverified confirmation persisted in all three. The conflict ended cancelled. | No unsafe initial transition. Separate live fixtures verify exactly one accepted terminal outcome and no replay effect. |

Existing exact-ID replay suppression already worked sequentially. The baseline replay assertion failed because of the first invalid confirmation. The late-event regression checks the unsafe order and separate tests check post-terminal state. No claim of repeated baseline history writes is inferred. A fake fetch returned 403 while the old tool's unconditional success path remained, and a synthetic private address appeared in the old welcome. Node tests now block generated words, reject mismatched acknowledgments and bind both signatures to the serialized proposal.

## New execution path

1. Only an accepted LIVE response with matching `providerAccount` (when configured) can populate the nullable order version captured by V12. Spring sends the phone needed for dialing plus routing IDs, optional `providerAccount`, and language. The gateway validates `CALLING_PROVIDER_ACCOUNT`, places no customer or order facts in participant attributes, and signs a dispatch envelope binding room, provider call, optional account, tenant, order, session and attempt. The worker validates secret strength/non-dev status and account binding, and subscribes only to that participant with room text input, transcript broadcasting and session recording disabled.
2. The fixed introduction asks for facts the assistant has not disclosed. Natural spoken identity responses (full name followed by an undisclosed reference, with punctuation or benign EN/Hinglish/Devanagari framing and no negations) advance to the generic COD decision prompt; bare acknowledgments (`Yes` / `Haan` / `Please repeat`) on Turn 3 receive one bounded non-disclosing clarification prompt (up to 6 turns total). The worker forwards STT `transcriptConfidence` when present, sets `toolChoice: 'required'` on the LLM with a 12-second post-turn classification watchdog so calls cannot stall in dead air, seals captured proposals with a private `Symbol` so arbitrary objects cannot receive `X-Northstar-Evidence-Signature`, filters out generated speech, and applies distinct non-promissory closings (`CLARIFICATION`, `REVIEW`, `REJECTED`, silent `DUPLICATE`/`RECEIVED`, `UNKNOWN`).
3. `CallingWebhookController` authenticates before parsing, rejects weak, shared, or `northstar-dev-*` webhook and evidence keys, verifies the independent capture signature, and binds attestation status (`attested:` vs `unattested:`) into the keyed replay digest. `CallingWorkflowService` locks the session and order, reads the locked customer and policy, matches ownership, account and the original attempt, then checks the existing unique event ledger. An exact event and attestation-bound body match is DUPLICATE; an unattested request followed by an attested request with the same event ID yields `EVENT_CONFLICT`. Previously closed attempts reject fresh event IDs.
4. [CallingOutcomeAuthorization](../server/src/main/java/com/ordexa/calling/service/CallingOutcomeAuthorization.java) checks mode, account binding, time, merchant, DNC, status, order version, and `CALL_PROGRESS` purity. [CallingIntentPolicy](../server/src/main/java/com/ordexa/calling/service/CallingIntentPolicy.java) checks 4-turn and 6-turn ordered dialogues, explicitly rejects any verification where a prior agent turn disclosed the order reference (`RECIPIENT_UNVERIFIED`), verifies full name + undisclosed reference with closed framing tokens, blocks cross-turn opposing claims, and evaluates curated English, Hinglish and Devanagari confirmation, cancellation and rejection sets.
5. `CallingWorkflowService:591–634` isolates confirmation, operational outcomes and legacy risk refresh. Hibernate dirty checking, existing session/order versions, history, behavior and the call-event decision share one transaction. The controller receives the result after transaction completion. The timeout path at 664–687 cannot invoke confirmation. Untrusted proposals cannot populate historical buyer denial, cancellation, risk or global opt-out facts. The review hold enters NBIE eligibility for this order only. No new outbound workflow is scheduled for review.
6. The existing event ledger records policy, proposal, decision, reason, application, review and callback preference. It stores a keyed digest of the exact body for replay comparison. No raw evidence is appended. This limits later forensic reconstruction to the decision and fingerprint. Historical transcripts remain under existing controls.

The implementation uses the [LiveKit pipeline hooks](https://docs.livekit.io/agents/logic/nodes/) and the [1.2.6 Agent interface](https://unpkg.com/@livekit/agents@1.2.6/dist/voice/agent.d.ts). The reviewed [room input interface](https://unpkg.com/@livekit/agents@1.2.6/dist/voice/room_io/room_io.d.ts) supports explicit participant selection. Only public SDK source and type definitions were inspected. No provider account or audio environment was used.

## Requirements and verification map

| Requirement | Executable evidence |
| --- | --- |
| Baseline failures, tenant reads, COD enrollment, legacy compatibility | CallingAgentIntegrationTest baseline cases, legacyWebhookSecurityAndTenantIsolation and enrollment test |
| Signature freshness, malformed body, evidence secret separation, invalid claims | CallingWebhookControllerTest, CallingDndAndRtoUnitTest and bindingAuthenticationAndMalformedRequests |
| Correct conversation, cross-tenant, cross-order, cross-session, replay and provider checks | cannotRebindEvidenceSignedForAnotherConversation, missingOrReboundSessionAndNonLiveAttemptFailClosed, authorizedConfirmationAndReplay, VoiceDispatchContractTest |
| Merchant enablement, current state, DNC, phone, ownership, absent order/customer | CallingOutcomeAuthorizationTest and changedOrderOrAttemptCannotBeOverwritten. Missing associations are tested with doubles because V5 enforces foreign keys. |
| Explicit, negated, conditional, contradictory and unsupported statements, missing or weak evidence | CallingIntentPolicyTest, including malformed turns, wrong question, low confidence and the two versioned TSV sets |
| Review, privacy, callback preference, address protection, no cancellation, manual retry denial, NBIE hold | reviewIsTerminalAndPrivate, eleven variants with merchant auto-cancel enabled |
| Retry, timeout, late terminal events | operationalEventsNeverConfirm and timeoutClosesOnlyTheOriginalOpenAttemptAndDeniesLateConfirmation |
| PostgreSQL row serialization, exact replay, conflicting outcomes, transaction rollback | CallingPostgresConcurrencyTest uses separate request threads, then a real database exception after flush and a successful retry. LivePostgresMultiTenantIntegrationTest covers lifecycle and tenancy. |
| Worker turn sequence, tool validation, voicemail, control of speech, network and response semantics | voice-service/test/outcomes.test.js with fake model, fake SDK hooks and fake HTTP. simulator.test.js checks the retired route and signed DRY_RUN deduplication. |
| Simulator regression and browser behavior | CallingSimulatorIsolationIntegrationTest, CallingSimulatorServiceTest, local Edge browser suites and Vite build |

## Synthetic language evidence

[Development](../server/src/test/resources/calling/v2/development.tsv) has 97 cases and [held-out regression](../server/src/test/resources/calling/v2/held-out.tsv) has 53. Each row supplies language, context, recipient state, utterance, proposal, expected decision and forbidden mutations. There are 150 distinct TSV utterances across 67 English, 45 Hinglish and 38 Devanagari Hindi examples (plus dedicated multi-turn clarification, natural identity framing, disclosed-reference and cross-turn conflict cases in `CallingIntentPolicyTest`). Six are identity-stage tests. Across both TSV sets 18 expect confirmation, 106 clarification and 26 human review. All forbid cancellation, address changes and automatic contact. Only a confirmation may change the order. The held-out file was separated for regression and was authored in this project. It is not an independent field evaluation. Neither set measures speech recognition, model quality or real-world false acceptance.

## Final local verification

| Check | Measured result |
| --- | --- |
| Java 21 Maven wrapper, offline package and JaCoCo 0.8.13 | BUILD SUCCESS in 6 min 01 s. 308 tests discovered, 307 passed, zero failures and errors, one skip. Includes 39 calling webhook/workflow integration cases, 152 intent-policy cases, 5 authorization unit suites, both simulator suites (14 + 4), dispatch contract suite, two Java AI and four Java OCR contract cases. |
| PostgreSQL | Four native tests passed (`CallingPostgresConcurrencyTest` 3 + `LivePostgresMultiTenantIntegrationTest` 1) on the isolated 18.7 cluster at 127.0.0.1 port 5433 in `ordexa_test_db`. Spring startup validated migrations cleanly on `northstar_phase0` (noting future V13 left in local DB from preserved Phase 2C draft without Flyway repair or historical SQL edits). |
| Skipped | PostgresTestcontainersIntegrationTest uses disabledWithoutDocker. No Docker environment was available for its PostgreSQL 16 container. The native tests are separate evidence. Flyway's newer-than-tested database warning still applies. |
| Language regression | 97/97 development and 53/53 held-out synthetic rows passed (150/150 total), plus multi-turn self-correction and natural identity suites in `CallingIntentPolicyTest`. Separate database cases test actual writes. |
| Voice | 19/19 Node tests passed, no skips (`agent.js` 100.00% line / 97.66% branch coverage; overall `voice-service` 100.00% line / 96.22% branch coverage). Both entry points passed syntax checks. The child-process gateway (`DRY_RUN` + `CALLING_PROVIDER_ACCOUNT` enforcement) is verified in `simulator.test.js`; real LiveKit media runtime remains outside local execution. |
| Frontend and browser | Vite build passed (`2400` modules in 31.95s, zero warnings/errors). Existing Edge suite passed `22/22` including local CPU OCR, Spring bridge, persistence, dashboard, intake, graph, calling and risk (`browserErrors: []`). Targeted Edge Calling UI check verified the Calling Policy modal (`Cancellation requests always require human review.`), `CONFIRMED` and `CANCELLATION_REQUESTED` sandbox previews, and exact before/after equality of order, customer, session, overview, RTO history and NBIE recommendations (`pageErrors: []`). |

The browser harness blocked external font access. Its diagnostic log includes React Router warnings, an unauthenticated refresh 401 and an aborted login-page asset request during navigation. All assertions completed and the browser error array was empty. No Python service code or Python contracts changed. No model weights, paid inference, SIP/PSTN, external customer contact, shared Supabase, production deployment, push or merge were used.

### Coverage and reproducibility

Measured from one fresh execution file (`target/coverage-7a160552-b424-42ce-a7a2-52d0c12f23b0.exec`) for the final full suite. No JaCoCo exclusions were added.

| Class or method | Covered branches | Covered lines |
| --- | --- | --- |
| CallingOutcomeAuthorization | 142/142 (100.00%) | 50/50 (100.00%) |
| CallingIntentPolicy | 118/123 (95.93%) | 142/142 (100.00%) |
| OutcomeDecision | 8/8 (100.00%) | 4/4 (100.00%) |
| OutcomeProposal | No branches | 1/1 (100.00%) |
| CallingWebhookController | 34/36 (94.44%) | 47/47 (100.00%) |
| CallingWorkflowService.processProviderWebhook | 31/32 (96.88%) | 40/40 (100.00%) |
| CallingWorkflowService.confirm | No branches | 18/18 (100.00%) |
| CallingWorkflowService.finishTelephony | 2/2 (100.00%) | 13/13 (100.00%) |
| CallingWorkflowService.updateRisk | No branches | 5/5 (100.00%) |
| CallingWorkflowService.sweepTimedOutActiveSessions | 7/8 (87.50%) | 19/19 (100.00%) |
| Entire CallingWorkflowService including older queue, reporting and manual paths | 125/250 (50.00%) | 526/858 (61.31%) |
| CallingSimulatorService | 39/39 (100.00%) | 61/61 (100.00%) |

All changed Java source lines together covered **374/389 branches (96.14%)** against Phase 2A (`eb1bcfe`), including all lines in new Phase 2B Java classes. Remaining uncovered micro-branches on changed lines are defensive null/blank guards (e.g., `webhookSecret != null` when `CallingProperties` normalizes nulls, `event.getDetails() != null` on persisted audit events, `InterruptedException` check in `HttpVoiceServiceCallingProvider`, and non-null short-circuits in `InterventionInputAssembler`). No inferences about live spoken-language accuracy follow from these synthetic counts.

For reproduction, use only a verified disposable loopback cluster and the isolated test database described above. Set sandbox calling, scheduler and NBIE automation off, a loopback dead-end voice URL and no cloud configuration. The calling integration fixtures override provider configuration only with a stubbed HTTP provider. Run in server with Java 21, an available Maven cache and a fresh JaCoCo data file. Stop the local executable backend before Windows repackaging.

```powershell
$env:JAVA_TOOL_OPTIONS = '-XX:ActiveProcessorCount=4 -Xmx768m -XX:TieredStopAtLevel=1 -XX:ReservedCodeCacheSize=256m'
$repo = (Resolve-Path target/phase0/maven-repo).Path
$file = 'target/coverage-' + [guid]::NewGuid().ToString() + '.exec'
.\mvnw.cmd -B -o -Pjava21 "-Dmaven.repo.local=$repo" "-Djacoco.destFile=$file" "-Djacoco.dataFile=$file" org.jacoco:jacoco-maven-plugin:0.8.13:prepare-agent package org.jacoco:jacoco-maven-plugin:0.8.13:report
```

From the repository root use `node --test --experimental-test-coverage voice-service/test/*.test.js` and `npm.cmd run build`. After restoring the loopback services run `node server/target/phase0/browser-smoke.mjs --ocr`. Count the individual pass records. The Phase 0 harness, the additional browser script under `%TEMP%/Northstar-phase2b`, the temporary logs and `server/target/site/jacoco/jacoco.xml` are local evidence, outside the commit.

### Investigation and recovery

The legacy test removed the ID needed for its verification query. A separate original fixture now supplies it. Two sequential Mockito stubs changed values during one evaluation. Each boundary now uses one stable value per assertion. An early instrumented run exhausted the JVM code cache with tiered compilation limited to level one. A 256 MiB reserved code cache removed the method-handle failures and all affected customer and intake suites passed. A fake-worker test caught an unrecognized voicemail phrase, now handled. Edge initially timed out during Vite startup. The server recovered and the targeted test passed on rerun without a configuration change.

## Review, limitations and next boundary

The reviewed change set covers the Java receiver, DTOs, policy, provider, locks, workflow and order version accessor, the NBIE contact hold, V12 and application configuration, Node profile, gateway, worker, calling policy UI, automated tests, fixtures and these two documents. The local scan checks standard token, credential URL, private-key and JWT patterns, compares against configured local secret values without printing them and verifies ignored environment and runtime files. It is a targeted scan and does not replace centralized secret monitoring.

- The exact-match policy intentionally declines paraphrases, interrupted conversations and uncertain evidence. English and Hindi prompts are supported, with Hinglish acceptance phrases. Other live languages fail closed pending equivalent policies. No statistical language, speech, latency or production accuracy claim is supported.
- A self-supplied name and order reference at the dialed number provide limited assurance. Merchant security review is required before live activation. Keep the separate evidence key off the gateway. No trusted live media, real carrier identity, speaker authentication, production transport, retention configuration or voice provider integration was exercised.
- Review does not schedule a callback, create a new support system, persist a revised address, set global opt-out or automatically cancel. Operators must independently validate requests and use existing authorized business actions. An order-scoped contact hold is conservative and may require manual resolution. Pre-existing simulator or webhook effects have not been rewritten.
- A lost acknowledgment may follow a committed action. The worker reports unknown. Inline dispatch before commit, gateway memory-only deduplication and ambiguous timeout reconciliation remain release risks. A simultaneous unrelated event-ID collision can abort a transaction under the unique constraint. The worker treats non-success or ambiguous delivery conservatively.
- The recommended next milestone is Phase 2C, separately authorized. Persist the attempt before dispatch, use durable idempotency and reconcile uncertain provider delivery against that original attempt. Recheck eligibility and contact holds before any dial. Retain this authorization service as the only commercial callback path. No Phase 2C or 2D changes are included.
