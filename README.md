# 跨平台歌单比对工具

粘贴 QQ音乐 / 网易云音乐的歌单分享链接，抓取全量曲目，比对两边的曲目差异（交集 / 仅 A 有 / 仅 B 有），并可导出 CSV / Excel。

## 功能

- **链接解析**：自动识别平台（依据链接域名）
   - QQ音乐：`https://c6.y.qq.com/base/fcgi-bin/u?__=xxx`、`https://i.y.qq.com/n2/m/share/details/taoge.html?id=xxx`
   - 网易云：`https://music.163.com/playlist?id=xxx`（容忍 `uct2` 等多余参数）
   - ⚠️ 不支持只粘贴纯数字 ID：两平台 ID 空间均为数字且会冲突，猜错平台会抓到完全不相干的歌单，因此直接报错引导用户改用完整链接
- **全量抓取**：实测支持 4000+ 首的歌单，不截断；抓取过程经 SSE 回报进度
- **导出**：CSV（UTF-8 BOM，Excel 双击不乱码）/ XLSX
- **比对**：三种匹配模式，输出交集 / 仅A / 仅B 及覆盖率统计
   | 模式 | 匹配规则 |
   |---|---|
   | 严格 | 标准化曲名 + 全部歌手 + 时长差 ≤ 5 秒 |
   | 标准（默认） | 标准化曲名 + 主歌手 |
   | 宽松 | 仅标准化曲名 |
- **界面**：复用 azurekiln 主站 MD3 设计令牌（Manrope/Inter 字体、0.125rem 圆角、`#005ab7` 主色），支持深色模式；4000+ 行表格虚拟滚动

## 技术栈

```
music_tool/
├─ apps/web/          Vue 3 + Vite + TS + Pinia + Tailwind(MD3 tokens)
├─ apps/server/       Node.js + Fastify + TS
│   └─ src/adapters/  qq.ts / netease.ts（平台适配器，隔离上游差异）
└─ packages/shared/   共享类型 + 标准化 + 匹配算法（前后端复用）
```

**匹配算法放在 `packages/shared`**，前后端共用同一份实现：后端用于 API 响应，前端用于模式切换时的本地重算（切换模式零网络请求，且杜绝两套逻辑漂移）。

## 快速开始

```bash
pnpm install

# 开发（前后端并行；前端 :5173 通过 proxy 访问 :8787）
pnpm dev

# 单独跑
pnpm -F @music-tool/server dev
pnpm -F @music-tool/web dev
```

## 生产部署

```bash
pnpm build          # 构建 shared / server / web
```

构建后**后端会自动托管前端产物**（单端口部署，无需额外的静态站点或 Nginx 配置）：

```bash
cd apps/server
pnpm start          # = node start.mjs，已为反代部署固化正确默认值
```

访问 `http://<服务器IP>:8787/` 即可。

### 宝塔面板部署（推荐）

**只需要添加一个 Node 项目 + 绑定一个域名，不需要再开 PHP 静态项目。**

**第一步：本地打包**

```bash
pnpm release
```

这会把运行所需的一切组装到 `release/` 目录（约 1.1 MB）：

```
release/
├── package.json        ← 精简版，只含 6 个运行时依赖
├── start.mjs           ← 启动入口（已固化反代部署的默认值）
├── server/             ← 后端编译产物
├── shared/             ← 共享层产物
├── web/                ← 前端构建产物（含 index.html / robots.txt / assets）
└── 部署说明.txt        ← 给服务器上看的操作说明
```

**第二步：上传到服务器**

把整个 `release/` 目录传上去（如 `/www/wwwroot/music-tool`）。
**不需要上传源码**，服务器上也不需要 pnpm 与构建工具链。

**第三步：装依赖并配置**

```bash
cd /www/wwwroot/music-tool
npm install --omit=dev
node start.mjs          # 本地验证一下能跑
```

宝塔里添加 Node 项目：

| 配置项 | 值 |
|---|---|
| 项目目录 | `/www/wwwroot/music-tool` |
| 启动文件 | `start.mjs` |
| 端口 | `8787` |
| Node 版本 | 20 或以上 |

绑定域名 → 反向代理到 `http://127.0.0.1:8787` → 申请 SSL。

> `start.mjs` 存在的意义：裸跑时服务默认只监听 `127.0.0.1`，
> Nginx 转发不进来会直接 502；且未启用 `TRUST_PROXY` 时，
> **限流会把全站访客算成 Nginx 的 IP，阈值一到所有用户一起被拦死**。
> 这两个故障的现象与原因都没有明显关联，排查成本很高，因此固化成启动脚本。

完整排错清单（502 / 进度条不动 / 全员被限流）见 **[docs/deploy-baota.md](docs/deploy-baota.md)**。

### 从源码部署（宝塔，不推荐）

若实在需要在服务器上构建（例如需要频繁改代码）：

```bash
cd /www/wwwroot/music_tool   # 需要**整个项目根目录**，不能只传 apps/
pnpm install                 # 需先在服务器装 pnpm
pnpm build
```

⚠️ pnpm monorepo 的依赖关系：`apps/server` 与 `apps/web` 都依赖 `packages/shared`，
且子包的 `tsconfig.json` 继承根的 `tsconfig.base.json`。
**只上传 `apps/` 目录会因缺少工作区配置与共享层而无法构建。**

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` | `127.0.0.1` | **默认只监听本机**。对外提供服务必须显式设为 `0.0.0.0`（`start.mjs` 已自动设置） |
| `PORT` | `8787` | 监听端口 |
| `CACHE_TTL_MS` | `7200000`（2h） | 上游结果缓存时长 |
| `CACHE_MAX_ENTRIES` | `20` | 缓存条目上限（LRU） |
| `RATE_LIMIT_ENABLED` | `true` | 是否启用限流 |
| `RATE_LIMIT_MAX` | `120` | 限流窗口内单 IP 最大请求数 |
| `RATE_LIMIT_WINDOW_MS` | `60000` | 限流窗口 |
| `TRUST_PROXY` | 自动推测 | 部署在 Nginx / 云 LB 后**必须为 `1`**，否则限流会把所有用户算成同一 IP；裸跑公网应设为 `0`，否则可伪造 `X-Forwarded-For` 绕过限流 |
| `WEB_DIST` | 自动定位 | 前端产物目录。`release/start.mjs` 会自动设为 `./web`，一般无需手动指定 |
| `VITE_CONTACT_EMAIL` | `contact@example.com` | **构建时**变量，注入页脚的联系邮箱。公开部署前**必须替换为真实可达的地址** |

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/playlist/resolve` | body `{url}` → `{platform, id}` |
| GET | `/api/playlist/:platform/:id` | 完整歌单（含全部曲目） |
| GET | `/api/playlist/:platform/:id/stream` | SSE：`progress` / `done` / `error` |
| GET | `/api/playlist/:platform/:id/export?format=csv\|xlsx` | 导出单歌单 |
| POST | `/api/compare` | body `{a:{platform,id}, b:{platform,id}, mode}` → 比对结果 |
| POST | `/api/compare/export?format=csv\|xlsx` | 导出比对结果（带「状态」「来源」列） |
| GET | `/api/health` | 健康检查 |

错误统一为 `{error:{code,message}}`，`message` 为可直接展示的中文。
错误码：`UNSUPPORTED_URL`(400)、`BAD_REQUEST`(400)、`PLAYLIST_NOT_FOUND`(404)、`EMPTY_PLAYLIST`(422)、`RATE_LIMITED`(429)、`UPSTREAM_RATE_LIMITED`(429)、`UPSTREAM_ERROR`(502)、`TRUNCATED_RESULT`(502)、`INTERNAL_ERROR`(500)。

## 平台接口说明（实现依据，均为实测结论）

### QQ音乐

- 歌单详情：`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg`
- 需 `Referer: https://y.qq.com/` + 桌面 Chrome UA
- **一次请求返回全量**，明文 JSON
- 字段：曲名 `songname`、歌手 `singer[].name`、专辑 `albumname`、时长秒 `interval`、唯一 ID `songmid`（**注意不是 `name`/`id`/`mid`**）
- 短链需读 302 的 `Location` 提取 id

### 网易云音乐

分两阶段，原因是 `tracks` 字段在超大歌单下**会被截断为仅 6 首**：

1. `https://music.163.com/api/v6/playlist/detail/?id=<id>&n=100000`
   - ⚠️ **URL 尾部斜杠必须有**，否则返回空响应体
   - ⚠️ **必须用移动端 UA**，桌面 UA 会返回 `{"msg":"","code":20001}`
   - 只取元信息与 `playlist.trackIds`
2. `https://music.163.com/api/v3/song/detail/?c=[{"id":1},...]`
   - ⚠️ **单批上限 200**，300 及以上返回 `code:400`
   - 4043 首需约 21 批；实现为串行 + 批次间 150ms 延迟 + 失败指数退避
   - 返回可能不保序，必须按 `trackIds` 原顺序重排

**两平台均无需加密算法、无需登录 Cookie、无需浏览器自动化。**

### 接口失效时的排查

上游为非官方半公开接口，**可能随时变更**。失效时的表现与定位方法：

1. 先用 curl 直接打上游接口，确认响应结构是否变化：
   ```bash
   # QQ
   curl -s 'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&nosign=1&disstid=9792143213&format=json&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0' \
     -H 'Referer: https://y.qq.com/'

   # 网易云
   curl -s 'https://music.163.com/api/v6/playlist/detail/?id=5201445919&n=100000' \
     -H 'User-Agent: Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15'
   ```
2. 若响应结构变了，**改动集中在 `apps/server/src/adapters/`**，不影响路由、前端与匹配算法
3. 更新对应的 fixture：`apps/server/src/adapters/__fixtures__/`（测试依赖真实响应样本）
4. 若被限流（返回 429 或持续空响应），调大 `CACHE_TTL_MS` 减少上游请求频率

## 测试

```bash
pnpm test          # 全量（shared 43 + server 92 = 135 用例）
pnpm typecheck     # 全量类型检查
```

## 部署与合规

本工具定位为**公开在线、非商业、学习交流**用途。相关约束已写入 `.trellis/tasks/10-12-playlist-compare/prd.md` 的「部署与合规约束」一节，工程侧的落实点：

- **纯无状态**：不落库、不记用户歌单、不记 IP —— 规避数据出境与「收集数据」的定性风险
- **默认只监听 `127.0.0.1`**：需显式设 `HOST` 才对外暴露，避免开发时意外公网暴露
- **限流 + 长缓存**：降低上游压力，避免被当作免费 API 滥用
- **页脚声明**：站点页脚含可展开的「使用说明与免责」，标注非商业、数据来源、无数据存储、联系渠道
- **robots.txt**：声明用途并 `Disallow: /api/`
- **不得出现**：广告、赞助、付费、会员、导流 —— 一旦出现，「非商业」定性即失效

### 需已知悉的风险

1. 调用的是平台**非官方半公开接口**，未经授权，可能构成违反平台服务条款及《反不正当竞争法》下的不正当竞争。「非商业 / 学习交流」声明**可减损、不免责**。
2. 法律适用看运营主体与用户所在地，**不以服务器位置为准**；部署在境外服务器可提高对方维权成本，但不构成法律屏障。
3. **接口失效与 IP 封禁是最现实的后果**（概率远高于法律风险）。因此架构上默认「上游随时会死」，适配器强隔离以便单点修复。
4. 请勿在境内社交平台主动推广 —— 引流等于主动招致风险并加速被限流。
5. **上线前必做**：把 `VITE_CONTACT_EMAIL` 替换为真实邮箱并重新构建。页脚声明里的联系方式是合规要求的一部分，留一个假地址等于没留。
