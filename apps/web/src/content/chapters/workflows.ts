import type { DocPage } from "../model.ts";
import { shell, test } from "../model.ts";

export const workflows: DocPage = {
  slug: "workflows",
  title: "Workflows in the simulator",
  shortTitle: "Simulation",
  summary:
    "Transfers, orders, document reviews and batch jobs compete for workers. The simulator tracks money, stock and unfinished work as workers fail and recover.",
  sections: [
    {
      id: "families",
      heading: "Four workflows share one system",
      code: shell("Print the native statecharts as JSON", "blood --frozen run flatline.sim.main -- statecharts --json"),
      paragraphs: [
        "The simulated world starts with 800,000 units across eight bank accounts and 40 items in each of six product lines. Transfers move money between accounts. Orders reserve stock and release it if a later step fails.",
      ],
      table: {
        caption: "Queues and recovery rules for each workflow",
        columns: ["Workflow type", "Queue", "How it works", "What to check"],
        rows: [
          [
            "sim.payment.saga",
            "sim.payments",
            "Double-entry transfer saga + clearing webhook / SLA timer",
            "Money conservation (available + pending_clearing = 800,000)",
          ],
          [
            "sim.order.fulfillment",
            "sim.orders",
            "Inventory reserve -> card auth -> ship with LIFO compensation",
            "SKU conservation (available + reserved + shipped = 240)",
          ],
          [
            "sim.doc.pipeline",
            "sim.docs",
            "Confidence-routed OCR + human review webhook / SLA timeout",
            "Escalated/rejected paths never corrupt indexed document counts",
          ],
          [
            "sim.batch.etl",
            "sim.batch.parent / sim.batch.child",
            "Fan-out/fan-in BatchBarrier converging child outcomes",
            "Parent transitions once after all expected child intents report",
          ],
        ],
      },
    },
    {
      id: "oracles",
      guarantee: {
        given: "The combined SimFs simulation for seeds 0 through 4.",
        required: "seeds_run = 5, all_drained = true, disk_crashes_survived > 0, total_double_executions = 0 and total_violations = 0. Retain the seed and replay_command on failure.",
        forbidden: "A duplicate external effect or an invariant violation in these simulations.",
        excludes: "Production uptime, real disk failure rates, load capacity and recovery deadlines.",
      },
      heading: "What the simulator checks",
      diagram: { caption: "One simulated disk interruption", paths: [["SQLite write", "Simulated cut", "Reopen image", "Check invariants"]] },
      code: shell("Run five seeds on simulated storage", `blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:5 --store simfs --json`),
      callout: { tone: "info", title: "How an agent interprets the simulation.", body: "The agent checks that every workload finishes, at least one simulated power cut occurs and no external effect happens twice. The [recorded results](/evidence/storage.txt) describe that workload only." },
      paragraphs: [
        "After each step or injected fault, the simulator checks for unexpected changes in the accounts, inventory and workflow records. At the end of a batch run, it also checks for unfinished work.",
      ],
      bullets: [
        "no_double_execution: ExternalWorld records idempotency keys and increments double_executions on any duplicate non-idempotent side effect (must stay 0).",
        "money_conserved: Sum across all 8 accounts plus clearing escrow remains exactly 800,000.",
        "inventory_conserved: Sum of available + reserved + shipped across all 6 SKUs remains exactly 240.",
        "unknown_outcome_soundness: Crashed in-flight activities enter UnknownOutcome and never silently retry.",
        "store_invariants: Monotonic attempt fencing and matching expected_revision across all envelopes.",
        "liveness_drained: In headless batch runs (flatline-sim run), all workflows converge to terminal states once fault storms subside.",
      ],
    },
    {
      id: "scenarios",
      heading: "Simulation scenarios",
      examples: [test("Check compensation, settlement and timers", "packages/patterns/tests/e2e/financial_reconcile_tests.blood"),
        test("Run the simulator’s invariant tests", "packages/sim-core/tests/sim_oracle_tests.blood")],
      paragraphs: [
        "Run a [private WebAssembly session](/docs/api-reference#session) or pass the scenario’s numeric ID to sim_create. The presets use the same settings as flatline.sim.core.Config.for_scenario(scenario, seed).",
      ],
      bullets: [
        "Normal load (ID 0) runs steady traffic with no injected crashes and a 5% chance of duplicate webhooks.",
        "Lost replies (ID 1) sets an 18% chance of a worker crash after an external action. Flatline holds uncertain results in UnknownOutcome until a check resolves them.",
        "Mixed faults (ID 2) combines queue pauses with a 25% chance of duplicate submissions or webhooks and a 20% chance of transient failure.",
        "Power failure (ID 3) interrupts active workers every 20 ticks to simulate a power cut.",
        "Sandbox (ID 4) has no background traffic. Start individual workflows and introduce faults one step at a time.",
      ],
    },
  ],
};
