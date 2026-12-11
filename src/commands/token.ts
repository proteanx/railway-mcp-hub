import { generateAgentToken, hashAgentToken } from '../auth/tokens.ts';

/** Issues a new agent token, and the hash the configuration stores for it. */
export function runToken(write: (text: string) => void): void {
  const token = generateAgentToken();
  write(
    [
      'Agent token (shown once: give it to the agent, and keep it out of anything committed):',
      token,
      '',
      'Its SHA-256, for the agent\'s "tokenSha256" in the configuration:',
      hashAgentToken(token),
      '',
    ].join('\n'),
  );
}
