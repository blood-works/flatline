#!/bin/sh
# Installed only beside a managed binary. The verification key never comes from the feed.
set -eu
orig_path=$PATH
bun_bin=$(command -v bun 2>/dev/null || true)
for candidate in "$HOME/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun /usr/bin/bun; do
  if [ -z "$bun_bin" ] && [ -x "$candidate" ]; then bun_bin=$candidate; fi
done
PATH=/usr/bin:/bin
export PATH
umask 077
root=$1
mode=$2
cd "$root"
now=$(date +%s)
if [ "$mode" = auto ]; then
  last=$(cat last-check 2>/dev/null || echo 0)
  if [ "$((now-last))" -ge 86400 ]; then
    PATH="$orig_path" /usr/bin/nohup /bin/sh "$0" "$root" scheduled </dev/null >last-update.log 2>&1 &
  fi
  exit 0
fi
case "$mode" in scheduled|apply|check) ;; *) exit 2;; esac
# The kernel drops the exclusive lock even after a crash.
if [ "${3:-}" != locked ]; then
  [ -n "$bun_bin" ] && [ -x "$bun_bin" ] || exit 1
  exec "$bun_bin" -e '
import { dlopen, FFIType } from "bun:ffi";
import { openSync } from "node:fs";
const lib = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
});
const fd = openSync("update.lock", "a+", 0o600);
if (lib.symbols.flock(fd, 6) !== 0) process.exit(1);
const res = Bun.spawnSync(["/bin/sh", ...process.argv.slice(1), "locked"], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(res.exitCode ?? 1);
' -- "$0" "$root" "$mode"
fi
if [ "$mode" = scheduled ]; then
  last=$(cat last-check 2>/dev/null || echo 0)
  [ "$((now-last))" -ge 86400 ] || exit 0
  echo "$now" >last-check
fi
feed=$(cat feed)
case "$feed" in https://*|http://127.0.0.1:*) ;; *) exit 1;; esac
target="$(uname -s)-$(uname -m)"
work=$(mktemp -d "$root/.update.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
fetch() {
  curl -q -fsS --max-time 25 --max-filesize "$2" --url "$feed/$target/$1" --output "$work/$1"
}
fetch manifest 512
fetch manifest.sig 4096
openssl dgst -sha256 -verify release.pem -signature "$work/manifest.sig" "$work/manifest" >/dev/null
read -r seq expires platform version digest extra <"$work/manifest"
[ -z "$extra" ] && [ "$platform" = "$target" ] || exit 1
grep -Eq '^[1-9][0-9]{0,11} [1-9][0-9]{0,11} [A-Za-z0-9_-]+ [0-9]+\.[0-9]+\.[0-9]+ [0-9a-f]{64}$' "$work/manifest"
[ "$expires" -gt "$now" ] || exit 1
active=0
if [ -L current ]; then active=$(cat current/sequence); fi
[ "$seq" -ge "$active" ] || exit 1
if [ "$seq" -eq "$active" ]; then
  cmp -s "$work/manifest" current/manifest
  echo '{"update":"current"}'
  exit 0
fi
if [ "$mode" = check ]; then
  printf '{"available":"%s","sequence":%s}\n' "$version" "$seq"
  exit 0
fi
fetch "$seq.tar.gz" 67108864
actual=$(openssl dgst -sha256 "$work/$seq.tar.gz" | awk '{print $NF}')
[ "$actual" = "$digest" ] || exit 1
mkdir "$work/new"
tar -xzf "$work/$seq.tar.gz" -C "$work/new"
[ "$(cat "$work/new/version")" = "$version" ]
[ "$("$work/new/flatline" --version)" = "$version" ]
"$work/new/flatline" --json recommend --in-memory "repeat events" >/dev/null
test -f "$work/new/kit/tools/agents/setup.ts" || test -f "$work/new/kit/tools/agents/setup.py"
test -f "$work/new/update.sh"
echo "$seq" > "$work/new/sequence"
cp "$work/manifest" "$work/new/manifest"
touch "$work/new/managed"
release="releases/$seq-$digest"
if [ -d "$release" ]; then
  # Recover a verified stage left behind just before the pointer change.
  diff -qr "$release" "$work/new" >/dev/null
else
  mv "$work/new" "$release"
fi
activate() {
  ln -s "$1" "$work/link"
  case "$(uname -s)" in
    Darwin) mv -fh "$work/link" "$2" ;;
    Linux) mv -Tf "$work/link" "$2" ;;
    *) exit 1 ;;
  esac
}
if [ -L current ]; then activate "$(readlink current)" previous; fi
activate "$release" current
echo "$now" >last-check
printf '{"installed":"%s","sequence":%s}\n' "$version" "$seq"
