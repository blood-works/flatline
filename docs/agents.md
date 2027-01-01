# Developing Flatline with Blood

Flatline 0.1.1 targets Blood 0.0.28. Check `blood --version` and fetch the
locked packages once with `blood pkg fetch`. Run queries from the checkout
root. Work in a disposable copy for deliberately broken examples.

## Install the Flatline CLI

```console
curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh
```

On macOS and Linux the installer uses curl, OpenSSL, tar and Bun to
verify the signed release and install it in `~/.local/bin`. It leaves existing
executables alone. Put that directory on PATH or use the full path shown.
Local recommendations work without an account. To connect the catalogue
and register Codex skills and hooks, run `flatline setup`.

For the [developer CLI built from this workspace](../apps/dev-cli/README.md), use
`flatline --json init --project apps/checkout --profile state --dry-run` to
preview a change to a specific Blood package. The target must be an explicit
workspace member. Libraries are copied from the release kit to the consuming
workspace’s `vendor/flatline/` directory. Its sibling packages keep their own
manifests and source files.

## Enable discovery in Codex

Open `/hooks` in a new Codex CLI session. Review the three commands ending
in `flatline hook` and trust them if satisfied.
[Codex requires review](https://developers.openai.com/codex/hooks/) before
new or changed commands run. Start a new session in the application directory.
A stock `blood new` project needs no extra files or instructions.

| Event | Context supplied |
| --- | --- |
| SessionStart | Check for a package or workspace in the current directory or its ancestors up to the Git root. Explain when to use a machine or workflow. |
| SubagentStart | Give delegated agents the same choices in a Blood working directory. |
| UserPromptSubmit | Remind the agent about relevant changes during a session. Recognise explicit Blood programming tasks before a project exists. |

The local handler checks filenames and matches
task vocabulary locally. It emits fixed guidance with the installed CLI path.
It never quotes the prompt back, logs it, executes project code, contacts a
service or installs dependencies. It does not check the contents of the
manifest. A session started outside the project needs an explicit Blood
programming request or a new session inside the package. The agent makes
the final design choice.

User hooks live in `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`).
Run `flatline mcp remove` to remove the matching Codex registration, hooks
and skill links. Account sign-out is separate. Use `flatline logout` to revoke
the CLI grant.

The portal offers [the installation manifest](../apps/web/public/flatline.json)
and `/llms.txt`. For maintenance of the original offline workspace and
operator CLI, the separate checkout installer is still available at
[tools/agents/install.ts](../tools/agents/install.ts). Use different prefixes
if both executables are required.

## Plan a decision or workflow

Start with the [flatline-architecture guide](../.agents/skills/flatline-architecture/SKILL.md).
Ask for a recommendation using a short description without credentials.
The rules match task vocabulary and explicit flags. Check assumptions and
clarify missing requirements before acting. No database connection is used.

```console
flatline --json recommend --in-memory "repeated pushes on a turnstile"
flatline --json recommend "calculate a discount with a simple if/else"
flatline --json recommend --durable "SharePoint sync, webhooks and human review"
flatline --json recommend --external-effects --concurrent "payment with lost reply"
```

| Situation | Smallest starting point | What to test |
| --- | --- | --- |
| Same answer for the same input | Ordinary Blood predicate, match or table | Boundary values |
| A push, click or byte has different effects in each mode | `state` with no host capabilities | Repeat events and count commands |
| Local retry of a safe operation | Blood pkg/schedule | Retry bound and deadline |
| Compensation, confidence routing or batch convergence | `patterns` | Wrong acknowledgement, threshold or duplicate result |
| Timers, signals and leases within one process | `workflow` with Store.Memory | Claims, expiry and stale completions |
| Recovery across restarts | `sqlite` for one host or `pg` for a shared database | Reopen, recover and reconcile lost replies |
| Bounded queues and worker maintenance | Add `runner` to the chosen workflow | Drain and lease loss |

For a [turnstile](../.agents/skills/blood-state-machines/references/turnstile.blood.in),
a push when locked emits one alarm. Another push stays quiet until a coin
arrives. A push while unlocked locks the gate. The previous event changes
the result. Keep this transition in memory with `Machine.step` and exercise
the whole sequence with `run_events`. A discount threshold needs only the
current amount. Storage is a separate decision.

Planners record the evidence scope, failure case and open questions.
Orchestrators use `flatline-patterns` to assign a transition owner, prerequisites,
business identity and acceptance test. Engineers use `flatline` and `blood`
for implementation. Reviewers use `flatline-review` to challenge capabilities,
check failure paths and verify actual execution. For `none`, `schedule` or
`clarify` the CLI returns no installation command. Never install during a
planning-only task. Never retry UnknownOutcome without explicit reconciliation.

## Install only the selected packages

Run from the application package or supply `--project PATH`. Review the
suggested `init` argument array, especially the capability changes.

```console
flatline --json init --profile state --dry-run
flatline --json init --profile state
blood --frozen --json show --docs flatline.state.Machine
```

Combine profiles with commas, for example `sqlite,runner,patterns`. The
installer stages a standalone package or explicit workspace members, adds
path dependencies under `vendor/flatline`, pins the compiler, resolves the
lock offline, runs a frozen check and executes a temporary decision test.
A preview leaves the project untouched. Application installs also add local
skills and preserve AGENTS.md. If the sandbox redirects Blood to an empty
cache, use the returned `blood_env` for subsequent Blood commands. It points
to the existing read-only package cache. Existing local skills take precedence. Review
those for drift. Changed vendored files and incompatible pins stop installation.
The setup test checks the public decision API. Exercise the selected store
and actual business rules separately. PostgreSQL requires a provider stack
and network capabilities. No database is provisioned.

Use `examples[].test_args` with Blood in the matching reference workspace
at `$FLATLINE_HOME` or `~/.local/share/flatline`. Private fixtures stay there.
Query the public APIs in your own workspace. See the [fresh-agent trials](agent-discovery.md).

## Start from a decision

Start with the [portable skill](../.agents/skills/flatline/SKILL.md). Keep repository-specific instructions in Flatline.

If a CLI binary is available, use `flatline --json catalogue search backoff`,
then `flatline --json catalogue show resilience.backoff`. For a business process,
start at a System and follow components through workflows to the smallest
machine. Check the evidence scope. If there is no CLI binary, inspect the
workspace directly with Blood. Start with the suspected namespace.

```sh
blood --json guide testing
blood --frozen --json map --sig 'flatline.workflow.*activity*'
blood --frozen --json show --docs flatline.workflow.reconcile_intent
blood --frozen --json show --callers flatline.workflow.reconcile_intent
blood --frozen --json test --list --skip-tag pg flatline.workflow.reconcile_intent
```

For an implementation, inspect the owning file and tests. Narrow big responses
before passing them into the agent's context. Use the exact qualified symbol.
A private test declaration may resolve with `show --sig` even when absent from
the public map. For traits use `show --callers --kind impls`. For derives
inspect `show --expanded`. Check the chosen tests before widening a search
with `--all-reaching`. Dynamic dispatch and integration boundaries deserve
explicit tests even when absent from the caller list.

## Follow a catalogue reference

Every JSON detail, scenario brief and bundle member carries `reference.compiler`.
The symbol is qualified for Blood. For a private fixture use the cited file
to inspect its implementation. For a public declaration use `show --docs`
to check types, needs and fails. Package and test capabilities are the manifest
ceilings. Check the function itself before granting an application any capability.

The following example runs the bounded retry fixture with the installed CLI
and compiler. It passes argument arrays directly and never evaluates shell text.

```js
import { execFileSync } from "node:child_process";
const query = (tool, args, extra = {}) => JSON.parse(execFileSync(tool, args, {
  encoding: "utf8", env: { ...process.env, ...extra }
}));
const record = query("flatline", ["--json", "catalogue", "show", "resilience.backoff"]);
const c = record.reference.compiler;
console.log(query("blood", c.inspect).text);
console.log(query("blood", c.callers).count);
const result = query("blood", c.test, c.env);
if (!result.ok || !result.executed || result.passed !== result.executed ||
    result.refused || result.skipped || result.cached) throw Error("Incomplete run");
console.log(result.passed);
```

Use the CLI built from the same trusted checkout. Rebuild the offline pack
with `bun apps/web/scripts/build/build-catalogue-cli.mjs` when references change.
Run `bun --cwd apps/web run test:agents` to check symbols, capabilities, skill
examples, command selection and a real catalogue-to-compiler handoff.
See the [fresh-agent trials](agent-benchmark.md) for the separate repair tests.

## Fail, repair and verify

Run the smallest reproducer first. Change the owning code. Preserve the failing
seed or assertion and the original business identity. For example, from the root

```sh
blood --frozen --json check packages/workflow/engine/lifecycle.blood
blood --frozen --json test packages/workflow/tests/handbook_tests.blood
blood --frozen --json test --skip-tag pg flatline.workflow.reconcile_intent
```

Inspect exit status and JSON together. A refused query or empty selection proves
nothing. Review diagnostics, refusals, exclusions, choices and observation.detail.
Use `blood --frozen --json test --failed` immediately after a failure, before
a different test run replaces the selection. For a positional selector, copy
the complete namespaced `choices[].name` from `test --list`. For a substring
use a test file and `-k`. For a VM test use
`blood --frozen test --trace --seed N 'FULL TEST NAME'` or
`blood --frozen test --trace --replay TOKEN` for a CLI-issued token.
Never shell-evaluate diagnostic strings. The compiler can prove linear use.
Only an explicit regression can establish that a lost reply stayed parked.

Use BLOOD_NO_VERDICT_CACHE=1 for fresh evidence. Record versions, selector,
engine, seed, elapsed time, executed, cached, failed, skipped and refused counts.
Run the wider [repository gates](../AGENTS.md#workspace-commands) before release.
