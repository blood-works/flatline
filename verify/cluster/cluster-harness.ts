/** Shared zero-dependency Bun harness utilities for P3 cluster verification. */
export {
  BIAS,
  canonicalDigest,
  CHARGE,
  deepEqual,
  ensureParent,
  normalizeInt,
  normalizeValue,
  prettyCanonical,
  PROTOCOL_TABLES,
  resolveFixturePath,
  ROOT,
  sameFile,
  sha256Hex,
  SHIP,
  TABLES,
  TICK,
  unpack,
} from "./harness/metrics.ts";
export {
  copyDb,
  dbSnapshot,
  Gateway,
  isPgUrl,
  pgArgs,
  sqlExec,
  withPostgres,
} from "./harness/store.ts";
export {
  buildFaultWriter,
  LineChild,
  Trial,
  withPrepared,
} from "./harness/nodes.ts";
export {
  ADMIN,
  cleanDemoEnv,
  COMPLETE,
  completed,
  httpRequest,
  PARKED,
  refuseOpen,
  RESOLVE,
  submitOrder,
  verifyBinding,
  waitFor,
  withDemo,
} from "./harness/demo.ts";
