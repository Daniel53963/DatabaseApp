// Production/dev entry point: wires the API to real Firebase.
require('dotenv').config();
const admin = require('firebase-admin');
const { createApp } = require('./app');
const { FirestoreStore } = require('./store/firestoreStore');
const { FirebaseAuth } = require('./auth/firebaseAuth');

if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
  // For hosts that only offer environment variables (e.g. Render). Never commit this value.
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) });
} else {
  // Uses Application Default Credentials (Google Cloud / Cloud Functions) or the local emulators.
  admin.initializeApp();
}

const db = admin.firestore();
db.settings({ ignoreUndefinedProperties: true });

const app = createApp({
  store: new FirestoreStore(db),
  auth: new FirebaseAuth(admin),
  config: {
    allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  },
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`Datrix API listening on port ${port}`));
