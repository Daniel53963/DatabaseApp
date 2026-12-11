// Firestore implementation of the same store interface, using the Admin SDK.
// The Admin SDK bypasses security rules, which is why every access check lives in the API.

class FirestoreTx {
  constructor(db, tx) {
    this.db = db;
    this.tx = tx;
  }

  async get(path) {
    const snap = await this.tx.get(this.db.doc(path));
    return snap.exists ? snap.data() : null;
  }

  async list(collection, { where = [], orderBy, limit } = {}) {
    const snap = await this.tx.get(buildQuery(this.db, collection, { where, orderBy, limit }));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  set(path, data) { this.tx.set(this.db.doc(path), data); }
  update(path, patch) { this.tx.update(this.db.doc(path), patch); }
  delete(path) { this.tx.delete(this.db.doc(path)); }
}

function buildQuery(db, collection, { where = [], orderBy, limit }) {
  let q = db.collection(collection);
  for (const [field, op, value] of where) q = q.where(field, op, value);
  if (orderBy) q = q.orderBy(orderBy[0], orderBy[1] || 'asc');
  if (limit) q = q.limit(limit);
  return q;
}

class FirestoreStore {
  constructor(db) {
    this.db = db;
  }

  async get(path) {
    const snap = await this.db.doc(path).get();
    return snap.exists ? snap.data() : null;
  }

  async set(path, data) { await this.db.doc(path).set(data); }
  async update(path, patch) { await this.db.doc(path).update(patch); }
  async delete(path) { await this.db.doc(path).delete(); }

  async list(collection, options = {}) {
    const snap = await buildQuery(this.db, collection, options).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  // Counts documents on the server without downloading them (cheap).
  async count(collection, where = []) {
    const snap = await buildQuery(this.db, collection, { where }).count().get();
    return snap.data().count;
  }

  transaction(fn) {
    return this.db.runTransaction((tx) => fn(new FirestoreTx(this.db, tx)));
  }
}

module.exports = { FirestoreStore };
