import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  checkPackageBoundaries,
  loadWorkspacePackageManifests,
  parsePackageManifest,
} from "./package-boundaries.ts";

const ROOT = resolve(import.meta.dir, "..");

describe("package-boundaries", () => {
  test("current workspace manifests satisfy all capability and dependency boundaries", () => {
    const manifests = loadWorkspacePackageManifests(ROOT);
    expect(manifests.length).toBe(16);
    expect(checkPackageBoundaries(manifests)).toEqual([]);
  });

  test("rejects capabilities or workflow dependency on pure core packages", () => {
    const state = parsePackageManifest(
      "packages/state",
      `Package {
        name: "flatline.state"
        version: "0.1.1"
        caps: [.Clock]
        deps: [ Dep { name: "flatline.workflow", source: .Path { path: "../workflow" } } ]
      }`,
    );
    const errors = checkPackageBoundaries([state]);
    expect(errors.some((e) => e.includes("pure package must declare caps: []"))).toBe(true);
    expect(errors.some((e) => e.includes("must not depend on flatline.workflow"))).toBe(true);
  });

  test("rejects direct or transitive crypto/TLS/HTTP leak into transport-free libraries", () => {
    const admin = parsePackageManifest(
      "packages/admin",
      `Package {
        name: "flatline.admin"
        version: "0.1.1"
        caps: [.Net]
        deps: [ Dep { name: "http", source: .Blood } ]
      }`,
    );
    const workflow = parsePackageManifest(
      "packages/workflow",
      `Package {
        name: "flatline.workflow"
        version: "0.1.1"
        caps: [.Clock]
        deps: [ Dep { name: "flatline.admin", source: .Path { path: "../admin" } } ]
      }`,
    );
    const errors = checkPackageBoundaries([admin, workflow]);
    expect(errors.some((e) => e.includes("boundary[flatline.workflow]") && e.includes("http"))).toBe(
      true,
    );
  });

  test("rejects AWS-LC FFI linking in flatline.store.pg", () => {
    const pgStore = parsePackageManifest(
      "packages/stores/pg",
      `Package {
        name: "flatline.store.pg"
        version: "0.1.1"
        caps: [.Clock, .Net]
        deps: [
          Dep { name: "crypto.awslc", source: .Blood, allow_ffi: true }
        ]
      }`,
    );
    const errors = checkPackageBoundaries([pgStore]);
    expect(errors.some((e) => e.includes("boundary[flatline.store.pg]") && e.includes("crypto.awslc"))).toBe(
      true,
    );
  });
});
