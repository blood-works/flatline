#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
OUT_FILE="${1:-$ROOT_DIR/apps/web/public/flatline_sim.wasm}"
mkdir -p "$(dirname "$OUT_FILE")"

find_wasm_ld() {
  if [[ -n "${BLOOD_WASM_LD:-}" && -x "${BLOOD_WASM_LD}" ]]; then
    echo "$BLOOD_WASM_LD"
    return 0
  fi
  if command -v wasm-ld >/dev/null 2>&1; then
    command -v wasm-ld
    return 0
  fi
  for cand in /opt/homebrew/opt/lld/bin/wasm-ld /usr/local/opt/lld/bin/wasm-ld; do
    if [[ -x "$cand" ]]; then
      echo "$cand"
      return 0
    fi
  done
  echo "error: wasm-ld not found (install lld or set BLOOD_WASM_LD)" >&2
  return 1
}

find_wasm_cc() {
  if [[ -n "${BLOOD_CC:-}" && -x "${BLOOD_CC}" ]]; then
    if "$BLOOD_CC" --print-targets 2>/dev/null | grep -q 'wasm32'; then
      echo "$BLOOD_CC"
      return 0
    fi
  fi
  for cand in /opt/homebrew/opt/llvm/bin/clang /usr/local/opt/llvm/bin/clang "$(command -v clang || true)"; do
    if [[ -n "$cand" && -x "$cand" ]]; then
      if "$cand" --print-targets 2>/dev/null | grep -q 'wasm32'; then
        echo "$cand"
        return 0
      fi
    fi
  done
  echo "error: wasm32-capable clang not found (install llvm or set BLOOD_CC)" >&2
  return 1
}

WASM_LD="$(find_wasm_ld)"
WASM_CC="$(find_wasm_cc)"

echo "Using BLOOD_WASM_LD=$WASM_LD"
echo "Using BLOOD_CC=$WASM_CC"

cd "$ROOT_DIR"
BLOOD_WASM_LD="$WASM_LD" BLOOD_CC="$WASM_CC" \
  blood --frozen build flatline.sim.wasm \
  --target wasm32-unknown-unknown \
  --emit cdylib \
  --release \
  -o "$OUT_FILE"

RAW_BYTES="$(wc -c < "$OUT_FILE" | tr -d ' ')"
GZIP_BYTES="$(gzip -9 -c "$OUT_FILE" | wc -c | tr -d ' ')"
echo "Built $OUT_FILE: raw=${RAW_BYTES} bytes, gzip=${GZIP_BYTES} bytes"
