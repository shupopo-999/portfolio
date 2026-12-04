const { createHash, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { closeSync, mkdirSync, openSync } = require('node:fs');
const { dirname } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { promisify } = require('node:util');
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

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function retrySeconds(expiresAt, now) {
  return Math.ceil((expiresAt - now) / 1000);
}

function checkUniqueUsername(operation) {
  try {
    return operation();
  } catch (error) {
    if (error.errcode === 2067 && error.message.includes('users.username_key')) {
      throw new StoreError('username_taken');
    }
    throw error;
  }
}

function openStore(dbPath) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    closeSync(openSync(dbPath, 'a', 0o600));
  }

  const db = new DatabaseSync(dbPath);
  let portfolio;
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
        salt BLOB NOT NULL,
        password_hash BLOB NOT NULL,
        credentials_version INTEGER NOT NULL DEFAULT 0
      ) STRICT;

      CREATE UNIQUE INDEX IF NOT EXISTS users_single_admin ON users(role) WHERE role = 'admin';

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash BLOB PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        admin_totp_verified INTEGER NOT NULL DEFAULT 0 CHECK (admin_totp_verified IN (0, 1))
      ) STRICT;

      CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at);

      CREATE TABLE IF NOT EXISTS admin_totp (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        secret BLOB NOT NULL,
        last_step INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS admin_totp_challenges (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        token_hash BLOB NOT NULL UNIQUE,
        enrollment_secret BLOB,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL
      ) STRICT;
    `);
    transaction(db, () => {
      if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'admin_totp_verified')) {
        db.exec(`ALTER TABLE sessions ADD COLUMN admin_totp_verified INTEGER NOT NULL DEFAULT 0
          CHECK (admin_totp_verified IN (0, 1));
          DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'admin');`);
      }
    });
    portfolio = createPortfolioStore(db);
  } catch (error) {
    db.close();
    throw error;
  }

  // Only identities from authenticate can start sign-in. A credential update invalidates older identities.
  const authenticatedIdentities = new WeakMap();
  let closed = false;

  return {
    portfolio,

    close() {
      if (!closed) {
        db.close();
        closed = true;
      }
    },

    async bootstrapAdmin(value, password) {
      const username = readUsername(value);
      const { salt, hash } = await newCredentials(password);
      const user = checkUniqueUsername(() => db.prepare(`
        INSERT INTO users (username, username_key, role, salt, password_hash)
        SELECT ?, ?, 'admin', ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')
        RETURNING id, username, role
      `).get(username, usernameKey(username), salt, hash));

      if (!user) {
        throw new StoreError('admin_exists');
      }
      return user;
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

      const record = db.prepare(`
        SELECT id, username, role, salt, password_hash, credentials_version FROM users WHERE username_key = ?
      `).get(usernameKey(username));
      const hash = await hashPassword(password, record?.salt ?? dummySalt);
      if (!timingSafeEqual(hash, record?.password_hash ?? dummyHash) || !record) {
        return null;
      }

      const { id, username: displayName, role, credentials_version: version } = record;
      const user = { id, username: displayName, role };
      authenticatedIdentities.set(user, { id, version });
      return user;
    },

    createSession(user) {
      const identity = authenticatedIdentities.get(user);
      if (!identity) {
        return null;
      }

      const now = Date.now();
      const token = randomBytes(32).toString('base64url');
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      const { changes } = db.prepare(`
        INSERT INTO sessions (token_hash, user_id, expires_at)
        SELECT ?, id, ? FROM users WHERE id = ? AND credentials_version = ? AND role = 'user'
      `).run(hashToken(token), now + SESSION_TTL_MS, identity.id, identity.version);
      return changes === 1 ? token : null;
    },

    startAdminTotp(user) {
      const identity = authenticatedIdentities.get(user);
      if (!identity) return null;

      return transaction(db, () => {
        const account = db.prepare(`
          SELECT users.id, admin_totp.secret FROM users
          LEFT JOIN admin_totp ON admin_totp.user_id = users.id
          WHERE users.id = ? AND users.credentials_version = ? AND users.role = 'admin'
        `).get(identity.id, identity.version);
        if (!account) return null;

        const now = Date.now();
        const active = db.prepare(`
          SELECT enrollment_secret, expires_at, attempts FROM admin_totp_challenges
          WHERE user_id = ? AND expires_at > ?
        `).get(account.id, now);
        // A new password login replaces the token but keeps the current attempt window.
        const attempts = active?.attempts ?? 0;
        const expiresAt = active?.expires_at ?? now + TOTP_CHALLENGE_TTL_MS;
        if (attempts >= MAX_TOTP_ATTEMPTS) return { retryAfter: retrySeconds(expiresAt, now) };

        const challenge = randomBytes(32).toString('base64url');
        const enrollmentSecret = account.secret ? null : active?.enrollment_secret ?? randomBytes(20);
        db.prepare(`
          INSERT INTO admin_totp_challenges (user_id, token_hash, enrollment_secret, expires_at, attempts)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash,
            enrollment_secret = excluded.enrollment_secret, expires_at = excluded.expires_at, attempts = excluded.attempts
        `).run(account.id, hashToken(challenge), enrollmentSecret, expiresAt, attempts);

        return enrollmentSecret ? { challenge, setupKey: encodeSetupKey(enrollmentSecret) } : { challenge };
      });
    },

    completeAdminTotp(challenge, code) {
      const challengeHash = hashToken(challenge);
      if (!challengeHash) return { status: 'expired' };

      return transaction(db, () => {
        const now = Date.now();
        const active = db.prepare(`
          SELECT users.id, users.username, users.role, challenge.enrollment_secret, challenge.expires_at,
            challenge.attempts, admin_totp.secret, admin_totp.last_step
          FROM admin_totp_challenges AS challenge
          JOIN users ON users.id = challenge.user_id
          LEFT JOIN admin_totp ON admin_totp.user_id = users.id
          WHERE challenge.token_hash = ? AND challenge.expires_at > ? AND users.role = 'admin'
        `).get(challengeHash, now);
        if (!active) return { status: 'expired' };

        const limited = { status: 'limited', retryAfter: retrySeconds(active.expires_at, now) };
        if (active.attempts >= MAX_TOTP_ATTEMPTS) return limited;

        const secret = active.secret ?? active.enrollment_secret;
        const step = matchingTotpStep(secret, code, now, active.last_step ?? -1);
        if (step === null) {
          db.prepare('UPDATE admin_totp_challenges SET attempts = attempts + 1 WHERE user_id = ?').run(active.id);
          return active.attempts + 1 >= MAX_TOTP_ATTEMPTS ? limited : { status: 'incorrect' };
        }

        db.prepare(`
          INSERT INTO admin_totp (user_id, secret, last_step) VALUES (?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET last_step = excluded.last_step
        `).run(active.id, secret, step);
        db.prepare('DELETE FROM admin_totp_challenges WHERE user_id = ?').run(active.id);
        db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
        const token = randomBytes(32).toString('base64url');
        db.prepare(`
          INSERT INTO sessions (token_hash, user_id, expires_at, admin_totp_verified) VALUES (?, ?, ?, 1)
        `).run(hashToken(token), active.id, now + SESSION_TTL_MS);
        return { status: 'verified', token, user: { id: active.id, username: active.username, role: active.role } };
      });
    },

    resetAdminTotp(value) {
      const username = readUsername(value);
      return transaction(db, () => {
        const admin = db.prepare(`
          UPDATE users SET credentials_version = credentials_version + 1
          WHERE username_key = ? AND role = 'admin' RETURNING id, username, role
        `).get(usernameKey(username));
        if (!admin) throw new StoreError('admin_not_found');
        db.prepare('DELETE FROM admin_totp WHERE user_id = ?').run(admin.id);
        db.prepare('DELETE FROM admin_totp_challenges WHERE user_id = ?').run(admin.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(admin.id);
        return admin;
      });
    },

    sessionUser(token) {
      const hash = hashToken(token);
      if (!hash) {
        return null;
      }
      return db.prepare(`
        SELECT users.id, users.username, users.role FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = ? AND sessions.expires_at > ?
          AND (users.role = 'user' OR sessions.admin_totp_verified = 1)
      `).get(hash, Date.now()) ?? null;
    },

    deleteSession(token) {
      const hash = hashToken(token);
      if (hash) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
      }
    },

    listUsers() {
      return db.prepare(`
        SELECT id, username, role FROM users WHERE role = 'user' ORDER BY username_key, id
      `).all();
    },

    async createUser(value, password) {
      const username = readUsername(value);
      const { salt, hash } = await newCredentials(password);
      return checkUniqueUsername(() => db.prepare(`
        INSERT INTO users (username, username_key, role, salt, password_hash)
        VALUES (?, ?, 'user', ?, ?)
        RETURNING id, username, role
      `).get(username, usernameKey(username), salt, hash));
    },

    async updateUser(id, changes) {
      const username = changes.username === undefined ? null : readUsername(changes.username);
      const credentials = changes.password === undefined ? null : await newCredentials(changes.password);

      db.exec('BEGIN IMMEDIATE');
      try {
        const user = db.prepare("SELECT id, username, role FROM users WHERE id = ? AND role = 'user'").get(id);
        if (!user) {
          throw new StoreError('user_not_found');
        }

        const newUsername = username ?? user.username;
        if (newUsername !== user.username || credentials) {
          checkUniqueUsername(() => db.prepare(`
            UPDATE users SET username = ?, username_key = ?, salt = COALESCE(?, salt),
              password_hash = COALESCE(?, password_hash), credentials_version = credentials_version + 1
            WHERE id = ? AND role = 'user'
          `).run(newUsername, usernameKey(newUsername), credentials?.salt ?? null, credentials?.hash ?? null, id));
          db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        }

        db.exec('COMMIT');
        return { ...user, username: newUsername };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    deleteUser(id) {
      const { changes } = db.prepare("DELETE FROM users WHERE id = ? AND role = 'user'").run(id);
      if (changes === 0) {
        throw new StoreError('user_not_found');
      }
    },
  };
}

module.exports = { openStore, StoreError, SESSION_TTL_MS };
