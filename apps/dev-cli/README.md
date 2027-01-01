# Flatline CLI

The developer client builds as `flatline.dev.main` in the [root workspace](../../workspace.blood) for Flatline 0.1.1 and Blood 0.0.28. The [operator CLI](../cli/) has a separate entry point, `flatline.cli.main`. Both are development versions. The free account connects the CLI and agents to a read-only hosted catalogue. Local recommendations and project installation work without an account.

## Install the Flatline CLI

```sh
curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh
```

On Apple silicon Macs and glibc Linux (ARM64 or x86-64), this installs the signed CLI in `~/.local/bin` without sudo. Run `flatline setup` when you want to connect Codex and the free catalogue.

The installer uses curl, OpenSSL, tar and Bun 1.5 or newer. It leaves existing executables and your shell configuration alone. Add `~/.local/bin` to PATH if needed.

## Install from a trusted checkout

Run the build and packaging commands from the repository root. Use macOS or Linux with Blood 0.0.28, Clang 16+, Bun 1.5+, system curl and OpenSSL. Linux needs Secret Service and secret-tool. macOS uses Keychain. Signed binaries skip the compiler requirement for account, docs, MCP and recommendation commands.

```sh
blood pkg fetch
export PREFIX="$HOME/.local/flatline-dev"
export FLATLINE_ORIGIN="https://your-catalogue.example"
sh apps/dev-cli/install.sh
export PATH="$PREFIX/bin:$PATH"
flatline --version
flatline setup --dry-run
flatline setup
flatline doctor --json
```

Replace the example origin with the configured portal. For a local instance use http://localhost:41795. The installer refuses to overwrite another binary. Keep the existing database operator on a separate path. Run the new executable by absolute path if both are installed.

Enter your email address and, optionally, a company name. Verify the email with the eight-digit code, then create a passkey using your device’s biometrics or PIN. Only the passkey signs you in. Approve the displayed code at /connect within ten minutes. Anyone with your passkey can approve a client. Keep a synced or recoverable passkey. There is no password or email recovery. Revoke individual grants on the website or run `flatline logout`. Device credentials expire after 30 days. Remote MCP clients have their own OAuth consent and rotating refresh tokens.

## Agent setup

Setup checks the local Codex CLI, registers `flatline mcp serve` by absolute path, links five matching skills, merges discovery hooks and tests the catalogue. Review new hooks with `/hooks` in Codex and restart the agent session. Trust stays with the user. No repository instructions are edited. `flatline mcp remove` removes matching registrations and links. It leaves credentials alone. Run `flatline login` for CLI-only access. Other hosts can use the same stdio command or the website's /mcp endpoint.

The Blood entrypoint uses cli.Command, mcp.Session and mcp.stdio. The offline hook reads a bounded input and emits fixed guidance without including prompt content. The setup machine accepts access, registration and lookup receipts in order. A SQLite workflow journals those checkpoints. After interruption it rechecks the actual registration before attempting a change. Conflicting registrations require review. No grant is stored in the journal or Codex configuration.

Bun TypeScript ([`scripts/setup.ts`](scripts/setup.ts)) handles edits to Codex JSON and Blood manifests in the packaged host adapter. Init uses an isolated staging directory, checks pinned dependencies, runs a Blood smoke test and refuses conflicting sources. The installed kit is self-contained. The [packaging script](scripts/package.ts) copies selected libraries from `packages/` and skills from `.agents/skills/` into the kit. Run `bun --cwd apps/web run catalogue:generate` from the repository root to refresh the shared recommendations and examples.

```sh
flatline --json recommend "calculate a discount"
flatline recommend --in-memory "guard repeated button presses"
flatline --json recommend "sync orders after duplicate webhooks"
flatline init --profile state --project ./app --dry-run
flatline init --profile state --project ./app
flatline auth status --json
flatline docs search retry
flatline catalogue search backoff
flatline catalogue show resilience.backoff
flatline catalogue scenario resilience.backoff
flatline catalogue verify resilience.backoff
```

Verify returns test selectors and evidence. It does not execute the tests. Review arguments against the matching source. Avoid private data in hosted searches. Errors go to stderr. MCP stdout carries protocol messages alone.

## Release and automatic updates

Build a platform feed from a clean trusted checkout with a private RSA signing key kept outside the repository. Pass a monotonically increasing integer and a Unix expiry. Never reuse an existing sequence. Publish the archive first and the signed manifest last on an HTTPS host. Keep the verification key on a separate trusted distribution channel. Keep signing keys outside the checkout. CI uses temporary keys for its upgrade tests.

```sh
sh apps/dev-cli/scripts/release.sh "$SEQUENCE" "$EXPIRY" "$SIGNING_KEY" "$PWD/build/cli-feed"
FLATLINE_FEED="$RELEASE_URL" FLATLINE_RELEASE_KEY="$VERIFIED_PUBLIC_KEY" sh apps/dev-cli/install.sh
flatline update --check
flatline update
```

Feed installations check in the background at most daily on docs, catalogue, auth status or doctor. Updates take effect on the next launch. Set FLATLINE_NO_UPDATE=1 or CI=1 to disable automatic checks. Ordinary source installs without a feed remain unmanaged for updates. The Unix updater locks per install, verifies the signed target, expiry, sequence and SHA-256 before extraction, smoke tests the candidate, and atomically switches current. Previous points to the last release. Keep old releases while any clients are running. Recovery from a bad release requires a corrected build with a higher signed sequence. This first implementation has a single pinned key. Rotation needs a new trusted bootstrap.

The [portal build](../../docs/vessel.md#before-publishing-the-developer-cli-installer) mirrors the release from GitHub. Regenerate the installer after changing its source with `sh apps/dev-cli/scripts/bootstrap.sh > apps/web/public/install.sh`.

For a new CLI release, publish each `build/cli-feed/<target>/<sequence>.tar.gz` as `flatline-cli-<target>-<version>.tar.gz` under the GitHub tag `cli-v<version>`. Use the exact platform names `Darwin-arm64`, `Linux-aarch64` and `Linux-x86_64`. Copy only each signed `manifest` and `manifest.sig` into `apps/web/public/cli/<target>/`. The existing public verification key lives at `apps/web/public/cli-release.pub`. Run `sh apps/web/scripts/fetch-cli.sh` and `bun apps/web/scripts/test-cli.ts` before rebuilding the portal. The original sequence 1 expires on 30 June 2027. Publish a new version and sequence before then.

Use FLATLINE_CONFIG_DIR for a private absolute directory, defaulting to ~/.flatline-cli. Only on disposable machines without an OS credential store, opt into plaintext storage with FLATLINE_FILE_STORE=1. The directory must have mode 0700. Setup passes only the profile path and storage choice to Codex. Do not put tokens in environment variables, hook commands or project files.

## Verification

```sh
blood --frozen check
blood --frozen lint
blood --frozen lint --dead apps/dev-cli
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test apps/dev-cli
BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --engine vm apps/dev-cli
OUT="$(mktemp -d)"
blood --frozen build flatline.dev.main -o "$OUT/flatline"
bun apps/dev-cli/tests/update.ts "$OUT/flatline"
bun apps/dev-cli/tests/project.ts "$OUT/flatline"
```

The dead-code check targets the client because the shipped library exposes a broader public API. The acceptance test uses Codex, Node, Bun and the portal in this checkout. The portal runner creates its own disposable database, SMTP sink and WebAuthn fixture. It creates a real local account, simulates a lost Codex registration reply, checks MCP through Codex app-server, initializes a new Blood package and revokes access.

```sh
CLI_PROJECT="$PWD/apps/dev-cli"
bash apps/web/scripts/build-wasm.sh
cd apps/web
bun install --frozen-lockfile
bun run build
FLATLINE_ACCEPTANCE_RUNNER="$CLI_PROJECT/tests/acceptance.ts" \
FLATLINE_ACCEPTANCE_CLI="$OUT/flatline" bun run test:access
```
