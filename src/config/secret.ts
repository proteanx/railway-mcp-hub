import { inspect } from 'node:util';

const REDACTED = '[secret]';

/**
 * Holds a credential so that it can't be printed by accident: string
 * conversion, JSON and `util.inspect` (which `console.log` uses) all show
 * `[secret]`. Only `reveal()` returns the value, at the one place that sends
 * it.
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}
