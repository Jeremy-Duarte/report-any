import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_RING_BUFFER_CAPACITY,
  MAX_RING_BUFFER_CAPACITY,
  RingBuffer,
} from "../src/ring-buffer.js";

describe("RingBuffer", () => {
  it("uses default capacity 50 and validates bounds", () => {
    const rb = new RingBuffer<number>();
    assert.equal(rb.capacity, DEFAULT_RING_BUFFER_CAPACITY);
    assert.equal(rb.size, 0);
    assert.equal(rb.isFull, false);
    assert.equal(rb.peekOldest(), undefined);
    assert.equal(rb.peekNewest(), undefined);

    assert.throws(() => new RingBuffer(0), RangeError);
    assert.throws(() => new RingBuffer(MAX_RING_BUFFER_CAPACITY + 1), RangeError);
    assert.throws(() => new RingBuffer(1.5), RangeError);
  });

  it("maintains insertion order and overwrites oldest entries in O(1)", () => {
    const rb = new RingBuffer<string>(3);
    rb.push("a");
    rb.push("b");
    assert.deepEqual(rb.toArray(), ["a", "b"]);
    assert.equal(rb.isFull, false);

    rb.push("c");
    assert.deepEqual(rb.toArray(), ["a", "b", "c"]);
    assert.equal(rb.isFull, true);
    assert.equal(rb.peekOldest(), "a");
    assert.equal(rb.peekNewest(), "c");

    rb.push("d");
    rb.push("e");
    assert.equal(rb.size, 3);
    assert.deepEqual(rb.toArray(), ["c", "d", "e"]);
    assert.deepEqual(Array.from(rb), ["c", "d", "e"]);
    assert.equal(rb.peekOldest(), "c");
    assert.equal(rb.peekNewest(), "e");
  });

  it("supports max capacity 200 and clear()", () => {
    const rb = new RingBuffer<number>(MAX_RING_BUFFER_CAPACITY);
    for (let i = 1; i <= 250; i += 1) {
      rb.push(i);
    }
    assert.equal(rb.size, 200);
    assert.equal(rb.peekOldest(), 51);
    assert.equal(rb.peekNewest(), 250);

    rb.clear();
    assert.equal(rb.size, 0);
    assert.equal(rb.isFull, false);
    assert.deepEqual(rb.toArray(), []);
  });
});
