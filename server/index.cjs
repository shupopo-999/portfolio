const { existsSync } = require('node:fs');
const { createServer } = require('node:http');
const path = require('node:path');
const { databasePath: configuredDatabasePath, projectDir } = require('./config.cjs');
const { createAccountHandler, readBuildAssets } = require('./request-handler.cjs');
const { openStore } = require('./store.cjs');

function createAccountServer({ databasePath, secureCookies = true, staticDir } = {}) {
  const buildAssets = staticDir ? readBuildAssets(staticDir) : null;
  const store = openStore(databasePath ?? configuredDatabasePath);
  const handleRequest = createAccountHandler({ store, secureCookies, staticDir, buildAssets });
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, handleRequest);
  server.once('close', () => store.close());
  return server;
}

if (require.main === module) {
  const staticDir = path.join(projectDir, 'build');
  if (!existsSync(path.join(staticDir, 'index.html'))) {
    console.error('先に npm run build を実行してください。');
    process.exitCode = 1;
  } else {
    try {
      const server = createAccountServer({
        staticDir,
        secureCookies: process.env.PORTFOLIO_SECURE_COOKIES !== '0',
      });
      const host = process.env.HOST || '127.0.0.1';
      const port = Number(process.env.PORT ?? 3000);
      server.listen(port, host, () => console.log(`Portfolio listening on ${host}:${server.address().port}`));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { createAccountServer };
