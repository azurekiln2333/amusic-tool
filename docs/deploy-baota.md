# 宝塔面板部署指南

本文档针对**宝塔面板（Linux）+ Node 项目**方式部署。核心结论：

> **只需要添加一个 Node 项目、绑定一个外部域名，就能直接访问。**
> **不需要再开 PHP 静态项目来托管前端。**

原因：本项目是**单端口架构** —— Node 服务自己托管了前端构建产物，
前端通过相对路径 `/api/...` 调用同源接口，因此不存在"静态站点 + API 服务"两个项目的问题。

启动后服务同时提供：

| 路径 | 内容 |
|---|---|
| `/`、`/assets/*`、`/robots.txt` | 前端页面与资源（由 Node 托管） |
| `/api/*` | 后端接口 |

---

## 一、推荐方式：获取云端部署包

服务器上**不需要 pnpm、不需要构建工具链**，也就不会因为服务器少装一个编译工具而卡住。

### 1. 获取 GitHub Actions 产物

在部署服务器获取成功运行的产物，核对 `SHA256SUMS.txt` 和 `BUILD_INFO.txt`，解压 tar.gz 中的 `release/`。开发电脑不安装依赖、不构建、不下载产物；云构建规则见 [开发与交付说明](development.md)。联系邮箱 `VITE_CONTACT_EMAIL` 是构建时变量，需要在云端构建步骤设置后重新运行工作流。

公开构建不含第三方音源。在服务器单独保管私有音源，用 `SOURCES_DIR` 指向该目录；不要上传公开仓库、公开 Release 或工作流产物。

**唯一部署产物在根目录 `release/`。`apps/`、`packages/` 是源码，内部的 `dist/` 是中间产物，无需上传。**

```
release/
├── package.json        ← 运行时依赖（含 QuickJS/WASM）
├── start.mjs           ← 启动入口（已固化反代部署的默认值）
├── server/             ← 后端编译产物
├── shared/             ← 共享层产物
├── web/                ← 前端构建产物（index.html / robots.txt / assets）
├── sources/            ← 普通构建为空；自用构建才含私有音源
└── 部署说明.txt        ← 给服务器上看的操作说明
```

### 2. 上传

把**整个 `release/` 目录**上传到服务器，例如 `/www/wwwroot/music-tool`。
不需要上传源码。

### 3. 在部署服务器安装运行依赖并启动

```bash
cd /www/wwwroot/music-tool
npm install --omit=dev
node start.mjs
```

应当看到：

```
{"msg":"已托管前端构建产物","webDist":".../release/web"}
{"msg":"Server listening at http://0.0.0.0:8787"}
{"msg":"已启用反向代理信任（trustProxy=true），将按 X-Forwarded-For 识别访客 IP"}
```

若看到 `未找到前端构建产物，仅提供 API`，说明 `web/index.html` 没传上去。

### 4. 在宝塔添加 Node 项目

**网站 → Node 项目 → 添加 Node 项目**

| 配置项 | 填写内容 |
|---|---|
| 项目名称 | `music-tool` |
| 项目目录 | `/www/wwwroot/music-tool` |
| 启动选项 / 启动文件 | `start.mjs` |
| Node 版本 | **20 或以上** |
| 端口 | `8787` |
| 运行用户 | `www` |

**关键点：启动文件填 `start.mjs`。** 它自动设置两个关键环境变量：

| 变量 | 值 | 为什么必须 |
|---|---|---|
| `HOST` | `0.0.0.0` | 服务默认只监听 `127.0.0.1`，Nginx 转发不进来会直接 **502**，而 502 与"监听地址"之间没有明显关联，很难排查 |
| `TRUST_PROXY` | `1` | 不启用时，Fastify 看到的访客 IP 全是 `127.0.0.1`，**限流会把全站用户算成同一个人** —— 阈值一到所有用户一起被拦死 |

两者都仍可被显式环境变量覆盖（裸跑无 Nginx 时请设 `TRUST_PROXY=0`）。

`start.mjs` 还会按自身目录设置 `WEB_DIST` 和 `SOURCES_DIR`，不要求从发布目录启动。音频运行需要 `server/sources/guest-host.mjs`、`guest-prelude.mjs`、自行配置的私有脚本以及 npm 安装的 QuickJS/WASM 依赖。公开源码与普通构建不附带这些私有脚本。

| 音源配置 | 默认 | 用途 |
|---|---|---|
| `MUSIC_ENABLED` | `true` | 设为 `0` 后关闭音频、封面和歌词下载，保留歌单及表格功能 |
| `SOURCES_DIR` | 发布包的 `sources/` | 自定义音源资产根目录；不放入 Nginx 静态站点 |

通过 `/api/music/sources` 查看兼容槽位的状态；没有配置私有脚本时显示缺失。初始化通过不保证第三方上游或每首歌曲可下载；暂停、失败和不兼容源会显示诊断信息。

批量队列使用 `GET /api/music/download/:token/status` 观察传输，使用 `DELETE /api/music/download/:token` 取消。反向代理需允许 DELETE，状态接口保留 `Cache-Control: private, no-store`；不要缓存状态或歌曲资源附件。状态轮询不计入应用全局请求配额。用户浏览器需允许本站自动下载多个文件。

状态接口返回实际 `transferredBytes` 和可选 `totalBytes`。解析支持 1/2/5/10/20，默认 5；下载独立支持 1/2/3/5/10/20，默认 3。后端路由、资源、独占会话、出站准入和共享附件流容量同步 20；取消单项不打断其他任务，等待计入总超时。提高并发需按内存、CPU、带宽、上游限流和浏览器连接情况选择，不能保证线性提速。前端只有全部/剩余/已完成三组，行内保留详细状态。列表按平台、精确歌曲 ID、资源类型全局去重，含已完成记录；IndexedDB 自动保存，刷新恢复后暂停待继续。JSON 导入导出最多 20 MiB/50000 项，保留音质和源观察，CSV 可筛选这些字段；不需要新增服务端数据库或目录权限，中断文件从头传输。

单首解析有限重试耗尽后其他歌曲继续；单源自动解析软超时 5 秒换候选，连续不同歌曲失败两次冷却 30 秒，保留无损阶梯和总预算。状态 GET 临时超时按 1/2 秒重查原票据，最多三次，不重新领取附件；新任务暂缓，已有传输继续。耗尽后确认清理该项再继续；限流、协议异常、未领取附件或清理失败仍暂停。目录/解析请求预算 90 秒，状态/清理 15 秒。反代应保留流式传输和控制请求的连接机会，不能只靠无限延长超时。

生产日志位置由宝塔 Node 项目或进程管理器配置。当前 Windows 开发实例的输出在 `D:\AppData\Local\Temp\music-tool-parallel-dev-20261019.log`，不是生产默认目录。有效票据的状态路径记为 `/api/music/download/:token/status`，附件为 `/:token`，查询参数脱敏，便于按请求阶段排查。

下载区可选音频、封面、歌词或全部。封面/歌词由服务端按 QQ/网易精确 ID 获取，不依赖音源脚本解析；仍使用相同 resolve、附件、状态与取消接口。服务端需要访问原平台元数据接口与图片 CDN，不需要额外插件或部署静态图片。封面最多 10MiB、歌词最多 1MiB、待领取资源总量最多 32MiB；没有某项资源返回 `ASSET_NOT_FOUND`/404，同批后续项目继续。

### 5. 绑定域名并反向代理

**网站 → 添加站点** → 填你的域名（纯静态站点即可，不需 PHP）

然后在该站点的 **反向代理** 中添加：

| 配置项 | 值 |
|---|---|
| 代理名称 | `music-tool` |
| 目标 URL | `http://127.0.0.1:8787` |
| 发送域名 | `$host` |

### 6. 申请 SSL

用宝塔的 Let's Encrypt 一键申请。反代目标保持 `http://127.0.0.1:8787` 即可，
SSL 在 Nginx 这一层终止。

### 7. 验证清单

- [ ] 首页能打开，样式正常（不是裸 HTML）
- [ ] 右上角深色模式切换有效
- [ ] 粘贴一个歌单链接能识别出平台
- [ ] 抓取 4000+ 首时**进度条在动**（若不动，见"SSE 被缓冲"）
- [ ] 导出 CSV 成功，中文不乱码
- [ ] 交集、仅 A、仅 B 各自 CSV / XLSX 导出正确；合并视图当前筛选范围正确
- [ ] 同页下方能显示音源目录、下载记录；可用源能返回有效音频附件
- [ ] 下载内容切换封面/歌词/全部后，单首和五个范围均正确入队；图片、UTF-8 LRC/TXT、中文文件名及取消状态正常
- [ ] 总/文件进度、成功绿色/失败红色、三组计数、解析/下载最高20路正常，默认5/3；重复添加跳过已有资源，刷新恢复及JSON导入后可继续未完成项

---

## 二、常见问题

### 502 Bad Gateway

按可能性排查：

1. **Node 项目没启动** —— 在 Node 项目面板看运行状态与日志
2. **启动文件填错** —— 必须是 `start.mjs`。若填了 `server/main.js` 而没设 `HOST=0.0.0.0`，服务只监听 `127.0.0.1`，Nginx 转不进来
3. **端口不一致** —— Node 项目端口与反代目标端口必须都是 `8787`
4. **没装依赖** —— `npm install --omit=dev` 是否执行过
5. **前端产物没传** —— 检查 `web/index.html` 是否存在

验证：

```bash
curl -I http://127.0.0.1:8787/
curl http://127.0.0.1:8787/api/health
# 期望：{"status":"ok"}
```

### 页面空白 / 只有 JSON

前端产物缺失，只有 API 在工作。

```bash
ls web/index.html          # release 布局
```

若不存在，本地重新 `pnpm build` 并上传。
若存在但仍不生效，检查启动日志里的 `webDist` 指向是否正确。

### 进度条不动，最后一次性跳出来（SSE 被缓冲）

程序已在 SSE 响应上设置 `X-Accel-Buffering: no`，正常情况下 Nginx 不会缓冲。

若仍有问题，在反向代理配置中追加：

```nginx
proxy_buffering off;
proxy_cache off;
proxy_read_timeout 300s;
```

> `proxy_read_timeout` 也建议放宽：网易云 4000+ 首需要约 21 次串行上游请求，
> 整体可能耗时 15 秒以上。

### 所有人一起被限流拦死（429）

这是 `TRUST_PROXY` 没启用的典型症状。检查：

```bash
tr '\0' '\n' < /proc/$(pgrep -f start.mjs | head -1)/environ | grep -E 'HOST|TRUST_PROXY'
```

期望看到 `HOST=0.0.0.0` 和 `TRUST_PROXY=1`。若没有，改用 `start.mjs` 启动。

### 导出文件名乱码或下载失败

程序用了 RFC 5987 的 `Content-Disposition: attachment; filename*=UTF-8''...`。
宝塔默认 Nginx 不会破坏该头。若出现乱码，检查是否装了额外改写的模块。

### 依赖安全提示

`npm install` 可能报告 `2 moderate severity vulnerabilities`。
这些来自 exceljs 的传递依赖，不影响本项目使用（不处理用户上传的文件）。

---

## 三、配置项速查

| 变量 | 宝塔下建议值 | 默认 | 说明 |
|---|---|---|---|
| `HOST` | `0.0.0.0` | `127.0.0.1` | `start.mjs` 已自动设置 |
| `PORT` | `8787` | `8787` | 需与反代目标一致 |
| `TRUST_PROXY` | `1` | 自动推测 | `start.mjs` 已自动设置 |
| `WEB_DIST` | 自动 | 自动定位 | 前端产物目录，`release/start.mjs` 会设为 `./web` |
| `RATE_LIMIT_MAX` | `120` | `120` | 每 IP 每分钟请求数 |
| `RATE_LIMIT_WINDOW_MS` | `60000` | `60000` | 限流窗口 |
| `CACHE_TTL_MS` | `7200000` | `7200000` | 上游结果缓存（2 小时）。调大能显著减少对音乐平台的请求 |
| `CACHE_MAX_ENTRIES` | `20` | `20` | 缓存条目上限 |
| `RATE_LIMIT_ENABLED` | `1` | `1` | 设为 `0` 关闭限流 |

**关于限流阈值**：120/分钟是按"一次完整流程 = 识别 2 次 + 抓取 2 次 + 比对 1 次 + 若干次导出"
估算的，给正常用户留了余量。调低容易误伤真实用户，调高则防不住脚本刷接口。

---

## 四、更新部署

```bash
# 本地
pnpm build

# 上传覆盖 release/ 目录（保留 node_modules 可省一次安装）
# 然后在宝塔 Node 项目面板点重启
```

若依赖有变化（`release/package.json` 的 dependencies 变了）：

```bash
cd /www/wwwroot/music-tool
npm install --omit=dev
```

---

## 五、上线前的必做项

1. **替换联系邮箱**（合规要求，页脚声明里必须是一个真实可达的地址）：

   ```bash
   VITE_CONTACT_EMAIL=you@example.com pnpm build
   ```

   > 这是**构建时**变量，改完必须重新打包并重启 Node 项目才生效。

2. **确认 `robots.txt` 已就位**：`ls web/robots.txt`

3. **想清楚要不要加访问门槛**。公开部署意味着任何人都能用你的服务器 IP 去请求音乐平台，
   风险与建议见 `README.md` 的「部署与合规」一节。
