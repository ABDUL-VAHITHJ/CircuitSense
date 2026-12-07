import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { circuitSenseApi } from './server/plugin.ts';

export default defineConfig(({ mode }) => {
  // Make ANTHROPIC_API_KEY from .env / .env.local available to the local API routes only
  // (it is never exposed to the browser bundle).
  const env = loadEnv(mode, process.cwd(), '');
  for (const k of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CIRCUITSENSE_MODEL',
    'CIRCUITSENSE_IMAGE_MODEL',
    'CIRCUITSENSE_IMAGE_EFFORT',
    'CIRCUITSENSE_CHAT_MODEL',
    'CIRCUITSENSE_CHAT_EFFORT',
  ])
    if (env[k] && !process.env[k]) process.env[k] = env[k];
  if (mode === 'standalone') {
    // Single-file offline build: everything (JS, CSS, KaTeX fonts) is inlined by scripts/inline.mjs.
    return {
      plugins: [react()],
      base: './',
      build: {
        outDir: 'dist-standalone',
        assetsInlineLimit: () => true,
        cssCodeSplit: false,
        modulePreload: false,
        rollupOptions: { output: { inlineDynamicImports: true } },
      },
    };
  }
  return {
    plugins: [react(), circuitSenseApi()],
    server: { port: 5173, host: '127.0.0.1' },
    preview: { port: 4173, host: '127.0.0.1' },
    test: { include: ['tests/**/*.test.ts'] },
  };
});
