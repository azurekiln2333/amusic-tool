# 分组导出实施计划

依据：`prd.md`（E1–E7 / EAC1–EAC5）、`design.md`（契约与范围行选择）、`research/export-contract.md`（测试矩阵与所有权）。顺序即依赖顺序；每步写完即可独立运行对应测试。

## Approval Gate

- [x] 用户在看到本轮最终方案后明确同意实现。
- [x] `prd.md` / `design.md` / `implement.md` / `implement.jsonl` / `check.jsonl` 与 `research/export-contract.md` 齐全且无 TBD。
- [x] 父任务 `implement.md` 确认 export 先行、共享文件独占所有权。
- [x] 实施批准与激活已通过，产品实现和集成完成。

## Ordered Checklist

1. **共享类型**
   - [x] `packages/shared/src/types.ts` 新增 `CompareExportScope`、`CompareExportFormat`。
   - [x] `packages/shared/src/index.ts` 导出两类型。
   - [x] `pnpm --filter @music-tool/shared typecheck` 通过。

2. **导出器范围**
   - [x] `apps/server/src/services/exporter.ts`：`compareToRows(result, scope)` 按 design 行表选择；`compareToCsv` / `compareToXlsx` 增加 `scope: CompareExportScope = 'all'`。
   - [x] 保留 BOM、CRLF、公式中和、列结构、交集 A/B 双行、XLSX 工作表名与列宽。

3. **导出器测试**
   - [x] `apps/server/src/services/exporter.test.ts` 追加：四范围 CSV 行数与状态列、默认等于 all、空组仅表头、XLSX 回读行数、公式中和在 scoped 下仍生效。
   - [x] `pnpm --filter @music-tool/server test` 绿。

4. **路由范围**
   - [x] `apps/server/src/routes/compare.ts`：新增 `parseScope(query)`；空串与未知值 400；`parseFormat`/`parseScope` 均在 `runCompare()` 前执行。
   - [x] `buildCompareFilename(a, b, ext, scope)` 按 design 追加后缀，`all` 无后缀。
   - [x] 导出分支把 scope 传给 `compareToCsv` / `compareToXlsx`。

5. **路由测试**
   - [x] `apps/server/src/routes/compare-export.test.ts` 追加：表单 `?scope=onlyA` / `?scope=onlyB`、JSON body + scope、省略 scope、非法 scope 返回 400 且服务 `fetchPlaylist` 调用 0 次、空组 scope 仅表头、`all` 文件名无后缀、`both` 文件名含 `-交集`。
   - [x] `pnpm --filter @music-tool/server test` 绿。

6. **前端 client**
   - [x] `apps/web/src/api/client.ts`：`buildCompareExportUrl(format, scope = 'all')`、`downloadCompareExport(a, b, mode, format, scope = 'all')`；URL 带 `scope`。

7. **CompareView**
   - [x] 事件载荷改为 `{ format, scope }`；三区每卡片新增 CSV / Excel 按钮与空组禁用。
   - [x] 全局工具条只保留一对「导出全部 CSV / 导出全部 Excel」（scope=all），作为唯一全部导出入口。
   - [x] 合并视图只新增一对「导出当前筛选 CSV / 导出当前筛选 Excel」（scope = 当前筛选），不重复渲染第二对全部导出；筛选 0 行时禁用。
   - [x] 三区按钮文案与空状态不遮挡现有虚拟列表高度。

8. **HomeView 透传**
   - [x] `handleCompareExport(payload)` 透传 format+scope，保留歌单缺失时的静默返回。

9. **端到端与质量门**
   - [x] `pnpm typecheck` 通过（web + shared + server）。
   - [x] `pnpm --filter @music-tool/server test` 与 `pnpm test` 通过。
   - [x] `pnpm build` 通过（web 的 `vue-tsc` + Vite 打包、shared 构建、server tsc）。
   - [ ] 浏览器手测：三区各自 CSV/Excel 内容与行数、合并视图切换筛选后导出内容变化、空组按钮禁用、直接请求空组 scope 返回仅表头合法文件、中文文件名落盘正确。
   - [x] 明确记录未安装前端测试框架，前端覆盖以类型检查 + 后端契约测试 + 手测为准。

10. **交接**
    - [x] 通过导出质量门后显式通知音频工作者：共享文件（shared types、CompareView、HomeView、client）已交接，可开始共享/UI 集成。
    - [x] 音频工作者接手共享/UI 前读取最新实现，保留 `export` 事件的 format+scope 字段。

## Validation Commands

```powershell
pnpm --filter @music-tool/shared typecheck
pnpm --filter @music-tool/server test
pnpm typecheck
pnpm test
pnpm build
```

`pnpm test` + `pnpm typecheck` + `pnpm build` 构成最终质量门。

项目当前没有 lint 脚本；不虚构 lint 结果。以上五条命令仅在实现阶段运行，规划期不执行；`pnpm release` 的集成验证由音频/父任务执行，已先完整保留旧 release，再生成并验证新包。

## Review Gates

- 步骤 3、5 各自是独立质量门：测试不绿不进入下一步。
- 步骤 9 是**本子任务**的最终质量门，也是**音频共享/UI 集成**（步骤 10 交接之后）的前置条件；它**不是**音频子任务激活或其**新增后端模块**的前置条件。用户批准后，父任务在各自执行上下文中同时激活两个子任务，音频工作者可**并行**实现新增后端模块与独立测试，仅共享/UI 集成等待导出质量门与显式交接。
- 共享文件在步骤 10 交接完成之前只允许本子任务写入；音频任务在交接前只能写新增后端模块，不碰共享类型、CompareView、HomeView、client、应用组装与配置。

## Rollback Points

- 每个步骤都是可独立回退的提交单元；中途回退不触碰他人文件。
- 回退后 `all` 默认行为与旧 URL 始终可用，无需数据修复或配置调整。

## 2026-10-19 实施验收状态

实施授权已通过，代码与自动化/API验证完成。剩余未勾选项仅表示尚未执行的浏览器人工操作或宿主RSS测量；不能用SSR代替浏览器保存验收。最终结果见音频任务 `research/final-verification.md`（311 tests、typecheck、build、release及源码外真实FLAC附件均通过）。
