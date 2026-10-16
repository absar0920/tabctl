/** Fixed-capacity FIFO buffer: pushing beyond capacity drops the oldest entry and counts it. */
export class RingBuffer<T> {
  #items: T[] = [];
  #start = 0;
  #dropped = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new RangeError('capacity must be a positive integer');
  }

  push(item: T): void {
    if (this.#items.length < this.capacity) {
      this.#items.push(item);
      return;
    }
    this.#items[this.#start] = item;
    this.#start = (this.#start + 1) % this.capacity;
    this.#dropped++;
  }

  /** Entries oldest first. */
  toArray(): T[] {
    return this.#start === 0
      ? [...this.#items]
      : [...this.#items.slice(this.#start), ...this.#items.slice(0, this.#start)];
  }

  get size(): number {
    return this.#items.length;
  }

  /** Entries dropped because the buffer was full (since the last clear). */
  get dropped(): number {
    return this.#dropped;
  }

  clear(): void {
    this.#items = [];
    this.#start = 0;
    this.#dropped = 0;
  }
}
