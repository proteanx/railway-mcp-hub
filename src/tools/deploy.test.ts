import { describe, expect, it } from 'vitest';
import { twoProjects } from '../../test/fake-railway.ts';
import { toolHarness } from '../../test/tools.ts';
import { redeploy, restartDeployment } from './deploy.ts';

const MUTATIONS = new Set([
  'DeploymentRedeploy',
  'ServiceInstanceDeployLatestCommit',
  'ServiceInstanceDeployCommit',
  'DeploymentRestart',
]);

function mutations(harness: Awaited<ReturnType<typeof toolHarness>>) {
  return harness.fake.calls
    .filter((call) => MUTATIONS.has(call.operation))
    .map((call) => ({ operation: call.operation, token: call.token, variables: call.variables }));
}

describe('redeploy', () => {
  it('redeploys the latest deployment with the grant’s own token', async () => {
    const harness = await toolHarness();
    const result = await harness.call(redeploy, 'shop-agent', { environment_id: 'staging' });
    expect(result).toMatchObject({
      isError: false,
      text: 'Redeployed deployment dep-shop-api-staging-1 of service api in environment staging of project shop: the new deployment is dep-new-1. Use get_logs to follow it.',
      target: {
        projectId: 'proj-shop',
        environmentId: 'env-shop-staging',
        serviceId: 'svc-shop-api',
      },
    });
    expect(mutations(harness)).toEqual([
      {
        operation: 'DeploymentRedeploy',
        token: 'token-shop-staging',
        variables: { id: 'dep-shop-api-staging-1' },
      },
    ]);
  });

  it('refuses without the deploy capability, and sends nothing', async () => {
    const harness = await toolHarness();
    const production = await harness.call(redeploy, 'shop-agent', {
      environment_id: 'production',
      service_id: 'api',
    });
    expect(production).toMatchObject({
      isError: true,
      text: 'redeploy needs the "deploy" capability, which you don\'t have in environment production of project shop.',
    });
    const blog = await harness.call(redeploy, 'blog-agent');
    expect(blog.isError).toBe(true);
    expect(harness.fake.calls).toHaveLength(0);
  });

  it('deploys from the source, or one commit', async () => {
    const harness = await toolHarness();
    expect(
      (
        await harness.call(redeploy, 'shop-agent', {
          environment_id: 'staging',
          from_source: 'true',
        })
      ).text,
    ).toBe(
      'Triggered a deploy from the latest source for service api in environment staging of project shop. Use list_deployments and get_logs to follow it.',
    );
    expect(
      (
        await harness.call(redeploy, 'shop-agent', {
          environment_id: 'staging',
          commit_sha: 'ABCDEF1234567',
        })
      ).text,
    ).toBe(
      'Triggered a deploy of commit abcdef1 for service api in environment staging of project shop: deployment dep-new-2. Use get_logs to follow it.',
    );
    expect(mutations(harness).map((call) => [call.operation, call.variables])).toEqual([
      [
        'ServiceInstanceDeployLatestCommit',
        { environmentId: 'env-shop-staging', serviceId: 'svc-shop-api' },
      ],
      [
        'ServiceInstanceDeployCommit',
        {
          environmentId: 'env-shop-staging',
          serviceId: 'svc-shop-api',
          commitSha: 'abcdef1234567',
        },
      ],
    ]);
  });

  it('refuses conflicting options and bad commits before calling Railway', async () => {
    const harness = await toolHarness();
    expect(
      (
        await harness.call(redeploy, 'shop-agent', {
          environment_id: 'staging',
          from_source: true,
          commit_sha: 'abcdef1',
        })
      ).text,
    ).toBe('Pass at most one of deployment_id, from_source and commit_sha.');
    expect(
      (await harness.call(redeploy, 'shop-agent', { environment_id: 'staging', commit_sha: 'xyz' }))
        .isError,
    ).toBe(true);
    expect(harness.fake.calls).toHaveLength(0);
  });

  it("refuses another environment's deployment, and a latest one that can't be redeployed", async () => {
    const harness = await toolHarness();
    const elsewhere = await harness.call(redeploy, 'shop-agent', {
      environment_id: 'staging',
      deployment_id: 'dep-shop-api-2',
    });
    expect(elsewhere.text).toBe(
      'Deployment "dep-shop-api-2" is not in environment staging of project shop.',
    );
    expect(mutations(harness)).toEqual([]);

    const world = twoProjects();
    const stagingApi = world.projects[0]?.environments[1]?.services[0];
    if (stagingApi?.deployments[0] === undefined) {
      throw new Error('fixture');
    }
    stagingApi.deployments[0].status = 'REMOVED';
    const removed = await (await toolHarness(world)).call(redeploy, 'shop-agent', {
      environment_id: 'staging',
    });
    expect(removed.text).toBe(
      'The latest deployment of service api in environment staging of project shop (dep-shop-api-staging-1, REMOVED) cannot be redeployed; set from_source to deploy the latest source instead.',
    );
  });
});

describe('restart_deployment', () => {
  it('restarts the latest deployment, or a given one', async () => {
    const harness = await toolHarness();
    expect(
      (await harness.call(restartDeployment, 'shop-agent', { environment_id: 'staging' })).text,
    ).toBe(
      'Restarted deployment dep-shop-api-staging-1 of service api in environment staging of project shop.',
    );
    await harness.call(restartDeployment, 'shop-agent', {
      environment_id: 'staging',
      deployment_id: 'dep-shop-api-staging-1',
    });
    expect(mutations(harness)).toEqual([
      {
        operation: 'DeploymentRestart',
        token: 'token-shop-staging',
        variables: { id: 'dep-shop-api-staging-1' },
      },
      {
        operation: 'DeploymentRestart',
        token: 'token-shop-staging',
        variables: { id: 'dep-shop-api-staging-1' },
      },
    ]);
  });

  it('refuses without the deploy capability', async () => {
    const harness = await toolHarness();
    const result = await harness.call(restartDeployment, 'shop-agent', {
      environment_id: 'production',
      service_id: 'api',
    });
    expect(result.isError).toBe(true);
    expect(mutations(harness)).toEqual([]);
  });
});
