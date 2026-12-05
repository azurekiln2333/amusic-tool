# 分组导出技术设计

依据：`research/export-contract.md`（现状证据、契约、测试矩阵、所有权）。本文只写实现者需要的边界与契约，不重复证据。

## Boundaries

- **shared**（`packages/shared/src/types.ts`）是范围与格式的唯一类型所有者。新增 `CompareExportScope = 'all' | 'both' | 'onlyA' | 'onlyB'`、`CompareExportFormat = 'csv' | 'xlsx'`，由 `index.ts` 导出。
- **后端路由**（`apps/server/src/routes/compare.ts`）是查询串校验所有者：`parseFormat` 与新增 `parseScope` 都在 `runCompare()` 之前执行，非法值在触发任何适配器/歌单服务之前返回 400 `BAD_REQUEST`。
- **导出器**（`apps/server/src/services/exporter.ts`）是行选择所有者：`compareToRows(result, scope)` 决定输出哪些组，路由不做行过滤。
- **前端 api/client** 是 URL 构造所有者：`buildCompareExportUrl(format, scope)` 与 `downloadCompareExport(..., format, scope)`，默认 `'all'`。
- **CompareView** 是范围决策所有者：它知道三区各自对应哪个范围、合并视图当前筛选值，事件携带 `{ format, scope }`。
- **HomeView** 只透传，不做范围推断。

## Contract

```
CompareView --{format, scope}--> HomeView --(format, scope)--> client
        --POST /api/compare/export?format=&scope= (body: payload{a,b,mode})--> route
        --parseScope/parseFormat (before runCompare)--> exporter(scope)--> CSV|XLSX 附件
```

| 层 | 输入 | 输出 / 失败 |
| --- | --- | --- |
| CompareView | 用户点击 | 对象事件 `{format: CompareExportFormat, scope: CompareExportScope}` |
| HomeView | 事件载荷 | 调 `downloadCompareExport(a, b, mode, format, scope)`；歌单缺失时静默返回 |
| client | format+scope | `/api/compare/export?format=<f>&scope=<s>` |
| route | query `format?`、`scope?` | `format` 默认 `csv`；`scope` 默认 `all`；非法 → 400 |
| exporter | `CompareResult` + scope | 带 BOM 的 CSV 字符串 / xlsx Buffer |

`undefined` scope = `all`。空串 `''` 视为非法 400（不静默回退）。

## Row Selection

`COMPARE_HEADERS` 恒定 10 列：`状态,来源,序号,曲名,歌手,专辑,时长,时长(格式化),平台,歌曲ID`。

| scope | 行 |
| --- | --- |
| `all` | 交集 `2*both` 行 → 仅A `onlyA` 行 → 仅B `onlyB` 行（顺序沿用现状） |
| `both` | 交集 `2*both` 行（A、B 各一行，来源列区分） |
| `onlyA` | `onlyA` 行，状态 `仅A有`，来源 `A` |
| `onlyB` | `onlyB` 行，状态 `仅B有`，来源 `B` |

空范围 → 只有表头。CSV 仍以 `\uFEFF` 开头、CRLF 行尾、公式中和；XLSX 工作表名 `比对结果`、首行加粗、列宽估算沿用 `fillWorksheet`。导出器签名默认参数 `'all'`，现有调用点与现有测试无需修改。

## Filename

`buildCompareFilename(a, b, extension, scope)`，在 sanitize 之后追加：
`all` → 无后缀（逐字节兼容）；`both` → `-交集`；`onlyA` → `-仅A`；`onlyB` → `-仅B`。
仍经 `buildContentDisposition`，中文走 RFC 5987 `filename*=`，ASCII 回退名同步替换。

## UI

三区视图每个卡片需要 `#actions` 插槽（`UiCard` 已有该插槽，合并表格在用）：两个小按钮「CSV」「Excel」，scope 固定为该组。`stats.<bucket> === 0` 时按钮 `disabled` 并显示该组为空提示。

导出按钮的总数是**一个全局「导出全部」按钮对 + 合并视图一对「导出当前筛选」**，不出现第二对全部导出：

- **全局工具条**：只保留**一对**「导出全部 CSV / 导出全部 Excel」（scope 固定 `all`），在三区与合并视图下都可见，是唯一的全部导出入口。
- **合并视图**：在状态筛选条旁**新增一对**「导出当前筛选 CSV / 导出当前筛选 Excel」（scope = 当前 `statusFilter`）。这是合并视图新增的唯一按钮对，**不再重复渲染全部导出对**；筛选结果为 0 行时该对禁用。
- 当 `statusFilter === 'all'` 时，「导出当前筛选」与全局全部导出内容一致，但文案与位置保持区分，避免误导。

事件签名使用对象载荷，理由见契约文件：与音频任务后续加入的 `download` 事件共存时不发生位置参数串味。

## Compatibility and Rollback

- 旧 URL（无 `scope`）与旧调用签名保持可用；`all` 范围的文件名与内容不变。
- 无持久化、无配置开关、无数据库迁移。
- 回滚 = 移除 `scope` 查询参数与前端入口，行为回到当前全部导出；不需要数据修复。

## Validation Strategy

- 后端有 vitest：导出器与路由两个测试文件覆盖行数、表头、空组、默认、非法、表单与 JSON 路径、文件名后缀。
- 前端无测试运行器且禁止为此安装框架：以 `pnpm typecheck`、后端契约测试与浏览器手测覆盖（三区按钮、筛选切换、空组禁用、实际落盘文件名）。
- 最终质量门为 `pnpm test` + `pnpm typecheck` + `pnpm build` 三件套；`pnpm build` 覆盖 `vue-tsc` 与打包，能捕获类型检查单独跑不到的构建期问题。规划阶段不执行这三条命令。
- 共享文件在音频任务接手前由本子任务独占，避免并发覆盖。
