// Production/dev entry point: wires the API to real Firebase.
require('dotenv').config();
const { initializeApp, cert, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { createApp } = require('./app');
const { FirestoreStore } = require('./store/firestoreStore');
const { FirebaseAuth } = require('./auth/firebaseAuth');

function loadCredential() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  // On Google Cloud (Cloud Run / Functions) no key is needed: credentials are automatic.
  if (!raw) return applicationDefault();
  let key;
  try {
    key = JSON.parse(raw);
  } catch {
    // Deliberately does not print the value: it is a secret.
    console.error('FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON. Paste the WHOLE key file, unchanged.');
    process.exit(1);
  }
  return cert(key);
}

const firebaseApp = initializeApp({ credential: loadCredential() });

const db = getFirestore(firebaseApp);
db.settings({ ignoreUndefinedProperties: true });

// STORE=postgres (plus DATABASE_URL) switches the data to PostgreSQL. Anything else keeps Firestore, so nothing changes until you choose.
let store = new FirestoreStore(db);
let ready = Promise.resolve();
let migration = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const { applyMigrations } = require('./db/migrator');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false } });
  ready = applyMigrations(pool).then((done) => { if (done.length) console.log(`Database setup applied: ${done.join(', ')}`); });
  if (process.env.STORE === 'postgres') {
    const { PostgresStore } = require('./store/postgresStore');
    const pg = new PostgresStore(pool);
    ready = ready.then(() => pg.init());
    store = pg;
    console.log('Using PostgreSQL for data.');
  } else {
    migration = { pool, source: store }; // still on Firestore: allow the owner to copy the data across
  }
} else if (process.env.STORE === 'postgres') {
  console.error('STORE=postgres needs DATABASE_URL.'); process.exit(1);
}

const app = createApp({
  store,
  auth: new FirebaseAuth(getAuth(firebaseApp), { webApiKey: process.env.FIREBASE_WEB_API_KEY || '' }),
  config: {
    webApiKey: process.env.FIREBASE_WEB_API_KEY || '',
    migration,
    requestLog: (line) => console.log(JSON.stringify(line)),
    requireVerifiedEmail: process.env.REQUIRE_VERIFIED_EMAIL === 'true',
    billing: {
      secretKey: process.env.PAYSTACK_SECRET_KEY || '',
      callbackUrl: process.env.APP_URL ? `${process.env.APP_URL.replace(/\/$/, '')}/#/billing` : '',
      enforce: process.env.PLANS_ENFORCED === 'true',
    },
    allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  },
});

const port = Number(process.env.PORT) || 3000;
ready.then(() => app.listen(port, () => console.log(`Datrix API listening on port ${port}`))).catch((e) => { console.error('Could not start:', e.message); process.exit(1); });
