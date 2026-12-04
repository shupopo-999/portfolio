import { defineConfig } from 'astro/config';
import amplify from '@aws-amplifygen3/adapter-astro';

export default defineConfig({
  output: 'server',
  srcDir: './amplify-app',
  publicDir: './amplify-app/public',
  adapter: amplify({ computeName: 'default' }),
  vite: {
    build: {
      commonjsOptions: { include: [/node_modules/, /[/\\]server[/\\]/] },
    },
  },
});
