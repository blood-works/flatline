# Build the Flatline portal with Vessel

Use **Vessel’s regular server build**. Vessel serves prerendered HTML alongside the live ERP feeds, the Blood editor and the optional simulation hub proxy. A static export loses the live API. The standalone executable in this release rejects the catch-all routes used by the docs and proxy. See [Vessel’s deployment guide](https://vesseljs.com/deployment).

Flatline consumes [Vessel](https://vesseljs.com/) from npm. [apps/web/package.json](../apps/web/package.json) pins `vessel-react@0.2.0-alpha.32` and React 19.3.1. The package bundles the HTTP listener for supported platforms. The separate Blood compilation below builds **Flatline’s browser simulation**. You can build the portal without cloning [handotdev/vessel](https://github.com/handotdev/vessel).

See [portal architecture](portal-architecture.md) for feature boundaries, loading behaviour and performance checks.

## Build from a clean checkout

Use Blood 0.0.28, Clang 16+ with the wasm32 target, `wasm-ld`, a patched Node.js 22.24+ and npm 10+ (Bun 1.5+ can also build the portal directly via `bun --bun run build` on `vessel-react@0.2.0-alpha.32`, while Node.js 22.24+ remains the runtime for the `node:test` suites and Docker web image). The WASM script accepts `BLOOD_CC` and `BLOOD_WASM_LD` if it cannot find the tools. Start at the repository root.

```sh
blood pkg fetch
bash apps/web/scripts/build-wasm.sh
node apps/web/scripts/test-wasm-abi.mjs

cd apps/web
npm ci
npm run check
npm run build
npm run --silent explain -- /docs --json
npm run --silent explain -- /docs/api-reference --json
npm run --silent explain -- / --json
npm run --silent explain -- /why --json
npm run --silent explain -- /performance --json
npm run test:flows
npm run test:lab
npm run test:portal
npm run test:proxy
npm run test:architecture
```

The first build writes `apps/web/public/flatline_sim.wasm`. Vessel copies public files into its production output, so regenerate the WASM **before** rebuilding Vessel after a simulation change. Keep `apps/web/.vessel/`, the generated WASM and `node_modules/` out of Git. The [CI workflow](../.github/workflows/ci.yml) runs the corresponding checks.

## Rendering choices

- **Homepage and statecharts.** Vessel prerenders the public pages. The homepage shows a stock reservation. Seven inline examples live at `/statecharts`. The hero river and the red equipment drawings use local canvas renderers. The river is illustrative. Offscreen drawings stop, and reduced motion shows the chart’s result without requiring a player.
- **Integration examples.** The backorder and enrichment diagrams use [local TypeScript state machines](../apps/web/src/features/flows/examples.ts) and synthetic events. They restore serialised checkpoints in memory. They make no external calls. The backorder policy rechecks availability after a matching delivery, while the native order example compensates for insufficient stock. Enrichment retries on a timer only after a known pre-submission outage. [Transition tests](../apps/web/scripts/test-examples.mjs) cover restart, approval and duplicate inputs.
- **Event provenance.** The [chart loader](../apps/web/src/features/flows/chartLoader.ts) requests the in-memory WASM engine when the first seeded chart approaches the viewport. It prepares each example on demand and reuses its trace during the visit. If the engine cannot load, the chart labels its recorded fallback. Background traffic uses separate recorded paths. Trade tickets and external marketplace, warehouse and payment messages are illustrative. No connected accounts are involved. [Flow tests](../apps/web/scripts/test-flows.mjs) compare the WASM states, events, balances and rendered paths against the [published evidence](../apps/web/public/evidence/).
- **Live simulations.** The order network at `/reliability` uses measured samples from the ERP simulation. Its live feed is independent of the local simulation hub. The [statecharts](../apps/web/app/statecharts/page.tsx) and replay pages demonstrate individual failure and recovery paths.
- **Browser code.** [vessel.config.json](../apps/web/vessel.config.json) sets a compressed initial JavaScript budget for each route. The initial budget excludes the deferred chart controller, WASM and recordings. Inspect the network waterfall for total cost.
- **HTML pages.** Direct visits to [Why Flatline](../apps/web/app/why/page.tsx) at `/why`, `/performance`, `/docs` and its reference guides use zero initial JavaScript. The [payment guide](../apps/web/app/docs/page.tsx) links into the reference pages. The catch-all route uses `loadDoc` and lists paths with `generateStaticParams`. Keep private fields out of the entire loader result because navigation JSON also exposes it.
- **Proxy.** Keep the hub URL in server code and use request handlers for the existing JSON API. Live frames and health checks must reflect the current hub, so leave shared loader caching off.

## Interactive Blood editor

[State Academy](../apps/web/src/content/academy.ts) pairs questions with named catalogue scenarios. [Lesson experiments](../apps/web/src/content/experiments.ts) supply the diagram layout and narrative for three paths per lesson. The browser steps through catalogue events, highlights the corresponding Blood rule and uses the same compiler and WebAssembly verifier as the standalone editor. A changed transition stops the story at its first divergence. Only interactive lesson pages hydrate, with a 100,000-byte compressed initial JavaScript budget. The Academy index, history and developer handbook remain HTML-only. The worker crash loads a separate seeded simulation on demand. Pin the event, occurrence and expected state. The public lesson, editor, JSON checkpoint and Markdown use the same decision. The course and [developer handbook](../apps/web/src/content/start.ts) are separate entries in `/docs.json`. Run `npm run test:portal` after building to check answers, links and delivery, and `npm run test:docs` for the native reference tests.

From any replay, choose **Edit chart in Blood**. The [editor](../apps/web/src/features/lab/Lab.tsx) runs on its own interactive route so the guides stay HTML-only. The [compiler adapter](../apps/web/src/server/compiler.server.ts) rebuilds a validated decision function from catalogue variants, embeds the generated copy of `packages/state/machine.blood`, then calls the pinned compiler with a frozen, dependency-free package and no host capabilities. Each compilation uses a private temporary store. Local runs keep a temporary cache per process. The portal image precompiles the freestanding runtime objects into a dedicated cache as the unprivileged runtime user. A second process tests edited rules before the image can ship. The server never executes the WebAssembly. The browser checks every transition, including absent pairs, and all named scenario paths. See [the exercise and agent command](handbook.md#edit-a-failure-rule).

- GET `/api/lab/{id}` returns the starter function, allowed names, guards and expected paths. POST a JSON object containing only `source` to the same URL. The limit is 8,192 characters, 64 rules and 16 KiB per request. Never submit credentials. The service discards comments and constructs the compiler input from known identifiers.
- A 202 response means repeat the same request after `retryAfterMs`. A 200 includes the compiler version and base64 module. The import-free `chart_step` export takes zero-based indices in `states` and `events`. Zero means no rule. Positive results are one-based state indices. Compilation alone says nothing about correctness.
- Invalid rules return 422 with the line. Each process admits one build at a time, keeps 32 recent modules and permits 30 new builds per minute. Handle 429 with backoff. A missing or mismatched toolchain returns 503. Set CPU, memory and request limits at the hosting boundary before enabling public compilation.
- The runtime needs Blood 0.0.28, its matching standard store, wasm32 Clang, wasm-ld and writable temporary storage. The Docker build includes those tools. Railway checks the read-only model at `/api/lab/resilience.backoff` before sending traffic to a new portal. The lightweight `/api/health` endpoint remains available. Direct local starts should use `apps/web/` as the working directory. The full-file endpoint selects public Blood files from the parent directory by catalogue ID. A file that lacks the current excerpt cannot replace it in the viewer.

## Run locally

From `apps/web/`, run `npm run dev -- --no-open` and open the address printed by Vessel. The home page and `/reliability` can display the public [Railway demo](https://flatline-erp.up.railway.app/reliability) without a local ERP or credentials. The development server polls the public, read-only `/api/reliability`, `/api/deployment` and `/api/history` feeds. Only validated sample and history cursors go upstream. The demo processes synthetic orders.

To opt out for one session, run `FLATLINE_ERP_URL='' npm run dev -- --no-open`. The live feeds will be unavailable unless you supply local services. Setting either `FLATLINE_ERP_URL` or `FLATLINE_AUDITOR_URL` disables the public fallback for all three feeds so local and public results stay separate. The fallback is disabled in production and when a Railway project ID is present. Test the routing offline with `node --test scripts/test-railway-preview.mjs` in `apps/web/`.

To inspect the production build, start a fresh process after the build succeeds.

```sh
FLATLINE_BACKEND_URL=http://127.0.0.1:8081 npm start -- --host 127.0.0.1 --port 3000
```

Open [the portal](http://127.0.0.1:3000/), [the statecharts](http://127.0.0.1:3000/statecharts), [State Academy](http://127.0.0.1:3000/academy), [live simulations](http://127.0.0.1:3000/reliability) or [the docs](http://127.0.0.1:3000/docs). The statecharts work with the hub offline. To [query a local cluster](http://127.0.0.1:3000/docs/api-reference#http-proxy) through `/api/live`, start the following in a second terminal from the repository root using disposable SQLite data.

```sh
blood --frozen run flatline.sim.main -- serve --host 127.0.0.1 --port 8081 --sqlite :memory:
```

## Run the single-process preview

This optional local preview runs in memory. The [Railway services](#railway-service-layout) use the separate durable Blood build.

Start the [native order simulator](../apps/sim/erp.blood) and [read-only relay](../apps/web/scripts/erp-stream.mjs) from the repository root. The relay owns the process, so closing the page leaves the run going.

```sh
RUN_DIR="$(mktemp -d)"
blood --frozen build flatline.sim.erp.main --release -o "$RUN_DIR/flatline-erp"
FLATLINE_ERP_BIN="$RUN_DIR/flatline-erp" node --test apps/web/scripts/test-erp-stream.mjs
FLATLINE_ERP_BIN="$RUN_DIR/flatline-erp" HOST=127.0.0.1 PORT=4336 node apps/web/scripts/erp-stream.mjs
```

Start the built web service in another terminal.

```sh
cd apps/web
FLATLINE_ERP_URL=http://127.0.0.1:4336 npm start -- --host 127.0.0.1 --port 3000
```

Open [European order flow](http://127.0.0.1:3000/reliability). The homepage chart uses the same run. [Performance](http://127.0.0.1:3000/performance) keeps the reproducible benchmarks separate. The private service exposes `/health` and `/snapshot`. The web service exposes only projected fields through `GET /api/reliability`. A `since` cursor in epoch milliseconds requests incremental samples. An unknown cursor returns the full window. The relay retains at most 61 frames and includes the product breakdown and example order on the newest frame. The endpoint returns 503 when the feed is absent or over five seconds old. The simulation has no public mutation endpoint and uses no real orders, accounts or external partner APIs.

### Live simulation views

The [order flow](/reliability#orders), [service topology](/reliability#deployment) and [test method](/reliability#method) show the same continuous soak test. The hero uses the simulator’s first and latest timestamps. Elapsed time includes interruptions. The graph shows open orders over the last minute and leaves gaps when samples are missing. A stale stream freezes the clock and labels the last reading.

Add a view in [Run.tsx](../apps/web/src/features/reliability/Run.tsx) with a stable fragment ID, a full label and a short phone label. [SimulationViews](../apps/web/src/features/reliability/Soak.tsx) supports keyboard selection, history navigation and a render function for panels that load on demand. Keep the subscription outside the tabs so a view change preserves the current run. A different industry simulation needs its own source, clock, units, failure schedule and accounting checks. Only show a live status once that source has supplied fresh evidence.

### Reading the numbers

- Each admitted order runs the [Flatline order state machine](../packages/sim-core/flows.blood) in memory. A transition counts only when the machine accepts an event. Arrival bursts, unequal demand for six products and regional preferences generate a synthetic workload. Time between samples determines the displayed rates. Missing intervals leave gaps.
- Manchester, Rotterdam and Leipzig track available, reserved and shipped units per product. Receipts include initial stock. The ERP checks alternate sites when a local reservation would exceed stock. A reservation counts once at the accepting site. Unallocated orders are still in progress. Restocking and shipping are accelerated.
- Partial stock, payment and carrier failures affect a subset of requests. A refusal before execution permits a delayed retry. A lost authorisation reply requires a lookup of the original key and amount. The order can advance only after confirmation. Recovered orders count once at completion, even after several retries.
- Every sample checks issued IDs against the pending set, active records and completions. It also checks unit conservation for each product at each site. Duplicate completions and failed samples remain visible in cumulative counters. An order open over 30 seconds is overdue. A restart starts a new run. These checks cover the running simulation. Independent availability monitoring and persistent-store crash testing measure different properties.

## Railway service layout

The [public demo](https://flatline-erp.up.railway.app/reliability) deploys from [main](https://github.com/blood-works/flatline/tree/main). Keep the repository root as the build context. The portal uses `Dockerfile` and `/api/health`. The eleven order services use `Dockerfile.node` with `/health` on the ten peers and `/ready` on the ERP. The auditor uses `Dockerfile.auditor` and `/health`. PostgreSQL stays on the official Railway image.

Set the Dockerfile path and health check on each service. Keep the portal example named `railway.portal.toml`. A root `railway.toml` can cause Railway to build the portal image for every service. Keep the simulation hub private. Set `FLATLINE_BACKEND_URL` to an empty string on the public portal to disable the hub proxy’s upstream.

The [public service map](https://flatline-erp.up.railway.app/reliability#deployment) shows the eleven services and their live counters. Select a service to see the last accepted event, record counts, process uptime and deployment ID. The [Railway dashboard](https://railway.com/project/7150745c-94eb-45d2-8488-f43bb55ba3b0?environmentId=f14dd529-c2bf-44f3-826e-c16b37a81764) may require a login even with project visibility set to public.

The TEC 2000 layout has eleven order services, one independent Blood auditor, one PostgreSQL 18 service named `Postgres` and one VesselJS portal. Use one always-on replica of each in Amsterdam. The city names represent simulated warehouses. A regional outage can affect the whole demo. [Railway's GitHub integration](https://docs.railway.com/deployments/github-autodeploys) watches `main`. Include the appropriate Dockerfile and shared Blood dependencies in each service’s watch paths. Deploy the auditor separately for storage changes. The portal can ship frontend-only changes independently.

| Service | Durable work | Outgoing work |
| --- | --- | --- |
| Web store, marketplace, trade | Generate contiguous order ranges for one channel, product and warehouse. | Deliver the range to the ERP and wait for its receipt before creating another. |
| ERP | Admit whole batches up to 50,000 open orders. Keep the original terms until shipment completes. | Ask the warehouse to reserve units, then to ship them after Dispatch confirms the booking. |
| Manchester, Rotterdam, Leipzig | Reserve stock, replenish in lots of 10,000 when needed and verify shipment against the reservation. | Send payment requests and return shipment receipts. |
| Payments | Accept a reservation and wait for the bank receipt. | Request authorisation and release the paid batch to Dispatch. |
| Bank API | Record the simulated authorisation amount once. | Return the stored receipt for the same packet. |
| Dispatch | Accept authorised batches and wait for a booking. | Book the carrier, then send the confirmation to the ERP. |
| Carrier API | Record the simulated booking once. | Return the stored receipt for the same packet. |

[Dockerfile.node](../Dockerfile.node) builds one native Blood executable. [The entry point](../apps/sim/rail_main.blood) selects the role from `ERP_ROLE` or the Railway service name. Give each of the eleven order services a dedicated volume mounted at `/data`. Each opens its own `/data/flatline.sqlite` with WAL and full synchronisation. Keep one writer per volume. The executable refuses to start on Railway if the mount setting is missing. [Dockerfile.auditor](../Dockerfile.auditor) builds a separate [PostgreSQL executable](../apps/sim/rail_pg_main.blood) for the auditor. It needs the old SQLite mount only during import.

The [business state machines](../apps/sim/rail_roles.blood) run inside one long-lived [Flatline workflow per role](../apps/sim/rail_journal.blood). Each transition commits the latest receipt, local business effect, counters and next outgoing messages in the same revision. The workflow owns batches of orders. An order number is unique within its source channel. No live banking, carrier or retail account is connected.

Keep port 4336 private. Use `ORIGIN_<UPPERCASE_SERVICE_NAME>` with hyphens converted to underscores. For example, set `ORIGIN_PAYMENTS` to `http://${{payments.RAILWAY_PRIVATE_DOMAIN}}:4336`. A sender checks `POST /receipt` before `POST /ingress`. It only sends a command after an explicit absence response. A timeout leaves the packet pending. The receiver accepts an identical retry without repeating the effect. Stale, conflicting and skipped sequences fail closed. A subsequent sequence from the same producer proves consumption of the previous receipt. This depends on ordered delivery and persistent storage on both sides. Never discard or rewind one volume independently.

The ERP's public listener on `ERP_VIEWER_PORT=4337` serves a redirect, `/health` and [read-only samples](https://flatline-erp-production.up.railway.app/snapshot). The VesselJS portal runs separately on port 3000. It reads `FLATLINE_ERP_URL=http://${{flatline-erp.RAILWAY_PRIVATE_DOMAIN}}:4336`. Its [deployment endpoint](https://flatline-erp.up.railway.app/api/deployment) validates the project and environment, then publishes selected fields. Keep `/audit`, `/evidence`, `/identity`, `/deployment` and all message handlers private. No Railway token is required by the running apps.

### Independent auditor and release history

1. Deploy the evidence-capable build to all eleven order services, preserving their existing volumes. Each accepted revision records a [fact](../apps/sim/rail_fact.blood) in the same transaction as the workflow state. Check that Railway supplies `RAILWAY_GIT_COMMIT_SHA`. For local release tests, set `FLATLINE_RELEASE_SHA` to a full lowercase Git SHA. Without either value, local runs share the all-zero identifier.
2. Configure [PostgreSQL and the initial import](#postgresql-18-and-the-initial-import) before starting the [auditor](../apps/sim/rail_auditor.blood) with service name `auditor` and private `PORT=4336`. Give it access to all eleven [private origins](../apps/sim/rail_runtime.blood). It polls `GET /evidence?after=<revision>` in pages of up to 128 facts. It never sends orders or blocks dispatch. A fresh SQLite run waits for evidence from every role. PostgreSQL resumes the imported cursors. A successful `/health` check alone does not establish coverage.
3. Set `FLATLINE_AUDITOR_URL=http://${{auditor.RAILWAY_PRIVATE_DOMAIN}}:4336` on the portal. The [server handler](../apps/web/src/server/history.server.ts) validates the private `/history` response and publishes aggregate fields only. Check `/reliability#history` and `GET /api/history` for an advancing `sampled_ms`, eleven reporting services, zero gaps and increasing verified counts as orders complete. The live chart and audit poll independently.

The [matching rules](../apps/sim/rail_match.blood) require ten distinct effects per batch, from creation through ERP completion. The auditor recalculates catalogue prices and checks the source range, warehouse, quantities, reserved and shipped units, and bank amount. A batch stays pending until its evidence matches. Pending counts can include completed orders. Evidence outstanding for over a minute counts as overdue. A mismatch counts an exception, which can affect multiple orders.

Each [durable checkpoint](../apps/sim/rail_history.blood) saves the eleven cursors, unfinished checks, completed ranges, lifetime totals and release summaries together before publication. Lifetime starts with the ERP journal. Verification starts at the latest of the eleven first evidence timestamps. Existing ERP totals appear once under `baseline`. Orders placed before verification began remain unverified even if they finish later.

Release rows group work by ERP commit and record the Flatline and Blood versions. Each step belongs to the commit that ran it. An order received under one commit can complete under another, so a release can have more completions than receipts. Verification belongs to the completing commit. Redeploying a commit adds to its existing row. Pages contain up to ten releases, newest first by first observation. When `more` is true, pass the last row's `first_ms` as `/api/history?before=<first_ms>`.

### PostgreSQL 18 and the initial import

Keep a single writer for `rail/auditor`. Use the [Railway PostgreSQL template](https://railway.com/deploy/postgres) on its official `postgres-ssl:18` image, with the service and its data volume in Amsterdam. Confirm the actual server version with `SHOW server_version`. Keep the service private with no public TCP proxy. In Backups, enable [point-in-time recovery (PITR)](https://docs.railway.com/volumes/point-in-time-recovery) and confirm the first base backup succeeds and the latest restorable timestamp advances. The archive uses billable bucket storage and network egress. Recovery starts at the first base backup.

Create a restricted login and schema, both named `flatline_auditor`. Give this login ownership of its schema and set its database search path to that schema. Check `SELECT current_user, current_schema()` before initialising Flatline. The auditor must be able to create its own tables, indexes, function and retention trigger. Keep database administration and replication privileges out of the app.

Configure these server-side variables only on `auditor`. Keep connection strings, certificate material and private checkpoint data out of build arguments, portal responses, Git and logs.

| Variable | Setting |
| --- | --- |
| `FLATLINE_AUDIT_DATABASE_URL` | Private PostgreSQL URL for the restricted login. Use the service hostname ending in `.railway.internal` and `sslmode=verify-full`. |
| `FLATLINE_AUDIT_CA` | Trusted root certificate in PEM format for the private server. [Blood’s trust layer](../apps/sim/rail_pg_main.blood) reads the PEM directly. Check the hostname and trust chain again after a restore or certificate rotation. |
| `FLATLINE_AUDIT_IMPORT` | Set to `1` only for the first migration from the original SQLite volume. Remove it for ordinary starts and every recovery drill. |

**Cutover**

1. Record the current run and audit start times, lifetime totals and all release pages. Stop the SQLite auditor alone. Keep the eleven order services running. Preserve its complete volume, including `/data/history.sqlite`, WAL and side files, and retain a backup. Make a consistent read of the final workflow and ordered diagnostics after stopping the writer. A public sample may precede the last checkpoint.
2. Start the PostgreSQL auditor with the original volume mounted at `/data` and the one-time import enabled. The [migration](../apps/sim/rail_pg_migrate.blood) reads the existing SQLite journal and copies the workflow, deduplication key, exact snapshot and retained diagnostics in a single locked PostgreSQL transaction. Every copied field must match before commit. It saves the original journal and diagnostics in `rail_auditor_import`. A repeat start with a valid receipt uses the existing PostgreSQL workflow.
3. Compare the receipt’s `state_json`, revision, last sequence and ordered `diagnostics` with the final SQLite records. Decode the journal’s `payload` to compare every release, lifetime totals, all eleven cursor positions, retired ranges and pending proofs. The receipt stores ordinary positive revision and sequence numbers. Both stores use signed integers biased by 2⁶³ for workflow revision and audit sequence, so add `9223372036854775808` to each raw value when comparing it with the receipt.
4. Remove `FLATLINE_AUDIT_IMPORT` and restart the PostgreSQL auditor. Verify that the run and audit start times still match and the history advances with all eleven services reporting. The [PostgreSQL startup path](../apps/sim/rail_postgres.blood) refuses a missing or inconsistent checkpoint. Investigate failures before proceeding. Keep the frozen SQLite source available for rollback until recovery has been tested. It stops advancing at cutover.

For local SQLite mode, run `flatline.sim.rail.main` with `ERP_ROLE=auditor`, `FLATLINE_DB` pointing to a dedicated file and all eleven private origins set. A fresh installation needs an initialised SQLite checkpoint before the first PostgreSQL import. For a local import, give the PostgreSQL executable that same file path in `FLATLINE_DB`. The PostgreSQL executable never falls back to SQLite.

### Test a point-in-time restore

The [31 December 2026 drill](auditor-recovery-2026-12-31.md) records the source and restored checksums and the read-only comparison query.

1. Choose a time after the import is committed and covered by the archive. For an exact comparison, briefly pause only the auditor, capture the committed workflow, import receipt and ordered audit rows in a consistent private snapshot and note the database UTC time. Restart the auditor promptly and wait until that timestamp is restorable. Ensure later checkpoints exist to distinguish a rewind from a copy of the latest state.
2. Restore the selected timestamp into a **separate Railway service**. Check that the restored volume is in Amsterdam and the service is private. Leave the running auditor and its connection unchanged. Validate the restored certificate and hostname before connecting. Use read-only SQL before starting any writer, since even opening the Flatline store can initialise schema.
3. Compare the restored `flatline_auditor.workflows` row for `rail/auditor`, the complete `rail_auditor_import` receipt and every retained `audit_log` row ordered by `seq` with the saved snapshot. Verify the journal revision and sequence high-water mark, the run and audit timestamps, every lifetime and release field, all eleven role names, generations and cursors, retired intervals and unfinished proofs. The original import receipt alone only establishes the state at cutover.
4. For an actual failover, confirm that every worker can still supply the revisions after its restored cursor. Stop the former writer before changing the private connection and CA. Leave import disabled. Confirm replay, no new gaps or exceptions, and an advancing `/api/history` with release totals summing to lifetime. Check PITR and backups on the new service before relying on it. For a drill alone, keep the original service active and retire only the disposable restore after recording the result.

A database restore cannot rewind the eleven independent order journals. The PITR window may greatly exceed their evidence retention. If a required revision has expired, preserve the gap and investigate a more recent recovery point before claiming continuous verification.

### Recovery, retention and limits

- Every 20 seconds, one service declines new work for 3.5 seconds. Tests rotate through Manchester reservations, bank authorisations and carrier bookings. The first packet and every 53rd packet thereafter on each lane also simulate a missing reply after commit. Backoff delays increase from 100 ms to one second. The dashboard uses server timestamps and peer readings to label scheduled interruptions. A missing reading alone cannot establish a cause.
- Completed orders leave the active set. Keep pending orders, undelivered messages, sequence numbers and last receipts without a time limit. The ERP retains a sample of the last completion. Every 64 revisions, diagnostics are trimmed to 128 recent audit entries. The live chart holds up to 61 samples. Neither provides a permanent order history.
- Cumulative business totals and the start timestamp follow the journal across compatible deployments. The graph, observed outages, failed sample checks and process uptime restart with the process. Elapsed run time includes downtime. The auditor shares the deployment region and cannot independently measure regional availability.
- Each [evidence archive](../apps/sim/rail_evidence.blood) holds up to 65,536 revisions alongside recent diagnostics. The catch-up window depends on traffic. Restore connectivity promptly if fewer than eleven services report or the last audit is over 15 seconds old. A missing revision or a replaced journal can leave a persistent gap. The auditor stops advancing that cursor. Preserve the databases and investigate before claiming complete coverage. Restarting cannot regenerate overwritten facts.
- Back up the order volumes separately. PostgreSQL PITR protects only the auditor database. Release summaries have no automatic expiry. Monitor database and archive growth as unresolved checks and additional releases accumulate.
- Each SQLite order service checks the database and its side files once a second. The local SQLite auditor checks before polling. These file limits apply only to SQLite. `FLATLINE_JOURNAL_BYTES` defaults to 2 GiB. A threshold breach or inspection failure pauses order service writes and causes an affected SQLite auditor to exit. At 32 MiB of WAL, the service requests a truncating checkpoint. Monitor total volume use separately. Other files, filesystem overhead, write bursts and storage failures can still exhaust capacity. Preserve the volume, inspect usage and restore headroom before resuming. Never delete a live WAL or pending work to free space.
- The ERP checks received counts against completed and open ranges. Warehouses check stock conservation by product. Queue splits are estimates from independently polled counters. Aggregate totals cannot rule out offsetting errors. The local crash test additionally compares all 13 delivery lanes, stock by SKU, authorisation amounts and replay effects.

Run the release checks against isolated temporary databases from the repository root. The first test kills each of the eleven processes once. The second holds Payments offline until the next whole batch cannot fit, then drains all 51,000 orders. The auditor test checks restart, release attribution and detection of a one-cent discrepancy. Add `--previous <pre-auditor-binary>` to that test to exercise an upgrade from existing journals.

The [PostgreSQL migration drill](../verify/rail/test-rail-pg-auditor.ts) needs Bun 1.5+ and a running Docker engine with access to `postgres:18`. It creates its own temporary database with TLS, migrates a partially verified run, compares the receipt, kills and restarts PostgreSQL with SQLite unavailable, and checks replay across three releases. Add `--colima` to its command when using Colima’s private loopback. This exercises process recovery. The Railway archive restore is a separate test.

```sh
RUN_DIR="$(mktemp -d)"
blood --frozen build flatline.sim.rail.main --release -o "$RUN_DIR/flatline-rail"
bun verify/rail/test-rail-recovery.ts "$RUN_DIR/flatline-rail"
bun verify/rail/test-rail-recovery.ts "$RUN_DIR/flatline-rail" --backlog
bun verify/rail/test-rail-auditor.ts "$RUN_DIR/flatline-rail"
blood --frozen build flatline.sim.pgauditor.main --release -o "$RUN_DIR/flatline-auditor"
bun verify/rail/test-rail-pg-auditor.ts "$RUN_DIR/flatline-rail" "$RUN_DIR/flatline-auditor"
node --test apps/web/scripts/test-reliability-ui.mjs apps/web/scripts/test-throughput.mjs apps/web/scripts/test-history.mjs
```

The homepage and order-flow graphs buffer about 1.6 seconds of measured data to scroll continuously. They stop at the latest sample, leave gaps in the history and respect reduced motion. Run `node --test apps/web/scripts/test-deployment.mjs apps/web/scripts/test-probe.mjs apps/web/scripts/test-throughput.mjs` to check these behaviours.

## Verify the production result

`npm run test:portal` starts a local production listener and a disposable HTTP hub. It checks legacy redirects, proxy responses with and without a hub, offline reading copies, the built docs, index and WASM. Run it from `apps/web/` after building.

| Request or check | Expected result |
| --- | --- |
| `/`, `/statecharts`, `/sponsor` | Prerendered public pages with interactive graphics. Public examples work without the cluster. |
| `/reliability` | Prerendered topology with an incremental order stream after hydration. Losing the feed stops the traffic and marks the last sample. |
| `/api/history` | HTTP 200 with aggregate history or JSON `null` when unconfigured. Invalid cursors return 400. An unavailable or invalid configured upstream returns 503. |
| `/console`, `/battlefield` | HTTP 308 to `/reliability`. The former `/markdown/console` redirects to `/markdown/reliability`. |
| `/why`, `/docs`, `/docs/api-reference` and `/performance` | On a direct anonymous visit, `X-Bless-Cache: prerender` and no scripts. Each explain report should show `build.browser.mode` of `html` and `wireBytesWithGzip` of 0. |
| `/docs/does-not-exist` | HTTP 404. |
| `/llms.txt` | The GET handler returns plain text prepared from the documentation when the server module loads. |
| `/flatline_sim.wasm` | HTTP 200 with `application/wasm`. The ABI test checks the local binary separately. |
| `/api/health` | HTTP 200 with `ok` from the portal itself. |
| `/api/live/health` and `/api/live/live/frame?since_seq=0` | The proxy forwards to `/health` and `/live/frame` on the hub. An unavailable hub returns 503. The shorter `/api/live/frame` is outside the allowlist and returns 403. |

If the docs gain JavaScript, inspect `build.browser.reason` and the imports shared by the page and its layouts. Development includes React Refresh. Measure a successful production build, since a failed build can leave the previous output in place. See [browser JavaScript](https://vesseljs.com/rendering) and [debugging](https://vesseljs.com/debugging).

## Package for deployment

The four Dockerfiles select the pinned Linux compiler for ARM64 or AMD64 and check its SHA-256 digest. Build natively where possible. AMD64 builds require x86-64-v3, including under emulation. Keep the Railway configuration files and Dockerfiles at the repository root.

Use the repository root as the build context for [Dockerfile](../Dockerfile). It builds the WASM, installs the locked npm dependencies, builds the portal and starts Vessel on the supplied `PORT`. Keep `.vessel/build` private and `.vessel` writable by the runtime user. The default listener on supported systems is Blood, with Node handling React, loaders and API routes. The same build can use the Node listener with `npm start -- --engine node`.

[The portal example](../railway.portal.toml) checks `/api/lab/resilience.backoff` to confirm catalogue loading. Use `/api/health` for a basic liveness check. For an isolated development deployment only, set `FLATLINE_BACKEND_URL` to the private hub address on the server. [Dockerfile.blood](../Dockerfile.blood) builds the separate cluster services. Use test data and keep the experimental listener behind an established proxy for TLS termination.

Verify the deployed WASM response. The pinned listener serves it with the correct MIME type but leaves compression to the hosting layer.

### Before publishing the developer CLI installer

Regenerate [the installer](../apps/web/public/install.sh) from the repository root
with `sh apps/dev-cli/scripts/bootstrap.sh > apps/web/public/install.sh`.
The portal image builds its CLI feed with [fetch-cli.sh](../apps/web/scripts/fetch-cli.sh).
It verifies the signed platform manifests against the public key at
`apps/web/public/cli-release.pub`, checks expiry and compares the archive
digests before packaging. An expired manifest or unavailable release blocks
the image build. Keep private signing material outside the checkout.

Test installation in a disposable prefix. See the [developer CLI guide](../apps/dev-cli/README.md)
for local release and update tests.
