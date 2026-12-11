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

## Development

| Package | Why |
| --- | --- |
| `typescript` | Typechecks the code and compiles `src/` to `dist/` for the published package |
| `@types/node` | Node's types for the compiler, on the 24 line to match the runtime |
| `@biomejs/biome` | Lint and format |
| `vitest` | Tests |
| `graphql` | Validates every GraphQL document the hub sends against the snapshot of Railway's schema in `test/fixtures/`, and builds that snapshot (`pnpm schema:update`) |

## Install scripts

None run: `allowBuilds` is empty, and no dependency needs one.
