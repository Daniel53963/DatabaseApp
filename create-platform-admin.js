// One-time setup: makes an existing Firebase user a Datrix platform admin.
// Platform admins are stored separately from organization users.
//
// Usage (after setting FIREBASE_SERVICE_ACCOUNT_JSON in your environment):
//   node scripts/create-platform-admin.js <firebase-uid> super_admin
require('dotenv').config();
const admin = require('firebase-admin');
const { PLATFORM_ROLES } = require('../src/permissions');

const [uid, role] = process.argv.slice(2);
if (!uid || !PLATFORM_ROLES.includes(role)) {
  console.error(`Usage: node scripts/create-platform-admin.js <firebase-uid> <${PLATFORM_ROLES.join('|')}>`);
  process.exit(1);
}

if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) });
} else {
  admin.initializeApp();
}

admin.firestore().doc(`platformAdmins/${uid}`).set({ role, createdAt: new Date().toISOString() })
  .then(() => { console.log(`Done: ${uid} is now ${role}.`); process.exit(0); })
  .catch((err) => { console.error('Failed:', err.message); process.exit(1); });
