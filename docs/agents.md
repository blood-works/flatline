# Use Flatline in a Blood project

## Install the developer CLI

```sh
curl -fsSL https://flatline-erp.up.railway.app/install.sh | sh
```

Flatline CLI 0.1.0 supports macOS on Apple silicon and glibc Linux on ARM64 and x86-64. Use curl, OpenSSL, tar and Python 3.10 or newer. The installer puts the command in `~/.local/bin` and keeps the release under `~/.local/share/flatline-cli`. If the shell cannot find it, run `export PATH="$HOME/.local/bin:$PATH"`. The installer leaves existing executables and shell configuration alone.

## Ask for a recommendation

```sh
flatline --version
flatline --json recommend --in-memory "A second click must cancel a pending selection"
```

Recommendations run locally without a compiler or an account. Keep simple predicates in Blood. Use `flatline.state` when the next action depends on previous events. For work that must survive a restart, choose a workflow with a durable store.

From a Blood 0.0.28 workspace with Clang 16 or newer, preview the project changes before applying them.

```sh
flatline --json init --profile state --dry-run
```

Check the packages and capabilities. To apply the changes, repeat the command without `--dry-run`. Add a test for a repeated event and run `blood --frozen check` and `blood --frozen test`.

## Check the release

Run `flatline update --check` to check for a newer release. The managed CLI also checks for updates automatically. The installer downloads the public key over HTTPS from the portal and retains it for updates. It verifies each signed manifest and the archive's SHA-256 digest before activation.

The [release files](https://github.com/blood-works/flatline/releases/tag/cli-v0.1.0) include the public key, individual platform manifests, detached signatures and archives. Compare the SHA-256 digest of `cli-release.pub` with `cbc283d5ed47dc4a9be0cfbe19fb27bf1924637fb223472e1a2c073317ca520c`.
