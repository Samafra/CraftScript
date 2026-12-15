import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { craftscriptVite } from 'craftscript/vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [craftscriptVite()],
  server: { host: '127.0.0.1' },
  build: { sourcemap: true },
});
