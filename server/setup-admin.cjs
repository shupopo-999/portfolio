const readline = require('node:readline/promises');
const { Writable } = require('node:stream');
const { stdin, stdout } = require('node:process');
const { databasePath } = require('./config.cjs');
const { openPostgresDatabase } = require('./database.cjs');
const { createStore, openStore, StoreError } = require('./store.cjs');

async function readPassword() {
  const hiddenOutput = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const input = readline.createInterface({ input: stdin, output: hiddenOutput, terminal: stdin.isTTY });
  try {
    if (!stdin.isTTY) {
      for await (const line of input) return line;
      return '';
    }

    stdout.write('管理者のパスワード（12〜128文字、入力内容は表示されません）: ');
    const password = await input.question('');
    stdout.write('\nパスワードをもう一度入力してください: ');
    const confirmation = await input.question('');
    if (password !== confirmation) throw new Error('パスワードが一致しません。');
    return password;
  } finally {
    input.close();
    if (stdin.isTTY) stdout.write('\n');
  }
}

async function main() {
  const [username, ...args] = process.argv.slice(2);
  if (!username || args.length) throw new Error('使い方: npm run setup-admin -- <管理者のユーザー名>');

  const password = await readPassword();
  const connectionString = process.env.PORTFOLIO_POSTGRES_URL;
  const store = connectionString
    ? createStore(await openPostgresDatabase({ connectionString }))
    : openStore(databasePath);
  try {
    const admin = await store.bootstrapAdmin(username, password);
    console.log(`管理者「${admin.username}」を作成しました。`);
  } finally {
    await store.close();
  }
}

const messages = {
  admin_exists: 'このデータベースには管理者が登録されています。',
  invalid_username: 'ユーザー名を1〜64文字で入力してください。',
  invalid_password: 'パスワードを12〜128文字で入力してください。',
  username_taken: 'このユーザー名はすでに使われています。',
};

main().catch(error => {
  console.error(error instanceof StoreError ? messages[error.code] ?? error.message : error.message);
  process.exitCode = 1;
});
