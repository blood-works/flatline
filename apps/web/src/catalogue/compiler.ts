import type { Workflow } from "./types.ts";

// Manifest ceilings for the fixture package, not grants requested by a decision.
// test-agent-contracts compares both arrays with the owning package.blood.
const owners = new Map([
  ["apps/demo", { namespace: "flatline.example.demo",
    caps: ["Clock", "Env", "Fs", "Net", "Process", "Random", "Scheduler", "Stdio"],
    testCaps: ["Clock", "Env", "Fs", "Random", "Scheduler", "Stdio"] }],
  ["packages/patterns", { namespace: "flatline.patterns", caps: [],
    testCaps: ["Fs", "Env", "Clock", "Random", "Scheduler", "Stdio"] }],
  ["packages/workflow", { namespace: "flatline.workflow", caps: ["Clock"], testCaps: ["Clock", "Scheduler"] }],
  ["packages/sim-core", { namespace: "flatline.sim.core", caps: ["Clock", "Scheduler"], testCaps: ["Clock", "Scheduler"] }],
]);

// Structured arguments are safe to pass to execFile without shell interpolation.
// Keep the published command for humans and reject drift between the two forms.
export function compilerReference(ref: Workflow["reference"]) {
  const folder = ref.file.slice(0, ref.file.lastIndexOf("/"));
  const owner = owners.get(folder);
  const selector = /^(?:BLOOD_NO_VERDICT_CACHE=1 )?blood --frozen test ([\w/-]+_tests\.blood) -k (?:'([^']+)'|"([^"]+)"|(\w+))$/.exec(ref.command);
  if (!owner || !selector || selector[1] !== ref.test ||
      !/^[A-Za-z_]\w*$/.test(ref.symbol) || ref.test.slice(0, ref.test.lastIndexOf("/")) !== folder)
    throw Error("Check compiler reference for " + ref.symbol);
  const symbol = owner.namespace + "." + ref.symbol;
  const args = ["--frozen", "--json"];
  return {
    symbol, manifest: folder + "/package.blood", packageCaps: owner.caps, testCaps: owner.testCaps,
    fixture: ref.file.endsWith("_tests.blood"),
    inspect: [...args, "show", "--sig", symbol],
    callers: [...args, "show", "--callers", "--kind", "all", symbol],
    test: [...args, "test", ref.test, "-k", selector[2] ?? selector[3] ?? selector[4]],
    env: { BLOOD_NO_VERDICT_CACHE: "1" },
  };
}
