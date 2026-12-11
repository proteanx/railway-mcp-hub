export type RailwayErrorKind =
  /** Railway answered "Not Authorized": the token may not do this here. */
  | 'forbidden'
  /** The token itself was refused: revoked, deleted or mistyped. */
  | 'invalid_token'
  | 'rate_limited'
  /** A gateway error that outlasted the retry. */
  | 'unavailable'
  | 'timeout'
  | 'network'
  | 'cancelled'
  /** Any other error Railway reported for the operation. */
  | 'graphql'
  | 'http'
  /** A response the client couldn't make sense of. */
  | 'protocol';

export interface RailwayErrorDetails {
  readonly status?: number;
  readonly traceId?: string;
  readonly retryAfterSeconds?: number;
}

/**
 * A failed call to Railway. The message never contains the token: the client
 * puts the token only in a request header and builds every message itself.
 */
export class RailwayError extends Error {
  readonly kind: RailwayErrorKind;
  readonly status: number | undefined;
  readonly traceId: string | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(kind: RailwayErrorKind, message: string, details: RailwayErrorDetails = {}) {
    super(message);
    this.name = 'RailwayError';
    this.kind = kind;
    this.status = details.status;
    this.traceId = details.traceId;
    this.retryAfterSeconds = details.retryAfterSeconds;
  }
}
