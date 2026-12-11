/**
 * Keeps the documentation true to the code: the configuration examples
 * validate, and every tool and argument is documented.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config/schema.ts';
import { ALL_TOOLS } from '../src/tools/index.ts';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function configExamples(markdown: string): unknown[] {
  return [...markdown.matchAll(/```json\n([\s\S]*?)```/g)]
    .map((match) => match[1] ?? '')
    .filter((block) => block.includes('"railwayTokens"'))
    .map((block) =>
      JSON.parse(
        block
          .replace(/<(?:64 hex digits|hash from step 2)>/g, 'a'.repeat(64))
          .replace(/<(?:project|environment) ID>/g, 'example-id'),
      ),
    );
}

describe('the documentation', () => {
  it('has configuration examples that validate', () => {
    const examples = [
      ...configExamples(read('README.md')),
      ...configExamples(read('docs/configuration.md')),
    ];
    expect(examples.length).toBeGreaterThanOrEqual(2);
    for (const example of examples) {
      const json = example as { agents: Record<string, { tokenSha256: string }> };
      // Each agent needs its own hash; the placeholders share one.
      Object.values(json.agents).forEach((agent, index) => {
        agent.tokenSha256 = index.toString(16).padStart(64, '0');
      });
      expect(() => parseConfig(json)).not.toThrow();
    }
  });

  it('documents every tool and every argument', () => {
    const tools = read('docs/tools.md');
    const readme = read('README.md');
    for (const tool of ALL_TOOLS) {
      expect(tools, tool.name).toContain(`\`${tool.name}\``);
      expect(readme, tool.name).toContain(`\`${tool.name}\``);
      for (const argument of Object.keys(tool.inputSchema.shape)) {
        expect(tools, `${tool.name}.${argument}`).toContain(`\`${argument}\``);
      }
    }
  });
});

describe('the systemd unit', () => {
  const unit = read('docs/railway-mcp-hub.service');
  const guide = read('docs/running.md');
  const execStart = /^ExecStart=(.+)$/m.exec(unit)?.[1]?.split(' ') ?? [];

  it('runs a command and options the CLI has', async () => {
    const { execFile } = await import('node:child_process');
    const usage = await new Promise<string>((resolve, reject) =>
      execFile(
        process.execPath,
        [new URL('../src/cli.ts', import.meta.url).pathname, '--help'],
        (error, stdout) => (error === null ? resolve(stdout) : reject(error)),
      ),
    );
    const [node, cli, command, ...options] = execStart;
    expect(node).toMatch(/^\//);
    expect(cli).toMatch(/\/dist\/cli\.js$/);
    expect(usage).toMatch(new RegExp(`^  ${command} `, 'm'));
    for (const option of options.filter((word) => word.startsWith('--'))) {
      expect(usage, option).toContain(`  ${option} `);
    }
  });

  it('matches the paths its guide sets up', () => {
    for (const path of execStart.filter((word) => word.startsWith('/'))) {
      expect(guide, path).toContain(path);
    }
    expect(guide).toContain(`sudo -u railway-mcp-hub ${execStart.slice(0, 2).join(' ')} check`);
    expect(unit).toMatch(/^User=railway-mcp-hub$/m);
    expect(guide).toContain(
      'useradd --system --no-create-home --shell /usr/sbin/nologin railway-mcp-hub',
    );
  });
});
