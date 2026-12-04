const { closeSync, mkdirSync, openSync } = require('node:fs');
const { dirname } = require('node:path');

const sqliteSchema = `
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

  CREATE TABLE IF NOT EXISTS portfolio_content (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    document TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS portfolio_images (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    data BLOB NOT NULL,
    last_used_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS portfolio_login_attempts (
    client_hash TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE INDEX IF NOT EXISTS portfolio_login_attempts_expires_at ON portfolio_login_attempts(expires_at);
`;

function openSqliteDatabase(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    closeSync(openSync(dbPath, 'a', 0o600));
  }

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(sqliteSchema);
    db.exec('BEGIN IMMEDIATE');
    if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'admin_totp_verified')) {
      db.exec(`ALTER TABLE sessions ADD COLUMN admin_totp_verified INTEGER NOT NULL DEFAULT 0
        CHECK (admin_totp_verified IN (0, 1));
        DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'admin');`);
    }
    if (!db.prepare('SELECT 1 FROM portfolio_content WHERE id = 1').get()) {
      const document = JSON.stringify(require('./portfolio-default.json'));
      db.prepare('INSERT INTO portfolio_content (id, revision, document) VALUES (1, 0, ?)').run(document);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.close();
    throw error;
  }

  let pending = Promise.resolve();
  let closing;
  function enqueue(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  const queries = {
    async get(sql, ...params) {
      const row = db.prepare(sql).get(...params);
      return row && { ...row };
    },
    async all(sql, ...params) {
      return db.prepare(sql).all(...params).map(row => ({ ...row }));
    },
    async run(sql, ...params) {
      const { changes } = db.prepare(sql).run(...params);
      return { changes };
    },
  };

  return {
    get(sql, ...params) {
      return enqueue(() => queries.get(sql, ...params));
    },
    all(sql, ...params) {
      return enqueue(() => queries.all(sql, ...params));
    },
    run(sql, ...params) {
      return enqueue(() => queries.run(sql, ...params));
    },
    transaction(operation) {
      return enqueue(async () => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = await operation(queries);
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      });
    },
    close() {
      return closing ??= enqueue(() => db.close());
    },
  };
}

function postgresQueries(connection) {
  function query(sql, params) {
    // Only the store's SQL templates pass through here. Values always travel separately.
    let position = 0;
    const text = sql.replace(/\?/g, () => `$${++position}`);
    return connection.query(text, params);
  }

  return {
    async get(sql, ...params) {
      return (await query(sql, params)).rows[0];
    },
    async all(sql, ...params) {
      return (await query(sql, params)).rows;
    },
    async run(sql, ...params) {
      const { rowCount } = await query(sql, params);
      return { changes: rowCount };
    },
  };
}

function safeInteger(value) {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new RangeError('Database integer exceeds the safe number range.');
  return result;
}

async function openPostgresDatabase({ backendUrl, connectionString, ssl = true } = {}) {
  const { Pool, types } = require('pg');
  let config;
  if (connectionString) {
    const url = new URL(connectionString);
    // libpq uses `system` as a keyword. Node uses its default root certificates without a path.
    if (url.searchParams.get('sslrootcert') === 'system') url.searchParams.delete('sslrootcert');
    url.searchParams.set('sslmode', ssl ? 'verify-full' : 'disable');
    config = { connectionString: url.toString() };
  } else {
    const { createDatabaseConnector } = await import('@aws-amplifygen3/db-js');
    config = await createDatabaseConnector(backendUrl ? { backendUrl } : undefined).pgConfig();
  }

  const pool = new Pool({
    ...config,
    allowExitOnIdle: true,
    types: {
      getTypeParser(oid, format) {
        if (oid === types.builtins.INT8 && format === 'text') return safeInteger;
        return types.getTypeParser(oid, format);
      },
    },
  });
  pool.on('error', error => console.error('PostgreSQL idle connection error:', error.code ?? error.name));

  let closing;
  return {
    ...postgresQueries(pool),
    async transaction(operation) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        // Serialize store updates across workers. The lock is held until commit or rollback.
        await client.query('SELECT pg_advisory_xact_lock($1::integer, $2::integer)', [0x706f7274, 0x666f6c69]);
        const result = await operation(postgresQueries(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => { discard = true; });
        throw error;
      } finally {
        client.release(discard);
      }
    },
    close() {
      return closing ??= pool.end();
    },
  };
}

module.exports = { openPostgresDatabase, openSqliteDatabase };
