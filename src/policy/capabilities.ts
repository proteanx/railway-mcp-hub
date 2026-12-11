/**
 * What a grant allows beyond reading. Every grant can read projects,
 * services, deployments, logs, status and domains; each capability adds one
 * kind of change, or (for `variables`) access to secret values.
 */
export const CAPABILITIES = ['deploy', 'variables', 'configure'] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** Named sets of capabilities a grant can use instead of a list. */
export const ACCESS_PRESETS = {
  'read-only': [],
  full: ['deploy', 'variables', 'configure'],
} as const satisfies Record<string, readonly Capability[]>;

export type AccessPreset = keyof typeof ACCESS_PRESETS;

/** A grant's `access` as written in the configuration. */
export type AccessSpec = AccessPreset | readonly Capability[];

export const DEFAULT_ACCESS: AccessPreset = 'read-only';

/** Expands a preset or a list into the set of capabilities it grants. */
export function expandAccess(access: AccessSpec): ReadonlySet<Capability> {
  return new Set(typeof access === 'string' ? ACCESS_PRESETS[access] : access);
}

/** Describes a set of capabilities for people: `read-only`, `full` or a list. */
export function describeAccess(capabilities: ReadonlySet<Capability>): string {
  if (capabilities.size === 0) {
    return 'read-only';
  }
  if (CAPABILITIES.every((capability) => capabilities.has(capability))) {
    return 'full';
  }
  return `read + ${CAPABILITIES.filter((capability) => capabilities.has(capability)).join(', ')}`;
}
