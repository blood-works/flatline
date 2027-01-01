# Flatline portal architecture

The [build guide](vessel.md) covers installation, the Blood toolchain and hosting. This guide describes where changes belong and how to check their cost. Paths below are relative to `apps/web/`.

## From request to screen

1. A Vessel page in `app/` owns its URL, metadata, loader, status codes and rendering policy. Keep the root layout usable as plain HTML. A component imported by the layout affects every page.
2. Compose the page from `src/features/<feature>/`. Keep business rules, state, data access and UI specific to that feature together. For example, [Run.tsx](../apps/web/src/features/reliability/Run.tsx) gives the same feed to the order network, counters, history and test method.
3. Share reusable presentation through `src/components/`. The canvas path and plate drawing functions live in `components/canvas/` so the order network can draw routes without loading statechart scenarios. Global browser lifecycle hooks live in `src/global/`. Small helpers, such as count formatting and one-shot visibility detection, live in `src/utils/`.
4. Keep same-origin reads in feature services. [readPortal](../apps/web/src/services/http.ts) handles cancellation, timeouts and non-success status codes. API handlers in `app/api/` call server code in `src/server/`. Only return fields safe for the browser. Treat every loader result as public.

There is no browser database connection. The ERP owns order data and the independent auditor owns release history. [Railway configuration](../apps/web/src/server/railway/config.server.ts) selects the allowed origins. [Feed transport](../apps/web/src/server/railway/feed.server.ts) bounds response sizes and request times. The optional simulation hub has a separate path and method allowlist in `liveProxy.server.ts`. Old `/console` and `/battlefield` bookmarks go directly to `/reliability`.

## State and scheduling

| State | Owner | Lifetime |
| --- | --- | --- |
| ERP samples, cursor and retry delay | `reliability/state/feed.ts` and `useFeed.ts` | One subscription per active page. The home headline and plot share it. |
| Service topology and uptime | `reliability/state/deployment.tsx` | One provider for the badge, preview and deployment panel. |
| Audit readings and pagination | `reliability/state/useHistory.ts` and `AuditHistory.tsx` | Starts near the table. Page changes cancel the previous read. |
| Chart traces and WASM sessions | `flows/chartLoader.ts` and `flows/model.ts` | One loader per mounted page. Each chart keeps its own playback position. |
| User input | The nearest owning component or the URL | Keep selections, keyboard focus and pointer input responsive while readings update. |

[pollWhileVisible](../apps/web/src/global/pollWhileVisible.ts) schedules the next read after the current one finishes. Hiding the tab cancels outstanding work. React transitions let input interrupt ordinary live updates. Disconnection and freshness changes remain urgent. Never infer zero orders or a successful recovery from a missing sample.

## Loading policy

- Prerender public default views. Search, catalogue filters and pagination still run the loader for the requested query. The handbook, catalogue, search, Why, Performance and Academy index and history pages have zero initial JavaScript budgets.
- Keep the hero available immediately. Use [useNearbyModule](../apps/web/src/global/useDeferredModule.ts) for below-the-fold charts and the independent audit. Load deployment details when their tab opens and the preview on pointer or keyboard interest. Keep a useful HTML fallback and preserve fragment targets.
- The two illustrative statecharts can run before WASM loads. The first native chart loads the engine. Later charts reuse it and prepare their own scenarios on demand. A recorded fallback must retain its source label. Use [useAnimation](../apps/web/src/global/useAnimation.ts) for canvases that follow page motion settings, reduced motion and visibility.
- [PortalApp](../apps/web/src/components/PortalApp.tsx) registers the production service worker on hydrated pages after load. Direct visits to HTML-only guides require no registration script. The worker saves the payment recovery guide and up to 32 additional visited guides using public, self-contained `/reading/docs/…` responses. An offline notice covers other navigations. Live APIs, private page responses, searches, compiled code and writes stay out of the cache. Bump the cache version in `public/sw.js` when changing the reading format.

## Check a change

After following the build guide to prepare the WASM and dependencies, run these commands from `apps/web/`.

```sh
npm run check
npm run build
npm run test:architecture
npm run test:flows
npm run test:portal
npm run test:proxy
npm run --silent explain -- /reliability --json
```

The build enforces [compressed initial JavaScript budgets](../apps/web/vessel.config.json). Integration tests check route contributors, prerendering, redirects, HTTP boundaries and offline documents. Look at the browser waterfall too. Initial JavaScript excludes deferred chunks, evidence and WASM.

For a local production audit, install Chrome and put the Lighthouse CLI on `PATH` or set `LIGHTHOUSE_BIN` to its executable. The runner uses synthetic orders on loopback. It writes both device profiles and a summary to `.vessel/lighthouse/`. The default run covers Home, Statecharts, Live simulations, Docs, Why and Performance.

```sh
npm run audit:portal
npm run audit:portal -- /statecharts /reliability
```

Use the same Lighthouse version and device profile for comparisons. Check the dashboard after scrolling, changing tabs and disconnecting. A navigation audit alone cannot verify a running feed or the state transitions that happen below the fold.
