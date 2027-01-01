# Flatline developer handbook

Flatline 0.1.1 uses Blood 0.0.28. Begin with one failure a user would notice. If a publishing tool accepts a report but the reply disappears, what stops another worker from publishing it again?

For a failure to test, browse the [open workflow engine issues](workflow-engine-issues.md). Each report links to its upstream tracker and suggests a Flatline regression. The [core reliability plan](core-reliability.md) records implementation status and evidence, and [docs/direction.md](direction.md) summarises current engine hardening and open work toward `1.0.0` (see the [documentation index](README.md)).

## Install the Flatline CLI

```sh
curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh
```

On macOS and Linux, this installs the signed CLI in `~/.local/bin` without sudo. Run `flatline setup` when you want to connect Codex and the free catalogue.

See [agent setup](agents.md) for prerequisites and hook review.

## Reproduce the failure locally

From the checkout root, follow [the repository setup](../AGENTS.md#workspace-commands) to install the pinned toolchain and fetch the locked dependencies. Run `BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/workflow/tests/handbook_tests.blood`. Both cases should execute and pass.

1. Read the [machine and its two tests](../packages/workflow/tests/handbook_tests.blood). Two approvals produce one command. A lost acknowledgement parks that command. The second worker cannot claim it.
2. Ask a coding agent to trace the receipt from `reconcile_intent` through to the final state. Have it identify the trusted input, the assertion that would catch a second claim and the evidence a real provider would have to supply.
3. Compare the example with [the lease-expiry tests](../packages/workflow/tests/intent_recovery_tests.blood) and [the runner](../packages/runner/tests/runtime_e2e_tests.blood). A deployment also needs authenticated approval, durable storage, isolation between queues and a recovery drill with external probes.

The tool, approval and receipt are synthetic. Leave an uncertain effect parked until an authorised person or system can verify the original request. A coding assignment grants no permission to replay or reconcile live work.

## Read with a browser or an agent

Follow the [Vessel guide](vessel.md) to serve the site locally. These links assume port 3000.

**Start with [the missing parcel](http://127.0.0.1:3000/docs/catalogue).** Follow [the order system](http://127.0.0.1:3000/statecharts/catalogue/retail.order-system) into dispatch. Ask the agent why a valid scan of parcel 63 cannot close parcel 64. The [scenario brief](http://127.0.0.1:3000/catalogue/v1/retail.parcel-dispatch.brief.json?scenario=Missing%20scan) includes the guard and expected effect. Look for the two rejected scans in [the Blood fixture](../apps/demo/tests/stacks/fulfilment_stack_tests.blood).

| Task | Start here |
| --- | --- |
| Start from a business rule | [Give an agent a task](http://127.0.0.1:3000/docs#assignment), [download a system bundle](http://127.0.0.1:3000/catalogue/v1/retail.order-system.bundle.json) and [run the decision tests](http://127.0.0.1:3000/docs#test) |
| Learn how to read and challenge a decision | [State Academy](http://127.0.0.1:3000/academy), [origins](http://127.0.0.1:3000/academy/history) and [lesson index for agents](http://127.0.0.1:3000/markdown/academy) |
| Observe a charge that needs human review | [Payment recovery](http://127.0.0.1:3000/docs/payment-recovery) and [local setup](http://127.0.0.1:3000/docs/quickstart) |
| Scope an agent task and inspect the evidence | [Coding agents](http://127.0.0.1:3000/docs/agents) and [verification](http://127.0.0.1:3000/docs/verification) |
| Build a machine and execute its commands | [State machines](http://127.0.0.1:3000/docs/state-machines), [durable workflows](http://127.0.0.1:3000/docs/durable-workflows) and [agent tools](http://127.0.0.1:3000/docs/agent-tools) |
| Find a pattern or review its failure cases | [Cookbook](http://127.0.0.1:3000/docs/cookbook), [human review](http://127.0.0.1:3000/docs/ai-review) and [catalogue](http://127.0.0.1:3000/statecharts/catalogue) |
| Select a backend and rehearse recovery | [Storage](http://127.0.0.1:3000/docs/storage) and [uptime and recovery](http://127.0.0.1:3000/docs/operations) |
| Look up a symbol or protocol | [API reference](http://127.0.0.1:3000/docs/api-reference) and [search](http://127.0.0.1:3000/search?q=reconcile_intent) |

Agents can start at [/llms.txt](http://127.0.0.1:3000/llms.txt) or the [JSON section index](http://127.0.0.1:3000/docs.json) and request a single page such as [/markdown/docs/agent-tools](http://127.0.0.1:3000/markdown/docs/agent-tools). The [full handbook](http://127.0.0.1:3000/llms-full.txt) includes every package declaration. Resolve relative links against the same origin. For offline use, call [markdownFor](../apps/web/src/content/markdown.ts) with the HTML path. The [agent guide source](../apps/web/src/content/docs.ts) includes the Node command.

## Step through a failure

Open [the transfer walkthrough](http://127.0.0.1:3000/replay/payments.account-transfer?scenario=Two%20crash%20points). Submit the transfer and lose the debit reply. The chart stays in Debiting. Read the highlighted handler and check what it records without issuing a command. Step back and choose a different outcome. Each choice preserves the events already displayed.

Select **Crash a worker** for a separate, seeded Blood WebAssembly run. Compare the interrupted activity at the crash, the reconciliation probe and the final tick. The [document example](http://127.0.0.1:3000/replay/documents.review-and-index) illustrates a crash before the effect. The simulator knows its complete execution history. Never treat an absent provider receipt as sufficient evidence of non-execution.

For a review, open **Agent brief** and copy the checkpoint. A [step-specific JSON brief](http://127.0.0.1:3000/catalogue/v1/retail.parcel-dispatch.brief.json?scenario=Missing%20scan&step=3) carries the current state and the full expected scenario separately. Step zero is the initial state. Use the scenario name and the number of events applied to reproduce a catalogue checkpoint. For a WASM run, use the seed, target workflow and tick in the copied brief.

## Edit a failure rule

Open [the retry editor](http://127.0.0.1:3000/lab/resilience.backoff?scenario=Unknown%20outcome). Choose **What if a timer fires?**. The machine stays in `Investigating`. Select **The bank’s reply gets lost** again and choose **Edit & test**. Change the target of `Uncertain` to `Waiting`. Choose **Run & verify**, return to the diagram and try the timer again. The timer now brings the machine back to `Attempt` without a receipt. The first mismatch identifies the rule that allowed it. Restore the source, rerun and check that the extra path disappears.

From the repository root, reproduce that check with the same Blood 0.0.28 toolchain, wasm32 Clang, wasm-ld and Bun 1.5+ as the web build. Save edits in the temporary file.

```sh
draft="$(mktemp -d)/policy.blood"
bun apps/web/scripts/tools/lab.mjs resilience.backoff --source > "$draft"
bun apps/web/scripts/tools/lab.mjs resilience.backoff "$draft" Uncertain Wake
```

The [local runner](../apps/web/scripts/tools/lab.mjs) emits JSON. Exit 0 means every state/event pair and named trace matched. Exit 1 means at least one difference, including a newly accepted event. Exit 2 means the check could not run. The browser's agent brief includes the source, current trace and result. A new edit clears the previous result.

The editor models a catalogue entry as a pure Blood decision function with fixed states and events. Match one event and source state per line. Return `.Some(.State)` for a transition or `.None` to leave it undefined. A defined self-loop differs from an undefined pair. Event names can denote specific evidence supplied by a fixture. These exercises assume the guards and omit command execution, provider calls and persistence. Use **Source walkthrough** and the cited native tests to check the actual implementation. **Full file** switches to file-relative lines. **Expand code** keeps the step controls with the source.

## Maintain examples and reference pages

Edit [the shared content](../apps/web/src/content/) once for HTML, Markdown, search and the agent index. Keep a stable slug and section IDs. Describe the observable result, failure branch, required capabilities and any assumptions that the test supplies. Give diagrams a text path for narrow screens and machine readers.

To connect a section to the [statechart catalogue](catalogue.md), add its section key, catalogue ID, scenario name and reader question to [the lesson list](../apps/web/src/catalogue/brief.ts). Both directions of the link and the section’s `cases` in `/docs.json` use this list. The [worked guide](../apps/web/src/content/catalogue.ts) reads transitions and extracts Blood assertions from the same records. If a catalogue name changes, update the link and review the actual guard before changing the prose.

- For Blood, add or extend an executable test in the owning package. Use a source excerpt and a focused test command. Keep declarations, excerpts and natural-language assignments distinct. A partial block needs its surrounding file.
- Run `bun run docs:generate` in `apps/web/` after changing public declarations, simulator handlers, related design tests or the publication example. Review the [generated output](../apps/web/src/content/generated.ts) with the source diff. The runtime image also packages the named source files for the full-file viewer.
- Run `bun run test:docs` in `apps/web/`. It checks the compiler version, regenerates the public reference in memory and executes distinct focused Blood tests and queries from the guides and catalogue. Empty selections, failures, skips and refusals fail the check.
- After building the WASM, run `bun run test:flows`. The [walkthrough checks](../apps/web/scripts/tests/portal/replay.test.mjs) compare source extracts, scenario branches, agent checkpoints and observed effects for all four worker crashes.
- In `apps/web/`, run `bun run test:lab` for editor input checks, mutations and compiled handbook models. Run `bun scripts/tools/check-lab.mjs --all` for the complete catalogue. Each distinct Blood module is built once and tested against all charts that use it.
- After the WASM and Vessel builds, run `bun run test:portal`. It checks direct navigation, internal handbook links, rendered code, source excerpts, machine-readable editions, WASM exports and the proxy allowlist.
- For a new shell example, add a corresponding check in [the runtime suite](../apps/web/scripts/tests/catalogue/test-docs-runtime.mjs). From `apps/web/` run `bun run test:docs-runtime -- "$BIN_DIR"` with the absolute directory containing the `flatline`, `flatline-demo`, `flatline-sim` and `flatline-erp` binaries built as in [CI](../.github/workflows/ci.yml). It uses disposable loopback services. CI handles dependency installation, compilation and the complete native and VM suites separately.

The runtime suite also executes the [CLI and API examples](../apps/web/src/content/consoleExamples.ts) against the local hub. It substitutes ephemeral ports, submits a synthetic payment, reads the resulting workflow and runs the TypeScript lookup with the portal as its base URL. The performance page’s benchmark runs in CI without comparing timings across machines.

Live PostgreSQL has a separate CI job. Its tests require a disposable database and can take longer through a VM. If a case times out, inspect connectivity and database logs before repeating it with a larger `BLOOD_TEST_TIMEOUT_MS`. Report that setting with the results. Deployment procedures, historical measurements and proposed designs each need their own evidence.
