# 技术设计 — 跨平台歌单比对工具

## 1. 总体架构

```
┌─────────────────────────────────────────────────────────┐
│  browser  (Vue 3 + Vite + TS + Tailwind(MD3 tokens))     │
│  ─ 三步单页：输入 → 预览 → 比对                            │
│  ─ SSE 消费抓取进度                                       │
└───────────────┬─────────────────────────────────────────┘
                │ HTTP / JSON  (dev: Vite proxy → :8787)
┌───────────────▼─────────────────────────────────────────┐
│  server  (Node 20+ / Fastify / TS)                       │
│                                                          │
│  routes/                                                 │
│    playlist.ts   POST /api/playlist/resolve              │
│                  POST /api/playlist/fetch                │
│                  GET  /api/playlist/:p/:id/export        │
│    compare.ts    POST /api/compare                       │
│                                                          │
│  services/                                               │
│    matcher.ts    ← 共享匹配算法（packages/shared）         │
│    exporter.ts   CSV(BOM) / XLSX                         │
│    cache.ts      内存 LRU，key = `${platform}:${id}`      │
│                                                          │
│  adapters/                                               │
│    types.ts      PlaylistAdapter 接口 + 统一 Song 模型     │
│    qq.ts                                                 │
│    netease.ts                                            │
│    registry.ts   按 URL 特征路由到适配器                    │
└──────────────────────────────────────────────────────────┘

packages/shared/   Song / Playlist / CompareResult 类型
                   normalize.ts  歌名歌手标准化
                   matcher.ts    比对算法（前后端复用，避免逻辑漂移）
```

**为什么 matcher 放 shared**：比对规则需要在 UI 上展示与切换，若后端独有则前端无法做「本地重算、零延迟切换模式」。放 shared 后切换模式不发请求。

## 2. 统一数据模型

```ts
// packages/shared/src/types.ts
export type Platform = 'qq' | 'netease';

export interface Song {
  /** 平台内歌曲唯一标识：QQ=songmid，网易云=数字 id 字符串 */
  id: string;
  /** 在歌单中的序号，从 1 开始 */
  index: number;
  /** 曲名 */
  title: string;
  /** 歌手列表，保持平台返回顺序，第一位为主歌手 */
  artists: string[];
  /** 专辑名 */
  album: string;
  /** 时长（秒） */
  duration: number;
}

export interface Playlist {
  platform: Platform;
  /** 歌单 ID（跨平台统一的字符串形式） */
  id: string;
  name: string;
  creator: string;
  coverUrl: string;
  /** 平台声明的曲目总数（可能与 songs.length 不等，用于校验截断） */
  declaredCount: number;
  songs: Song[];
  fetchedAt: string; // ISO
}

export type MatchMode = 'strict' | 'standard' | 'loose';

export interface CompareBucket {
  /** 交集 */
  both: Array<{ a: Song; b: Song; key: string }>;
  /** 仅 A 有 */
  onlyA: Song[];
  /** 仅 B 有 */
  onlyB: Song[];
}

export interface CompareResult extends CompareBucket {
  mode: MatchMode;
  stats: {
    totalA: number;
    totalB: number;
    both: number;
    onlyA: number;
    onlyB: number;
    /** both / max(totalA,totalB) */
    coverage: number;
  };
}
```

## 3. 适配器接口

```ts
// server/src/adapters/types.ts
export interface FetchProgress {
  fetched: number;
  total: number;
  phase: 'meta' | 'tracks' | 'hydrating';
}

export interface PlaylistAdapter {
  platform: Platform;
  /** URL 或裸 ID 能否被本适配器处理 */
  canHandle(input: string): boolean;
  /** 从分享链接/裸 ID 解析出规范化歌单 ID */
  resolveId(input: string): Promise<string>;
  /** 抓取元信息 + 全量曲目，边抓边回报进度 */
  fetch(id: string, onProgress?: (p: FetchProgress) => void): Promise<Playlist>;
}
```

`canHandle` 优先级：先匹配 URL host，再兜底纯数字 ID（此时需用户显式指定平台或由 registry 按顺序试）。

## 4. 平台适配器实现要点

### 4.1 QQ音乐 `adapters/qq.ts`

**resolveId**
- 短链 `c6.y.qq.com/base/fcgi-bin/u?__=xxx`：`fetch(url, { redirect: 'manual' })`，读 `Location`，从中提取 `id=(\d+)`。
- 长链 `i.y.qq.com/n2/m/share/details/taoge.html?id=xxx`、`y.qq.com/n/ryqq/playlist/xxx`：正则提 ID。
- 裸数字：直接使用。
- 兜底：若短链未返回 Location，则跟随重定向到最终 URL 后再提 ID。

**fetch**
- 端点：`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg`
- Query：`type=1&json=1&utf8=1&onlysong=0&nosign=1&disstid=<id>&format=json&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`
- Header：`Referer: https://y.qq.com/`，桌面 Chrome UA
- 字段映射：
  | 统一字段 | QQ 字段 |
  |---|---|
  | `id` | `songmid` |
  | `title` | `songname` |
  | `artists` | `singer[].name` |
  | `album` | `albumname` |
  | `duration` | `interval` |
- 元信息取自 `cdlist[0]`：`dissname` / `nickname` / `logo` / `songnum`。
- **一次请求即返回全量**（实测 4413 首），无需分页。
- `declaredCount` 取 `songlist.length`（权威清单），`songnum` 仅用于截断校验。

### 4.2 网易云 `adapters/netease.ts`

**resolveId**
- `music.163.com/playlist?id=xxx`、`music.163.com/#/playlist?id=xxx`：正则 `id=(\d+)`。
- 注意：需容忍 `uct2` 等多余 query 参数。
- 裸数字：直接使用。

**fetch — 两阶段**

阶段 1（`phase: 'meta'`）：
```
GET https://music.163.com/api/v6/playlist/detail/?id=<id>&n=100000
Headers: UA = iPhone Safari UA, Referer: https://music.163.com/
```
- ⚠️ **URL 尾部斜杠必须有**，否则返回空体。
- ⚠️ **必须用移动端 UA**，桌面 UA 会返回 `{"msg":"","code":20001}`。
- 取 `playlist.name` / `creator.nickname` / `coverImgUrl` / `trackCount` / `trackIds`。
- 注意 `tracks` 在此接口下**会被截断为 6 首**，**不要使用 `tracks`**。
- `declaredCount` 取 **`trackIds.length`**，**不是** `trackCount`。
  实测同一歌单 `trackCount=4050` 而 `trackIds.length=4044`，两者天然不一致；
  用 `trackCount` 会让截断校验平白告警，前端也会在完全正常的歌单上显示红色「存在差异」，误导用户。
  `trackIds` 才是平台实际返回的权威曲目清单，也是我们真正要抓全的对象。

阶段 2（`phase: 'hydrating'`）：
- 将 `trackIds` 按 **200** 一组切分（实测 300 及以上返回 `code:400`）。
- 对每组请求：
  ```
  GET https://music.163.com/api/v3/song/detail/?c=[{"id":1},{"id":2},...]
  ```
- 并发控制：**串行或最多 2 并发**，并在批次间加 100–200ms 延迟，避免触发限流。
- 字段映射：
  | 统一字段 | 网易云字段 |
  |---|---|
  | `id` | `id`（转字符串） |
  | `title` | `name` |
  | `artists` | `ar[].name` |
  | `album` | `al.name` |
  | `duration` | `dt / 1000` 后四舍五入 |
- 每个批次完成后回调 `onProgress({ fetched, total, phase: 'hydrating' })`。
- 返回顺序必须按 `trackIds` 原顺序重排（`song/detail` 未必保序）。
- 个别 ID 可能查不到（版权下架），此时保留占位条目，`title` 标记为 `[已下架]`，并在响应中给出 `missing: string[]`。

### 4.3 纯数字 ID 的处理

两平台的歌单 ID 空间都是数字且会冲突（同一串数字在两边都可能是合法 ID），
因此**不支持只粘贴裸数字**：`resolveAdapter` 直接抛 `BAD_REQUEST`，引导用户改用完整分享链接。

权衡：自动逐个平台试也能工作，但一是会白白多发一轮上游请求，
二是上游故障时无法区分「该平台没这张歌单」与「接口挂了」，
猜错平台还会抓到一张完全不相干的歌单 —— 比直接报错更糟。

## 5. 匹配算法 `packages/shared/src/matcher.ts`

### 5.1 标准化

```ts
normalizeTitle(s: string): string
  1. 全角 → 半角
  2. toLowerCase()
  3. 去除括号及其内容：/[(（\[【][^)）\]】]*[)）\]】]/g
  4. 去除 feat/ft 后缀：`/\s*[-–—]\s*(feat|ft|with)\.?\s.+$/i` 与 `/\s*(feat|ft)\.?\s.*$/i`
     **不将 `with` 当作 feat 标记**（仅当 `with` 前有 `-`/`–`/`—` 分隔符时才去除）。
     `with` 是常见普通词，剥掉会使 `Dance with me` 与 `Dance` 归一化后相同，
     把两首完全不同的歌误判为同一首。
  5. 去除标点：保留中文、字母、数字，其余替换为空格
  6. 压缩连续空白 + trim

> 归一化后曲名为空（如曲名全是符号 `🎵` / `...`）的曲目**不参与匹配**，
> 否则多首无关的「无名曲」会因共享空键而互相误配（见 5.3 的空键保护）。

normalizeArtist(s: string): string
  1. 全角 → 半角、toLowerCase()
  2. 按 / \ & , 、 ; ； 分割，取第一个
  3. 去除常见后缀：/\((?:乐队|合唱团|group|band)\)/i
  4. 压缩空白 + trim
```

### 5.2 三种模式

| 模式 | 匹配键 | 额外约束 |
|---|---|---|
| `strict` | `normTitle + '\u0000' + normArtistsAll` | 且 `abs(durationA - durationB) <= 5` |
| `standard`（默认） | `normTitle + '\u0000' + normArtist` | 无 |
| `loose` | `normTitle` | 无 |

### 5.3 算法

```ts
compare(a: Playlist, b: Playlist, mode: MatchMode): CompareResult
```
- 对 A 建立 `Map<key, Song[]>`（**值为数组**，因为同一 key 可能有重复歌曲/多版本）。
- **空键保护**：归一化后曲名为空的曲目不进入索引（A 侧直接归入 onlyA，B 侧直接归入 onlyB），
  否则多首毫不相关的「无名曲」会因共享空键而全部误判为交集。
- 遍历 B：key 命中且数组非空 → 取一个配对（`shift`）进 `both`；否则进 `onlyB`。
- 遍历后 A 中未被消费的（含被跳过索引的空键曲目） → `onlyA`。
- **必须用「一对多消费」而非简单集合差**，否则重复歌曲会被错误归入 onlyA/onlyB。
- `coverage = both / max(totalA, totalB)`；两歌单都为空时定义为 0（避免 0/0 产生 NaN）。
- 不变量：`both + onlyA === totalA`、`both + onlyB === totalB`。

## 6. API 契约

### POST `/api/playlist/resolve`
```jsonc
// req
{ "url": "https://c6.y.qq.com/..." }
// res 200
{ "platform": "qq", "id": "9792143213" }
// res 400
{ "error": { "code": "UNSUPPORTED_URL", "message": "无法识别的链接，请检查是否为 QQ音乐或网易云歌单分享链接" } }
```

### GET `/api/playlist/:platform/:id/stream`（SSE）
- `event: progress` → `{ fetched, total, phase }`
- `event: done` → 完整 `Playlist` JSON
- `event: error` → `{ code, message }`
- 用途：抓取 4000+ 首时前端展示真实进度。

### GET `/api/playlist/:platform/:id`
- 非流式，返回完整 `Playlist`。命中缓存直接返回。

### GET `/api/playlist/:platform/:id/export?format=csv|xlsx`
- `Content-Disposition: attachment; filename*=UTF-8''<encoded>`
- CSV：**必须加 UTF-8 BOM `\uFEFF`**，否则 Excel 中文乱码。
- CSV **必须防公式注入**：以 `=` `+` `-` `@` 或制表符/回车开头的字段（曲名/歌手/专辑均为外部可控字符串）
  需前置单引号，否则 Excel 会当公式执行（如 `=cmd|'/C calc'!A0`），是真实安全风险。
  （XLSX 无需此处理：exceljs 把字符串写为 `t="s"` 文本单元格，不会被当公式。）
- 列：`序号, 曲名, 歌手, 专辑, 时长, 时长(格式化), 平台, 歌曲ID`

### POST `/api/compare`
```jsonc
// req
{
  "a": { "platform": "qq", "id": "9792143213" },
  "b": { "platform": "netease", "id": "5201445919" },
  "mode": "standard"
}
// res: CompareResult（含两侧完整 Song 数据）
```
- 后端依赖缓存；若缓存缺失则先抓取。

### POST `/api/compare/export?format=csv|xlsx`
- 导出比对结果，额外带「状态」「来源」列（交集歌曲展开为 A/B 两行，便于展示两侧完整信息）。
- **同时支持两种请求体**：
  - JSON：`{a, b, mode}`（供 API 直接调用与测试）
  - urlencoded 表单：`payload=<JSON 字符串>`
    —— 前端用 `<form method="POST" target="_blank">` 触发原生下载（这样能拿到后端设置的文件名并流式落盘，
    避免把 1MB+ 结果读进 JS 内存），而表单只能发 urlencoded、无法直接传嵌套对象，
    因此约定用 `payload` 字段承载 JSON。后端需注册表单解析器（`@fastify/formbody`），
    否则 Fastify 会抛 415 并被兜底成 500。

## 7. 错误处理契约

统一错误体 `{ error: { code, message } }`，`message` 为**可直接展示的中文**。

| code | HTTP | 触发场景 |
|---|---|---|
| `UNSUPPORTED_URL` | 400 | 链接不匹配任何适配器 |
| `BAD_REQUEST` | 400 | 请求参数本身不合法（含仅给纯数字 ID、payload 非法 JSON） |
| `PLAYLIST_NOT_FOUND` | 404 | 平台返回歌单不存在 / `code != 200` |
| `EMPTY_PLAYLIST` | 422 | 歌单曲目为 0 |
| `RATE_LIMITED` | 429 | 本服务对客户端的限流 |
| `UPSTREAM_RATE_LIMITED` | 429 | 上游平台限流 |
| `UPSTREAM_ERROR` | 502 | 平台接口非预期响应（含空体） |
| `TRUNCATED_RESULT` | 502 | 抓取数量与平台声明数量差异过大（>5%） |
| `INTERNAL_ERROR` | 500 | 兜底 |

**框架级 4xx 的处理**：Fastify 原生的 `statusCode`（如 415 不支持的 content-type、413 请求体过大）
需保留其状态码并映射为 `BAD_REQUEST` + 对应中文文案，**不可统一兜底成 500** ——
把「请求本身不对」（客户端问题）报成「服务器挂了」（服务端问题）会误导用户与排查方向。

## 8. 缓存

- 进程内 `Map` + TTL 30 分钟，key = `${platform}:${id}`。
- 上限 20 条，LRU 淘汰。
- 理由：比对需同时持有两个歌单，缓存避免重复抓取 20 次请求。

## 9. 前端设计

### 9.1 结构
```
apps/web/src/
  main.ts
  App.vue
  api/client.ts          # fetch 封装 + SSE
  stores/playlist.ts     # Pinia：两个槽位 A/B + 结果
  styles/tokens.css      # MD3 令牌 + .dark 映射（移植自主站）
  components/
    AppHeader.vue
    LinkInput.vue        # 单链接输入 + 平台徽标识别
    PlaylistPanel.vue    # 歌单元信息 + 曲目表格
    SongTable.vue        # 通用曲目表（虚拟滚动）
    CompareView.vue      # 三区结果视图
    StatBar.vue          # 统计摘要
    MatchModeSelect.vue  # 三模式切换
    ProgressBar.vue
    UiButton.vue / UiCard.vue / UiInput.vue / UiIcon.vue
  views/
    HomeView.vue         # 三步主流程
```

### 9.2 视觉规范落地
- `tailwind.config.ts` 直接移植主站 `colors` / `fontFamily` / `borderRadius` 三块，**逐值复刻，不改动**。
- 全局 `tokens.css` 含 `.dark` 覆盖（surface 层级、文字、描边）。
- `UiButton` 变体：`filled`（bg-primary）/ `outlined`（border-outline-variant）/ `text`。圆角 `rounded`（0.125rem），**禁止 `rounded-full`**。
- 图标：内联线性 SVG，`stroke-width: 1.5`，`currentColor`。**禁止 emoji**。
- 主色使用克制：仅主按钮、进度条、选中态、交集统计数字。页面主体是中性灰阶 + 细描边。

### 9.3 性能
- 曲目表格用虚拟滚动（`vue-virtual-scroller` 或自研窗口化），4000+ 行必须流畅。
- 比对结果本地计算（matcher 来自 shared），模式切换零网络请求。
- SSE 进度驱动 `ProgressBar`，不阻塞 UI。

### 9.4 交互细节
- 输入框失焦/粘贴后立即调 `resolve`，显示识别出的平台徽标 + 歌单 ID，识别失败给红字提示。
- 两个链接都就绪后「开始比对」按钮才可用。
- 比对结果支持「三区视图 / 合并表格」切换；合并表格可用状态列筛选。
- 提供「导出 CSV」「导出 Excel」按钮，分别对应单歌单与比对结果。

## 10. 权衡与决策记录

| 决策 | 取舍 |
|---|---|
| 放弃 weapi 加密 | 实测明文接口可用，去掉 crypto 依赖与维护成本 |
| matcher 放 shared | 换取前端零延迟模式切换；代价是 shared 需构建 |
| 网易云不改用 `tracks` | `tracks` 截断不可控（仅 6 首），必须走 `trackIds` 分批 |
| 单批 200 而非更大 | 实测 300 即失败，留安全边界 |
| 进程内缓存 | MVP 不引入 Redis；单用户本地使用足够 |
| 不做登录/写操作 | 只读工具，规避账号风控与合规风险 |

## 11. 已知风险

1. **接口随时可能失效**：非官方接口无稳定性承诺。缓解：适配器隔离 + 明确错误码；文档记录实测响应样本供快速修复。
2. **网易云下架歌曲**：`trackIds` 中存在但 `song/detail` 查不到的 ID。缓解：占位 + `missing` 列表。
3. **限流**：网易云 21 次分批请求可能触发风控。缓解：串行 + 延迟 + 失败重试（退避）。
4. **QQ 大歌单单次 3.3MB 响应**：需确认服务器内存与超时设置足够（Fastify 默认 body limit 不涉及响应，但需设更长 socket timeout）。
