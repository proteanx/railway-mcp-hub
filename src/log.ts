/**
 * Structured logs, one JSON object per line on stderr (stdout is the MCP
 * channel in stdio mode). Fields are a fixed, typed set: there is no field a
 * token, a variable value or a tool's arguments could be put in.
 */
export interface LogFields {
  readonly agent?: string;
  readonly tool?: string;
  readonly ok?: boolean;
  readonly ms?: number;
  readonly projectId?: string;
  readonly environmentId?: string;
  readonly serviceId?: string;
  /** An HTTP status. */
  readonly status?: number;
  /** A client's address, for refused requests. */
  readonly address?: string;
  readonly token?: never;
  readonly message?: string;
  readonly detail?: string;
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface Logger {
  log(level: LogLevel, event: string, fields?: LogFields): void;
}

export function jsonLogger(
  write: (line: string) => void = (line) => process.stderr.write(line),
  now: () => Date = () => new Date(),
): Logger {
  return {
    log(level, event, fields = {}) {
      write(`${JSON.stringify({ time: now().toISOString(), level, event, ...fields })}\n`);
    },
  };
}

/** Discards everything; for tests that don't look at logs. */
export const silentLogger: Logger = { log() {} };
