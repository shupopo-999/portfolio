const { createHash, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { openSqliteDatabase } = require('./database.cjs');
const { createPortfolioStore } = require('./portfolio-store.cjs');
const { encodeSetupKey, matchingTotpStep } = require('./totp.cjs');

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const TOTP_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_TOTP_ATTEMPTS = 5;
const PASSWORD_HASH_BYTES = 64;
const scryptAsync = promisify(scrypt);
const dummySalt = randomBytes(16);
const dummyHash = randomBytes(PASSWORD_HASH_BYTES);

class StoreError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function readUsername(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || /\p{Cc}/u.test(value)) {
    throw new StoreError('invalid_username');
  }

  const username = value.trim();
  if (!username || Array.from(username).length > 64) {
    throw new StoreError('invalid_username');
  }
  return username;
}

function usernameKey(username) {
  return username.normalize('NFC').toLowerCase().normalize('NFC');
}

function validPassword(password) {
  if (typeof password !== 'string' || password.length > 256 || !password.isWellFormed()) {
    return false;
  }
  const length = Array.from(password).length;
  return length >= 12 && length <= 128;
}

function hashPassword(password, salt) {
  return scryptAsync(password, salt, PASSWORD_HASH_BYTES, {
    N: 2 ** 15,
    r: 8,
    p: 3,
    maxmem: 64 * 1024 * 1024,
  });
}

async function newCredentials(password) {
  if (!validPassword(password)) {
    throw new StoreError('invalid_password');
  }
  const salt = randomBytes(16);
  return { salt, hash: await hashPassword(password, salt) };
}

function hashToken(token) {
  if (typeof token !== 'string' || token.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return null;
  }
  return createHash('sha256').update(token).digest();
}

function retrySeconds(expiresAt, now) {
  return Math.ceil((expiresAt - now) / 1000);
}

async function checkUniqueUsername(operation) {
  try {
    return await operation();
  } catch (error) {
    if (
      (error.errcode === 2067 && error.message.includes('users.username_key')) ||
      (error.code === '23505' && error.constraint === 'users_username_key_key')
    ) {
      throw new StoreError('username_taken');
    }
    throw error;
  }
}

function openStore(dbPath) {
  const db = openSqliteDatabase(dbPath);
  try {
    return createStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

function createStore(db, options = {}) {
  const portfolio = createPortfolioStore(db, options);
  // Only identities from authenticate can start sign-in. A credential update invalidates older identities.
  const authenticatedIdentities = new WeakMap();
  let closed = false;
  let closeResult;

  return {
    portfolio,

    close() {
      if (!closed) {
        closed = true;
        closeResult = db.close();
      }
      return closeResult;
    },

    async bootstrapAdmin(value, password) {
      const username = readUsername(value);
      const { salt, hash } = await newCredentials(password);
      return checkUniqueUsername(() => db.transaction(async tx => {
        const admin = await tx.get("SELECT id FROM users WHERE role = 'admin'");
        if (admin) throw new StoreError('admin_exists');

        return tx.get(`
          INSERT INTO users (username, username_key, role, salt, password_hash)
          VALUES (?, ?, 'admin', ?, ?)
          RETURNING id, username, role
        `, username, usernameKey(username), salt, hash);
      }));
    },

    async authenticate(value, password) {
      let username;
      try {
        username = readUsername(value);
      } catch (error) {
        if (error instanceof StoreError) {
          return null;
        }
        throw error;
      }
      if (!validPassword(password)) {
        return null;
      }

      const record = await db.get(`
        SELECT id, username, role, salt, password_hash, credentials_version FROM users WHERE username_key = ?
      `, usernameKey(username));
      const hash = await hashPassword(password, record?.salt ?? dummySalt);
      if (!timingSafeEqual(hash, record?.password_hash ?? dummyHash) || !record) {
        return null;
      }

      const { id, username: displayName, role, credentials_version: version } = record;
      const user = { id, username: displayName, role };
      authenticatedIdentities.set(user, { id, version });
      return user;
    },

    async createSession(user) {
      const identity = authenticatedIdentities.get(user);
      if (!identity) {
        return null;
      }

      return db.transaction(async tx => {
        const now = Date.now();
        await tx.run('DELETE FROM sessions WHERE expires_at <= ?', now);
        const account = await tx.get(`
          SELECT id FROM users WHERE id = ? AND credentials_version = ? AND role = 'user'
        `, identity.id, identity.version);
        if (!account) return null;

        const token = randomBytes(32).toString('base64url');
        await tx.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
          hashToken(token), account.id, now + SESSION_TTL_MS);
        return token;
      });
    },

    async startAdminTotp(user) {
      const identity = authenticatedIdentities.get(user);
      if (!identity) return null;

      return db.transaction(async tx => {
        const account = await tx.get(`
          SELECT users.id, admin_totp.secret FROM users
          LEFT JOIN admin_totp ON admin_totp.user_id = users.id
          WHERE users.id = ? AND users.credentials_version = ? AND users.role = 'admin'
        `, identity.id, identity.version);
        if (!account) return null;

        const now = Date.now();
        const active = await tx.get(`
          SELECT enrollment_secret, expires_at, attempts FROM admin_totp_challenges
          WHERE user_id = ? AND expires_at > ?
        `, account.id, now);
        // A new password login replaces the token but keeps the current attempt window.
        const attempts = active?.attempts ?? 0;
        const expiresAt = active?.expires_at ?? now + TOTP_CHALLENGE_TTL_MS;
        if (attempts >= MAX_TOTP_ATTEMPTS) return { retryAfter: retrySeconds(expiresAt, now) };

        const challenge = randomBytes(32).toString('base64url');
        const enrollmentSecret = account.secret ? null : active?.enrollment_secret ?? randomBytes(20);
        await tx.run(`
          INSERT INTO admin_totp_challenges (user_id, token_hash, enrollment_secret, expires_at, attempts)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash,
            enrollment_secret = excluded.enrollment_secret, expires_at = excluded.expires_at, attempts = excluded.attempts
        `, account.id, hashToken(challenge), enrollmentSecret, expiresAt, attempts);

        return enrollmentSecret ? { challenge, setupKey: encodeSetupKey(enrollmentSecret) } : { challenge };
      });
    },

    async completeAdminTotp(challenge, code) {
      const challengeHash = hashToken(challenge);
      if (!challengeHash) return { status: 'expired' };

      return db.transaction(async tx => {
        const now = Date.now();
        const active = await tx.get(`
          SELECT users.id, users.username, users.role, challenge.enrollment_secret, challenge.expires_at,
            challenge.attempts, admin_totp.secret, admin_totp.last_step
          FROM admin_totp_challenges AS challenge
          JOIN users ON users.id = challenge.user_id
          LEFT JOIN admin_totp ON admin_totp.user_id = users.id
          WHERE challenge.token_hash = ? AND challenge.expires_at > ? AND users.role = 'admin'
        `, challengeHash, now);
        if (!active) return { status: 'expired' };

        const limited = { status: 'limited', retryAfter: retrySeconds(active.expires_at, now) };
        if (active.attempts >= MAX_TOTP_ATTEMPTS) return limited;

        const secret = active.secret ?? active.enrollment_secret;
        const step = matchingTotpStep(secret, code, now, active.last_step ?? -1);
        if (step === null) {
          await tx.run('UPDATE admin_totp_challenges SET attempts = attempts + 1 WHERE user_id = ?', active.id);
          return active.attempts + 1 >= MAX_TOTP_ATTEMPTS ? limited : { status: 'incorrect' };
        }

        await tx.run(`
          INSERT INTO admin_totp (user_id, secret, last_step) VALUES (?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET last_step = excluded.last_step
        `, active.id, secret, step);
        await tx.run('DELETE FROM admin_totp_challenges WHERE user_id = ?', active.id);
        await tx.run('DELETE FROM sessions WHERE expires_at <= ?', now);
        const token = randomBytes(32).toString('base64url');
        await tx.run(`
          INSERT INTO sessions (token_hash, user_id, expires_at, admin_totp_verified) VALUES (?, ?, ?, 1)
        `, hashToken(token), active.id, now + SESSION_TTL_MS);
        return { status: 'verified', token, user: { id: active.id, username: active.username, role: active.role } };
      });
    },

    async resetAdminTotp(value) {
      const username = readUsername(value);
      return db.transaction(async tx => {
        const admin = await tx.get(`
          UPDATE users SET credentials_version = credentials_version + 1
          WHERE username_key = ? AND role = 'admin' RETURNING id, username, role
        `, usernameKey(username));
        if (!admin) throw new StoreError('admin_not_found');
        await tx.run('DELETE FROM admin_totp WHERE user_id = ?', admin.id);
        await tx.run('DELETE FROM admin_totp_challenges WHERE user_id = ?', admin.id);
        await tx.run('DELETE FROM sessions WHERE user_id = ?', admin.id);
        return admin;
      });
    },

    async sessionUser(token) {
      const hash = hashToken(token);
      if (!hash) {
        return null;
      }
      return await db.get(`
        SELECT users.id, users.username, users.role FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = ? AND sessions.expires_at > ?
          AND (users.role = 'user' OR sessions.admin_totp_verified = 1)
      `, hash, Date.now()) ?? null;
    },

    async deleteSession(token) {
      const hash = hashToken(token);
      if (hash) {
        await db.run('DELETE FROM sessions WHERE token_hash = ?', hash);
      }
    },

    async listUsers() {
      return db.all(`
        SELECT id, username, role FROM users WHERE role = 'user' ORDER BY username_key, id
      `);
    },

    async createUser(value, password) {
      const username = readUsername(value);
      const { salt, hash } = await newCredentials(password);
      return checkUniqueUsername(() => db.get(`
        INSERT INTO users (username, username_key, role, salt, password_hash)
        VALUES (?, ?, 'user', ?, ?)
        RETURNING id, username, role
      `, username, usernameKey(username), salt, hash));
    },

    async updateUser(id, changes) {
      const username = changes.username === undefined ? null : readUsername(changes.username);
      const credentials = changes.password === undefined ? null : await newCredentials(changes.password);

      return checkUniqueUsername(() => db.transaction(async tx => {
        const user = await tx.get("SELECT id, username, role FROM users WHERE id = ? AND role = 'user'", id);
        if (!user) {
          throw new StoreError('user_not_found');
        }

        const newUsername = username ?? user.username;
        if (newUsername !== user.username || credentials) {
          await tx.run(`
            UPDATE users SET username = ?, username_key = ?, salt = COALESCE(?, salt),
              password_hash = COALESCE(?, password_hash), credentials_version = credentials_version + 1
            WHERE id = ? AND role = 'user'
          `, newUsername, usernameKey(newUsername), credentials?.salt ?? null, credentials?.hash ?? null, id);
          await tx.run('DELETE FROM sessions WHERE user_id = ?', id);
        }

        return { ...user, username: newUsername };
      }));
    },

    async deleteUser(id) {
      return db.transaction(async tx => {
        const { changes } = await tx.run("DELETE FROM users WHERE id = ? AND role = 'user'", id);
        if (changes === 0) throw new StoreError('user_not_found');
      });
    },
  };
}

module.exports = { createStore, openStore, StoreError, SESSION_TTL_MS };
