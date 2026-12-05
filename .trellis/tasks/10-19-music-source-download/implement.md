# 音源与歌曲下载实施计划

按 `prd.md` 的 R1–R8 / AC1–AC8、`design.md` 的技术基线及父任务分工执行。此清单不是测试通过报告。

## 启动门与并行边界

- [x] 当前方案交用户最终审阅，获得后续明确实施批准。
- [x] PRD、design、implement 和两个有效上下文清单齐全，父子链接正确。
- [x] 主会话为音源执行会话激活本子任务，确认状态 `in_progress` 后再写产品代码；不以导出任务的激活代替本任务激活。
- [x] 导出 Pi 交接前，本任务只改新增后端模块及独立测试；现有 shared、配置、server 组装、client 和前端归导出阶段独占。

## 1. 先验证运行基线（AC1、AC5）

- [x] 建立测试宿主与合成 LX fixture，不先接正式 HTTP 路由。验证初始化、事件、Promise job 调度、response.body/第三参数、对象 body、工具、计时器、取消和释放。
- [ ] 验证 guest 死循环、内存超限、子进程退出、宿主超时和并发预算不会阻塞 Fastify；收集 guest/宿主内存及回收证据。
- [x] 登记原始 16 源路径/版本/哈希，逐源有界初始化；暂停源仅诊断，其他源分别记录兼容性、平台/音质声明、失败原因和时间。
- [x] 探测只在隔离 guest 执行用户原脚本。关键桥接不成立则先修复运行基线，不换成主进程 eval，不声称语法检查证明可用。
- [x] 将真实结果写入本任务 `research/runtime-probe-results.json`，不把规划研究当运行报告。

## 2. 后端新模块并行（AC2、AC5、AC7）

- [x] 新增 sources 清单、进程宿主、LX 桥、resolver 与质量阶梯模块及独立测试；以本地可注入 transport 替代线上服务测试。
- [x] 统一处理 DNS/IPv4/IPv6/重定向与实际建连地址校验、超时、请求/响应大小及并发；覆盖二跳请求与取消。
- [x] 默认按音质档在单档预算与候选额度内尝试，并预留后续降级机会；手动源限制到指定源。验证某源内部降到 MP3 时仍继续其他无损候选。
- [x] requestedQuality 与 detectedFormat 分离；不依据 URL 后缀或请求标签宣称实际无损/24bit。所有候选失败或预算耗尽均有可读结果。
- [x] 新增 token/transfer 服务：有限令牌状态、原子领取、过期、附件名、有限内容检查、背压、大流、字节/时间上限、客户端断开清理。
- [x] 覆盖未知/过期令牌 410、容量上限和重复领取；交接后调整现有请求日志的令牌路径脱敏，不输出签名 URL、请求凭据或 token 原文。
- [x] 新增可注入 music 路由模块及本地 fixture 测试；不在交接前注册到现有 server 或修改现有配置。

## 3. 显式交接与身份接入（AC3、AC4）

- [x] 导出任务质量门通过，主会话确认 shared/CompareView/HomeView/client 等现有文件交接，读取其最新内容并保留 format+scope。
- [x] 在 shared 新增下载类型及可选来源元信息，不改变 Song.id；现有 fixtures/matcher/表格默认行为保持兼容。
- [x] 如真实源需要 QQ 附加 ID，先抓取非脚本真实响应形成最小 fixture，再映射已核实字段。缺失字段按源能力失败处理，不猜测或混用 ID。
- [x] 将完整 typed target 贯通预览、仅 A/B、交集 A/B、merged/status/view 投影；区分曲目身份与 UI 记录键，覆盖重复 ID、同平台 A/B、网易占位歌曲。
- [x] 注册服务、路由、配置及 shutdown 清理；任何单源故障不影响服务启动和原业务。

## 4. 同页下载 UI（AC2、AC4、AC7、AC8）

- [x] 增加独立下载状态与 API client；下载记录快照保存点击时的歌曲/来源/偏好，不随视图切换变更。
- [x] 新增同页下方 DownloadPanel，提供源/音质偏好、解析状态、下载开始、错误和重试。
- [x] 所有对应列表行增加音频按钮，交集/合并配对明确 A 或 B；保持固定行高并同步列数/spacer/空表结构。
- [x] resolve 成功后触发浏览器原生同源附件；不缓冲整首音频为 Blob，不伪称浏览器落盘完成。
- [ ] 验证滚动、切换视图/匹配模式、重复点击、取消和重试时身份与记录正确；CSV/XLSX 导出继续可用。

## 5. 发布与真实下载（AC1、AC2、AC6）

- [x] 更新发布脚本，复制原始源资产、注册表、子进程和 WASM 生产依赖；从模块目录定位资源，保留来源哈希。
- [x] 更新页脚、README、宝塔部署文档及音源开关说明；配置关闭能回收进程且原业务继续可用。
- [x] 使用允许下载的实际测试曲目，对初始化通过的源记录平台/请求音质/检测格式/结果；全部 16 源必须有明确结果，不能只列成功源。
- [ ] 浏览器完成可用源有效音频附件下载；第三方全部不可用时 AC2 未通过，报告真实阻塞，不把 fixture 下载当成真实音源验收。
- [x] 在确认现有 release 目录的保留方式后按项目脚本构建生产包；脱离源码目录启动并验证资源、API 和下载。规划阶段不执行会重建 release 的打包。

## 6. 质量门与集成

- [x] 对新代码运行有意义的针对性 Vitest：桥接差异、隔离退出、质量回退、地址校验、令牌、内容伪装、大流/背压、取消和资源回收。
- [x] 运行 `pnpm test`、`pnpm typecheck`、`pnpm build` 并保存真实结果；仓库无 lint 或前端测试框架，不虚构其结果、不为此新增框架。
- [ ] 手测预览、三区/合并、当前筛选导出与音频按钮并存；检查 A/B 身份、下载记录状态和中文附件名。
- [x] 独立验收 Pi 复查 AC1–AC8 与父任务 PAC1–PAC5，交叉检查导出六种组合、默认 all、SSE 进度及原抓取回归。
- [x] 将逐源结果、未通过项和发布检查记录到本任务研究报告，更新必要规范及进度，再交父任务做最终集成。

## 检查命令与回滚

```powershell
pnpm --filter @music-tool/server test
pnpm test
pnpm typecheck
pnpm build
```

运行时依赖先在可行性门固定兼容版本并锁定，再扩展 UI。离线协议测试、网络 fixture、真实音源和浏览器验收分别记录；不能互相替代。失败时按宿主/桥接、路由/UI、发布资产逐批回退，保留已通过的分组导出和用户原始源文件。不做自动脚本升级、跨平台重匹配或无限重试。

## 2026-10-19 用户追加：范围批量入队（AC9、AC10）

- [x] UI Pi：歌单 A/B、交集、仅 A/B 的导出旁增加范围下载；全部与当前筛选入口一致，空范围禁用，A/B 身份不混用。
- [x] 队列 Pi：一次批量入队、活动去重、完整保留数千条、FIFO 等待传输结束，暂停/继续/取消/重试及虚拟渲染。
- [x] 后端 Pi：shared 状态契约、无副作用状态 GET 和实际取消 DELETE，状态容量/生命周期及路由回归测试。
- [x] Main：真实 store 的确定性大量入队/并发/取消/重试验证，SSR 范围按钮检查，Pi 交叉复核。
- [x] Main：本轮 `pnpm test`、`pnpm typecheck`、`pnpm build`、release 和运行服务状态 API 复核；更新 README、规范及本轮验收报告。324 tests / 12 queue scenarios / 开发及源码外生产真实 FLAC 状态链通过，见 `research/bulk-final-verification.md`。

## 2026-10-19 用户追加：封面与歌词（AC11、AC12）

- [x] 后端 Pi：原平台精确资源获取、有界内容校验、共享附件票据与状态取消；离线测试及真实样本。
- [x] 队列 Pi：内容选择快照、类别记录键、多资源入队与失败隔离、单首按钮联动、请求 kind 透传。
- [x] UI Pi：下载内容选择、记录类别及资源格式、非音频音质隐藏、批量反馈单位。
- [x] Main：shared/server 接线；实际 store 与 SSR 范围检查、全量测试/类型/发布、开发与源码外真实资源附件验收，更新规范和文档。351 tests、16 queue scenarios、5 API+store清理场景、SSR与双环境四资源HTTP通过；见 `research/assets-final-verification.md`。浏览器点击/保存保留单独验收。

## 2026-10-19 实施验收状态

## 2026-10-19 用户追加：进度、筛选、列表恢复与批量解析（AC13–AC16）

- [x] 后端Pi：shared传输字节契约、真实音频/资源计数和生命周期测试，不扩大实际解析并发上限。
- [x] 队列Pi：真实进度快照、1/5/10预解析窗口、最多2解析/1附件、全局同曲同资源去重、列表JSON校验/导入导出和恢复。
- [x] UIPi：总/文件进度条、绿成功红失败、状态筛选、文件导入导出、批量解析选择与按钮联动。
- [x] Main：三层接线、针对性真实store/SSR/HTTP验证、Pi交叉复核、全量质量门、源码外发布检查及文档同步。364 tests、11个新增边界组、6个独立真实API/Pinia集成组、16旧队列场景、5 API清理场景、SSR、typecheck与release均通过；双环境真实附件进度通过，见 `research/queue-v2-final-verification.md`。

上述AC13–AC16代码与自动化/API验证完成，历史结果见 `research/queue-v2-final-verification.md`（364 tests、typecheck、release与双环境真实附件进度通过）。剩余浏览器人工操作或宿主RSS测量仍单独保留；不能用SSR代替浏览器保存验收。当前并发结果见 `research/concurrency-final-verification.md`；早期音频、封面歌词报告保留为历史证据。

## 2026-10-19 用户追加：提高实际解析并发（AC17）

- [x] 后端Pi：shared统一常量、route/assets10路准入、独占guest租约池解除全局/同源串行，保留deadline/取消/容量与资源回收；冷启动取消generation立即重试已修复并独立复测关闭。
- [x] 队列Pi：并发1/2/5/10默认5，实际按选择准入、降低不打断活动项，保持FIFO附件与多token清理；新增真实并发/切换harness，Main实际运行通过。
- [x] UIPi：单一“同时解析”控制、复用shared选项、默认5与文案验证、跨层只读复核通过；Main修正文档中的普通单首按钮重下表述。
- [x] Main：旧顺序harness显式1路、新实际峰值集成与真实QuickJS进程/HTTP10路验证、Pi交叉复核、373全量测试、typecheck、release及双环境真实附件/生产包通过；见 `research/concurrency-final-verification.md`。

## 2026-10-19 用户追加：失败自动与手动重试（AC18）

- [x] 队列Pi：有界2/5秒自动2次、错误分类、清理确认、暂停/取消/销毁与手动重试并继续；Main实际执行10组基础与7组边界真实API/Pinia回归通过。
- [x] UIPi：自动策略说明、逐条等待时间与重试次数、最终错误与单条/批量重试并继续入口；固定虚拟行、retry-ui和加强SSR通过。
- [x] 后端Pi：只读交叉检查错误边界、终态/cleanup/429处理及新旧回归；RATE_LIMITED白名单与暂停缺陷经独立2场景12断言复测关闭。
- [x] Main：契约接线、17组新重试与既有队列回归、当前373全量测试、typecheck与release、源码外新bundle/16源哈希验收通过；文档spec和最终证据见 research/retry-final-verification.md。浏览器保存仍单独验收。

## 2026-10-19 用户追加：并发速度、刷新保留、音质及链接（AC19–AC22）

- [x] 后端Pi：shared下载并发常量、默认五流/注入边界与取消隔离字节回归，定位速度瓶颈；成功源优先的quota1回退/失效缓存缺陷已修并独立复测关闭。
- [x] 队列Pi：独立并发/ready即下载、自恢复/原子音质列表v2兼容v1、自动/手动ready下载与完整清理重试门及harness；Main实际执行7组恢复/并发、6组多transfer边界及1组阻塞保存revision竞态通过。
- [x] UIPi：并发/自动下载/保存状态、解析状态/安全有效链接与质量展示及13列CSV入口，固定行与SSR；两份新UI/CSV及旧SSR回归通过。
- [x] Main：独立实际多路/恢复/跨层复核、旧harness合法适配；385全量测试、typecheck、最终release、源码外新bundle/16源哈希及双环境真实资源HTTP通过。见research/parallel-persistence-final-verification.md；浏览器刷新/多文件权限/保存仍单独验收。

## 2026-10-19 用户反馈：超时不停整队、音源吞吐、三组筛选及20路（AC23–AC26）

- [x] 队列Pi：单首失败隔离、原票据有限状态重查/独立观测门、清理后继续及阶段文案；Main实际11组和20并发3组通过。
- [x] 后端Pi：日志证据、成功源与30秒冷却、5秒候选切换及无损/取消边界；96 focused与Main独立5组复核通过。
- [x] UIPi：三组数量、行状态、固定虚拟行、观测延迟及独立13组队列复核；UI/SSR/typecheck通过。
- [x] Main：391全量、root typecheck/release、旧回归、源码外当前bundle/16源哈希与双环境真实资源HTTP通过；见research/timeout-throughput-final-verification.md。
- [x] 三Pi/Main：shared和后端20容量、真实store/QuickJS/HTTP/附件20路与21边界、降并发/取消隔离及小注入；运行实例日志已验证区分status且无token泄露。

## 2026-10-20 UI文案简化与MD3圆角（AC27–AC28）

- [x] p2：下载区静态/重复说明与成功长提示清理，保留必要动态状态与操作。
- [x] p6：首页、链接及歌单文案清理，保留字段和范围动作；最终独立静态UI交叉检查与两处CompareView分段shape修补完成。
- [x] p3：统一MD3形状token及共享组件角色映射，移除2px全局强制和过时注释。
- [x] Main：实际开发/生产CSS共34断言、五套既有UI/handler/CSV回归、最终root typecheck/release通过；文档与记录同步。浏览器surface清单为空，视觉截图未执行，保持单独验收；见research/ui-cleanup-final-verification.md。
