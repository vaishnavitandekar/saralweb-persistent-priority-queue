'use strict';

/**
 * Persistent Priority Queue
 * --------------------------------------------------------------------------
 * A priority queue supporting O(log n) insert / extract_min / extract_max /
 * update / delete, and O(1) peek / is_empty, backed by durable file storage.
 *
 * DESIGN SUMMARY
 * Two binary heaps (a min-heap and a max-heap) are kept over the SAME set
 * of items, so that both extract_min() and extract_max() are efficient.
 * Each heap stores item IDs (not full objects); the actual item data lives
 * once in a Map keyed by ID. Two additional Maps track "where does item X
 * currently sit inside the min-heap array / max-heap array". Those position
 * maps are what make update() and delete() O(log n) instead of O(n): without
 * them, finding an arbitrary item inside a heap array would require a linear
 * scan.
 *
 * Every mutating operation is followed by a synchronous, atomic write of the
 * full item set to disk (write to a temp file, then rename over the real
 * file), so a crash mid-write can never leave a half-written, corrupted
 * storage file behind.
 *
 * See README.md for the full design rationale, complexity analysis and
 * trade-offs.
 */

const fs = require('fs');
const path = require('path');

/** Thrown for invalid arguments or invalid operations (e.g. update on a
 *  missing ID, duplicate ID on insert). */
class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** Thrown when an operation cannot proceed because the queue is empty. */
class EmptyQueueError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EmptyQueueError';
  }
}

/** Thrown when the on-disk storage file cannot be read or written. */
class PersistenceError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'PersistenceError';
    if (cause) this.cause = cause;
  }
}

const DEFAULT_FILE_PATH = path.join(process.cwd(), 'data', 'queue.json');

/** Comparator for a min-heap: smaller priority sits closer to the root. */
function compareMin(itemA, itemB) {
  return itemA.priority - itemB.priority;
}

/** Comparator for a max-heap: larger priority sits closer to the root. */
function compareMax(itemA, itemB) {
  return itemB.priority - itemA.priority;
}

/**
 * A single binary heap of item IDs, with an accompanying position index so
 * that "where is ID x right now" is an O(1) lookup instead of an O(n) scan.
 * This class is intentionally unaware of persistence or validation; it only
 * knows how to keep an array in heap order.
 */
class IndexedHeap {
  /**
   * @param {(a: object, b: object) => number} compareFn negative if a should
   *   be closer to the root than b.
   * @param {Map<string, object>} itemsById shared item store; the heap only
   *   stores IDs, and looks up priorities here for comparisons.
   */
  constructor(compareFn, itemsById) {
    this.compare = compareFn;
    this.itemsById = itemsById;
    this.ids = []; // heap-ordered array of item IDs
    this.positionById = new Map(); // id -> index inside this.ids
  }

  size() {
    return this.ids.length;
  }

  peekId() {
    return this.ids[0];
  }

  _priorityOf(id) {
    return this.itemsById.get(id);
  }

  _swap(i, j) {
    const ids = this.ids;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    this.positionById.set(ids[i], i);
    this.positionById.set(ids[j], j);
  }

  _less(i, j) {
    return this.compare(this._priorityOf(this.ids[i]), this._priorityOf(this.ids[j])) < 0;
  }

  _siftUp(index) {
    let i = index;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this._less(i, parent)) break;
      this._swap(i, parent);
      i = parent;
    }
  }

  _siftDown(index) {
    let i = index;
    const n = this.ids.length;
    for (;;) {
      const left = 2 * i + 1;
      const right = 2 * i + 2;
      let smallest = i;
      if (left < n && this._less(left, smallest)) smallest = left;
      if (right < n && this._less(right, smallest)) smallest = right;
      if (smallest === i) break;
      this._swap(i, smallest);
      i = smallest;
    }
  }

  /** Insert an ID. O(log n). */
  insert(id) {
    this.ids.push(id);
    const index = this.ids.length - 1;
    this.positionById.set(id, index);
    this._siftUp(index);
  }

  /** Remove and return the ID at the given index (root removal uses 0).
   * O(log n). Standard heap-removal: swap with the last element, shrink,
   * then restore heap order by sifting the moved element in the direction
   * it belongs. */
  removeAt(index) {
    const ids = this.ids;
    const lastIndex = ids.length - 1;
    const removedId = ids[index];
    this.positionById.delete(removedId);

    if (index !== lastIndex) {
      const lastId = ids[lastIndex];
      ids[index] = lastId;
      this.positionById.set(lastId, index);
      ids.pop();
      // The moved element may need to go up or down; try both directions.
      this._siftDown(index);
      this._siftUp(index);
    } else {
      ids.pop();
    }
    return removedId;
  }

  /** Remove a specific ID, looking up its position via the index map.
   * O(log n) total: O(1) lookup + O(log n) removal. */
  removeId(id) {
    const index = this.positionById.get(id);
    if (index === undefined) return undefined;
    return this.removeAt(index);
  }

  /** Call after the priority of `id` changes externally: restores heap
   * order for that single element. O(log n). */
  reheapify(id) {
    const index = this.positionById.get(id);
    if (index === undefined) return;
    this._siftDown(index);
    this._siftUp(index);
  }

  clear() {
    this.ids = [];
    this.positionById.clear();
  }
}

class PersistentPriorityQueue {
  /**
   * @param {string} [filePath] absolute or relative path to the JSON
   *   storage file. Defaults to ./data/queue.json under the current
   *   working directory. The containing directory is created on demand.
   */
  constructor(filePath) {
    this.filePath = filePath ? path.resolve(filePath) : DEFAULT_FILE_PATH;

    /** @type {Map<string, {id: string, priority: number, value: *}>} */
    this.itemsById = new Map();
    this.minHeap = new IndexedHeap(compareMin, this.itemsById);
    this.maxHeap = new IndexedHeap(compareMax, this.itemsById);

    this._load();
  }

  // ---------------------------------------------------------------------
  // Public API (required method names, per assignment spec)
  // ---------------------------------------------------------------------

  /**
   * Insert a new item.
   * @param {string} id unique, non-empty identifier for the item.
   * @param {number} priority finite numeric priority (negative, zero and
   *   very large values are all valid).
   * @param {*} [value] arbitrary JSON-serializable payload.
   * @returns {{id: string, priority: number, value: *}} a copy of the
   *   stored item.
   * @throws {ValidationError} on missing/invalid id, invalid priority, or
   *   duplicate id.
   */
  insert(id, priority, value = null) {
    this._validateId(id);
    this._validatePriority(priority);
    if (this.itemsById.has(id)) {
      throw new ValidationError(`Item with id "${id}" already exists`);
    }

    const item = { id, priority, value };
    this.itemsById.set(id, item);
    this.minHeap.insert(id);
    this.maxHeap.insert(id);

    this._persist();
    return { ...item };
  }

  /**
   * Remove and return the item with the smallest priority.
   * @returns {{id: string, priority: number, value: *}}
   * @throws {EmptyQueueError} if the queue has no items.
   */
  extract_min() {
    if (this.is_empty()) {
      throw new EmptyQueueError('Cannot extract_min from an empty queue');
    }
    const id = this.minHeap.peekId();
    return this._extractById(id);
  }

  /**
   * Remove and return the item with the largest priority.
   * @returns {{id: string, priority: number, value: *}}
   * @throws {EmptyQueueError} if the queue has no items.
   */
  extract_max() {
    if (this.is_empty()) {
      throw new EmptyQueueError('Cannot extract_max from an empty queue');
    }
    const id = this.maxHeap.peekId();
    return this._extractById(id);
  }

  /**
   * View the current min or max item without removing it.
   * @param {'min'|'max'} [mode='min']
   * @returns {{id: string, priority: number, value: *}}
   * @throws {ValidationError} if mode is not 'min' or 'max'.
   * @throws {EmptyQueueError} if the queue has no items.
   */
  peek(mode = 'min') {
    if (mode !== 'min' && mode !== 'max') {
      throw new ValidationError('peek(mode) requires mode to be "min" or "max"');
    }
    if (this.is_empty()) {
      throw new EmptyQueueError('Cannot peek an empty queue');
    }
    const heap = mode === 'min' ? this.minHeap : this.maxHeap;
    return { ...this.itemsById.get(heap.peekId()) };
  }

  /**
   * Update the priority and/or value of an existing item.
   * @param {string} id
   * @param {{priority?: number, value?: *}} changes must contain at least
   *   one of `priority` or `value`.
   * @returns {{id: string, priority: number, value: *}} the updated item.
   * @throws {ValidationError} if the item does not exist, or `changes` is
   *   empty/invalid.
   */
  update(id, changes = {}) {
    this._validateId(id);
    const item = this.itemsById.get(id);
    if (!item) {
      throw new ValidationError(`Cannot update: item with id "${id}" does not exist`);
    }
    const hasPriority = Object.prototype.hasOwnProperty.call(changes, 'priority');
    const hasValue = Object.prototype.hasOwnProperty.call(changes, 'value');
    if (!hasPriority && !hasValue) {
      throw new ValidationError('update() requires at least one of { priority, value }');
    }

    if (hasPriority) {
      this._validatePriority(changes.priority);
      item.priority = changes.priority;
      // The item object is shared by reference with both heaps, so it is
      // already "updated" from each heap's point of view; we only need to
      // restore heap order around its current position.
      this.minHeap.reheapify(id);
      this.maxHeap.reheapify(id);
    }
    if (hasValue) {
      item.value = changes.value;
    }

    this._persist();
    return { ...item };
  }

  /**
   * Remove an item by id, regardless of its priority.
   * @param {string} id
   * @returns {{id: string, priority: number, value: *}} the removed item.
   * @throws {ValidationError} if the item does not exist.
   */
  delete(id) {
    this._validateId(id);
    if (!this.itemsById.has(id)) {
      throw new ValidationError(`Cannot delete: item with id "${id}" does not exist`);
    }
    return this._extractById(id);
  }

  /**
   * @returns {boolean} true if the queue currently holds no items.
   */
  is_empty() {
    return this.itemsById.size === 0;
  }

  /** Number of items currently in the queue. Not part of the required API,
   * but a small, useful read-only helper. O(1). */
  size() {
    return this.itemsById.size;
  }

  // ---------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------

  _extractById(id) {
    this.minHeap.removeId(id);
    this.maxHeap.removeId(id);
    const item = this.itemsById.get(id);
    this.itemsById.delete(id);
    this._persist();
    return { ...item };
  }

  _validateId(id) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new ValidationError('id must be a non-empty string');
    }
  }

  _validatePriority(priority) {
    if (typeof priority !== 'number' || !Number.isFinite(priority)) {
      throw new ValidationError('priority must be a finite number');
    }
  }

  /**
   * Insert an item into memory only, without validation duplication checks
   * against the public API's rules and without persisting. Used exclusively
   * while rebuilding heap state from a trusted, already-validated storage
   * file during _load().
   */
  _insertInMemory(item) {
    if (this.itemsById.has(item.id)) {
      throw new PersistenceError(`Corrupted storage: duplicate id "${item.id}" in storage file`);
    }
    this.itemsById.set(item.id, item);
    this.minHeap.insert(item.id);
    this.maxHeap.insert(item.id);
  }

  /**
   * Load queue state from disk, if a storage file exists. A missing file
   * is treated as "start with an empty queue" (first run). An unreadable
   * or malformed file raises PersistenceError rather than silently
   * discarding data, since silently wiping a corrupted-but-recoverable
   * file would be worse than failing loudly.
   */
  _load() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return; // first run: nothing to load
      throw new PersistenceError(`Failed to read storage file at ${this.filePath}`, err);
    }

    if (raw.trim().length === 0) return; // empty file: treat as empty queue

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new PersistenceError(`Storage file at ${this.filePath} contains invalid JSON`, err);
    }

    if (!Array.isArray(parsed)) {
      throw new PersistenceError(`Storage file at ${this.filePath} is corrupted: expected an array of items`);
    }

    for (const entry of parsed) {
      if (
        !entry ||
        typeof entry.id !== 'string' ||
        typeof entry.priority !== 'number' ||
        !Number.isFinite(entry.priority)
      ) {
        throw new PersistenceError(
          `Storage file at ${this.filePath} is corrupted: encountered an invalid item entry`
        );
      }
      this._insertInMemory({ id: entry.id, priority: entry.priority, value: entry.value ?? null });
    }
  }

  /**
   * Persist the full item set atomically: write to a uniquely-named temp
   * file in the same directory, then rename it over the real file. Rename
   * within the same filesystem is atomic on POSIX and Windows, so a crash
   * or power loss mid-write can never leave a half-written queue.json.
   */
  _persist() {
    const dir = path.dirname(this.filePath);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const items = Array.from(this.itemsById.values());
      const serialized = JSON.stringify(items, null, 2);
      const tmpPath = path.join(
        dir,
        `.${path.basename(this.filePath)}.tmp-${process.pid}-${Date.now()}`
      );
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      throw new PersistenceError(`Failed to persist storage file at ${this.filePath}`, err);
    }
  }
}

module.exports = {
  PersistentPriorityQueue,
  ValidationError,
  EmptyQueueError,
  PersistenceError,
};
