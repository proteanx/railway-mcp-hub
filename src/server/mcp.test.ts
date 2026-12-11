import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { loadTestConfig } from '../../test/config.ts';
import { FakeRailway, twoProjects } from '../../test/fake-railway.ts';
import { startHub } from '../hub.ts';
import { jsonLogger } from '../log.ts';
import { getLogs } from '../tools/logs.ts';
import { defineTool } from '../tools/tool.ts';
import { instructionsFor, toolsFor } from './mcp.ts';

const deployTool = defineTool({
  name: 'deploy_something',
  description: 'test',
  capability: 'deploy',
  inputSchema: z.strictObject({}),
  annotations: {},
  run: async () => 'ok',
});

async function hub() {
  const fake = new FakeRailway(twoProjects());
  const lines: string[] = [];
  const started = await startHub(loadTestConfig(), {
    log: jsonLogger((line) => lines.push(line)),
    fetch: fake.fetch,
  });
  return { hub: started, lines };
}

describe('toolsFor', () => {
  it('shows a capability tool only to an agent with that capability somewhere', async () => {
    const { hub: started } = await hub();
    const shop = started.principals.get('shop-agent');
    const blog = started.principals.get('blog-agent');
    if (shop === undefined || blog === undefined) {
      throw new Error('fixture');
    }
    expect(toolsFor(shop, [getLogs, deployTool]).map((tool) => tool.name)).toEqual([
      'get_logs',
      'deploy_something',
    ]);
    expect(toolsFor(blog, [getLogs, deployTool]).map((tool) => tool.name)).toEqual(['get_logs']);
  });
});

describe('instructionsFor', () => {
  it("tells the agent who it is and what it can reach, and nothing of other agents'", async () => {
    const { hub: started } = await hub();
    const blog = started.principals.get('blog-agent');
    if (blog === undefined) {
      throw new Error('fixture');
    }
    const text = instructionsFor(blog);
    expect(text).toContain('You are agent blog-agent');
    expect(text).toContain(
      '- project blog (id: proj-blog), environment production (id: env-blog-prod): read-only',
    );
    expect(text).not.toContain('shop');
  });
});

describe('startHub', () => {
  it("logs each token's scope and each agent's access, and never a token", async () => {
    const { hub: started, lines } = await hub();
    expect(started.agents).toBeDefined();
    const events = lines.map((line) => JSON.parse(line) as { event: string; message?: string });
    expect(events.filter((event) => event.event === 'token_scope')).toHaveLength(3);
    expect(events.find((event) => event.event === 'agent')?.message).toBe(
      'shop/production: read-only; shop/staging: full',
    );
    expect(lines.join('\n')).not.toMatch(/token-shop|token-blog/);
  });
});
