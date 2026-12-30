import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import {defineConfig} from 'astro/config';
import {prepareMedia} from './scripts/prepare-media.mjs';

export default defineConfig({
  output: 'static',
  base: process.env.SITE_BASE || '/',
  publicDir: './.cache/public',
  devToolbar: {enabled: false},
  integrations: [
    react(),
    {
      name: 'cue-media',
      hooks: {
        'astro:config:setup': async ({command}) => {
          if (command === 'dev' || command === 'build') await prepareMedia();
        },
      },
    },
  ],
  vite: {
    plugins: [tailwindcss()],
    build: {license: {fileName: 'THIRD-PARTY.md'}},
  },
});
