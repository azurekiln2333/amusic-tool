# 签名策略调研（music-tool）

调研日期：2026-12-05。范围：只读检查本仓库、`E:/MyNewProjects/QFLIProjects/AGENTS.md`、`qflistudio-release`、`qflistudio-next`。未读取、复制或上传任何密钥材料。

## 结论

本产品当前**没有原生签名对象**。发布单元是 `scripts/package-release.mjs` 生成的 Node 服务端运行包（`release/` 目录 + tar.gz），不是 APK / HAP / APP / 安装器。因此本仓库的正式产物固定是**未签名的 Web 服务端包**，`docs/development.md` 按此记录，`BUILD_INFO.txt` 写 `signing=unsigned-web-package`。未来若增加原生安装包，正式签名只走私有仓 `qflistudio-release`，本仓库不存放密钥。

## 证据

| 事实 | 位置 |
|---|---|
| 发布脚本产出 `release/`（server、web、shared、可空 sources、start.mjs）与 `部署说明.txt`，七个步骤都没有签名动作 | `scripts/package-release.mjs:52/60/95/166/196/239/329` |
| 私有音源由 `--with-sources` 显式打包，公开包 sources 为空 | `scripts/package-release.mjs:74-90`、`pnpm build` vs `pnpm build:private`（`package.json:10-11`） |
| CI 产物仅 tar.gz + SHA256SUMS，`BUILD_INFO.txt` 记录 `signing=unsigned-web-package` | `.github/workflows/ci.yml` "Archive package and record provenance" |
| CI 显式拒绝包内出现 `*.p12`、`*.pfx`、`*.jks`、`*.keystore`、`*.key`、`.env` | `.github/workflows/ci.yml` "Verify the public package boundary" |
| 仓库无 Android/iOS/OHOS 工程文件，`apps/` 只有 `server`、`web` | `apps/` 目录 |
| CI 用 `pnpm test`、`pnpm typecheck`、`pnpm build` 做云验证 | `.github/workflows/ci.yml` `verify` / `package` 作业 |

## 父级规则

- `E:/MyNewProjects/QFLIProjects/AGENTS.md`：仓库不放签名密钥；正式签名由私有仓 `qflistudio-release` 统一完成；仓库 CI 只产出未签名或 debug 签名的包。
- `qflistudio-release/docs/development.md`「Configure Actions secrets」：密钥只存在于中央仓 Actions secrets；本机默认密钥根 `D:\Keystore`；脚本把密钥写入 runner 临时目录，`always()` 清理。
- `qflistudio-release/.github/workflows/sign-release.yml`：只在 `workflow_dispatch` 触发；`permissions: contents: read`（`sign` 作业需 `contents: write` 才能发布）；`Remove signing credentials` 步骤 `if: always()`。
- `qflistudio-release/docs/development.md`「Signing and verification behavior」：Android 现行签名者 SHA-256 必须与选定 keystore 证书摘要完全一致，签名者集合数量也一致；历史沿用链不替代现行签名者相等。
- `qflistudio-next/.github/workflows/app-installers.yml:6`：`No production signing key is used.`；`SIGNING_STATE` 分别记录 unsigned / ad-hoc / debug 测试签名。

## 证书一致性对本仓库的含义

**当前不适用，且不需要引入。** 理由：一致性校验的前提是存在可比较的签名对象（APK 当前签名者、OHOS bundleName/发布 profile）。本仓库产物是未签名的 Node 运行包，比较对象不存在。声称"已对齐证书一致性"在本仓库没有验证载体。

**未来适用条件**（全部满足才启用）：

1. 存在原生安装包或二进制产物（例如 Android/harmonyOS 外壳、桌面安装器）。
2. `qflistudio-release` 的 `apps.json` 为本产品新增条目（当前 16 个条目中没有 music-tool，`apps.json:1-100`）。
3. 源仓提供 `.github/release-artifacts.json`（`schema: 1`、`branch`、`android.workflow`、`android.artifact`、`android.files`、`android.applicationId`，有 OHOS 时还要 `ohos.*`），字段校验见 `qflistudio-release/scripts/release.py:169-220`。
4. 正式签名的证书在 `qflistudio-release` 中央 secrets 中配置，签名后按上表规则校验当前签名者摘要。

在这些条件满足前，本仓库不提交签名配置、不创建签名工作流、不伪造证书一致性声明。

## 本仓库执行规则

- 正式产物：`pnpm build` 生成的未签名 Web 服务端包，仅在 GitHub Actions 产出，保留 30 天。
- 私有音源：只在本地 `music-sources/`；`pnpm build:private` 的含源包不得上传公开 Release、公开仓库或 Actions 产物。
- 密钥：任何人不得写入仓库、Release、Actions 产物、日志或临时目录。CI 已有边界检查，新增工作流必须沿用同样的拒绝规则。
- 制品溯源：`BUILD_INFO.txt` 记录 `repository`、`source_sha`、`run_id`、`signing`、`private_sources`，与 `SHA256SUMS.txt` 一并归档。
