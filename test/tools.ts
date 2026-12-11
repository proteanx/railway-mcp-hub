/**
 * Builds tool contexts for the agents of the standard test configuration,
 * against a fake Railway API.
 */
import { buildPrincipals, discoverScopes, type Principal } from '../src/policy/principals.ts';
import { ServiceDirectory } from '../src/policy/resolve.ts';
import type { Tool, ToolContext, ToolResult } from '../src/tools/tool.ts';
import { loadTestConfig } from './config.ts';
import { FakeRailway, type FakeWorld, twoProjects } from './fake-railway.ts';

export const NOW = Date.parse('2026-12-10T12:00:00.000Z');

export interface ToolHarness {
  readonly fake: FakeRailway;
  readonly principals: ReadonlyMap<string, Principal>;
  context(agent: string): ToolContext;
  call(tool: Tool, agent: string, args?: Record<string, unknown>): Promise<ToolResult>;
}

export async function toolHarness(world: FakeWorld = twoProjects()): Promise<ToolHarness> {
  const fake = new FakeRailway(world);
  const client = fake.client();
  const config = loadTestConfig();
  const principals = buildPrincipals(
    config,
    await discoverScopes(config.railwayTokens.values(), client),
  );
  fake.calls.length = 0;
  const services = new ServiceDirectory();
  const context = (agent: string): ToolContext => {
    const principal = principals.get(agent);
    if (principal === undefined) {
      throw new Error(`no agent ${agent}`);
    }
    return { principal, railway: client, services, signal: undefined, now: () => NOW };
  };
  return {
    fake,
    principals,
    context,
    call: (tool, agent, args = {}) => tool.call(args, context(agent)),
  };
}
