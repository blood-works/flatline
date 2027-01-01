#!/bin/sh
# Build from the root workspace. Only the consumer packages and portable skills ship.
set -eu
app=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$app/../.." && pwd)
mkdir "$1"
out=$(cd "$1" && pwd)
if [ -n "${2:-}" ]; then
  cp "$2" "$out/flatline"
else
  (cd "$root" && blood --frozen build flatline.dev.main --release -o "$out/flatline")
fi
cp "$app/scripts/update.sh" "$out/"
cp "$root/LICENSE-APACHE" "$root/LICENSE-MIT" "$out/"
"$out/flatline" --version > "$out/version"
python3 -I -B "$app/scripts/package.py" "$out"
