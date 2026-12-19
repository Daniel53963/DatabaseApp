#!/usr/bin/env node
// Starts a throw-away PostgreSQL for testing (needs `embedded-postgres`, must NOT run as root),
// applies the migrations, creates the limited "datrix_app" role, and prints the connection URLs.
// Then run the whole test-suite against it:
//   DATRIX_TEST_PG=<app url> DATRIX_TEST_PG_ADMIN=<admin url> npm test
const fs = require('node:fs');
const path = require('node:path');
const Embedded = require('embedded-postgres').default || require('embedded-postgres');
const { Client } = require('pg');
const port = Number(process.env.PG_PORT || 54340);
(async () => {
  const dir = path.join(process.env.HOME || '/tmp', `pgdev${Date.now()}`);
  const pg = new Embedded({ databaseDir: dir, user: 'postgres', password: 'pw', port, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('datrix');
  const admin = new Client({ host: 'localhost', port, user: 'postgres', password: 'pw', database: 'datrix' });
  await admin.connect();
  for (const f of ['001_core.sql', '002_domain.sql', '003_migration_map.sql']) await admin.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8'));
  await admin.query("CREATE ROLE datrix_app LOGIN PASSWORD 'pw' NOSUPERUSER NOBYPASSRLS");
  await admin.query('GRANT USAGE ON SCHEMA public TO datrix_app; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO datrix_app');
  await admin.end();
  console.log(`APP=postgres://datrix_app:pw@localhost:${port}/datrix`);
  console.log(`ADMIN=postgres://postgres:pw@localhost:${port}/datrix`);
  console.log('READY');
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
})();
