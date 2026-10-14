/**
 * 开发入口（`pnpm dev` / `tsx watch src/main.ts`）。
 *
 * 生产入口是 `start.mjs`（面向宝塔/反代固化正确默认值）。
 * 两者分开的理由见 `server.ts` 中 `start()` 的注释。
 */
import { start } from './server.js';

void start();
