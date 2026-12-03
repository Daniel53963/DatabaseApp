// A fake identity provider for automated tests ONLY. It is never wired up by server.js.
// A test "token" looks like:  test:<uid>:<email>

const { AppError } = require('../errors');

class TestAuth {
  constructor() {
    this.users = new Map(); // uid -> { email, claims, revokedAt }
    this.nextId = 1;
  }

  tokenFor(uid, email = `${uid}@example.com`) {
    return `test:${uid}:${email}`;
  }

  async verifyIdToken(token) {
    const parts = String(token || '').split(':');
    if (parts[0] !== 'test' || parts.length < 3) throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired sign-in.');
    const [, uid, ...rest] = parts;
    if (this.users.get(uid)?.disabled) throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired sign-in.');
    return { uid, email: rest.join(':') };
  }

  async createUser({ email }) {
    for (const u of this.users.values()) {
      if (u.email === email) {
        const err = new Error('exists');
        err.code = 'EMAIL_EXISTS';
        throw err;
      }
    }
    const uid = `invited-${this.nextId++}`;
    this.users.set(uid, { email, claims: {} });
    return { uid };
  }

  async deleteUser(uid) { this.users.delete(uid); }
  async generatePasswordResetLink(email) { return `https://example.test/reset?e=${encodeURIComponent(email)}`; }

  async setClaims(uid, claims) {
    const u = this.users.get(uid) || { email: `${uid}@example.com`, claims: {} };
    u.claims = { ...claims };
    this.users.set(uid, u);
  }

  async revokeSessions(uid) {
    const u = this.users.get(uid) || { email: `${uid}@example.com`, claims: {} };
    u.revokedAt = Date.now();
    this.users.set(uid, u);
  }
}

module.exports = { TestAuth };
