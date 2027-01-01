import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Inspect the production build through Vessel's CLI. test-portal exercises the
// matching filtered responses and invalid-filter status on a running server.
function explain(path) {
  const vessel = fileURLToPath(new URL("../../../node_modules/.bin/vessel", import.meta.url));
  const report = execFileSync(process.execPath, [vessel, "explain", path, "--json"], {
    cwd: new URL("../../../", import.meta.url),
    encoding: "utf8",
  });
  return JSON.parse(report).build;
}

const catalogue = "/statecharts/catalogue";

test("canonical catalogue and search pages ship prebuilt HTML without client code", () => {
  for (const path of ["/search", catalogue, catalogue + "/sync", catalogue + "/ofbiz"]) {
    const page = explain(path);
    assert.equal(page.mode, "production", path);
    assert.equal(page.route, path);
    assert.equal(page.prerender?.eligible, true, path);
    assert.equal(page.browser.mode, "html", path);
    assert.equal(page.browser.wireBytesWithGzip, 0, path);
  }
});

test("search, filters and pagination always reach the live loader", () => {
  for (const path of [
    "/search?q=retry&page=1",
    catalogue + "?q=lost+debit&industry=Payments",
    catalogue + "/ofbiz?kind=services&q=updateRequirement",
    catalogue + "/ofbiz?offset=25",
    catalogue + "/ofbiz?scope=unrecognised",
  ]) {
    const page = explain(path);
    assert.equal(page.loader, true, path);
    assert.equal(page.prerender?.eligible, false, path);
  }
});
