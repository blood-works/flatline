# Region and authentication

| Region | Connection | Only MCP endpoint |
|---|---|---|
| Tripo international | tripo | https://openapi-mcp.tripo3d.ai/mcp |

This skill supports only Tripo international and needs a Tripo international account from https://developers.tripo3d.ai/en. Tripo China accounts, credits, tasks, uploads and downloads are not available through it; never switch to another Tripo endpoint or reuse another account's session.

The hosted endpoint uses Streamable HTTP with OAuth DCR auto-discovery (`https://openapi-mcp.tripo3d.ai/mcp`). The user completes authorization in their host's authentication UI (Antigravity Plugin Accounts tab, or Codex MCP OAuth login); authorization codes and tokens must never be sent to the agent or written to the repository. Stop if authorization fails.

Disabling or uninstalling the plugin/skill does not revoke access; the user revokes it by deleting the authorized key on the API Keys page of the Tripo console. Tasks stay bound to the account that created them.
