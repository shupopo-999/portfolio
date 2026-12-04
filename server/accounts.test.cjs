const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { access, mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { request } = require('node:http');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { createAccountServer } = require('./index.cjs');
const { openStore } = require('./store.cjs');
const { authenticatorCode, createTestLogin, expectJson, postAuth, wrongAuthenticatorCode } = require('./test-auth.cjs');

const adminCredentials = { username: '管理者', password: 'test-admin-password' };
const userCredentials = { username: '一般ユーザー', password: 'test-member-password' };
const contentPages = ['/', '/work-history', '/blog', '/deli', '/sns'];
const loginEntryPoints = ['static/css/main.test.css', 'static/js/main.test.js'];
const privateChunkPath = 'static/js/portfolio-content.test.chunk.js';
const privateStylePath = 'static/css/portfolio-content.test.chunk.css';
const privateAssets = new Map([
  [privateChunkPath, 'Private portfolio content'],
  [privateStylePath, 'Private portfolio styles'],
  [`${privateChunkPath}.map`, 'Private portfolio source'],
  ['static/media/portfolio.test.png', 'Private portfolio image'],
]);
const appShell = '<!doctype html><title>Portfolio</title><div id="root"></div>';

async function createFixture(t, { withStatic = false } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-04T00:00:00Z') });
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-accounts-'));
  const databasePath = join(directory, 'accounts.sqlite');
  const staticDir = withStatic ? join(directory, 'build') : undefined;
  const servers = new Set();
  const login = createTestLogin();

  async function stop(server) {
    await new Promise((resolve, reject) => {
      server.close(error => (error ? reject(error) : resolve()));
    });
    servers.delete(server);
  }

  t.after(async () => {
    await Promise.all([...servers].map(stop));
    await rm(directory, { recursive: true, force: true });
  });

  if (staticDir) {
    const files = [
      ['index.html', appShell],
      ['asset-manifest.json', JSON.stringify({
        entrypoints: loginEntryPoints,
        files: { 'portfolio-content.js': `/${privateChunkPath}`, 'portfolio-content.css': `/${privateStylePath}` },
      })],
      ['icon.ico', 'Public site icon'],
      ...loginEntryPoints.map(entry => [entry, 'Public login bundle']),
      ...privateAssets,
    ];
    for (const [relativePath, content] of files) {
      const destination = join(staticDir, relativePath);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, content);
    }
  }

  return {
    databasePath,
    async bootstrap({ username, password } = adminCredentials) {
      const store = openStore(databasePath);
      try {
        return await store.bootstrapAdmin(username, password);
      } finally {
        await store.close();
      }
    },
    async start({ secureCookies } = {}) {
      const server = createAccountServer({ databasePath, secureCookies, staticDir });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      servers.add(server);
      const origin = `http://127.0.0.1:${server.address().port}`;

      const app = {
        origin,
        request(path, { method = 'GET', body, cookie, requestOrigin = origin } = {}) {
          const headers = {};
          if (method !== 'GET') {
            headers.Origin = requestOrigin;
            headers['Content-Type'] = 'application/json';
          }
          if (cookie) headers.Cookie = cookie;

          return fetch(`${origin}/api${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
          });
        },
        visit(path, { cookie, method = 'GET' } = {}) {
          return fetch(`${origin}${path}`, {
            method,
            headers: cookie ? { Cookie: cookie } : undefined,
            redirect: 'manual',
          });
        },
        stop: () => stop(server),
      };
      return { ...app, login: (credentials, options) => login(app.request, credentials, options) };
    },
  };
}

async function createUser(app, cookie, credentials = userCredentials) {
  const response = await app.request('/admin/users', { method: 'POST', body: credentials, cookie });
  const { user } = await expectJson(response, 201);
  return user;
}

async function sessionUser(app, cookie) {
  const { user } = await expectJson(await app.request('/auth/session', { cookie }), 200);
  return user;
}

test('only the first administrator can be provisioned and accounts survive a restart', async t => {
  const fixture = await createFixture(t);
  const app = await fixture.start();
  assert.equal(await sessionUser(app), null);
  await expectJson(await app.request('/auth/login', { method: 'POST', body: adminCredentials }), 401);

  const admin = { ...await fixture.bootstrap() };
  assert.ok(Number.isSafeInteger(admin.id) && admin.id > 0);
  assert.deepEqual(admin, { id: admin.id, username: adminCredentials.username, role: 'admin' });
  await assert.rejects(fixture.bootstrap({ ...adminCredentials, username: '別の管理者' }), {
    code: 'admin_exists',
  });

  const { cookie } = await app.login(adminCredentials);
  const user = await createUser(app, cookie);
  await app.stop();

  const restarted = await fixture.start();
  assert.deepEqual(await sessionUser(restarted, cookie), admin);
  t.mock.timers.tick(30_000);
  const adminSession = await restarted.login(adminCredentials);
  assert.deepEqual(adminSession.user, admin);
  const { users } = await expectJson(await restarted.request('/admin/users', { cookie: adminSession.cookie }), 200);
  assert.deepEqual(users, [user]);
  const generalSession = await restarted.login(userCredentials);
  assert.deepEqual(generalSession.user, user);
});

test('only administrators can manage general accounts through the API', async t => {
  const fixture = await createFixture(t);
  await fixture.bootstrap();
  const app = await fixture.start();

  await expectJson(await app.request('/admin/users', { method: 'POST', body: userCredentials }), 401);
  const admin = await app.login(adminCredentials);
  const user = await createUser(app, admin.cookie);
  assert.ok(Number.isSafeInteger(user.id) && user.id > 0);
  assert.deepEqual(user, { id: user.id, username: userCredentials.username, role: 'user' });
  const general = await app.login(userCredentials);
  assert.deepEqual(await sessionUser(app, general.cookie), user);

  const userPath = `/admin/users/${user.id}`;
  const adminPath = `/admin/users/${admin.user.id}`;
  await expectJson(await app.request('/admin/users', { cookie: general.cookie }), 403);
  await expectJson(await app.request('/admin/users', {
    method: 'POST', body: { ...userCredentials, username: '新規ユーザー' }, cookie: general.cookie,
  }), 403);
  await expectJson(await app.request(userPath, {
    method: 'PATCH', body: { username: '別名', password: 'test-new-password' }, cookie: general.cookie,
  }), 403);
  await expectJson(await app.request(userPath, { method: 'DELETE', cookie: general.cookie }), 403);

  await expectJson(await app.request(adminPath, {
    method: 'PATCH', body: { username: '別名' }, cookie: admin.cookie,
  }), 404);
  await expectJson(await app.request(adminPath, { method: 'DELETE', cookie: admin.cookie }), 404);
  await expectJson(await app.request('/admin/users', {
    method: 'POST', body: userCredentials, cookie: admin.cookie,
  }), 409);
  await expectJson(await app.request('/admin/users', {
    method: 'POST', body: { username: '新規ユーザー', password: 'short' }, cookie: admin.cookie,
  }), 400);
  await expectJson(await app.request('/admin/users', {
    method: 'POST', body: { ...userCredentials, username: '新規ユーザー', role: 'admin' }, cookie: admin.cookie,
  }), 400);

  const { users } = await expectJson(await app.request('/admin/users', { cookie: admin.cookie }), 200);
  assert.deepEqual(users, [user]);
  assert.deepEqual(await sessionUser(app, admin.cookie), admin.user);
});

test('renaming, changing passwords, logging out and deleting revoke sessions', async t => {
  const fixture = await createFixture(t);
  await fixture.bootstrap();
  const app = await fixture.start();
  const admin = await app.login(adminCredentials);
  const user = await createUser(app, admin.cookie);
  const originalSession = await app.login(userCredentials);
  const userPath = `/admin/users/${user.id}`;
  const renamedCredentials = { ...userCredentials, username: '変更後のユーザー名' };

  const renamed = await expectJson(await app.request(userPath, {
    method: 'PATCH', body: { username: renamedCredentials.username }, cookie: admin.cookie,
  }), 200);
  assert.deepEqual(renamed.user, { ...user, username: renamedCredentials.username });
  assert.equal(await sessionUser(app, originalSession.cookie), null);
  await expectJson(await app.request('/auth/login', { method: 'POST', body: userCredentials }), 401);
  const renamedSession = await app.login(renamedCredentials);

  const newCredentials = { ...renamedCredentials, password: 'test-member-new-password' };
  const updated = await expectJson(await app.request(userPath, {
    method: 'PATCH', body: { password: newCredentials.password }, cookie: admin.cookie,
  }), 200);
  assert.deepEqual(updated.user, renamed.user);
  assert.equal(await sessionUser(app, renamedSession.cookie), null);
  await expectJson(await app.request('/auth/login', { method: 'POST', body: renamedCredentials }), 401);
  const updatedSession = await app.login(newCredentials);

  const logout = await app.request('/auth/logout', { method: 'POST', cookie: updatedSession.cookie });
  assert.equal(logout.status, 204);
  assert.equal(await sessionUser(app, updatedSession.cookie), null);
  const lastSession = await app.login(newCredentials);

  const deletion = await app.request(userPath, { method: 'DELETE', cookie: admin.cookie });
  assert.equal(deletion.status, 204);
  assert.equal(await sessionUser(app, lastSession.cookie), null);
  await expectJson(await app.request('/auth/login', { method: 'POST', body: newCredentials }), 401);
  const { users } = await expectJson(await app.request('/admin/users', { cookie: admin.cookie }), 200);
  assert.deepEqual(users, []);
});

test('cross-origin writes cannot create accounts or invalidate sessions', async t => {
  const fixture = await createFixture(t);
  await fixture.bootstrap();
  const app = await fixture.start();
  const admin = await app.login(adminCredentials);
  const request = { method: 'POST', cookie: admin.cookie, requestOrigin: 'https://other.example' };

  await expectJson(await app.request('/admin/users', { ...request, body: userCredentials }), 403);
  await expectJson(await app.request('/auth/logout', request), 403);
  assert.deepEqual(await sessionUser(app, admin.cookie), admin.user);
  const { users } = await expectJson(await app.request('/admin/users', { cookie: admin.cookie }), 200);
  assert.deepEqual(users, []);
});

test('local HTTP login works by default while non-local HTTP is denied and HTTPS cookies are secure', async t => {
  const fixture = await createFixture(t);
  await fixture.bootstrap();
  const app = await fixture.start();
  const secureAttribute = /;\s*Secure(?:;|$)/i;

  const { user, cookie, sessionCookie: localCookie } = await app.login(adminCredentials);
  assert.equal(user.role, 'admin');
  assert.doesNotMatch(localCookie, secureAttribute);
  assert.deepEqual(await sessionUser(app, cookie), user);

  const localLogout = await app.request('/auth/logout', { method: 'POST', cookie });
  assert.equal(localLogout.status, 204);
  const [expiredCookie] = localLogout.headers.getSetCookie();
  assert.match(expiredCookie, /;\s*Max-Age=0(?:;|$)/i);
  assert.doesNotMatch(expiredCookie, secureAttribute);
  assert.equal(await sessionUser(app, cookie), null);

  // Node fetch replaces Host with the URL host, so use http.request here.
  const nonLocalStatus = await new Promise((resolve, reject) => {
    const loginPost = request(`${app.origin}/api/auth/login`, {
      method: 'POST',
      headers: {
        Host: 'portfolio.example',
        Origin: 'http://portfolio.example',
        'Content-Type': 'application/json',
      },
    }, response => {
      response.on('error', reject);
      response.on('end', () => resolve(response.statusCode));
      response.resume();
    });
    loginPost.on('error', reject);
    loginPost.end(JSON.stringify(adminCredentials));
  });
  assert.equal(nonLocalStatus, 403);

  t.mock.timers.tick(30_000);
  const { sessionCookie: httpsCookie } = await app.login(adminCredentials, {
    requestOrigin: app.origin.replace(/^http:/, 'https:'),
  });
  assert.match(httpsCookie, secureAttribute);
});

test('admin accounts require a verified authenticator before receiving a session', async t => {
  const fixture = await createFixture(t, { withStatic: true });
  const admin = { ...await fixture.bootstrap() };
  const app = await fixture.start();
  const initial = await postAuth(app.request, 'login', adminCredentials);
  const { challenge, setupKey, user } = await expectJson(initial, 200);
  assert.equal(user, undefined);
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.match(setupKey, /^[A-Z2-7]{32}$/);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  assert.deepEqual(initial.headers.getSetCookie(), []);

  const unverifiedCookie = 'portfolio_session=' + challenge;
  assert.equal(await sessionUser(app, unverifiedCookie), null);
  await expectJson(await app.request('/portfolio', { cookie: unverifiedCookie }), 401);
  await expectJson(await app.request('/admin/users', { cookie: unverifiedCookie }), 401);
  assert.equal((await app.visit('/work-history', { cookie: unverifiedCookie })).status, 302);

  const attempt = code => ({ challenge, code });
  while (authenticatorCode(setupKey) === authenticatorCode(setupKey, Date.now() + 30_000)) {
    t.mock.timers.tick(30_000);
  }
  const matchingCode = authenticatorCode(setupKey);
  await expectJson(await postAuth(app.request, 'totp', attempt('abc123')), 400);
  await expectJson(await postAuth(app.request, 'totp', attempt(matchingCode), {
    requestOrigin: 'https://other.example',
  }), 403);
  const wrong = await postAuth(app.request, 'totp', attempt(wrongAuthenticatorCode(setupKey)));
  await expectJson(wrong, 401);
  assert.deepEqual(wrong.headers.getSetCookie(), []);

  const competingVerifications = await Promise.all([
    postAuth(app.request, 'totp', attempt(matchingCode)),
    postAuth(app.request, 'totp', attempt(matchingCode)),
  ]);
  const [verified, consumed] = competingVerifications.sort((left, right) => left.status - right.status);
  assert.deepEqual(await expectJson(verified, 200), { user: admin });
  await expectJson(consumed, 410);
  assert.deepEqual(consumed.headers.getSetCookie(), []);
  const [verifiedCookie] = verified.headers.getSetCookie();
  assert.deepEqual(await sessionUser(app, verifiedCookie.split(';', 1)[0]), admin);

  const returning = await postAuth(app.request, 'login', adminCredentials);
  const enrolled = await expectJson(returning, 200);
  assert.deepEqual(enrolled, { challenge: enrolled.challenge });
  assert.deepEqual(returning.headers.getSetCookie(), []);
  const replay = await postAuth(app.request, 'totp', { challenge: enrolled.challenge, code: matchingCode });
  await expectJson(replay, 401);
  assert.deepEqual(replay.headers.getSetCookie(), []);

  t.mock.timers.tick(30_000);
  const nextCode = authenticatorCode(setupKey);
  const later = await postAuth(app.request, 'totp', { challenge: enrolled.challenge, code: nextCode });
  assert.deepEqual(await expectJson(later, 200), { user: admin });
});

test('admin challenges expire and replacement challenges share the attempt limit', async t => {
  const fixture = await createFixture(t);
  await fixture.bootstrap();
  const app = await fixture.start();
  const start = () => postAuth(app.request, 'login', adminCredentials);
  const verify = (challenge, code) => postAuth(app.request, 'totp', { challenge, code });

  const earlier = await expectJson(await start(), 200);
  const current = await expectJson(await start(), 200);
  assert.notEqual(current.challenge, earlier.challenge);
  await expectJson(await verify(earlier.challenge, authenticatorCode(earlier.setupKey)), 410);
  t.mock.timers.tick(5 * 60_000 + 1);
  await expectJson(await verify(current.challenge, authenticatorCode(current.setupKey)), 410);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { challenge, setupKey } = await expectJson(await start(), 200);
    const failed = await verify(challenge, wrongAuthenticatorCode(setupKey));
    await expectJson(failed, attempt < 4 ? 401 : 429);
    assert.deepEqual(failed.headers.getSetCookie(), []);
  }
  const limited = await start();
  await expectJson(limited, 429);
  assert.match(limited.headers.get('retry-after'), /^\d+$/);

  t.mock.timers.tick(5 * 60_000 + 1);
  const refreshed = await expectJson(await start(), 200);
  await expectJson(await verify(refreshed.challenge, authenticatorCode(refreshed.setupKey)), 200);
});

test('existing password-only sessions lose admin access after the schema migration', async t => {
  const fixture = await createFixture(t, { withStatic: true });
  const admin = { ...await fixture.bootstrap() };
  const store = openStore(fixture.databasePath);
  let member;
  try {
    member = { ...await store.createUser(userCredentials.username, userCredentials.password) };
  } finally {
    await store.close();
  }

  // Use the sessions table shape from before admin TOTP was introduced.
  const db = new DatabaseSync(fixture.databasePath);
  let legacyAdminCookie;
  let legacyMemberCookie;
  try {
    db.exec(`
      DROP TABLE sessions;
      CREATE TABLE sessions (
        token_hash BLOB PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      ) STRICT;
    `);
    const insert = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)');
    const legacyCookie = account => {
      const token = randomBytes(32).toString('base64url');
      insert.run(createHash('sha256').update(token).digest(), account.id, Date.now() + 60_000);
      return 'portfolio_session=' + token;
    };
    legacyAdminCookie = legacyCookie(admin);
    legacyMemberCookie = legacyCookie(member);
  } finally {
    db.close();
  }

  const app = await fixture.start();
  assert.equal(await sessionUser(app, legacyAdminCookie), null);
  assert.equal((await app.visit('/admin/accounts', { cookie: legacyAdminCookie })).status, 302);
  await expectJson(await app.request('/admin/users', { cookie: legacyAdminCookie }), 401);
  assert.deepEqual(await sessionUser(app, legacyMemberCookie), member);
  await expectJson(await app.request('/portfolio', { cookie: legacyMemberCookie }), 200);
  assert.deepEqual((await app.login(adminCredentials)).user, admin);
});

test('a local authenticator reset invalidates admin sessions and pending challenges', async t => {
  const fixture = await createFixture(t);
  const admin = { ...await fixture.bootstrap() };
  const app = await fixture.start();
  const { setupKey, challenge } = await expectJson(await postAuth(app.request, 'login', adminCredentials), 200);
  const verified = await postAuth(app.request, 'totp', { challenge, code: authenticatorCode(setupKey) });
  await expectJson(verified, 200);
  const cookie = verified.headers.getSetCookie()[0].split(';', 1)[0];
  const member = await createUser(app, cookie);
  const memberSession = await app.login(userCredentials);
  const pending = await expectJson(await postAuth(app.request, 'login', adminCredentials), 200);

  const store = openStore(fixture.databasePath);
  try {
    await assert.rejects(store.resetAdminTotp(userCredentials.username), { code: 'admin_not_found' });
    assert.deepEqual({ ...await store.resetAdminTotp(adminCredentials.username) }, admin);
  } finally {
    await store.close();
  }

  assert.equal(await sessionUser(app, cookie), null);
  assert.deepEqual(await sessionUser(app, memberSession.cookie), member);
  t.mock.timers.tick(30_000);
  await expectJson(await postAuth(app.request, 'totp', {
    challenge: pending.challenge, code: authenticatorCode(setupKey),
  }), 410);
  const newEnrollment = await expectJson(await postAuth(app.request, 'login', adminCredentials), 200);
  assert.notEqual(newEnrollment.setupKey, setupKey);
  const newSession = await postAuth(app.request, 'totp', {
    challenge: newEnrollment.challenge, code: authenticatorCode(newEnrollment.setupKey),
  });
  assert.deepEqual(await expectJson(newSession, 200), { user: admin });
});

test('an older build with portfolio content in the main bundle is rejected', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-stale-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const databasePath = join(directory, 'accounts.sqlite');
  const staticDir = join(directory, 'build');
  await mkdir(staticDir);
  await writeFile(join(staticDir, 'index.html'), appShell);
  await writeFile(join(staticDir, 'asset-manifest.json'), JSON.stringify({ entrypoints: loginEntryPoints }));

  assert.throws(() => createAccountServer({ databasePath, staticDir }), /npm run build/);
  await assert.rejects(access(databasePath), { code: 'ENOENT' });
});

test('signed-out visitors can load login but cannot fetch portfolio pages or assets', async t => {
  const fixture = await createFixture(t, { withStatic: true });
  const app = await fixture.start();

  for (const page of [...contentPages, '/admin/accounts']) {
    const response = await app.visit(page);
    assert.equal(response.status, 302, page);
    const location = new URL(response.headers.get('location'), 'http://portfolio.example');
    assert.equal(location.origin, 'http://portfolio.example');
    assert.equal(location.pathname, '/login');
    assert.equal(location.searchParams.get('next'), page);
    assert.equal(await response.text(), '');
  }

  const login = await app.visit('/login?next=%2Fwork-history');
  assert.equal(login.status, 200);
  assert.equal(await login.text(), appShell);
  for (const asset of [...loginEntryPoints, 'icon.ico']) {
    const response = await app.visit(`/${asset}`);
    assert.equal(response.status, 200, asset);
    await response.text();
  }

  for (const [asset, content] of privateAssets) {
    const response = await app.visit(`/${asset}`);
    assert.equal(response.status, 401, asset);
    assert.ok(!(await response.text()).includes(content), asset);
    assert.equal((await app.visit(`/${asset}`, { method: 'HEAD' })).status, 401, asset);
  }
  for (const asset of [privateChunkPath, privateStylePath]) {
    const runtime = `/api/portfolio/runtime?file=${asset.replace(/\./g, '%2E')}`;
    assert.equal((await app.visit(runtime)).status, 401);
    assert.equal((await app.visit(runtime, { method: 'HEAD' })).status, 401);
  }
});

test('both roles can fetch portfolio content only while their sessions are valid', async t => {
  const fixture = await createFixture(t, { withStatic: true });
  await fixture.bootstrap();
  const app = await fixture.start();
  const admin = await app.login(adminCredentials);
  const user = await createUser(app, admin.cookie);
  const general = await app.login(userCredentials);

  for (const { cookie } of [admin, general]) {
    for (const page of contentPages) {
      const response = await app.visit(page, { cookie });
      assert.equal(response.status, 200, page);
      assert.equal(await response.text(), appShell);
    }
    for (const [asset, content] of privateAssets) {
      const response = await app.visit(`/${asset}`, { cookie });
      assert.equal(response.status, 200, asset);
      const cacheControl = response.headers.get('cache-control');
      assert.match(cacheControl, /\bprivate\b/);
      assert.match(cacheControl, /\bno-store\b/);
      assert.equal(await response.text(), content);
    }
    for (const [asset, type] of [[privateChunkPath, 'text/javascript'], [privateStylePath, 'text/css']]) {
      const runtime = `/api/portfolio/runtime?file=${asset.replace(/\./g, '%2E')}`;
      const response = await app.visit(runtime, { cookie });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), `${type}; charset=utf-8`);
      assert.match(response.headers.get('cache-control'), /\bno-store\b/);
      assert.equal(await response.text(), privateAssets.get(asset));
      const head = await app.visit(runtime, { cookie, method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('content-type'), `${type}; charset=utf-8`);
      assert.equal(await head.text(), '');
    }
    for (const invalid of ['../index.html', loginEntryPoints[0], `${privateChunkPath}.map`, `${privateChunkPath}&file=${privateStylePath}`]) {
      await expectJson(await app.visit(`/api/portfolio/runtime?file=${invalid}`, { cookie }), 404);
    }
  }

  const management = await app.visit('/admin/accounts', { cookie: admin.cookie });
  assert.equal(management.status, 200);
  await management.text();
  const forbidden = await app.visit('/admin/accounts', { cookie: general.cookie });
  assert.equal(forbidden.status, 403);
  await forbidden.text();

  await expectJson(await app.request(`/admin/users/${user.id}`, {
    method: 'PATCH', body: { username: '改名後' }, cookie: admin.cookie,
  }), 200);
  const revoked = await app.visit('/work-history', { cookie: general.cookie });
  assert.equal(revoked.status, 302);
  await revoked.text();
  const logout = await app.request('/auth/logout', { method: 'POST', cookie: admin.cookie });
  assert.equal(logout.status, 204);
  const privateChunk = await app.visit(`/${privateChunkPath}`, { cookie: admin.cookie });
  assert.equal(privateChunk.status, 401);
  await privateChunk.text();
  await expectJson(await app.visit(`/api/portfolio/runtime?file=${privateChunkPath}`, { cookie: admin.cookie }), 401);
});
