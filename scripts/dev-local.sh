#!/usr/bin/env bash
set -euo pipefail

MODE="serve"
HOST="${FLATLINE_HOST:-127.0.0.1}"
PORT="${PORT:-8081}"
SQLITE_PATH="${FLATLINE_SQLITE_PATH:-/tmp/flatline-live-mesh.db}"
PG_URL="${FLATLINE_PG_URL:-}"
INTERVAL_MS="${FLATLINE_PRODUCER_INTERVAL_MS:-1500}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --mode)
            MODE="$2"
            shift 2
            ;;
        --host)
            HOST="$2"
            shift 2
            ;;
        --port)
            PORT="$2"
            shift 2
            ;;
        --sqlite)
            SQLITE_PATH="$2"
            shift 2
            ;;
        --pg)
            PG_URL="$2"
            shift 2
            ;;
        --interval-ms)
            INTERVAL_MS="$2"
            shift 2
            ;;
        -h|--help)
            cat <<'EOF'
Usage: scripts/dev-local.sh [--mode serve|mesh] [--host ADDR] [--port PORT] [--sqlite PATH | --pg URL] [--interval-ms MS]

Modes:
  serve  Single-process local mesh (hub + worker-alpha + worker-beta + local producer) on SQLite or Postgres
  mesh   Multi-process mesh (hub + worker-alpha + worker-beta + producer) sharing $FLATLINE_PG_URL or --sqlite
EOF
            exit 0
            ;;
        *)
            echo "unknown option: $1" >&2
            exit 2
            ;;
    esac
done

BIN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/flatline-sim-dev.XXXXXX")"
BIN="$BIN_DIR/flatline-sim"
PIDS=()

cleanup() {
    for pid in "${PIDS[@]:-}"; do
        if [[ -n "${pid}" ]] && kill -0 "$pid" 2>/dev/null; then
            kill "$pid" 2>/dev/null || true
        fi
    done
    wait 2>/dev/null || true
    rm -rf "$BIN_DIR"
}
trap cleanup EXIT INT TERM

echo "Building flatline-sim..."
blood --frozen build flatline.sim.main -o "$BIN"

STORE_ARGS=()
if [[ -n "$PG_URL" ]]; then
    STORE_ARGS=(--pg "$PG_URL")
    echo "Using PostgreSQL store: $PG_URL"
else
    STORE_ARGS=(--sqlite "$SQLITE_PATH")
    echo "Using SQLite store: $SQLITE_PATH"
fi

case "$MODE" in
    serve)
        echo "Starting single-process flatline-sim serve on http://$HOST:$PORT ..."
        "$BIN" serve --host "$HOST" --port "$PORT" --interval-ms "$INTERVAL_MS" "${STORE_ARGS[@]}"
        ;;
    mesh)
        echo "Starting multi-process mesh (hub + worker-alpha + worker-beta + producer) on http://$HOST:$PORT ..."
        "$BIN" hub --host "$HOST" --port "$PORT" --node-id hub-1 "${STORE_ARGS[@]}" &
        PIDS+=("$!")

        sleep 0.5
        "$BIN" worker --worker-id worker-alpha "${STORE_ARGS[@]}" &
        PIDS+=("$!")
        "$BIN" worker --worker-id worker-beta "${STORE_ARGS[@]}" &
        PIDS+=("$!")

        sleep 0.3
        "$BIN" producer --hub-url "http://127.0.0.1:$PORT" --node-id producer-1 --interval-ms "$INTERVAL_MS" &
        PIDS+=("$!")

        echo "Mesh running (Ctrl+C to stop)."
        wait
        ;;
    *)
        echo "invalid --mode '$MODE' (expected serve or mesh)" >&2
        exit 2
        ;;
esac
