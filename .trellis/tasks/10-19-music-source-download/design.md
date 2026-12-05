# 多音源与歌曲下载设计

需求以 `prd.md` 的 R1–R8 / AC1–AC8 为准；逐源证据和现有代码锚点分别见 `research/source-inventory.md`、`research/integration-surfaces.md`。本设计已获实施授权并完成实现；当前验证与第三方采样结果见 `research/final-verification.md`。

## 边界与所有权

| 边界 | 负责内容 |
| --- | --- |
| `packages/shared/src/download.ts`（新增）及可选 Song 元信息 | 下载目标、来源、音质、目录和解析结果的共享类型；保留 Song.id 原语义 |
| `apps/server/src/sources/**`（新增） | 16 源清单、进程宿主、QuickJS/LX 桥、能力发现、质量与换源策略 |
| `apps/server/src/services/audio-download.ts`（新增） | 短期令牌、上游响应检查、有界流式附件、连接取消 |
| `apps/server/src/routes/music.ts`（新增） | catalog / resolve / download 的输入校验与统一错误映射 |
| `apps/server/src/server.ts`、`config.ts` | 依赖注入、启动/关闭生命周期、有限资源配置 |
| 前端下载状态模块、DownloadPanel 和行按钮 | 偏好、解析状态、下载开始、失败及重试，状态独立于虚拟行 |
| 发布脚本与部署文档 | 服务端脚本资源和 WASM/运行依赖可定位，不依赖启动 cwd |

导出 Pi 先拥有现有共享文件。用户批准且两个子任务分别激活后，音源 Pi 可并行写新增后端模块；shared、现有 UI/client、配置和组装须等待明确交接，详见父任务 `implement.md`。不修改 matcher 规则，不增加歌单平台、搜索、播放器或批量打包。

## 歌曲身份

- 下载目标包含 `platform`、`songId`、原始 `Song` 的展示信息及可选已核实的来源元信息。UI 另保留 side、playlistId 和原行 index，用于 A/B、重复曲目和记录定位；这些字段不改变平台内歌曲身份。
- QQ id 仍是 songmid，网易仍是数字 ID 字符串。QQ 数字 songid、mediaMid 等只能从已验证的适配器响应映射为可选字段，不猜测或拿 songmid 代替。缺少源所需字段时，对该候选报告不支持并继续其他候选。
- HomeView 提供 A/B 的真实平台，不根据左右位置猜测。MergedRow、StatusRow、ViewRow 贯通完整的 typed target；配对行保留独立的 A、B 两个入口。
- 占位歌曲通过 missing/可用性元信息识别。保留有精确 ID 时可尝试精确解析，显示信息不全状态；不按占位标题搜索或跨平台换版本。
- 平台歌曲键与 UI 记录键分离：前者用于解析去重，后者包含 side/index/请求序号，防止重复歌曲或重试记录互相覆盖。

## 16 源注册、隔离与可行性门

清单采用稳定 ID，保存原始相对路径、头部名称/版本、SHA-256、默认启用状态。原文件和注解不改写。15 个普通源及 1 个暂停源全部登记；暂停源默认不加入自动候选。

目录响应区分 `uninitialized`、`initializing`、`ready`、`paused`、`unsupported`、`error`；同时记录声明能力、最近检查时间与可公开的失败原因。`ready` 只表示初始化兼容，单曲解析与有效下载需独立证据，不展示为所有歌曲都可用。

基线采用 **Node 子进程内 QuickJS/WASM**。源代码只在 guest 中运行，不直接 import/eval 到 Fastify 或 Node 宿主；不暴露 require、process、文件系统和任意模块加载。普通 Node vm 或 worker thread 不是本设计的代码隔离边界。

第一步先做有界探测：离线 LX 协议 fixture 验证桥接、CPU 中断、内存和子进程终止，然后逐一初始化所有 16 个文件；暂停源仅在显式诊断模式中探测，状态仍保留暂停。若可读源所需关键桥接不成立，停止把该运行时接入正式下载，修复探测后再继续；不能用主进程执行作为兜底。browser/DOM 依赖包装不支持时如实报告。

LX 桥按已审计需求实现：

- `EVENT_NAMES.inited/request/updateAlert`、on/send 与 musicUrl 的 Promise 结算，验证 sources/actions/qualitys；兼容源 14 未显式提供 status 的旧初始化形态。
- request 支持 method、headers、对象/JSON/字符串/二进制 body、超时、follow_max 和取消；回调同时提供 response.body 与第三个 body 参数，遵守解析后的内容类型。
- 受控 buffer/base64、已使用的 md5/AES 等 crypto，计时器、URLSearchParams、env/version、currentScriptInfo/rawScript。只暴露实际需要的数据和纯函数，取消时清理回调、定时器、网络和 handles。
- QuickJS Promise 回调后显式调度 pending jobs，释放 handles/context/runtime；禁用任意模块加载。更新通知仅记录，不自动更新脚本或打开页面。

初始默认预算为技术配置，可在探测后根据测量收紧或调整并记录理由：初始化 15s/源、单次解析 8s、整次解析 45s；最多 2 个源运行进程/并行解析，单源 HTTP 并发 4、总并发 8，桥接响应上限 2MiB；guest 内存 64MiB并设置栈/执行中断，子进程设宿主堆限制和父进程超时终止。原生/WASM 内存不能仅靠 V8 堆参数宣称有硬限制；记录峰值并验证进程回收。

所有源发起的 HTTP、返回的二跳描述及音频地址统一经过出站校验：仅 http(s)，拒绝凭据 URL、loopback、私网、链路本地和特殊地址；检查 IPv4/IPv6 与每次重定向，限制重定向次数。使用经验证地址实际建连，避免 DNS 校验后重新解析绕过。TLS/Host/SNI 维持原目标。日志不输出凭据、原始脚本或签名 URL。

源网络 transport 位于可信父进程，guest 只通过有界结构化 IPC 请求允许的操作，不能获得原生出网对象。桥接只暴露所需数据/函数，不把 Node 对象交给 guest。此能力限制不等于操作系统网络沙箱；子进程本身仍是可信宿主。

## 自动选源与音质

1. 只选择该歌曲原平台、声明支持 musicUrl 且未暂停/失败的源。手动指定源时仅使用该源，明确报告不兼容原因。
2. 默认先尝试 `flac24bit/hires` 档，再 `flac`，再 `320k`，最后 `128k`；同档候选优先，在总时间和次数内为后续档预留机会。单档额度小于合格源数量时，均匀抽取覆盖整个清单的候选，避免后列音源永远不被尝试。hires 仅按审计过的源别名映射，不假造能力。Atmos/master 不默认选用。
3. 支持手动偏好与有限失败重试，总次数、时间和候选数都受整次预算约束。预算耗尽时记录尚未尝试完的原因，不伪称所有源不可用。
4. 源内部可能把无损请求降到 MP3。解析阶段用有界响应探测确认明显格式；已知是低档的结果不结束无损候选尝试，可在低档阶段重新解析。无法确认时显示未知，不能把请求标签当实际音质。
5. UI 保留 requestedQuality、sourceId 和能确认的 detectedFormat。只有测得位深/采样率才显示，FLAC 容器本身不证明 24bit 或原录音质量。最终传输仍重新检查上游响应。

## API 与附件流

| 接口 | 契约 |
| --- | --- |
| `GET /api/music/sources` | 返回全部 16 个公开目录记录、声明能力和诊断状态；不返回源脚本、凭据或原始上游请求 |
| `POST /api/music/resolve` | JSON `{ target, preference: { sourceId: 'auto'或登记ID, quality } }`，仅接受共享类型和有界字符串/字段；不接受 url、任意 headers 或脚本 |
| resolve 成功 | 返回 `{ token, downloadPath, expiresAt, sourceId, requestedQuality, detectedFormat? }`，downloadPath 仅为本站 `/api/music/download/<opaque-token>` |
| `GET /api/music/download/:token` | 服务端取回已验证的目标，作为同源 attachment 流式输出；过期/未知令牌返回明确错误，不重新解释成任意 URL |

令牌使用不可预测随机值，进程内 TTL/LRU，初始 TTL 120s、容量 256；保存必要的服务端解析引用，不保存音频文件。开始传输时原子领取，阻止重复并发消费；取消或结束均删除，重试需重新 resolve。重启后失效属正常错误。

未知/过期令牌按统一 AppError 返回 410；容量/并发耗尽返回可重试的有界错误。现有 server 请求日志会记录 request.url，音频路由必须将令牌路径脱敏；不记录原令牌、签名参数、原始请求 body 或凭据。相关改动属于 server.ts 的交接后工作。

解析预检只读有限前缀（至多 64KiB），可用 Range 时使用 Range，否则有界 GET 后取消；不能依赖 HEAD 或 Content-Type 单独判断。对一次性/失效上游链接允许在预算内重新解析，不保留无限等待的上游流。

附件处理在提交响应头前校验状态、重定向目标、MIME 与有限文件签名，拒绝 HTML/JSON/空体等伪音频。扩展名来自实际支持的格式；文件名净化路径分隔符、控制字符及危险片段，复用 Content-Disposition 的中文兼容输出。

前缀与后续响应按背压流式发送，不 readArrayBuffer/Blob 缓冲整首。初始限制最多 2 路音频流、空闲 30s、总时长 20min、实际字节上限 512MiB；未知长度也累计计数。客户端断开立即 abort 上游、清理令牌和计时器。头部发送前使用既有 JSON 错误；发送后失败销毁流并记录，不能追加 JSON 到音频中。

API 沿用 AppError 和依赖注入；新 source/resolver/transfer 服务可被本地 fixture 替换，不依赖第三方在线进行常规测试。源全部失败仍可启动原有歌单/比对/表格功能。

## 同页 UI 与状态

歌单预览、仅 A、仅 B、交集 A/B 和合并配对都提供明确的歌曲音频下载按钮。固定行高不因反馈改变；同步 colgroup、空表和 spacer colspan。未启用音源时显示可理解状态。

HomeView 下方增加 DownloadPanel，提供自动/手动源与音质偏好、已选歌曲信息、解析中/排队/失败/重试和下载开始记录。状态存于独立下载模块，不存于虚拟行，滚动或切换本地匹配视图不丢失。新请求快照保存点击时身份和偏好，不随后来切换歌单而改变。

前端先 resolve 显示可读错误，再触发原生同源附件下载。界面只报告“下载已发起/交由浏览器下载”，不把页面不能确认的落盘完成报告为成功。CSV/Excel 继续使用独立 export 事件的 format+scope；音频使用独立 download 事件的 typed target。

## 发布、回滚与验证

运行资产放在服务端专用资源目录并复制原脚本，开发和 release 都基于模块位置解析路径；不进入 Vite public。发布包含原始脚本、注册表、子进程入口和 QuickJS/WASM 生产依赖，保留来源和哈希。调整 package-release/start 的路径逻辑，更新 App.vue 页脚、README 与宝塔部署配置。

提供服务端音源启用开关。关闭后停止源子进程、拒绝新的音频解析，原有业务不受影响；无持久化迁移。回滚按音源模块、路由/UI、发布资产分批进行，不删除用户原始 `音源接口/`。

验证顺序：离线协议与失败 fixture → 全部 16 源的有界运行报告 → 可用源真实曲目验证 → token/大流/取消 fixture → 浏览器歌曲身份与附件验证 → 脱离源码目录的发布启动。无源能产出有效音频时，AC2 未通过，不能宣称歌曲下载已交付；不要求故障或暂停第三方恢复在线。最终运行 `pnpm test`、`pnpm typecheck`、`pnpm build`。

## 2026-10-19 范围批量入队追加

沿用现有下载目标、音源解析和原生附件。最小行为差异是将范围内全部真实歌曲构造成目标并一次写入下载 store，由同一 FIFO 调度器处理；不生成 ZIP。

- UI Pi 负责 PlaylistPanel、CompareView、HomeView 和公共 BulkDownloadButton：五个主要范围以及全部/当前筛选入口，交集展开独立 A/B 身份。
- 队列 Pi 负责 download store、api/music、DownloadPanel、SongDownloadButton：`enqueueMany(targets)` 返回 `{ added, skipped }`；移除 200 条截断，快照偏好和元信息，虚拟列表显示，暂停/继续/取消/重试。
- 后端 Pi 负责 shared transfer DTO、audio-download 服务和 music 路由：状态 `pending|streaming|finished|failed`；新增 `GET /api/music/download/:token/status` 和 `DELETE /api/music/download/:token`（204）。状态查询不消费票据，音频 GET 原子单次领取，取消实际中止传输；未知/过期 410、关闭音乐 503。状态存储有界，终态短期保留，活动状态不淘汰。
- 前端解析成功触发附件后轮询本站状态，等待服务端传输结束再处理下一首；未领取约 20 秒则暂停并提示多文件下载权限。服务端传输结束只表示浏览器已接收响应，不能声明文件保存完成。
- Main 负责接口衔接、确定性队列/SSR 验证、全量检查、规范和发布同步；各 Pi 仅修改所属文件，交叉检查通过后交回。

## 2026-10-19 封面与歌词追加

最小差异：在相同精确歌曲目标上增加资源类别，复用当前 FIFO、原生附件、状态/取消协议。平台资源由独立受控出站服务取得，资源缺失不依赖音频解析成功；不写入音频标签，不新增播放器或搜索。

- shared 已定义 `MusicDownloadKind=audio|cover|lyrics` 与标签/校验函数；`MusicResolveRequest.kind` 可选且默认 audio，结果 kind 可选、requestedQuality 对非音频省略。记录键 `makeDownloadRecordKey(target,kind='audio')` 保留既有音频键，资源键按类别区分。
- 下载区提供音频/封面/歌词/全部四选一，默认音频。store 的 `enqueueMany(targets,kinds?)` 按入队时选择快照展开，单首/重试同样走此队列；显示每条类别，非音频不显示音频音质。批量反馈计量为项。
- 后端继续 `POST /api/music/resolve`，增加可选 kind；cover/lyrics 通过平台精确 ID 获取歌曲资源，复用已钉扎、重定向受限的 outbound。图片只接受实际 JPEG/PNG/WebP/GIF 等已支持签名，歌词输出 UTF-8 LRC/TXT，资源缺失统一可展示 404。
- 原附件服务增加独立小文件票据，与音频共享 token/status/cancel 生命周期；封面最多 10MiB，歌词最多 1MiB，待领取小文件总量最多 32MiB，终态仍只保留诊断状态。常规音频仍背压流式输出。
- UI Pi 拥有 DownloadPanel、BulkDownloadButton；队列 Pi 拥有 download store、api/music、SongDownloadButton；后端 Pi 拥有新资源服务、audio-download、music routes 及相应测试；Main 拥有 shared、server组装、文档和集成验证。各自不覆盖其他文件。

## 技术依据与保留验证

2026-10-20 UI简化与MD3圆角追加：最小边界及三Pi所有权见research/ui-cleanup-contract.md，仅调整常驻文案与组件形状，不改变队列、后端和持久化契约。

## 2026-10-19 下载列表进度与恢复追加

用户在当前已授权实施任务中追加总/文件进度、状态筛选、列表导入导出、5/10批量解析及重复添加问题。边界与三个Pi接口见 `research/queue-enhancement-contract.md`。进度由服务端真实流字节产生；JSON恢复列表不复用旧票据，不提供单文件字节断点。原2路解析上限已由下方R17契约替代，原生附件FIFO保留。

## 2026-10-19 用户追加：提高实际解析并发（R17/AC17）

最小行为差异是实际解析5/10路，而非仅提前排队。瓶颈分布于store硬编码2、music路由2、资源服务2、SourceManager全局串行和每源单guest串行，以及guest HTTP8。权威接线/所有权见 `research/parse-concurrency-contract.md`：shared统一1/2/5/10和默认5/最大10，UI单一“同时解析”控制；后端每任务独占guest租约、最大10、只复用或驱逐空闲guest，取消不影响其他租约，45s预算含等待。文件流仍有界2、前端附件仍1；不改变源脚本、质量阶梯、文件字节协议或列表格式。

共享冷启动按waiter持有初始化generation；一个调用者取消不影响仍等待者，最后waiter离开才中止该generation。新调用遇到已中止但尚未收尾的generation时，先等其清理，再检查自身signal/closed并创建新generation，不能将旧generation的完成当初始化成功。独立回归须覆盖立即二次resolve成功、close后不重启和多waiter取消隔离。

## 2026-10-19 用户追加：失败重试流程（R18/AC18）

沿用原FIFO Ticket/record所有权，以queued+retryCount/nextRetryAt表示有界退避等待，默认最多2次、2秒/5秒；store单唤醒timer，暂停/取消/销毁均不发新工作。HTTP临时解析错误和明确的服务端failed可重试，未知状态/浏览器未领取仍暂停；传输重试先确认旧票据清理再重新解析，从零传输。手动单条/批量重试改为明确重试并继续，仍受多token清理门保护；JSON版本及字段不变。冻结签名、分类与所有权见 `research/retry-flow-contract.md`。

2026-10-19 查阅官方 LX 协议 `https://lxmusic.toside.cn/desktop/custom-source` 与 QuickJS 项目文档 `https://github.com/justjake/quickjs-emscripten`：后者支持受控宿主函数、执行/内存限制，异步结算需要调度 pending jobs 和手动资源释放。文档能力不等于当前 16 源兼容性。浏览器包装、原生工具编码差异、真实 QQ 媒体字段、上游鉴权/一次性链接与生产依赖定位均在实施探测和验收中核实。

## 2026-10-19 并发下载、刷新保留与音质导出（R19–R22）

当前用户授权实施；独立下载并发1/2/3/5默认3取代单附件慢头FIFO，ready即可准入，解析缓冲独立有界；IndexedDB自动恢复、JSON v2兼容v1及观察音质CSV、同源短时链接与自动下载开关。接口、所有权和回归边界见 `research/parallel-persistence-contract.md`。

## 2026-10-19 超时隔离、源吞吐与三组筛选（R23–R25）

用户实际反馈单次超时反复停整队和4000多首速度问题，并要求只保留剩余/已完成分组。最小差异是将单首解析失败、暂时观测失败与全局限流/清理故障分开；有界重查原票据，不盲目重下。自动源健康冷却和候选短预算保留无损阶梯及总上限；UI三组复用同一store筛选。明确接口、错误矩阵、所有权及实际验收见 `research/timeout-throughput-contract.md`，替代历史“任何一次观测错误都全局暂停”的要求。
