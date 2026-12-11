/**
 * The standard test configuration: agent `shop-agent` may read shop's
 * production environment and do anything in its staging environment; agent
 * `blog-agent` may read blog's production environment. The Railway tokens
 * are fake-railway.ts's.
 */
import { generateAgentToken, hashAgentToken } from '../src/auth/tokens.ts';
import { type HubConfig, resolveConfig } from '../src/config/load.ts';
import { parseConfig } from '../src/config/schema.ts';

export const ENV = {
  RT_SHOP_PROD: 'token-shop-production',
  RT_SHOP_STAGING: 'token-shop-staging',
  RT_BLOG_PROD: 'token-blog-production',
} as const;

export const AGENT_TOKENS = {
  shop: generateAgentToken(),
  blog: generateAgentToken(),
} as const;

export function standardConfigJson(
  apiUrl = 'https://railway.test/graphql',
): Record<string, unknown> {
  return {
    railway: { apiUrl },
    railwayTokens: {
      'shop-production': {
        env: 'RT_SHOP_PROD',
        projectId: 'proj-shop',
        environmentId: 'env-shop-prod',
      },
      'shop-staging': { env: 'RT_SHOP_STAGING' },
      'blog-production': { env: 'RT_BLOG_PROD' },
    },
    agents: {
      'shop-agent': {
        tokenSha256: hashAgentToken(AGENT_TOKENS.shop),
        grants: [
          { railwayToken: 'shop-production' },
          { railwayToken: 'shop-staging', access: 'full' },
        ],
      },
      'blog-agent': {
        tokenSha256: hashAgentToken(AGENT_TOKENS.blog),
        grants: [{ railwayToken: 'blog-production' }],
      },
    },
  };
}

export function loadTestConfig(json: Record<string, unknown> = standardConfigJson()): HubConfig {
  return resolveConfig(parseConfig(json), ENV).config;
}
