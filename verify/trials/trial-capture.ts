#!/usr/bin/env bun
/** Inventory one author's candidate run before handoff. Never certify a trial. */
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, posix, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";

import { PHASES } from "../trial-kit/review.ts";
import {
  canonical,
  isJsonInt,
  manifestFromLine,
  parseJsonStrict,
  record,
  rowsFromLines,
  splitJsonl,
  toBigInt,
} from "./trial-history.ts";

export function require(ok: unknown, message: string): asserts ok {
  if (!ok) {
    throw new Error(message);
  }
}

// --- Pure TypeScript ZIP (deterministic ZIP_STORED writer + STORED/DEFLATE reader) ---

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  filename: string;
  isDir: boolean;
  fileSize: number;
  data: Buffer;
}

export interface ZipWriteEntry {
  name: string;
  data: Buffer | Uint8Array | string;
}

/** Write a bit-for-bit deterministic uncompressed (ZIP_STORED) archive with Unix 0644 permissions. */
export function writeStoredZip(
  destPath: string,
  entries: ZipWriteEntry[],
  options: { exclusive?: boolean } = {},
): void {
  const exclusive = options.exclusive ?? true;
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const dataBuf =
      typeof entry.data === "string"
        ? Buffer.from(entry.data, "utf8")
        : Buffer.from(entry.data);
    const hasNonAscii = nameBuf.some((b) => b >= 0x80);
    const flags = hasNonAscii ? 0x0800 : 0;
    const sum = crc32(dataBuf);
    const size = dataBuf.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(0, 8); // compression: STORED
    local.writeUInt16LE(0, 10); // mod time: 00:00:00
    local.writeUInt16LE(0x0021, 12); // mod date: 1980-01-01
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    localParts.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // create_system=3 (Unix), spec 2.0
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(0, 10); // compression: STORED
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra len
    central.writeUInt16LE(0, 32); // comment len
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attr
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external_attr
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += 30 + nameBuf.length + size;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const archive = Buffer.concat([...localParts, centralBuf, eocd]);
  writeFileSync(destPath, archive, { flag: exclusive ? "wx" : "w" });
}

/** Read and CRC-verify all entries from a ZIP buffer (supports STORED and DEFLATE). */
export function readZipBuffer(buf: Buffer): ZipEntry[] {
  require(buf.length >= 22, "BadZipFile: truncated archive");
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  let eocdPos = -1;
  for (let pos = buf.length - 22; pos >= minOffset; pos--) {
    if (buf.readUInt32LE(pos) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        eocdPos = pos;
        break;
      }
    }
  }
  require(eocdPos >= 0, "BadZipFile: missing end of central directory");
  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  require(cdOffset + cdSize <= eocdPos, "BadZipFile: central directory out of bounds");

  const entries: ZipEntry[] = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    require(cursor + 46 <= cdOffset + cdSize, "BadZipFile: truncated central header");
    require(buf.readUInt32LE(cursor) === 0x02014b50, "BadZipFile: invalid central header signature");
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    require(cursor + 46 + nameLen + extraLen + commentLen <= cdOffset + cdSize, "BadZipFile: header overflow");
    const filename = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    require(localOffset + 30 <= buf.length, "BadZipFile: local header out of bounds");
    require(buf.readUInt32LE(localOffset) === 0x04034b50, "BadZipFile: invalid local header signature");
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    require(dataEnd <= buf.length, "BadZipFile: entry data truncated");
    const compressed = buf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = Buffer.from(inflateRawSync(compressed));
    } else {
      throw new Error(`BadZipFile: unsupported compression method ${method}`);
    }
    require(data.length === uncompSize, `BadZipFile: size mismatch for ${filename}`);
    require(crc32(data) === expectedCrc, `BadZipFile: CRC mismatch for ${filename}`);
    entries.push({
      filename,
      isDir: filename.endsWith("/"),
      fileSize: uncompSize,
      data,
    });
  }
  return entries;
}

export function readZipFile(archivePath: string): Map<string, ZipEntry> {
  const entries = readZipBuffer(readFileSync(archivePath));
  const map = new Map<string, ZipEntry>();
  for (const entry of entries) {
    map.set(entry.filename, entry);
  }
  return map;
}

export function extractZip(archivePath: string, destDir: string): void {
  const entries = readZipBuffer(readFileSync(archivePath));
  const base = resolve(destDir);
  mkdirSync(base, { recursive: true });
  for (const entry of entries) {
    require(
      !entry.filename.startsWith("/") && !entry.filename.includes("\\"),
      `Unsafe zip entry path: ${entry.filename}`,
    );
    const parts = entry.filename.split("/");
    require(!parts.includes(".."), `Unsafe zip traversal path: ${entry.filename}`);
    const target = resolve(base, entry.filename);
    require(target === base || target.startsWith(base + sep), `Unsafe zip path: ${entry.filename}`);
    if (entry.isDir) {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, entry.data);
    }
  }
}

// --- Inventory verification ---

export function digest(path: string): string {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    throw new Error(`missing, linked or empty attachment ${basename(path)}`);
  }
  require(
    st.isFile() && !st.isSymbolicLink() && st.size > 0,
    `missing, linked or empty attachment ${basename(path)}`,
  );
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function readJson(path: string): any {
  const obj = parseJsonStrict(readFileSync(path, "utf8"));
  canonical(obj);
  return obj;
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function* observations(path: string): Generator<Record<string, any>> {
  const lines = splitJsonl(readFileSync(path, "utf8"));
  for (let i = 0; i < lines.length; i++) {
    const number = i + 1;
    try {
      const entry = record(lines[i]!);
      require(Object.keys(entry).length > 0, "empty observation");
      yield entry;
    } catch (error) {
      throw new Error(
        `${basename(path)} line ${number}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

function parseIsoWithTz(raw: unknown): number {
  require(typeof raw === "string", "expected ISO timestamp string");
  // Require an explicit timezone suffix (Z or +/-HH:MM or +/-HHMM) matching Python tzinfo check.
  require(
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(raw),
    "invalid setup interval",
  );
  const ms = Date.parse(raw);
  require(Number.isFinite(ms), "invalid setup interval");
  return ms;
}

export function checkAttachments(
  folder: string,
  plan: Array<Record<string, any>>,
  scenario: string,
  seed: number | bigint,
): void {
  let sourceEntries: ZipEntry[];
  try {
    sourceEntries = readZipBuffer(readFileSync(join(folder, "source.zip")));
  } catch {
    throw new Error("unreadable source.zip");
  }
  const hasAppFile = sourceEntries.some((item) => {
    const p = posix.normalize(item.filename);
    const parts = p.split("/");
    const name = posix.basename(p);
    return (
      !item.isDir &&
      item.fileSize > 0 &&
      !parts.includes("vendor") &&
      extname(name) === ".blood" &&
      name !== "package.blood" &&
      name !== "workspace.blood"
    );
  });
  require(hasAppFile, "missing application source");

  const schedule = readJson(join(folder, "schedule.json"));
  require(
    isPlainObject(schedule) &&
      isJsonInt(schedule.seed) &&
      toBigInt(schedule.seed) === toBigInt(seed),
    "wrong schedule seed",
  );

  for (const name of ["audit.jsonl", "observations.jsonl"] as const) {
    let count = 0;
    for (const _ of observations(join(folder, name))) {
      count++;
    }
    require(count > 0, `empty ${name}`);
  }

  const ledgers = scenario === "lost-reply" ? ["parked.json", "final.json"] : ["final.json"];
  for (const name of ledgers) {
    const ledger = readJson(join(folder, name));
    require(
      isPlainObject(ledger) &&
        (["requests", "effects"] as const).every(
          (key) => Array.isArray(ledger[key]) && ledger[key].length > 0,
        ),
      `incomplete provider export ${name}`,
    );
  }

  const phases = scenario === "lost-reply" ? [...PHASES] : ["finish"];
  const expected = new Map<string, string[]>();
  for (const item of plan) {
    const op = item.operation;
    require(typeof op === "string" && op.trim().length > 0 && !expected.has(op), "invalid or repeated operation in plan");
    expected.set(op, [...phases]);
  }
  require(expected.size === plan.length, "invalid or repeated operation in plan");

  const journal = readJson(join(folder, "journal.json"));
  require(Array.isArray(journal), "expected journal array");

  const checks: Array<[string, Iterable<any>]> = [
    ["journal.json", journal],
    ["commands.jsonl", observations(join(folder, "commands.jsonl"))],
  ];
  for (const [name, entries] of checks) {
    const actual = new Map<string, unknown[]>();
    for (const op of expected.keys()) actual.set(op, []);
    for (const row of entries) {
      if (name === "commands.jsonl") {
        require(
          typeof row.command === "string" &&
            row.command.trim().length > 0 &&
            isJsonInt(row.exit_code),
          "missing command or exit code",
        );
        if (!Object.prototype.hasOwnProperty.call(row, "phase")) {
          continue; // Preserve extra setup and diagnostic invocations.
        }
      }
      require(
        isPlainObject(row) && typeof row.operation === "string" && actual.has(row.operation),
        `unplanned operation in ${name}`,
      );
      actual.get(row.operation)!.push(row.phase);
    }
    for (const [op, want] of expected.entries()) {
      require(
        canonical(actual.get(op)) === canonical(want),
        `incomplete or out-of-order checkpoints in ${name}`,
      );
    }
  }
}

export function inventory(
  folderPath: string,
  archivePath: string,
  expectedSha256: string,
): Record<string, any> {
  const folder = resolve(folderPath);
  const archive = resolve(archivePath);
  const parts = folder.split(sep).filter((p) => p.length > 0);
  require(parts.length >= 3, "expected kind/store/scenario directory");
  const [kind, store, scenario] = parts.slice(-3) as [string, string, string];
  require(
    (kind === "fulfil" || kind === "publish") &&
      (store === "sqlite" || store === "pg") &&
      (scenario === "clean" || scenario === "lost-reply"),
    "expected kind/store/scenario directory",
  );
  require(digest(archive) === expectedSha256, "kit archive mismatch");
  const candDir = join(folder, "candidate");
  require(existsSync(candDir) && !lstatSync(candDir).isSymbolicLink(), "linked candidate directory");

  const attachments = [
    "run.json",
    "source.zip",
    "package.lock",
    "trial-record.md",
    "application.log",
    "database.log",
    "audit.jsonl",
    "observations.jsonl",
    "commands.jsonl",
    "schedule.json",
    "final.json",
    "journal.json",
  ];
  if (scenario === "lost-reply") {
    attachments.push("parked.json");
  }
  const files = [
    "plan.json",
    "expected.jsonl",
    "candidate.jsonl",
    ...attachments.map((f) => `candidate/${f}`),
  ];
  const hashes: Record<string, string> = {};
  for (const name of files) {
    hashes[name] = digest(join(folder, name));
  }

  const kit = readZipFile(archive);
  const manifestEntry = kit.get("manifest.json");
  const lockEntry = kit.get("package.lock");
  const recordTemplateEntry = kit.get("verify/trial-kit/trial-record.md");
  require(manifestEntry && lockEntry && recordTemplateEntry, "incomplete kit archive");
  const meta = parseJsonStrict(manifestEntry.data.toString("utf8")) as Record<string, any>;
  const lock = createHash("sha256").update(lockEntry.data).digest("hex");
  require(meta.files?.["package.lock"] === lock, "kit lock differs from manifest");
  require(
    Buffer.compare(recordTemplateEntry.data, readFileSync(join(folder, "candidate/trial-record.md"))) !== 0,
    "unchanged record template",
  );

  const run = readJson(join(folder, "candidate/run.json"));
  require(isPlainObject(run), "malformed run.json");
  require(run.kit_sha256 === expectedSha256 && run.kit_tag === meta.tag, "wrong kit record");
  for (const key of [
    "author",
    "provider_owner",
    "project",
    "host",
    "database_version",
    "durability",
    "lease_policy",
    "compiler_sha256",
  ]) {
    require(typeof run[key] === "string" && run[key].trim().length > 0, `missing ${key}`);
  }
  require(/^[0-9a-f]{64}$/.test(run.compiler_sha256), "invalid compiler digest");
  for (const key of ["workers", "queue_size"]) {
    require(isJsonInt(run[key]) && toBigInt(run[key]) > 0n, `invalid ${key}`);
  }
  for (const key of ["missing_instructions", "workarounds", "interventions"]) {
    require(
      Array.isArray(run[key]) &&
        run[key].every((v: unknown) => typeof v === "string" && v.trim().length > 0),
      `invalid ${key}`,
    );
  }

  const startMs = parseIsoWithTz(run.started);
  const firstMs = parseIsoWithTz(run.first_transition);
  require(firstMs >= startMs, "invalid setup interval");

  const plan = readJson(join(folder, "plan.json"));
  const expectedVal = kind === "fulfil" ? 1200n : 7n;
  require(
    Array.isArray(plan) &&
      plan.length > 0 &&
      plan.every(
        (item: any) =>
          isPlainObject(item) &&
          item.kind === kind &&
          isJsonInt(item.value) &&
          toBigInt(item.value) === expectedVal,
      ),
    "wrong input plan",
  );
  require(isJsonInt(run.seed), "invalid seed");
  checkAttachments(join(folder, "candidate"), plan, scenario, run.seed);

  let lastHead: Record<string, any> | null = null;
  for (const role of ["expected", "candidate"] as const) {
    const lines = splitJsonl(readFileSync(join(folder, `${role}.jsonl`), "utf8"));
    const head = manifestFromLine(lines[0], role);
    require(
      head.store === store &&
        head.scenario === scenario &&
        isJsonInt(run.seed) &&
        toBigInt(head.seed) === toBigInt(run.seed) &&
        head.application === run.application,
      `${role} scenario mismatch`,
    );
    let count = 0n;
    for (const _ of rowsFromLines(lines.slice(1))) {
      count++;
    }
    require(count === toBigInt(head.steps), `incomplete ${role} history`);
    lastHead = head;
  }

  require(
    lastHead !== null &&
      lastHead.revision === run.revision &&
      lastHead.lock_sha256 === hashes["candidate/package.lock"] &&
      lastHead.flatline === meta.flatline &&
      lastHead.blood === meta.blood,
    "candidate build mismatch",
  );

  return {
    case: `${kind}/${store}/${scenario}`,
    kit_sha256: expectedSha256,
    kit_tag: meta.tag,
    kit_lock_sha256: lock,
    setup_seconds: (firstMs - startMs) / 1000,
    files: hashes,
    human_review_required: true,
    independent_signoff: false,
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: bun trial-capture.ts <case> <archive> <sha256>");
    process.exit(0);
  }
  if (argv.length !== 3) {
    console.error("error: expected 3 arguments: <case> <archive> <sha256>");
    process.exit(2);
  }
  try {
    console.log(canonical(inventory(argv[0]!, argv[1]!, argv[2]!)));
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
