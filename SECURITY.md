# Security policy

## Report a vulnerability privately

Use [GitHub private vulnerability reporting](https://github.com/blood-works/flatline/security/advisories/new)
if available. Otherwise contact the maintainers privately through the
[Blood Works organisation](https://github.com/blood-works). Keep sensitive
reports out of public issues and pull requests.

Include the revision, Flatline and Blood versions, affected component,
expected behaviour and a minimal reproduction with synthetic data. Remove
credentials, database URLs, personal information and private journals.

## Deployment boundaries

Flatline 0.1.1 targets the pre-alpha Blood 0.0.28 compiler. Blood's crypto
and TLS bindings remain unaudited. Keep TLS termination and public API
protection on established infrastructure. Restrict the admin API, workers
and simulation services to private networks.

Use the [portal deployment guide](docs/vessel.md) and
[account configuration guide](docs/catalogue-access.md) before enabling
access. Keep signing keys, credentials, SQLite journals and backups out of
Git and container build contexts. Restore and test a separate copy before
switching storage. A lost response to a write requires reconciliation.
