const { existsSync } = require('node:fs');
const { databasePath } = require('./config.cjs');
const { openStore, StoreError } = require('./store.cjs');

function main() {
  const [username, ...args] = process.argv.slice(2);
  if (!username || args.length) throw new Error('使い方: npm run reset-admin-2fa -- <管理者のユーザー名>');
  if (!existsSync(databasePath)) throw new Error('アカウントのデータベースが見つかりません。');

  const store = openStore(databasePath);
  try {
    const admin = store.resetAdminTotp(username);
    console.log(`管理者「${admin.username}」の二段階認証を初期化しました。次回ログイン時に認証アプリを登録してください。`);
  } finally {
    store.close();
  }
}

const messages = {
  invalid_username: '管理者のユーザー名を1〜64文字で入力してください。',
  admin_not_found: '指定された管理者は見つかりません。',
};

try {
  main();
} catch (error) {
  console.error(error instanceof StoreError ? messages[error.code] ?? error.message : error.message);
  process.exitCode = 1;
}
