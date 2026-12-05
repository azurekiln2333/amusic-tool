# Portable-config ignore audit (read-only, refreshed)

Scope: review of the **current** `.gitignore` and `.trellis/.gitignore` after the coordinator's rewrite, plus the resulting commit `b9ed600 chore(trellis): Track portable agent configuration and identity`.

Method: `Get-Content`, `git check-ignore -v`, `git check-ignore -v --no-index`, `git status --porcelain -uall`, `git ls-files`. No Git mutations, no builds/tests/install.

> Earlier revision of this file reported `.trellis/.developer` as still ignored. That content is obsolete — the rule was removed and the file is now tracked. Every finding below reflects the current files.

## Verdict

Both ignore files meet the requirement set. Portable agent configuration is trackable, `.trellis/.developer` is versioned, and no cache or credential path is accidentally trackable. No blocking finding remains.

Committed as `b9ed600`: 116 files under `.agents`, `.claude`, `.codex`, `.pi`, plus `.trellis/.developer`.

## 1. `.trellis/.gitignore`

First lines now read:

```
# The developer identity is versioned by explicit project policy.

# Current task pointer (each dev works on different task)
.current-task
```

- No `.developer` rule remains. Verified:
  - `git check-ignore -v .trellis/.developer` → no match, **exit 1** (not ignored)
  - `git ls-files --error-unmatch .trellis/.developer` → resolves, i.e. **tracked**
  - `git status` reports it neither as `??` nor as `!!`
- `/local/developer` (machine-local override) is also gone; that override is now served by the root file's `*.local` / `*.local.json` / `*.local.toml` family instead. No gap.
- Everything else is unchanged and behaving: `.current-task`, `.runtime/`, `.ralph-state.json`, `.agents/`, `.agent-log`, `.session-id`, `.plan-log`, `*.tmp`, `.backup-*`, `*.new`, `**/__pycache__/`, `**/*.pyc`.

Ignored entries remaining under `.trellis/` — all correct: `.trellis/.runtime/`, `.trellis/scripts/common/__pycache__/`, `.trellis/tasks/10-19-music-source-download/research/` (private source research). The journal `.trellis/workspace/lichengyu/journal-1.md` is tracked, matching policy.

## 2. `.gitignore` (root)

Section "Dependencies and generated output": `node_modules/`, `dist/`, `release/`, `cloud-artifacts/`, `.vite/`, `*.tsbuildinfo`, `coverage/`, `.cache/`, `**/__pycache__/`, `*.pyc`. The `**/__pycache__/` and `*.pyc` rules moved here from `.trellis/.gitignore`, which is fine — they apply repo-wide now and were verified to still cover `.trellis/scripts/common/__pycache__/`.

Machine-local: `.env`, `.env.*`, `!.env.example`, `*.local`, `*.local.json`, `*.local.toml`. Local overrides for every agent tool are covered by the three suffix patterns, including `settings.local.json`, `config.local.toml`, and any `*.local.json`.

Private sources: `/music-sources/`, `/sources/`, `/音源接口/`, and the research path under the download task.

Portable scaffolding — `dir/*` plus explicit `!` re-includes, the correct idiom (ignoring the directory itself would kill every negation):

| Path | Rule |
| --- | --- |
| `.agents/skills/**` | `.agents/*` then `!.agents/skills/` |
| `.claude/{agents,commands,hooks,skills}/**`, `.claude/settings.json` | explicit `!` lines |
| `.codex/{agents,hooks}/**`, `.codex/hooks.json`, `.codex/config.toml` | explicit `!` lines |
| `.pi/{agents,extensions,prompts}/**`, `.pi/settings.json` | explicit `!` lines |

Checked with `git check-ignore -v --no-index`; the four requested paths all return **exit 1 (not ignored)**:

```
git check-ignore -v .trellis/.developer .claude/hooks/session-start.py \
    .codex/hooks/session-start.py .pi/extensions/trellis/index.ts   → exit 1, no output
```

Spot checks that returned **not** ignored, confirming discoverability: `.agents/skills/trellis-start/SKILL.md`, `.claude/agents/trellis-check.md`, `.codex/agents/trellis-check.toml`, `.pi/prompts/trellis-start.md`.

Note on the negation form: `!.claude/settings.json` etc. still report as "IGNORED <= !.claude/settings.json" from `git check-ignore`, which is the expected display for a negated match (it is the rule that un-ignores, so the path is trackable). `git status` confirms `.claude/settings.json`, `.codex/config.toml`, and `.pi/settings.json` were committed rather than skipped.

`.cursor/`, `.trae/`, `.zcode/` are deliberately excluded wholesale with a one-line rationale ("privately preserved during migration"). Verified: `.cursor/hooks.json`, `.trae/hooks.json`, `.zcode/config.json` all → IGNORED. This is an intentional scope decision, not an oversight; those platforms still receive Trellis context through `.agents/`.

Runtime state and credentials:

```
**/sessions/  **/logs/  **/auth.json  **/credentials.json
.agent-log  .session-id  .ralph-state.json
*.p12  *.pfx  *.jks  *.keystore  *.key
```

The wildcard forms replace the earlier per-platform enumeration and are strictly better: new tool directories are covered without editing the file. Verified: `.claude/sessions/x` → `**/sessions/`; `x/auth.json` → `**/auth.json`; `x/credentials.json` → `**/credentials.json`; `x/keystore.key` → `*.key`; `x/a.p12` → `*.p12`; `cloud-artifacts/x` → `cloud-artifacts/`.

The previous note that `*.key` / `*.pem` were unignored is resolved for `.key` (now covered) and consistent for the rest: `*.p12`, `*.pfx`, `*.jks`, `*.keystore` are all excluded, matching the CI gate in `ci.yml`. `*.pem` is still not listed, but the policy states no signing material lives in this repository, so the CI gate remains the backstop.

## 3. Remaining low-severity notes (non-blocking)

1. `!.agents/skills/` tracks the whole `skills/` subtree, while `.claude`, `.codex` and `.pi` re-include specific subdirectories. Verified that anything else dropped into `.agents/` still falls under `.agents/*` (e.g. `.agents/notes.txt` → IGNORED), so the exposure is confined to `skills/`. Acceptable; narrowing to `.agents/skills/*` plus per-skill negations would only matter if non-portable state ever lands there.
2. `docs/development.md`, `.trellis/tasks/12-05-github-workspace-migration/research/{signing-policy,source-audit,trellis-audit}.md`, and the `AGENTS.md` policy section remain uncommitted working-tree changes. They are trackable, not ignored — they simply await their own commit.
3. `AGENTS.md` still names the canonical checkout `E:/MyNewProjects/WebProjects/music-tool` while this tree is `D:/MyOtherNewProj/music_tool`. Documentation accuracy only; it has no effect on ignoring.

## 4. Summary

| Check | Result |
| --- | --- |
| `.trellis/.gitignore` has no `.developer` rule | pass |
| `.trellis/.developer` tracked | pass (`git ls-files` resolves it) |
| `.claude/hooks/session-start.py`, `.codex/hooks/session-start.py`, `.pi/extensions/trellis/index.ts` discoverable | pass (exit 1, no ignore match) |
| `.agents/skills/**`, `.claude/agents|commands|hooks|skills`, `.codex/agents|hooks`, `.pi/agents|extensions|prompts` trackable | pass |
| `.cursor/`, `.trae/`, `.zcode/` ignored (intentional) | pass |
| Sessions, logs, auth/credential JSON, keystores, `*.key`, `*.p12/.pfx/.jks` untrackable | pass |
| Build output, dependencies, caches (`node_modules`, `dist`, `release`, `cloud-artifacts`, `coverage`, `.cache`, `__pycache__`) untrackable | pass |
| `.env` family ignored with `!.env.example` retained | pass |
