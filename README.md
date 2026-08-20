# Persistent Priority Queue

A file-persisted priority queue built on two synchronized binary heaps, implemented in plain Node.js with zero runtime dependencies.

Submitted for the SaralWeb Full Stack Developer technical assignment.

---

## 1. Overview

This project implements a priority queue that supports `insert`, `extract_min`, `extract_max`, `peek`, `update`, `delete`, and `is_empty`, with every mutation durably persisted to a local JSON file. State survives process restarts: create a queue, insert/update/delete items, stop the process, start a new one pointed at the same file, and the queue picks up exactly where it left off.

## 2. Problem Statement

A standard binary-heap priority queue only supports efficient access to *one* end of the priority range (usually the minimum). This assignment requires **both** `extract_min` and `extract_max` to be efficient, and it requires the queue's state to outlive the process. Both requirements shape
the design below.

## 3. Features

- All seven required operations, each documented with arguments, return  values, and error behavior.
- O(log n) `insert`, `extract_min`, `extract_max`, `update`, `delete`. O(1) `peek`, `is_empty`.
- Stable, caller-supplied string IDs — required for `update`/`delete` to locate items without scanning the whole queue.
- Atomic file persistence (write-to-temp + rename) so a crash mid-write cannot corrupt the storage file.
- Defensive loading: a missing file means "empty queue" (first run); a malformed file raises a clear `PersistenceError` instead of silently discarding data.
- 44 automated tests (`node:test`, no external test framework needed) covering behavior, persistence, and edge cases.
- Zero runtime dependencies. ESLint is an optional dev-time quality check.

## 4. Architecture

```
saralweb-persistent-priority-queue/
├── module.js                 # PersistentPriorityQueue (the assignment centerpiece)
├── README.md
├── package.json
├── eslint.config.js
├── .gitignore
├── data/
│   └── queue.json            # created automatically on first write
└── test/
    ├── module.test.js        # behavior of the 7 required operations
    ├── persistence.test.js   # survival across instances, corruption handling
    └── edge-cases.test.js    # boundary conditions, integration-style flow
```

`module.js` contains everything needed to understand the design in one place: two small classes.

- **`IndexedHeap`** — a generic binary heap over item IDs, parameterized by a comparator. It knows nothing about persistence or the public API; it only keeps an array in heap order and exposes `insert`, `removeAt`, `removeId`, and `reheapify`.
- **`PersistentPriorityQueue`** — wires two `IndexedHeap` instances (one min-ordered, one max-ordered) to a shared item map, validates input, and persists to disk after every mutation.

No frameworks, no database, no HTTP layer — the assignment is a data structure exercise, so the data structure is the entire surface area.

## 5. Data Structure Explanation

### Why a binary heap

A binary array-backed heap gives O(log n) insert/extract and O(1) peek with no pointers, no rebalancing logic, and a trivial linear serialization (the array itself). A balanced BST (e.g. a red-black tree) would also give O(log n) operations but is considerably more code to implement and reason about correctly, for no benefit here since we don't need in-order traversal or range queries.

### Why two heaps instead of one

A single heap is only efficient at *one* end. Finding the max in a min-heap (or vice versa) requires an O(n) scan of the leaves. Since the assignment explicitly requires both `extract_min` and `extract_max` to be usable, this implementation keeps **two heaps over the same items**:

- `minHeap` — root is always the smallest priority.
- `maxHeap` — root is always the largest priority.

Both heaps store item **IDs**, not full item objects. The actual `{ id, priority, value }` data lives exactly once, in a `Map<id, item>` (`itemsById`). This avoids duplicating (and having to keep in sync) the priority/value data itself — only the two orderings are duplicated, which is a lightweight array of strings each.

### The synchronization problem, and how it's solved

The two heaps must always describe the *same set* of items. Every mutation therefore touches both heaps:

- `insert(id, ...)` pushes the ID into both heaps and sifts up in both.
- `extract_min()` removes the ID from the *root* of `minHeap` — but that   same ID could be anywhere inside `maxHeap`'s array. Finding it by   scanning `maxHeap` would be O(n), which would silently make   `extract_min` and `extract_max` O(n) instead of the expected O(log n).

  This is solved with a **position index**: each `IndexedHeap` keeps a `Map<id, index>` (`positionById`) recording exactly where each ID currently sits in its array. Removing an arbitrary ID becomes: look up its index (O(1)) → swap-with-last-and-sift (O(log n)). This index map is the single most important design decision in this project — without it, either `extract_max`, `update`, or `delete` would degrade to O(n).

- `update(id, { priority })` mutates the shared item object once, then calls `reheapify(id)` on both heaps, which looks up the item's current index via the position map and sifts it up or down as needed.
- `delete(id)` looks up the ID's position in both heaps via their position maps and removes it from both.

### Data model

Each item is stored as:

```json
{ "id": "task-001", "priority": 10, "value": "Example task" }
```

`id` is a caller-supplied, unique, non-empty string. `priority` is any finite number (negative, zero, and very large values are all valid — the heap comparator only requires a total order). `value` is an arbitrary JSON-serializable payload; it's opaque to the queue itself.

## 6. Persistence Approach

The full item set is written to disk after every mutating call (`insert`, `update`, `delete`, `extract_min`, `extract_max`), as a JSON array of items, sorted by nothing in particular — order in the file doesn't matter, since correct heap order is rebuilt from `priority` values on load.

**Why file-based, not PostgreSQL:** the assignment explicitly allows either. For a single-process, single-machine data structure assignment, a database adds a network round trip, connection pooling, and a schema to every operation without adding anything the assignment tests for — persistence, not concurrent multi-client access, is the requirement here. File I/O also keeps the persistence code short enough that a reviewer can read all of it in `module.js` alongside the heap logic, which was an explicit goal of this submission. See "Trade-offs" below for where this choice would need to change.

**Atomic writes.** A naive `fs.writeFileSync(queue.json, data)` can leave a truncated, invalid JSON file behind if the process is killed mid-write.
This implementation instead:

1. Writes the full new state to a uniquely-named temp file in the same directory (`.queue.json.tmp-<pid>-<timestamp>`).
2. Calls `fs.renameSync(tmp, queue.json)`.

`rename` within the same filesystem is atomic on POSIX and Windows: the target file either has the old complete contents or the new complete contents, never a partial write. If the process dies between steps 1 and 2, the original `queue.json` is untouched and only an orphaned temp file is left behind.

**Loading.** On construction:

- No file at the given path → treated as a fresh, empty queue (this is the expected first-run state; the file is created on the first write).
- File exists but is empty → treated as an empty queue.
- File exists with invalid JSON, a non-array top level, or an entry missing a valid `id`/`priority` → throws `PersistenceError` with a specific message. The queue does **not** silently discard a corrupted file and start empty, because that would hide data loss from the caller.
- File exists and is valid → every entry is re-inserted into fresh `IndexedHeap`s, rebuilding both heaps from scratch. This also means the heap arrays themselves are never persisted — only the flat item list is — so the on-disk format stays simple and human-readable, and there is no way for a saved heap array to be "wrong" independently of the item data.

**Known limitation:** persistence is synchronous and per-process; it is not safe for multiple processes writing to the same file concurrently (see Trade-offs and the interview question on concurrency).

## 7. API Documentation

```js
const { PersistentPriorityQueue } = require('./module.js');
const queue = new PersistentPriorityQueue('./data/queue.json'); // path optional
```

### `insert(id, priority, value = null)`
Adds a new item.
- `id: string` — unique, non-empty.
- `priority: number` — any finite number.
- `value: *` — optional payload.
- Returns a copy of the stored item.
- Throws `ValidationError` on a missing/blank id, a non-finite priority, or a duplicate id.

### `extract_min()`
Removes and returns the item with the smallest priority.
- Throws `EmptyQueueError` if the queue is empty.

### `extract_max()`
Removes and returns the item with the largest priority.
- Throws `EmptyQueueError` if the queue is empty.

### `peek(mode = 'min')`
Returns (without removing) the current min or max item.
- `mode: 'min' | 'max'`.
- Throws `ValidationError` for any other mode, `EmptyQueueError` if empty.

### `update(id, changes)`
Updates `priority` and/or `value` of an existing item.
- `changes: { priority?: number, value?: * }` — at least one required.
- Returns a copy of the updated item.
- Throws `ValidationError` if the id doesn't exist, `changes` is empty, or the new priority is invalid.

### `delete(id)`
Removes an item by id regardless of its priority.
- Returns a copy of the removed item.
- Throws `ValidationError` if the id doesn't exist.

### `is_empty()`
Returns `true`/`false`. O(1).

### `size()` *(convenience helper, not part of the required 7)*
Returns the current item count. O(1).

All returned items are plain-object **copies** — mutating a returned object never affects the internal queue state.

## 8. Installation

```bash
git clone <repository-url>
cd saralweb-persistent-priority-queue
npm install   # only installs the optional ESLint dev dependency
```

There is no runtime dependency to install; `npm install` exists purely to pull in ESLint for the optional `npm run lint` script.

## 9. Running the Project

```js
const { PersistentPriorityQueue } = require('./module.js');

const queue = new PersistentPriorityQueue('./data/queue.json');

queue.insert('incident-42', 1, { title: 'Payment API down' });
queue.insert('incident-43', 5, { title: 'Typo on marketing page' });

console.log(queue.peek('min')); // the most urgent incident (lowest number = highest urgency)
```

## 10. Running Tests

```bash
npm test
```

Runs all 44 tests via Node's built-in test runner (`node --test`). No test framework installation required. Example output:

```
# tests 44
# pass 44
# fail 0
```

Optional lint check:

```bash
npm run lint
```

## 11. Example Usage

```js
const { PersistentPriorityQueue } = require('./module.js');
const queue = new PersistentPriorityQueue('./data/support-queue.json');

queue.insert('ticket-1', 3, 'Password reset request');
queue.insert('ticket-2', 1, 'Production outage');
queue.insert('ticket-3', 2, 'Billing question');

queue.peek('min');        // -> ticket-2 (priority 1), most urgent
queue.update('ticket-1', { priority: 0 }); // escalate ticket-1
queue.peek('min');        // -> ticket-1 now

queue.extract_min();      // resolves and removes ticket-1
queue.delete('ticket-3'); // withdrawn
queue.is_empty();         // -> false, ticket-2 remains
```

## 12. Complexity Analysis

| Operation      | Time            | Why                                                                 |
|----------------|-----------------|----------------------------------------------------------------------|
| `insert`       | O(log n)        | Push + sift-up in both heaps.                                       |
| `extract_min`  | O(log n)        | Remove root of `minHeap` (O(log n)); look up + remove same id from `maxHeap` via its position map (O(1) lookup + O(log n) removal). |
| `extract_max`  | O(log n)        | Symmetric to `extract_min`.                                         |
| `peek`         | O(1)            | Direct read of the relevant heap's root.                            |
| `update`       | O(log n)        | O(1) map lookup for the item, then sift-up/down in both heaps, each bounded by the position map lookup + heap height. |
| `delete`       | O(log n)        | O(1) position lookup in both heaps, then O(log n) removal in each.  |
| `is_empty`     | O(1)            | `Map.size` check.                                                    |

No operation in this implementation is actually O(n) — the position-index  aps (`positionById` inside each `IndexedHeap`) are exactly what prevents  update`/`delete`/cross-heap removal from degrading to a linear scan.

**Space complexity:** O(n) for the item map, plus O(n) for each heap's ID  rray, plus O(n) for each heap's position map — so O(n) overall, with a  onstant factor of roughly 5 references per item (2 heap array slots + 2  osition-map entries + 1 item-map entry). This is the memory price paid  or keeping both extraction directions fast; a single-heap design would  se roughly half the memory but couldn't offer O(log n) `extract_max`.

## 13. Edge Cases Covered

See `test/module.test.js`, `test/persistence.test.js`, and `test/edge-cases.test.js` for the automated versions of each of these: empty queue, single item, many items (2000-item stress test), duplicate ids (rejected), duplicate priorities (both retained, both extractable), negative/zero/very large priorities, raising and lowering priority via `update`, deleting the root/a middle item/the last item, extracting from an empty queue, peeking an empty queue, persistence across new process instances, a missing storage file, and a corrupted storage file (invalid JSON, non-array JSON, and a malformed entry are tested separately).

## 14. Real-World Use Cases

- **CPU/process scheduling** — the OS scheduler picks the next process to run based on priority; `extract_min`/`extract_max` map directly onto "run the highest/lowest priority process next."
- **Hospital emergency triage** — patients are queued by acuity, not arrival order; the most critical case must always be reachable in O(log n), not by scanning every waiting patient.
- **Network packet scheduling** — routers prioritize packets (e.g. VoIP over bulk transfer) using a priority queue per output interface.
- **Job/task schedulers** — cron-like systems and distributed task queues (e.g. Celery, Sidekiq) order pending jobs by priority and/or next-run time.
- **CI/CD pipelines** — prioritizing hotfix builds ahead of routine builds in a shared build-agent queue.
- **Customer-support incident queues** — the ticket-priority example used throughout this README.
- **Event-driven simulations** — a discrete-event simulator repeatedly extracts the next event in time order; this is the classic textbook use of a min-heap priority queue.

## 15. Design Decisions

- **Two heaps + position maps** over a single heap with linear max-scan, because the assignment requires both extremes to be efficiently reachable.
- **IDs stored in the heaps, item data stored once** in a `Map`, to avoid duplicating (and risking divergence of) priority/value data across two heaps.
- **Copies returned to the caller**, never internal references, so external code can't accidentally corrupt heap ordering by mutating a returned item's `priority` in place.
- **Fail loudly on corrupted storage** rather than silently resetting to an empty queue, because silent data loss is worse than an explicit, catchable `PersistenceError`.
- **No external test framework** — `node:test` (built into Node 18+) is sufficient for this project's scope and keeps `npm install` fast and dependency-free.

## 16. Trade-offs

- **Synchronous file I/O.** Every mutation blocks on a disk write. This keeps the implementation simple and the state trivially consistent (no "did the write finish yet?" race to reason about), at the cost of throughput under heavy write load. A production system with high write volume would batch writes or move to an async write-ahead log.
- **Full-state rewrite per mutation.** Persisting the entire item array on every single change is O(n) I/O per operation, not O(1). For a small-to-medium queue (the expected scope here) this is a non-issue; for a queue with millions of items and frequent updates, an append-only log (or a database) would avoid rewriting the whole file each time.
- **Single-process only.** There's no file locking, so two processes pointed at the same file could race and one write could clobber the other. This implementation intentionally doesn't solve multi-process concurrency — see the interview answer on concurrency below for how it would be addressed.
- **No transactional rollback.** If the disk write itself fails (e.g. disk full) after the in-memory state has already changed, the queue's in-memory state and on-disk state can diverge until the next successful write. This is flagged, not silently hidden: the failing `_persist()` call throws `PersistenceError` so the caller knows the mutation may not be durable.