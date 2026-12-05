<!-- TRELLIS:START -->
# Trellis Instructions

These instructions are for AI assistants working in this project.

This project is managed by Trellis. The working knowledge you need lives under `.trellis/`:

- `.trellis/workflow.md` — development phases, when to create tasks, skill routing
- `.trellis/spec/` — package- and layer-scoped coding guidelines (read before writing code in a given layer)
- `.trellis/workspace/` — per-developer journals and session traces
- `.trellis/tasks/` — active and archived tasks (PRDs, research, jsonl context)

If a Trellis command is available on your platform (e.g. `/trellis:finish-work`, `/trellis:continue`), prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:
- `.agents/skills/` — reusable Trellis skills
- `.codex/agents/` — optional custom subagents

Managed by Trellis. Edits outside this block are preserved; edits inside may be overwritten by a future `trellis update`.

<!-- TRELLIS:END -->

# Project policy (music-tool)

These rules are versioned so a fresh clone on any machine keeps them. They follow the QFLI product workspace rules in `E:/MyNewProjects/QFLIProjects/AGENTS.md` and repeat the ones this repository must enforce on its own.

## Repository identity

- Canonical checkout: `E:/MyNewProjects/WebProjects/music-tool`. Every new clone of this project is created there.
- GitHub is the sole remote: `https://github.com/azurekiln2333/amusic-tool`. Both the fetch and push URL point at it. No other remote is added.
- `main` on GitHub is the integration source. Compare local, destination, and GitHub trees after any migration.

## Cloud-only execution
- Do not run builds, tests, type checks, analyzers, packaging, or dependency installation on a local PC. `pnpm install`, `pnpm dev`, `pnpm build`, `pnpm build:private`, `pnpm test`, and `pnpm typecheck` run only on GitHub-hosted runners.
- Do not create `node_modules` from scratch, `release/`, `dist/`, coverage, logs, or build caches for validation. Local work is limited to source and text editing, Git metadata, and file hashes.
- Read CI results with GitHub CLI: `gh run list --branch main`, `gh pr checks`, `gh run view <run-id> --log-failed`. Do not ask another person to read logs that `gh` can return.

## Branches, commits, and pull requests

- `main` is the only long-lived branch. Changes to code, workflows, or scripts go to a feature branch and a pull request. Only documentation and Trellis records may be pushed to `main` directly.
- Merge a pull request only after every check on it succeeds. After the merge, delete the local and remote branch.
- Commit after each coherent change. Use Conventional Commits: `type(scope): subject`, English imperative, subject line within 72 characters.
- Never add AI attribution: no `Co-Authored-By`, no `Generated with` line, no agent signature in commit messages or pull request bodies.
- Check `git status` before each commit and stage only the files of that change. Preserve other agents' uncommitted work in a shared checkout.
- Push each completed commit to GitHub and inspect the resulting cloud checks. Report the source SHA and run ID after every required job succeeds.
- Keep `pull_request` in the trigger list of build and test workflows so pull requests get checks.

## Source, artifacts, and secrets

- The public repository contains program source, tests, Trellis tasks, specs, journals, and portable agent configuration. It excludes dependencies, build output, runtime state, sessions, logs, downloaded media, and private music sources.
- `music-sources/` and `pnpm build:private` output stay local. A package with private sources is never uploaded to a public release, a public repository, or a workflow artifact.
- Never commit signing keys, keystores, certificates, passwords, tokens, or machine-specific overrides. `ci.yml` rejects `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.key`, and `.env` inside the package.
- Do not delete or hide existing user-facing features when refactoring. Compare the old and new feature lists before replacing a page.
- Change only the requested behavior. Keep unrelated UI, layout, copy, defaults, APIs and feature entries unchanged.

## Herdr collaboration

- Use `gpt-6-astra` with `ultra` reasoning for the coordinator and `newapi/gpt-6.1-sol` with `max` thinking for four Pi workers.
- Run a separate Pi watchdog on `newapi/deepseek-v4.1-flash`. It monitors abnormal stopped sessions and the 100-turn limit; renew Pi sessions before the limit and replay the complete assignment and progress.
- On rate limits, disconnections or upstream failures, renew and retry the affected Pi up to three times. If it still fails, use `newapi/deepseek-v4.1-flash` for that assignment. Restore `gpt-6.1-sol` for a new assignment.
- The watchdog sends `continue` to a coordinator stopped by an error. It must not interrupt healthy active work or repeatedly replay an already handled error.
- Give each worker explicit file ownership and the same scope, cloud-only and preservation rules.

## Release and signing

- The release unit is the unsigned web server package produced by `pnpm build` in GitHub Actions: `release/` plus a tar.gz with `SHA256SUMS.txt` and `BUILD_INFO.txt` (`signing=unsigned-web-package`).
- This repository holds no signing material. If a native installable package is added later, production signing happens only in the private `qflistudio-release` repository, which requires an `apps.json` entry and a `.github/release-artifacts.json` manifest in this repository.
- Certificate-consistency details and the conditions for enabling signing are recorded in the signing policy section of `docs/development.md`.

## Local layout and cleanup

- Temporary files, worktrees, and repository copies live only under `E:/MyNewProjects/Temp/<repo>-<purpose>-<YYYYMMDD>`. Never place them in the repository root, the workspace directory, or the user profile.
- After checks pass and a pull request is merged into `main`, move temporary worktrees to `E:/MyNewProjects/Temp/ARecyclerBin/` with `git worktree move`. Do not delete files that belong to the user.
- Coordinate repository ownership and handoff through Herdr. Do not revert another agent's work.
- Temporary signing artifacts are removed by the private signing workflow's `always()` step. This repository never materializes credentials on a runner.
- Development, CI, packaging, and signing records belong in `docs/development.md`. `README.md` stays user-facing.
