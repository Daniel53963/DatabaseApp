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

const app = createApp({
  store: new FirestoreStore(db),
  auth: new FirebaseAuth(getAuth(firebaseApp), { webApiKey: process.env.FIREBASE_WEB_API_KEY || '' }),
  config: {
    webApiKey: process.env.FIREBASE_WEB_API_KEY || '',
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
app.listen(port, () => console.log(`Datrix API listening on port ${port}`));
