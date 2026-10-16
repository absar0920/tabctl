import { refNotFound } from './errors.js';

/**
 * Element refs (`e1`, `e2`, ...) for one document. Refs are stable: an element keeps its ref for the
 * lifetime of the document, so successive maps agree. Elements are held weakly (WeakRef), so refs never
 * keep removed DOM alive. A new document gets a new agent and thus a new store (refs invalidate on
 * navigation); `generation` identifies the store.
 */
export class RefStore {
  readonly generation: string;
  #next = 1;
  readonly #byRef = new Map<string, WeakRef<Element>>();
  readonly #byElement = new WeakMap<Element, string>();

  constructor(generation = Math.random().toString(36).slice(2, 10)) {
    this.generation = generation;
  }

  /** The element's ref, assigning the next free one on first use. */
  refOf(el: Element): string {
    let ref = this.#byElement.get(el);
    if (ref === undefined) {
      ref = `e${this.#next++}`;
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

  /** Like {@link get} but throws E_REF_NOT_FOUND. */
  require(ref: string): Element {
    const el = this.get(ref);
    if (!el) throw refNotFound(ref);
    return el;
  }

  get size(): number {
    return this.#byRef.size;
  }

  /** Drops entries whose element was garbage-collected. */
  #prune(): void {
    for (const [ref, weak] of this.#byRef) if (!weak.deref()) this.#byRef.delete(ref);
  }
}
