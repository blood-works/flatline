import {
  accessSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

import {
  BLOOD,
  DISCOVERY,
  FOLDERS,
  type InitArgs,
  type InstallArgs,
  MARK,
  ROOT,
  SKILLS,
  VERSION,
} from "./constants.ts";
import {
  checkVersion,
  expandUser,
  guidance,
  guidePath,
  isDir,
  isFile,
  require,
  resolvePath,
  run,
  safePath,
  transferSources,
  walkFiles,
  withTransaction,
} from "./fs-utils.ts";
import { configureHooks } from "./hooks.ts";
import { escapeRegExp, extend, listField, locked, members, seedLock, verify } from "./manifest.ts";

export function install(args: InstallArgs): Record<string, unknown> {
  checkVersion(ROOT);
  const prefix = resolvePath(expandUser(args.prefix));
  const kit = safePath(prefix, "share/flatline");
  const binary = safePath(prefix, "bin/flatline");
  const skills = resolvePath(expandUser(args.skillsDir));
  const discovery = DISCOVERY.map((name) => safePath(skills, name));
  const kitMark = join(kit, MARK);
  const owned =
    isFile(kitMark) &&
    (JSON.parse(readFileSync(kitMark, "utf8")) as Record<string, unknown>).binary === binary;
  require(
    owned || !(existsSync(kit) || existsSync(binary)),
    "A different CLI or kit already exists. Choose a clean --prefix.",
  );
  for (const folder of discovery) {
    const folderMark = join(folder, MARK);
    require(
      !existsSync(folder) ||
        (isFile(folderMark) &&
          (JSON.parse(readFileSync(folderMark, "utf8")) as Record<string, unknown>).kit === kit),
      `Existing discovery skill is unmanaged at ${folder}`,
    );
  }

  const stage = mkdtempSync(join(tmpdir(), "flatline-install-"));
  try {
    const exe = join(stage, "flatline");
    if (args.binary) {
      copyFileSync(resolvePath(args.binary), exe);
    } else {
      run(ROOT, "blood", "pkg", "fetch");
      run(ROOT, "blood", "--frozen", "build", "flatline.cli.main", "-o", exe);
    }
    require(run(stage, exe, "--version").trim() === VERSION, "CLI version mismatch");
    const sample = JSON.parse(
      run(stage, exe, "--json", "recommend", "approval lifecycle"),
    ) as Record<string, unknown>;
    require(sample.blood === BLOOD && sample.approach === "state", "CLI discovery probe failed");

    const payload = join(stage, "kit");
    mkdirSync(payload, { recursive: true });
    for (const rel of [
      "workspace.blood",
      "package.lock",
      "blood-lint.json",
      "LICENSE-MIT",
      "LICENSE-APACHE",
      "tools/agents/install.ts",
      "tools/agents/codex_hook.ts",
      "apps/web/public/flatline.json",
    ]) {
      const destFile = join(payload, rel);
      mkdirSync(dirname(destFile), { recursive: true });
      copyFileSync(join(ROOT, rel), destFile);
    }
    cpSync(join(ROOT, "tools/agents/install"), join(payload, "tools/agents/install"), {
      recursive: true,
    });
    for (const name of members(readFileSync(join(ROOT, "workspace.blood"), "utf8"))) {
      transferSources(join(ROOT, name), join(payload, name));
    }
    for (const name of SKILLS) {
      cpSync(join(ROOT, ".agents/skills", name), join(payload, ".agents/skills", name), {
        recursive: true,
      });
    }

    const record: Record<string, unknown> = {
      flatline: VERSION,
      blood: BLOOD,
      binary,
      kit,
      discovery,
    };
    const markBytes = Buffer.from(JSON.stringify(record, null, 2) + "\n", "utf8");
    writeFileSync(join(payload, MARK), markBytes);

    withTransaction((write) => {
      if (args.guideDir) {
        const path = guidePath(args.guideDir);
        record.guide = path;
        write(path, guidance(path));
      }
      for (const file of walkFiles(payload)) {
        write(safePath(kit, relative(payload, file)), readFileSync(file));
      }
      write(binary, readFileSync(exe), 0o755);
      for (const folder of discovery) {
        const skill = join(payload, ".agents/skills", basename(folder));
        for (const file of walkFiles(skill)) {
          write(safePath(folder, relative(skill, file)), readFileSync(file));
        }
        write(join(folder, MARK), readFileSync(join(payload, MARK)));
      }
      if (!args.noCodexHooks) {
        record.codex_hooks = configureHooks(args, kit, write);
      }
    });

    return record;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function initialise(args: InitArgs): Record<string, unknown> {
  const target = resolvePath(expandUser(args.project), true);
  require(isFile(join(target, "package.blood")), "Use --project with a Blood package directory");

  let root = target;
  {
    let cur = target;
    while (true) {
      if (isFile(join(cur, "workspace.blood"))) {
        root = cur;
        break;
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  const app = relative(root, target) || ".";
  const work = safePath(root, "workspace.blood");
  let workspace = existsSync(work)
    ? readFileSync(work, "utf8")
    : 'Workspace {\n    members: [\n        "."\n    ]\n}\n';
  const original = members(workspace);
  require(original.includes(app), "Target must be an explicit member of this workspace");

  let manifest = readFileSync(safePath(root, join(app, "package.blood")), "utf8");
  const nameMatch = manifest.match(/\bname\s*:\s*"([\w.]+)"/);
  require(nameMatch && !nameMatch[1]!.startsWith("flatline."), "Choose an application package");
  for (const pinMatch of (workspace + manifest).matchAll(/\btoolchain\s*:\s*"([^"]+)"/g)) {
    const pin = pinMatch[1]!;
    require(pin === BLOOD, "Incompatible toolchain pin " + pin);
  }
  checkVersion(root);

  if (args.profile === "guide") {
    const path = guidePath(target);
    const data = guidance(path);
    const changed = !existsSync(path) || Buffer.compare(readFileSync(path), data) !== 0 ? 1 : 0;
    if (!args.dryRun && changed) {
      withTransaction((write) => {
        write(path, data);
      });
    }
    return {
      flatline: VERSION,
      blood: BLOOD,
      project: target,
      packages: [],
      guide: path,
      files_changed: args.dryRun ? 0 : changed,
      planned_files: changed,
      dry_run: args.dryRun,
      checked: false,
      smoke_tests: 0,
    };
  }

  const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "blood/v1/pkgs");
  const bloodEnv: Record<string, string> = {};
  if (isAbsolute(cache) && isDir(cache) && !("BLOOD_PKG_CACHE" in process.env)) {
    process.env.BLOOD_PKG_CACHE = cache;
    try {
      accessSync(cache, constants.W_OK);
    } catch {
      bloodEnv.BLOOD_PKG_CACHE = cache;
    }
  }

  if (!/\btoolchain\s*:/.test(workspace)) {
    const end = workspace.lastIndexOf("}");
    workspace = workspace.slice(0, end) + `\n    toolchain: "${BLOOD}"\n}\n`;
  }

  const requested = new Set(args.profile.split(","));
  const validProfiles = Object.keys(FOLDERS);
  require(
    [...requested].every((p) => p in FOLDERS),
    "Unknown profile. Choose " + validProfiles.join(", "),
  );
  requested.add("state");
  if (requested.has("sqlite") || requested.has("runner") || requested.has("pg")) {
    requested.add("workflow");
  }

  const vendor = "vendor/flatline";
  const existingLock = safePath(root, "package.lock");
  const before = existsSync(existingLock) ? locked(readFileSync(existingLock, "utf8")) : {};
  const planned = new Map<string, { prior: Buffer | null; data: Buffer }>();

  const plan = (rel: string, data: Buffer): void => {
    const path = safePath(root, rel);
    const prior = existsSync(path) ? readFileSync(path) : null;
    if (prior === null || Buffer.compare(prior, data) !== 0) {
      planned.set(path, { prior, data });
    }
  };

  const stage = mkdtempSync(join(tmpdir(), "flatline-init-"));
  let packages: string[] = [];
  let missingCaps: string[] = [];

  try {
    for (const licence of ["LICENSE-MIT", "LICENSE-APACHE"]) {
      const data = readFileSync(join(ROOT, licence));
      const old = safePath(root, join(vendor, licence));
      require(
        !existsSync(old) || Buffer.compare(readFileSync(old), data) === 0,
        `Different licence at ${old}`,
      );
      plan(join(vendor, licence), data);
    }
    for (const member of original) {
      transferSources(safePath(root, member), join(stage, member));
    }
    seedLock(stage, existingLock);

    const deps: string[] = [];
    const extra: string[] = [];
    const caps = new Set<string>();
    packages = [];

    for (const [profile, source] of Object.entries(FOLDERS)) {
      if (!requested.has(profile)) continue;
      const rel = join(vendor, source);
      const out = join(stage, rel);
      transferSources(join(ROOT, "packages", source), out, false);
      for (const stagedPath of walkFiles(out)) {
        const relFile = relative(out, stagedPath);
        const stagedBytes = readFileSync(stagedPath);
        const old = safePath(root, join(rel, relFile));
        require(
          !existsSync(old) || Buffer.compare(readFileSync(old), stagedBytes) === 0,
          `Different vendored source at ${old}`,
        );
        plan(join(rel, relFile), stagedBytes);
      }
      if (!original.includes(rel)) {
        extra.push(JSON.stringify(rel));
      }
      const pkgText = readFileSync(join(out, "package.blood"), "utf8");
      const pkgMatch = pkgText.match(/name: "([^"]+)"/);
      require(pkgMatch, "Missing package name in " + rel);
      const pkgName = pkgMatch[1]!;
      packages.push(pkgName);
      const ceilingMatch = pkgText.match(/\bcaps: (\[[^\]]*\])/);
      require(ceilingMatch, "Missing caps in " + rel);
      const ceiling = ceilingMatch[1]!;
      for (const capMatch of ceiling.matchAll(/\.\w+/g)) {
        caps.add(capMatch[0]);
      }
      const relToTarget = relative(target, join(root, rel)) || ".";
      if (new RegExp(`\\bname\\s*:\\s*"${escapeRegExp(pkgName)}"`).test(manifest)) {
        require(
          manifest.includes(`path: "${relToTarget}"`),
          "Existing dependency has another source for " + pkgName,
        );
      } else {
        deps.push(
          `Dep { name: "${pkgName}", source: .Path { path: "${relToTarget}" }, caps: ${ceiling} }`,
        );
      }
    }

    workspace = extend(workspace, "members", extra);
    if (requested.has("pg") && !/via:\s*\["pg",\s*"tls\.io"\]/.test(workspace)) {
      workspace = extend(workspace, "grants", [
        'Grant { source: .Blood, via: ["pg", "tls.io"], caps: [.Fs, .Net] }',
      ]);
    }
    manifest = extend(manifest, "deps", deps);
    const current = listField(manifest, "caps");
    const existingCapsText = current ? manifest.slice(current.end).split("]", 1)[0]! : "";
    const existingCaps = new Set(
      [...existingCapsText.replace(/\/\/[^\n]*/g, "").matchAll(/\.\w+/g)].map((m) => m[0]),
    );
    const missingSet = new Set([...caps].filter((c) => !existingCaps.has(c)));
    if (missingSet.size > 0 && !current && /\bentry\s*:/.test(manifest)) {
      missingSet.add(".Stdio"); // Keep the greeting executable created by blood new usable.
    }
    missingCaps = [...missingSet].sort();
    manifest = extend(manifest, "caps", missingCaps);

    for (const [relPath, text] of [
      ["workspace.blood", workspace],
      [join(app, "package.blood"), manifest],
    ] as const) {
      writeFileSync(join(stage, relPath), text, "utf8");
      plan(relPath, Buffer.from(text, "utf8"));
    }

    run(stage, "blood", "pkg", "lock", "--offline");
    const lock = readFileSync(join(stage, "package.lock"), "utf8");
    const after = locked(lock);
    require(
      Object.entries(before).every(([k, v]) => after[k] === v),
      "Would replace existing locked dependencies",
    );
    const pins = locked(readFileSync(join(ROOT, "package.lock"), "utf8"));
    require(
      Object.entries(after).every(([k, v]) => !(k in pins) || pins[k] === v),
      "Dependency conflicts with the tested release",
    );
    plan("package.lock", Buffer.from(lock, "utf8"));

    verify(stage, app, nameMatch[1]!);

    for (const skill of SKILLS) {
      const base = join(".agents/skills", skill);
      const localSkill = safePath(root, base);
      if (existsSync(localSkill)) {
        require(isFile(join(root, base, "SKILL.md")), "Incomplete local skill " + skill);
        if (skill === "blood") {
          require(
            readFileSync(join(root, base, ".version"), "utf8").trim() === BLOOD,
            "Incompatible local Blood skill",
          );
        }
        continue;
      }
      for (const file of walkFiles(join(ROOT, base))) {
        plan(relative(ROOT, file), readFileSync(file));
      }
    }

    if (!args.dryRun && planned.size > 0) {
      withTransaction((write) => {
        for (const [path, { prior, data }] of planned.entries()) {
          const currentBytes = existsSync(path) ? readFileSync(path) : null;
          const same =
            prior === null
              ? currentBytes === null
              : currentBytes !== null && Buffer.compare(currentBytes, prior) === 0;
          require(same, `Concurrent edit at ${path}`);
          write(path, data);
        }
        run(root, "blood", "--frozen", "check");
      });
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }

  return {
    flatline: VERSION,
    blood: BLOOD,
    project: target,
    packages,
    added_caps: missingCaps,
    skills: [...SKILLS],
    dry_run: args.dryRun,
    files_changed: args.dryRun ? 0 : planned.size,
    planned_files: planned.size,
    manifests: [...planned.keys()]
      .filter((p) => {
        const name = basename(p);
        return name === "package.blood" || name === "workspace.blood" || name === "package.lock";
      })
      .map((p) => relative(root, p)),
    checked: true,
    smoke_tests: 1,
    blood_env: bloodEnv,
  };
}
