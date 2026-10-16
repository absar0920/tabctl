import { AgentError, REMAP_HINT, refNotFound } from './errors.js';

/** A document tag: a letter, then two letters or digits (26 × 36 × 36 = 33 696 values). */
export const REF_TAG_RE = /^[a-z][a-z0-9]{2}$/;

/** A random document tag. */
export function newRefTag(random: () => number = Math.random): string {
  const letter = String.fromCharCode(97 + Math.floor(random() * 26));
  return (
    letter +
    Math.floor(random() * 1296)
      .toString(36)
      .padStart(2, '0')
  );
}

/**
 * Element refs for one document: `e<n>` plus the document's tag (`generation`), e.g. `e12k3f`. Refs are
 * stable: an element keeps its ref for the lifetime of the document, so successive maps agree. Elements
 * are held weakly (WeakRef), so refs never keep removed DOM alive. A new document gets a new agent and
 * thus a new store with another tag, so a ref copied from an earlier page fails (E_REF_NOT_FOUND)
 * instead of naming whatever element got the same number on the new page.
 */
export class RefStore {
  readonly generation: string;
  #next = 1;
  readonly #byRef = new Map<string, WeakRef<Element>>();
  readonly #byElement = new WeakMap<Element, string>();

  constructor(generation = newRefTag()) {
    if (!REF_TAG_RE.test(generation)) throw new Error(`Invalid ref tag "${generation}"`);
    this.generation = generation;
  }

  /** The element's ref, assigning the next free one on first use. */
  refOf(el: Element): string {
    let ref = this.#byElement.get(el);
    if (ref === undefined) {
      ref = `e${this.#next++}${this.generation}`;
      this.#byElement.set(el, ref);
      this.#byRef.set(ref, new WeakRef(el));
      if (this.#byRef.size % 4096 === 0) this.#prune();
    }
    return ref;
  }

  /** The live element of a ref, or undefined when it was removed from the document. */
  get(ref: string): Element | undefined {
    const el = this.#byRef.get(ref)?.deref();
    return el?.isConnected ? el : undefined;
  }

  /** Like {@link get} but throws E_REF_NOT_FOUND (naming a ref of another document as such). */
  require(ref: string): Element {
    const el = this.get(ref);
    if (el) return el;
    if (ref.endsWith(this.generation)) throw refNotFound(ref);
    throw new AgentError(
      'E_REF_NOT_FOUND',
      /^e\d+$/.test(ref)
        ? `Ref ${ref} has no page tag: refs look like e12${this.generation} on this page.`
        : `Ref ${ref} is from another page: the tab navigated or reloaded since it was issued (refs on this page end in "${this.generation}").`,
      REMAP_HINT,
    );
  }

  get size(): number {
    return this.#byRef.size;
  }

  /** Drops entries whose element was garbage-collected. */
  #prune(): void {
    for (const [ref, weak] of this.#byRef) if (!weak.deref()) this.#byRef.delete(ref);
  }
}
