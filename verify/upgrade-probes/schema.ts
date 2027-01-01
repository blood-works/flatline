#!/usr/bin/env bun
/** FL-18. Run from an isolated checkout with a disposable local PG16 server. */
import { Database } from "bun:sqlite";
import assert from "node:assert";
import { join, resolve } from "node:path";

import { canonical } from "../verdicts/history-verdict.ts";
import { snapshot, sql } from "../upgrades/definition-protocol.ts";
import {
  deepEqual,
  request,
  runSyncChecked,
  withDemo,
  withPostgres,
  withTempDir,
} from "../upgrades/test-journal-upgrade.ts";

export const ROOT = resolve(import.meta.dir, "../..");
export const OLD = "4c5a2927b2de9b14029e5c6b6f0c42b783ab9fe4";

function replaceExactlyOnce(text: string, pattern: RegExp, replacement: string, label: string): string {
  const matches = [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))];
  assert(matches.length === 1, `${label}: expected 1 match, got ${matches.length}`);
  return text.replace(pattern, replacement);
}

export async function probe(
  root: string,
  candidate: string,
  port: number,
): Promise<void> {
  for (const engine of ["sqlite", "pg"] as const) {
    const source = runSyncChecked(["git", "show", `${OLD}:stores/${engine}/schema.blood`], {
      cwd: root,
    });
    const ddl = source.split('SCHEMA_DDL: str = """')[1].split('"""')[0];
    const field = engine === "pg" ? "BIGINT" : "INTEGER";
    const cases: Array<readonly [string, RegExp | null, string]> = [
      ["control", null, ""],
      ["missing_column", /    progress_json TEXT NOT NULL DEFAULT [^,]+,/, ""],
      ["missing_dedupe_unique", /dedupe_key TEXT UNIQUE/, "dedupe_key TEXT"],
      ["missing_intent_pk", /(idempotency_key TEXT[^,]*?) PRIMARY KEY/, "$1"],
      ["missing_child_pair", /,\s*PRIMARY KEY \(barrier_id, child_workflow_id\)/, ""],
      ["missing_audit_pair", /,\s*PRIMARY KEY \(workflow_id, seq\)/, ""],
      ["wrong_attempt_type", new RegExp(`    attempt ${field} NOT NULL`), "    attempt TEXT NOT NULL"],
    ];

    for (const [caseName, pattern, replacement] of cases) {
      const mutated = pattern ? replaceExactlyOnce(ddl, pattern, replacement, caseName) : ddl;
      await withTempDir(async (tmp) => {
        async function runCase(db: string): Promise<void> {
          const init = `${mutated}\nINSERT INTO schema_meta(key,value) VALUES ('schema_version','1');`;
          if (engine === "sqlite") {
            const conn = new Database(db, { safeIntegers: true });
            try {
              conn.exec(init);
            } finally {
              conn.close();
            }
          } else {
            sql(db, init);
          }
          const snap = snapshot(db);
          const status: string[] = [];
          for (const upgrading of [true, false, false]) {
            try {
              await withDemo(candidate, db, { upgrade: upgrading }, async (p: number) => {
                await request(p, "/intents/unknown-outcomes");
                status.push("serving");
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (!msg.includes("exited before listening")) throw err;
              status.push("refused");
              break;
            }
          }
          const rawRows = sql(db, "SELECT key,value FROM schema_meta ORDER BY key");
          const pairs =
            typeof rawRows === "string"
              ? rawRows
                  .trim()
                  .split(/\r?\n/)
                  .filter((l) => l.length > 0)
                  .map((r) => r.split("|"))
              : rawRows.map((r) => [String(r[0]), String(r[1])]);
          const markers: Record<string, string> = {};
          for (const [k, v] of pairs) markers[k] = v;
          console.log(
            canonical({
              engine,
              case: caseName,
              opens: status,
              markers,
              unchanged: deepEqual(snap, snapshot(db)),
            }),
          );
        }

        if (engine === "sqlite") {
          await runCase(join(tmp, "db"));
        } else {
          await withPostgres(port, runCase);
        }
      });
    }
  }
}

function parseSchemaArgs(argv: string[]) {
  const positional: string[] = [];
  let pgPort: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log("Usage: bun verify/upgrade-probes/schema.ts <candidate> --pg-port PORT");
      process.exit(0);
    } else if (arg === "--pg-port") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw)) throw new Error("--pg-port requires an integer");
      pgPort = Number.parseInt(raw, 10);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 1 || pgPort === null) {
    throw new Error("Expected <candidate> --pg-port PORT");
  }
  return { candidate: resolve(positional[0]), pg_port: pgPort };
}

if (import.meta.main) {
  const args = parseSchemaArgs(process.argv.slice(2));
  await probe(ROOT, args.candidate, args.pg_port);
}
