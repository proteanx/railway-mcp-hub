# railway-mcp-hub

One MCP server for many AI agents, each confined to its own Railway
projects: read-only and secret-free by default.

**Status:** in development, not yet released to npm. Until then, run it from
source (see [Development](#development)) as `node dist/cli.js`.

## Why

Railway's own MCP server acts as you: through your CLI login, or through
OAuth limited to the workspaces and projects you choose, with member access
and no read-only mode. It doesn't accept project tokens. That's the right tool
for one person and one agent. It fits poorly when many agents, in many
sandboxes, each work on their own projects, and a stray command, or a prompt
injected into a log, shouldn't redeploy production or read its database
password.

railway-mcp-hub holds Railway **project tokens**, each of which Railway binds
to one project and one environment, and gives every agent a token of its own
and a list of **grants**. On every call it checks that the target is in one
of the agent's grants, and that the grant allows what the tool does. Then it
calls Railway with that grant's project token and no other, so Railway's own
scoping holds beneath the hub's.

```
agent A ── hub token A ──┐                                ┌── project token: shop/staging ──▶
agent B ── hub token B ──┼──▶ railway-mcp-hub ────────────┼── project token: shop/production ─▶ Railway
agent C ── hub token C ──┘   grant + capability, per call └── project token: blog/production ─▶
```

- **Deny by default.** An agent sees only its own projects and environments.
  A request for anything else gets the same answer whether or not it exists.
- **Read-only and secret-free unless granted more.** By default an agent can
  read projects, services, deployments, logs, status and domains. Variable
  tools are absent, and variable values (and credentials in URLs, bearer
  tokens, private keys) are scrubbed from logs and settings; see
  [docs/security.md](docs/security.md) for what scrubbing can't catch.
- **Railway's tool names.** Tools keep the names, arguments and output
  formats of the MCP server built into Railway's CLI (`railway mcp local`),
  so prompts written for it carry over.
- **One process, many agents.** Streamable HTTP for a shared server, stdio for
  a single agent; both MCP protocol revisions in use (2026-07-28 and
  2025-11-25).

## Quick start: one agent, one project (stdio)

Create a project token in Railway (the project's settings, **Tokens**), for
the environment the agent should see. Then add the hub to your agent; for
Claude Code, in `.mcp.json`:

```json
{
  "mcpServers": {
    "railway": {
      "command": "node",
      "args": ["/path/to/railway-mcp-hub/dist/cli.js", "stdio"],
      "env": { "RAILWAY_TOKEN": "${RAILWAY_TOKEN}" }
    }
  }
}
```

The agent can read; set `RAILWAY_MCP_HUB_ACCESS` to `full`, or to a list such
as `deploy`, to let it do more. In this mode the token sits in the agent's own
configuration, where the agent can read it, so the access level guards
against mistakes rather than against a determined agent. For a real boundary,
use the shared server below.

## Quick start: many agents (HTTP)

1. **Make a project token** in Railway for each project and environment the
   agents will use, and put each in a `.env` file beside the configuration
   file (`chmod 600 .env`), or in the hub's environment:

   ```sh
   RAILWAY_TOKEN_SHOP_STAGING=...
   RAILWAY_TOKEN_SHOP_PRODUCTION=...
   RAILWAY_TOKEN_BLOG_PRODUCTION=...
   ```
2. **Issue a token for each agent:**

   ```sh
   node dist/cli.js token
   ```

   It prints the agent's token, once, and the SHA-256 that goes in the
   configuration. Give the token to the agent; the hub keeps only the hash.
3. **Write the configuration,** `hub.json`:

   ```json
   {
     "railwayTokens": {
       "shop-staging": { "env": "RAILWAY_TOKEN_SHOP_STAGING" },
       "shop-production": {
         "env": "RAILWAY_TOKEN_SHOP_PRODUCTION",
         "projectId": "<project ID>",
         "environmentId": "<environment ID>"
       },
       "blog-production": { "env": "RAILWAY_TOKEN_BLOG_PRODUCTION" }
     },
     "agents": {
       "shop-agent": {
         "tokenSha256": "<hash from step 2>",
         "grants": [
           { "railwayToken": "shop-staging", "access": "full" },
           { "railwayToken": "shop-production" }
         ]
       },
       "blog-agent": {
         "tokenSha256": "<hash from step 2>",
         "grants": [{ "railwayToken": "blog-production" }]
       }
     }
   }
   ```

   A grant without `access` is read-only. `projectId` and `environmentId`
   **pin** a token: if the token in that variable belongs anywhere else, the
   hub refuses to start.
4. **Check it, then serve it:**

   ```sh
   node dist/cli.js check --config hub.json   # each token's scope, each agent's access
   node dist/cli.js serve --config hub.json   # http://127.0.0.1:8080/mcp
   ```

   By default the hub listens on `127.0.0.1`, which only agents on the same
   machine can reach. If they run elsewhere, such as in containers, VMs or
   other machines, bind every interface with `--host 0.0.0.0`, or bind one
   address. If port 8080 is taken by another service, as it often is, pick
   another port with `--port`. You can also set both in the configuration's
   `server` block ([docs/configuration.md](docs/configuration.md)):

   ```sh
   node dist/cli.js serve --config hub.json --host 0.0.0.0 --port 8787
   ```

   Off loopback, agent tokens cross the network: keep the hub on a network
   you trust or put TLS in front, and list the names agents reach it by in
   `server.allowedHosts`.

   To keep it running in the background and start it at boot, run it as a
   systemd service: [docs/running.md](docs/running.md) has the unit and
   the steps.

5. **Point each agent at it** with its own token, using the address and port
   the hub serves on:

   - Claude Code, `.mcp.json`:

     ```json
     {
       "mcpServers": {
         "railway": {
           "type": "http",
           "url": "http://127.0.0.1:8080/mcp",
           "headers": { "Authorization": "Bearer ${RAILWAY_HUB_TOKEN}" }
         }
       }
     }
     ```

   - Codex, `~/.codex/config.toml`:

     ```toml
     [mcp_servers.railway]
     url = "http://127.0.0.1:8080/mcp"
     bearer_token_env_var = "RAILWAY_HUB_TOKEN"
     ```

   - Zed, `settings.json` (Zed takes the header literally):

     ```json
     {
       "context_servers": {
         "railway": {
           "url": "http://127.0.0.1:8080/mcp",
           "headers": { "Authorization": "Bearer rmh_..." }
         }
       }
     }
     ```

Run the hub where the agents can reach it but can't read it: not inside
their sandbox, whose files and processes they control. It binds to
127.0.0.1 unless told otherwise; anywhere else, put TLS in front of it.
[docs/security.md](docs/security.md) says why, and what the hub can't
protect against.

## Access

| Capability | Adds |
| --- | --- |
| (none) | `whoami`, `list_projects`, `list_services`, `list_deployments`, `environment_status`, `get_service_config`, `get_logs`, `list_domains`, `domain_status` |
| `deploy` | `redeploy`, `restart_deployment` |
| `variables` | `list_variables`, `set_variables`, and unscrubbed output |
| `configure` | `generate_domain` |

A grant's `access` is `read-only` (the default), `full` (all three), or a
list such as `["deploy"]`, for an agent that ships without the hub ever
showing it a secret (though code it deploys can still read them: see
[docs/security.md](docs/security.md)). An agent sees a tool only if one of
its grants allows it, and each call is checked against the grant it
resolves to.

## Documentation

- [docs/configuration.md](docs/configuration.md): the configuration file,
  environment variables, commands, and logs.
- [docs/tools.md](docs/tools.md): every tool, its arguments and output, and
  how it compares with Railway's own server.
- [docs/security.md](docs/security.md): what the hub enforces, what it
  can't, and how to run it.
- [docs/running.md](docs/running.md): running it as a systemd service, at
  boot, confined to what it needs.
- [docs/dependencies.md](docs/dependencies.md): why each dependency is here.

## Development

Requires Node 24 and pnpm 11.29.0 (corepack picks it from `package.json`).

```sh
pnpm install
pnpm check            # lint, typecheck and tests
pnpm build            # compile src/ to dist/
pnpm schema:update    # refresh the snapshot of Railway's GraphQL schema
```

The tests never reach Railway: they run against a fake of its API. Every
GraphQL document the hub sends is validated against the schema snapshot.
Contributors and coding agents: read [AGENTS.md](AGENTS.md) first.

## License

MIT, see [LICENSE](LICENSE).
