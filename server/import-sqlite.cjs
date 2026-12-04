const { resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { databasePath } = require('./config.cjs');
const { openPostgresDatabase } = require('./database.cjs');

class ImportError extends Error {}

function hasTable(source, name) {
  return Boolean(source.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

function* readRows(source, table, columns, key) {
  // Node 22.11 has no statement iterator. Keyset reads keep only one BLOB in memory.
  const first = source.prepare(`SELECT ${columns} FROM ${table} ORDER BY ${key} LIMIT 1`);
  const next = source.prepare(`SELECT ${columns} FROM ${table} WHERE ${key} > ? ORDER BY ${key} LIMIT 1`);
  for (let row = first.get(); row; row = next.get(row[key])) {
    yield row;
  }
}

async function importAccounts(source, tx) {
  const hasCredentialsVersion = source.prepare("PRAGMA table_info('users')").all()
    .some(column => column.name === 'credentials_version');
  const versionColumn = hasCredentialsVersion ? 'credentials_version' : '0 AS credentials_version';
  const columns = `id, username, username_key, role, salt, password_hash, ${versionColumn}`;
  let count = 0;
  let lastId = 0;
  for (const account of readRows(source, 'users', columns, 'id')) {
    await tx.run(`
      INSERT INTO public.users (id, username, username_key, role, salt, password_hash, credentials_version)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, account.id, account.username, account.username_key, account.role,
    Buffer.from(account.salt), Buffer.from(account.password_hash), account.credentials_version);
    count += 1;
    lastId = account.id;
  }
  const usedId = hasTable(source, 'sqlite_sequence')
    ? source.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'users'").get()?.seq ?? 0
    : 0;
  const nextId = Math.max(0, lastId, usedId) + 1;
  if (!Number.isSafeInteger(nextId)) {
    throw new ImportError('移行元のアカウント ID が対応範囲を超えています。');
  }
  // Restart the identity inside the transaction to preserve deleted SQLite IDs too.
  await tx.run(`ALTER TABLE public.users ALTER COLUMN id RESTART WITH ${nextId}`);
  return count;
}

async function importAuthenticators(source, tx) {
  if (!hasTable(source, 'admin_totp')) return 0;
  let count = 0;
  for (const authenticator of readRows(source, 'admin_totp', 'user_id, secret, last_step', 'user_id')) {
    await tx.run(`
      INSERT INTO public.admin_totp (user_id, secret, last_step) VALUES (?, ?, ?)
    `, authenticator.user_id, Buffer.from(authenticator.secret), authenticator.last_step);
    count += 1;
  }
  return count;
}

async function importPortfolio(source, tx) {
  if (!hasTable(source, 'portfolio_content')) return 0;
  const snapshot = source.prepare('SELECT revision, document FROM portfolio_content WHERE id = 1').get();
  if (!snapshot) return 0;
  await tx.run(`
    INSERT INTO public.portfolio_content (id, revision, document) VALUES (1, ?, ?)
  `, snapshot.revision, snapshot.document);
  return 1;
}

async function importImages(source, tx) {
  if (!hasTable(source, 'portfolio_images')) return 0;
  let count = 0;
  for (const image of readRows(source, 'portfolio_images', 'id, type, data, last_used_at', 'id')) {
    await tx.run(`
      INSERT INTO public.portfolio_images (id, type, data, last_used_at) VALUES (?, ?, ?, ?)
    `, image.id, image.type, Buffer.from(image.data), image.last_used_at);
    count += 1;
  }
  return count;
}

async function importSqlite(source, target) {
  source.exec('PRAGMA query_only = ON; BEGIN');
  try {
    if (!hasTable(source, 'users')) {
      throw new ImportError('移行元の SQLite にアカウントのテーブルがありません。');
    }
    return await target.transaction(async tx => {
      await tx.run(`
        LOCK TABLE public.users, public.portfolio_content, public.portfolio_images IN SHARE ROW EXCLUSIVE MODE
      `);
      const { occupied } = await tx.get(`
        SELECT EXISTS (SELECT 1 FROM public.users)
          OR EXISTS (SELECT 1 FROM public.portfolio_content)
          OR EXISTS (SELECT 1 FROM public.portfolio_images) AS occupied
      `);
      if (occupied) {
        throw new ImportError('移行先にアカウント、ポートフォリオ、または画像が存在します。空のデータベースを指定してください。');
      }

      const accounts = await importAccounts(source, tx);
      const authenticators = await importAuthenticators(source, tx);
      const portfolio = await importPortfolio(source, tx);
      const images = await importImages(source, tx);
      // Sessions, login attempts and pending TOTP challenges belong to the source environment.
      return { accounts, authenticators, portfolio, images };
    });
  } finally {
    source.exec('ROLLBACK');
  }
}

async function main() {
  const [argument, ...extra] = process.argv.slice(2);
  const sourcePath = argument || (process.env.PORTFOLIO_DB_PATH ? databasePath : '');
  if (!sourcePath || extra.length) {
    throw new ImportError('使い方: npm run import-sqlite -- <移行元の SQLite ファイル>');
  }
  const connectionString = process.env.PORTFOLIO_POSTGRES_URL;
  if (!/^postgres(?:ql)?:\/\//iu.test(connectionString ?? '')) {
    throw new ImportError('移行先の PORTFOLIO_POSTGRES_URL に PostgreSQL の接続 URL を設定してください。');
  }

  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2)) {
    throw new ImportError('SQLite を読み取り専用で開くには Node.js 22.12 以降を使用してください。');
  }

  const source = new DatabaseSync(resolve(sourcePath), { readOnly: true });
  try {
    const target = await openPostgresDatabase({ connectionString });
    try {
      const result = await importSqlite(source, target);
      console.log(`移行完了。アカウント ${result.accounts} 件、二段階認証の登録 ${result.authenticators} 件、` +
        `ポートフォリオ ${result.portfolio} 件、画像 ${result.images} 件を取り込みました。`);
    } finally {
      await target.close();
    }
  } finally {
    source.close();
  }
}

if (require.main === module) {
  main().catch(error => {
    // Driver messages may include connection details or values from a rejected row.
    if (error instanceof ImportError) {
      console.error(error.message);
    } else {
      const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/u.test(error.code) ? ` (${error.code})` : '';
      console.error(`移行に失敗しました${code}。移行元ファイル、接続先、適用済みのマイグレーションを確認してください。`);
    }
    process.exitCode = 1;
  });
}

module.exports = { importSqlite };
