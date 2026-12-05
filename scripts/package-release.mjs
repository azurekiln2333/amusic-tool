/**
 * 发布打包脚本：把生产运行所需的一切组装到 `release/` 目录。
 *
 * 目标：服务器上**不需要 pnpm、不需要 monorepo、不需要构建工具链**，
 * 本地构建完把 `release/` 传上去就能跑。
 *
 * 为什么不用 Node 打包器（esbuild/tsup）打成一个 bundle：
 * fastify 与 exceljs 有动态 require 与可选依赖，强行打包容易在运行时
 * 才暴露「某个模块找不到」的问题，且错误信息难以理解。
 * 直接复制产物 + 用 npm 装生产依赖，结构透明、出问题好排查。
 *
 * 产物结构：
 *   release/
 *   ├── package.json          ← 精简版，只含运行时依赖
 *   ├── start.mjs             ← 启动入口（已固化反代部署的默认值）
 *   ├── server/               ← 后端编译产物
 *   ├── node_modules/         ← 生产依赖（由 npm 安装）
 *   ├── web/                  ← 前端构建产物
 *   ├── sources/              ← 普通构建为空，自用构建才放私有音源
 *   └── 部署说明.txt
 *
 * 用法：pnpm build（不含私有音源）；pnpm build:private（自用部署）
 */

import { execSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = join(root, 'release');
const args = process.argv.slice(2).filter((arg) => arg !== '--');
if (args.some((arg) => arg !== '--with-sources')) {
  throw new Error('未知打包参数；私有部署请使用 pnpm build:private');
}
const includeSources = args.includes('--with-sources');
const sourceRoot = resolve(process.env.SOURCES_DIR?.trim() || join(root, 'music-sources'));

/** 执行命令并在失败时终止 */
function run(command, cwd = root) {
  process.stdout.write(`\n$ ${command}\n`);
  execSync(command, { cwd, stdio: 'inherit' });
}

function step(message) {
  process.stdout.write(`\n=== ${message} ===\n`);
}

// ---------------------------------------------------------------------------
// 1. 构建
// ---------------------------------------------------------------------------
step('构建 shared / server / web');
run('pnpm -F @music-tool/shared build');
run('pnpm -F @music-tool/server build');
run('pnpm -F @music-tool/web build');

// ---------------------------------------------------------------------------
// 2. 校验产物
// ---------------------------------------------------------------------------
step('校验构建产物');
const required = [
  ['packages/shared/dist/index.js', '共享层产物'],
  ['apps/server/dist/main.js', '后端入口'],
  ['apps/server/dist/sources/guest-host.mjs', '音源运行时'],
  ['apps/server/dist/sources/guest-prelude.mjs', '音源运行环境'],
  ['apps/web/dist/index.html', '前端首页'],
  ['apps/web/dist/robots.txt', '爬虫配置'],
];
for (const [rel, label] of required) {
  if (!existsSync(join(root, rel))) {
    console.error(`\n✗ 缺少${label}: ${rel}`);
    console.error('  构建未成功，请先排查上面的构建输出。');
    process.exit(1);
  }
  const size = readFileSync(join(root, rel)).length;
  console.log(`  ✓ ${label.padEnd(12)} ${rel} (${size} B)`);
}

// 公开构建不读取本地音源；只有显式自用构建才检查并打包私有文件。
let sourceManifest = [];
if (includeSources) {
  const { SOURCE_MANIFEST, findMissingSources } = await import(
    pathToFileURL(join(root, 'apps/server/dist/sources/manifest.js')).href
  );
  const missingSources = findMissingSources(sourceRoot);
  if (missingSources.length > 0) {
    throw new Error(`缺少自用音源脚本：${missingSources.map((entry) => entry.relativePath).join('、')}`);
  }
  sourceManifest = SOURCE_MANIFEST;
}

// ---------------------------------------------------------------------------
// 3. 组装 release/
// ---------------------------------------------------------------------------
step('组装 release 目录');
// 仅重建本脚本生成的子目录，保留已安装依赖、本地配置及其他用户文件。
const generatedDirectories = ['server', 'web', 'shared', 'sources'].map((name) => join(releaseDir, name));
for (const target of [releaseDir, ...generatedDirectories]) {
  const resolved = existsSync(target) ? realpathSync(target) : resolve(target);
  const fromRoot = relative(root, resolved);
  if (fromRoot === '' || fromRoot.startsWith('..') || isAbsolute(fromRoot)
    || (existsSync(target) && lstatSync(target).isSymbolicLink())) {
    throw new Error(`拒绝清理异常发布路径：${target}`);
  }
}
mkdirSync(releaseDir, { recursive: true });
for (const target of generatedDirectories) {
  rmSync(target, { recursive: true, force: true });
}

/** 复制目录内容（不含源目录本身的多余层级） */
function copyDir(from, to) {
  cpSync(join(root, from), join(releaseDir, to), {
    recursive: true,
  });
}

// 后端产物 + 共享层产物（保持 node_modules/@music-tool/shared 的路径预期）
copyDir('apps/server/dist', 'server');
copyDir('apps/web/dist', 'web');

// 只提取清单中的脚本，英文路径固定，原始内容逐文件校验。
mkdirSync(join(releaseDir, 'sources'), { recursive: true });
for (const entry of sourceManifest) {
  const source = join(sourceRoot, entry.relativePath);
  const destination = join(releaseDir, 'sources', entry.relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination);
  if (!readFileSync(source).equals(readFileSync(destination))) {
    throw new Error(`音源复制校验失败：${entry.relativePath}`);
  }
}
console.log(includeSources
  ? `  自用包：包含 ${sourceManifest.length} 个私有音源，副本与原文件字节一致；请勿公开发布此包`
  : '  公开包：不包含私有音源脚本');

// 共享层：作为 file: 依赖声明，由 npm 自己安装到 node_modules
//
// 为什么不能直接 cpSync 到 node_modules/@music-tool/shared：
// npm install 会清理「不在 package.json dependencies 里」的包，
// 手工放进去的目录会静默消失（表现为启动时报 ERR_MODULE_NOT_FOUND）。
// 先放到 release 内的独立目录，再用 file: 引用，才能被 npm 正确管理。
mkdirSync(join(releaseDir, 'shared'), { recursive: true });
cpSync(join(root, 'packages/shared/dist'), join(releaseDir, 'shared/dist'), {
  recursive: true,
});
writeFileSync(
  join(releaseDir, 'shared/package.json'),
  JSON.stringify(
    {
      name: '@music-tool/shared',
      version: '0.1.0',
      type: 'module',
      main: './dist/index.js',
      exports: { '.': { import: './dist/index.js', default: './dist/index.js' } },
    },
    null,
    2,
  ) + '\n',
  'utf8',
);

// ---------------------------------------------------------------------------
// 4. 生成精简 package.json（只含运行时依赖）
// ---------------------------------------------------------------------------
step('生成运行时 package.json');
const serverPkg = JSON.parse(readFileSync(join(root, 'apps/server/package.json'), 'utf8'));
const runtimeDeps = { ...serverPkg.dependencies };
// 共享层改为 file: 引用本地目录，让 npm 自己安装（见上方注释）
runtimeDeps['@music-tool/shared'] = 'file:./shared';

const releasePkg = {
  name: 'music-tool-release',
  version: serverPkg.version,
  private: true,
  type: 'module',
  description: includeSources ? '跨平台歌单比对工具（含私有音源的自用运行包）' : '跨平台歌单比对工具（不含音源脚本的运行包）',
  main: './server/main.js',
  scripts: {
    start: 'node start.mjs',
  },
  dependencies: runtimeDeps,
  engines: { node: '>=20' },
};

writeFileSync(
  join(releaseDir, 'package.json'),
  JSON.stringify(releasePkg, null, 2) + '\n',
  'utf8',
);
console.log(`  运行时依赖 ${Object.keys(runtimeDeps).length} 个: ${Object.keys(runtimeDeps).join(', ')}`);

// ---------------------------------------------------------------------------
// 5. 生成启动脚本
// ---------------------------------------------------------------------------
step('生成启动脚本');

/*
 * 注意：下面用普通字符串拼接而非模板字符串，
 * 因为要生成的脚本里本身就包含 `${...}` 插值表达式，
 * 若用模板字符串写，它们的求值时机与本意不符（会被外层脚本提前求值）。
 */
const startScript =
  [
    '/**',
    ' * 生产启动脚本。',
    ' *',
    ' * 用法：node start.mjs',
    ' *',
    ' * 已为「反向代理部署」（宝塔 Nginx / 云 LB）固化两个关键默认值：',
    ' * - HOST=0.0.0.0     让 Nginx 能转发进来（否则只监听 127.0.0.1，反代 502）',
    ' * - TRUST_PROXY=1    让限流识别真实访客 IP（否则全站用户算成同一个人，一起被拦）',
    ' *',
    ' * 两者都可被显式环境变量覆盖。',
    ' */',
    '',
    "import { dirname, join } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    '',
    'const here = dirname(fileURLToPath(import.meta.url));',
    '',
    '// 指定前端产物位置：发布包布局下是 ./web，与源码树的相对位置不同',
    "process.env.WEB_DIST = process.env.WEB_DIST || join(here, 'web');",
    "process.env.SOURCES_DIR = process.env.SOURCES_DIR?.trim() || join(here, 'sources');",
    '',
    "process.env.HOST = process.env.HOST?.trim() || '0.0.0.0';",
    "if (process.env.TRUST_PROXY === undefined || process.env.TRUST_PROXY.trim() === '') {",
    "  process.env.TRUST_PROXY = '1';",
    '}',
    '',
    "await import('./server/main.js');",
    '',
  ].join('\n');
writeFileSync(join(releaseDir, 'start.mjs'), startScript, 'utf8');

// ---------------------------------------------------------------------------
// 6. 部署说明
// ---------------------------------------------------------------------------
step('生成部署说明');
const readme = `跨平台歌单比对工具 — 生产运行包
================================================

这是 pnpm ${includeSources ? 'build:private' : 'build'} 生成的部署目录。
${includeSources ? '本包包含私有音源，仅用于自用服务器部署，不要上传公开仓库或公开 Release。' : '本包不包含音源脚本；音频下载需另行通过 SOURCES_DIR 接入本地私有音源。'}
部署到自己的服务器时，上传本目录全部内容即可。
apps/ 与 packages/ 是源码目录，不需要上传；服务器上不需要 pnpm、不需要构建。

【第一步】安装生产依赖

    cd 本目录
    npm install --omit=dev

  说明：这一步只装运行时的 Node 依赖（fastify / exceljs 等），
  大约几十 MB。之后重复部署如果依赖没变过，可以跳过。

【第二步】启动服务

    node start.mjs

  默认监听 0.0.0.0:8787。

  想换端口：PORT=9000 node start.mjs

【第三步】宝塔里配置

  Node 项目：
    - 项目目录：本目录
    - 启动文件：start.mjs
    - 端口：    8787
    - Node 版本：20 或以上

  反向代理：把域名转发到 http://127.0.0.1:8787

【验证】

    curl http://127.0.0.1:8787/api/health
    期望输出：{"status":"ok"}

    浏览器打开域名，首页应正常显示。

【可选环境变量】

    PORT                    监听端口，默认 8787
    HOST                    监听地址，默认 0.0.0.0
    TRUST_PROXY             反代后识别真实 IP，默认 1
    RATE_LIMIT_MAX          每 IP 每分钟请求上限，默认 120
    RATE_LIMIT_WINDOW_MS    限流窗口毫秒，默认 60000
    CACHE_TTL_MS            上游结果缓存毫秒，默认 7200000（2 小时）
    CACHE_MAX_ENTRIES       缓存条目上限，默认 20
    RATE_LIMIT_ENABLED      设为 0 关闭限流
    MUSIC_ENABLED           设为 0 关闭音频、封面和歌词下载，歌单和表格功能保留
    SOURCES_DIR             音源脚本目录，默认本发布包的 sources/

【排查】

  502：
    1) Node 项目是否在运行
    2) 启动文件是否为 start.mjs
    3) 端口是否与反代目标一致（都应是 8787）
    4) curl 本机 8787 是否通

  页面空白 / 只有 JSON：
    前端产物缺失。确认本目录下有 web/index.html。

  所有人一起被限流（429）：
    TRUST_PROXY 没生效。用 start.mjs 启动即可（它默认设为 1）。

  进度条不动：
    程序已设置 X-Accel-Buffering: no。若仍有问题，
    在反向代理配置里加 proxy_buffering off;

【重要】关于合规

  本工具通过各平台公开接口读取歌单，仅供学习交流、非商业用途。
  部署前请确认：
    1) 页脚的联系邮箱是真实可达的地址
       （需在**本地构建时**设置 VITE_CONTACT_EMAIL 后重新打包，
        见项目 README）
    2) 站点无广告、无付费、无导流
    3) 已了解接口可能随时失效、IP 可能被封的风险

完整说明见项目仓库的 README.md 与 docs/deploy-baota.md
`;
writeFileSync(join(releaseDir, '部署说明.txt'), readme, 'utf8');

// ---------------------------------------------------------------------------
// 7. 汇总
// ---------------------------------------------------------------------------
step('完成');
function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else if (entry.isFile()) total += readFileSync(full).length;
  }
  return total;
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`  唯一部署目录: ${releaseDir}`);
console.log(`  server/     ${kb(dirSize(join(releaseDir, 'server')))}`);
console.log(`  web/        ${kb(dirSize(join(releaseDir, 'web')))}`);
console.log(`  shared/     ${kb(dirSize(join(releaseDir, 'shared')))}`);
console.log(`  sources/    ${kb(dirSize(join(releaseDir, 'sources')))}`);
console.log('');
console.log('  下一步：把整个 release/ 目录上传到服务器，然后按「部署说明.txt」操作。');
console.log('  apps/ 与 packages/ 是源码目录，其中的 dist/ 是构建中间产物，无需选择或上传。');
console.log('');
