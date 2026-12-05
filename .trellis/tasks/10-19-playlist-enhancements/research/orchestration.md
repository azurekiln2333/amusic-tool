# Herdr / Pi coordination

## Current, verified workspace

User's active music workspace is `music_tool`, workspace `w1Y`, tab `w1Y:t1`, working directory `D:\MyOtherNewProj\music_tool`.

| Position | Pane | Agent name | Planning ownership |
| --- | --- | --- | --- |
| Left | w1Y:p1 | Main Codex | Parent artifacts, scope, coordination, final review |
| Top right | w1Y:p2 | music-export-plan | Export child PRD/design/implementation/manifests/research |
| Middle right | w1Y:p3 | music-runtime-plan | Audio technical review in research/runtime-design-review.md |
| Bottom right | w1Y:p6 | music-acceptance-plan | Independent implementation acceptance after approval; planning matrix handed to main |

All three Pi agents were observed as working after receiving explicit assignments through `herdr agent prompt`. Their working directories match the repository. Product code remains outside the current planning assignments.

## Correction made

Inherited `HERDR_WORKSPACE_ID` / `HERDR_PANE_ID` referred to `w1B` (cnb2api-main), while the user's music workspace was `w1Y`. Initial workers were mistakenly opened under w1B. Their foreground work was stopped and the two panes created by main (`w1B:p4`, `w1B:p5`) were closed; existing user panes were preserved. Main then named and assigned the user's existing right-side Pi agents in w1Y and added the third Pi there.

The earlier 502/524 messages belonged to those initial worker sessions; they are not evidence that the user's right-side Pi sessions were unhealthy. The right-side Pi models were left unchanged.

For subsequent orchestration, discover and verify actual workspace/pane IDs instead of using inherited `--current` context. Preserve focus on the left pane and use explicit IDs. No unrelated workspace/process should be changed.

## Delegation and phase

User explicitly requested multiple Pi agents through Herdr. Each prompt states its assigned task, phase, file ownership and cooperation rules. Read the current child artifacts before issuing implementation instructions. The latest planning summary must be approved before activation; agents may not change each other's tasks or the global current-task pointer.

## Latest planning handoff

At approximately 07:24 UTC on 2026-10-19 the correct music-runtime-plan and music-acceptance-plan panes showed current upstream 502 retry messages. Main interrupted only the runtime Pi's failing retry turn, verified idle, then sent a new ownership handoff. Main now owns the audio child's design.md, implement.md and both context manifests; the runtime Pi owns only research/runtime-design-review.md. Earlier queued writing instructions are explicitly superseded. Existing Pi models and panes were preserved. The acceptance Pi continues to own acceptance-matrix.md; the export Pi continues to own its child artifacts.

After final approval, both implementation children must be activated in their own execution contexts before writing product code. Export goes first on existing shared files while audio may work in new backend modules. The audio UI/shared integration waits for export's explicit quality-gated handoff.

The export Pi completed its artifacts and the runtime Pi completed its technical review. The acceptance Pi's later upstream retry also failed to produce an artifact; main interrupted that retry, verified idle, and explicitly took ownership of acceptance-matrix.md. The Pi was told to preserve all files and wait for approved implementation review dispatch. Main completed the planning matrix and final context cleanup. All three sessions remain available in their existing right-side panes; no models were switched and no user panes were closed.

## Approved implementation dispatch

After the final planning summary, the user's 2026-10-19 instruction to immediately order implementation approves the reviewed scope. Both children and parent are now in_progress on feat/music-download-group-export. Existing right-side Pi sessions were reused and all three were observed working:

- music-export-plan: grouped-export implementation; owns existing shared/index, CompareView/HomeView/client, compare route/exporter and their tests until explicit handoff.
- music-runtime-plan: new sources/runtime/resolver/transfer/music-route modules and their tests; owns server package dependency additions and pnpm-lock.yaml. Existing server/config/errors/adapters and packaging remain main's integration scope.
- music-acceptance-plan: reassigned to implement NEW download shared types, API/store/panel components immediately. Existing shared/UI files wait for export handoff. This worker must not be treated as an independent reviewer of its own final UI; main and another worker will check it.
- Main: integration in server/config/errors/adapters/packaging/docs, task state and coordination, targeted verification and final cross-checks. Preserve workers' edits and avoid concurrent whole-repository builds until modules settle.

Download API/type coordination follows packages/shared/src/download.ts. Context manifests remain spec/research-only; product files are consulted directly during implementation.
