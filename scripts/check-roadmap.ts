#!/usr/bin/env bun
/** Derive the roadmap summary from the existing plan and check its decision history. */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "../docs/core-tickets");
export const ISSUE = "https://github\\.com/[^/\\s)]+/[^/\\s)]+/(?:issues|pull)/\\d+";

export function require(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function splitOnce(text: string, sep: string): [string, string] {
  const idx = text.indexOf(sep);
  if (idx === -1) throw new Error(`Missing expected marker: ${JSON.stringify(sep)}`);
  return [text.slice(0, idx), text.slice(idx + sep.length)];
}

function splitMax(text: string, sep: string, maxSplits: number): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < maxSplits; i++) {
    const idx = text.indexOf(sep, start);
    if (idx === -1) break;
    out.push(text.slice(start, idx));
    start = idx + sep.length;
  }
  out.push(text.slice(start));
  return out;
}

function isValidIsoDate(stamp: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(stamp);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

export function summary(record: string, root: string = ROOT): string {
  const docsDir = dirname(root);
  const roadmap = readFileSync(join(docsDir, "core-reliability.md"), "utf8");
  const plan = splitOnce(splitOnce(roadmap, "## Execution checklist\n")[1], "\n## ")[0];
  const matrix = splitOnce(
    splitOnce(roadmap, "## Regression cases from other workflow engines\n")[1],
    "\n## ",
  )[0];
  const register = readFileSync(join(docsDir, "workflow-engine-issues.md"), "utf8");
  const coverage = readFileSync(join(docsDir, "p0-coverage.md"), "utf8");
  const index = readFileSync(join(root, "README.md"), "utf8");

  const entries: Array<[string, string, string, string, string]> = [];
  for (const m of index.matchAll(
    /^\| \[(FL-\d+)\]\((\w+)\.md#fl-\d+\) \| ([^|]+?) \| ([^|]+?) \| [^|]+ \| (\d+|—) \|/gm,
  )) {
    entries.push([m[1], m[2], m[3], m[4], m[5]]);
  }

  const decisions = new Map<string, boolean>();
  for (const m of record.matchAll(/^\| [^|\n]* \| FL-\d+ \|.*$/gm)) {
    const row = m[0];
    const fields = splitMax(row, "|", 4).map((part) => part.trim());
    require(fields.length === 5 && row.endsWith("|"), `Malformed sign-off row ${row}`);
    const [, stamp, ticket, action, evidence] = fields;
    require(isValidIsoDate(stamp), `Invalid date for ${ticket}`);
    require(evidence.slice(0, -1).trim().length > 0, `Missing evidence for ${ticket}`);
    require(action === "Closed locally" || action === "Reopened", `Unknown decision for ${ticket}`);
    require(decisions.has(ticket) || action === "Closed locally", `Reopening ${ticket} before closure`);
    const closed = action === "Closed locally";
    require(decisions.get(ticket) !== closed, `Repeated decision for ${ticket}`);
    decisions.set(ticket, closed);
  }

  const cases: string[] = [];
  const seen: string[] = [];
  const links = new Map<string, string>();
  const owners = new Map<string, string>();
  const lines = [
    "| Stage | Signed off | Remaining tickets | Register cases |",
    "| --- | ---: | --- | ---: |",
  ];

  const sections = plan.split(/^### /m).slice(1);
  const stages = ["p0", "p1", "p2", "p3", "release"] as const;
  require(sections.length === stages.length, "Check roadmap stage headings");

  const linkedRe = new RegExp(`^\\| (C\\d{3}) \\| [^|\\n]*?(${ISSUE})`, "gm");
  const issueRe = new RegExp(ISSUE, "g");

  for (let sIdx = 0; sIdx < stages.length; sIdx++) {
    const stage = stages[sIdx];
    const section = sections[sIdx];
    const checks = [...section.matchAll(/^- \[([ x])\] (.+)$/gm)].map((m) => [m[1], m[2]] as const);
    const tickets = entries.filter((row) => row[1] === stage);
    const source = readFileSync(join(root, `${stage}.md`), "utf8");
    const bodies = new Map<string, string>();
    for (const m of source.matchAll(/^## (FL-\d+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)) {
      bodies.set(m[1], m[2]);
    }
    require(checks.length === tickets.length && tickets.length === bodies.size, `Count differs in ${stage}`);

    const remaining: string[] = [];
    let count = 0;
    for (let i = 0; i < checks.length; i++) {
      const [mark, label] = checks[i];
      const [ticket, , group, title, number] = tickets[i];
      seen.push(ticket);
      const body = bodies.get(ticket);
      require(body !== undefined, `Missing ticket body for ${ticket}`);
      require(body.includes(`**${title}**`), `Title mismatch for ${ticket}`);
      const line = label.replace(/^P0\.\d · /, "").replaceAll("](#", "](../core-reliability.md#");
      require(body.includes(line), `Plan and ticket wording differ for ${ticket}`);
      if (group.startsWith("P0.")) {
        require(label.startsWith(`${group} · `), `Workstream mismatch for ${ticket}`);
      }
      require((mark === "x") === (decisions.get(ticket) ?? false), `Check sign-off history for ${ticket}`);
      const ids = [...body.matchAll(/^\| (C\d{3}) \|/gm)].map((m) => m[1]);
      const linked = [...body.matchAll(linkedRe)].map((m) => [m[1], m[2]] as const);
      require(
        arraysEqual(linked.map(([c]) => c), ids),
        `Missing issue URL for ${ticket}`,
      );
      for (const [c, url] of linked) links.set(c, url);
      for (const c of ids) owners.set(c, ticket);
      require(ids.length === Number(number.replace("—", "0")), `Case count differs for ${ticket}`);
      count += ids.length;
      cases.push(...ids);
      if (mark !== "x") {
        remaining.push(`[${ticket.slice(3)}](${stage}.md#${ticket.toLowerCase()})`);
      }
    }

    if (stage === "p0") {
      const indexed = [...coverage.matchAll(/^(?:\| |- \*\*)(C\d{3})\b/gm)].map((m) => m[1]);
      require(
        arraysEqual([...indexed].sort(), [...cases].sort()),
        "Check the 74 P0 coverage entries",
      );
      for (const m of coverage.matchAll(/^\| (C\d{3}) \| (FL-\d+) \|/gm)) {
        const [, caseId, assigned] = m;
        require(assigned === owners.get(caseId), `${caseId} belongs to ${owners.get(caseId)} in P0 coverage`);
      }
    }

    if (stage === "p1") {
      const report = readFileSync(join(docsDir, "p1-coverage.md"), "utf8");
      const reported = [...report.matchAll(/\bC\d{3}\b/g)].map((m) => m[0]);
      const expected = [...owners.entries()]
        .filter(([, owner]) => bodies.has(owner))
        .map(([caseId]) => caseId);
      require(
        arraysEqual([...reported].sort(), [...expected].sort()),
        "Check the 23 P1 coverage entries",
      );
    }

    for (const [prefix, size] of [
      ["U", 12],
      ["R", 7],
    ] as const) {
      const expectedCount = stage === (prefix === "U" ? "p0" : "p3") ? size : 0;
      const ids = [...source.matchAll(new RegExp(`^\\| (${prefix}\\d+) \\|`, "gm"))].map((m) => m[1]);
      const expectedIds = Array.from({ length: expectedCount }, (_, idx) => `${prefix}${pad(idx + 1, 2)}`);
      require(arraysEqual([...ids].sort(), expectedIds), `${prefix} fixtures differ`);
      if (stage === "p0" && prefix === "U") {
        const reported = [...coverage.matchAll(/^\| (U\d+) \|/gm)].map((m) => m[1]);
        require(
          arraysEqual([...ids].sort(), [...reported].sort()),
          "Check upgrade coverage against P0 fixtures",
        );
      }
    }

    const name = stage === "release" ? "Release" : stage.toUpperCase();
    lines.push(
      `| [${name}](${stage}.md) | ${checks.length - remaining.length}/${checks.length} | ${remaining.join(", ") || "—"} | ${count} |`,
    );
  }

  const expectedTickets = Array.from({ length: 43 }, (_, idx) => `FL-${pad(idx + 1, 2)}`);
  const seenSet = new Set(seen);
  require(
    arraysEqual(seen, expectedTickets) && [...decisions.keys()].every((k) => seenSet.has(k)),
    "Ticket IDs differ",
  );
  const expectedCases = Array.from({ length: 100 }, (_, idx) => `C${pad(idx + 1, 3)}`);
  require(arraysEqual([...cases].sort(), expectedCases), "Missing or repeated register case");

  const registerLinks = [...register.matchAll(issueRe)].map((m) => m[0]);
  const assignedLinks = [...links.values()];
  require(
    arraysEqual([...assignedLinks].sort(), [...registerLinks].sort()) && new Set(assignedLinks).size === 100,
    "Issue register differs from ticket assignments",
  );

  // Compare identities as well as totals. A swap between two ticket links
  // otherwise leaves the complete set of 100 upstream URLs unchanged.
  const historical = splitOnce(
    splitOnce(register, "## Closed reports and published contracts\n")[1],
    "\n## ",
  )[0];
  const current = [...matrix.matchAll(issueRe)].map((m) => m[0]);
  const earlier = [...historical.matchAll(issueRe)].map((m) => m[0]);
  require(current.length === 95 && earlier.length === 5, "Review matrix and historical assignments");
  const ordered = [...current, ...earlier];
  for (let i = 0; i < ordered.length; i++) {
    const caseId = `C${pad(i + 1, 3)}`;
    const issue = ordered[i];
    require(links.get(caseId) === issue, `Check stable case ${caseId} against ${issue} before reordering`);
  }

  return lines.join("\n");
}

if (import.meta.main) {
  try {
    const write = process.argv.includes("--write");
    const unknown = process.argv.slice(2).filter((arg) => arg !== "--write");
    require(unknown.length === 0, `Unknown argument(s): ${unknown.join(" ")}`);
    const path = join(ROOT, "progress.md");
    const original = readFileSync(path, "utf8");
    const [before, rest] = splitOnce(original, "<!-- summary -->\n");
    const [, after] = splitOnce(rest, "<!-- end summary -->");
    const updated = `${before}<!-- summary -->\n${summary(original)}\n<!-- end summary -->${after}`;
    if (write && updated !== original) {
      writeFileSync(path, updated, "utf8");
    } else {
      require(updated === original, "Stale summary. Review decisions and run with --write.");
    }
    console.log("Checked 43 tickets, 100 register cases, 12 upgrade fixtures and 7 cluster exercises.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
