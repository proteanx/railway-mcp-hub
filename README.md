# railway-mcp-hub

One MCP server for many AI agents, each confined to its own Railway
projects: read-only and secret-free by default.

**Status:** in development, not yet released.

## Requirements

- Node 24
- pnpm 11.29.0 (corepack picks it from `package.json`)

## Development

```sh
pnpm install
pnpm check    # lint, typecheck and unit tests
pnpm build    # compile src/ to dist/
```

Contributors and coding agents: read [AGENTS.md](AGENTS.md) first.

## License

MIT, see [LICENSE](LICENSE).
