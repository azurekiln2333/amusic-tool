# CI Review — Cloud delivery (read-only)

Scope: `.github/workflows/ci.yml`, `package.json` scripts, `scripts/package-release.mjs` boundary, and live GitHub checks. No local build/test/install/analyzer run; no Git mutation.

## Verdict

**No blockers.** The reviewed PR revision is green on all jobs, PR is `MERGEABLE` / `CLEAN`, the public package boundary is enforced, and no secrets or AI attribution are present in the diff.

## Evidence (GitHub Actions, `gh`)

PR #1 `feat/music-download-group-export` → `main`, state OPEN, `mergeable=MERGEABLE`, `mergeStateStatus=CLEAN`.

Review snapshot (later commits require their own checks):

| Revision | Run ID | cloud-guard | Tests/typecheck | Build & verify package |
|---|---|---|---|---|
| `7817178` (reviewed HEAD) | 47509412829 | success | success | success |
| `b9ed600` | 47509180892 | success | success | success |
| `7eae4c5` | 47508403875 | success | success | success |

- Test totals on `7817178`: `packages/shared` 51 passed; `apps/server` 339 passed / 6 skipped. **390 passed, 6 skipped** — matches the claimed figure.
- The 6 skips are all in `apps/server/src/services/audio-metadata.test.ts` ("17 tests | 6 skipped"), local-fixture dependent. Expected on a hosted runner.

## Workflow assessment (`.github/workflows/ci.yml`)

- Triggers `push[main]`, `pull_request[main]`, `workflow_dispatch` — matches policy that PRs get checks.
- `permissions: contents: read`; `persist-credentials: false`; actions pinned to commit SHAs (`checkout`, `setup-node`) — good supply-chain hygiene.
- `cloud-guard` asserts `GITHUB_ACTIONS`, `CI`, `RUNNER_ENVIRONMENT=github-hosted` — enforces cloud-only execution.
- `verify` builds shared declarations before tests/typecheck — correct order for the workspace.
- `package` job's boundary assertions (`release/server/main.js`, `release/server/sources/guest-{host,prelude}.mjs`, `release/shared/dist/index.js`, `release/web/index.html`, empty `release/sources`, no `*.p12/.pfx/.jks/.keystore/.key/.env`) align with the outputs `package-release.mjs` declares as required.
- Empty `release/sources` is valid: the script only populates it under `--with-sources`; a default `pnpm build` (CI path) leaves it empty. The `test -z "$(find release/sources ...)"` assertion is therefore a real guard, not a tautology.
- Health/HTTP smoke (`/api/health`, `< !doctype html>`) plus provenance (`BUILD_INFO.txt` with `signing=unsigned-web-package`) and `SHA256SUMS.txt` are archived to the artifact. Matches the PRD release unit.

## Scripts (`package.json`)

- `build` → `scripts/package-release.mjs` (public, no private sources); `build:private` adds `--with-sources`. CI uses `pnpm build`, so the artifact stays public. `test`/`typecheck` fan out via `pnpm -r`. No local-only scripts invoked by CI.

## Repository hygiene

- No tracked secrets: `git ls-files` matches nothing for `*.p12|*.pfx|*.jks|*.keystore|*.key|.env|music-sources/|sources/`.
- `.gitignore` excludes `release/`, `node_modules/`, `.env*`, `/music-sources/`, `/sources/`.
- `.gitattributes` marks `pnpm-lock.yaml -diff linguist-generated` (why it shows as `Bin`) and `export-ignore`s `music-sources/` and `sources/` — consistent with the private-source exclusion rule.
- PR commits (`main..HEAD`) have no `Co-Authored-By` / `Generated with` / agent signature in bodies. (A literal scan hit only the word "agent" in the subject `chore(trellis): Track portable agent configuration and identity` — a false positive, not attribution.)

## PR diff scope note

`git diff --stat main...HEAD` is large (237 files, ~29.3k insertions) but reflects the source-audit baseline: it carries the prior uncommitted feature work (music download, grouped export, source runtime) plus portable agent config and CI. This is the intended preservation of dirty source per `prd.md`, not scope creep — but reviewers should confirm the feature commits are the reviewed baseline and that `pnpm-lock.yaml` changes are expected.

## Recommended (non-blocking) follow-ups

1. Merge is safe once PR checks finish; all three checks are SUCCESS on `7817178` and the PR is `CLEAN`. After merge, delete local + remote branch per policy.
2. When archiving this task, record run IDs `47509412829` (review snapshot), `47509180892`, `47508403875` and SHAs above as the cloud evidence required by `implement.md`.
3. Optional: add a `paths-ignore` for docs-only pushes to reduce CI minutes (not required; current setup is correct).

## Not done / out of scope

No local build, test, typecheck, install, or analyzer was run. No Git mutation performed. Untracked `research/source-audit.md` and `research/trellis-audit.md` were left untouched.
