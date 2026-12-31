# Flatline statechart catalogue

Planning proposal · 31 December 2026 · Flatline 0.1.0 · Blood 0.0.28

## The outcome

An engineer asks, “Our worker died after submitting a debit. Can the replacement worker send it again?” A coding agent should find a relevant example offline, explain which evidence permits each action, retrieve the Blood implementation and run the regression that catches a second debit. A reviewer should be able to open the same example on the website and inspect the decision.

Aim for **2,000 distinct business workflows across at least 25 industries**, supported by **50 reusable patterns** and **at least 200 runnable Blood references**. These are proposed milestones. Publish the actual counts for each category separately. Every workflow must include a concrete statechart, scenario traces, failure handling, an implementation map and a link to a tested reference with its differences explained.

Start with one complete retrieval and implementation loop. Expand to 12 carefully chosen workflows before committing to a large publishing pipeline.

## The catalogue is a compact search page

Open directly into search and useful results. Use Flatline’s existing Public Sans, dark text, white ground and restrained red for the active selection. Keep the shared navigation. No hero artwork, animation, player, card grid or simulation dependency. Keep the existing demos separate and link between them and relevant entries.

Illustrative desktop layout with proposed entries

```text
Statechart catalogue
[ Search workflows, patterns or failures                           ] [ Search ]

[ Industry ▾ ]  [ Pattern ▾ ]  [ Failure ▾ ]  [ Evidence ▾ ]     Clear filters

Workflow                    Industry         Key decision                    Reference
Account transfer            Payments         Debit reply missing             Blood + tests
Partial refund              Payments         Concurrent refund requests      Blood + tests
Backorder allocation        Retail           Partial stock delivery          Blood + tests
Carrier handover            Retail           Missing collection receipt      Blood + tests
Approval revision           Documents        Stale reviewer decision         Blood + tests
```

- On entry, show the total, browse links by industry and pattern, and an alphabetical list. With a query, sort by relevance. Default to 25 rows with previous and next links. Include match counts on the filter options. Keep the result row to one or two lines. Link the title directly to the entry.
- On phones, put the decision under the title, fold filters into native disclosure controls and keep search and the result count visible. Preserve the query, filters, page and return position when opening an example and coming back. Every search should be shareable by URL.
- Start an entry with the business decision, applicability and recovery rule. Follow with a small static statechart and text transition table, then scenarios, implementation, tests and related examples. Use native disclosures for long supporting material. Make Markdown, JSON and the CLI command easy to find. Keep the no-script reading path complete.
- Make the catalogue directly reachable from the developer documentation and the top of the statecharts page. An engineer should never have to run a demo or scroll through one to reach the index.

## What counts

| Record | Question answered | Example |
| --- | --- | --- |
| Pattern | Which coordination technique fits, and when does it fail? | Reconcile an uncertain external effect |
| Workflow | Which business decision changes state and which service owns it? | Transfer funds between accounts through clearing |
| Scenario | What happens under one particular sequence of events? | Debit committed, reply lost, credit never started |
| Implementation | Which code can I run and adapt? | The payment machine, its driver, simulated ledger and tests |
| System guide | How do multiple owners exchange messages and recover independently? | Sales channel, inventory, payments, carrier and order journal |

Only workflows count towards 2,000. Give a workflow its own ID when the business contract changes. Require a distinct invariant, decision, owner boundary or recovery rule and a trace demonstrating the difference. A renamed actor, translated chart, different retry delay, storage backend, failure injection or output format stays under the same ID. A pattern may support many workflows. A workflow may use several patterns.

For example, changing carriers is usually a variant. Cancelling a label before collection and intercepting a parcel after custody transfers require different evidence and actions. Where those actions form one lifecycle, keep them in one chart and link its scenarios.

## The first reference

**Proposed ID** `payments.account-transfer`

**Search terms** lost debit response, transfer duplicated, uncertain payment, worker crash, idempotency, reconciliation, saga

**Use when** a ledger can provide authoritative evidence about a particular external attempt.

**Look elsewhere when** the entire transfer fits one local transaction. If the provider cannot establish the outcome, keep the case open for investigation.

Use [PaymentSagaMachine](../../../sim-core/flows.blood), the [simulation tests](../../../sim-core/sim_flows_tests.blood) and [intent reconciliation](../../../workflow/store.blood) as source material. The following is an excerpt of the intended presentation. Keep the business phase and the activity status visible separately.

| Observation | Business phase | Activity or worker decision | Evidence to check |
| --- | --- | --- | --- |
| Valid submission | Pending → Debiting | Commit one DebitSource intent before dispatch | Transfer identity, distinct accounts and positive amount |
| Debit committed, worker dies | Debiting | On lease recovery, InFlight → UnknownOutcome. Emit no replacement debit | Original intent key and the ledger receipt |
| Ledger confirms the debit | Debiting → Crediting after DebitSucceeded | Explicitly reconcile as ConfirmedSucceeded with the original output. Process the resulting signal once | Matching reference, account, amount and operation |
| Credit worker dies before submission | Crediting | Hold the uncertain credit until explicitly reconciled | Authoritative evidence that it never ran and cannot still commit |
| Credit confirmed unexecuted | Crediting | ConfirmedNotExecuted returns the same intent to Pending. Preserve attempt fencing | Same key, no additional debit |
| Clearing confirms settlement | Clearing → Settled | Consume the matching settlement event once | Transfer reference, conserved balances, no duplicate execution |
| Evidence unavailable or contradictory | Current phase retained | Keep UnknownOutcome and escalate investigation | A timeout or a missing record on a lagging replica is insufficient |

Keep separate branches for confirmed failure, clearing rejection, compensation in reverse order and failed compensation. `ConfirmedFailed` marks the intent failed. An operator replay of a dead letter is a separate operation. Neither a deadline nor a second worker authorises reissuing an uncertain effect.

The existing simulation uses a synthetic truth store. A real provider adapter must define lookup consistency, key retention, late completion and conflicting receipts. State those assumptions beside the example. The machine alone cannot establish external truth.

**First regression to reproduce** from the checkout, after fetching locked dependencies

```sh
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test sim-core/sim_flows_tests.blood -k "payment saga e2e"
```

The existing test uses accounts 4 and 5, an amount of 2,000 and two different crash points. Its final assertions include balances of 98,000 and 102,000, zero pending clearing and zero double executions. Add separate regressions for inconclusive evidence, stale completion and a duplicate signal. Report only checks actually run for the published revision.

## First twelve workflows

Group the pilot into four areas so readers can compare neighbouring decisions. The first four rows have direct starting points in the shared simulation. The others need dedicated modelling and tests.

| Proposed stable ID | Decision or fault to demonstrate | What must remain true |
| --- | --- | --- |
| payments.account-transfer | Debit reply lost and credit never submitted | No second debit and balances conserved |
| retail.order-fulfilment | Shipping refused after authorisation | Void the authorisation before releasing the reservation under this policy |
| documents.review-and-index | Low confidence, human approval and restart | Index the approved version only |
| data.partitioned-import | One child fails after siblings finish | A child counts once and the parent waits for the declared completion rule |
| payments.partial-refund | Two workers refund the same capture | Committed and reserved refunds together stay within the refundable balance |
| payments.payout-reconciliation | Statement arrives before a provider webhook | Match one settlement to one payout and isolate ambiguous matches |
| retail.backorder-allocation | Two orders compete for a partial delivery | Allocations cannot exceed received stock |
| retail.carrier-handover | Collection succeeds and the tracking reply is lost | Check custody before creating another shipment |
| documents.approval-revision | A new version arrives during review | A stale approval cannot release the new version |
| documents.publication-withdrawal | A withdrawal overtakes a queued publication | An older command cannot republish the withdrawn version |
| data.incremental-sync | Consumer restarts between writing output and acknowledging input | Advance the checkpoint only over durably applied records |
| data.projection-rebuild | Live changes race a snapshot rebuild | Cut over only after the replacement reaches the agreed watermark |

Pilot pattern pages should cover deterministic transitions, deduplicated intake, intent before dispatch, explicit reconciliation, compensating sagas, durable signals and outboxes, timer races, human review, fan-out and convergence, optimistic concurrency, fenced worker leases and ordered consumption. Each page includes a counterexample, the assumptions that make it safe and links to contrasting workflows.

## Industry coverage

Build the backlog from backend operations and failure reports. Each row gives starting examples for a proposed industry collection. Do not assign a fixed quota to every sector. Prioritise depth where Flatline has working code or where adjacent decisions are easy to confuse.

| Industry | Example workflows | Distributed systems question |
| --- | --- | --- |
| Payments | Account transfer, partial refund, payout reconciliation | Which receipt settles the original intent? |
| Banking | Account closure, debit holds, statement cut-off | What if a pending posting arrives during closure? |
| Capital markets | Order amendment, allocation, settlement matching | How do late fills interact with cancellation? |
| Insurance | Claim intake, assessment handoff, benefit disbursement | Which amended assessment authorises a payment? |
| Retail | Backorders, fulfilment, split returns | Who owns the last unit? |
| Marketplaces | Seller onboarding, split settlement, returns | How does a refund affect an unsettled seller balance? |
| Freight and logistics | Carrier handover, rerouting, proof of delivery | Who has custody when two depots disagree? |
| Manufacturing | Bill of materials release, lot allocation, rework | Can an old work order consume a superseded component? |
| Automotive | Parts fitment review, warranty returns, dealer replenishment | How are duplicate claims against one serial handled? |
| Wholesale and distribution | Purchase order revision, stock transfer, invoice matching | How do short receipts affect goods in transit? |
| Telecommunications | Number porting, plan migration, circuit provisioning | Which provider owns a partially completed transfer? |
| Critical communications | Message acknowledgement, fallback routing, incident handover | Does the receipt prove acceptance or delivery? |
| Energy | Meter reading correction, billing runs, tariff migration | Which meter version informed a posted bill? |
| Water utilities | Meter replacement, service tickets, usage adjustment | How are late readings attributed across a changeover? |
| Healthcare administration | Appointment capacity, referral handoff, records transfer | How is an obsolete booking prevented from reclaiming a slot? |
| Legal services | Document review, bundle assembly, publication withdrawal | Which exact document revision was approved? |
| Public administration | Case allocation, permit amendments, appointment queues | Can two offices complete the same case? |
| Humanitarian logistics | Consignment allocation, offline receipt sync, depot transfer | How are conflicting offline receipts surfaced? |
| Travel | Seat holds, itinerary changes, cancellation | What happens when the hold expires during confirmation? |
| Hospitality | Room allotments, channel synchronisation, no-show processing | Which channel owns a provisional booking? |
| Cloud infrastructure | Resource provisioning, regional failover, tenant migration | How is the former writer fenced after failover? |
| Data platforms | Partitioned imports, incremental sync, projection rebuild | When can a consumer safely advance its checkpoint? |
| Software subscriptions | Metered usage, plan change, entitlement removal | Can an old webhook restore a revoked entitlement? |
| Payroll | Timesheet approval, pay runs, payroll corrections | How is a correction linked to the original run? |
| Construction | Purchase variations, inspection sign-off, staged invoicing | Which approved scope permits the next invoice? |

Start system guides with order fulfilment, a payments ledger and a document processing platform. Show each service's local statechart, journal, messages, acknowledgement semantics and recovery owner. Include a sequence trace where one service remains offline. A system guide cross-links its constituent workflows without adding to the workflow count. Treat domain policies as illustrative assumptions. Record primary sources and review dates for any real external contract. Never imply deployment, certification or regulatory approval.

## Authoring and publication

Use a small, versioned record format under `catalogue/`. Keep human explanations in Markdown and structured records in JSON. Keep executable Blood in its owning package. Store editorial text once and generate the public forms deterministically.

| Required fields | Content |
| --- | --- |
| Identity | Immutable ID, title, summary, schema version, entry revision, compatible Flatline and Blood versions, previous IDs |
| Discovery | Industry, business operation, failure symptoms, synonyms, patterns, adjacent examples and reasons to choose between them |
| Boundaries | Owner, upstream and downstream systems, source of truth, consistency and ordering assumptions, irreversible effects |
| Machine | Initial and terminal states, state data, event payloads, guards, accepted, ignored and rejected outcomes, emitted commands |
| Durability | Workflow identity, business dedupe key, activity key, queue, revision and attempt checks, timers, retry limits, signal correlation |
| Recovery | Failure point, evidence needed, authorised action, forbidden action, compensation, escalation and residual uncertainty |
| Validation | Named invariants, fixtures, expected transitions and effects, negative cases, implementation and test paths, revision and results |
| Adaptation | What must change for this domain, when the pattern is unsuitable, adapter responsibilities, unresolved assumptions |

For pure machines, explicitly mark irrelevant durability fields as inapplicable. For durable workflows, distinguish business state, intent status and external truth. Require at least one normal trace, a failure or adversarial trace and a duplicate or invalid input trace. Require an uncertain-outcome trace for external effects. A trace records expected commands and forbidden commands as well as the final state.

- Extract diagrams and traces from executable Blood where possible using the existing statechart renderers, `flatline.state.run_events` and scenario tests. Preserve ignored and rejected events alongside the graph. Validate documented edges against recorded behaviour. Do not infer complete coverage from one trace.
- For design-only workflows, generate the diagram and table from one transition list. Validate graph structure and trace continuity. Link the nearest runnable implementation and state the semantic differences. Never transfer its test or proof status to the design.
- Publish independent evidence fields for structure, scenario replay, Blood compilation, store integration, crash simulation and model checking. Include the tested scope, command, source revision and relevant bounds. Reserve “exhaustive” for an exhausted model with a proved verdict and meaningful state and edge checks. The [verification bridge](../../../state/verify_bridge.blood) projects away commands and drops rejected edges, so test both independently.
- Generate a compact search index, per-entry Markdown and JSON, Mermaid, code excerpts and a version manifest. Pin excerpts to source symbols and revisions. Make the release reproducible and reject drift. Keep generated output separate from editable sources.
- Ship an offline catalogue with the CLI release. Prototype embedding a compact index plus compressed records and source excerpts. Measure binary size, compile time, cold lookup and memory at 12, 250 and 2,000 records before settling on packaging. If necessary ship version-matched local data beside the binary in the same installer. Preserve offline lookup from any working directory and fail clearly on version mismatch.
- Build the web publication from the same manifest. The current Docker web stage copies only `web/`. Explicitly copy generated catalogue output into that stage. Keep catalogue data out of the simulation WASM and the runtime dependency graph for library users.

## Search behaviour

Use the same terms, filters and ranking rules on the website and in the CLI. Start with a deterministic, offline text index. Search titles, stable IDs, industry vocabulary, aliases, event and command names, guards, failure descriptions and Flatline API symbols. Index the fields separately so repeated safety boilerplate cannot dominate a specific business match.

| Query | Expected behaviour |
| --- | --- |
| `payments.account-transfer` | Exact ID first |
| `worker died after debit` | Account transfer with the lost reply scenario and reconciliation rule |
| `stock arrives twice` | Backorder allocation and the duplicate delivery guard |
| `out of order approval` | Approval revision with the stale approval trace |
| `fan out fan in` | Batch convergence pattern and partitioned import |
| `reconcile_intent` | Pattern and workflows that use this API, with affected activities named |
| `payment timeout` | Distinguish refusal before submission, unknown effect and delayed settlement |
| No matches under the chosen filters | Explain which filters are active and offer to clear them. Do not quietly drop constraints |

Normalise case, separators and common spelling variants. Curate synonyms per industry. Prefer exact phrases and matches across several specific terms. Use stable IDs to break ties. Combine different filter categories with AND and multiple selections within one category with OR. Show the matching decision or scenario in the result. Link directly to it where possible. Keep workflow, pattern and system guide counts separate.

Measure search on representative hardware with cold and warm caches at each milestone. Target a warm search under 100 ms at the 95th percentile for 2,000 workflows, measured separately from network and rendering. Record the actual size and startup time of the release. A scale test may use synthetic records in a private fixture. Exclude them from public counts, relevance evaluations and release output.

## Retrieval for coding agents

Support the sequence **search → inspect → retrieve source and tests → adapt → verify**. These commands and routes are proposals.

```sh
flatline --json catalogue search "worker died after debit" --limit 5
flatline catalogue show payments.account-transfer --format markdown
flatline --json catalogue show payments.account-transfer --include source,tests
flatline catalogue show payments.account-transfer --format mermaid
```

- Search summaries contain ID, match reason, title, applicability, evidence, version and stable links. Support filters for industry, pattern, failure, evidence and version. Return bounded results with a continuation cursor and deterministic ordering. Rank exact IDs and domain terms above generic safety text. Include synonyms such as fulfilment and fulfillment.
- Return one self-contained entry by default. Make full source and test fixtures opt-in. Include the relevant Flatline symbols, exact runnable test command, domain-specific assumptions and related examples. Mark illustrative code clearly. Never execute retrieved material during lookup.
- Route catalogue commands in [the CLI entry point](../../../ops/cli/main.blood) before resolving SQLite or PostgreSQL. Use the existing [command parser](../../../ops/cli/commands.blood). Test without a database and with invalid backend environment variables. Verify no files are created and no network access is needed.
- Keep JSON versioned and machine-readable with stable error codes. Distinguish an empty search from a missing ID, invalid filter or incompatible release. Retain stable IDs across title changes, with explicit redirects for replacements.
- Add a concise retrieval guide to [the existing llms.txt builder](../../../web/src/content/docs.ts). Link to a compact manifest, industry indexes, search and one worked example. Never load the complete corpus into an agent's default context.

| Proposed website path | Purpose |
| --- | --- |
| `/statecharts` | Retain the seven animated demonstrations and add a prominent catalogue entry point |
| `/statecharts/catalogue` | Searchable HTML directory with industry, pattern, failure and evidence filters in the URL |
| `/statecharts/catalogue/{id}` | Permanent page with the decision, diagram, accessible transition table, failure traces, Blood source, tests and CLI command |
| `/catalogue/v1/manifest.json` | Release, schema, supported filters and links to small industry indexes |
| `/catalogue/v1/search?q=...` | Bounded JSON search matching CLI results |
| `/catalogue/v1/{id}.md` and `.json` | Direct agent retrieval, with explicit source and test links |

Use Vessel HTML and GET forms so direct pages, search and navigation work without JavaScript. Use server-side pagination. Avoid placing thousands of records in a browser bundle. Preserve the existing zero initial JS budgets for both docs patterns. Benchmark prerendering at scale and use request-time HTML for large collections if necessary.

## Implementation sequence and release criteria

1. **One end-to-end example.** Author the transfer record and a reconciliation pattern. Extract its actual chart, source and test. Build offline CLI lookup and one website detail page. Verify that the same ID, revision, decisions, fixtures and source links appear in both. Test an unknown ID, missing evidence and a query that should return no results.
2. **Twelve-workflow pilot.** Publish the table above with executable Blood examples and tests. Include the pilot pattern pages, offline lookup, HTML directory, JSON and Markdown, and discovery from the docs. Add a deliberately unsafe retry example as a negative test fixture that must fail validation. Keep it out of search results.
3. **First 100 workflows.** Expand into at least ten sectors, prioritising manufacturing, distribution, logistics, telecoms, infrastructure and administrative workflows. Publish the three system guides. Review duplicate candidates, search misses and unsafe adaptations before expanding again.
4. **250 then 1,000 workflows.** Publish in reviewable batches grouped by business capability. Expand industry coverage, measure lookup and build costs, test upgrades against previously published IDs and maintain visible coverage gaps. Evaluate whether search needs anything beyond the lexical index using actual missed queries.
5. **2,000 and beyond.** Reach the proposed coverage and runnable-reference targets. Every design entry must point to a tested implementation with stated limitations. Revalidate affected entries on Flatline or Blood changes. Withdraw stale evidence when it cannot be reproduced.

### Acceptance tests

- **Corpus quality.** Reject duplicate IDs, broken references, unreachable claimed paths, dangling transitions, missing guard outcomes, unexplained terminal effects and traces that contradict the chart. Compare normalised transition structures and command sequences to find relabelled copies for review.
- **Safety.** Exercise duplicate input, reordered signals, worker loss, ambiguous outcomes, stale attempts, conflicting revisions, timer races and failed compensation where applicable. Check counts and identities of side effects. Mutate a guard, remove a fence and insert a blind retry to ensure the corresponding tests fail.
- **CLI and portal.** Run parity fixtures over every published ID, filter and error class. Test from a clean install offline, with no store. Check production HTML, direct Markdown and JSON, escaped inputs, 404s, keyboard navigation, phone widths and the existing portal budgets.
- **Retrieval.** Maintain a held-out set of at least 60 questions using business language, ambiguous symptoms and near misses. Proposed pilot threshold of 90% with a relevant answer in the first three results. Report misses by industry. Require all safety-critical questions to retrieve the applicable constraint or explicitly report no supported match.
- **Agent usefulness.** Give an agent a clean checkout and an unfamiliar requirement. Compare its result with and without the catalogue on the same tasks. Record relevant example selected, source retrieved, first build success, tests passed, failure cases missed and context consumed. Include new cases such as a partial refund racing another request or an old approval arriving after a revision. A generated implementation that silently retries an uncertain effect fails regardless of its overall score.

The first release decision is whether the pilot improves actual implementations. Use that evidence to refine the format before scaling authoring. Defer automated project generation, a separate agent service and semantic search infrastructure until the pilot demonstrates a specific gap.
