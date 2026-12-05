# UI copy and Material3 shapes

## 1. Scope / trigger

Read before editing visible HomeView/download copy, shared controls, Tailwind shape tokens or styles/tokens.css. The user's2026-10-20 preference supersedes the original main-site2px/4px flattened shapes and persistent explanatory paragraphs.

## 2. Signatures

Shape variables in `styles/tokens.css`: `--md-sys-shape-corner-{none,extra-small,small,medium,large,extra-large,full}` =0/4/8/12/16/28/9999px. Tailwind role aliases consume them; component props/events remain unchanged.

## 3. Contracts

Normal use shows labels, controls, counts, real progress and short actionable runtime feedback. Remove static implementation explanations, duplicate subtitles and permanent success banners. JSON/CSV success does not add a paragraph; failures remain visible. Saved persistence is quiet; loading/errors/unavailable storage retain brief feedback and retry/export actions. Do not move the deleted text wall into a newly invented help panel. Detailed parsed observations stay in explicitly opened details.

| Component role | Radius |
| --- | --- |
| Card / inline record details | medium12px |
| Normal and icon button | full9999px |
| Outlined input / select | extra-small4px |
| Chip / badge | small8px |
| Segmented outer container | full9999px; joined inner boundaries square |
| Actual dialog, if present | extra-large28px |

Do not turn the inline download details section into a modal just to use the dialog token. Keep existing palette, dark mode, focus indicators, event gates and200px virtual rows. `full` must never be remapped to12px. Generic `rounded-lg` remains medium12px for existing containers; prefer role aliases in shared components.

## 4. Validation and error matrix

| State | Required presentation |
| --- | --- |
| Normal saved list | No permanent saved/refresh/tutorial paragraph |
| Export success / failure | Quiet success; short visible failure |
| Paused/retrying/error row | Actual status/retry action/count and reason remain |
| Storage error/unavailable | Brief feedback and applicable retry/export action |
| Empty list/group | Brief empty-state label, no instruction wall |
| Same-count group switch | Reactive scroll reset preserved |

## 5. Good / base / bad cases

Good: download content and concurrency selectors above three list groups and actual progress. Base: a short unavailable-storage message with JSON export. Bad: paragraphs explaining snapshots, backend resource formats and retry algorithms on every visit, or showing the same UiCard description twice.

## 6. Required checks

Use existing meaningful home/action/SSR, retry, persistence, group, link and CSV checks. Update only assertions for deliberately deleted copy; preserve handlers and error assertions. Check real generated CSS variable values plus role selectors, typecheck and release. Do not create mirror tests or another test framework for copy/radius changes. Browser visual inspection requires an available browser surface; SSR/CSS inspection alone is not a screenshot or real interaction proof.

After a Tailwind configuration change, inspect the CSS actually served by Vite as well as production output. This project has observed a long-running Vite process retain old radius utilities after the new variables were loaded. If served utilities are stale, restart only the owned Vite process and verify the response again; backend restart is unnecessary for shape changes.

## 7. Wrong vs correct

Wrong: keep `full:0.75rem` and call every rounded control MD3. Correct: share the complete shape scale and map each component role explicitly. Wrong: remove failures with the notes. Correct: make the idle/success page quiet while keeping actionable runtime failures.

Primary reference verified2026-10-20: Google material-components/material-web `tokens/_md-sys-shape.scss` imports `tokens/versions/v0_192/_md-sys-shape.scss`, whose values define the scale above. Role mappings are this project's application of that scale.
