import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';
import { resolve } from 'path';
import manifest from './manifest.json';

export default defineConfig({
  plugins: [
    react(),
    crx({ manifest }),
  ],
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  test: {
    // 第三方参考项目与并行 worktree 不属于本仓库，不参与 pnpm test
    exclude: ['**/node_modules/**', '**/dist/**', '**/reference/**', '**/.worktrees/**'],
    // jsdom 默认未把 localStorage / sessionStorage 挂到全局，主题与语言测试依赖它
    setupFiles: ['./tests/setup/jsdom-storage.ts'],
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
      },
    },
  },
});
