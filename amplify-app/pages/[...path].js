import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import database from '../../server/database.cjs';
import accounts from '../../server/request-handler.cjs';
import storeModule from '../../server/store.cjs';
import webHandler from '../../server/web-handler.cjs';

const { openPostgresDatabase } = database;
const { createAccountHandler, createDatabaseLoginLimiter } = accounts;
const { createStore } = storeModule;
const { createWebHandler } = webHandler;

let handler;

function findPrivateAssets() {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const assets = join(directory, 'portfolio-assets');
    if (existsSync(join(assets, 'build', 'asset-manifest.json'))) return assets;
    const parent = dirname(directory);
    if (parent === directory) throw new Error('Portfolio build assets are missing.');
    directory = parent;
  }
}

async function initialize() {
  const assets = findPrivateAssets();
  const db = await openPostgresDatabase({
    connectionString: process.env.PORTFOLIO_POSTGRES_URL,
  });
  try {
    const store = createStore(db, { builtinDirectory: join(assets, 'images') });
    return createWebHandler(createAccountHandler({
      store,
      staticDir: join(assets, 'build'),
      limitLogin: createDatabaseLoginLimiter(db),
    }));
  } catch (error) {
    await db.close();
    throw error;
  }
}

export async function ALL({ request }) {
  try {
    const handle = await (handler ??= initialize().catch(error => {
      handler = undefined;
      throw error;
    }));
    // CloudFront appends the viewer address after any addresses supplied by the caller.
    const peer = request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
    return await handle(request, peer && isIP(peer) ? peer : undefined);
  } catch (error) {
    console.error('Portfolio compute request failed:', error.code ?? error.name);
    return Response.json({ error: 'アカウントサービスを利用できません。' }, {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}
