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

## 一、推荐方式：本地打包 + 传产物

服务器上**不需要 pnpm、不需要构建工具链**，也就不会因为服务器少装一个编译工具而卡住。

### 1. 本地打包

```bash
# 打包前先设置联系邮箱（构建时变量，会写进前端产物）
VITE_CONTACT_EMAIL=you@example.com pnpm release
```

产物在 `release/`（约 1.1 MB）：

```
release/
├── package.json        ← 精简版，只含 6 个运行时依赖
├── start.mjs           ← 启动入口（已固化反代部署的默认值）
├── server/             ← 后端编译产物
├── shared/             ← 共享层产物
├── web/                ← 前端构建产物（index.html / robots.txt / assets）
└── 部署说明.txt        ← 给服务器上看的操作说明
```

### 2. 上传

把**整个 `release/` 目录**上传到服务器，例如 `/www/wwwroot/music-tool`。
不需要上传源码。

### 3. 装依赖并本地验证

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

---

## 二、备选方式：从源码部署

若确实需要在服务器上构建（例如要频繁改代码）：

```bash
cd /www/wwwroot/music_tool
npm i -g pnpm      # 服务器需要 pnpm
pnpm install
pnpm build
```

然后 Node 项目目录填 `apps/server`，启动文件填 `start.mjs`。

> ⚠️ **必须上传整个项目根目录，不能只传 `apps/`。**
> 这是 pnpm monorepo，缺任何一项都会构建失败：

| 缺什么 | 后果 |
|---|---|
| 根 `pnpm-workspace.yaml` | pnpm 不知道这是 monorepo，`workspace:*` 依赖直接报错 |
| 根 `package.json` | 没有 `build` 脚本 |
| 根 `pnpm-lock.yaml` | 依赖版本不确定 |
| 根 `tsconfig.base.json` | 每个子包都 `extends` 它，缺了 tsc 报错 |
| `packages/shared/` | `apps/server` 与 `apps/web` 都依赖它 |

需要上传：`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`tsconfig.base.json`、`apps/`、`packages/`
不需要上传：`node_modules/`、`dist/`、`release/`、`.trellis/`

---

## 三、常见问题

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

若不存在，本地重新 `pnpm release` 并上传。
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

### 关于"我能不能只传 apps/"

**不能。** `apps/server` 与 `apps/web` 都依赖 `packages/shared`
（`"@music-tool/shared": "workspace:*"`），且子包的 tsconfig 继承根的 `tsconfig.base.json`，
pnpm 的工作区配置也在根目录。

如果不想传整个 monorepo，用第一节的 `pnpm release` 方式 —— 那是专门为此准备的。

---

## 四、配置项速查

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

## 五、更新部署

```bash
# 本地
pnpm release

# 上传覆盖 release/ 目录（保留 node_modules 可省一次安装）
# 然后在宝塔 Node 项目面板点重启
```

若依赖有变化（`release/package.json` 的 dependencies 变了）：

```bash
cd /www/wwwroot/music-tool
npm install --omit=dev
```

---

## 六、其他项目也这样做

这个模式可以照搬到任何"Node 后端 + 前端构建产物"的项目上，要点四条：

1. **让 Node 服务自己托管前端产物**（Vite/React/Vue SPA 都适用），
   这样就是一个项目、一个端口、一个域名，不需要额外的静态站点

2. **本地构建、传产物** —— 服务器上不装构建工具链，部署快且不受服务器环境影响。
   ⚠️ 如果本地用 pnpm monorepo，打包脚本里必须把 workspace 依赖转成 `file:` 依赖：
   直接 `cp` 到 `node_modules/` 是没用的，`npm install` 会把它当"多余包"清掉，
   表现为启动时 `ERR_MODULE_NOT_FOUND`（本项目踩过这个坑）

3. **启动脚本里显式设 `HOST=0.0.0.0` 和 `TRUST_PROXY=1`** ——
   这两个是反代部署最容易漏、且报错现象最迷惑的配置

4. **前端一律用相对路径请求 API**（如 `/api/...`）——
   开发用 Vite proxy、生产用 Nginx 反代，代码无需区分环境

---

## 七、上线前的必做项

1. **替换联系邮箱**（合规要求，页脚声明里必须是一个真实可达的地址）：

   ```bash
   VITE_CONTACT_EMAIL=you@example.com pnpm release
   ```

   > 这是**构建时**变量，改完必须重新打包并重启 Node 项目才生效。

2. **确认 `robots.txt` 已就位**：`ls web/robots.txt`

3. **想清楚要不要加访问门槛**。公开部署意味着任何人都能用你的服务器 IP 去请求音乐平台，
   风险与建议见 `README.md` 的「部署与合规」一节。
