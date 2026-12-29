export const DEFAULT_RING_BUFFER_CAPACITY = 50;
export const MAX_RING_BUFFER_CAPACITY = 200;

export class RingBuffer<T> implements Iterable<T> {
  private readonly buffer: (T | undefined)[];
  private head = 0;
  private count = 0;
  public readonly capacity: number;

  constructor(capacity: number = DEFAULT_RING_BUFFER_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_RING_BUFFER_CAPACITY) {
      throw new RangeError(
        `RingBuffer capacity must be an integer between 1 and ${MAX_RING_BUFFER_CAPACITY}`,
      );
    }
    this.capacity = capacity;
    this.buffer = new Array<T | undefined>(capacity);
  }

  get size(): number {
    return this.count;
  }

  get isFull(): boolean {
    return this.count === this.capacity;
  }

  push(item: T): void {
    this.buffer[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }
  }

  toArray(): T[] {
    const result: T[] = [];
    if (this.count === 0) {
      return result;
    }

    const start = this.count === this.capacity ? this.head : 0;
    for (let i = 0; i < this.count; i += 1) {
      const idx = (start + i) % this.capacity;
      result.push(this.buffer[idx] as T);
    }
    return result;
  }

  peekOldest(): T | undefined {
    if (this.count === 0) {
      return undefined;
    }
    const start = this.count === this.capacity ? this.head : 0;
    return this.buffer[start];
  }

  peekNewest(): T | undefined {
    if (this.count === 0) {
      return undefined;
    }
    const idx = (this.head - 1 + this.capacity) % this.capacity;
    return this.buffer[idx];
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
  }

  [Symbol.iterator](): Iterator<T> {
    return this.toArray()[Symbol.iterator]();
  }
}
