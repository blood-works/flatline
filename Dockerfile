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

COPY apps/web/scripts/build-wasm.sh apps/web/scripts/
RUN blood pkg fetch \
    && bash apps/web/scripts/build-wasm.sh /out/flatline_sim.wasm

# Keep release archives out of Git. Pin them with signed manifests.
FROM ubuntu:24.04 AS cli-feed
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl openssl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /feed
COPY apps/web/scripts/fetch-cli.sh scripts/
COPY apps/web/public/cli-release.pub public/
COPY apps/web/public/cli/ public/cli/
RUN sh scripts/fetch-cli.sh

FROM node:22-bookworm-slim AS web-builder

WORKDIR /app
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci

COPY apps/web/ ./
COPY --from=cli-feed /feed/public/cli/ ./public/cli/
COPY --from=wasm-builder /out/flatline_sim.wasm ./public/flatline_sim.wasm

RUN npm run check \
    && npm run build \
    && npm run --silent explain -- /docs --json >/dev/null

FROM node:22-bookworm-slim AS portal-tools

# The editor builds only whitelisted, capability-free transition tables.
# Use the exact compiler verified in the WASM stage, under the non-root user.
COPY --from=wasm-builder /opt/blood /opt/blood
RUN apt-get update \
    && apt-get install -y --no-install-recommends clang-16 lld-16 \
    && rm -rf /var/lib/apt/lists/*
ENV PATH="/opt/blood:${PATH}"
ENV BLOOD_CC="/usr/bin/clang-16"
ENV BLOOD_WASM_LD="/usr/bin/wasm-ld-16"
ENV FLATLINE_LAB_CACHE="/home/node/.cache/flatline-lab"

# Railway accepts a separate build stage without special RUN flags. Only
# the prebuilt cache crosses into the portal, never the checkout or store.
FROM portal-tools AS lab-warmup
WORKDIR /app
COPY apps/web/package.json ./
COPY apps/web/src/ ./src/
COPY apps/web/scripts/lab.mjs apps/web/scripts/test-lab.mjs ./scripts/
COPY packages/state/machine.blood /packages/state/machine.blood
USER node
RUN node --experimental-strip-types scripts/lab.mjs resilience.backoff >/dev/null \
    && node --experimental-strip-types --test scripts/test-lab.mjs \
    && rm -f "$FLATLINE_LAB_CACHE/plan.key"

FROM portal-tools AS runtime
COPY --from=lab-warmup --chown=node:node /home/node/.cache/flatline-lab/ /home/node/.cache/flatline-lab/

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

COPY --from=web-builder --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=web-builder --chown=node:node /app/node_modules ./node_modules
COPY --from=web-builder --chown=node:node /app/.vessel ./.vessel
COPY --from=web-builder --chown=node:node /app/public ./public
COPY --from=web-builder --chown=node:node /app/vessel.config.json ./vessel.config.json

# Full-source view. The route selects only catalogue references by ID.
COPY apps/demo/*_tests.blood /apps/demo/
COPY packages/patterns/waiter.blood packages/patterns/page.blood packages/patterns/operation.blood packages/patterns/saga_tests.blood /packages/patterns/
COPY packages/workflow/workflow_tests.blood /packages/workflow/
COPY packages/sim-core/session.blood packages/sim-core/flows.blood /packages/sim-core/

USER node
EXPOSE 3000

CMD ["sh", "-c", "exec ./node_modules/.bin/vessel start --host 0.0.0.0 --port \"${PORT:-3000}\""]
