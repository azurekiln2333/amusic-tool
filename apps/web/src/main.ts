import { createPinia } from 'pinia';
import { createApp } from 'vue';

import App from './App.vue';
import './styles/tokens.css';

/**
 * 应用入口。
 *
 * 注意导入顺序：`tokens.css`（含 @tailwind 指令）必须在 App 之后导入，
 * 保证 Tailwind 的 utility 层晚于组件样式生效，避免组件内联 class 被 reset 覆盖。
 */
const app = createApp(App);
app.use(createPinia());
app.mount('#app');
