# Configuration

The hub reads one JSON file, which holds no secret: Railway tokens appear
only as the names of the environment variables that hold them, and agent
tokens only as their SHA-256. Pass it with `--config`, or set
`RAILWAY_MCP_HUB_CONFIG`.

Every key is checked, unknown keys included, and every problem is reported
at once, with its path. The hub doesn't start until the file is valid and
every token is accepted by Railway.

## The file

```json
{
  "server": {
    "host": "127.0.0.1",
    "port": 8080,
    "allowedOrigins": [],
    "allowedHosts": []
  },
  "railwayTokens": {
    "shop-staging": { "env": "RAILWAY_TOKEN_SHOP_STAGING" },
    "shop-production": {
      "env": "RAILWAY_TOKEN_SHOP_PRODUCTION",
      "projectId": "<project ID>",
      "environmentId": "<environment ID>"
    }
  },
  "agents": {
    "shop-agent": {
      "tokenSha256": "<64 hex digits>",
      "grants": [
        { "railwayToken": "shop-staging", "access": "full" },
        { "railwayToken": "shop-production" }
      ]
    }
  }
}
```

### `server` (optional, for `serve`)

| Key | Default | Meaning |
| --- | --- | --- |
| `host` | `127.0.0.1` | Address to bind. Any address other than loopback carries agent tokens over the network: put TLS in front |
| `port` | `8080` | Port to bind; `0` picks a free one |
| `allowedOrigins` | `[]` | Origins (`https://example.com`) whose requests pass the `Origin` check; a request with any other `Origin` header is refused with 403. MCP clients send none. The hub answers no CORS preflight, so listing an origin doesn't make it callable from a web page |
| `allowedHosts` | `[]` | Host names allowed in the `Host` header, whatever its port. On a loopback bind, `localhost`, `127.0.0.1`, `[::1]` and the bound address are always allowed and nothing else unless listed, which stops DNS rebinding. On any other bind, the header is checked only if this lists names |

`--host` and `--port` on the command line override the file.

### `railwayTokens`

Each entry names one Railway **project token**. Railway binds a project token
to one project and one environment; the hub reads which ones with Railway's
`projectToken` query when it starts, and logs them.

| Key | Required | Meaning |
| --- | --- | --- |
| `env` | yes | The environment variable holding the token. Surrounding whitespace is dropped; whitespace inside is refused |
| `projectId` | no | **Pin:** the project the token must belong to |
| `environmentId` | no | **Pin:** the environment the token must belong to |

Pin every token you can. Without pins, a token swapped into the wrong
variable would give an agent another environment; with them, the hub refuses
to start. `check` prints each token's project and environment IDs, ready to
pin. A token no agent is granted isn't read, and is reported as a warning.

Names (of tokens and agents) are 1 to 64 letters, digits, `.`, `_` or `-`,
starting with a letter or digit.

### `agents`

| Key | Meaning |
| --- | --- |
| `tokenSha256` | The SHA-256 of the agent's token, from `railway-mcp-hub token`. Each agent needs its own |
| `grants` | One or more grants, each `{ "railwayToken": <name>, "access": <access> }` |

`access` is `read-only` (the default), `full`, or a list of capabilities:
`deploy`, `variables`, `configure`. One agent can't hold two grants that
reach the same environment, and can't be granted the same token twice.

### `railway` (optional)

`{ "apiUrl": "https://..." }` replaces Railway's API URL,
`https://backboard.railway.com/graphql/v2`. It must be https, or http on a
loopback address; it exists for testing against a local stand-in.

## Agent tokens

`railway-mcp-hub token` prints a new token (`rmh_` and 43 more characters,
256 random bits) and its SHA-256. The hub accepts only tokens of that shape,
so a weak hand-made token can never work. Agents send theirs as
`Authorization: Bearer <token>`.

To revoke a token, remove its agent (or its hash) and restart. To rotate one,
issue a new token, replace the hash, restart, and update the agent.

## Environment variables

| Variable | Used by | Meaning |
| --- | --- | --- |
| `RAILWAY_MCP_HUB_CONFIG` | all | The configuration file, when `--config` isn't given |
| The variables the file names | `serve`, `check`, `stdio --config` | The Railway project tokens |
| `RAILWAY_TOKEN` | `stdio` without `--config` | The one project token |
| `RAILWAY_MCP_HUB_ACCESS` | `stdio` without `--config` | `read-only` (default), `full`, or a comma-separated list of capabilities |
| `RAILWAY_MCP_HUB_API_URL` | `stdio` without `--config` | As `railway.apiUrl` |

Any of them can also be set in a dotenv file (`NAME=value`, one per line;
`#` comments, quotes and `export` are accepted). The hub reads the `.env`
beside the configuration file when there is one, or the file `--dotenv`
names, which must exist. A variable already set in the environment keeps
its value, so a service manager or container can override the file. The
hub logs how many variables it read from which file, never their names or
values, and warns when other users of the machine can read the file. `stdio`
without `--config` reads a file only when `--dotenv` names one, since its
client may start it in any directory.

## Commands

```
railway-mcp-hub serve --config <file> [--host <host>] [--port <port>] [--dotenv <file>]
railway-mcp-hub stdio [--config <file> --agent <name>] [--dotenv <file>]
railway-mcp-hub token
railway-mcp-hub check --config <file> [--dotenv <file>]
```

- **`serve`** serves every agent at `http://<host>:<port>/mcp`, over
  Streamable HTTP. `GET /healthz` answers `ok` without a token, for health
  checks. Every other path is 404. It stops cleanly on SIGTERM or SIGINT. An
  agent may have at most 8 tool calls running at once; more are refused with
  a message saying so. `subscriptions/listen` is refused: an agent's tool
  list never changes, so there is nothing to listen for.
- **`stdio`** serves one agent over stdin and stdout: from the environment
  alone (`RAILWAY_TOKEN`, `RAILWAY_MCP_HUB_ACCESS`), or as `--agent` from a
  configuration file, in which case only that agent's Railway tokens are
  read (the others needn't be set) and nothing of the other agents is
  logged.
- **`token`** issues an agent token.
- **`check`** validates the file, asks Railway for every token's scope,
  refuses a pin that doesn't match, and prints each agent's access.

Exit codes: `0` success; `1` an invalid configuration, a refused token, or
any other failure; `2` a usage error.

## Logs

One JSON object per line on stderr (stdout carries MCP in stdio mode). Logs
hold no token, no variable value and no tool argument.

| `event` | When |
| --- | --- |
| `token_scope` | At start, for each token: the project and environment it reaches |
| `agent` | At start, for each agent: its grants and access |
| `config` | A configuration warning, such as an unpinned token |
| `env_file` | At start, the dotenv file read and how many variables it set; a warning if other users can read it |
| `listening` | The server is ready; `message` is its URL |
| `plain_http` | `serve` is bound to a non-loopback address |
| `mcp_request` | Each authenticated MCP request: `agent`, the JSON-RPC method in `message`, the tool in `tool`, and the HTTP `status`; calls refused before any tool runs (an unknown tool, invalid arguments) included |
| `tool_call` | Each call that reaches a tool: `agent`, `tool`, `ok`, `ms`, and the `projectId`, `environmentId` and `serviceId` it acted on |
| `refused` | A request refused at the door, with the reason in `detail` (no token, invalid token, a foreign origin or host, a body too large) and the client's `address` |
| `mcp`, `stdio` | A protocol or transport error |
