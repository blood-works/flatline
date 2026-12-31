import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { handbook } from "../content/generated.ts";
import { blood, parse, render, type Model } from "../features/lab/model.ts";

const execute = promisify(execFile);
const manifest = `Package {
    name: "flatline.state"
    version: "0.1.1"
    ffi: Ffi { symbols: ["chart_step"] }
    caps: []
}
`;

export function policy(m: Model, source: string) {
  const rule = render(parse(m,source));
  const variants = (names: string[]) => names.map((name,i) => `        ${i} => .${name}`).join("\n");
  return `namespace flatline.state

@derive(Copy, Eq)
priv enum Phase { ${m.phases.join(", ")} }
@derive(Copy, Eq)
priv enum Event { ${m.signals.join(", ")} }

${rule}
@export("chart_step")
pub fn chart_step(state: u32, event: u32) -> u32 {
    let s: Phase = match state {
${variants(m.phases)}
        _ => return 0
    }
    let e: Event = match event {
${variants(m.signals)}
        _ => return 0
    }
    let .Some(next) = decide(s, e) else { return 0 }
    let t: Transition<Phase, u32> = accept_quiet(next)
    match t.state_cloned() {
${m.phases.map((name,i) => `        .${name} => ${i+1}`).join("\n")}
    }
}
`;
}

// Keep the compiler away from callers’ stores, package caches and credentials.
// A process shares only its freestanding runtime objects across requests.
let cache: string | undefined;
function compilerHome() {
  if (!cache) {
    const dir = mkdtempSync(join(tmpdir(),"flatline-objects-"));
    process.once("exit", () => rmSync(dir,{recursive:true,force:true}));
    cache = dir;
  }
  return cache;
}

// Every invocation has a private package, store and output. Share only the
// compiler's ordinary object cache. No checkout, shell, network packages,
// user flags, general-purpose source uploads or native execution.
export async function compile(m: Model, source: string,
  {signal, timeout = 60_000}: {signal?: AbortSignal; timeout?: number} = {}) {
  const text = policy(m,source);
  const root = await mkdtemp(join(tmpdir(),"flatline-lab-"));
  const cwd = join(root,"chart");
  const brew = process.platform === "darwin" ? process.arch === "arm64" ? "/opt/homebrew" : "/usr/local" : "";
  const env = {
    PATH: process.env.PATH, HOME: compilerHome(), TMPDIR: root,
    BLOOD_DB: join(root,"store"),
    // Only the portal image provides a prebuilt, non-root object cache.
    // Never inherit a developer's own BLOOD_CACHE_DIR or package store.
    ...(process.env.FLATLINE_LAB_CACHE ? {BLOOD_CACHE_DIR:process.env.FLATLINE_LAB_CACHE} : {}),
    BLOOD_CC: process.env.BLOOD_CC || (brew ? brew + "/opt/llvm/bin/clang" : "clang"),
    BLOOD_WASM_LD: process.env.BLOOD_WASM_LD || (brew ? brew + "/opt/lld/bin/wasm-ld" : "wasm-ld"),
  };
  const options = { cwd, env, timeout, maxBuffer: 64 * 1024, signal };
  try {
    await mkdir(cwd);
    const version = (await execute("blood", ["--version"], options)).stdout.trim();
    if (!version.startsWith("blood " + blood + " ")) throw Error("Expected Blood " + blood);
    await writeFile(join(cwd,"package.blood"), manifest);
    await writeFile(join(cwd,"machine.blood"), handbook.machine);
    await writeFile(join(cwd,"policy.blood"), text);
    const output = join(root,"chart.wasm");
    await execute("blood", ["--frozen","build","flatline.state","--target","wasm32-unknown-unknown",
      "--emit","cdylib","--opt","0","-o",output], options);
    const bytes = await readFile(output);
    if (bytes.length > 512 * 1024 || !WebAssembly.validate(new Uint8Array(bytes))) throw Error("Invalid module");
    return { version, wasm:bytes.toString("base64") };
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}
