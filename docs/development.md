# Development and delivery

This guide is for maintainers of the music-tool repository. It covers cloud validation, the release package, signing limits, and acceptance evidence. User-facing usage stays in [README.md](../README.md) and [docs/deploy-baota.md](./deploy-baota.md).

## Repository identity

- Canonical checkout: `E:/MyNewProjects/WebProjects/music-tool`. Every new clone of this project is created there.
- GitHub is the sole remote: `https://github.com/azurekiln2333/amusic-tool`. Both the fetch and push URL point at it. No other remote is added.
- `main` on GitHub is the integration source. Compare local, destination, and GitHub trees after any migration.

## Repository layout

| Path | Contents |
|---|---|
| `apps/web/` | Vue 3 + Vite front end |
| `apps/server/` | Fastify back end, upstream adapters, private-source runtime |
| `packages/shared/` | Shared types, normalization, and matching algorithm |
| `scripts/package-release.mjs` | Release assembly into `release/` |
| `scripts/copy-source-runtime.mjs` | Copies the source runtime into `apps/server/dist/sources/` |
| `.github/workflows/ci.yml` | The only validation and packaging workflow |
| `.trellis/` | Tasks, specs, journals, workflow |

## Cloud-only execution

Every check, build, and package runs on GitHub-hosted `ubuntu-24.04` runners. On a local PC, maintainers and agents edit source and read Git or GitHub metadata. They do not install dependencies, build, type-check, or package.

Read results with GitHub CLI:

```bash
gh run list --branch main
gh pr checks <pr-number>
gh run view <run-id> --log-failed
```

The `cloud-guard` job asserts `GITHUB_ACTIONS=true`, `CI=true`, `RUNNER_ENVIRONMENT=github-hosted`, and a present `GITHUB_RUN_ID` and `GITHUB_SHA` before any other job starts.

## Workflow triggers and jobs

`ci.yml` runs on pushes to `main`, on every pull request targeting `main`, and on manual dispatch.

| Job | What it proves |
|---|---|
| `cloud-guard` | The workflow is executing in a GitHub-hosted context |
| `verify` | Installs the `packageManager` version from `package.json`, runs `pnpm install --frozen-lockfile`, builds `@music-tool/shared`, then runs `pnpm test` and `pnpm typecheck` |
| `package` | Runs `pnpm build`, checks the public package boundary, installs production dependencies inside `release/`, starts the server, and calls `/api/health` |

`ci.yml` has three jobs: the guard, `verify`, and `package`. Actions are pinned by commit SHA (`actions/checkout`, `actions/setup-node`, `actions/upload-artifact`). A dependency upgrade changes the pin and the lockfile together in one pull request.

## Release package

`pnpm build` runs `scripts/package-release.mjs`, which:

1. Builds `@music-tool/shared`, `@music-tool/server`, and `@music-tool/web`.
2. Verifies required build outputs, including `apps/server/dist/sources/guest-host.mjs` and `guest-prelude.mjs`.
3. Assembles `release/` with `server/`, `web/`, `shared/`, `sources/`, `start.mjs`, a runtime-only `package.json`, and `部署说明.txt`.
4. Prints directory sizes for each part.

`pnpm build:private` adds private source scripts from `SOURCES_DIR` or `music-sources/` and byte-compares every copy. That package is for private server deployment only. It is never uploaded to a public release, a public repository, or a workflow artifact.

The `package` job rejects a package that contains private sources, signing material (`*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.key`), or `.env`. It then installs runtime dependencies and checks the HTTP startup path.

## Signing policy

The release artifact is an unsigned web server package. `release/` has no native installer, APK, HAP, APP, or code signature, so the repository has no production certificate to compare against. The provenance file records this explicitly:

```text
repository=<owner>/<repo>
source_sha=<commit>
run_id=<run>
signing=unsigned-web-package
private_sources=excluded
```

Rules:

- No signing key, keystore, certificate, password, or token is stored in this repository, its releases, its workflow artifacts, or its logs.
- If a native installable package is added later, production signing runs only in the private `qflistudio-release` repository. It requires an `apps.json` entry for this product and a `.github/release-artifacts.json` manifest with `schema: 1`, the pinned `branch`, the platform workflow, the artifact-name glob, the file globs, and the application ID.
- Certificate consistency applies only once such a package exists: the current signer digest must equal the digest of the certificate selected in the central signing repository, including signer-set cardinality. A historical lineage does not substitute for current signer equality.
- Do not claim a signed or certificate-consistent build while the artifact is the unsigned web package.

### Signing policy research record

- The recovery research note is `.trellis/tasks/12-05-github-workspace-migration/research/signing-policy.md`.
- Trellis archives a completed task to `.trellis/tasks/archive/<YYYY-MM>/<task-dir>/` (`task.py archive`, `task_store.py:1453`). After archive, the same note is at `.trellis/tasks/archive/2026-12/12-05-github-workspace-migration/research/signing-policy.md`. This section stays valid in either location.

Full evidence, including the files inspected in `qflistudio-release` and `qflistudio-next`, is recorded in the migration task's `research/signing-policy.md`. Completed task records are retained under `.trellis/tasks/archive/YYYY-MM/`.

## Acceptance evidence

Record these items in the Trellis task when a release is accepted:

| Item | Where it comes from |
|---|---|
| Source commit | `git rev-parse HEAD` on `main` |
| Workflow run | `gh run list --branch main`, or the run link |
| Job conclusions | `gh run view <run-id>` |
| Package checksum | `SHA256SUMS.txt` in the workflow artifact |
| Package provenance | `BUILD_INFO.txt` in the workflow artifact |
| Signing state | `signing=unsigned-web-package` |
| Private sources | confirmed `private_sources=excluded` |

A change is accepted when every job on the merged `main` commit succeeds and the artifact contains the provenance and checksum files. Test results stay on GitHub. Downloaded artifacts are not kept in a local checkout.

## Branches and pull requests

Code, workflow, and script changes go to a feature branch and a pull request with `pull_request` checks. Documentation and Trellis records may be pushed to `main` directly. Merge only after all checks pass, then delete the local and remote branch. `main` is the only long-lived branch.

## Temporary files

Temporary worktrees, repository copies, and reports live under `E:/MyNewProjects/Temp/music-tool-<purpose>-<YYYYMMDD>`. After a change is merged and accepted, move temporary worktrees to `E:/MyNewProjects/Temp/ARecyclerBin/`. Do not delete user-owned files.
