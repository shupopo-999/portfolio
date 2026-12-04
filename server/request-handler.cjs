const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { getContentPath, isPublicPath, getContentDenial } = require('./content-access.cjs');
const { StoreError, SESSION_TTL_MS } = require('./store.cjs');
const { PortfolioError, MAX_IMAGE_BYTES } = require('./portfolio-store.cjs');

const COOKIE_NAME = 'portfolio_session';
const MAX_BODY_BYTES = 4096;
const MAX_PORTFOLIO_BYTES = 512 * 1024;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 10;
const MAX_LOGIN_CLIENTS = 1000;
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const loopbackPeers = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

const mimeTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
]);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const storeErrors = new Map([
  ['invalid_username', new RequestError(400, 'ユーザー名を1〜64文字で入力してください。')],
  ['invalid_password', new RequestError(400, 'パスワードを12〜128文字で入力してください。')],
  ['username_taken', new RequestError(409, 'このユーザー名はすでに使われています。')],
  ['user_not_found', new RequestError(404, '一般アカウントが見つかりません。')],
]);

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

function sessionToken(request) {
  const cookie = request.headers.cookie ?? '';
  const match = cookie.match(/(?:^|;\s*)portfolio_session=([A-Za-z0-9_-]+)(?:;|$)/);
  return match?.[1] ?? '';
}

function sessionCookie(token, secure) {
  const maxAge = token ? Math.floor(SESSION_TTL_MS / 1000) : 0;
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function requireSameOrigin(request, secureCookies) {
  const fetchSite = request.headers['sec-fetch-site'];
  const origin = request.headers.origin;
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw new RequestError(403, 'このサイトから操作してください。');
  }
  if (origin === undefined) return secureCookies;

  let matches = false;
  let secureCookie = secureCookies;
  try {
    const { hostname, protocol } = new URL(origin);
    const localHttp = protocol === 'http:' && loopbackHosts.has(hostname) &&
      loopbackPeers.has(request.socket.remoteAddress);
    secureCookie = secureCookies && !localHttp;
    const validProtocol = protocol === 'https:' || (!secureCookie && protocol === 'http:');
    matches = validProtocol && new URL(`${protocol}//${request.headers.host}`).origin === origin;
  } catch {
    // A malformed Origin is rejected below.
  }
  if (!matches) throw new RequestError(403, 'このサイトから操作してください。');
  return secureCookie;
}

function requireJson(request) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new RequestError(415, 'JSON形式で送信してください。');
  }
}

async function readBody(request, limit) {
  const tooLarge = new RequestError(413, '送信データが大きすぎます。');
  if (Number(request.headers['content-length']) > limit) throw tooLarge;

  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) throw tooLarge;
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

async function readJson(request, limit, invalidFields) {
  requireJson(request);
  const body = await readBody(request, limit);
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw invalidFields;
  }
}

async function readFields(request, { partial = false } = {}) {
  const invalidFields = new RequestError(400, 'ユーザー名とパスワードの入力内容を確認してください。');
  const fields = await readJson(request, MAX_BODY_BYTES, invalidFields);
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw invalidFields;

  const keys = Object.keys(fields);
  if (
    keys.length < (partial ? 1 : 2) ||
    keys.some(key => !['username', 'password'].includes(key) || typeof fields[key] !== 'string')
  ) {
    throw invalidFields;
  }
  return fields;
}

async function readTotpFields(request) {
  const invalidFields = new RequestError(400, '認証アプリに表示された6桁のコードを入力してください。');
  const fields = await readJson(request, MAX_BODY_BYTES, invalidFields);
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).length !== 2 ||
      typeof fields.challenge !== 'string' || typeof fields.code !== 'string' ||
      fields.code.length !== 6 || !/^\d{6}$/.test(fields.code)) throw invalidFields;
  return fields;
}

function rejectTotpLimit(response, retryAfter) {
  response.setHeader('Retry-After', retryAfter);
  throw new RequestError(429, '認証コードの試行回数の上限に達しました。しばらく待ってからログインし直してください。');
}

function createLoginLimiter() {
  const clients = new Map();
  return (address, response) => {
    const now = Date.now();
    for (const [client, entry] of clients) {
      if (entry.expiresAt > now) break;
      clients.delete(client);
    }

    const entry = clients.get(address) ?? { count: 0, expiresAt: now + LOGIN_WINDOW_MS };
    if (entry.count >= MAX_LOGIN_ATTEMPTS || (!clients.has(address) && clients.size >= MAX_LOGIN_CLIENTS)) {
      const retryAfter = Math.ceil((entry.expiresAt - now) / 1000);
      response.setHeader('Retry-After', retryAfter);
      throw new RequestError(429, 'ログイン試行回数の上限に達しました。しばらく待ってからお試しください。');
    }
    entry.count += 1;
    clients.set(address, entry);
    return () => {
      if (clients.get(address) === entry) clients.delete(address);
    };
  };
}

function createDatabaseLoginLimiter(db) {
  return async (address, response) => {
    const key = createHash('sha256').update(address || 'unknown').digest('hex');
    const expiresAt = await db.transaction(async tx => {
      const now = Date.now();
      await tx.run('DELETE FROM portfolio_login_attempts WHERE expires_at <= ?', now);
      const entry = await tx.get('SELECT attempts, expires_at FROM portfolio_login_attempts WHERE client_hash = ?', key);
      const full = !entry && (await tx.get('SELECT COUNT(*) AS clients FROM portfolio_login_attempts')).clients >= MAX_LOGIN_CLIENTS;
      if ((entry && entry.attempts >= MAX_LOGIN_ATTEMPTS) || full) {
        const retryAfter = Math.ceil(((entry?.expires_at ?? now + LOGIN_WINDOW_MS) - now) / 1000);
        response.setHeader('Retry-After', retryAfter);
        throw new RequestError(429, 'ログイン試行回数の上限に達しました。しばらく待ってからお試しください。');
      }
      const expiry = entry?.expires_at ?? now + LOGIN_WINDOW_MS;
      await tx.run(`
        INSERT INTO portfolio_login_attempts (client_hash, attempts, expires_at) VALUES (?, 1, ?)
        ON CONFLICT(client_hash) DO UPDATE SET attempts = portfolio_login_attempts.attempts + 1
      `, key, expiry);
      return expiry;
    });
    return () => db.run('DELETE FROM portfolio_login_attempts WHERE client_hash = ? AND expires_at = ?', key, expiresAt);
  };
}

function readBuildAssets(staticDir) {
  const manifest = JSON.parse(readFileSync(path.join(staticDir, 'asset-manifest.json'), 'utf8'));
  const contentScript = manifest.files?.['portfolio-content.js'];
  const contentStyle = manifest.files?.['portfolio-content.css'];
  const privateChunks = [contentScript, contentStyle].filter(file => file !== undefined);
  if (!/^\/static\/js\/portfolio-content\.[a-z0-9]+\.chunk\.js$/i.test(contentScript) ||
      (contentStyle !== undefined && !/^\/static\/css\/portfolio-content\.[a-z0-9]+\.chunk\.css$/i.test(contentStyle)) ||
      !Array.isArray(manifest.entrypoints) || !manifest.entrypoints.some(file => file.endsWith('.js')) ||
      manifest.entrypoints.some(file => privateChunks.includes(`/${file}`) ||
        !/^static\/(js\/[^/]+\.js|css\/[^/]+\.css)$/i.test(file))) {
    throw new Error('閲覧制限用のビルドが必要です。npm run build を実行してください。');
  }
  return {
    entrypoints: new Set(manifest.entrypoints.map(file => `/${file}`)),
    privateChunks: new Set(privateChunks),
  };
}

async function serveStatic(request, response, pathname, staticDir, status) {
  const requestedFile = path.resolve(staticDir, `.${pathname}`);
  const relativeFile = path.relative(staticDir, requestedFile);
  if (relativeFile.startsWith('..') || path.isAbsolute(relativeFile)) return false;

  const filePath = path.extname(requestedFile) ? requestedFile : path.join(staticDir, 'index.html');
  let body;
  try {
    body = await readFile(filePath);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return false;
    throw error;
  }
  const contentType = mimeTypes.get(path.extname(filePath)) ?? 'application/octet-stream';
  response.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': body.length,
  });
  response.end(request.method === 'HEAD' ? undefined : body);
  return true;
}

function createAccountHandler({
  store, secureCookies = true, staticDir,
  buildAssets = staticDir ? readBuildAssets(staticDir) : null,
  limitLogin = createLoginLimiter(),
}) {
  return async function handleRequest(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    try {
      const { pathname, search, searchParams } = new URL(request.url, 'http://localhost');
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        response.setHeader('Cache-Control', 'no-store');
        await handleApi(request, response, pathname, searchParams);
      } else {
        await handleContent(request, response, pathname, search);
      }
    } catch (error) {
      request.resume();
      if (response.destroyed) return;
      const requestError = error instanceof StoreError ? storeErrors.get(error.code) : error;
      if (requestError instanceof RequestError || requestError instanceof PortfolioError) {
        sendJson(response, requestError.status, { error: requestError.message });
        return;
      }
      console.error(error);
      sendJson(response, 500, { error: 'サーバーでエラーが発生しました。' });
    }
  };

  async function handleContent(request, response, rawPathname, search) {
    const pathname = getContentPath(rawPathname);
    if (!staticDir || !pathname || !['GET', 'HEAD'].includes(request.method)) {
      throw new RequestError(404, 'ページが見つかりません。');
    }

    response.setHeader('Cache-Control', 'private, no-store');
    let status = 200;
    if (!isPublicPath(pathname, buildAssets.entrypoints)) {
      const denial = getContentDenial(pathname, search, await store.sessionUser(sessionToken(request)));
      if (denial?.status === 302) {
        response.writeHead(302, { Location: denial.location }).end();
        return;
      }
      if (denial?.status === 401) throw new RequestError(401, 'ログインしてください。');
      if (denial?.status === 403) status = 403;
    }

    if (!await serveStatic(request, response, pathname, staticDir, status)) {
      throw new RequestError(404, 'ページが見つかりません。');
    }
  }

  async function handleApi(request, response, pathname, searchParams) {
    const { method } = request;
    const readMethod = method === 'GET' || method === 'HEAD';
    const secureCookie = readMethod ? secureCookies : requireSameOrigin(request, secureCookies);
    const token = sessionToken(request);

    if (method === 'GET' && pathname === '/api/auth/session') {
      return sendJson(response, 200, { user: await store.sessionUser(token) });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const { username, password } = await readFields(request);
      const resetLimit = await limitLogin(request.socket.remoteAddress, response);
      const user = await store.authenticate(username, password);
      if (user?.role === 'admin') {
        const challenge = await store.startAdminTotp(user);
        if (!challenge) throw new RequestError(401, 'ログインし直してください。');
        if (challenge.retryAfter) rejectTotpLimit(response, challenge.retryAfter);
        await resetLimit();
        return sendJson(response, 200, challenge);
      }

      const newToken = user && await store.createSession(user);
      if (!newToken) throw new RequestError(401, 'ユーザー名またはパスワードが違います。');

      await store.deleteSession(token);
      await resetLimit();
      response.setHeader('Set-Cookie', sessionCookie(newToken, secureCookie));
      return sendJson(response, 200, { user });
    }

    if (method === 'POST' && pathname === '/api/auth/totp') {
      const { challenge, code } = await readTotpFields(request);
      const result = await store.completeAdminTotp(challenge, code);
      if (result.status === 'limited') rejectTotpLimit(response, result.retryAfter);
      if (result.status === 'expired') {
        throw new RequestError(410, '認証手続きの有効期限が切れたか、すでに使用されています。ログインし直してください。');
      }
      if (result.status === 'incorrect') {
        throw new RequestError(401, '認証コードが正しくないか、すでに使用されています。認証アプリの新しいコードを入力してください。');
      }

      await store.deleteSession(token);
      response.setHeader('Set-Cookie', sessionCookie(result.token, secureCookie));
      return sendJson(response, 200, { user: result.user });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      requireJson(request);
      await store.deleteSession(token);
      response.setHeader('Set-Cookie', sessionCookie('', secureCookie));
      response.writeHead(204).end();
      return;
    }

    if (pathname === '/api/portfolio' && method === 'GET') {
      await requireViewer(token);
      return sendJson(response, 200, await store.portfolio.getContent());
    }

    const assetFile = searchParams.size === 1 ? searchParams.get('file') : null;
    if (pathname === '/api/portfolio/runtime' && readMethod) {
      await requireViewer(token);
      response.setHeader('Cache-Control', 'private, no-store');
      const filename = `/${assetFile ?? ''}`;
      if (!buildAssets?.privateChunks.has(filename) || !await serveStatic(request, response, filename, staticDir, 200)) {
        throw new RequestError(404, 'ファイルが見つかりません。');
      }
      return;
    }

    const uploadMatch = pathname.match(/^\/api\/portfolio\/images\/([a-f0-9]{64})$/);
    const assetMatch = pathname.match(/^\/api\/portfolio\/assets\/([^/]+)$/);
    if (readMethod && (uploadMatch || assetMatch || pathname === '/api/portfolio/assets')) {
      const viewer = await requireViewer(token);
      let image;
      if (uploadMatch) {
        image = await store.portfolio.getImage(uploadMatch[1], viewer.role === 'admin');
      } else {
        let filename;
        try {
          filename = assetMatch ? decodeURIComponent(assetMatch[1]) : assetFile;
        } catch {
          throw new RequestError(404, '画像が見つかりません。');
        }
        if (filename) image = await store.portfolio.getBuiltinImage(filename, viewer.role === 'admin');
      }
      if (!image) throw new RequestError(404, '画像が見つかりません。');

      response.writeHead(200, { 'Content-Type': image.type, 'Content-Length': image.data.length });
      response.end(method === 'HEAD' ? undefined : image.data);
      return;
    }

    if (pathname === '/api/admin/portfolio' && method === 'PUT') {
      await requireAdmin(token);
      const invalidDocument = new RequestError(400, '編集内容を確認してください。');
      const payload = await readJson(request, MAX_PORTFOLIO_BYTES, invalidDocument);
      await requireAdmin(token);
      return sendJson(response, 200, await store.portfolio.saveContent(payload));
    }

    if (pathname === '/api/admin/portfolio/images' && method === 'POST') {
      await requireAdmin(token);
      if (request.headers['content-type'] !== 'application/octet-stream') {
        throw new RequestError(415, '画像ファイルを選択してください。');
      }
      const image = await readBody(request, MAX_IMAGE_BYTES);
      await requireAdmin(token);
      return sendJson(response, 201, await store.portfolio.addImage(image));
    }

    const usersPath = '/api/admin/users';
    const accountMatch = pathname.match(/^\/api\/admin\/users\/([1-9]\d*)$/);
    if (pathname === usersPath || accountMatch) {
      await requireAdmin(token);

      if (pathname === usersPath && method === 'GET') {
        return sendJson(response, 200, { users: await store.listUsers() });
      }
      if (pathname === usersPath && method === 'POST') {
        const { username, password } = await readFields(request);
        return sendJson(response, 201, { user: await store.createUser(username, password) });
      }

      if (accountMatch) {
        const id = Number(accountMatch[1]);
        if (!Number.isSafeInteger(id)) throw new RequestError(404, '一般アカウントが見つかりません。');
        if (method === 'PATCH') {
          const fields = await readFields(request, { partial: true });
          return sendJson(response, 200, { user: await store.updateUser(id, fields) });
        }
        if (method === 'DELETE') {
          requireJson(request);
          await store.deleteUser(id);
          response.writeHead(204).end();
          return;
        }
      }
    }
    throw new RequestError(404, 'ページが見つかりません。');
  }

  async function requireViewer(token) {
    const viewer = await store.sessionUser(token);
    if (!viewer) throw new RequestError(401, 'ログインしてください。');
    return viewer;
  }

  async function requireAdmin(token) {
    if ((await requireViewer(token)).role !== 'admin') {
      throw new RequestError(403, '管理者権限が必要です。');
    }
  }
}

module.exports = { createAccountHandler, createDatabaseLoginLimiter, readBuildAssets };
