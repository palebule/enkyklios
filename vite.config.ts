import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function katexWoff2Only(): Plugin {
  return {
    name: 'katex-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (id.includes('katex') && id.endsWith('.css')) {
        // Keep only woff2 font sources so the single-file bundle stays compact and offline-ready
        const stripped = code
          .replace(/,url\(fonts\/[^)]+\.woff\)\s*format\("woff"\)/g, '')
          .replace(/,url\(fonts\/[^)]+\.ttf\)\s*format\("truetype"\)/g, '');
        return { code: stripped, map: null };
      }
      return null;
    },
  };
}

export default defineConfig({
  root: path.resolve(__dirname, 'ui'),
  plugins: [katexWoff2Only(), react(), viteSingleFile()],
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: path.resolve(__dirname, 'ui/app.html'),
    },
  },
});
