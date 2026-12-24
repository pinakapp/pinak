import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };

// trägt eine Build-Kennung in den Service Worker ein, damit jedes Deployment einen frischen Cache bekommt
const swVersion = () => ({
  name: 'sw-version', apply: 'build' as const,
  closeBundle() {
    const p = fileURLToPath(new URL('../dist/web/sw.js', import.meta.url));
    writeFileSync(p, readFileSync(p, 'utf8').replace('__BUILD__', Date.now().toString(36)));
  },
});
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(pkg.version) }, // Version der Oberfläche (= Image-Tag)
  root: 'web', plugins: [react(), tailwind(), swVersion()],
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:3000', '/auth': 'http://localhost:3000' } },
});
