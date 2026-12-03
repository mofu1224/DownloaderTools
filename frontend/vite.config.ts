import { defineConfig } from 'vite';

// ライブラリモードのES出力は空白を圧縮しないため、通常のアプリビルドで固定名の資産を出力する。
export default defineConfig({
  build: {
    outDir: '../src/downloader_tools/static', emptyOutDir: true,
    target: 'es2022', sourcemap: false, modulePreload: false, cssCodeSplit: false,
    rollupOptions: {
      input: 'src/main.ts',
      output: { entryFileNames: 'app.js', assetFileNames: 'app[extname]' },
    },
  },
});
