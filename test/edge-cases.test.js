'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { PersistentPriorityQueue, ValidationError } = require('../module.js');

function makeQueue() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ppq-edge-')), 'queue.json');
  return new PersistentPriorityQueue(file);
}

test('insert() rejects a non-string id (e.g. a number)', () => {
  const q = makeQueue();
  assert.throws(() => q.insert(123, 1), ValidationError);
});

test('update() rejects an invalid new priority', () => {
  const q = makeQueue();
  q.insert('a', 1);
  assert.throws(() => q.update('a', { priority: 'urgent' }), ValidationError);
});

test('items returned to the caller are copies, not internal references', () => {
  const q = makeQueue();
  q.insert('a', 1, { note: 'original' });
  const peeked = q.peek('min');
  peeked.priority = 999;
  peeked.value.note = 'mutated';

  // Internal state must be unaffected by mutating the returned copy.
  assert.equal(q.peek('min').priority, 1);
});

test('extract_min then extract_max on the same 2-item queue drains it fully', () => {
  const q = makeQueue();
  q.insert('a', 1);
  q.insert('b', 2);
  q.extract_min();
  q.extract_max();
  assert.equal(q.is_empty(), true);
});

test('repeated insert/delete cycles keep both heaps internally consistent', () => {
  const q = makeQueue();
  for (let round = 0; round < 20; round += 1) {
    q.insert(`x-${round}`, Math.floor(Math.random() * 1000));
  }
  for (let round = 0; round < 10; round += 1) {
    q.delete(`x-${round}`);
  }
  for (let round = 20; round < 30; round += 1) {
    q.insert(`x-${round}`, Math.floor(Math.random() * 1000));
  }

  // Draining via extract_min should yield a fully sorted sequence; if the
  // min-heap and max-heap ever fell out of sync with the shared item map,
  // this would fail with an undefined/duplicate id or out-of-order result.
  const drained = [];
  let previous = -Infinity;
  while (!q.is_empty()) {
    const item = q.extract_min();
    assert.ok(item.priority >= previous, 'items must come out in non-decreasing order');
    previous = item.priority;
    drained.push(item.id);
  }
  assert.equal(new Set(drained).size, drained.length, 'no id should be extracted twice');
});

test('full lifecycle: insert, update, peek, delete, extract, re-open', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ppq-lifecycle-')), 'queue.json');
  let q = new PersistentPriorityQueue(file);

  q.insert('order-1', 3, { customer: 'Asha' });
  q.insert('order-2', 1, { customer: 'Ravi' });
  q.insert('order-3', 5, { customer: 'Meera' });

  assert.equal(q.peek('min').id, 'order-2');

  q.update('order-1', { priority: 0 });
  assert.equal(q.peek('min').id, 'order-1');

  q.delete('order-3');
  assert.equal(q.size(), 2);

  const extracted = q.extract_min();
  assert.equal(extracted.id, 'order-1');

  // Simulate process restart: new instance, same file.
  q = new PersistentPriorityQueue(file);
  assert.equal(q.size(), 1);
  assert.equal(q.peek('min').id, 'order-2');
});
