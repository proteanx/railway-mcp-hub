/**
 * MCP clients for end-to-end tests, in either protocol era: `legacy` is the
 * 2025 handshake Zed and VS Code use; `modern` pins 2026-07-28, which Claude
 * Code negotiates.
 */
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';

export type Era = 'legacy' | 'modern';
export const ERAS: readonly Era[] = ['legacy', 'modern'];

export function newClient(era: Era): Client {
  return new Client(
    { name: 'railway-mcp-hub-test', version: '0.0.0' },
    era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
}

const CLI = new URL('../src/cli.ts', import.meta.url).pathname;

/** Starts the CLI's stdio server as a child process and connects to it. */
export async function connectStdio(
  era: Era,
  env: Record<string, string>,
  args: readonly string[] = ['stdio'],
): Promise<Client> {
  const client = newClient(era);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, ...args],
      env: { ...getDefaultEnvironment(), ...env },
      stderr: 'pipe',
    }),
  );
  return client;
}

/** The text of a tool result, and whether it was an error. */
export async function callText(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ readonly text: string; readonly isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const content = (result.content ?? []) as { type: string; text?: string }[];
  return {
    text: content.map((block) => (block.type === 'text' ? (block.text ?? '') : '')).join(''),
    isError: result.isError === true,
  };
}
