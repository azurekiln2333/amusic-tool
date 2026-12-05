# Source preservation audit

Audit date: 2026-12-05. Local operations were Git, text, file metadata and hash inspection only.

## Initial state
The original checkout D:/MyOtherNewProj/music_tool had no remote, seven commits, HEAD efa37cb on feat/music-download-group-export, and 73 dirty status entries. The local master branch pointed to the same committed baseline. The destination existed empty.

## Preserved source and project progress
- 7e02b05 preserves the existing application implementation in 77 changed files: server music runtime/downloads/assets, frontend download queues/persistence and grouped export, shared contracts, tests, packaging and user documentation.
- e678226 preserves existing Trellis specs, feature task records and journal progress in 32 files.
- b9ed600 tracks 46 shared skill files, 53 Claude files, 8 Codex files, 8 Pi files, and .trellis/.developer. The root and Trellis ignore rules retain runtime/cache/private-data exclusions.
- The Trellis version remains 0.6.17. No application behavior was rewritten for the migration.
- Original source hashes were captured for 123 source/config/document files under the approved Temp directory. Final migration evidence verifies preservation and reconciles line-ending normalization.

## Attribution and publication inspection
All original seven commits have azurekiln2333 as author and committer, with no Claude/Anthropic/AI attribution trailers. Migration commits use Conventional Commits and no AI trailers. Final history is checked again after integration.
Git history contains no music-sources/, release/, app/package dist/, or node_modules/ paths. Text inspection found no private-key blocks or common credential tokens in the reviewed published files. Private scripts and raw source research remain excluded from public history.

## Local-only preservation inventory
| Data | Files | Bytes | Treatment |
| --- | ---: | ---: | --- |
| music-sources/ scripts | 16 | 1417242 | Copy privately to the same relative path in the new checkout; retain Git ignore |
| Download task raw research | 140 | 813431 | Copy privately; preserve smoke scripts, original reports and observations |
| Cursor/Trae/ZCode portable configuration | 154 | See final manifest | Copy privately because these platforms are outside the requested public scaffolding set |

Private-source publication exclusions were already present before migration. This audit makes no new licensing determination. The original task notes/specs/journals remain publicly versioned; raw local research is preserved separately and final migration notes identify its coverage.

Build output, node_modules, caches and Python bytecode are regenerable and are excluded from migration. The existing release/sources directory is empty. No .env file was found outside dependencies. Final copy counts and SHA256 equality are recorded in migration verification evidence rather than inferred from this initial inventory.

## Completion gate
Old-directory deletion is safe only after GitHub main and both tracked checkouts agree, valuable local-only files are copied and hash-verified, cloud checks pass, and the destination team acknowledges handoff. The migration does not itself delete the old directory.
