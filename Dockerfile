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

FROM node:22-bookworm-slim AS web-builder

WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/ ./
COPY --from=wasm-builder /out/flatline_sim.wasm ./public/flatline_sim.wasm

RUN npm run check \
    && npm run build \
    && npm run --silent explain -- /docs --json >/dev/null

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

COPY --from=web-builder --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=web-builder --chown=node:node /app/node_modules ./node_modules
COPY --from=web-builder --chown=node:node /app/.vessel ./.vessel
COPY --from=web-builder --chown=node:node /app/public ./public
COPY --from=web-builder --chown=node:node /app/vessel.config.json ./vessel.config.json

USER node
EXPOSE 3000

CMD ["sh", "-c", "exec ./node_modules/.bin/vessel start --host 0.0.0.0 --port \"${PORT:-3000}\""]
