// Real identity provider: Firebase Authentication through the Admin SDK.
// `auth` is the object returned by getAuth(app) from 'firebase-admin/auth'.
const { AppError } = require('../errors');

class FirebaseAuth {
  // webApiKey: the public Firebase web key, used only to ask Firebase to send the email.
  constructor(auth, { webApiKey = '', fetchImpl = globalThis.fetch } = {}) {
    this.auth = auth;
    this.webApiKey = webApiKey;
    this.fetch = fetchImpl;
  }

  // Asks Firebase to email the person a "choose your password" link. Returns true or false and
  // never throws, so a mail problem cannot break an invite. Neither the key nor the address is logged.
  async sendPasswordSetupEmail(email) {
    if (!this.webApiKey) return false;
    try {
      const res = await this.fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(this.webApiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestType: 'PASSWORD_RESET', email }),
        signal: AbortSignal.timeout(10000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async verifyIdToken(token) {
    try {
      // `true` also rejects tokens whose sessions were revoked (e.g. a deactivated member).
      const decoded = await this.auth.verifyIdToken(token, true);
      return { uid: decoded.uid, email: decoded.email || '', emailVerified: decoded.email_verified === true };
    } catch {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired sign-in.');
    }
  }

  async createUser({ email, displayName }) {
    try {
      const user = await this.auth.createUser({ email, displayName, emailVerified: false });
      return { uid: user.uid };
    } catch (err) {
      if (err.code === 'auth/email-already-exists') {
        const e = new Error('exists');
        e.code = 'EMAIL_EXISTS';
        throw e;
      }
      throw err;
    }
  }

  async deleteUser(uid) { await this.auth.deleteUser(uid); }
  async generatePasswordResetLink(email) { return this.auth.generatePasswordResetLink(email); }
  async setClaims(uid, claims) { await this.auth.setCustomUserClaims(uid, claims); }
  async revokeSessions(uid) { await this.auth.revokeRefreshTokens(uid); }
}

module.exports = { FirebaseAuth };
