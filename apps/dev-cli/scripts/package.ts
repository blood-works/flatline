#!/usr/bin/env bun
/** Assemble only the Flatline profiles and skills that can be installed by this CLI. */
import { copyFileSync, cpSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BLOOD, FOLDERS, SKILLS, transferSources, VERSION } from "../../../tools/agents/install.ts";

const app = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..");
const root = resolve(app, "..", "..");

const outArg = process.argv[2];
if (!outArg) {
  console.error("Usage: bun apps/dev-cli/scripts/package.ts <out-dir>");
  process.exit(1);
}
const out = resolve(outArg);

if (readFileSync(join(out, "version"), "utf8").trim() !== VERSION) {
  console.error("The developer binary and installation kit versions differ");
  process.exit(1);
}
if (readFileSync(join(root, ".agents/skills/blood/.version"), "utf8").trim() !== BLOOD) {
  console.error("The Blood skill and installation kit versions differ");
  process.exit(1);
}

const kit = join(out, "kit");
const agents = join(kit, "tools/agents");
mkdirSync(agents, { recursive: true });
copyFileSync(join(root, "tools/agents/install.ts"), join(agents, "install.ts"));
cpSync(join(root, "tools/agents/install"), join(agents, "install"), { recursive: true });
copyFileSync(join(app, "scripts/setup.ts"), join(agents, "setup.ts"));

for (const name of ["package.lock", "LICENSE-MIT", "LICENSE-APACHE"]) {
  copyFileSync(join(root, name), join(kit, name));
}
for (const source of Object.values(FOLDERS)) {
  const rel = join("packages", source);
  transferSources(join(root, rel), join(kit, rel), false);
}
for (const name of SKILLS) {
  const rel = join(".agents/skills", name);
  cpSync(join(root, rel), join(kit, rel), {
    recursive: true,
    filter: (src) => {
      const base = basename(src);
      return base !== "__pycache__" && base !== ".DS_Store" && !base.endsWith(".pyc");
    },
  });
}
