import type { Token } from './token.js';

export type DIErrorKind =
  | 'missing-provider'
  | 'circular-dependency'
  | 'duplicate-provider'
  | 'invalid-provider'
  | 'captive-dependency'
  | 'disposed';

/** Every failure raised by the container. `path` is the resolution chain that led to the failure. */
export class DIError extends Error {
  override readonly name = 'DIError';

  constructor(
    readonly kind: DIErrorKind,
    message: string,
    readonly path: readonly string[] = [],
  ) {
    super(path.length > 0 ? `${message} (resolution path: ${path.join(' -> ')})` : message);
  }
}

export const formatPath = (stack: readonly Token<unknown>[], last?: Token<unknown>): string[] => {
  const names = stack.map((t) => t.name);
  if (last) names.push(last.name);
  return names;
};
