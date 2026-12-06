import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import type { Plugin } from 'vite';

// The modules the window bundles, listed outside out/renderer so the list doesn't ship.
// scripts/package-mac.sh reads it to put each bundled package's licence in the app (#214).
const listModules = (file: string): Plugin => ({
  name: 'list-bundled-modules',
  generateBundle(_options, bundle) {
    const ids = new Set<string>();
    for (const chunk of Object.values(bundle)) {
      if (chunk.type === 'chunk') for (const id of Object.keys(chunk.modules)) ids.add(id);
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify([...ids].sort(), null, 1));
  },
});

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: resolve('src/app/main/index.ts'),
        // The natural voice loads native ONNX bindings at run time; never bundle it (ADR-018).
        external: ['kokoro-js', '@huggingface/transformers', 'onnxruntime-node'],
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: resolve('src/app/preload/index.ts'),
        // Preload scripts load as CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: 'src/app/renderer',
    plugins: [react(), listModules(resolve('out/renderer-modules.json'))],
    build: { outDir: resolve('out/renderer'), rollupOptions: { input: resolve('src/app/renderer/index.html') } },
  },
});
