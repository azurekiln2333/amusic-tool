Active task: .trellis/tasks/10-19-music-source-download

You are `music-export-plan`, the Pi in the TOP RIGHT pane of Herdr workspace music_tool (`w1Y:p2`). The main Codex is in the left pane. User explicitly told main to use these right-side Pi agents and to finish Trellis quickly. Work now; do not ask the user for direction or repeat task-creation questions.

Assigned child: `.trellis/tasks/10-19-compare-group-export`. Parent: `.trellis/tasks/10-19-playlist-enhancements`.

Ownership is the assigned child's `prd.md`, `design.md`, `implement.md`, `implement.jsonl`, `check.jsonl`, and `research/export-contract.md` only. You are not alone in the codebase; preserve others' edits and write no other task or product files. Main owns the parent artifacts, the bottom-right Pi owns the audio child. Both tasks remain PLANNING pending the final summary approval; no product code, task.py start, commits or source execution.

Read the current child PRD and parent design/implement. Reuse `research/export-contract.md` if it exists. Finish all missing deliverables DIRECTLY now; do not merely propose a plan or spend a long turn researching. The current source already establishes the needed mechanism; inspect only the few relevant files necessary to make the artifacts concrete.

Fixed requirements/decisions:
- Every comparison zone (both / onlyA / onlyB) gets independent CSV and XLSX exports.
- Merged view has active-status-filter exports; explicit export-all remains available and clearly labeled.
- Optional query scope `all | both | onlyA | onlyB`, omitted defaults all, invalid returns 400 before calling playlist service.
- Pass format+scope end-to-end through CompareView, HomeView, api/client, compare route and exporter; use a shared type.
- Preserve CSV BOM/formula neutralization, column schema, intersection A/B two rows, form POST payload contract, attachment filename and existing default-all behavior.
- Empty zones: disabled UI; direct API still returns a valid header-only scoped export rather than all data. Scope-specific filenames, all filenames backwards compatible.
- Focused meaningful tests for both formats, form/JSON paths, default, invalid, empty and row contents. No frontend framework installation just for this.
- Export implementation goes first and owns shared files until checked and handed off to the audio worker; audio backend can prepare only new modules meanwhile. Preserve the parent's explicit ownership/order.

Write a concise executable design and checklist, real context entries referencing existing frontend/backend indexes, cross-layer guide and your research file. PRD convergence pass: keep requirement and acceptance IDs/anchors; remove temporary or answered questions and duplicate facts. No TBD placeholders or fake test results. Report files written and any real blocker when finished. Do not wait for another prompt.
