import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { serviceWorker } from './scripts/vite-plugin-sw.ts';

export default defineConfig({
  base: './',
  plugins: [svelte(), serviceWorker()],
  json: { stringify: true },
  // AI 音声の Web Worker は ES モジュール（transformers.js が import.meta.url を使う）
  worker: { format: 'es' },
  // ビルドごとの印（AI 音声の「この端末では Worker が使えない」をビルドごとに覚える＝直った版ではもう一度 Worker を試す）
  define: { __BUILD__: JSON.stringify(String(Date.now())) },
  build: { target: 'es2022', cssMinify: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
  test: { include: ['tests/**/*.test.ts'] },
});
