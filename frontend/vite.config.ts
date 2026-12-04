import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// ライブラリモードのES出力は空白を圧縮しないため、通常のアプリビルドで固定名の資産を出力する。
export default defineConfig({
  build: {
    outDir: '../src/downloader_tools/static', emptyOutDir: true,
    target: 'es2022', sourcemap: false, modulePreload: false, cssCodeSplit: false,
    rollupOptions: {
      // 起動場所（scripts/verify.pyはリポジトリ直下）に依存せず、この設定ファイルの隣を指す。
      input: fileURLToPath(new URL('./src/main.ts', import.meta.url)),
      output: { entryFileNames: 'app.js', assetFileNames: 'app[extname]' },
    },
  },
});
