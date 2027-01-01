# Free catalogue access

The portal owns accounts, CLI device grants and the authenticated MCP service. The [developer CLI](../apps/dev-cli/README.md) owns the Blood client, discovery hooks, setup workflow and release installer. The current development pair is Flatline 0.1.1 and Blood 0.0.28. Existing public handbook pages, catalogue exports and database operator commands are unchanged.

## Signup

Open `/connect?view=signup`. Enter your email address, optionally enter your company name, then select **Send verification code**. Enter the eight digits from the email in the same browser tab. After **Verify email**, select **Create passkey** and complete the device prompt. A passkey can be verified with a fingerprint, face or device PIN. No biometric data is sent to Flatline.

The server creates an account only after verifying the mailbox and the WebAuthn registration. A code expires after ten minutes and permits five attempts. The server consumes successful verification once and binds the email to the registration challenge. Changing the email requires another code. Each WebAuthn challenge expires after three minutes and is consumed on the first attempt. A verified email is unique. Company names are self-reported, confer no permissions and do not create shared accounts.

Return to `/connect` to sign in with a discoverable passkey. There is no password, email sign-in, email recovery or support override. Use a recoverable passkey. The current version supports one passkey per account. Losing it without device backup can lock the user out. Signing out ends the browser session. Revoke connected applications separately on the same page.

## Connect an agent

Run `flatline setup --dry-run` to preview Codex registration, skills and hooks, then `flatline setup --origin https://your-catalogue.example` with the actual website origin. For CLI-only access use `flatline login --origin https://your-catalogue.example`. Enter the displayed device code on the signed-in website. It expires after ten minutes. This code is distinct from the email verification code. Only approve a connection you started. Run `flatline doctor --json` and review new hooks with `/hooks` in Codex.

A remote MCP host can connect directly to `/mcp`. The portal advertises the OAuth server and protected resource, registers public clients, prompts for consent, verifies the PKCE challenge and binds the grant to the resource. Only `catalogue:read` is available. CLI grants expire after 30 days. Remote tokens last up to one hour with rotating refresh credentials limited to the original 30 days. The website can revoke either grant. All access is free. Rate limits protect the service. No card, billing provider or paid entitlement is involved.

The read tools are `search_docs`, `search_catalogue`, `get_pattern`, `get_scenario` and `get_verification`. Verification returns compiler references and a status of `not_run`. The service never runs client-supplied commands.

## Service configuration

Run the existing Vessel production build with Node 22.24+ on a single instance and a persistent private local volume for SQLite and its WAL. Terminate HTTPS at a trusted reverse proxy. Restrict the origin, enforce request sizes and rate limits, exclude private routes from caches, and redact cookies, authorization headers, request bodies and OAuth query strings from logs. Use a fresh database for the first deployment. The service refuses development schemas without verified emails.

| Environment setting | Purpose |
| --- | --- |
| FLATLINE_PUBLIC_ORIGIN | Canonical HTTPS portal origin without a trailing slash or path. Keep the hostname stable for WebAuthn. HTTP is allowed for loopback tests only. |
| FLATLINE_ACCOUNTS_DB | Absolute path outside public assets and source trees, inside a directory readable only by the service account. Back it up securely. |
| FLATLINE_SMTP_HOST | Authenticated mail relay hostname. |
| FLATLINE_SMTP_PORT | Defaults to 465 with TLS. Other ports require STARTTLS. |
| FLATLINE_SMTP_USER and FLATLINE_SMTP_PASSWORD | Relay credentials supplied by the deployment secret store. |
| FLATLINE_SMTP_FROM | Verified sender mailbox without a display name. |
| FLATLINE_CALLBACKS | Optional comma-separated list of exact HTTPS redirect URIs for approved remote clients. Loopback HTTP callbacks are also supported. |

The accounts database holds email, verification time, optional company, passkey public key, credential ID, opaque handle, signature counter, expiring sessions and hashed grants. Keep the database and its backups private. Browser sessions last seven days. The service does not have account deletion or recovery tooling yet. Protect the signup and email routes against automated abuse at the edge before public rollout.

## Test without external email

From `apps/web/`, run `npm run check`, `npm run build` and `npm run test:access`. The suite launches an ephemeral HTTP server, SQLite database and loopback SMTP sink. Only synthetic addresses under example.invalid reach the test sink. The test uses generated credentials and actual registration and assertion verification. It also exercises the browser script with a simulated authenticator. Neither verifies a physical biometric prompt.

To include Codex acceptance, build `flatline.dev.main` from the repository root, then pass the absolute paths to `apps/dev-cli/tests/acceptance.ts` and the binary through FLATLINE_ACCEPTANCE_RUNNER and FLATLINE_ACCEPTANCE_CLI when invoking `npm run test:access`. See the [developer CLI guide](../apps/dev-cli/README.md) for packaging, trust, offline use and update signing. No server deployment, release signing or publication occurs during testing.
