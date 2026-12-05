# Cloud delivery contract

## 1. Scope and trigger
Apply when changing CI, packaging, Git publication or checkout migration. The canonical checkout is E:/MyNewProjects/WebProjects/music-tool; origin is azurekiln2333/amusic-tool on GitHub. All project execution is cloud-only.

## 2. Commands
The cloud workflow runs `pnpm install --frozen-lockfile`, `pnpm --filter @music-tool/shared build`, `pnpm test`, `pnpm typecheck`, then `pnpm build`. The package manager comes from package.json. Local observation uses `gh pr checks`, `gh run view --log-failed`, Git metadata and file hashes only.

## 3. Contracts
`.github/workflows/ci.yml` triggers on main pushes, pull requests to main and manual dispatch. Jobs are cloud-guard -> verify -> package. Require GITHUB_ACTIONS=true, CI=true, RUNNER_ENVIRONMENT=github-hosted and nonempty GITHUB_RUN_ID/GITHUB_SHA.

The public package contains server/web/shared outputs and empty sources/. BUILD_INFO.txt records repository, source_sha, run_id, signing=unsigned-web-package and private_sources=excluded. The GitHub artifact contains the tar.gz and SHA256SUMS.txt. No production signing key or private source script is supplied.

Portable .agents/.claude/.codex/.pi configuration, Trellis .version, .developer, specs, tasks and journals are versioned. Session/runtime state, credentials, build output and raw private-source research stay ignored. Private data must be copied and hash-verified during migration.

## 4. Validation and error matrix
| Condition | Required result |
| --- | --- |
| Non-GitHub-hosted runner | cloud-guard fails; dependent jobs do not execute |
| Test/type error | verify fails; package does not execute |
| Missing server/shared/web/runtime files | package fails |
| Nonempty release/sources or prohibited signing/env file | package fails |
| Unhealthy API or missing served HTML | startup verification fails |
| Missing uploaded archive/checksum | artifact upload fails |
| Missing ignored user data at destination | old checkout is not deletable |

## 5. Good, base and bad cases
Good: merge a fully green PR, pull main to both checkouts, compare trees and privately retained files. Base: unsigned web package with source provenance and empty sources/. Bad: copying local release output into Git or claiming certificate equality for a package with no native signature.

## 6. Required cloud checks
All unit tests and package type checks run on GitHub. Six optional real-audio-prefix tests skip without their local fixtures; their absence does not prove live third-party source availability. Packaging verifies the production HTTP health endpoint and served HTML after installing production dependencies. Capture final SHA, run ID and job conclusions without downloading artifacts.

## 7. Wrong versus correct
Wrong: ignore an entire agent directory and attempt to re-include nested files while its parent stays excluded. Correct: ignore direct children, explicitly re-include required parent directories, exclude caches/secrets, then verify actual paths with `git check-ignore --no-index` and `git ls-files`.
