# GitHub audit and workspace migration

## Goal
Preserve complete music-tool source and durable Trellis progress on public GitHub azurekiln2333/amusic-tool, migrate to E:/MyNewProjects/WebProjects/music-tool, and hand ownership to its Codex through Herdr.

## Background
Old checkout D:/MyOtherNewProj/music_tool has HEAD efa37cb on feat/music-download-group-export, 73 dirty status entries, local master, and no remotes. Destination exists empty; GitHub repository does not exist. Trellis .version is 0.6.17; .developer and portable Claude/Codex/Pi configuration are ignored. Seven original commits have no AI attribution.

## Requirements
1. Preserve existing source changes and task/spec/journal progress without changing functionality. Publish source and durable configuration; exclude artifacts, credentials, sessions and private music sources.
2. Track Trellis 0.6.17, .trellis/.developer and portable Claude/Codex/Pi scaffolding.
3. Configure public GitHub origin/main and cloud validation/packaging for push, pull_request and manual dispatch. Align certificate policy with qflistudio-next without publishing private signing material.
4. Commit coherent changes using Conventional Commits without AI signatures. Code/workflow PRs merge only after all checks succeed.
5. Push old checkout first, then clone/pull destination. Compare tracked files, Git trees and commits across old/new/GitHub. Preserve valuable ignored data privately before declaring old checkout deletable.
6. Configure four Pi peers as newapi/gpt-6.1-sol, thinking max, and one deepseek-v4.1-flash watchdog in each workspace. Destination Codex uses gpt-6-astra ultra. Watchdogs recover errors and renew Pi sessions at 100 turns with complete assignments.
7. Finish with main only, no open PRs, worktree inventory, cloud run evidence and deletion verdict.

## Acceptance
- Complete reviewed source and durable Trellis state are publicly committed; no AI commit trailers, secrets or generated artifacts.
- GitHub-hosted tests/typechecks/package checks pass for final main; immutable SHA and run IDs recorded.
- Old/new/GitHub tracked trees agree, both workspaces clean, local-only data preserved and documented.
- New Herdr team acknowledges handoff; old/new watchdog configuration verified.
- No local tests/builds/analyzers/installations and no unrelated product changes.

## Scope and authorization
User approved task creation and explicitly required autonomous execution without further questions, overriding skill-only repeated planning approval guidance. Product features/UI redesign, publishing private sources, and deletion of old directory are outside scope.
