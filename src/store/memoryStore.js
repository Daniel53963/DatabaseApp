// In-memory document store with the same interface as the Firestore store.
// Used by the automated tests, so the whole API can be tested without any cloud account.
// Transactions behave like Firestore's: reads first, writes buffered, all-or-nothing.

class MemoryTx {
  constructor(store) {
    this.store = store;
    this.ops = [];
  }

  _readGuard() {
    if (this.ops.length) throw new Error('Reads must come before writes in a transaction.');
  }

  async get(path) { this._readGuard(); return this.store.get(path); }
  async list(collection, options) { this._readGuard(); return this.store.list(collection, options); }
  set(path, data) { this.ops.push(['set', path, data]); }
  update(path, patch) { this.ops.push(['update', path, patch]); }
  delete(path) { this.ops.push(['delete', path]); }

  commit() {
    for (const [op, path] of this.ops) {
      if (op === 'update' && !this.store.docs.has(path)) throw new Error(`Cannot update missing document ${path}`);
    }
    for (const [op, path, data] of this.ops) {
      if (op === 'set') this.store.docs.set(path, structuredClone(data));
      else if (op === 'update') this.store.docs.set(path, { ...this.store.docs.get(path), ...structuredClone(data) });
      else this.store.docs.delete(path);
    }
  }
}

class MemoryStore {
  constructor() {
    this.docs = new Map();
    this._queue = Promise.resolve();
  }

  async get(path) {
    const doc = this.docs.get(path);
    return doc ? structuredClone(doc) : null;
  }

  async set(path, data) { this.docs.set(path, structuredClone(data)); }

  async update(path, patch) {
    const doc = this.docs.get(path);
    if (!doc) throw new Error(`Cannot update missing document ${path}`);
    this.docs.set(path, { ...doc, ...structuredClone(patch) });
  }

  async delete(path) { this.docs.delete(path); }

  // list('organizations/abc/members', { where: [['status','==','active']], orderBy: ['at','desc'], limit: 50 })
  async list(collection, { where = [], orderBy, limit } = {}) {
    const prefix = `${collection}/`;
    let rows = [];
    for (const [path, data] of this.docs) {
      if (!path.startsWith(prefix)) continue;
      const id = path.slice(prefix.length);
      if (id.includes('/')) continue; // belongs to a deeper collection
      rows.push({ id, ...structuredClone(data) });
    }
    for (const [field, op, value] of where) {
      if (op === '==') rows = rows.filter((r) => r[field] === value);
      else if (op === '>=') rows = rows.filter((r) => r[field] >= value);
      else if (op === '<') rows = rows.filter((r) => r[field] < value);
      else if (op === '>') rows = rows.filter((r) => r[field] > value);
      else if (op === '<=') rows = rows.filter((r) => r[field] <= value);
      else throw new Error('Only ==, >=, <, > and <= filters are supported.');
    }
    if (orderBy) {
      const [field, dir = 'asc'] = orderBy;
      rows.sort((a, b) => (a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
    }
    return limit ? rows.slice(0, limit) : rows;
  }

  async count(collection, where = []) { return (await this.list(collection, { where })).length; }

  transaction(fn) {
    const run = async () => {
      const tx = new MemoryTx(this);
      const result = await fn(tx);
      tx.commit();
      return result;
    };
    const p = this._queue.then(run, run); // one transaction at a time
    this._queue = p.catch(() => {});
    return p;
  }
}

module.exports = { MemoryStore };
