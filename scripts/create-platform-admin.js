// One-time setup: makes an existing Firebase user a Datrix platform admin.
// Platform admins are stored separately from organization users.
//
// Usage (after setting FIREBASE_SERVICE_ACCOUNT_JSON in your environment):
//   node scripts/create-platform-admin.js <firebase-uid> super_admin
require('dotenv').config();
const { initializeApp, cert, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { PLATFORM_ROLES } = require('../src/permissions');

const [uid, role] = process.argv.slice(2);
if (!uid || !PLATFORM_ROLES.includes(role)) {
  console.error(`Usage: node scripts/create-platform-admin.js <firebase-uid> <${PLATFORM_ROLES.join('|')}>`);
  process.exit(1);
}

const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const app = initializeApp({ credential: raw ? cert(JSON.parse(raw)) : applicationDefault() });

getFirestore(app).doc(`platformAdmins/${uid}`).set({ role, createdAt: new Date().toISOString() })
  .then(() => { console.log(`Done: ${uid} is now ${role}.`); process.exit(0); })
  .catch((err) => { console.error('Failed:', err.message); process.exit(1); });
