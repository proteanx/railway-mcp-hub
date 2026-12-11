/**
 * Refreshes test/fixtures/railway-schema.graphql from Railway's public GraphQL
 * API, which answers introspection without a token. The schema test validates
 * every operation the hub sends against this snapshot, so refresh it, rerun
 * `pnpm test`, and fix any operation that no longer validates.
 *
 * Usage: pnpm schema:update [api-url]
 */
import { writeFileSync } from 'node:fs';
import {
  buildClientSchema,
  getIntrospectionQuery,
  type IntrospectionQuery,
  lexicographicSortSchema,
  printSchema,
} from 'graphql';
import { DEFAULT_RAILWAY_API_URL } from '../src/config/schema.ts';
import { USER_AGENT } from '../src/version.ts';

const apiUrl = process.argv[2] ?? DEFAULT_RAILWAY_API_URL;
const target = new URL('../test/fixtures/railway-schema.graphql', import.meta.url);

const response = await fetch(apiUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
  body: JSON.stringify({ query: getIntrospectionQuery(), operationName: 'IntrospectionQuery' }),
  signal: AbortSignal.timeout(60_000),
});
if (!response.ok) {
  throw new Error(`introspection failed: HTTP ${response.status}`);
}
const body = (await response.json()) as { data?: IntrospectionQuery; errors?: unknown };
if (body.data === undefined || body.errors !== undefined) {
  throw new Error(`introspection failed: ${JSON.stringify(body.errors ?? 'no data')}`);
}
// Sorted, so that a refresh shows only what Railway changed.
const sdl = printSchema(lexicographicSortSchema(buildClientSchema(body.data)));
writeFileSync(target, `${sdl}\n`);
console.log(`wrote ${target.pathname} (${sdl.length} characters)`);
