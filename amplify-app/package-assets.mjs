import { access, cp } from 'node:fs/promises';

const compute = new URL('../.amplify/compute/default/', import.meta.url);
await access(new URL('server/entry.mjs', compute));

// Keep the React output and source images in compute so authorization runs before access.
await cp(new URL('../build/', import.meta.url), new URL('portfolio-assets/build/', compute), {
  recursive: true,
  filter: filename => !filename.endsWith('.map'),
});
await cp(new URL('../src/images/', import.meta.url), new URL('portfolio-assets/images/', compute), { recursive: true });
