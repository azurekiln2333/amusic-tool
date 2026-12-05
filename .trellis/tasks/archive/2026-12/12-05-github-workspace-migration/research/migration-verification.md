# Migration verification and handoff

Date: 2026-12-05. Repository: public azurekiln2333/amusic-tool.

## Preserved history and cloud delivery

PR #1 merged at f2fbd4f5f5a1e50eeca4b9d1d853f8d96f770e20 after final PR run 47509725268 (head 19fa1ce) passed all three jobs. Main run 47509967348 passed all three jobs. Earlier green PR runs: 47508403875 (7eae4c5), 47509180892 (b9ed600), 47509412829 (7817178). The superseded 9026f41 run was cancelled rather than accepted as evidence.

GitHub tests report 390 passed and six optional real-audio fixture skips. Type checks, public-package boundary, HTTP health and served HTML checks passed. These checks do not establish live third-party audio-source availability. All project installation, tests, type checks and packaging ran on GitHub-hosted runners; no artifacts were downloaded to either local checkout.

Documentation follow-up cb8ad07 aligns legacy local-build instructions with cloud-only policy, marks .developer as tracked, and distinguishes private package sources from the empty public sources directory. No application behavior changed.

## Three-way preservation

Old: D:/MyOtherNewProj/music_tool. Destination: E:/MyNewProjects/WebProjects/music-tool. The destination was cloned from GitHub after the original checkout pushed and PR #1 merged. Both fetch/push origins use https://github.com/azurekiln2333/amusic-tool.git.

At initial destination acceptance both checkouts and GitHub main were f2fbd4f, tree 8dc8012eafcec2a39ca6c90c69b448cb2526cdc3, and both worktrees were clean. Final documentation/archive commits must be fast-forwarded to destination and compared again before ownership transfer.

The original preservation manifest contains 123 source/config/document files. After cb8ad07, 118 match their original raw SHA256; MatchModeSelect.vue, UiButton.vue and tokens.css differ only by CRLF-to-LF normalization (reconstructing CRLF reproduces each original SHA256). README.md and docs/deploy-baota.md have intentional cloud-policy documentation changes. All application source content is preserved.

## Private data

All 313 manifest entries were copied to the same relative paths in destination. Old file, private snapshot and destination SHA256 values match for every entry; all 313 remain ignored by Git.

- 16 private music-source scripts: 1,417,242 bytes.
- 140 raw download-task research files: 813,431 bytes.
- 157 optional Cursor/Trae/ZCode configuration files: 52/52/53 respectively.

Public source and durable task/spec/journal progress are retained in GitHub. Private scripts/raw research/configuration listed above are preserved locally, intentionally excluded from the public repository. Dependencies, build output, bytecode and runtime sessions are regenerable or machine-specific and are excluded from migration.

## Trellis and attribution

Trellis stays at 0.6.17. .trellis/.developer is tracked. Portable configuration counts: .agents 46, .claude 53, .codex 8, .pi 8. Runtime/session/cache/credential exclusions remain effective. History and PR descriptions contain no AI attribution trailers. Existing product tasks remain active; only this migration task is archived after acceptance.

## Signing

This is an unsigned Node/Web package, with signing=unsigned-web-package in provenance. There is no native certificate identity to compare. QFLI signing-management policy is aligned: no keys in this public repository; any future native release must register with private qflistudio-release and use its central certificate policy. No certificate-equality claim is made for the present package.

## Herdr ownership

Old coordinator w9D:p1 owns repository mutations until final synchronization. Destination w9G:p1 acknowledged read-only acceptance on gpt-6-astra ultra. Destination p2-p5 have four full, distinct acceptance assignments registered in the temporary state/w9G-registry.json; target model is newapi/gpt-6.1-sol, thinking max. p6 is the newapi/deepseek-v4.1-flash watchdog.

Watchdog duty: preserve assignment and latest progress before /new, restore logical name/model/thinking, replay assignment, renew before 100 rounds (95 user or assistant/API turns), accumulate failed recovery attempts and use DeepSeek after three unsuccessful Sol recoveries. Healthy active work is not interrupted. Coordinator abnormal stops receive continue. Runtime scripts and logs remain private under E:/MyNewProjects/Temp/music-tool-migration-20261205 while supervision is active.

## Final acceptance gate

Final main CI, destination team findings, branch/worktree inventory, synchronization and deletion-safety verdict are recorded below when completed. The migration itself never deletes the old checkout.
Documentation-policy commit cb8ad07831c54a5621ffbcd8e791f02c7bf47834 passed all three cloud jobs in run 47511020052. Independent read-only review confirmed all three documentation contradictions resolved.

## Acceptance checkpoint and ownership contract

The evidence commit 23fad8286d7d0ad2863f02f7aa59d1d060943c2e passed all three cloud jobs in run 47511319696. Both checkouts were fast-forwarded to it. File comparison covered all 345 tracked files: 339 raw matches, five newline-only differences, and one pending documentation-only correction to .trellis/workflow.md (removing an unsupported local-identity-path claim). No application differences were found. Private preservation was rechecked: 313/313 destination hashes match the manifest.

The repository is PUBLIC; only main exists locally/remotely, and the open PR list is empty. Each clone has exactly its own primary worktree: D:/MyOtherNewProj/music_tool and E:/MyNewProjects/WebProjects/music-tool. There are zero extra linked or temporary migration worktrees. Inactive history bundle, patch and initial reports were moved intact to E:/MyNewProjects/Temp/ARecyclerBin/music-tool-migration-20261205. Active watchdog files, source/private manifests and the private safety snapshot remain in the live Temp directory while referenced by acceptance assignments.

Destination Codex acknowledged the handoff and its read-only ownership boundary. Its model is gpt-6-astra ultra; four Pi workers are configured Sol/max, and the separate watchdog is DeepSeek/max. The old four completed Pi workers were restored to Sol/max. Destination acceptance workers encountered upstream/connection errors; their full assignments are retained for recovery. These duplicate acceptance reports are supplementary to the completed source/private/configuration/CI audits recorded above.

The watchdog was renewed after exceeding 100 assistant turns. A new session was verified at 2026-12-05T10-53-44-310Z; old transcript and full assignment were saved under state/. Its live loop heartbeat advanced. The faulty global-patrol gate was corrected: patrol resumes Codex only; local watchdog owns Pi recovery. Pending terminal input must be cleared before slash commands, and a new session ID must be observed before assignment replay.

After archive/journal push, root performs a final fast-forward and compares HEAD, Git trees, tracked contents, clean status and GitHub main, then waits for every final main job to succeed. Root sends the immutable final SHA/run to w9G:p1 and transfers repository writer ownership. Destination must preserve this completion record, keep migration-related review read-only, and wait for the next product assignment rather than restart the migration.

Deletion decision: all valuable source and local-only user files are preserved in destination, with the public subset also in GitHub. Once the final synchronized SHA and green run are reported, the old checkout is redundant and may be removed by the user after closing its active terminals/processes. No old checkout, source file or user data is deleted by this migration.
Verified completion checkpoint: 45824970bfb14e9e7f4ad813cc08198bf3afdd21, tree d8493091be1560721957b3111cbe0e4bff676c0f, identical in old/new/GitHub. Both worktrees clean. All 345 tracked files match in content (340 raw SHA256 matches; five newline-only differences). Run 47511910759 completed with all three jobs success. Task archival and the session journal contain the closing delivery record; final push is rechecked before reporting.
