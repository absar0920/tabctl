/** Error thrown inside the page agent; crosses to the background as a WireError-shaped object. */
export class AgentError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'AgentError';
  }
}

export const REMAP_HINT = 'Run `tabctl map` again to get fresh refs.';

export const refNotFound = (ref: string): AgentError =>
  new AgentError(
    'E_REF_NOT_FOUND',
    `Ref ${ref} not found: the page changed or navigated since the last map.`,
    REMAP_HINT,
  );

export const notFound = (what: string): AgentError =>
  new AgentError(
    'E_ELEMENT_NOT_FOUND',
    `No element matches ${what}.`,
    'Run `tabctl map` (or `tabctl find <text>`) to see what is on the page.',
  );

export const notInteractable = (message: string, hint?: string): AgentError =>
  new AgentError('E_ELEMENT_NOT_INTERACTABLE', message, hint);
