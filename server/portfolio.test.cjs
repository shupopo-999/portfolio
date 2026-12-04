const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, rm, rmdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { createAccountServer } = require('./index.cjs');
const { openStore } = require('./store.cjs');
const { createTestLogin, expectJson } = require('./test-auth.cjs');

const administrator = { username: '編集テスト管理者', password: 'test-admin-edit-password' };
const member = { username: '閲覧テスト利用者', password: 'test-member-view-password' };
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1kAAAAASUVORK5CYII=',
  'base64',
);

async function createFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'portfolio-content-test-'));
  const databasePath = join(directory, 'accounts.sqlite');
  const login = createTestLogin();
  let server;

  async function stop() {
    if (!server) return;
    const activeServer = server;
    server = null;
    await new Promise((resolve, reject) => {
      activeServer.close(error => error ? reject(error) : resolve());
    });
  }

  t.after(async () => {
    await stop();
    await rm(databasePath, { force: true });
    await rmdir(directory);
  });

  const store = openStore(databasePath);
  try {
    await store.bootstrapAdmin(administrator.username, administrator.password);
    await store.createUser(member.username, member.password);
  } finally {
    await store.close();
  }

  async function start() {
    server = createAccountServer({ databasePath });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    return function request(path, { method = 'GET', cookie, body, source = origin } = {}) {
      const headers = {};
      if (cookie) headers.Cookie = cookie;
      if (body !== undefined) {
        headers.Origin = source;
        headers['Content-Type'] = Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json';
      }
      return fetch(origin + path, {
        method,
        headers,
        body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
      });
    };
  }

  return {
    databasePath,
    start,
    stop,
    async login(request, credentials) {
      const { cookie } = await login((path, options) => request('/api' + path, options), credentials);
      return cookie;
    },
  };
}

test('portfolio writes and draft images require an administrator', async t => {
  const fixture = await createFixture(t);
  const request = await fixture.start();
  const admin = await fixture.login(request, administrator);
  const user = await fixture.login(request, member);
  const getContent = cookie => request('/api/portfolio', { cookie });
  const save = (body, cookie, source) => request('/api/admin/portfolio', { method: 'PUT', body, cookie, source });
  const upload = (body, cookie) => request('/api/admin/portfolio/images', { method: 'POST', body, cookie });

  await expectJson(await getContent(), 401);
  const snapshot = await expectJson(await getContent(user), 200);
  assert.equal(snapshot.revision, 0);
  assert.deepEqual(snapshot.document.pages.map(page => page.path).sort(), ['/', '/blog', '/deli', '/sns', '/work-history']);
  await expectJson(await save(snapshot), 401);
  await expectJson(await upload(image), 401);
  await expectJson(await save(snapshot, user), 403);
  await expectJson(await upload(image, user), 403);
  await expectJson(await save(snapshot, admin, 'https://other.example'), 403);
  await expectJson(await upload(Buffer.from('not an image'), admin), 415);

  const { src } = await expectJson(await upload(image, admin), 201);
  await expectJson(await request(src), 401);
  await expectJson(await request(src, { cookie: user }), 404);
  const uploaded = await request(src, { cookie: admin });
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await uploaded.arrayBuffer()), image);
  const builtin = await request('/api/portfolio/assets/c%2B%2B.png', { method: 'HEAD', cookie: user });
  assert.equal(builtin.status, 200);
  assert.equal(builtin.headers.get('content-type'), 'image/png');
  const builtinAlias = '/api/portfolio/assets?file=c%2B%2B%2Epng';
  await expectJson(await request(builtinAlias), 401);
  const alternate = await request(builtinAlias, { method: 'HEAD', cookie: user });
  assert.equal(alternate.status, 200);
  assert.equal(alternate.headers.get('content-type'), builtin.headers.get('content-type'));
  assert.equal(alternate.headers.get('content-length'), builtin.headers.get('content-length'));
  await expectJson(await request(`${builtinAlias}&file=c%2B%2B.png`, { cookie: user }), 404);
  await expectJson(await request('/api/portfolio/assets?file=../config.cjs', { cookie: admin }), 404);
});

function imageFrame(id, src = '') {
  return { id, type: 'image', src, alt: '' };
}

test('each item can save five image frames, including empty frames', async t => {
  const fixture = await createFixture(t);
  const request = await fixture.start();
  const admin = await fixture.login(request, administrator);
  const save = body => request('/api/admin/portfolio', { method: 'PUT', body, cookie: admin });
  const getContent = () => request('/api/portfolio', { cookie: admin });
  let snapshot = await expectJson(await getContent(), 200);

  const firstItem = document => document.pages.find(page => page.path === '/deli').sections[0].items[0];
  const item = firstItem(snapshot.document);
  assert.equal(item.blocks.filter(block => block.type === 'image').length, 1);
  item.blocks.push(...Array.from({ length: 4 }, (_, index) => imageFrame(`limit-frame-${index}`)));
  snapshot = await expectJson(await save(snapshot), 200);

  const oversized = structuredClone(snapshot);
  firstItem(oversized.document).blocks.push(imageFrame('sixth-frame'));
  const { error } = await expectJson(await save(oversized), 400);
  assert.match(error, /5個/);
  assert.deepEqual(await expectJson(await getContent(), 200), snapshot);

  firstItem(snapshot.document).blocks.pop();
  snapshot = await expectJson(await save(snapshot), 200);
  firstItem(snapshot.document).blocks.push(imageFrame('replacement-frame'));
  const saved = await expectJson(await save(snapshot), 200);
  assert.equal(firstItem(saved.document).blocks.filter(block => block.type === 'image').length, 5);
});

test('old items over the image limit can be edited, moved and reduced', async t => {
  const fixture = await createFixture(t);
  const db = new DatabaseSync(fixture.databasePath);
  const works = document => document.pages.find(page => page.path === '/deli');
  try {
    const { document: stored } = db.prepare('SELECT document FROM portfolio_content WHERE id = 1').get();
    const document = JSON.parse(stored);
    works(document).sections[0].items.push({
      id: 'existing-item-with-seven-frames', title: '旧データ', layout: 'card',
      blocks: Array.from({ length: 7 }, (_, index) => imageFrame(`existing-frame-${index}`)),
    });
    db.prepare('UPDATE portfolio_content SET document = ? WHERE id = 1').run(JSON.stringify(document));
  } finally {
    db.close();
  }

  const request = await fixture.start();
  const admin = await fixture.login(request, administrator);
  const save = body => request('/api/admin/portfolio', { method: 'PUT', body, cookie: admin });
  let snapshot = await expectJson(await request('/api/portfolio', { cookie: admin }), 200);
  const sections = works(snapshot.document).sections;
  const legacy = sections[0].items.pop();
  legacy.title = '編集した旧データ';
  sections[1].items.push(legacy);
  snapshot = await expectJson(await save(snapshot), 200);
  const movedItem = document => works(document).sections[1].items.at(-1);
  assert.equal(movedItem(snapshot.document).blocks.length, 7);
  movedItem(snapshot.document).blocks.pop();
  snapshot = await expectJson(await save(snapshot), 200);
  assert.equal(movedItem(snapshot.document).blocks.length, 6);

  movedItem(snapshot.document).blocks.push(imageFrame('restored-seventh-frame'));
  await expectJson(await save(snapshot), 400);
});

test('portfolio text, layout, page changes and saved images persist across a restart', async t => {
  const fixture = await createFixture(t);
  const request = await fixture.start();
  const admin = await fixture.login(request, administrator);
  const user = await fixture.login(request, member);
  const save = body => request('/api/admin/portfolio', { method: 'PUT', body, cookie: admin });
  const { src } = await expectJson(await request('/api/admin/portfolio/images', {
    method: 'POST', body: image, cookie: admin,
  }), 201);
  const initial = await expectJson(await request('/api/portfolio', { cookie: admin }), 200);
  const customPage = {
    id: 'test-page', path: '/pages/test', title: '追加ページ', navLabel: 'テスト',
    sections: [{ id: 'test-section', title: 'テスト項目', layout: 'two-columns', items: [
      { id: 'test-item-a', title: '項目A', layout: 'card', blocks: [] },
      { id: 'test-item-b', title: '項目B', layout: 'split', blocks: [
        { id: 'test-text', type: 'text', text: '追加した説明' },
        { id: 'test-image', type: 'image', src, alt: '編集テスト画像' },
      ] },
    ] }],
  };
  initial.document.pages.unshift(customPage);
  for (const pagePath of ['/deli', '/sns']) {
    const page = initial.document.pages.find(page => page.path === pagePath);
    page.sections[0].items[0].blocks.push({
      id: `test-link-${pagePath.slice(1)}`, type: 'link', href: 'https://example.test/', label: '編集した表示名',
    });
  }
  const published = await expectJson(await save(initial), 200);
  assert.deepEqual(published, { revision: 1, document: initial.document });
  await expectJson(await save(initial), 409);

  const invalid = structuredClone(published);
  invalid.document.pages[0].sections[0].items[0].blocks.push({
    id: 'test-invalid-link', type: 'link', href: 'https://example.test/', label: 'カスタムページのリンク',
  });
  await expectJson(await save(invalid), 400);
  assert.deepEqual(await expectJson(await request('/api/portfolio', { cookie: user }), 200), published);

  const reordered = structuredClone(published);
  const section = reordered.document.pages[0].sections[0];
  section.items.reverse();
  section.items[0].blocks[0].text = '編集した説明';
  section.layout = 'stack';
  reordered.document.pages.push(reordered.document.pages.shift());
  const changed = await expectJson(await save(reordered), 200);
  assert.deepEqual(changed, { revision: 2, document: reordered.document });

  const deleted = structuredClone(changed);
  deleted.document.pages = deleted.document.pages.filter(page => page.path !== '/blog');
  deleted.document.pages.at(-1).sections[0].items.pop();
  const finalSnapshot = await expectJson(await save(deleted), 200);
  assert.deepEqual(finalSnapshot, { revision: 3, document: deleted.document });

  await fixture.stop();
  const restarted = await fixture.start();
  assert.deepEqual(await expectJson(await restarted('/api/portfolio', { cookie: user }), 200), finalSnapshot);
  const uploaded = await restarted(src, { cookie: user });
  assert.equal(uploaded.status, 200);
  assert.deepEqual(Buffer.from(await uploaded.arrayBuffer()), image);
});
