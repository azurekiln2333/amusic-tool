# 比对导出分组范围契约（research）

本文件锁定「按分组导出 CSV / XLSX」的端到端契约，是 design.md 与 implement.md 的事实依据。
所有 file:line 均对应规划时仓库实际状态。

## 1. 现状证据

### 前端

| 位置 | 现状 |
| --- | --- |
| `apps/web/src/components/CompareView.vue:29` | `emit('export', format: 'csv' \| 'xlsx')` —— 事件只带格式，三区各卡片没有导出入口 |
| `apps/web/src/components/CompareView.vue:~40` | `type StatusFilter = 'all' \| 'both' \| 'onlyA' \| 'onlyB'` 已存在，但仅用于合并表格本地筛选（`mergedRows`），未进入下载链路 |
| `apps/web/src/components/CompareView.vue:~200` | 工具条只有一对「导出 CSV / 导出 Excel」，语义是全部导出 |
| `apps/web/src/views/HomeView.vue:81` | `handleCompareExport(format)` 只透传格式 |
| `apps/web/src/api/client.ts:205` | `downloadCompareExport(a, b, mode, format)` 组装隐藏表单 POST |
| `apps/web/src/api/client.ts:~197` | `buildCompareExportUrl(format)` → `/api/compare/export?format=<fmt>` |

### 后端

| 位置 | 现状 |
| --- | --- |
| `apps/server/src/routes/compare.ts:~154` | `parseFormat(request.query)` 只解析 `format` |
| `apps/server/src/routes/compare.ts:~141` | `buildCompareFilename(a, b, ext)` → `比对-<A>-vs-<B>.<ext>` |
| `apps/server/src/routes/compare.ts:~180` | 顺序：`parseRefs` → `parseFormat` → `runCompare`（校验在取歌单之前，位置正确） |
| `apps/server/src/services/exporter.ts:~113` | `compareToRows(result)` 无条件拼 `both`(A/B 双行) + `onlyA` + `onlyB` |
| `apps/server/src/services/exporter.ts:~176/:190` | `compareToCsv(result)` / `compareToXlsx(result)` 不接范围参数 |

### 既有保护（必须保留）

- `exporter.ts` `UTF8_BOM = '\uFEFF'`；`renderCsv` 恒定前置 BOM，CRLF 行尾。
- `neutralizeFormula`：`^[=+\-@\t\r]` 前置单引号；`escapeCsvCell` 转义后再包裹。
- `COMPARE_HEADERS` = `状态,来源,序号,曲名,歌手,专辑,时长,时长(格式化),平台,歌曲ID`（10 列）。
- 交集固定 A/B 两行，`compareRow('交集','A'|'B', song)`。
- `buildContentDisposition`：ASCII 回退名 + RFC 5987 `filename*=UTF-8''`。
- `server.ts:74` 已注册 `@fastify/formbody`（`bodyLimit: 262_144`）；`parseCompareBody` 兼容 `payload` JSON 字符串。
- 前端用隐藏 `<form method="POST" target="_blank">`，保留浏览器原生下载与后端文件名。

## 2. 推荐契约

### 2.1 共享类型（`packages/shared/src/types.ts` + `index.ts`）

```ts
/** 比对结果导出的分组范围；all = 三组完整导出（历史默认） */
export type CompareExportScope = 'all' | 'both' | 'onlyA' | 'onlyB';
/** 导出格式 */
export type CompareExportFormat = 'csv' | 'xlsx';
```

放入 shared（而不是前后端各写一份）的理由：范围与格式会同时出现在前端事件、URL 查询串、后端查询解析和导出器入参四处；shared 已是唯一跨端契约所有者（现有 `CompareResult` / `MatchMode` 同源）。

### 2.2 传输

- 作用位置：**查询串**，与既有 `format` 同级。
  `POST /api/compare/export?format=<csv|xlsx>&scope=<all|both|onlyA|onlyB>`
- 请求体契约**不变**：仍为 `payload` JSON 字符串的 `{ a, b, mode }`（表单路径）或裸 JSON 对象（JSON 路径）。范围不进 body，避免改动 `parseCompareBody` 与既有测试。
- 省略 `scope` → 语义等价 `all`（向后兼容旧 URL 与旧测试）。
- 校验位置：`parseScope(request.query)` 必须与 `parseFormat` 一起在 `runCompare()` **之前**执行，非法值 → `badRequest(...)`（HTTP 400 / `BAD_REQUEST`），且不会触发任何适配器或歌单服务调用。
- 非法值示例：`scope=zzz`、`scope=`（空串按非法处理，与 `parseFormat` 一致的空值策略区别见下）。

空串策略：`parseFormat` 把 `undefined` 当 `csv`，其他非法值抛错。`parseScope` 只把 `undefined` 当 `all`；空串 `''` 视为非法并 400（明确优于静默回退，避免前端拼串 bug 被掩盖）。

### 2.3 导出器签名

```ts
compareToCsv(result: CompareResult, scope: CompareExportScope = 'all'): string
compareToXlsx(result: CompareResult, scope: CompareExportScope = 'all'): Promise<Buffer>
```

- 默认参数保持 `all`，现有调用点与现有测试零改动即通过。
- 内部由 `compareToRows(result, scope)` 按范围选择行：
  - `all`：`both`(A/B 双行) → `onlyA` → `onlyB`（顺序与现状完全一致）
  - `both`：仅交集，`2 * both.length` 行
  - `onlyA`：仅 `onlyA`
  - `onlyB`：仅 `onlyB`
- 表头恒为 `COMPARE_HEADERS`（10 列），因此空分组输出**仅表头**的合法表，绝不回退成全部数据。
- XLSX 工作表名保持 `比对结果`；CSV BOM、CRLF、公式中和、列宽估算全部沿用既有实现，不做分支。

行数期望（EAC1）：数据行数 `all = 2*both + onlyA + onlyB`、`both = 2*both`、`onlyA = onlyA`、`onlyB = onlyB`（`+1` 表头行）。

### 2.4 文件名

`buildCompareFilename(a, b, extension, scope)`：

| scope | 文件名 |
| --- | --- |
| `all` | `比对-<A>-vs-<B>.<ext>`（**逐字节向后兼容**，不含 scope 后缀） |
| `both` | `比对-<A>-vs-<B>-交集.<ext>` |
| `onlyA` | `比对-<A>-vs-<B>-仅A.<ext>` |
| `onlyB` | `比对-<A>-vs-<B>-仅B.<ext>` |

后缀在 sanitize 之后追加，仍经 `buildContentDisposition` 输出中文 RFC 5987 名。

### 2.5 前端事件

```ts
(e: 'export', payload: { format: CompareExportFormat; scope: CompareExportScope }): void
```

用对象载荷而不是第二个位置参数：
1. 父任务设计明确禁止「缺少判别的单一字符串事件」；
2. 音频兄弟任务会在同一组件上加 `download` 事件，对象载荷让两个事件的参数互不串味；
3. 后续若加第三个维度（如排序）不需要再改签名。

`CompareView` 内部：

- **三区视图**：每个 `UiCard` header 的 `#actions` 放 CSV / Excel 两个按钮，分别 emit `{format, scope:'both' | 'onlyA' | 'onlyB'}`。计数为 0 时按钮 `disabled` 并给出行内空状态提示（复用现有 `empty-text` 语义）。
- **合并视图**：状态筛选条旁**新增一对**「导出当前筛选 CSV / 导出当前筛选 Excel」（scope = 当前 `statusFilter`）。这是合并视图唯一新增的按钮对，不再重复渲染全部导出对；筛选结果为 0 时该对禁用。
- **全局工具条**：只保留**原有那一对**「导出 CSV / 导出 Excel」，文案改为「导出全部 CSV / 导出全部 Excel」（scope 固定 `all`），是三区与合并视图共同可见的**唯一**全部导出入口（E2）。因此页面上不存在两对语义重复的全部导出按钮。

`HomeView`：`handleCompareExport(payload)` 透传 `payload.format` 与 `payload.scope`。

`api/client.ts`：

```ts
buildCompareExportUrl(format: CompareExportFormat, scope: CompareExportScope = 'all'): string
downloadCompareExport(a, b, mode, format: CompareExportFormat, scope: CompareExportScope = 'all'): void
```

默认值 `'all'` 使旧调用签名仍合法；URL 始终显式带上 `scope`，便于排障与日志可读。

### 2.6 空分组策略

- UI：`result.stats.<bucket> === 0` → 该组按钮 `disabled`，并显示「该组为空，无内容可导出」类文案；不弹窗、不静默改下载其他组。
- 直接请求：`?scope=onlyA` 且 `onlyA` 为空 → 200 + 仅表头的合法 CSV/XLSX，文件名带 `-仅A`。**不得**回退 `all`。

## 3. 受影响文件清单

| 文件 | 改动 |
| --- | --- |
| `packages/shared/src/types.ts` | 新增 `CompareExportScope` / `CompareExportFormat` |
| `packages/shared/src/index.ts` | 导出上述两个类型 |
| `apps/server/src/services/exporter.ts` | `compareToRows` 接 scope；`compareToCsv` / `compareToXlsx` 接 scope 默认 `all` |
| `apps/server/src/routes/compare.ts` | 新增 `parseScope`；`buildCompareFilename` 接 scope；按 scope 调导出器 |
| `apps/web/src/api/client.ts` | `buildCompareExportUrl` / `downloadCompareExport` 接 format+scope |
| `apps/web/src/components/CompareView.vue` | 事件载荷改对象；三区与合并视图导出入口；空组禁用 |
| `apps/web/src/views/HomeView.vue` | 透传 format+scope |
| `apps/server/src/services/exporter.test.ts` | 追加 scope 行数 / 空组 / 默认 / BOM 回归 |
| `apps/server/src/routes/compare-export.test.ts` | 追加 scope 的表单与 JSON 路径、默认、非法、空组、文件名 |
| `packages/shared/src/__tests__/`（可选） | 若加运行期范围常量则补测试；纯类型无需新增用例 |

不改：`parseCompareBody`、`server.ts` 组装、`playlist.ts` 单歌单导出、`matcher.ts`、适配器。

## 4. 测试矩阵

后端可测（有 vitest）：

| 用例 | 断言 |
| --- | --- |
| `compareToCsv(r,'both')` | BOM 开头；表头 10 列；行数 `1+2*both`；无 `仅A有` / `仅B有` |
| `compareToCsv(r,'onlyA')` | 行数 `1+onlyA`；每行 `仅A有,A,`；不出现 `交集` |
| `compareToCsv(r,'onlyB')` | 行数 `1+onlyB`；每行 `仅B有,B,` |
| `compareToCsv(r)` 与 `(r,'all')` | 输出完全相等（默认兼容） |
| 空组 CSV | 仅 1 行表头；不含其他组曲名 |
| `compareToXlsx(r,'onlyA')` | exceljs 回读：`rowCount === 1+onlyA`；其他组曲名不存在 |
| `compareToXlsx(r,'both')` | `rowCount === 1+2*both`；A/B 来源交替 |
| 公式中和 | scoped 导出下 `=cmd` 曲名仍被前置单引号 |
| 路由表单 `?format=csv&scope=onlyA` | 200；`text/csv`；body 含 `仅A有`，不含 `交集` |
| 路由表单 `?format=xlsx&scope=onlyB` | 200；`spreadsheetml`；`PK` 魔数 |
| 路由省略 scope | 200；三组标签齐全 |
| 路由 `?scope=zzz` | 400 `BAD_REQUEST`；服务 `fetchPlaylist` 调用次数 0 |
| 路由 `?scope=` 空串 | 400 |
| 路由 JSON body + scope | 200 且范围生效 |
| 空组 `?scope=onlyA` | 200；仅表头；`Content-Disposition` 含 `-仅A` |
| 文件名 `scope=all` | `filename*=...` 解码后等于 `比对-<A>-vs-<B>.<ext>`，无后缀 |

前端不装测试框架（仓库无 web 测试运行器，不为此新增依赖）：以 `pnpm typecheck` + 后端契约测试 + 浏览器手测（三区按钮、合并视图筛选导出、空组禁用、实际落盘文件名）覆盖。最终质量门为 `pnpm test` + `pnpm typecheck` + `pnpm build`；`pnpm build` 能捕获类型检查单独跑不到的构建期问题（`vue-tsc` + Vite 打包）。

## 5. 落地顺序与文件所有权

父任务 `implement.md` 已规定 export 先行。具体交接：

1. 激活本子任务，由 export 工作者独占写入以下共享文件：`packages/shared/src/types.ts`、`packages/shared/src/index.ts`、`apps/web/src/components/CompareView.vue`、`apps/web/src/views/HomeView.vue`、`apps/web/src/api/client.ts`、`apps/server/src/routes/compare.ts`、`apps/server/src/services/exporter.ts` 及两个测试文件。
2. 在此期间音频工作者只写**新增**后端模块与独立测试，不碰上述文件。
3. 本子任务质量门通过后显式交接；音频任务再改 CompareView / HomeView / client / shared types，必须读取最新实现而非规划快照，并保留 `export` 事件的 format+scope 字段。

## 6. 风险与回滚

- 风险：把 scope 塞进 body 会改动 `parseCompareBody` 与既有表单测试 → 已选择 query。
- 风险：交集在 `both` 范围下必须仍为 A/B 两行，否则破坏 R3.4 对照 → 由 `exporter.test.ts` 行数与来源列断言锁定。
- 风险：空组回退 `all` 会静默泄露他组数据 → 路由与导出器双向测试。
- 回滚：删除 `scope` 查询参数即回到原全部导出行为，无数据迁移、无配置开关、无持久化影响。
