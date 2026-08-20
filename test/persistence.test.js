'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { PersistentPriorityQueue, PersistenceError } = require('../module.js');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ppq-persist-')), 'queue.json');
}

test('state survives closing one instance and opening a new one', () => {
  const file = tmpFile();
  const q1 = new PersistentPriorityQueue(file);
  q1.insert('a', 5, 'alpha');
  q1.insert('b', 1, 'bravo');
  q1.insert('c', 9, 'charlie');

  const q2 = new PersistentPriorityQueue(file);
  assert.equal(q2.size(), 3);
  assert.equal(q2.peek('min').id, 'b');
  assert.equal(q2.peek('max').id, 'c');
});

test('updates and deletes are reflected after reload', () => {
  const file = tmpFile();
  const q1 = new PersistentPriorityQueue(file);
  q1.insert('a', 5);
  q1.insert('b', 1);
  q1.update('a', { priority: 100 });
  q1.delete('b');

  const q2 = new PersistentPriorityQueue(file);
  assert.equal(q2.size(), 1);
  assert.equal(q2.peek('min').id, 'a');
  assert.equal(q2.peek('min').priority, 100);
});

test('extractions are reflected after reload', () => {
  const file = tmpFile();
  const q1 = new PersistentPriorityQueue(file);
  q1.insert('a', 5);
  q1.insert('b', 1);
  q1.extract_min(); // removes b

  const q2 = new PersistentPriorityQueue(file);
  assert.equal(q2.size(), 1);
  assert.equal(q2.peek('min').id, 'a');
});

test('a missing storage file results in a valid, empty queue (first run)', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ppq-missing-')), 'nested', 'queue.json');
  assert.equal(fs.existsSync(file), false);
  const q = new PersistentPriorityQueue(file);
  assert.equal(q.is_empty(), true);
  q.insert('a', 1);
  assert.equal(fs.existsSync(file), true, 'file should be created on first write');
});

test('a corrupted (invalid JSON) storage file throws PersistenceError on load', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{ this is not valid json ]');
  assert.throws(() => new PersistentPriorityQueue(file), PersistenceError);
});

test('a storage file that is valid JSON but not an array throws PersistenceError', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ not: 'an array' }));
  assert.throws(() => new PersistentPriorityQueue(file), PersistenceError);
});

test('a storage file with a malformed entry throws PersistenceError', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify([{ id: 'a' /* missing priority */ }]));
  assert.throws(() => new PersistentPriorityQueue(file), PersistenceError);
});

test('an empty storage file is treated as an empty queue, not corruption', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '');
  const q = new PersistentPriorityQueue(file);
  assert.equal(q.is_empty(), true);
});

test('persisted file is human-readable JSON matching in-memory state', () => {
  const file = tmpFile();
  const q = new PersistentPriorityQueue(file);
  q.insert('a', 5, { note: 'hello' });

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.length, 1);
  assert.equal(onDisk[0].id, 'a');
  assert.equal(onDisk[0].priority, 5);
  assert.deepEqual(onDisk[0].value, { note: 'hello' });
});

test('writes are atomic: no leftover .tmp files after a successful write', () => {
  const file = tmpFile();
  const q = new PersistentPriorityQueue(file);
  q.insert('a', 1);
  q.insert('b', 2);
  q.update('a', { priority: 10 });

  const dirEntries = fs.readdirSync(path.dirname(file));
  const tmpLeftovers = dirEntries.filter((name) => name.includes('.tmp-'));
  assert.deepEqual(tmpLeftovers, []);
});

test('the queue directory is created automatically if missing', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ppq-dircreate-'));
  const file = path.join(base, 'deeply', 'nested', 'dir', 'queue.json');
  const q = new PersistentPriorityQueue(file);
  q.insert('a', 1);
  assert.equal(fs.existsSync(file), true);
});
