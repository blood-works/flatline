#!/bin/sh
# Build locally. No upload, key generation or tagging.
set -eu
seq=$1
expires=$2
key=$3
target="$(uname -s)-$(uname -m)"
out="$4/$target"
mkdir -p "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sh "$(dirname "$0")/package.sh" "$tmp/package" "${5:-}"
version=$(cat "$tmp/package/version")
COPYFILE_DISABLE=1 tar -czf "$out/$seq.tar.gz" -C "$tmp/package" .
digest=$(openssl dgst -sha256 "$out/$seq.tar.gz" | awk '{print $NF}')
printf '%s %s %s %s %s\n' "$seq" "$expires" "$target" "$version" "$digest" >"$out/manifest"
openssl dgst -sha256 -sign "$key" -out "$out/manifest.sig" "$out/manifest"
