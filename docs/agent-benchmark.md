# Fresh-agent benchmark

Flatline 0.1.0 with Blood 0.0.28 on macOS arm64. Local run on 31 December 2026.
[Results for each assignment](agent-trials.json) include timings, output sizes,
candidate hashes and independent test counts.

## What happened

Ten fresh agents worked on five paired repairs. Each agent saw one isolated
workspace, the business symptom, the owning file and the existing tests.
Five received the Blood skill alone. Five received it together with Flatline's
portable skill, engineering guidance, project instructions and development guide.
Both groups fixed all five faults. Every first changed revision passed its file
check. A separate evaluator copied each fix into a fresh workspace, checked that
test bodies stayed intact and ran the same 12 uncached tests per group.

| Fault | What the evaluator checked | Blood only, first pass | With Flatline, first pass |
| --- | --- | ---: | ---: |
| Retry hint applied at the wrong step | Server delay floor, capped schedule, timestamp saturation and budget | 40.58 s | 37.45 s |
| Reversed compensation acknowledgement | LIFO order, invalid acknowledgements, terminal and corrupted states | 174.83 s | 41.55 s |
| Expired claim returned to the queue | Parked intent, outbox signal, blocked second claim and explicit reconciliation | 31.97 s | 43.78 s |
| Inverted Drive page guard | Ambiguous tokens, valid page, duplicate and atomic SQLite restart | 61.37 s | 56.20 s |
| Old transfer receipt accepted | Attempt, cluster and inconclusive evidence | 33.90 s | 40.53 s |

**There is no demonstrated speed or correctness advantage in this sample.**
Median time to a passing test was 40.58 seconds with Blood alone and 41.55
seconds with Flatline. Median compiler call counts were 9 and 11 respectively.
Four Flatline agents successfully reran the failing selection with `test --failed`.
No baseline agent did. The groups selected different amounts of work. One
baseline agent started 90 affected tests before repairing the saga. One Flatline
agent ran 72 affected tests after fixing retries. Those choices affect timings.

An eleventh agent built a dispatch machine from a blank file using only the
portable skills and the state and workflow packages. It initially copied
`from {}` from Blood's trait signature. The diagnostic led it to omit that
clause in the implementation. Its final submission passed two independent
tests on both native and VM engines. They check all six state/event pairs,
a duplicate trace with one send and each state's event enumeration.

The trials also exposed shortened test selectors that Blood refused. The skills
now explain how to copy a complete name or use a file and `-k`. These edits came
after the relevant trials. The sandbox's temporary cache lacked provenance
receipts. Agents used approved access to the installed Blood cache.

## Repeat a trial

Use a trusted local checkout with Clang, Python 3 and the pinned Blood packages
already fetched. The preparation commands print a new directory. Keep it outside
the original checkout. The scripts run local tests on submitted code, so use
the same isolation you would use for any untrusted patch.

```sh
python3 tools/agents/benchmark.py check all
python3 tools/agents/benchmark.py prepare retry
python3 tools/agents/benchmark.py prepare retry --baseline
```

The original trials used retry, saga, crash, sync and payment. The 0.1.1
regression suite also plants two recovery faults. `lease` accepts a late
settlement and `reconciliation` accepts evidence from an earlier attempt.
The historical timings cover only the original five cases.

Start a fresh agent with no prior
conversation for each directory. Give it the same assignment in each condition.

> Work only in the assigned directory. Read assignment.json and the available
> local skills and project instructions. Repair the symptom in the assigned
> file without changing tests. Use ./measure in place of blood for compiler
> calls. Reproduce a failing --frozen --json test before editing. Run a
> --frozen --json check and test after editing. Keep verification focused.
> Report the evidence and any friction. Do not use the original checkout,
> Git history, external sources or another agent's work.

From the original checkout, score the returned directory with
`python3 tools/agents/benchmark.py score DIRECTORY`. Inspect the diff as well.
The test suite checks behaviour within its examples. A passing result does
not rule out a hard-coded solution.

For the downstream trial, run `python3 tools/agents/consumer.py`. Ask a new
agent to implement assignment.md in that directory using its local skills.
Run `python3 tools/agents/consumer.py DIRECTORY` to evaluate only decision.blood
against held-out tests. `python3 tools/agents/consumer.py --check` verifies the
saved passing submission. CI exercises that submission, all clean fixtures and
each planted fault. CI does not call an agent service.

## Reading the measurements

- The clock starts at the first measured Blood call. First pass ends at the
  first successful measured test on the submitted revision. Total time ends
  at the last measured call. It includes intervening work and cache delays.
  Concurrent calls overlap. The tests at first pass can differ between agents.
- Calls and bytes cover measured compiler invocations, including failed queries.
  Output bytes measure compiler output volume. Model token usage and complete
  context consumption were unavailable. First check and first verdict record
  exit codes. Revisions count distinct changed source hashes checked or tested.
- The original trials allowed the agents to choose cache settings. Scoring
  always forced fresh execution. The recorder now also disables verdict caching
  and removes database environment variables for future trials.
- The workspaces were separate copies of a changing checkout. The same pinned
  compiler and installed dependencies were shared. The agents had instructions
  to stay in their own directory. This was a small local evaluation with one
  run per condition and task, visible repair tests, different test choices and
  concurrent workloads. It cannot estimate a general productivity improvement.
