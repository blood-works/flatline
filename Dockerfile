# syntax=docker/dockerfile:1
# Vessel React web portal + freestanding Blood 0.0.28 WebAssembly sandbox (`flatline_sim.wasm`).
# Proxies `/api/live/*` to `FLATLINE_BACKEND_URL` (e.g. `http://flatline-hub.railway.internal:8081`).

FROM ubuntu:24.04 AS wasm-builder

ARG BLOOD_VERSION=0.0.28
ARG BLOOD_LINUX_ARM64_SHA256=657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce
ARG BLOOD_LINUX_X86_64_SHA256=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git clang lld tar gzip \
    && rm -rf /var/lib/apt/lists/*

COPY scripts/install-blood-linux.sh /tmp/
RUN sh /tmp/install-blood-linux.sh

ENV PATH="/opt/blood:${PATH}"
ENV BLOOD_CC="/usr/bin/clang"
ENV BLOOD_WASM_LD="/usr/bin/wasm-ld"

WORKDIR /src
COPY workspace.blood package.lock blood-lint.json ./
COPY packages/ packages/
COPY apps/bench/ apps/bench/
COPY apps/cli/ apps/cli/
COPY apps/demo/ apps/demo/
COPY apps/dev-cli/ apps/dev-cli/
COPY apps/sim/ apps/sim/

COPY apps/web/scripts/build/build-wasm.sh apps/web/scripts/build/
RUN blood pkg fetch \
    && bash apps/web/scripts/build/build-wasm.sh /out/flatline_sim.wasm

# Keep release archives out of Git. Pin them with signed manifests.
FROM ubuntu:24.04 AS cli-feed
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl openssl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /feed
COPY apps/web/scripts/build/fetch-cli.sh scripts/build/
COPY apps/web/public/cli-release.pub public/
COPY apps/web/public/cli/ public/cli/
RUN sh scripts/build/fetch-cli.sh

FROM oven/bun:1.5.0-slim AS web-builder

WORKDIR /app
COPY apps/web/package.json apps/web/bun.lock ./
RUN bun install --frozen-lockfile

COPY apps/web/ ./
COPY --from=cli-feed /feed/public/cli/ ./public/cli/
COPY --from=wasm-builder /out/flatline_sim.wasm ./public/flatline_sim.wasm

RUN bun run check \
    && bun run build \
    && bun run --silent explain -- /docs --json >/dev/null

FROM oven/bun:1.5.0-slim AS portal-tools

# The editor builds only whitelisted, capability-free transition tables.
# Use the exact compiler verified in the WASM stage, under the non-root user.
COPY --from=wasm-builder /opt/blood /opt/blood
# Pin Debian 13 clang/lld from oven/bun:1.5.0-slim. The metapackages install
# /usr/bin/clang and /usr/bin/wasm-ld; clang-19 and lld-19 freeze the toolchain.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        clang=1:19.0-63 \
        clang-19=1:19.1.7-3+b1 \
        lld=1:19.0-63 \
        lld-19=1:19.1.7-3+b1 \
    && rm -rf /var/lib/apt/lists/*
ENV PATH="/opt/blood:${PATH}"
ENV BLOOD_CC="/usr/bin/clang"
ENV BLOOD_WASM_LD="/usr/bin/wasm-ld"
ENV FLATLINE_LAB_CACHE="/home/bun/.cache/flatline-lab"

# Railway accepts a separate build stage without special RUN flags. Only
# the prebuilt cache crosses into the portal, never the checkout or store.
FROM portal-tools AS lab-warmup
WORKDIR /app
COPY apps/web/package.json ./
COPY apps/web/src/ ./src/
COPY apps/web/scripts/tools/lab.mjs ./scripts/tools/
COPY apps/web/scripts/tests/catalogue/lab.test.mjs ./scripts/tests/catalogue/
COPY packages/state/machine.blood /packages/state/machine.blood
USER bun
RUN bun scripts/tools/lab.mjs resilience.backoff >/dev/null \
    && bun test --timeout 120000 scripts/tests/catalogue/lab.test.mjs \
    && rm -f "$FLATLINE_LAB_CACHE/plan.key"

FROM portal-tools AS runtime
COPY --from=lab-warmup --chown=bun:bun /home/bun/.cache/flatline-lab/ /home/bun/.cache/flatline-lab/

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

COPY --from=web-builder --chown=bun:bun /app/package.json /app/bun.lock ./
COPY --from=web-builder --chown=bun:bun /app/node_modules ./node_modules
COPY --from=web-builder --chown=bun:bun /app/.vessel ./.vessel
COPY --from=web-builder --chown=bun:bun /app/public ./public
COPY --from=web-builder --chown=bun:bun /app/vessel.config.json ./vessel.config.json

# Full-source view. The route selects only catalogue references by ID.
COPY apps/demo/tests/ /apps/demo/tests/
COPY packages/patterns/waiter.blood packages/patterns/page.blood packages/patterns/operation.blood /packages/patterns/
COPY packages/patterns/tests/unit/saga_unit_tests.blood /packages/patterns/tests/unit/
COPY packages/workflow/tests/ /packages/workflow/tests/
COPY packages/sim-core/flows/ /packages/sim-core/flows/
COPY packages/sim-core/session/chaos.blood /packages/sim-core/session/

USER bun
EXPOSE 3000

CMD ["sh", "-c", "exec bun ./node_modules/.bin/vessel start --host 0.0.0.0 --port \"${PORT:-3000}\""]
