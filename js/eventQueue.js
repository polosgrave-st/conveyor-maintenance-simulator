/*
 * eventQueue.js — the future event list of the discrete-event simulation.
 *
 * A binary min-heap ordered by:
 *   1. time      — earliest event first
 *   2. priority  — at the same instant, lower number first
 *   3. sequence  — at the same time and priority, first scheduled first
 * Push and pop are O(log n), so long runs with many events stay fast.
 */
(function (root) {
  'use strict';
  const CMS = (root.CMS = root.CMS || {});

  class EventQueue {
    constructor() {
      this.heap = [];
      this.sequence = 0;
    }

    get size() {
      return this.heap.length;
    }

    isEmpty() {
      return this.heap.length === 0;
    }

    clear() {
      this.heap.length = 0;
    }

    /** Add an event. It must have a numeric `time`; `priority` defaults to 5. */
    push(event) {
      if (typeof event.time !== 'number' || Number.isNaN(event.time)) {
        throw new Error('Event time must be a number');
      }
      event.priority = event.priority ?? 5;
      event.seq = this.sequence++;
      this.heap.push(event);
      this.siftUp(this.heap.length - 1);
      return event;
    }

    peek() {
      return this.heap[0];
    }

    /** Remove and return the next event, or undefined if empty. */
    pop() {
      const heap = this.heap;
      if (heap.length === 0) return undefined;
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        this.siftDown(0);
      }
      return top;
    }

    static before(a, b) {
      if (a.time !== b.time) return a.time < b.time;
      if (a.priority !== b.priority) return a.priority < b.priority;
      return a.seq < b.seq;
    }

    siftUp(index) {
      const heap = this.heap;
      const item = heap[index];
      while (index > 0) {
        const parent = (index - 1) >> 1;
        if (!EventQueue.before(item, heap[parent])) break;
        heap[index] = heap[parent];
        index = parent;
      }
      heap[index] = item;
    }

    siftDown(index) {
      const heap = this.heap;
      const length = heap.length;
      const item = heap[index];
      for (;;) {
        const left = 2 * index + 1;
        if (left >= length) break;
        const right = left + 1;
        const child =
          right < length && EventQueue.before(heap[right], heap[left]) ? right : left;
        if (!EventQueue.before(heap[child], item)) break;
        heap[index] = heap[child];
        index = child;
      }
      heap[index] = item;
    }
  }

  CMS.EventQueue = EventQueue;
})(typeof window !== 'undefined' ? window : globalThis);
