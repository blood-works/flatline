import type {
  FramePacket,
  ScenarioId,
  StatechartEntry,
  WorkflowInspectDetail,
} from "./contracts.ts";
import { ACTION_KIND_CODE, SCENARIO_ID_CODE } from "./contracts.ts";

const EXPECTED_ABI_VERSION = 1;
const DEFAULT_WASM_URL = "/flatline_sim.wasm";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

interface FlatlineWasmExports {
  memory: WebAssembly.Memory;
  blood_alloc: (size: number, align: number) => number;
  blood_free: (ptr: number, size: number) => void;
  sim_abi_version: () => number;
  sim_create: (scenarioId: number, seedLo: number, seedHi: number) => bigint;
  sim_create_custom: (cfgPtr: number, cfgLen: number) => bigint;
  sim_destroy: (handle: bigint) => void;
  sim_step: (handle: bigint, ticks: number) => bigint;
  sim_action: (handle: bigint, actionKind: number, arg0: number, strPtr: number, strLen: number) => bigint;
  sim_inspect: (handle: bigint, idPtr: number, idLen: number) => bigint;
  sim_statecharts: () => bigint;
  sim_last_error: () => bigint;
  sim_free_buf: (ptr: number, len: number) => void;
  __wasm_call_ctors?: () => void;
}

export class WasmBridgeError extends Error {
  readonly code: "LOAD_FAILED" | "ABI_MISMATCH" | "CALL_FAILED" | "TRAP" | "DISPOSED";

  constructor(code: WasmBridgeError["code"], message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "WasmBridgeError";
    this.code = code;
  }
}

export interface WasmBridgeOptions {
  wasmUrl?: string;
  signal?: AbortSignal;
  loadBytes?: () => Promise<ArrayBuffer | Uint8Array>;
}

export interface WasmBridge {
  createSession(scenario: ScenarioId, seed?: number): bigint;
  createCustomSession(configJson: string): bigint;
  destroySession(handle: bigint): void;
  step(handle: bigint, ticks?: number): FramePacket;
  action(handle: bigint, kind: keyof typeof ACTION_KIND_CODE, arg0?: number, text?: string): FramePacket;
  inspect(handle: bigint, workflowId: string): WorkflowInspectDetail;
  getStatecharts(): StatechartEntry[];
  dispose(): void;
}

const REQUIRED_EXPORTS = [
  "memory",
  "blood_alloc",
  "blood_free",
  "sim_abi_version",
  "sim_create",
  "sim_create_custom",
  "sim_destroy",
  "sim_step",
  "sim_action",
  "sim_inspect",
  "sim_statecharts",
  "sim_last_error",
  "sim_free_buf",
] as const;

function splitSeed(seed: number): [number, number] {
  const safe = BigInt.asUintN(64, BigInt(Math.max(0, Math.floor(seed))));
  const lo = Number(safe & 0xffffffffn) >>> 0;
  const hi = Number((safe >> 32n) & 0xffffffffn) >>> 0;
  return [lo, hi];
}

export async function loadWasmBridge(options: WasmBridgeOptions = {}): Promise<WasmBridge> {
  const wasmUrl = options.wasmUrl ?? DEFAULT_WASM_URL;
  let source: Response | ArrayBuffer | Uint8Array;

  try {
    if (options.loadBytes) {
      source = await options.loadBytes();
    } else {
      const res = await fetch(wasmUrl, { signal: options.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading ${wasmUrl}`);
      }
      // Vessel serves public WASM with the MIME type required by the streaming compiler.
      source = res.headers.get("content-type") === "application/wasm" &&
        typeof WebAssembly.instantiateStreaming === "function" ? res : await res.arrayBuffer();
    }
  } catch (err) {
    throw new WasmBridgeError("LOAD_FAILED", `Failed to load ${wasmUrl}`, err);
  }

  let exportsObj: FlatlineWasmExports;
  try {
    const { instance } = source instanceof Response
      ? await WebAssembly.instantiateStreaming(source, {})
      : await WebAssembly.instantiate(source as BufferSource, {});
    const raw = instance.exports;
    for (const name of REQUIRED_EXPORTS) {
      if (!(name in raw)) {
        throw new WasmBridgeError("ABI_MISMATCH", `Missing required WASM export: ${name}`);
      }
    }
    exportsObj = raw as unknown as FlatlineWasmExports;
    if (typeof exportsObj.__wasm_call_ctors === "function") {
      exportsObj.__wasm_call_ctors();
    }
    const abi = exportsObj.sim_abi_version() >>> 0;
    if (abi !== EXPECTED_ABI_VERSION) {
      throw new WasmBridgeError("ABI_MISMATCH", `Expected WASM ABI v${EXPECTED_ABI_VERSION}, got v${abi}`);
    }
  } catch (err) {
    if (err instanceof WasmBridgeError) throw err;
    throw new WasmBridgeError("LOAD_FAILED", "Failed to instantiate flatline_sim.wasm", err);
  }

  let disposed = false;
  let poisoned = false;

  const ensureUsable = (): void => {
    if (disposed) throw new WasmBridgeError("DISPOSED", "WASM bridge has been disposed");
    if (poisoned) throw new WasmBridgeError("TRAP", "WASM instance trapped and must be reloaded");
  };

  // Always recreate the typed array view after any call that might trigger memory.grow().
  const freshU8 = (): Uint8Array => new Uint8Array(exportsObj.memory.buffer);

  const readAndFree = (packed: bigint): string => {
    const u = BigInt.asUintN(64, packed);
    if (u === 0n) return "";
    const ptr = Number((u >> 32n) & 0xffffffffn) >>> 0;
    const len = Number(u & 0xffffffffn) >>> 0;
    if (ptr === 0) {
      throw new WasmBridgeError("CALL_FAILED", "WASM returned null pointer for non-zero packed buffer");
    }
    const mem = freshU8();
    if (ptr + len > mem.byteLength) {
      throw new WasmBridgeError("CALL_FAILED", `WASM buffer out of bounds (ptr=${ptr}, len=${len})`);
    }
    const copy = mem.slice(ptr, ptr + len);
    exportsObj.sim_free_buf(ptr, len);
    return decoder.decode(copy);
  };

  const readLastError = (): string => {
    try {
      const msg = readAndFree(exportsObj.sim_last_error());
      return msg || "unknown WASM error";
    } catch {
      return "failed to read WASM error slot";
    }
  };

  const withHostUtf8 = <T>(text: string, fn: (ptr: number, len: number) => T): T => {
    const encoded = encoder.encode(text);
    if (encoded.length === 0) {
      return fn(0, 0);
    }
    const ptr = exportsObj.blood_alloc(encoded.length, 16) >>> 0;
    if (ptr === 0) {
      throw new WasmBridgeError("CALL_FAILED", "blood_alloc returned null");
    }
    try {
      freshU8().set(encoded, ptr);
      return fn(ptr, encoded.length);
    } catch (err) {
      if (!(err instanceof WasmBridgeError) || err.code === "TRAP") {
        poisoned = true;
      }
      throw err;
    } finally {
      if (!poisoned) {
        exportsObj.blood_free(ptr, encoded.length);
      }
    }
  };

  const guardTrap = <T>(label: string, fn: () => T): T => {
    ensureUsable();
    try {
      return fn();
    } catch (err) {
      if (err instanceof WasmBridgeError) throw err;
      poisoned = true;
      throw new WasmBridgeError("TRAP", `WASM trap in ${label}: ${err instanceof Error ? err.message : String(err)}`, err);
    }
  };

  return {
    createSession(scenario, seed = 1) {
      return guardTrap("sim_create", () => {
        const scenarioCode = SCENARIO_ID_CODE[scenario];
        const [lo, hi] = splitSeed(seed);
        const handle = BigInt.asUintN(64, exportsObj.sim_create(scenarioCode, lo, hi));
        if (handle === 0n) {
          throw new WasmBridgeError("CALL_FAILED", `sim_create failed: ${readLastError()}`);
        }
        return handle;
      });
    },

    createCustomSession(configJson) {
      return guardTrap("sim_create_custom", () =>
        withHostUtf8(configJson, (ptr, len) => {
          const handle = BigInt.asUintN(64, exportsObj.sim_create_custom(ptr, len));
          if (handle === 0n) {
            throw new WasmBridgeError("CALL_FAILED", `sim_create_custom failed: ${readLastError()}`);
          }
          return handle;
        }),
      );
    },

    destroySession(handle) {
      if (disposed || poisoned || handle === 0n) return;
      try {
        exportsObj.sim_destroy(handle);
      } catch {
        poisoned = true;
      }
    },

    step(handle, ticks = 1) {
      return guardTrap("sim_step", () => {
        const packed = BigInt.asUintN(64, exportsObj.sim_step(handle, Math.max(1, Math.floor(ticks))));
        if (packed === 0n) {
          throw new WasmBridgeError("CALL_FAILED", `sim_step failed: ${readLastError()}`);
        }
        return JSON.parse(readAndFree(packed)) as FramePacket;
      });
    },

    action(handle, kind, arg0 = 0, text = "") {
      return guardTrap("sim_action", () =>
        withHostUtf8(text, (ptr, len) => {
          const packed = BigInt.asUintN(
            64,
            exportsObj.sim_action(handle, ACTION_KIND_CODE[kind], arg0 >>> 0, ptr, len),
          );
          if (packed === 0n) {
            throw new WasmBridgeError("CALL_FAILED", `sim_action(${kind}) failed: ${readLastError()}`);
          }
          return JSON.parse(readAndFree(packed)) as FramePacket;
        }),
      );
    },

    inspect(handle, workflowId) {
      return guardTrap("sim_inspect", () =>
        withHostUtf8(workflowId, (ptr, len) => {
          const packed = BigInt.asUintN(64, exportsObj.sim_inspect(handle, ptr, len));
          if (packed === 0n) {
            throw new WasmBridgeError("CALL_FAILED", `sim_inspect failed: ${readLastError()}`);
          }
          return JSON.parse(readAndFree(packed)) as WorkflowInspectDetail;
        }),
      );
    },

    getStatecharts() {
      return guardTrap("sim_statecharts", () => {
        const packed = BigInt.asUintN(64, exportsObj.sim_statecharts());
        if (packed === 0n) {
          throw new WasmBridgeError("CALL_FAILED", `sim_statecharts failed: ${readLastError()}`);
        }
        return JSON.parse(readAndFree(packed)) as StatechartEntry[];
      });
    },

    dispose() {
      disposed = true;
    },
  };
}
