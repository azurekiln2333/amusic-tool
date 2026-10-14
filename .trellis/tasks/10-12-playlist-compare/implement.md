# 实施计划 — 跨平台歌单比对工具

## 前置：Monorepo 骨架

- [ ] 1. 初始化 pnpm workspace
  - `package.json`（`private: true`，workspaces: `apps/*`, `packages/*`）
  - `pnpm-workspace.yaml`
  - `tsconfig.base.json`（strict、ES2022、moduleResolution bundler）
  - `.gitignore`（node_modules / dist / .vite / *.local）
  - `git init`
  - **验证**：`pnpm install` 无错

## 阶段 A：共享层

- [ ] A1. `packages/shared` 初始化（TS + tsup 构建）
- [ ] A2. `src/types.ts` — Song / Playlist / CompareResult / MatchMode / Platform
- [ ] A3. `src/normalize.ts` — `normalizeTitle` / `normalizeArtist` / `makeKey(song, mode)`
- [ ] A4. `src/matcher.ts` — `compare(a, b, mode)`
- [ ] A5. `src/index.ts` 导出
- [ ] A6. `__tests__/normalize.test.ts` — 覆盖：全角、括号、feat.、大小写、多歌手分隔符
- [ ] A7. `__tests__/matcher.test.ts` — 覆盖：一对多消费、三种模式、空歌单、完全无交集
- [ ] **验证**：`pnpm -F shared test` 全绿

## 阶段 B：后端

- [ ] B1. `apps/server` 初始化（Fastify + TS + tsx dev + vitest）
- [ ] B2. `src/adapters/types.ts` — PlaylistAdapter 接口 + FetchProgress
- [ ] B3. `src/errors.ts` — AppError + 错误码枚举 + Fastify errorHandler
- [ ] B4. `src/http.ts` — 统一 fetch 封装（超时、UA、Referer、JSON 解析、空体检测）
- [ ] B5. `src/adapters/qq.ts`
  - [ ] B5.1 `canHandle` / `resolveId`（短链 302 / 长链 / 裸 ID）
  - [ ] B5.2 `fetch`（单请求全量 + 字段映射 + songnum 校验）
- [ ] B6. `src/adapters/netease.ts`
  - [ ] B6.1 `canHandle` / `resolveId`（容忍多余 query）
  - [ ] B6.2 `fetch` 阶段 1：meta + trackIds（移动 UA + 尾斜杠）
  - [ ] B6.3 `fetch` 阶段 2：200/批 串行补齐 + 延迟 + 重试 + 按 trackIds 重排 + missing 收集
- [ ] B7. `src/adapters/registry.ts` — `resolveAdapter(input)`，按 host 路由
- [ ] B8. `src/services/cache.ts` — LRU + TTL 30min
- [ ] B9. `src/services/exporter.ts` — toCSV（BOM）/ toXLSX（exceljs 或 xlsx）
- [ ] B10. `src/routes/playlist.ts` — resolve / fetch / stream(SSE) / export
- [ ] B11. `src/routes/compare.ts` — compare / compare-export
- [ ] B12. `src/server.ts` — 组装 + CORS + 长超时
- [ ] B13. 测试：`adapters/qq.test.ts`、`adapters/netease.test.ts`（schemas 用真实响应样本裁剪落盘为 fixture）、`matcher` 集成、`exporter.test.ts`
- [ ] **验证**：
  - `pnpm -F server test`
  - 起服务后 curl 实测：
    - `POST /api/playlist/resolve` 传 QQ 短链 → `{platform:"qq",id:"9792143213"}`
    - `GET /api/playlist/qq/9792143213` → `songs.length === 4413`
    - `GET /api/playlist/netease/5201445919` → `songs.length >= 4043`
    - `POST /api/compare` 两歌唱单 → stats 合理

## 阶段 C：前端

- [ ] C1. `apps/web` 初始化（Vite + Vue3 + TS + Pinia + Tailwind + vue-router 可省略）
- [ ] C2. `tailwind.config.ts` 复刻主站 tokens（colors / fontFamily / borderRadius）
- [ ] C3. `src/styles/tokens.css` — base + `.dark` 覆盖（移植主站 dark-overrides）
- [ ] C4. `index.html` 引入 Manrope / Inter（Google Fonts 或自托管）
- [ ] C5. 基础组件：`UiButton` / `UiCard` / `UiInput` / `UiIcon`（线性 SVG）/ `ProgressBar` / `StatBar`
- [ ] C6. `api/client.ts` — resolve / fetch / SSE / export URL 构造
- [ ] C7. `stores/playlist.ts` — 双槽位状态机（idle/loading/ready/error）
- [ ] C8. `LinkInput.vue` — 粘贴即识别 + 平台徽标 + 错误提示
- [ ] C9. `PlaylistPanel.vue` + `SongTable.vue` — 虚拟滚动表格
- [ ] C10. `MatchModeSelect.vue` + `CompareView.vue` — 三区视图 + 合并视图（本地 matcher 计算）
- [ ] C11. `HomeView.vue` — 三步流程串联
- [ ] C12. 深色模式切换（跟随系统 + 手动，持久化 localStorage）
- [ ] **验证**：
  - `pnpm -F web build` 无 TS 错误
  - 手工走通 AC1–AC10

## 阶段 D：端到端验收

- [ ] D1. `pnpm dev` 一键起前后端（concurrently 或 pnpm -r --parallel）
- [ ] D2. 走 AC1：QQ 短链 → 4413 首
- [ ] D3. 走 AC2：网易云带 uct2 链接 → 4043+ 首
- [ ] D4. 走 AC3/AC4：比对 + 抽查 5 首交集人工核对
- [ ] D5. 走 AC5：CSV Excel 打开无乱码
- [ ] D6. 走 AC6：三种模式交集大小关系正确
- [ ] D7. 走 AC7：非法链接错误提示
- [ ] D8. 走 AC8/AC9：视觉一致性 + 深色模式
- [ ] D9. 走 AC10：4000+ 首进度展示、无假死
- [ ] D10. 写 `README.md`：安装、启动、接口说明、已知风险与接口失效时的排查指引

## 校验命令速查

```bash
pnpm install
pnpm -F shared test
pnpm -F server test
pnpm -F web build
pnpm dev            # 起前后端

# 后端冒烟
curl -s -X POST localhost:8787/api/playlist/resolve \
  -H 'content-type: application/json' \
  -d '{"url":"https://c6.y.qq.com/base/fcgi-bin/u?__=5vibCrgOqodB"}'

curl -s localhost:8787/api/playlist/netease/5201445919 | jq '.songs|length'
```

## 回滚点

| 点 | 动作 |
|---|---|
| 阶段 A 后 | shared 独立可测，后续若前端方案变更不影响 |
| 阶段 B 后 | 后端可独立 curl 验证，前端可延后 |
| 阶段 C 后 | 若 UI 风格不达标，仅需重做 `tokens.css` / tailwind config，不动业务逻辑 |

## 审阅门（每个阶段结束）

1. 类型无 `any` 逃逸，`tsc --noEmit` 干净
2. 新代码有对应测试，且测试真实覆盖边界（非 happy-path 凑数）
3. 无硬编码密钥/token；无 console.log 残留（改用 logger）
4. 平台原始响应字段访问处有类型定义或校验，不裸 `as any`
