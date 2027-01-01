import type { DocPage } from "../model.ts";
import { shell } from "../model.ts";

export const quickstart: DocPage = {
  slug: "quickstart",
  title: "One checkout, two requests",
  shortTitle: "Bun and Blood",
  summary:
    "A customer taps Buy, the page stalls and they tap again. The checkout can send the order twice. The business still owes them one order. Here’s how an agent connects a Bun application to Flatline to make that happen.",
  sections: [
    {
      id: "bun",
      heading: "The checkout remembers the order number",
      paragraphs: [
        "Before the first request, the application gives this purchase a stable order ID. Both taps carry it. A new ID on every tap would make two requests look like two purchases.",
        "Bun can host the TypeScript checkout. In this example it sends JSON to the [Blood order service](/docs/payment-recovery#demo). Flatline uses the ID to find the existing workflow when the same order arrives again. The agent can test both sides of that HTTP boundary independently.",
      ],
      diagram: { caption: "One identity across the application", paths: [["Bun client", "POST /orders", "Blood handler", "Flatline workflow"]] },
      guarantee: {
        given: "A fresh synthetic order service and two sequential submissions of the same bun-42 payload.",
        required: "Both responses identify order:bun-42. The deduplicated flags are false then true.",
        forbidden: "A second workflow ID or a second response claiming a new order.",
        excludes: "Concurrent submissions, reuse with a different payload, real payments and persistence across restarts.",
      },
      code: { language: "js", label: "Bun · Two submissions of the same synthetic order", code: `const order = { order_id: "bun-42", customer_id: "local", amount_cents: 1250 };

async function submit() {
  const response = await fetch("http://127.0.0.1:8080/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(order),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Order request failed " + response.status);
  return response.json();
}

const first = await submit();
const repeat = await submit();
if (first.workflow_id !== "order:bun-42" || repeat.workflow_id !== first.workflow_id ||
    first.deduplicated !== false || repeat.deduplicated !== true) {
  throw new Error("Expected one order and one duplicate");
}
console.log(JSON.stringify([first, repeat]));` },
      callout: { tone: "info", title: "Where the guarantee ends.", body: "The demo uses one local store. A production application needs a trusted customer identity, an order key scoped to that customer and a policy for conflicting amounts. A real timeout leaves the outcome unresolved." },
    },
    {
      id: "deduplicate",
      heading: "What the customer sees",
      paragraphs: [
        "The second tap takes the customer back to the same order. In a separate [local example](/docs/payment-recovery#demo), the agent checks that both responses identify `order:agent-42`. The second response can show a later stage because work continued between taps.",
      ],
      diagram: { caption: "Two identical submissions", paths: [
        ["First request", "Create workflow", "order:agent-42"],
        ["Same order ID", "Return existing ID", "order:agent-42"],
      ] },
      examples: [
        shell("Send two identical local requests", `for n in 1 2; do
  curl -fsS http://127.0.0.1:8080/orders \\
    -H 'Content-Type: application/json' \\
    -d '{"order_id":"agent-42","customer_id":"local","amount_cents":1250}'
  echo
done`),
        shell("Inspect the resulting workflow", "curl -fsS http://127.0.0.1:8080/admin/v1/workflows/order%3Aagent-42"),
      ],
      callout: { tone: "info", title: "What did the test establish?", body: "A repeated submission returns the same workflow. A bank can still process a charge and lose the reply. [Payment recovery](/docs/payment-recovery#unknown) covers that separate risk." },
    },
    {
      id: "prerequisites",
      heading: "What the agent needs in its workspace",
      paragraphs: [
        "The [Blood 0.0.28 compiler](https://github.com/anomalyco/blood/releases/tag/v0.0.28), Clang 16 or newer and the locked packages let a coding agent reproduce the decision locally. Bun 1.5+ runs the HTTP client, repo verification scripts, and the Vessel React web portal.",
      ],
      bullets: [
        "A wasm32-capable Clang and wasm-ld for WebAssembly.",
        "Bun 1.5+ for the Vessel React web portal, catalogue scripts, and ABI smoke tests.",
        "Optional PostgreSQL 16 for multi-worker concurrency and @tag(\"pg\") verification.",
      ],
      code: {
        label: "Check the toolchain and first decision",
        language: "sh",
        code: `git clone https://github.com/blood-works/flatline.git
cd flatline
blood --version
clang --version
blood pkg fetch
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/state/state_tests.blood -k 'prevents duplicate start'`,
      },
    },
    {
      id: "build-wasm",
      heading: "How the agent reproduces a failure",
      paragraphs: [
        "The browser and native simulators share `flatline.sim.core`. The agent can replay a failure with synthetic inputs while the [Academy lesson](/academy/worker-crash) illustrates what happens to the order.",
      ],
      code: {
        label: "Compile flatline_sim.wasm and run ABI smoke suite",
        language: "sh",
        code: `bash apps/web/scripts/build/build-wasm.sh
bun apps/web/scripts/tests/portal/test-wasm-abi.mjs`,
      },
    },
    {
      id: "live-cluster",
      heading: "Two workers, one queue",
      paragraphs: [
        "Start two workers and a local producer against a disposable SQLite service. Have the agent [read a frame and inspect parked work](/docs/api-reference#http-proxy) to see which worker owns each activity. This setup discards its records at shutdown.",
      ],
      code: {
        label: "Run the SQLite cluster and the Vessel site",
        language: "sh",
        code: `# Terminal 1 runs the SQLite cluster
blood --frozen run flatline.sim.main -- serve --host 127.0.0.1 --sqlite :memory: --port 8081

# Terminal 2 connects the site to the cluster
cd apps/web
bun install --frozen-lockfile
bun run build
FLATLINE_BACKEND_URL="http://127.0.0.1:8081" bun run start -- --host 127.0.0.1 --port 3000`,
      },
      callout: {
        tone: "warn",
        title: "Local simulation only.",
        body: "Blood 0.0.28 is pre-alpha. Its cryptography and TLS bindings remain unaudited. Use an established proxy for production TLS termination.",
      },
    },
  ],
};
