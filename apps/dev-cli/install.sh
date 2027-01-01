#!/bin/sh
# Run from a trusted checkout or unpacked bootstrap with its pinned public key.
set -eu
umask 077
cd "$(dirname "$0")"
prefix=${PREFIX:-"$HOME/.local"}
case "$prefix" in /*) ;; *) echo "PREFIX must be absolute" >&2; exit 1;; esac
mkdir -p "$prefix/bin" "$prefix/share"
root="$prefix/share/flatline-cli"
bin="$prefix/bin/flatline"
if [ -e "$bin" ] || [ -L "$bin" ]; then
  echo "Already installed at $bin. Use a different PREFIX or run flatline update." >&2
  exit 1
fi
if [ -n "${FLATLINE_FEED:-}" ]; then
  test -r "${FLATLINE_RELEASE_KEY:?Supply a trusted release public key}"
fi
destination=$root
if [ -e "$destination" ] || [ -L "$destination" ]; then
  echo "Review existing installation at $destination" >&2
  exit 1
fi
stage=$(mktemp -d "$prefix/share/.flatline.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
root=$stage
mkdir "$root/releases"
if [ -n "${FLATLINE_ORIGIN:-}" ]; then printf '%s\n' "$FLATLINE_ORIGIN" >"$root/origin"; fi
if [ -n "${FLATLINE_FEED:-}" ]; then
  cp "$FLATLINE_RELEASE_KEY" "$root/release.pem"
  printf '%s\n' "$FLATLINE_FEED" >"$root/feed"
  sh "$PWD/scripts/update.sh" "$root" apply
else
  sh scripts/package.sh "$root/releases/local"
  touch "$root/releases/local/managed"
  echo 0 >"$root/releases/local/sequence"
  ln -s releases/local "$root/current"
fi
mv "$stage" "$destination"
trap - EXIT
ln -s "$destination/current/flatline" "$bin"
printf 'Installed %s\nRun "%s" setup --dry-run to preview agent setup.\n' "$bin" "$bin"
