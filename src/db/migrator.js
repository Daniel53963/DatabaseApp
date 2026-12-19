// Applies the SQL files in migrations/ (001, 002, ...) to the database, once each, in order.
// Remembers what it has applied in schema_migrations, so it is safe to run on every start.
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', 'migrations');

async function applyMigrations(pool, { dir = DIR } = {}) {
  const c = await pool.connect();
  const applied = [];
  try {
    await c.query('SELECT pg_advisory_lock(727001)'); // two servers starting together must not both migrate
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = fs.readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f) && !f.endsWith('.down.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      try {
        await c.query('BEGIN');
        await c.query(fs.readFileSync(path.join(dir, f), 'utf8'));
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await c.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw new Error(`Database setup step ${f} failed: ${e.message}`);
      }
    }
  } finally {
    await c.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
    c.release();
  }
  return applied;
}

module.exports = { applyMigrations };
