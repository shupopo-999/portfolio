process.env.BABEL_ENV = 'development';
process.env.NODE_ENV = 'development';

const { once } = require('node:events');
const { existsSync } = require('node:fs');
const { createRequire } = require('node:module');
const requireCra = createRequire(require.resolve('react-scripts/package.json'));
requireCra('./config/env');

const webpack = requireCra('webpack');
const WebpackDevServer = requireCra('webpack-dev-server');
const { choosePort, createCompiler, prepareUrls } = requireCra('react-dev-utils/WebpackDevServerUtils');
const openBrowser = requireCra('react-dev-utils/openBrowser');
const createWebpackConfig = requireCra('./config/webpack.config');
const createDevServerConfig = requireCra('./config/webpackDevServer.config');
const paths = requireCra('./config/paths');
const { getContentPath, isPublicPath, getContentDenial } = require('./content-access.cjs');
const { createAccountServer } = require('./index.cjs');

const requestBase = 'http://localhost';
const entryAssets = new Set(['/static/js/bundle.js']);

function createContentGuard(getUser) {
  return async function guardContent(request, response, next) {
    let url;
    try {
      url = new URL(request.url, requestBase);
    } catch {
      return response.sendStatus(400);
    }
    const pathname = getContentPath(url.pathname);
    if (url.origin !== requestBase || !pathname) return response.sendStatus(404);

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return next();
    if (isPublicPath(pathname, entryAssets)) return next();

    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    try {
      const user = await getUser(request);
      if (!user && pathname.startsWith('/__')) {
        return response.status(401).json({ error: 'ログインしてください。' });
      }
      const denial = getContentDenial(pathname, url.search, user);
      if (!denial) return next();
      if (denial.location) return response.redirect(denial.status, denial.location);
      if (denial.status === 403) {
        return response.status(403).type('text').send('このページは管理者専用です。');
      }
      return response.status(401).json({ error: 'ログインしてください。' });
    } catch {
      return response.status(503).json({ error: 'アカウントサーバーに接続できませんでした。' });
    }
  };
}

async function start() {
  const host = process.env.HOST || 'localhost';
  const port = await choosePort(host, Number(process.env.PORT) || 3000);
  if (port === null) return;

  const protocol = process.env.HTTPS === 'true' ? 'https' : 'http';
  const urls = prepareUrls(protocol, host, port, paths.publicUrlOrPath);
  const accountServer = createAccountServer({ secureCookies: protocol === 'https' });
  accountServer.listen(0, '127.0.0.1');
  await once(accountServer, 'listening');
  const apiPort = accountServer.address().port;
  process.env.PORTFOLIO_API_PORT = String(apiPort);

  async function getUser(request) {
    const cookie = request.headers.cookie;
    if (!cookie) return null;
    const result = await fetch(`http://127.0.0.1:${apiPort}/api/auth/session`, {
      headers: { Cookie: cookie },
      signal: AbortSignal.timeout(5000),
    });
    if (!result.ok) throw new Error('アカウントサーバーに接続できませんでした。');
    return (await result.json()).user;
  }

  try {
    const compiler = createCompiler({
      webpack,
      config: createWebpackConfig('development'),
      urls,
      appName: require(paths.appPackageJson).name,
      useYarn: existsSync(paths.yarnLockFile),
      useTypeScript: existsSync(paths.appTsConfig),
    });
    const config = createDevServerConfig(undefined, urls.lanUrlForConfig);
    const setupCraMiddleware = config.onBeforeSetupMiddleware;
    config.onBeforeSetupMiddleware = server => {
      // CRA serves webpack source maps from its first middleware.
      server.app.use(createContentGuard(getUser));
      setupCraMiddleware(server);
    };
    config.headers = { 'X-Frame-Options': 'DENY' };
    config.webSocketServer = {
      type: 'ws',
      options: {
        path: process.env.WDS_SOCKET_PATH || '/ws',
        verifyClient({ req }, accept) {
          if (req.headers.origin !== `${protocol}://${req.headers.host}`) return accept(false, 403);
          getUser(req).then(user => accept(Boolean(user), 401), () => accept(false, 503));
        },
      },
    };
    const devServer = new WebpackDevServer({ ...config, host, port }, compiler);
    await devServer.start();

    async function stop() {
      try {
        await devServer.stop();
      } finally {
        accountServer.close();
      }
    }
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    openBrowser(urls.localUrlForBrowser);
  } catch (error) {
    accountServer.close();
    throw error;
  }
}

start().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
