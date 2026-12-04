const { extname } = require('node:path').posix;

const publicPaths = new Set([
  '/login',
  '/favicon.ico',
  '/icon.ico',
  '/logo192.png',
  '/logo512.png',
  '/manifest.json',
  '/robots.txt',
]);

function getContentPath(rawPathname) {
  let pathname;
  try {
    pathname = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (!pathname.startsWith('/') || pathname.includes('//') || /[\\:\x00-\x20\x7f]/u.test(pathname) ||
      pathname.split('/').some(segment => segment.startsWith('.'))) return null;
  return pathname.replace(/\/$/, '') || '/';
}

function isPublicPath(pathname, entryAssets) {
  return publicPaths.has(pathname) || entryAssets.has(pathname);
}

function getContentDenial(pathname, search, user) {
  const route = pathname.toLowerCase();
  if (!user) {
    const document = route !== '/static' && !route.startsWith('/static/') && !extname(pathname);
    if (!document) return { status: 401 };

    const next = pathname + search;
    const location = next.length <= 2048 ? `/login?next=${encodeURIComponent(next)}` : '/login';
    return { status: 302, location };
  }
  if (route === '/admin/accounts' && user.role !== 'admin') return { status: 403 };
  return null;
}

module.exports = { getContentPath, isPublicPath, getContentDenial };
