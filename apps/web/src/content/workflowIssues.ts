import type { DocPage } from "./model.ts";
import { repo } from "./model.ts";

// Recheck the upstream issue states before updating the date. Keep closed
// reports separate from the open count. Regenerate the checkout copy with docs:generate.
export const workflowIssues: DocPage = {
  slug: "workflow-issues",
  shortTitle: "Workflow issues",
  title: "Open issues in workflow engines",
  summary: "On 31 December 2026 we checked 100 GitHub entries across workflow engines, state machines, job queues and verification tools. The register includes 60 open entries and 40 closed examples. Each report or proposal has a case for Flatline developers to test.",
  sections: [
    {
      id: "scope", heading: "How to use the register",
      paragraphs: [
        "These reports and proposals inform the [core reliability plan](" + repo + "/blob/main/docs/core-reliability.md). The selection covers recovery, upgrades, message delivery and state machine semantics. Trackers change, several reports overlap and some have mitigations. An open entry does not establish that a current release is affected.",
        "Treat each check as a proposed regression unless the plan records evidence for that exact case. P0 protects correctness, P1 covers operations, P2 qualifies reliability and P3 covers clusters. A matching workstream does not mean Flatline already passes the test.",
        "For example, Restate’s timer report led us to check notification identity. In a separate Flatline regression, a payment succeeded but its workflow received no completion signal. We reproduced this on Memory, file SQLite and PostgreSQL. See [the failing case](" + repo + "/blob/main/packages/stores/conformance/suites/protocol/signal_identity.blood) and P0.3 for the evidence and repair status.",
      ],
    },
    {
      id: "restate", heading: "Restate",
      paragraphs: ["P0.1, P0.3, P0.5 and P0.6 cover identity, delivery and recovery. P1 covers cleanup and operator visibility."],
      bullets: [
        "[#5425](https://github.com/restatedev/restate/issues/5425) A timer from a purged run can wake a later run with the same key. Give the runs different deadlines and prove the first cannot advance the second. See the mitigation in the next entry.",
        "[#5449](https://github.com/restatedev/restate/issues/5449) Cleanup proposal following a mitigation that scans the journal. Measure cleanup cost and isolate runs by identity even if old timers survive.",
        "[#4839](https://github.com/restatedev/restate/issues/4839) A delayed invocation finds an unexpected status and the processor stops. Deliver a stale timer to completed and cancelled work. Preserve the outcome and keep neighbouring workflows moving.",
        "[#6348](https://github.com/restatedev/restate/issues/6348) A host sleep or VM pause delays scheduled work. Suspend across a deadline and check due times against the store clock on resume.",
        "[#6266](https://github.com/restatedev/restate/issues/6266) An oversized result fails after the external action ran. Reject the result write in the synthetic provider test. Preserve evidence and park the uncertain attempt without sending it again.",
        "[#5374](https://github.com/restatedev/restate/issues/5374) An inactivity timeout can expire while the runtime records a completion. Delay the journal commit past the timeout and verify the worker cannot repeat a committed operation.",
        "[#4462](https://github.com/restatedev/restate/issues/4462) Two parallel steps can consume the same retry count. Fail both independently and distinguish each command’s allowance from a shared queue budget.",
        "[#6322](https://github.com/restatedev/restate/issues/6322) The configured retry ceiling and the effective limit can differ. Test inherited and unlimited policies against the cap and show the operator the enforced limit.",
        "[#5079](https://github.com/restatedev/restate/issues/5079) A request for notification when retries run out. Exhaust the budget, reopen twice and verify the operator can find the disposition and its cause.",
        "[#4512](https://github.com/restatedev/restate/issues/4512) An open question about empty idempotency keys. Distinguish an absent key from an invalid empty one and reject ambiguous identity before creation.",
        "[#5239](https://github.com/restatedev/restate/issues/5239) Cleanup can mistake a read error for a missing journal. Interrupt a scan and race deletion with key reuse. Require a retryable scan failure and preserve every live reference.",
      ],
    },
    {
      id: "temporal", heading: "Temporal",
      paragraphs: ["P0.1, P0.3 and P0.4 cover starting, closing and recovering a run. The reset and continuation requests below inform safety tests for equivalent transitions. They do not imply that Flatline offers those APIs."],
      bullets: [
        "[#8284](https://github.com/temporalio/temporal/issues/8284) A retried execution can retain its start input but lose its starting signal. Interrupt creation and require the initial decision and its input to survive together.",
        "[#7551](https://github.com/temporalio/temporal/issues/7551) A request to combine reset and update. Race an operator correction with a worker claim. The worker must never dispatch from a half-applied correction.",
        "[#4028](https://github.com/temporalio/temporal/issues/4028) A reset can preserve a signal while dropping its request ID. Redeliver the original after recovery and require one business decision.",
        "[#4021](https://github.com/temporalio/temporal/issues/4021) A request to expire signal deduplication records. Measure growth and keep protection through the supported retry and restore windows.",
        "[#4029](https://github.com/temporalio/temporal/issues/4029) A proposal to discard request IDs on close. Restore an older backup before allowing cleanup and verify a late duplicate cannot wake a successor.",
        "[#4845](https://github.com/temporalio/temporal/issues/4845) A request to reject selected signals during cancellation. Race a new message with closure and require a visible refusal or a durable disposition.",
        "[#8097](https://github.com/temporalio/temporal/issues/8097) A proposal to carry incoming messages into a successor run. Freeze the handover policy and account for every accepted message exactly once.",
        "[#3008](https://github.com/temporalio/temporal/issues/3008) A request to continue a run and signal it atomically. Cut power at handover and check for an orphaned successor or missing notification.",
        "[#3296](https://github.com/temporalio/temporal/issues/3296) A request to order child signals and completion. Deliver them in both orders and verify the parent cannot finish with an outstanding required report.",
        "[#3258](https://github.com/temporalio/temporal/issues/3258) A request to terminate pending children on reset. Pause a child during parent recovery. Require an explicit decision about its outstanding work before proceeding.",
        "[#10639](https://github.com/temporalio/temporal/issues/10639) A child can complete after its parent fails. Restore the parent and consume the existing receipt once without restarting the child.",
      ],
    },
    {
      id: "temporal-versions", heading: "Temporal upgrades and failover",
      paragraphs: ["P0.5 and P0.6 compare historical behaviour. P3 covers distributed failure. The Go SDK reports refer to replay. Flatline checks the equivalent decisions after reopening persisted state."],
      bullets: [
        "[Go SDK #3074](https://github.com/temporalio/sdk-go/issues/3074) A later SDK flag can change how earlier updates replay. Upgrade midway through a history and apply each recorded protocol only where it was active.",
        "[Go SDK #3052](https://github.com/temporalio/sdk-go/issues/3052) Version metadata can become visible at different points in live execution and replay. Read the version immediately after selection and compare the next decision after restart.",
        "[#14013](https://github.com/temporalio/temporal/issues/14013) A deployment summary can still show draining after the version has drained. Reconcile the summary against outstanding claims before retiring a handler.",
        "[#13833](https://github.com/temporalio/temporal/issues/13833) A former lease holder can serve stale workflow state. Move ownership, commit a terminal result and reject a decision based on the old view.",
        "[#11932](https://github.com/temporalio/temporal/issues/11932) A report about losing a consumed timer during multi-cluster conflict resolution. For Flatline’s PostgreSQL topology, advance a timer during promotion and account for both the deadline and its notification.",
      ],
    },
    {
      id: "camunda", heading: "Camunda",
      paragraphs: ["P0.4 and P0.6 cover operator evidence and active migrations."],
      bullets: [
        "[#56800](https://github.com/camunda/camunda/issues/56800) Mapping an event during migration can preserve the old subscription name. Rename an event and require an explicit mapping or refusal before leaving a workflow waiting for an unreachable message.",
        "[#55018](https://github.com/camunda/camunda/issues/55018) The incident list can disagree with the individual record after migration. Compare both views with the authoritative parked attempt, including after pagination and restart.",
      ],
    },
    {
      id: "azure", heading: "Azure Durable Functions",
      paragraphs: ["P0.4 and P0.6 cover safe intervention and payload compatibility. P1 covers isolation of work that cannot progress."],
      bullets: [
        "[#3425](https://github.com/Azure/azure-functions-durable-extension/issues/3425) Some messages cannot pass through the Azure Storage queue encoding. The report documents a Base64 option. Test Flatline’s own encoding limits and isolate unreadable payloads with an actionable error.",
        "[#619](https://github.com/Azure/azure-functions-durable-extension/issues/619) An activity argument can fail to decode without a useful diagnosis. Preserve the raw record and identify its contract version, workflow and failed field without logging sensitive values.",
        "[#1947](https://github.com/Azure/azure-functions-durable-extension/issues/1947) Duplicate child submissions can leave a parent waiting. Race identical child IDs and reject conflicting membership before counting the batch.",
        "[#1557](https://github.com/Azure/azure-functions-durable-extension/issues/1557) A rewound orchestration can remain pending. Reopen a repaired workflow twice and require progress or a visible reason that blocks it.",
        "[#1609](https://github.com/Azure/azure-functions-durable-extension/issues/1609) A request to handle termination when messages arrive out of order. Deliver cancellation before and after completion and retain a single accountable outcome.",
        "[#2081](https://github.com/Azure/azure-functions-durable-extension/issues/2081) A request to stop work whose history cannot load. Verify an operator can isolate the record without decoding it, erasing evidence or authorising another external request.",
      ],
    },
    {
      id: "airflow", heading: "Apache Airflow",
      paragraphs: ["P0.1, P0.5 and P0.6 cover identity, scheduling and persisted defaults. P1 covers stalled deliveries."],
      bullets: [
        "[#79500](https://github.com/apache/airflow/issues/79500) A user expected no immediate run on unpause with catch-up disabled. Specify which missed ticks are eligible and test the exact resumption boundary.",
        "[#69868](https://github.com/apache/airflow/issues/69868) Interval schedules can read the cron default. Give the two policy types opposite settings and verify only the recorded rule controls the next deadline.",
        "[#67938](https://github.com/apache/airflow/issues/67938) A Go serializer can select a timetable that differs from the deployment setting. Round-trip a non-default schedule through old and new writers and compare UTC occurrences.",
        "[#76795](https://github.com/apache/airflow/issues/76795) A report about duplicate callback delivery and absent liveness checks. Delay a successful reply past reclaim, then kill another callback worker. Reject stale failure and surface the abandoned delivery.",
        "[#76551](https://github.com/apache/airflow/issues/76551) A report against a release candidate about duplicate workflow names across bundles. Register conflicting definitions under one scope and refuse ambiguous execution before dispatch.",
      ],
    },
    {
      id: "xstate", heading: "XState",
      paragraphs: ["P0.3, P0.5 and P0.6 cover restored timers, child results and consistent event selection."],
      bullets: [
        "[#4860](https://github.com/statelyai/xstate/issues/4860) A restored v5 actor can miss a delayed transition. Save before expiry, restore after expiry and require one eligible transition.",
        "[#5331](https://github.com/statelyai/xstate/issues/5331) A second v5 report concerns restoring a delay from a snapshot. Reopen halfway through the wait and preserve the original absolute deadline.",
        "[#5892](https://github.com/statelyai/xstate/issues/5892) An XState v6 beta report describes a snapshot taken after child completion but before parent receipt. Interrupt at that boundary and verify the parent resumes from the durable completion.",
        "[#5980](https://github.com/statelyai/xstate/issues/5980) A proposal for consistent timer and command ordering across hosts. Race an accepted event with a late timer and an exact timestamp tie. Compare the chosen order across stores.",
      ],
    },
    {
      id: "effect", heading: "Effect workflows",
      paragraphs: ["Six entries were open at review. P0.3 covers wake-ups and races, P0.4 covers recovery authority, P0.5 covers compensation and P0.6 covers upgrades. Bounded polling belongs to P1."],
      bullets: [
        "[#12525](https://github.com/Effect-TS/effect/issues/12525) A wake can interrupt an activity as it starts and leave the run suspended indefinitely. Deliver a second wake on both sides of the start commit and check who can still advance the run.",
        "[#12465](https://github.com/Effect-TS/effect/issues/12465) A SQL error inside an activity transaction reportedly triggered compensation on a run that later succeeded and could block reconstruction. Fail the next write after reserving stock. Recover the order and check that the reservation stands.",
        "[#12442](https://github.com/Effect-TS/effect/issues/12442) Closing a later in-memory registration reportedly interrupted earlier suspended runs. Replace a handler while an older run waits, remove the replacement and wake the original.",
        "[#12318](https://github.com/Effect-TS/effect/issues/12318) A proposal distinguishes retrying failed work from resuming a suspended run. Resume after exhausting retries, then compare with an operator approving a fresh attempt.",
        "[#6344](https://github.com/Effect-TS/effect/issues/6344) A cron integration request asks for the scheduled tick to be available for idempotency. Delay two occurrences until one poll and retry that poll after upgrade. Keep both original due times distinct.",
        "[#10965](https://github.com/Effect-TS/effect/issues/10965) A proposal asks for a bounded poll that callers can await. Keep adding work as a poll ends and verify the worker can yield, signal remaining work and resume promptly.",
      ],
    },
    {
      id: "rust", heading: "Rust state machines and workflow runtimes",
      paragraphs: [
        "The Rust review covers 30 entries from Statig, SMLang, Temporal’s Rust SDK, Apalis and Stateright. Ten were open. The 20 closed examples appear under Rust history. The two P0.5 checks below come from comparing those designs with Flatline’s own code.",
        "[Independent event coverage](" + repo + "/blob/main/docs/core-reliability.md#independent-event-coverage) asks whether a model can omit an input that the application accepts. Leave Ship out of the model for an unpaid order, then send it directly. The coverage check must flag any unmodelled acceptance even when exploration finishes.",
        "[Runtime invariant enforcement](" + repo + "/blob/main/docs/core-reliability.md#runtime-invariant-enforcement) asks what happens if a machine accepts a shipment without a payment. Declare that rule, force the invalid decision and verify the engine refuses it before saving the state, acknowledging the signal or issuing the shipment.",
      ],
    },
    {
      id: "rust-state", heading: "Rust · State machines and verification",
      paragraphs: [
        "P0.5 covers guard outcomes. P1 covers nested examples, diagram fidelity and reproducible verification.",
      ],
      bullets: [
        "[Statig #82](https://github.com/mdeloof/statig/issues/82) A request for examples of deeply nested states. Try the same event in three nested modes, with both a local rule and a parent fallback.",
        "[Statig #26](https://github.com/mdeloof/statig/issues/26) A request for a generated machine diagram. Compare every depicted edge with the explored transitions and label any unexplored scope.",
        "[SMLang #18](https://github.com/korken89/smlang-rs/issues/18) A diagram reportedly associated only one action with a reused event. Make the same button start and stop work in different states.",
        "[SMLang #23](https://github.com/korken89/smlang-rs/issues/23) A question about guard failure semantics. Compare a false predicate, malformed input and failure to load the data required for a decision.",
        "[Stateright #95](https://github.com/stateright/stateright/issues/95) A checker panic obscured the path to failure. Force a failing step and verify the report contains enough information to reproduce it.",
        "[Stateright #31](https://github.com/stateright/stateright/issues/31) A proposal asks to save and resume checker state. Interrupt exploration and verify that partial evidence cannot certify a changed model.",
      ],
    },
    {
      id: "rust-workers", heading: "Rust · Workers and retries",
      paragraphs: [
        "P0.5 covers attempt isolation and work claimed during shutdown. P1 covers bounded shutdown and available worker capacity.",
      ],
      bullets: [
        "[Temporal Rust #1454](https://github.com/temporalio/sdk-rust/issues/1454) An earlier attempt’s timer reportedly cancelled a later retry. Fire the old deadline after the same worker starts the next attempt.",
        "[Temporal Rust #1753](https://github.com/temporalio/sdk-rust/issues/1753) A poll could return work during shutdown after its consumer had stopped. Pause a claim reply, request shutdown, then release the reply.",
        "[Temporal Rust #1947](https://github.com/temporalio/sdk-rust/issues/1947) A worker reportedly hung after validation or polling failed. Inject each error with sibling loops running and verify that the caller receives the cause.",
        "[Apalis PostgreSQL #153](https://github.com/apalis-dev/apalis-postgres/issues/153) A proposal asks for retry backoff without holding a worker slot. Delay a retry on a single-worker queue and submit unrelated ready work.",
      ],
    },
    {
      id: "background", heading: "Closed reports and published contracts",
      paragraphs: [
        "The following five GitHub entries were closed when checked. Keep the regression examples even after an issue closes. Closure alone says nothing about which releases contain a fix.",
      ],
      bullets: [
        "[Restate #2765](https://github.com/restatedev/restate/issues/2765) Coordinate activation of new protocol rules. Resume an older writer after activation and require refusal.",
        "[Restate #4354](https://github.com/restatedev/restate/issues/4354) Bound memory when overdue work resumes. Track queue progress and peak memory during a simultaneous restart.",
        "[Temporal #9930](https://github.com/temporalio/temporal/issues/9930) Rehearse index changes with a real historical PostgreSQL schema and the intended database permissions.",
        "[Camunda #49714](https://github.com/camunda/camunda/issues/49714) Migrate a cancelled job with an incident and check for obsolete references in the operator view.",
        "[Azure #2504](https://github.com/Azure/azure-functions-durable-extension/issues/2504) Decode old activity inputs with the intended converter and verify the resulting values at the consumer.",
      ],
    },
    {
      id: "effect-children", heading: "Effect history · Children and waits",
      paragraphs: ["These 15 Effect entries across the next three sections were closed at review. For P0.5, also test a Flatline-specific risk. If mixing, filling and inspection are required, an unrelated child must never stand in for inspection. Verify membership as well as the number of results."],
      bullets: [
        "[#10861](https://github.com/Effect-TS/effect/issues/10861) A run could wait for itself forever. Try registering the parent as its own child and close a two-run dependency cycle. Reject impossible waits before accepting work.",
        "[#10862](https://github.com/Effect-TS/effect/issues/10862) When two parents awaited one child, only one could wake. Register both, complete once and stop between deliveries. Verify both accepted relationships survive or refuse unsupported sharing at registration.",
        "[#10838](https://github.com/Effect-TS/effect/issues/10838) A durable wait could delay the start of an independent child. Run the branches in both orders and make the child responsible for releasing the wait.",
        "[#10124](https://github.com/Effect-TS/effect/issues/10124) Interrupting a suspended child could leave its parent waiting indefinitely. Stop after the child records cancellation and before the parent consumes it.",
      ],
    },
    {
      id: "effect-recovery", heading: "Effect history · Races and recovery",
      paragraphs: ["P0.3 must preserve a race decision through worker replacement. P0.5 must distinguish storage failure from a business decision to reverse completed work."],
      bullets: [
        "[#10057](https://github.com/Effect-TS/effect/issues/10057) A new shard owner could choose a different winner for a recorded race. Shutdown could also strand a suspended run. Replace the worker before it observes the commit, then deliver the losing event first.",
        "[#8995](https://github.com/Effect-TS/effect/issues/8995) A losing durable timer could interrupt and restart the next activity. Queue the timeout before cancelling it and deliver it after the successful branch has started.",
        "[#9644](https://github.com/Effect-TS/effect/issues/9644) An interrupt could disappear while the worker persisted a suspended reply. Move cancellation across the wait commit one write at a time and reopen.",
        "[#9843](https://github.com/Effect-TS/effect/issues/9843) Interrupting a later activity could compensate an earlier step twice. Interrupt again while the reversal receipt is being saved and count reversals in an independent ledger.",
        "[#10813](https://github.com/Effect-TS/effect/issues/10813) A failing compensation finalizer could prevent any workflow result being stored. Make undo fail after a business rejection and inspect both causes after restart.",
        "[#10787](https://github.com/Effect-TS/effect/issues/10787) Redelivery to the same worker could turn a completed activity back into a suspended one. Redeliver the original request before clearing local state, then repeat after restart.",
        "[#10200](https://github.com/Effect-TS/effect/issues/10200) A dropped database connection while saving an activity request could become a permanent workflow failure. Disconnect before and after commit and inspect the durable intent before deciding what to do.",
        "[#10255](https://github.com/Effect-TS/effect/issues/10255) A failed timer or deferred-result write could be recorded as a workflow defect. Interrupt each write separately and check for one recoverable deadline or result.",
      ],
    },
    {
      id: "effect-lifecycle", heading: "Effect history · Upgrades and worker lifetime",
      paragraphs: ["P0.6 covers candidate compatibility. P1 covers resource use and safe cleanup."],
      bullets: [
        "[#11888](https://github.com/Effect-TS/effect/issues/11888) A proposal called for checking a candidate workflow against recorded runs before deployment. Rename a completed activity in a copy and compare the next command without contacting the provider.",
        "[#9357](https://github.com/Effect-TS/effect/issues/9357) Suspended runs could retain resources and finalizers. Repeat suspend and resume cycles with a fixed pool and count live connections, tasks and cleanup calls.",
        "[#11020](https://github.com/Effect-TS/effect/issues/11020) Deleting rows while a worker still held the old child in memory could strand a new run using its key. Exercise the supported cleanup path with a live worker and delayed old replies.",
      ],
    },
    {
      id: "rust-history-state", heading: "Rust history · State transitions",
      paragraphs: [
        "The following four sections cover the 20 closed Rust entries. Use P0.5 for decision semantics, P0.6 for restoration and P1 for follow-up event processing.",
      ],
      bullets: [
        "[Statig #70](https://github.com/mdeloof/statig/issues/70) A caller wanted to distinguish an unhandled input from a handled event that keeps the current state. Exercise both, plus a rejected input.",
        "[Statig #67](https://github.com/mdeloof/statig/issues/67) A request for a result from event handling. Compare the returned transition, reason and scheduled keys against the committed decision.",
        "[Statig #31](https://github.com/mdeloof/statig/issues/31) A question about sending an event from inside an action. The maintainer suggested an external queue. Check that follow-up events never observe a half-applied decision.",
        "[Statig #25](https://github.com/mdeloof/statig/issues/25) A question about starting from saved state. Restore after a command commits and before its receipt arrives. Check that initialisation cannot repeat the effect.",
        "[Statig #74](https://github.com/mdeloof/statig/issues/74) A question about carrying state-local data across transitions. Carry a reservation into charging and verify its identity again after an upgrade.",
        "[SMLang #71](https://github.com/korken89/smlang-rs/issues/71) A question about multiple guards for one event. Exercise overlapping conditions and exact boundaries, including no matching condition.",
        "[SMLang #82](https://github.com/korken89/smlang-rs/issues/82) A discussion of exit, transition and entry order. Compare ordered commands and the state visible when each command is constructed.",
        "[SMLang #44](https://github.com/korken89/smlang-rs/issues/44) A request for fallible actions. Separate deciding whether an operation is allowed from learning whether the provider completed it.",
        "[SMLang #17](https://github.com/korken89/smlang-rs/issues/17) A request for actions that emit events. Feed two events back into one another and verify that an unrelated workflow can still progress.",
      ],
    },
    {
      id: "rust-history-temporal", heading: "Rust history · Temporal replay",
      paragraphs: [
        "P0.5 covers read-only inspection. P0.6 compares the observable decisions made before and after an upgrade.",
      ],
      bullets: [
        "[Temporal Rust #1737](https://github.com/temporalio/sdk-rust/issues/1737) Combining command-free tasks changed signal timing on replay and could misroute a result. Restore around a deadline with two operations of the same type.",
        "[Temporal Rust #1749](https://github.com/temporalio/sdk-rust/issues/1749) A timeout could reach the workflow in a different error form on replay. Compare the recovery decision before and after decoding the stored failure.",
        "[Temporal Rust #1759](https://github.com/temporalio/sdk-rust/issues/1759) A query overlapped activity completion and changed when its result was visible. Repeat the same sequence with and without read-only inspection.",
        "[Temporal Rust #443](https://github.com/temporalio/sdk-rust/issues/443) A report asked for activity renames to trigger a replay mismatch. Rename an operation while retaining its arguments and position.",
      ],
    },
    {
      id: "rust-history-apalis", heading: "Rust history · Apalis storage",
      paragraphs: [
        "Run every applicable case on both SQLite and PostgreSQL. P0.5 covers ownership, P0.6 covers schema changes and P1 covers cleanup and unreadable records.",
      ],
      bullets: [
        "[Apalis PostgreSQL #137](https://github.com/apalis-dev/apalis-postgres/issues/137) A worker returning under its old name could hide abandoned jobs. Restart with that name before expiry and let the former worker send a late heartbeat.",
        "[Apalis PostgreSQL #45](https://github.com/apalis-dev/apalis-postgres/issues/45) Schema creation could fail on a second migration. Interrupt setup after creating each object, then repeat with competing starters.",
        "[Apalis SQLite #121](https://github.com/apalis-dev/apalis-sqlite/issues/121) A deferred task stayed locked while marked pending. Inspect the stored owner and deadline before and after the retry becomes due.",
        "[Apalis SQLite #128](https://github.com/apalis-dev/apalis-sqlite/issues/128) A cleanup query compared unlike timestamp types and used schedule time. Retain recently completed work even if it was scheduled months ago.",
        "[Apalis SQLite #75](https://github.com/apalis-dev/apalis-sqlite/issues/75) An intermittent decode failure was reported alongside stalled jobs. Put an unreadable record ahead of healthy jobs and inspect progress and diagnostics.",
      ],
    },
    {
      id: "rust-history-stateright", heading: "Rust history · Stateright exploration",
      paragraphs: [
        "P1 covers the clarity and reproducibility of evidence. Incomplete evidence already blocks release.",
      ],
      bullets: [
        "[Stateright #18](https://github.com/stateright/stateright/issues/18) A model kept generating states despite an intended bound. Introduce a growing counter and stop exploration at a known limit.",
        "[Stateright #73](https://github.com/stateright/stateright/issues/73) Different actions could lead to an indistinguishable explorer state. Exercise two events with the same successor and different commands.",
      ],
    },
    {
      id: "contracts", heading: "Compatibility checks from documentation",
      paragraphs: [
        "Release notes, support discussions and API contracts provide additional test cases. They are outside the open issue count.",
      ],
      bullets: [
        "[AWS Step Functions Standard](https://docs.aws.amazon.com/step-functions/latest/apireference/API_StartExecution.html) distinguishes matching and conflicting inputs. Race two orders with the same key but different amounts and require one accepted input.",
        "[Restate 1.6.2](https://github.com/restatedev/restate/blob/main/release-notes/v1.6.2.md) describes a writer correction that left existing invalid entries. Isolate unreadable histories without a retry loop.",
        "[Restate 1.7.0](https://github.com/restatedev/restate/blob/main/release-notes/v1.7.0.md) and [1.7.8](https://github.com/restatedev/restate/blob/main/release-notes/v1.7.8.md) document changes to persisted choices and retention. Test rollback before and after activating new writes.",
        "[Temporal’s reset discussion](https://community.temporal.io/t/idempotency-across-workflow-reset-operation-identity-and-durable-evidence/19866) explains how two attempts can overlap. Reconcile the business operation against an independent provider ledger.",
        "[Camunda’s migration guide](https://docs.camunda.io/docs/components/concepts/process-instance-migration/) explains which jobs retain earlier mappings. Check outstanding commands before migrating a run.",
        "[Azure’s migration guide](https://learn.microsoft.com/en-us/azure/durable-task/durable-functions/durable-functions-migrate) documents a changed default for unprocessed events. Require an explicit handover policy.",
        "[Airflow’s upgrade discussion](https://github.com/apache/airflow/discussions/51371) illustrates a change to scheduling defaults. Compare actual firing times across versions.",
        "[XState’s migration guide](https://stately.ai/docs/xstate/v5/migration) covers action ordering. Compare ordered commands as well as final states across the verifier, pure runner and durable stores.",
      ],
    },
    {
      id: "evidence", heading: "What counts as evidence?",
      paragraphs: [
        "Record the failing trace and the repaired trace with the source revision, toolchain and store. Use Memory for the protocol case, file SQLite and live PostgreSQL for durable cases, and a synthetic provider for effects. Reopen twice after interruption. Keep a visible UnknownOutcome when evidence is inconclusive.",
        "Before each release, recheck the linked trackers, review mitigations and move closed reports out of the open list. Keep Flatline’s test results in the core plan. Link the exact regression before claiming coverage.",
      ],
    },
  ],
};
