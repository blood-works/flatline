# syntax=docker/dockerfile:1
# Vessel React web portal + freestanding Blood 0.0.28 WebAssembly sandbox (`flatline_sim.wasm`).
# Proxies `/api/live/*` to `FLATLINE_BACKEND_URL` (e.g. `http://flatline-hub.railway.internal:8081`).

FROM ubuntu:24.04 AS wasm-builder

ARG BLOOD_VERSION=0.0.28
ARG BLOOD_LINUX_X86_64_SHA256=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git clang lld tar gzip \
    && rm -rf /var/lib/apt/lists/*

RUN set -eu; \
    archive="blood-${BLOOD_VERSION}-linux-x86_64.tar.gz"; \
    url="https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/${archive}"; \
    curl -fsSL "$url" -o "/tmp/${archive}"; \
    printf '%s  %s\n' "${BLOOD_LINUX_X86_64_SHA256}" "/tmp/${archive}" | sha256sum -c -; \
    mkdir -p /opt/blood; \
    tar -xzf "/tmp/${archive}" -C /opt/blood; \
    rm -f "/tmp/${archive}"; \
    test -x /opt/blood/blood; \
    test -s /opt/blood/std-store/sysroot.k2

ENV PATH="/opt/blood:${PATH}"
ENV BLOOD_CC="/usr/bin/clang"
ENV BLOOD_WASM_LD="/usr/bin/wasm-ld"

WORKDIR /src
COPY . .

RUN blood pkg fetch \
    && bash web/scripts/build-wasm.sh /out/flatline_sim.wasm

# Keep release archives out of Git. Pin them with signed manifests.
FROM ubuntu:24.04 AS cli-feed
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl openssl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /feed
COPY web/scripts/fetch-cli.sh scripts/
COPY web/public/cli-release.pub public/
COPY web/public/cli/ public/cli/
RUN sh scripts/fetch-cli.sh

FROM node:22-bookworm-slim AS web-builder

WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/ ./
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
COPY web/package.json ./
COPY web/src/ ./src/
COPY web/scripts/lab.mjs web/scripts/test-lab.mjs ./scripts/
COPY state/machine.blood /state/machine.blood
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
COPY examples/demo/*_tests.blood /examples/demo/
COPY patterns/waiter.blood patterns/page.blood patterns/operation.blood patterns/saga_tests.blood /patterns/
COPY workflow/workflow_tests.blood /workflow/
COPY sim-core/session.blood sim-core/flows.blood /sim-core/

USER node
EXPOSE 3000

CMD ["sh", "-c", "exec ./node_modules/.bin/vessel start --host 0.0.0.0 --port \"${PORT:-3000}\""]
