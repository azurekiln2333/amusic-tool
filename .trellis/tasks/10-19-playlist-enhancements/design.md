# 集成设计

## Boundaries

- 父任务拥有目标、子任务映射、文件分工与最终集成验收，不作为日常实现目标。
- `10-19-compare-group-export` 拥有表格范围协议及其前后端贯通。
- `10-19-music-source-download` 拥有音源目录、隔离兼容层、解析/音频传输及同页下载区域。
- 音源原始文件保持服务器资源身份，不进入 Vite 静态资源或浏览器执行环境。

## Shared Interfaces

- 表格导出事件携带明确的 format + scope；歌曲下载事件携带 platform + song identity + side。不能复用一个缺少判别的字符串事件来兼容两种下载。
- CompareView 与 HomeView 是两个子任务共同影响的集成点；CSV/XLSX 范围与歌曲来源是不同字段，分别建模。
- Shared types 保持原 Song.id 含义和 matcher 行为；新增音频元信息必须可选，并兼容已有 fixtures。
- 默认音频策略为无损优先和同平台精确曲目；CSV/XLSX 交集仍保留 A/B 两行。配对不意味着两个版本可在下载时互换。

## UX

主流程仍为输入歌单、预览、比对。每首歌的动作位显示音频下载入口，页面下方新增 DownloadPanel，集中呈现偏好和下载记录。记录显示解析/排队、浏览器已接管、失败与重试；不得伪称浏览器已完成落盘。

三区标题提供各组 CSV / Excel；工具条明确标注全部导出；合并表格提供当前筛选导出。完整表格导出与逐首音频入口的文案和事件保持清楚。

## Implementation Ownership

规划阶段已在 Herdr 的 music_tool 工作区右侧安排三个 Pi，工作目录均为本仓库：

| Worker | Ownership now | Implementation role after approval |
| --- | --- | --- |
| music-export-plan | 导出子任务 PRD、设计、实施计划、上下文及契约研究 | 优先完成 export 子任务的 shared/front/server/exporter/test 文件 |
| music-runtime-plan | 音源技术评审（最新交接后只写 runtime-design-review.md） | 可同时实现新增音源后端模块；共享文件须等 export 阶段交接 |
| music-acceptance-plan | 规划矩阵已交主会话补齐，待批准后进行独立验收 | 设计/实现检查，验证两项能力组合后的行为与回归证据 |
| Main | 父任务规划及音源子任务设计/实施计划/上下文收尾，集成与质量决策 | 审阅子任务，协调文件所有权，激活当前执行子任务，收集检查证据及最终审阅 |

禁止两个工作者同时修改 `packages/shared/src/types.ts`、`apps/web/src/components/CompareView.vue`、`apps/web/src/views/HomeView.vue`、`apps/web/src/api/client.ts` 或 `apps/server/src/server.ts`。具体交接见实施计划。

## Compatibility and Rollback

两个子任务分别保持现有 API 默认语义并使用独立模块。关闭音源启用配置应仅关闭音频能力，歌单/比对/表格照常工作。移除 scope 参数仍得到原有全部导出。暂停源或单源异常不应影响服务启动。

## Validation

先分别验证子任务验收，再在同一页面/发布包验证交集 A/B、当前筛选与音频动作并存。最终运行现有测试、类型检查和构建；下载流还需本地 HTTP 音频 fixture 与浏览器实际附件下载验证。运行生产打包前明确其会重建 release 目录，不以打包作为规划期探测手段。

音源 Pi 的独立评审已回收并完成方案对齐：源 HTTP 在可信父进程，实际连接到已校验地址，未知/过期令牌 410，现有 request.url 日志的令牌路径需脱敏。相应实施检查已写入音源子任务；实际运行证据留待实施，不能把规划复核标记成下载验收通过。
