'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  PersistentPriorityQueue,
  ValidationError,
  EmptyQueueError,
} = require('../module.js');

/** Each test gets its own throwaway storage file so tests never interfere. */
function makeQueue() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ppq-')), 'queue.json');
  return new PersistentPriorityQueue(file);
}

test('is_empty() is true for a freshly created queue', () => {
  const q = makeQueue();
  assert.equal(q.is_empty(), true);
});

test('insert() adds an item and is_empty() becomes false', () => {
  const q = makeQueue();
  q.insert('task-1', 5, 'first task');
  assert.equal(q.is_empty(), false);
  assert.equal(q.size(), 1);
});

test('insert() rejects a duplicate id', () => {
  const q = makeQueue();
  q.insert('task-1', 5);
  assert.throws(() => q.insert('task-1', 9), ValidationError);
});

test('insert() rejects a missing/blank id', () => {
  const q = makeQueue();
  assert.throws(() => q.insert('', 1), ValidationError);
  assert.throws(() => q.insert(undefined, 1), ValidationError);
});

test('insert() rejects a non-numeric or non-finite priority', () => {
  const q = makeQueue();
  assert.throws(() => q.insert('a', 'high'), ValidationError);
  assert.throws(() => q.insert('a', NaN), ValidationError);
  assert.throws(() => q.insert('a', Infinity), ValidationError);
});

test('peek("min") returns the smallest-priority item without removing it', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 1);
  q.insert('c', 9);
  const peeked = q.peek('min');
  assert.equal(peeked.id, 'b');
  assert.equal(q.size(), 3, 'peek must not remove the item');
});

test('peek("max") returns the largest-priority item without removing it', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 1);
  q.insert('c', 9);
  const peeked = q.peek('max');
  assert.equal(peeked.id, 'c');
  assert.equal(q.size(), 3);
});

test('peek() defaults to min mode', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 1);
  assert.equal(q.peek().id, 'b');
});

test('peek() rejects an invalid mode', () => {
  const q = makeQueue();
  q.insert('a', 1);
  assert.throws(() => q.peek('middle'), ValidationError);
});

test('peek() on an empty queue throws EmptyQueueError', () => {
  const q = makeQueue();
  assert.throws(() => q.peek(), EmptyQueueError);
});

test('extract_min() removes and returns items in ascending priority order', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 1);
  q.insert('c', 9);
  q.insert('d', 3);
  assert.equal(q.extract_min().id, 'b');
  assert.equal(q.extract_min().id, 'd');
  assert.equal(q.extract_min().id, 'a');
  assert.equal(q.extract_min().id, 'c');
  assert.equal(q.is_empty(), true);
});

test('extract_max() removes and returns items in descending priority order', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 1);
  q.insert('c', 9);
  q.insert('d', 3);
  assert.equal(q.extract_max().id, 'c');
  assert.equal(q.extract_max().id, 'a');
  assert.equal(q.extract_max().id, 'd');
  assert.equal(q.extract_max().id, 'b');
  assert.equal(q.is_empty(), true);
});

test('extracting from an empty queue throws EmptyQueueError', () => {
  const q = makeQueue();
  assert.throws(() => q.extract_min(), EmptyQueueError);
  assert.throws(() => q.extract_max(), EmptyQueueError);
});

test('interleaved extract_min and extract_max stay consistent with each other', () => {
  const q = makeQueue();
  [10, 2, 8, 4, 6, 1, 9, 3, 7, 5].forEach((p, i) => q.insert(`id-${i}`, p));
  const seen = [];
  seen.push(q.extract_min().priority); // 1
  seen.push(q.extract_max().priority); // 10
  seen.push(q.extract_min().priority); // 2
  seen.push(q.extract_max().priority); // 9
  assert.deepEqual(seen, [1, 10, 2, 9]);
  assert.equal(q.size(), 6);
});

test('update() can raise an item\'s priority and re-establishes heap order', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 1);
  q.insert('c', 9);
  q.update('b', { priority: 20 });
  assert.equal(q.peek('max').id, 'b');
  assert.equal(q.peek('min').id, 'a');
});

test('update() can lower an item\'s priority and re-establishes heap order', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 1);
  q.insert('c', 9);
  q.update('c', { priority: -5 });
  assert.equal(q.peek('min').id, 'c');
});

test('update() can change value without touching priority', () => {
  const q = makeQueue();
  q.insert('a', 5, 'old');
  const updated = q.update('a', { value: 'new' });
  assert.equal(updated.value, 'new');
  assert.equal(updated.priority, 5);
});

test('update() on a non-existent id throws ValidationError', () => {
  const q = makeQueue();
  assert.throws(() => q.update('missing', { priority: 1 }), ValidationError);
});

test('update() with no changes throws ValidationError', () => {
  const q = makeQueue();
  q.insert('a', 1);
  assert.throws(() => q.update('a', {}), ValidationError);
});

test('delete() removes the root item and heap order is preserved for the rest', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 1);
  q.insert('c', 9);
  q.delete('b'); // current min
  assert.equal(q.peek('min').id, 'a');
});

test('delete() removes a middle item without corrupting the heap', () => {
  const q = makeQueue();
  [5, 3, 8, 1, 4, 7, 9, 2, 6].forEach((p, i) => q.insert(`id-${i}`, p));
  q.delete('id-4'); // priority 4, a middle value
  const drained = [];
  while (!q.is_empty()) drained.push(q.extract_min().priority);
  assert.deepEqual(drained, [1, 2, 3, 5, 6, 7, 8, 9]);
});

test('delete() removes the last remaining item, queue becomes empty', () => {
  const q = makeQueue();
  q.insert('only', 1);
  q.delete('only');
  assert.equal(q.is_empty(), true);
});

test('delete() on a non-existent id throws ValidationError', () => {
  const q = makeQueue();
  assert.throws(() => q.delete('missing'), ValidationError);
});

test('duplicate priorities are both retained and both extractable', () => {
  const q = makeQueue();
  q.insert('a', 5);
  q.insert('b', 5);
  const first = q.extract_min();
  const second = q.extract_min();
  assert.deepEqual(new Set([first.id, second.id]), new Set(['a', 'b']));
});

test('negative, zero, and large priorities are handled correctly', () => {
  const q = makeQueue();
  q.insert('neg', -100);
  q.insert('zero', 0);
  q.insert('huge', Number.MAX_SAFE_INTEGER);
  assert.equal(q.extract_min().id, 'neg');
  assert.equal(q.extract_min().id, 'zero');
  assert.equal(q.extract_min().id, 'huge');
});

test('a single item behaves correctly across peek/extract', () => {
  const q = makeQueue();
  q.insert('solo', 42, 'only item');
  assert.equal(q.peek('min').id, 'solo');
  assert.equal(q.peek('max').id, 'solo');
  const extracted = q.extract_min();
  assert.equal(extracted.id, 'solo');
  assert.equal(q.is_empty(), true);
});

test('a large number of items maintains correct heap ordering', () => {
  const q = makeQueue();
  const n = 2000;
  const priorities = Array.from({ length: n }, () => Math.floor(Math.random() * 100000));
  priorities.forEach((p, i) => q.insert(`item-${i}`, p));

  const sortedAsc = [...priorities].sort((a, b) => a - b);
  const drained = [];
  while (!q.is_empty()) drained.push(q.extract_min().priority);
  assert.deepEqual(drained, sortedAsc);
});
