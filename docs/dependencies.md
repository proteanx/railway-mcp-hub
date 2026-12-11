# Dependencies

Every direct dependency, and why it is here. Versions are exact
(`saveExact` in `pnpm-workspace.yaml`) and were at least 7 days old when
added (`minimumReleaseAge`).

## Runtime pins

| What | Pin | Enforced by |
| --- | --- | --- |
| Node | 24 | `.nvmrc`; `engines.node` `>=24 <25`; CI reads `.nvmrc` |
| pnpm | 11.29.0 | `packageManager` in `package.json`, with its hash |

## Runtime

| Package | Why |
| --- | --- |
| `zod` | Validates the configuration file and every tool's arguments, with errors that name the path |
| `@modelcontextprotocol/server` | The official MCP TypeScript SDK's server, on its v2 line: it serves both the 2026-07-28 protocol and the 2025-era one, statelessly, over stdio and HTTP. Apache-2.0 |
| `@modelcontextprotocol/node` | The SDK's adapter from its fetch-style HTTP handler to Node's `http` server. It brings `hono` and `@hono/node-server`, which convert Node requests to web requests. Apache-2.0 |

## Development

| Package | Why |
| --- | --- |
| `typescript` | Typechecks the code and compiles `src/` to `dist/` for the published package |
| `@types/node` | Node's types for the compiler, on the 24 line to match the runtime |
| `@biomejs/biome` | Lint and format |
| `vitest` | Tests |
| `@modelcontextprotocol/client` | The SDK's client, which the end-to-end tests drive the hub with, in both protocol eras. Apache-2.0 |
| `graphql` | Validates every GraphQL document the hub sends against the snapshot of Railway's schema in `test/fixtures/`, and builds that snapshot (`pnpm schema:update`) |

## Install scripts

None run: `allowBuilds` is empty, and no dependency needs one.
