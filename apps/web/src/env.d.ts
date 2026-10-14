/// <reference types="vite/client" />

/**
 * `.vue` 单文件组件的模块声明。
 *
 * 正常情况下 `vue-tsc` 会通过 `@vitejs/plugin-vue` 的类型处理 SFC，
 * 但为了让编辑器在未加载插件时也能解析 `import X from './X.vue'`，显式声明一次。
 * 使用 `DefineComponent` 而非 `any`，保持 strict 下无 any 逃逸。
 */
declare module '*.vue' {
  import type { DefineComponent } from 'vue';

  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}
