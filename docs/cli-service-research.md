# Flatline CLI and hosted catalogue

Research and proposed product decisions, 31 December 2026. The working pair is Flatline 0.1.0 and Blood 0.0.28. Commands, routes, service boundaries and plans below describe a proposal unless marked as observed.

## Recommendation

Ship a standalone native Blood client under the command `flatline`. Require a free website account for the hosted MCP service. Keep public documentation, the core state machine and workflow packages, local recommendations and ordinary project builds usable without an account. Give users a reason to sign up when they first need a maintained example, failure scenario or verification result.

The purchase worth testing is ongoing engineering support through software. A team can ask which example fits a design, which version it was tested against, what failed after a compiler upgrade and which of its pinned workflows need attention. A static diagram by itself gives a team little reason to renew.

## What exists today

- [The operator package](../apps/cli/package.blood) brings storage, terminal and transport dependencies into the executable. [Catalogue search](../apps/cli/catalogue.blood) decompresses an embedded snapshot. [Project setup](../apps/cli/init.blood) invokes Python from a matching installation. The [installer](../tools/agents/install.py) copies the reference workspace, source and skills.
- [The portal](../apps/web/src/server/catalogue.server.ts) already serves search, records, diagrams, scenario briefs and complete bundles. [The catalogue guide](catalogue.md) documents bulk offline export. [The compiler mapping](../apps/web/src/catalogue/compiler.ts) supplies exact symbols, test selectors and capability ceilings.
- A login check on MCP alone would leave equivalent public files and previously distributed binaries available. Treat them as the public baseline. Keep future paid material in separate server-side storage and publication jobs. Check the public API, lab, search index, static pages, downloadable archives, source maps, offline caches and CLI artefacts for unintended disclosure. Preserve [third-party notices](../apps/web/public/catalogue-notices.txt) and review rights before repackaging source material.

## Patterns worth adopting

| Precedent | What to take from it |
| --- | --- |
| [Context7 onboarding](https://github.com/upstash/context7#installation) and [plans](https://context7.com/plans) | A single setup flow for skills or MCP, a way to remove it and an upgrade path based on sustained use. Measure real workloads before choosing limits. |
| [Sentry CLI MCP](https://cli.sentry.dev/commands/mcp/) and [skills](https://cli.sentry.dev/agentic-usage/) | A local stdio server shares the CLI login. Agent configuration contains a command, with no bearer token to copy. |
| [Stripe CLI documentation](https://docs.stripe.com/cli/docs) | Make searching and reading docs useful directly from a terminal and through scripts. |
| [GitHub CLI sign-in](https://cli.github.com/manual/gh_auth_login) | Browser authentication with credentials in the platform credential store. For Flatline require explicit configuration if a secure store is absent. |
| [Claude Code update behaviour](https://code.claude.com/docs/en/setup#auto-updates) | Native builds can stage updates for next launch. Respect package manager ownership and report the latest check in diagnostics. |

## How a user connects

**From the site.** A public catalogue record offers “Use with my agent”. Sign up or sign in and keep the selected record through the return journey. Choose a client. Browser and cloud agents can connect to the hosted Streamable HTTP endpoint without installing anything locally. The site shows connected applications, last access, revocation and current allowance. Offer a real test lookup of the selected record as the final step.

**From the terminal.** The signed binary works immediately for local help and design decisions. Interactive setup detects supported hosts, previews user-level changes, opens the website, grants read access, registers the local MCP server by absolute path and checks an authenticated lookup. If a hook requires trust, show the exact host action and retain a pending state. No project edits during account setup. Provide reversible removal, preserve pre-existing configuration, and leave other agents alone.

```console
flatline setup
flatline auth status --json
flatline doctor --json
flatline recommend --in-memory "ignore repeated button presses"
flatline docs search "lost payment reply" --json
flatline catalogue show resilience.backoff --json
flatline mcp serve
flatline update --check
```

Keep existing public command forms such as `flatline --json catalogue show ID`. A hosted command in a noninteractive process should return a stable error code and a login command. Never open a browser in a hook, CI process or MCP tool call. Use stdout exclusively for MCP frames when serving. A CLI signup cannot grant another client's consent or accept its hook trust prompt. [Codex hooks](https://developers.openai.com/codex/hooks/) require review. [Codex MCP](https://developers.openai.com/codex/mcp/) and [Claude Code](https://code.claude.com/docs/en/mcp) support both local and remote connections.

## Standalone project and service boundaries

**Implementation update.** The monorepo supersedes the separate repository proposal below. The [developer CLI](../apps/dev-cli/README.md) builds from the same workspace and lockfile as the libraries. Its platform archives and release tags remain independent.

1. **Proposed blood-works/flatline-cli project.** Its own workspace, lockfile, CI and release tags. Compile a native executable in Blood using first-party CLI and MCP packages. Include a small public example set and local rules. Move project planning, dry run, dependency installation, configuration and diagnostics out of the Python production path. Blood and Clang are needed for compiling user projects, not looking up docs. Obtain versioned dependencies from verified release artefacts. No sibling checkout assumptions.
2. **Library and operations.** Keep the state machine, workflows, stores and test fixtures with the library. Move the database operator and dashboard to a separately installed `flatline-ops`. Preserve existing scripts through a documented forwarding period. Never silently replace the existing operator on PATH. Credentials for docs must have no authority over a workflow database.
3. **Catalogue publication.** Use the existing source model and compiler references. Produce immutable revisions containing content, provenance, content digest, supported Blood and Flatline versions, test results and the exact source revision. Publish a revision only after validation. Keep the previous revision available for reproducible builds and pinning. Distinguish design analogies and API contracts from tested machines. Never count contracts as additional workflows.
4. **One hosted service.** Start with the current Vessel service and a private database or object store. Share one catalogue query implementation, account checks and usage ledger across the website, CLI API and remote MCP. Keep public pages cacheable. Scope private caches by account, workspace, permissions and revision. Keep credentials and private bundles out of public static output. The local MCP adapter uses the CLI's authenticated API client. A remote MCP client goes directly to the hosted endpoint.

For the first release expose only four read-only MCP tools. Let agents fetch the smallest useful answer first.

| Tool | Response |
| --- | --- |
| `search_catalogue` | Ranked IDs, level, evidence category, short reasons, pagination and revision |
| `get_pattern` | State machine, workflow or system, related IDs in both directions, citations and implementation boundaries |
| `get_scenario` | One failure trace, expected commands, prohibited effects, required store guarantees and counterexample |
| `get_verification` | Compiler version, pinned source, test selection, actual execution status, skips and exclusions |

A request for “sync orders after a missed webhook” should lead from system to workflow to cursor and inbox machines. Provider API contracts sit alongside the chain. The agent can decide to use plain Blood. Compiler arguments are data for review in the matching workspace. The hosted service cannot execute arbitrary commands on the developer's machine. Keep source code, environment variables and raw agent prompts local by default.

## Identity and free access

Use one website identity with separate grants for the CLI and remote clients. For desktop CLI sign-in use the system browser, authorization code with PKCE and a loopback callback. Use the device flow where a browser callback is impractical. See [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html), [RFC 8628](https://www.rfc-editor.org/rfc/rfc8628.html) and [OAuth security guidance](https://www.rfc-editor.org/rfc/rfc9700.html).

For remote MCP implement [protected resource metadata and audience validation](https://modelcontextprotocol.io/specification/latest/basic/authorization) over [Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports). Test existing and newer clients. Prefer client ID metadata documents where supported, with pre-registration or legacy dynamic registration only where required. Validate issuer, audience, expiry and read scopes. Enforce user and organisation access on each request. Never pass an incoming MCP token through to an unrelated service.

Evaluate [WorkOS AuthKit for MCP](https://workos.com/docs/authkit/mcp) and [CLI sign-in](https://workos.com/docs/authkit/cli-auth) first. Test the actual audience on manually registered clients. WorkOS documents a difference in resource handling between manual and dynamically registered clients. Do not weaken audience checks to make a demo work. [Clerk's MCP support](https://clerk.com/docs/guides/ai/mcp/build-mcp-server) is a second candidate. No provider has been selected or tested here.

Keep TLS termination and production credentials behind established implementations. The installed Blood toolchain labels its own HTTPS client stack unaudited. Use an established platform transport and credential store through narrow bindings for the native client. Test sign-out, revocation, token rotation across concurrent CLI and MCP processes, account switching and a lost refresh response before a public beta.

## Using Flatline to build Flatline

| Operation | Smallest mechanism | Failure test |
| --- | --- | --- |
| Decide which layer fits | Pure state machine or rules | Same event in another mode produces a different command. A discount calculation adds no dependency. |
| Setup across several clients | Resumable workflow with a local journal | Exit after registration, restart, inspect actual host configuration and avoid duplicate entries. Never record access tokens in the journal. |
| Refresh credentials | Single refresh owner per grant | Two clients race. Re-read the current credential after acquiring ownership. Reauthorise if a rotated token cannot be recovered. |
| Publish a revision | Durable batch barrier and atomic promotion | One failed or missing test shard leaves the previous catalogue live. Duplicate reports cannot release a build. |
| Upgrade the executable | Staged update with recovery on next invocation | Kill before and after activation, interrupt a download, corrupt an artefact and race two launches. One known-good version must start. |
| Change plan or access | Durable event inbox and reconciliation | Duplicate or reordered billing notifications converge on authoritative access. Reconcile ambiguous external results before retrying. |

Keep simple lookups and individual reads lightweight. A local state decision needs no database. Use a durable journal when interruption leaves multiple steps to reconcile.

## Installation, automatic updates and paid plans

Offer signed macOS and Linux binaries first, testing each CPU architecture before advertising it. Support a user-local native installer and Homebrew. Add Windows after native build, credential storage and replacement tests. Use [Apple notarisation](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) for direct Mac releases. For native installs, check periodically outside the main command path, stage in a versioned directory, verify signed expiring metadata and artefacts with an established [TUF implementation](https://theupdateframework.io/docs/overview/), run a self-test and atomically switch the next launch. Do not require an update server for ordinary commands.

Keep a last-known-good build and recover safely under signed rollback policy. Offer stable and preview channels, manual updates and an off switch. Leave Homebrew upgrades to Homebrew. Pin CI. Keep the CLI, Blood compiler, project library version, catalogue revision and trusted hook definitions independent. An automatic update must never rewrite a lockfile, change the compiler or silently expand the privileges of a trusted hook.

Start with free signup, no card and a visible fair-use allowance. Keep discovery, auth checks, status and failed requests outside billable usage. Track completed research requests, transferred content, successful setup, time to first useful result, repeat use and which records are pinned. Avoid logging raw queries by default. Make retries idempotent and combine usage across CLI and MCP. A single user task can issue several calls, so establish actual cost per successful task before pricing.

Introduce hosted feature entitlements now. Later, paid individual access could add higher allowances, revision comparisons and alerts. Team plans could add private catalogues, shared pins, policy checks and CI evidence. Enterprise options could include signed offline snapshots, audit history and support. [Stripe Entitlements](https://docs.stripe.com/billing/entitlements.md?dashboard-or-api=api) illustrates mapping purchased products to features. No payment integration is needed for the free launch.

## First release gate

1. Prove one complete path on a clean machine with no checkout, Python or compiler. Install, sign up through the site, connect Codex, retrieve a known record and revoke access. Confirm the next private lookup fails and local recommendations still work.
2. Repeat through an independent remote MCP client without the CLI. Verify both clients see the same revision, citations and account limits. Check wrong audience, revoked access, organisational isolation and offline behaviour.
3. Run the fresh-agent suite with natural prompts and actual hook delivery. Distinguish host trust, successful discovery, good pattern choice and appropriate restraint. Verify no AGENTS.md changes.
4. Exercise a signed upgrade, failure recovery and package-manager coexistence before enabling automatic updates. Add paid plans only after the team can measure recurring value.

## Feasibility evidence

A disposable standalone Blood 0.0.28 package built with four first-party dependencies and only the Stdio capability. A single public fixture came from the existing `resilience.backoff` record. Check and lint passed. The resource metadata match and mismatch test passed uncached in native and VM execution. A local protocol harness passed discovery, tool listing, structured lookup and unknown-ID handling on both 2025-11-25 and 2026-07-28.

Codex CLI 0.180.0-alpha.5.1 in a disposable Codex home registered the executable, reported a connected server, called the tool through its app server and received both the expected compiler symbol and an unknown-ID error. No model prompt was submitted. The test registration was removed. The Python harness was external to the Blood executable. This establishes local interoperability for that fixture. Hosted authentication, production transport, actual remote MCP, installer upgrades, automatic hook delivery and billing remain untested.
