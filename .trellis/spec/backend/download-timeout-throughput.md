# Download timeout isolation and throughput

## 1. Scope / trigger

Read with [download/export contracts](./download-export-contracts.md) before changing queue retries, source selection, capacity, status UI or music logging. The user runs4000+ songs; one failed song or temporarily delayed status GET must not cancel the entire batch.

## 2. Signatures

- Shared parse options `[1,2,5,10,20]`, `MusicParseConcurrency`, default5/max20; download options `[1,2,3,5,10,20]`, `MusicDownloadConcurrency`, default3/max20. Consume shared constants in UI/store/services, including derived route/assets/guest/HTTP limits.
- Store `observationMessage: string` is runtime-only. `DownloadStatusFilter` includes `all | remaining | completed` plus legacy internal statuses.
- API budgets: `fetchMusicSources`90s, `resolveMusicDownload`90s, `fetchMusicDownloadStatus`15s and `cancelMusicDownload`15s. Timer includes fetch connection wait, headers and body consumption. Caller cancellation remains cancellation.
- `redactMusicUrl(url)` preserves only a valid known suffix as `/api/music/download/:token/status`; attachment and unknown suffix paths become `/api/music/download/:token`. No token, query string or signed upstream URL is logged.

## 3. Contracts

Exhausted single-song resolution NETWORK_ERROR/temporary5xx retries affect only that row. Preserve initial+two attempts,2s/5s backoff and shared resolution/confirmed-transfer retry budget.429 and either public limit code still pause new work.

Status observation retries only the original token GET, initial+two attempts after1s/2s, for NETWORK_ERROR/status0 or valid service502/503/504 envelopes. Never issue another native attachment, reset bytes or consume a whole-file retry merely for lost observation. Reject malformed JSON, unknown error envelopes, invalid counters,410 and429 as protocol/safety boundaries. A gateway status alone is insufficient evidence of a transient error.

The first transient failure installs a transfer-owned Set entry blocking new resolution/attachment admission, while admitted work may finish. A valid query resets that session's consecutive failures and clears only its own guard. It must not clear another session's guard or user/safety pause. Keep the last valid counters and downloading state.21min observation deadline remains absolute.20s unclaimed detection accumulates only intervals between valid pending observations; query-failure gaps reset its anchor.

Three consecutive observation failures mark only that item error, DELETE its original token and await204/410 before admitting more. Failed cleanup retains all token gates and pauses explicitly. Unknown state must never automatically start a second attachment. Cancel/dispose/retry interrupt GET/backoff; stale results/finally cannot mutate replacement sessions.

SourceManager holds bounded health by fixed platform/quality/source IDs, without URLs. Two different-song failures trigger30s automatic cooldown; success resets it. Prefer non-cooling candidates, retain bounded probes when all cool, and bypass automatic exclusion for manual selection. Cancellation, global budget exhaustion and solely waiting for a permit are neutral. Preserve lossless tiers, ordinary fallback coverage, global12 candidates/45s and lower-tier reservations. Automatic work has a5s soft candidate deadline covering lease wait/creation/initialization/resolve/inspect, still bounded by total/tier time; registry discovery completes beforehand and manual requests retain their existing budget. Never truncate the shared registry generation to5s.

Twenty capacity includes real guest creation/initialization and HTTP admission, route/assets and shared audio/resource streams. Keep64 waiters and absolute deadlines; explicit smaller service limits still work. Lowering UI limits drains existing work without abort. Ready items bypass unresolved/backoff heads. Neither20 UI tasks nor local HTTP fixtures prove20 browser physical connections or linear third-party throughput.

UI exposes only全部/剩余/已完成 with full-list counts. Completed means status started only; remaining includes error/cancelled. Preserve row details, global progress and portable histories. Same-count switches reset virtual scroll. Render observationMessage as temporary status-query delay rather than a user pause.

Development stdout currently redirects to `D:/AppData/Local/Temp/music-tool-parallel-dev-20261019.log`; this is launcher configuration, not an application-wide durable log path. Production logs go to the configured process manager. Check exact PID and active requests before reloading; never interrupt user downloads to apply a backend change. Historical redaction cannot distinguish attachment/status retrospectively.

## 4. Validation and error matrix

| Condition | Required result |
| --- | --- |
| Resolve network retries exhausted | Current row error; later songs continue |
| One transient status query failure | Same-token GET retry; preserve bytes/native count; temporary admission guard |
| One of two degraded sessions recovers | Clear only its own guard; other guard still blocks new work |
| Third transient observation fails | Current error; DELETE original; continue after acknowledgement |
| Cleanup fails for any token | Preserve every token gate; pause until all confirmed |
|502 HTML/bad JSON/unknown envelope or invalid bytes | Protocol pause/cleanup, no transient retry |
|429/RATE_LIMITED/UPSTREAM_RATE_LIMITED | Pause, zero automatic retry; active work may finish |
|21st active resolve/claim | Bounded wait or503 as appropriate; unclaimed ticket retained |
|20→5 while20 active | No abort; later admission obeys5 |
| Two distinct-song provider failures | Cool30s; other eligible source preferred; manual still usable |

## 5. Good / base / bad cases

Good: a15s query deadline aborts its HTTP body, status rechecks the same token and finishes without duplicate download. Base: one permanent song error leaves the other4412 queued/running. Bad: treating one polling exception as proof every song failed, retrying native download for unknown status, or clearing a global boolean when another session is still degraded.

Good: recent successful sources are reused within ordinary fallback budgets; failing sources cool temporarily. Bad: trying all16 sources for every song, excluding them forever, counting cancellation as provider failure or dropping lower-tier fallback for history.

## 6. Tests required

Run full test/typecheck/release. Task research runners: timeout-queue (finite same-token recovery, two guards, protocol/429 and single-song exhaustion), timeout-concurrency (20 outstanding,20→5, cancel/retry/late status), timeout-filter-ui (three groups/counts/same-count reset), timeout-api-deadline (four stage budget callbacks plus actual15s localhost unfinished-body abort), timeout-runtime-20 (real QuickJS children and HTTP routes,21 boundary, cancellation, all children closed), timeout-attachments-20 (20 unfinished real readers,21 ticket retained, cancellation isolation and exact EOF counters). Retain old persistence/retry/all-token gate regressions. Source tests assert distinct-song cooldown, expiry/success/manual/platform/quality isolation, all-cooling probes, slow-source switch, cancellation neutrality and lower-tier coverage. Attribute execution to the actual runner; mocked fetch/native is not browser-save proof.

## 7. Wrong vs correct

Wrong: catch any status error, pause the entire list and re-resolve the file. Correct: classify transport versus protocol, retry only GET, track each degraded session, and confirm original-ticket cleanup before further admission if observation is exhausted.

Wrong: increase only a select option while a guest semaphore remains serial. Correct: shared capacity drives every layer; prove20 unsettled operations, overflow and cancellation rather than counting fast sequential completions.
