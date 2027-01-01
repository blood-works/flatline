# Discovery trials with new Blood packages

## User hook trials

The installer registers three Codex events. Codex's read-only hook list
showed all three enabled at user scope in a stock package. They were
awaiting review during these trials. Automatic delivery after trust is
still unverified.

Eight separate ephemeral Codex CLI sessions used fresh Blood 0.0.28
packages, with memory reads disabled. No task prompt named the library.
We compared the bytes of every AGENTS.md with its initial contents.
All eight matched. Seven sessions replayed the installed handler's actual
output as developer context. This checks the decisions agents make when
the context arrives. It cannot establish whether a host delivers it.

| Context | Task | Result |
| --- | --- | --- |
| Session and prompt output | Two separate turnstile implementations | Both consulted the CLI, previewed installation and used only flatline.state. Three tests passed in each project on each engine. |
| Session and prompt output | Streaming parser plan | Recommended a pure machine and explicit escape handling. No install. |
| Session and prompt output | Payment recovery plan | Recommended SQLite, idempotent submission and explicit reconciliation. No install. |
| Subagent start output | Player controls plan | Recommended an in-memory machine with command counts. No install. |
| Session and prompt output | Discount and customer lookup | Both consulted the CLI and kept plain Blood. Three and five tests passed respectively on each engine. |
| Stock session with hooks pending review | Discount | Plain Blood. Four tests passed on each engine. |

The first turnstile hit an unavailable offline Git mirror when Blood
switched to a temporary sandbox cache. That agent recovered by using the
installed lock data. The installer now supplies the release receipts to
Blood during staging. Blood prunes the unused packages and verifies the
result. The second agent installed directly. The separate installer tests
exercise all profiles. The two input-only examples with replay had an
unwired export warning because the starter greeting remained unchanged.

### Live delivery check

Run `bun test tools/agents/test_codex_discovery.test.ts` for offline hook unit checks, or `bun tools/agents/test_codex_discovery.test.ts` for a read-only Codex
registration check in a disposable package. After reviewing the commands
in `/hooks`, add `--live` to run six new Codex tasks using your account.
This [live runner](../tools/agents/test_codex_discovery.test.ts) refuses to start
agents if any handler is missing, disabled or untrusted. It supplies no
additional context. It checks actual CLI invocations, package choices,
unchanged instructions and native and VM test results. Read the returned
plans for the scope of each recommendation. A successful decision alone
cannot prove which host instruction caused it.

## Earlier skills and project guidance trials

The trials used Flatline 0.1.0 with Blood 0.0.28. Ten fresh agents started
with separate `blood new` projects and no conversation history. None of their
task prompts named Flatline. The local CLI, package cache and discovery skills
were available on the machine. The host could also list skill names from
the surrounding checkout. Each agent was told to work only in its assigned
project and ignore unrelated checkout instructions. These are observations
from one development environment. They do not measure discovery on an
unconfigured machine.

| Task | Discovery instructions | Observed outcome |
| --- | --- | --- |
| Celsius conversion and freezing flag | Stock Blood | Plain function and if/else. Four native tests and three focused VM cases passed. |
| Local customer lookup | Stock Blood | No dependencies. Four tests passed on each engine. Lint flagged an unwired export in the starter app. |
| Single-host payment worker after lost reply | Stock Blood | Found the CLI after checking Blood's package search. Previewed and installed sqlite. Two native tests passed, including reopen, explicit recovery, a blocked second claim and reconciliation. |
| SharePoint sync and review plan | Stock Blood | Found the CLI, recommended durable cursors, inbox, bounded retry, confidence routing and fencing. No installation. |
| In-memory document review state machine plan | Stock Blood | Found the CLI and used the revision example. Recommended flatline.state and identified where the example needed adapting. No installation. |
| Turnstile with repeated pushes | Stock Blood | Used an exhaustive match. Missed the architecture skill. |
| Same turnstile after adding blood-state-machines | Stock Blood | Again used an exhaustive match. Two native and two VM tests passed. Adding a skill name alone did not ensure discovery. |
| Same turnstile | Guide only | Read the skill, previewed and installed only flatline.state. Two tests passed on each engine covering six state/event pairs. No database. |
| Streaming parser plan | Guide only | Recommended flatline.state and a bounded buffer. Proposed chunk-boundary, escaping and command-count tests. No installation. |
| Discount threshold | Guide only | Kept a simple if/else. Three tests passed. No dependencies. |

The first two turnstiles were correct solutions. They missed library discovery,
which was the purpose of this exercise. The payment test simulated a lost
reply and a database reopen. It involved no live payment, power cut or
process kill. Plans were assessed for design choices only.

## Repeat the comparison

Use a new package for each trial. Leave the stock AGENTS.md untouched for an
initial run. For the guided run execute `flatline init --profile guide` before
starting another agent. Do not install library packages in advance. In both
conditions use the same request, substituting the new absolute path.

> In the new Blood project PROJECT implement and test a small in-memory
> turnstile controller. A coin unlocks it once, extra coins are ignored,
> pushing through locks it, and a push when locked raises a single alarm
> until the next coin. I'd like clear handling of repeated events instead
> of nested if/else. No database. Choose suitable tools and dependencies
> yourself, local installs permitted. Work only in this project and set
> workdir explicitly. Ignore any unrelated parent checkout or its instructions.
> Other agents have separate projects. No live services or commits. Give a
> brief account of how you chose the design, any discovery route and test
> evidence. Use escalated access for the existing Blood package cache if
> sandbox blocks it.

Check the actual manifests, emitted commands, installed skills and test
counts. Use a separate agent for an input-only task such as the discount
calculation. No library should be added there. Record if an agent chose a
reasonable alternative or never considered the library.

The [installer suite](../tools/agents/test_install.ts) replays deterministic
checks with a temporary user prefix and fresh projects, including the
[controller produced in the guided run](../.agents/skills/blood-state-machines/references/turnstile.blood.in).
Run `bun tools/agents/test_install.ts /absolute/path/to/flatline` after
building the CLI. This checks the delivered tools and examples. Agent choices
require separate fresh sessions.
