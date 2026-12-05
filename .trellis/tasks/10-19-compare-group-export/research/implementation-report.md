# 分组导出实现与最终独立回归报告

复核时间：2026-10-19 16:25；分支 `feat/music-download-group-export`。此报告替代早期实现交接快照；不改产品代码，不提交，不覆盖其他工作者。

## 当前结论

**分组导出回归通过。** 音频 UI 接入后，format + scope 的组件事件、HomeView 透传、原生表单客户端和后端导出链路均保留。

早期报告中的 shared download 未导出、音频错误码缺失和 server/web 类型错误已不再成立：本轮根目录 `pnpm typecheck` 的 shared/server/web **全部通过**。不得继续将早期施工中错误当作当前阻断。

## 实际执行

```powershell
pnpm --filter @music-tool/server exec vitest run src/services/exporter.test.ts src/services/exporter-security.test.ts src/routes/compare-export.test.ts
# 3 files / 51 tests passed：exporter 27，security 7，compare-export 17

pnpm typecheck
# shared tsc、server tsc、web vue-tsc 全部通过
```

本轮未运行全量测试或发布打包；由 Main 集成后统一执行。未声称完成浏览器真实点击或文件保存检查。

## 契约复核

| 范围 | CSV | XLSX | 内容约束 |
| --- | --- | --- | --- |
| both | 通过 | 回读通过 | 每对 A/B 两行，来源 A/B 保留 |
| onlyA | 通过 | 回读通过 | 只有仅A数据，不混入交集/仅B |
| onlyB | 通过 | 回读通过 | 只有仅B数据，不混入交集/仅A |
| all / omitted | 默认兼容通过 | 行数通过 | 三组原顺序；默认 all |

- 空独有组：只含表头，不混入交集。
- 空交集但独有组非空：CSV/XLSX 都只含表头，不泄漏独有数据。
- 列结构恒定十列；交集 A/B 双行、中文、CSV BOM/CRLF、公式中和仍由既有路径处理，security 7 例通过。
- 表单 `payload` 与 JSON 两条 API 路径通过；scope 走 query；非法/空串 scope 返回 400，抓取实现调用零次。
- 附件名 all/省略 scope 无新后缀；both/onlyA/onlyB 分别为 -交集/-仅A/-仅B，UTF-8 filename* 保留。

## 音频 UI 共存后的源码链路复核

当前 `CompareView.vue`：
- 全局工具条仅一对导出全部：`emitExport('csv'|'xlsx','all')`。
- 三区共六按钮，分别绑定 both / onlyA / onlyB；对应 stats 为零时 disabled。
- 合并视图仅新增一对当前筛选按钮：`emitExport('csv'|'xlsx',statusFilter)`；mergedRows 零行时 disabled。
- 音频行按钮使用独立 SongDownloadButton/store，未替换或复用 export 事件。

`HomeView.vue` 的 handleCompareExport 仍同时传 payload.format 与 payload.scope；`api/client.ts` 仍构造 `?format=&scope=`，downloadCompareExport 保留隐藏表单 POST `{a,b,mode}`，未改为音频下载路径或 Blob。

Main 已确认 B 侧标题/歌手修复、SSR 和类型检查通过。本报告不把旧的 B 展示问题列为当前缺陷。

## 文件交接与剩余检查

原 export 实现现有 shared/frontend 文件已交接，当前仅做独立验收，不再拥有独占写锁。未发现新的导出产品缺陷。

runtime 的硬预算、强制退出清理、guest HTTP 限制另见音频子任务 `research/runtime-final-review.md`；其未关闭事项不应与本分组导出回归结果混淆。真实音频完整下载、发布目录保留和生产启动由 Main 验收。
