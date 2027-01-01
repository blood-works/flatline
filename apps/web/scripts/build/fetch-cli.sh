#!/bin/sh
# Mirror only verified release archives into the production portal image.
set -eu
cd "$(dirname "$0")/../../public"
origin=https://github.com/blood-works/flatline/releases/download
for target in Darwin-arm64 Linux-aarch64 Linux-x86_64; do
    dir="cli/$target"
    openssl dgst -sha256 -verify cli-release.pub -signature "$dir/manifest.sig" "$dir/manifest"
    grep -Eq '^[1-9][0-9]{0,11} [1-9][0-9]{0,11} [A-Za-z0-9_-]+ [0-9]+\.[0-9]+\.[0-9]+ [0-9a-f]{64}$' "$dir/manifest"
    read -r seq expires platform version digest < "$dir/manifest"
    test "$platform" = "$target"
    test "$expires" -gt "$(date +%s)"
    file="$dir/$seq.tar.gz"
    if [ -f "$file" ] && [ "$(openssl dgst -sha256 "$file" | awk '{print $NF}')" = "$digest" ]; then
        continue
    fi
    curl -q -fsSL --proto '=https' --retry 3 --max-time 90 --max-filesize 67108864 \
        "$origin/cli-v$version/flatline-cli-$target-$version.tar.gz" -o "$file.part"
    test "$(openssl dgst -sha256 "$file.part" | awk '{print $NF}')" = "$digest"
    mv "$file.part" "$file"
done
