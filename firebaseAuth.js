// Real identity provider: Firebase Authentication through the Admin SDK.
const { AppError } = require('../errors');

class FirebaseAuth {
  constructor(admin) {
    this.auth = admin.auth();
  }

  async verifyIdToken(token) {
    try {
      // `true` also rejects tokens whose sessions were revoked (e.g. a deactivated member).
      const decoded = await this.auth.verifyIdToken(token, true);
      return { uid: decoded.uid, email: decoded.email || '' };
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
