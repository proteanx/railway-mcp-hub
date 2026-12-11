import { z } from 'zod';
import { RequestError, resolveDeployment } from '../policy/resolve.ts';
import {
  DEPLOYMENT_REDEPLOY,
  DEPLOYMENT_RESTART,
  LATEST_DEPLOYMENT,
  SERVICE_INSTANCE_DEPLOY_COMMIT,
  SERVICE_INSTANCE_DEPLOY_LATEST,
} from '../railway/operations.ts';
import { lenientBoolean, serviceScope } from './args.ts';
import { defineTool } from './tool.ts';

/** Changes what runs: clients that honour the hint ask before calling. */
const DEPLOYING = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

const deploymentId = z.string().trim().min(1).max(200).optional();

export const redeploy = defineTool({
  name: 'redeploy',
  description:
    "Redeploy a service: by default its latest deployment, or a given deployment_id. Set from_source to deploy the latest commit or image of the service's source instead, or commit_sha to deploy one commit of its repository. Needs the deploy capability.",
  capability: 'deploy',
  inputSchema: z.strictObject({
    ...serviceScope,
    deployment_id: deploymentId.describe(
      'The deployment to redeploy. If omitted, the latest deployment of the service.',
    ),
    from_source: lenientBoolean(
      "Deploy the latest commit or image from the service's configured source, instead of redeploying an existing deployment.",
    ),
    commit_sha: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{7,40}$/, 'must be a commit SHA, 7 to 40 hexadecimal characters')
      .optional()
      .describe("Deploy this commit of the service's repository, once, without pinning it."),
  }),
  annotations: { title: 'Redeploy', ...DEPLOYING },
  async run(args, scope) {
    const chosen = [
      args.deployment_id !== undefined,
      args.from_source === true,
      args.commit_sha !== undefined,
    ].filter(Boolean).length;
    if (chosen > 1) {
      throw new RequestError('Pass at most one of deployment_id, from_source and commit_sha.');
    }
    const { signal } = scope.context;
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    const where = `service ${service.name} in ${api.describe()}`;
    const instance = {
      environmentId: api.grant.scope.environmentId,
      serviceId: service.id,
    };

    if (args.from_source === true) {
      await api.execute(SERVICE_INSTANCE_DEPLOY_LATEST, instance, signal);
      return `Triggered a deploy from the latest source for ${where}. Use list_deployments and get_logs to follow it.`;
    }
    if (args.commit_sha !== undefined) {
      const sha = args.commit_sha.toLowerCase();
      const data = await api.execute(
        SERVICE_INSTANCE_DEPLOY_COMMIT,
        { ...instance, commitSha: sha },
        signal,
      );
      return `Triggered a deploy of commit ${sha.slice(0, 7)} for ${where}: deployment ${data.serviceInstanceDeployV2}. Use get_logs to follow it.`;
    }

    let source: string;
    if (args.deployment_id === undefined) {
      const { serviceInstance } = await api.execute(LATEST_DEPLOYMENT, instance, signal);
      const latest = serviceInstance.latestDeployment;
      if (latest === null) {
        throw new RequestError(`There is no deployment of ${where} to redeploy.`);
      }
      if (!latest.canRedeploy) {
        throw new RequestError(
          `The latest deployment of ${where} (${latest.id}, ${latest.status}) cannot be redeployed; set from_source to deploy the latest source instead.`,
        );
      }
      source = latest.id;
    } else {
      source = (await resolveDeployment(api, args.deployment_id, service, signal)).id;
    }
    const data = await api.execute(DEPLOYMENT_REDEPLOY, { id: source }, signal);
    return `Redeployed deployment ${source} of ${where}: the new deployment is ${data.deploymentRedeploy.id}. Use get_logs to follow it.`;
  },
});

export const restartDeployment = defineTool({
  name: 'restart_deployment',
  description:
    "Restart a deployment's running instances without rebuilding: by default the latest deployment of the service, or a given deployment_id. Needs the deploy capability.",
  capability: 'deploy',
  inputSchema: z.strictObject({
    ...serviceScope,
    deployment_id: deploymentId.describe(
      'The deployment to restart. If omitted, the latest deployment of the service.',
    ),
  }),
  annotations: { title: 'Restart deployment', ...DEPLOYING },
  async run(args, scope) {
    const { signal } = scope.context;
    const api = scope.grant(args.project_id, args.environment_id);
    const service = await scope.service(api, args.service_id);
    const where = `service ${service.name} in ${api.describe()}`;
    let target: string;
    if (args.deployment_id === undefined) {
      const { serviceInstance } = await api.execute(
        LATEST_DEPLOYMENT,
        { environmentId: api.grant.scope.environmentId, serviceId: service.id },
        signal,
      );
      if (serviceInstance.latestDeployment === null) {
        throw new RequestError(`There is no deployment of ${where} to restart.`);
      }
      target = serviceInstance.latestDeployment.id;
    } else {
      target = (await resolveDeployment(api, args.deployment_id, service, signal)).id;
    }
    await api.execute(DEPLOYMENT_RESTART, { id: target }, signal);
    return `Restarted deployment ${target} of ${where}.`;
  },
});
