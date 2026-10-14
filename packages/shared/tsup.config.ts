import { defineConfig } from 'tsup';

// 共享层同时被后端（Node）与前端（Vite）消费，统一产出 ESM + 类型声明。
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
});
