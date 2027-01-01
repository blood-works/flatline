export const CLI_SNIPPET = `# Run the multi-service local mesh (in-memory SQLite + hub + 2 workers + producer)
blood --frozen run flatline.sim.main -- serve --host 127.0.0.1 --sqlite :memory: --port 8081

# In a second terminal, run deterministic VOPR power-cut stress simulation across 5 seeds
blood --frozen run flatline.sim.main -- run --profile combined --seeds 0:5 --store simfs --json

# Export all 4 @derive(verify.Statechart) Mermaid state machines
blood --frozen run flatline.sim.main -- statecharts --json`;

export const HTTP_SNIPPET = `# With the Vessel portal running on port 3000, submit a local demo event
curl -fsS -X POST http://127.0.0.1:3000/api/live/live/events \\
  -H 'content-type: application/json' \\
  -d '{"family":"payment","emitter_label":"quickstart"}'
echo

# Inspect live cluster stats, workers, and zero-double-exec oracle
curl -fsS http://127.0.0.1:3000/api/live/live/stats
echo

# Scrape real Prometheus 0.0.4 histograms and counters
curl -fsS http://127.0.0.1:3000/api/live/metrics | sed -n '1,20p'`;

export function inspectorExamples(workflowId: string) {
  const encodedId = encodeURIComponent(workflowId);
  const curlSnippet = `# Inspect the workflow on the local Vessel server
curl -fsS "http://127.0.0.1:3000/api/live/admin/v1/workflows/${encodedId}"
echo

# Check the provider record before deciding how to reconcile each intent
curl -fsS "http://127.0.0.1:3000/api/live/admin/v1/intents/unknown-outcomes?workflow_id=${encodedId}"`;

  const tsSnippet = `const res = await fetch(
  "/api/live/admin/v1/intents/unknown-outcomes?workflow_id=${encodedId}"
);
if (!res.ok) throw new Error("Intent lookup failed: " + res.status);

// Verify each outcome against the provider before explicit reconciliation.
const page: {
  items: Array<{ idempotency_key: string; attempt: number }>;
  truncated: boolean;
  next_cursor?: string;
} = await res.json();
console.table(page.items.map(({ idempotency_key, attempt }) => ({ idempotency_key, attempt })));
if (page.truncated) console.info("Continue with the same filters and cursor", page.next_cursor);`;

  return { curlSnippet, tsSnippet };
}
