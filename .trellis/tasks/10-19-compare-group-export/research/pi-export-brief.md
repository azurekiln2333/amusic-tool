Active task: .trellis/tasks/10-19-music-source-download

You are the Pi research worker `music-export-plan`, coordinated by the main Codex session through Herdr. Your assigned child deliverable is `.trellis/tasks/10-19-compare-group-export`, under parent `.trellis/tasks/10-19-playlist-enhancements`.

We are in PLANNING. User confirmed lossless-first audio downloads, delegated the easiest download UI choice to main (chosen: same-page bottom download panel), and explicitly asked to include comparison group CSV/XLSX exports and coordinate multiple Pi agents through Herdr. The latest final planning summary has NOT been approved. Do not implement product code, run task.py start, commit, execute source scripts, or change the current task/session pointer.

Ownership: write only `.trellis/tasks/10-19-compare-group-export/research/export-contract.md`. You are not alone in the repository; preserve other agents' files and edits. Research writes are the actual task artifact, not a substitute for your final concise report.

Read applicable AGENTS.md, `.trellis/spec` indexes, existing task PRD/research as needed, and inspect the actual export code and tests. No need to repeat the source script audit. Resolve remaining technical issues into one concrete recommended contract:

- All intersection / onlyA / onlyB zones need independent CSV and XLSX downloads.
- Preserve existing complete exports and the CSV BOM/formula protection, headers, intersection A/B row pairs, native browser download and filename handling.
- Candidate shared scope `all | both | onlyA | onlyB`, omitted scope defaults to all; pass through CompareView -> HomeView -> api/client -> backend route -> exporter. Validate invalid scope before source/network work.
- In merged view, provide exports for the active status filter, with labels distinguishing those from explicit complete exports. Empty groups should have a clear disabled export state rather than silently downloading other groups.
- Identify exact affected files, fixture expectations and meaningful regression tests for both formats, JSON and form POST, empty groups and default compatibility.
- This task can ship independently of audio download but both touch CompareView/HomeView/client/shared types. Propose a safe implementation order or explicit file ownership; do not invent a task-tree dependency mechanism.

Finish promptly with a concrete contract, file:line evidence, testing and rollout notes, then report the artifact path and any true blocking product decision. Do not ask the user questions; report to the main session.
