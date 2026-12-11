import { redeploy, restartDeployment } from './deploy.ts';
import { environmentStatus, listDeployments } from './deployments.ts';
import { domainStatus, generateDomain, listDomains } from './domains.ts';
import { getLogs } from './logs.ts';
import { listProjects, listServices, whoami } from './projects.ts';
import { getServiceConfig } from './services.ts';
import type { Tool } from './tool.ts';
import { listVariables, setVariables } from './variables.ts';

/** Every tool the hub offers, in the order clients list them. */
export const ALL_TOOLS: readonly Tool[] = [
  whoami,
  listProjects,
  listServices,
  listDeployments,
  environmentStatus,
  getServiceConfig,
  getLogs,
  listDomains,
  domainStatus,
  redeploy,
  restartDeployment,
  listVariables,
  setVariables,
  generateDomain,
];
