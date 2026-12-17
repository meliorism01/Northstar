# Phase 2A calling simulator isolation

**18 December 2026 · NORTHSTAR · feat/calling-simulator-isolation**
Baseline `5a48e833b04094fb0670a67d16a531a16f2e8df9` on `main`. The untracked Phase 0 and Phase 1 reports were preserved.

## Original execution and reproduced effects

The Calling Intelligence drawer called `callingApi.simulateCallingOutcome`, which submitted `POST /api/v1/calling/sessions/{sessionId}/simulate-outcome`. The controller enforced OPERATOR and found the tenant-scoped session via the workflow. The workflow then loaded the merchant's current provider. For a queued or unattempted session it dispatched with DND bypass, persisted an attempt and constructed a provider webhook-shaped completion. It invoked the canonical outcome handler directly.

That handler updates session/attempt data, transcripts and events, calculates the legacy calling-risk snapshot, can update customer preferences and behavioral history, and conditionally transitions the order. Normal overview and analytics read the same rows. The route did not directly execute NBIE or persist a V2 risk assessment. It changed signals those consumers can later read. Independently, the Node gateway's `/v1/calls/simulate-callback` route re-signed synthetic results and forwarded them to the Java provider webhook. Java had no reliable way to recognize that forwarded request as a simulator preview.

[Calling controller](../server/src/main/java/com/ordexa/calling/controller/CallingController.java) · [Canonical workflow](../server/src/main/java/com/ordexa/calling/service/CallingWorkflowService.java) · [Gateway](../voice-service/src/server.js) · [Phase 1 forensic evidence](audit/07_CALLING_AGENT_DEEP_AUDIT.md)

### Before and after

| Scenario | Before, using test doubles only | After |
| --- | --- | --- |
| Merchant configured for VOICE_SERVICE, outside permitted hours | Simulator returned 200, invoked the spy's stubbed dispatch once, wrote an attempt and changed CREATED to CONFIRMED. It also wrote an opt-out and returned a legacy risk score of 0. | 409, zero provider interactions, exact business table snapshots unchanged. |
| SANDBOX CONFIRMED and CANCELLATION_REQUESTED | Wrote attempt, transcript and events. CONFIRMED changed the fixture order to CONFIRMED. CANCELLATION_REQUESTED changed it to CANCELLED when the fixture enabled auto-cancel. The confirmation/cancellation snapshots were 0/52. | 200 with distinct labelled previews. Order, preference, attempts, customer risk and every checked operational record remained equal. |
| Other seven outcomes | Also wrote attempts, outcome events, opt-outs or session state. REJECTED produced a risk snapshot of 89. | 200 with labelled preview. Exact before/after snapshots and calling overview metrics equal for every enum member. |
| Node simulator callback | 200 and one forwarded request to the test's loopback HTTP sink. | 404 and no forwarding. Signed DRY_RUN dispatch returned 202, and a duplicate returned the same synthetic ID with 200. |

The original targeted Java run had 10 diagnostic failures meeting the defect criteria, zero test errors and zero skips. The original Node case failed its status and forwarding assertion. The first Java fixture attempt was invalid because the test order omitted a required SKU. That setup error was fixed and the failing baseline was then captured against unchanged application source. No actual SIP participants, calls or paid provider requests were made.

## Design and API compatibility

`CallingSimulatorService` is a read-only preview boundary. It has no dispatcher, provider instance, HTTP client, webhook signer, risk engine, execution coordinator or repository writes. It checks the existing tenant authorization service for OPERATOR, projects only the selected session's language under the authenticated merchant ID, and applies three restrictions.

1. `CALLING_SIMULATOR_ENABLED=true` must be set by the deployer. It defaults to false.
2. At least one explicit profile must be active, and every active profile must be `local`, `test`, or `sandbox`. Both the application provider and resolved merchant provider must be SANDBOX. Unknown providers fail closed. An unconfigured merchant inherits the checked application default.
3. Session history must contain only SANDBOX attempts. A non-sandbox attempt still disqualifies the session if a later sandbox attempt exists.

No client-supplied tenant, execution mode or provider can select a provider path. Preview success emits a labelled log entry with scoped IDs and outcome enum only. Free text is bounded and returned to the authorized caller for display. The preview transcript uses demo fixtures and omits canonical customer and order fields. There is no preview persistence, provider event identifier, or signature. The returned payload failed provider-webhook validation even when signed by the isolated test harness.

The Java URL, HTTP method and request fields are retained. The response now returns a dedicated `SANDBOX_PREVIEW` result with outcome, language, duration, synthetic text and a hypothetical opt-out flag. It no longer returns an updated call session. Known invalid configurations return 409 with `CALL_ACTION_NOT_ALLOWED`, foreign or missing sessions return 404, normal authorization errors remain 401/403, and malformed input returns 400. Duration bounds are 0–600 seconds. Optional utterance and summary fields are capped at 500 characters and an optional language must be a language tag. The first-party UI renders the preview in its own panel and displays backend errors. It does not replace operational details or refresh metrics as a side effect.

The Node simulate-callback URL was retired with the gateway's normal 404 response. There is no equivalent signing route. Standard Node dispatch and Java production webhook processing retain their existing contracts. Java tests for actual workflow transitions now use signed fake-provider events in H2, keeping retry, rejection, cancellation, customer opt-out, duplicate handling and authorization assertions.

## Database and operational state

There are no schema or historical migration changes. Preview reads only inspect the session language, optional merchant configuration and historical provider provenance. Concurrency is safe through the absence of preview writes or side effects. Parallel and repeated requests produce equivalent previews. A preview inside an explicitly rolled-back test transaction leaves the business state unchanged before and after rollback.

The test verified exact snapshots of orders, history, customer records and preferences, call configuration/sessions/attempts/transcripts/events, RTO assessments, intervention tables, rescue and WhatsApp records, and operational audit rows. The overview response was compared separately. There is no new persistence for preview activity, and no migration to infer or clean up older synthetic activity. A queued session without any attempts carries no historical provider marker, so the current sandbox configuration controls preview availability. No existing business records were rewritten.

## Files

| Area | Files |
| --- | --- |
| API and scope | `CallingController.java`, `CallingDtos.java`, `CallingSimulatorService.java`, `CallingWorkflowService.java` |
| Read-only lookups | `CallSessionRepository.java`, `CallAttemptRepository.java` |
| Config and presentation | `application.yml`, `.env.example`, `CallingIntelligencePage.jsx` |
| Voice gateway | `voice-service/src/server.js`, `voice-service/test/simulator.test.js` |
| Java tests | `CallingSimulatorServiceTest.java`, `CallingSimulatorIsolationIntegrationTest.java`, `CallingAgentIntegrationTest.java` |

## Requirements-to-test traceability

| Requirement | Evidence |
| --- | --- |
| Fail closed outside explicit sandbox, reject invalid environment, provider and mixed history | `CallingSimulatorServiceTest` disabled, empty, production and mixed-profile branches, non-sandbox and unknown provider cases. `CallingSimulatorIsolationIntegrationTest` live-config double and historical non-sandbox attempt with later sandbox attempt. |
| No dispatch, SIP, callback signing or queue changes | Spy assertions for both providers across all nine outcomes with scheduler enabled and clock inside DND. Gateway signed callback test observed zero forwards, with a separate legitimate DRY_RUN dispatch and replay assertion. |
| Protect order/payment/customer/preferences/RTO/intervention and reporting | All nine outcomes use exact table snapshots and overview equality. Fixture flags allow actual auto-confirm and auto-cancel to expose the original defect. Browser compares order, customer, calling, risk and NBIE responses. |
| Reject unauthenticated, VIEWER, cross-tenant and invalid requests | Controller integration with real test JWTs, different memberships, invalid enum, invalid duration, oversized text and invalid language. |
| Isolate outcomes and prevent provider replay | Preview contains no canonical recipient fields, provider IDs or call session IDs. Signing the preview alone still fails provider DTO validation. |
| Concurrent replay and rollback | Eight concurrent requests to the same session, repeat equivalence, in-transaction equality and equality after explicit rollback. |
| Preserve genuine workflow and native database behavior | Existing signed webhook integration and complete Maven suite, including the isolated native PostgreSQL integration. |
| Clear operator feedback | Edge login and calling dashboard, separately labelled confirmation and cancellation, real validation failure and unchanged canonical reads. |

## Verification results

| Verification | Final result |
| --- | --- |
| Full Maven regression, Java 21 | 107 discovered, 106 passed, 0 failures, 0 errors, 1 Docker-dependent Testcontainers skip. The native PostgreSQL test passed after checking that 5433 belonged to the workspace cluster and that the test target was `ordexa_test_db`. |
| Fresh isolated JaCoCo 0.8.13 execution | 18 passed, 0 failures/errors/skips. One execution session covered 39 of 39 branches in `CallingSimulatorService` (100%). The report is under `server/target/site/jacoco/`. [JaCoCo Maven reporting](https://www.jacoco.org/jacoco/trunk/doc/maven.html) |
| Gateway | One Node test passed, including callback denial, zero forwarding, legitimate DRY_RUN dispatch and idempotent replay. Gateway and worker entry-point syntax checks passed. |
| Frontend and packaged backend | Vite production build and Spring Boot JAR packaging passed. PostgreSQL validated the 11 existing migrations on restart and reported the application schema up to date. |
| Phase 2A Edge verification | Authorized login, dashboard, calling drawer, confirmation and cancellation previews, and invalid-request feedback passed with zero page errors. The order, customer, calling detail and overview, RTO history and NBIE recommendations remained unchanged after success and rejection. |
| Existing Edge regression | 22 passed, 0 failed, including the real CPU OCR bridge. |

The first full verification exposed a test-compilation generic type issue, then a fixture assertion expected wording different from the canned English reply. Both test issues were corrected and the complete suite rerun. In that rerun all Java tests passed except the expected Docker skip. Packaging initially hit a Windows rename error on the running JAR. The local backend was stopped, the tested code was packaged and the backend restarted. A separate coverage invocation first needed PowerShell quoting for the JaCoCo append option. The fresh single-session result above used an isolated execution file. The first browser run exposed a misencoded separator in the preview label. After correcting the label, the production frontend build and both Edge runs passed.

For local demonstration the ignored `server/.env` explicitly enables `CALLING_SIMULATOR_ENABLED` with the `local` profile and SANDBOX provider. The other local runtime settings were preserved. Test and build evidence was kept in the local temporary directory `Northstar-phase2a-evidence`. The checkpoint review checks explicit Git paths, credential patterns, exact matches against local secrets without printing them, and exclusion of configuration, database and generated artifacts.

## Remaining scope and Phase 2B boundary

The preview does not speak audio, create a session, or apply hypothetical effects to a shadow database. It requires an existing authorized sandbox-context session. Live provider reliability, outcome authority, fresh opt-out and eligibility immediately before dispatch, and recovery of ambiguous provider calls belong to the next milestone. Preserve the preview boundary while adding the durable attempt and evidence-gated provider outcome contract. Historical test fixtures and reports describe the defect as it existed at their respective commits.
