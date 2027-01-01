# Shared Simulation Core Guide

Scope: `packages/sim-core/` (`flatline.sim.core`, `caps: [.Clock, .Scheduler]`, `test_caps: [.Clock, .Scheduler]`) and its WASM ABI boundary in `packages/sim-wasm/` (`flatline.sim.wasm`, `caps: [.Clock, .Scheduler]`). Read [root AGENTS.md](../../AGENTS.md) and [packages/AGENTS.md](../AGENTS.md) first.

Both `flatline.sim.core` and `flatline.sim.wasm` stay free of crypto, TLS, HTTP, filesystem, and TUI dependencies so the exact same simulation kernel runs natively and in the browser.

## Core responsibilities and invariants

`packages/sim-core/` owns the shared simulation flows, world state, oracle, and interactive session used by both `apps/sim/` and the browser WASM bundle:

- **4 workflow families:** `PaymentSagaMachine`, `OrderFulfillmentMachine`, `DocPipelineMachine`, and `BatchParentMachine`/`BatchChildMachine` (`packages/sim-core/flows/order.blood`).
- **6 continuous invariants:**
  1. `no_double_execution` — no committed side effect runs twice for the same intent.
  2. `money_conserved` — total funds stay conserved across all accounts.
  3. `inventory_conserved` — stock stays conserved across all SKUs.
  4. `unknown_outcome_soundness` — crashed or expired `InFlight` intents park in `UnknownOutcome` until explicit reconciliation.
  5. `store_invariants` — durable store state, audit, and outbox rules hold at every step.
  6. `liveness_drained` — once faults clear, runnable work drains cleanly.
- **Frame & session contract:** When changing session frames, crash/reconcile/replay behavior (`packages/sim-core/session/chaos.blood`), or oracle checks (`packages/sim-core/oracle/verify.blood`), verify compatibility with both `apps/web/src/engine/contracts.ts` and `apps/sim/live/http_routes.blood`.

## WASM ABI boundary

`packages/sim-wasm/` exports `flatline_sim_*` and `sim_*` symbols (`packages/sim-wasm/package.blood`) backed by `error_slot.c`:

- Whenever changing buffer ownership, error reporting, exported signatures, or session handle lifetimes, inspect `packages/sim-wasm/lib.blood`, `packages/sim-wasm/error_slot.c`, and `apps/web/src/engine/wasmBridge.ts` together.
- Keep `packages/sim-wasm/` free of host `.Fs`/`.Net`/`.Random`/crypto/TLS capabilities so wasm32 linking succeeds cleanly.

## Verification commands

Run from the repository root:

```sh
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/sim-core packages/sim-wasm
BLOOD_TEST_VM=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test packages/sim-core
bash apps/web/scripts/build/build-wasm.sh
bun apps/web/scripts/tests/portal/test-wasm-abi.mjs
```

WASM builds require `wasm32`-capable Clang and `wasm-ld`. For browser/proxy contract checks see [apps/web/AGENTS.md](../../apps/web/AGENTS.md); for native VOPR and `SimFs` runs see [apps/sim/AGENTS.md](../../apps/sim/AGENTS.md).
