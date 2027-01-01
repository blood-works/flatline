---
name: vesseljs
description: Build, debug or review Flatline’s VesselJS (vessel-react) portal in apps/web/. Use for TypeScript and React routes, server loaders, hydration, prerendering, the live proxy, the browser WASM integration and Vessel Docker or Railway builds.
---

# VesselJS in Flatline

Start with the [build and verification guide](../../../docs/vessel.md). Resolve versions from [package.json](../../../apps/web/package.json) and its lockfile. The current pin is `vessel-react@0.2.0-alpha.32`. Check the installed README and `src/index.d.ts` in `apps/web/node_modules/vessel-react/` when [upstream](https://github.com/handotdev/vessel) has moved ahead.

## Choose the rendering boundary

- Use [Vessel file routing](https://vesseljs.com/routing) under `apps/web/app/`. Put page data in a named `load` export beside the default component, typed with `PageProps<typeof load>`. Use HTTP method exports in `route.ts` for responses. Keep private helpers in `*.server.ts` and import them only from server code. The browser can receive every field returned by a loader.
- For documentation, edit `apps/web/src/content/docs.ts` and check the generated `/llms.txt` response. Preserve `prerender = true` on the docs pages. The catch-all uses `LoadContext<never, "slug">` and `generateStaticParams()` with arrays of path segments. Keep unknown slugs returning 404.
- Keep the root layout, docs layouts and their imports HTML-compatible. The [initial JS budgets](../../../apps/web/vessel.config.json) apply to direct production visits. Trace new imports with `bun run explain -- /docs/api-reference` from `apps/web/` before changing rendering behavior.
- See [portal architecture](../../../docs/portal-architecture.md) for the live feed at `/reliability`, the deferred statechart engine and offline reading copies. Keep data subscriptions scoped to their feature. Release timers, listeners and WASM sessions on unmount or source changes. Keep the live API and workflow actions out of the offline cache.

## Preserve the integration contracts

- Route browser hub requests through `apps/web/app/api/live/[...path]/route.ts`. Keep the upstream address and validation in `apps/web/src/server/liveProxy.server.ts` on the server. Preserve the path and method allowlist, body limits, throttling, cancellation and queue resume behavior. The browser combines `/api/live` with the hub path, so `/api/live/live/frame` is intentional.
- For changes to frame or memory ownership, trace `apps/web/src/engine/{contracts,wasmBridge,dataSource,simController}.ts` against `packages/sim-core/`, `packages/sim-wasm/` and `apps/sim/live/http_routes.blood`. Read [blood](../blood/SKILL.md) and [blood-engineering](../blood-engineering/SKILL.md) for Blood work.
- Build the WASM before the regular Vessel production build. Use the guide’s checks for the affected paths. Verify both docs route patterns after shared UI changes. Exercise offline and live behavior after proxy or engine changes. Keep build output private and generated files out of source control.
