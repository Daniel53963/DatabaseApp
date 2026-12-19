#!/usr/bin/env node
// Usage:  node scripts/migrate-firestore-to-pg.js            (dry run: does everything, then undoes it)
//         node scripts/migrate-firestore-to-pg.js --commit   (saves, but ONLY if every count and total matches)
// Needs: DATABASE_URL (the new PostgreSQL) and the same Firebase variables the server uses.
// Reads Firestore only; it never changes or deletes anything there.
require('dotenv').config();
const { Client } = require('pg');
const { initializeApp, cert, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { FirestoreStore } = require('../src/store/firestoreStore');
const { run, formatReport } = require('../src/migrate/firestoreToPostgres');

(async () => {
  if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set.'); process.exit(2); }
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const app = initializeApp({ credential: raw ? cert(JSON.parse(raw)) : applicationDefault() });
  const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false } });
  await client.connect();
  try {
    const report = await run({ store: new FirestoreStore(getFirestore(app)), client, commit: process.argv.includes('--commit') });
    console.log(formatReport(report));
    process.exitCode = report.ok ? 0 : 1;
  } finally { await client.end(); }
})().catch((e) => { console.error('Migration stopped:', e.message); process.exit(1); });
