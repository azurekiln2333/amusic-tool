import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref } from 'vue';
import type { AudioQualityPreference, MusicDownloadConcurrency, MusicDownloadKind, MusicDownloadPreference, MusicDownloadTarget, MusicParseConcurrency, MusicResolveResult, MusicSourceInfo } from '@music-tool/shared';
import { DEFAULT_MUSIC_DOWNLOAD_CONCURRENCY, MAX_MUSIC_DOWNLOAD_CONCURRENCY, MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS, DEFAULT_MUSIC_PARSE_CONCURRENCY, MAX_MUSIC_PARSE_CONCURRENCY, MUSIC_PARSE_CONCURRENCY_OPTIONS, isMusicDownloadKind, makeDownloadRecordKey } from '@music-tool/shared';
import { ApiError } from '@/api/client';
import { PendingDownloadCleanupError, toErrorCode } from '@/api/error-codes';
import { cancelMusicDownload, fetchMusicDownloadStatus, fetchMusicSources, resolveMusicDownload, startNativeDownload } from '@/api/music';
import { parseDownloadList, parseDownloadOutcome, portableTarget } from './download-list';
import type { DownloadListEntry, DownloadListFile, DownloadListStatus, DownloadOutcome } from './download-list';
import { createDownloadPersistence } from './download-persistence';
export type { DownloadListFile, DownloadOutcome } from './download-list';

export const MAX_AUTO_DOWNLOAD_RETRIES = 2;
export const DOWNLOAD_RETRY_DELAYS_MS = [2000, 5000] as const;
export const DOWNLOAD_STATUS_RETRY_DELAYS_MS = [1000, 2000] as const;
export type DownloadContent = MusicDownloadKind | 'all';
export type DownloadRecordStatus = DownloadListStatus;
export type DownloadStatusFilter = 'all' | 'completed' | 'remaining' | DownloadRecordStatus;
export type DownloadPersistenceStatus = 'loading' | 'saved' | 'saving' | 'unavailable' | 'error';
export interface DownloadRecord {
  key: string; kind: MusicDownloadKind; target: MusicDownloadTarget; preference: MusicDownloadPreference;
  status: DownloadRecordStatus; result: MusicResolveResult | null; error: ApiError | null; outcome?: DownloadOutcome;
  createdAt: number; updatedAt: number; transferredBytes: number; totalBytes?: number;
  retryCount: number; nextRetryAt: number | null;
}
export interface DownloadRecordErrorView { code: string; message: string; retryable: boolean }
interface Ticket { key: string; record: DownloadRecord; expiries: number }
interface Transfer { controller: AbortController; cleanup?: Promise<void> }
/** Observation exhaustion is not a failed attachment and never triggers re-download. */
class StatusObservationExhaustedError extends ApiError {
  constructor() { super('NETWORK_ERROR', '下载状态连续三次暂不可确认，已停止此项并清理；其他项目将继续，可手动重试此项', 0); }
}
const QUALITY_OPTIONS: ReadonlyArray<{ value: AudioQualityPreference; label: string }> = [
  { value: 'auto', label: '自动（无损优先）' }, { value: 'flac24bit', label: '优先 24bit 无损' },
  { value: 'flac', label: '优先 FLAC 无损' }, { value: '320k', label: '优先 320K' }, { value: '128k', label: '128K' },
];
const statuses = ['queued', 'resolving', 'ready', 'downloading', 'started', 'error', 'cancelled'] as const;
const pending = (status: DownloadRecordStatus): boolean => ['queued', 'resolving', 'ready', 'downloading'].includes(status);
const identity = (target: MusicDownloadTarget, kind: MusicDownloadKind): string => JSON.stringify([target.platform, target.songId, kind]);
const limited = (error: ApiError): boolean => error.status === 429 || error.code === 'RATE_LIMITED' || error.code === 'UPSTREAM_RATE_LIMITED';
const failureOf = (error: unknown): ApiError => error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR', '下载状态异常，请重新解析', 0);
function resolveRetryable(error: ApiError): boolean {
  return !(error instanceof PendingDownloadCleanupError) && !limited(error) && (error.code === 'NETWORK_ERROR' ||
    (error.status >= 500 && error.status <= 599 && ['MUSIC_UNAVAILABLE', 'UPSTREAM_ERROR', 'INTERNAL_ERROR', 'INVALID_AUDIO'].includes(error.code)));
}
const transferRetryable = (error: ApiError): boolean => !limited(error) && ['UPSTREAM_ERROR', 'MUSIC_UNAVAILABLE', 'INVALID_AUDIO', 'DOWNLOAD_EXPIRED', 'NETWORK_ERROR'].includes(error.code);
const observationRetryable = (error: unknown): error is ApiError => error instanceof ApiError && !limited(error) &&
  !(error instanceof PendingDownloadCleanupError) && (error.code === 'NETWORK_ERROR' || [502, 503, 504].includes(error.status));
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
}

export const useDownloadStore = defineStore('download', () => {
  const sources = ref<MusicSourceInfo[]>([]), sourcesLoading = ref(false), sourcesLoaded = ref(false);
  const sourcesError = ref<ApiError | null>(null);
  const preference = ref<MusicDownloadPreference>({ sourceId: 'auto', quality: 'auto' });
  const downloadContent = ref<DownloadContent>('audio');
  const selectedKinds = computed<MusicDownloadKind[]>(() => downloadContent.value === 'all' ? ['audio', 'cover', 'lyrics'] : [downloadContent.value]);
  const parseBatchSize = ref<MusicParseConcurrency>(DEFAULT_MUSIC_PARSE_CONCURRENCY);
  const downloadConcurrency = ref<MusicDownloadConcurrency>(DEFAULT_MUSIC_DOWNLOAD_CONCURRENCY);
  const autoStartDownloads = ref(true), statusFilter = ref<DownloadStatusFilter>('all');
  const recordsByKey = ref<Record<string, DownloadRecord>>({}), recordOrder = ref<string[]>([]);
  const paused = ref(false), workerRunning = ref(false), queueMessage = ref('');
  const identities = new Map<string, string>();
  let queue: Ticket[] = [];
  const resolving = new Map<Ticket, AbortController>(), transfers = new Map<Ticket, Transfer>();
  const cleanupTokens = new Set<string>(), cleanupJobs = new Map<string, Promise<void>>();
  const degradedObservations = new Set<Transfer>();
  const observationMessage = ref('');
  let scheduled = false, disposed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const persistence = createDownloadPersistence();
  const persistenceStatus = ref<DownloadPersistenceStatus>(persistence ? 'loading' : 'unavailable');
  const persistenceError = ref(persistence ? '' : '当前环境不支持 IndexedDB，列表仅保留在本页；请导出 JSON 备份。');
  let hydrated = !persistence, hydrating = false, dirty = false, revision = 0, loadFailed = false;
  let hydration: Promise<void> | null = null, saving: Promise<void> | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const records = computed<DownloadRecord[]>(() => recordOrder.value.flatMap((key) => { const record = recordsByKey.value[key]; return record ? [record] : []; }));
  const filteredRecords = computed(() => {
    const filter = statusFilter.value;
    if (filter === 'all') return records.value;
    if (filter === 'completed') return records.value.filter((r) => r.status === 'started');
    if (filter === 'remaining') return records.value.filter((r) => r.status !== 'started');
    return records.value.filter((r) => r.status === filter);
  });
  const resolvingCount = computed(() => records.value.filter((r) => r.status === 'resolving').length);
  const queuedCount = computed(() => records.value.filter((r) => r.status === 'queued').length);
  const downloadingCount = computed(() => records.value.filter((r) => r.status === 'downloading').length);
  const readyCount = computed(() => records.value.filter((r) => r.status === 'ready').length);
  const hasRecords = computed(() => recordOrder.value.length > 0);
  const readySources = computed(() => sources.value.filter((s) => s.status === 'ready'));
  const effectiveSourceId = computed(() => sources.value.some((s) => s.id === preference.value.sourceId) ? preference.value.sourceId : 'auto');
  const sourceOptions = computed(() => [{ value: 'auto', label: '自动选择（无损优先）', disabled: false }, ...sources.value.map((s) => ({ value: s.id, label: `${s.name}（${s.version}）`, disabled: s.status === 'initializing' }))]);
  const qualityOptions = QUALITY_OPTIONS;
  const progressSummary = computed(() => {
    let succeeded = 0, failed = 0, cancelled = 0, fraction = 0;
    for (const r of records.value) {
      if (r.status === 'started') succeeded += 1; else if (r.status === 'error') failed += 1; else if (r.status === 'cancelled') cancelled += 1;
      else if (r.status === 'downloading' && r.totalBytes && r.totalBytes > 0) fraction += Math.min(1, r.transferredBytes / r.totalBytes);
    }
    const total = records.value.length, processed = succeeded + failed + cancelled;
    return { total, processed, succeeded, failed, cancelled, percentage: total ? Math.min(100, (processed + fraction) / total * 100) : 0 };
  });
  const current = (ticket: Ticket): boolean => !disposed && recordsByKey.value[ticket.key] === ticket.record;
  function clearRetryTimer(): void { if (retryTimer !== null) clearTimeout(retryTimer); retryTimer = null; }
  function changed(): void {
    if (disposed || hydrating) return;
    dirty = true; revision += 1;
    if (!persistence || !hydrated || loadFailed) return;
    persistenceStatus.value = 'saving';
    if (saveTimer === null) saveTimer = setTimeout(() => { saveTimer = null; void flushDownloadPersistence(); }, 150);
  }
  function patch(ticket: Ticket, changes: Partial<DownloadRecord>): void {
    if (!current(ticket)) return;
    const portableChange = ('status' in changes && changes.status !== ticket.record.status) || ('outcome' in changes && changes.outcome !== ticket.record.outcome);
    Object.assign(ticket.record, changes, { updatedAt: Date.now() }); if (portableChange) changed();
  }
  function schedule(): void {
    if (scheduled || disposed) return;
    scheduled = true; queueMicrotask(() => { scheduled = false; if (!disposed) pump(); });
  }
  function pauseFor(error: ApiError): void {
    clearRetryTimer(); paused.value = true;
    queueMessage.value = limited(error) ? '请求过于频繁，队列已暂停；请稍后继续并重试当前失败项目。' : `${error.message} 队列已暂停，其余项目保持排队，请检查后继续。`;
  }
  function clean(token: string): Promise<void> {
    cleanupTokens.add(token); const existing = cleanupJobs.get(token); if (existing) return existing;
    const job = Promise.resolve().then(() => cancelMusicDownload(token)).then(
      () => { cleanupTokens.delete(token); },
      (error: unknown) => { pauseFor(failureOf(error)); queueMessage.value += ' 仍有未确认清理的票据，继续时先重试全部清理。'; },
    ).finally(() => { cleanupJobs.delete(token); schedule(); });
    cleanupJobs.set(token, job); return job;
  }
  function holdCleanup(error: PendingDownloadCleanupError): void { cleanupTokens.add(error.token); clearRetryTimer(); paused.value = true; queueMessage.value = error.message; }
  function autoRetry(ticket: Ticket, error: ApiError, eligible: boolean): boolean {
    if (!current(ticket) || !eligible || ticket.record.retryCount >= MAX_AUTO_DOWNLOAD_RETRIES) return false;
    const delay = DOWNLOAD_RETRY_DELAYS_MS[ticket.record.retryCount]; if (delay === undefined) return false;
    patch(ticket, { status: 'queued', error, result: null, retryCount: ticket.record.retryCount + 1, nextRetryAt: Date.now() + delay }); schedule(); return true;
  }
  function pushRecords(entries: DownloadListEntry[], force = false): { added: number; skipped: number; completed: number; queued: number } {
    if (disposed) return { added: 0, skipped: entries.length, completed: 0, queued: 0 };
    const next = { ...recordsByKey.value }, order = [...recordOrder.value], keys: string[] = [];
    let skipped = 0, completed = 0, queued = 0;
    for (const entry of entries) {
      const id = identity(entry.target, entry.kind), knownKey = identities.get(id), existing = knownKey === undefined ? undefined : next[knownKey];
      if (existing && (!force || pending(existing.status))) { skipped += 1; continue; }
      const key = existing?.key ?? makeDownloadRecordKey(entry.target, entry.kind), target = existing?.target ?? entry.target;
      next[key] = {
        key, kind: entry.kind, target: { ...target, artists: [...target.artists], metadata: target.metadata ? { ...target.metadata } : undefined },
        preference: { ...entry.preference }, status: entry.status, result: null, error: null,
        outcome: entry.outcome ? { ...entry.outcome } : existing?.outcome ? { ...existing.outcome } : undefined,
        createdAt: existing?.createdAt ?? entry.createdAt, updatedAt: Date.now(), transferredBytes: 0, retryCount: 0, nextRetryAt: null,
      };
      if (!existing) order.push(key); identities.set(id, key); keys.push(key);
      if (entry.status === 'queued') queued += 1; else completed += 1;
    }
    if (keys.length) {
      recordsByKey.value = next; recordOrder.value = order;
      for (const key of keys) { const record = recordsByKey.value[key]; if (record?.status === 'queued') queue.push({ key, record, expiries: 0 }); }
      changed(); schedule();
    }
    return { added: keys.length, skipped, completed, queued };
  }
  function enqueueMany(targets: readonly MusicDownloadTarget[], kinds?: readonly MusicDownloadKind[]): { added: number; skipped: number } {
    const kindsSnapshot = [...(kinds ?? selectedKinds.value)].filter(isMusicDownloadKind), prefs = { ...preference.value };
    const { added, skipped } = pushRecords(targets.flatMap((target) => kindsSnapshot.map((kind) => ({ target, kind, preference: prefs, status: 'queued' as const, createdAt: Date.now() })))); return { added, skipped };
  }
  function resolveTicket(ticket: Ticket): void {
    const controller = new AbortController(); resolving.set(ticket, controller);
    patch(ticket, { status: 'resolving', nextRetryAt: null, result: null, transferredBytes: 0, totalBytes: undefined });
    const owns = (): boolean => resolving.get(ticket) === controller && current(ticket) && !controller.signal.aborted;
    void (async () => {
      let result: MusicResolveResult | null = null;
      try {
        result = ticket.record.kind === 'audio' ? await resolveMusicDownload(ticket.record.target, ticket.record.preference, controller.signal)
          : await resolveMusicDownload(ticket.record.target, ticket.record.preference, controller.signal, ticket.record.kind);
        if (!owns()) { await clean(result.token); return; }
        const outcome = parseDownloadOutcome({ sourceId: result.sourceId,
          ...(result.requestedQuality === undefined || ticket.record.kind !== 'audio' ? {} : { requestedQuality: result.requestedQuality }),
          ...(result.detectedFormat === undefined ? {} : { detectedFormat: result.detectedFormat }) });
        patch(ticket, { status: 'ready', result, outcome, error: null });
      } catch (error) {
        if (result) await clean(result.token);
        if (error instanceof PendingDownloadCleanupError) holdCleanup(error);
        if (owns()) {
          const failure = failureOf(error);
          if (!autoRetry(ticket, failure, resolveRetryable(failure))) {
            patch(ticket, { status: 'error', error: failure, nextRetryAt: null });
            // A single failed song must not stop thousands of unrelated entries.
            if (limited(failure)) pauseFor(failure);
          }
        }
      } finally { if (resolving.get(ticket) === controller) resolving.delete(ticket); schedule(); }
    })();
  }
  function releaseObservation(session: Transfer): void {
    if (degradedObservations.delete(session)) { if (!degradedObservations.size) observationMessage.value = ''; schedule(); }
  }
  async function monitor(ticket: Ticket, session: Transfer, result: MusicResolveResult): Promise<ApiError | null> {
    const start = Date.now(); let streamingSeen = false, failures = 0, pendingMs = 0, lastPendingAt: number | null = null;
    const assert = (): void => { if (!current(ticket) || session.controller.signal.aborted || transfers.get(ticket) !== session) throw new DOMException('Aborted', 'AbortError'); };
    const budget = (): void => { if (Date.now() - start > 21 * 60000) throw new ApiError('NETWORK_ERROR', '下载状态监测总预算已耗尽', 0); };
    for (;;) {
      assert(); budget();
      let status: Awaited<ReturnType<typeof fetchMusicDownloadStatus>>;
      try {
        status = await fetchMusicDownloadStatus(result.token, session.controller.signal); assert(); budget();
      } catch (error) {
        assert(); budget();
        if (!observationRetryable(error)) throw error;
        failures += 1; lastPendingAt = null;
        degradedObservations.add(session);
        observationMessage.value = `下载状态查询暂时延迟，正在重查原下载（${failures}/3），不会重复发起附件。`;
        schedule();
        if (failures >= 3) throw new StatusObservationExhaustedError();
        await wait(DOWNLOAD_STATUS_RETRY_DELAYS_MS[failures - 1] ?? 2000, session.controller.signal);
        assert(); budget(); continue;
      }
      failures = 0; releaseObservation(session);
      const progress: Partial<DownloadRecord> = {};
      if (typeof status.transferredBytes === 'number' && Number.isSafeInteger(status.transferredBytes) && status.transferredBytes >= 0) progress.transferredBytes = status.transferredBytes;
      if (typeof status.totalBytes === 'number' && Number.isSafeInteger(status.totalBytes) && status.totalBytes >= 0) progress.totalBytes = status.totalBytes;
      patch(ticket, progress);
      if (status.state === 'finished') return null;
      if (status.state === 'failed') return new ApiError(toErrorCode(status.error?.code), status.error?.message || '服务端传输失败，请重新解析', 0);
      if (status.state === 'streaming') { streamingSeen = true; lastPendingAt = null; }
      if (!streamingSeen && status.state === 'pending') {
        // Count only intervals between valid pending observations. A connection
        // timeout/retry gap is not evidence the browser failed to claim a file.
        const now = Date.now(); if (lastPendingAt !== null) pendingMs += now - lastPendingAt;
        lastPendingAt = now;
        if (pendingMs >= 20000) throw new ApiError('DOWNLOAD_EXPIRED', '浏览器尚未领取下载，请允许本站自动下载多个文件后继续', 0);
      }
      await wait(Date.now() - start < 2000 ? 300 : 1000, session.controller.signal);
    }
  }
  function transferTicket(ticket: Ticket): void {
    const result = ticket.record.result; if (!result) { patch(ticket, { status: 'queued' }); schedule(); return; }
    const expires = Date.parse(result.expiresAt);
    if (!Number.isFinite(expires) || expires <= Date.now() + 5000) {
      patch(ticket, { status: 'queued', result: null }); ticket.expiries += 1;
      if (ticket.expiries > 2) patch(ticket, { status: 'error', error: new ApiError('DOWNLOAD_EXPIRED', '下载票据持续过期，请稍后重试', 410), nextRetryAt: null });
      void clean(result.token); return;
    }
    const session: Transfer = { controller: new AbortController() }; transfers.set(ticket, session); patch(ticket, { status: 'downloading' });
    const owns = (): boolean => current(ticket) && transfers.get(ticket) === session && !session.controller.signal.aborted;
    void (async () => {
      let terminal = false;
      try {
        startNativeDownload(result.downloadPath);
        const error = await monitor(ticket, session, result); if (!owns()) return;
        terminal = true;
        if (error && transferRetryable(error) && ticket.record.retryCount < MAX_AUTO_DOWNLOAD_RETRIES) {
          await (session.cleanup ??= clean(result.token)); if (owns()) autoRetry(ticket, error, true);
        } else {
          patch(ticket, error ? { status: 'error', error, nextRetryAt: null } : { status: 'started', error: null, nextRetryAt: null });
          if (error && limited(error)) pauseFor(error);
        }
      } catch (error) {
        if (owns()) {
          const failure = failureOf(error); patch(ticket, { status: 'error', error: failure, nextRetryAt: null });
          // Exhausted idempotent observation retries stop only this attachment;
          // uncertain protocol/410/429 still retain the explicit safety pause.
          if (!(error instanceof StatusObservationExhaustedError)) pauseFor(failure);
        }
      } finally {
        if (!terminal) await (session.cleanup ??= clean(result.token));
        if (transfers.get(ticket) === session) transfers.delete(ticket);
        releaseObservation(session); schedule();
      }
    })();
  }
  function blocked(): boolean {
    if (disposed || !hydrated || paused.value || cleanupTokens.size || cleanupJobs.size || degradedObservations.size) return true;
    for (const [ticket, controller] of resolving) if (controller.signal.aborted || !current(ticket)) return true;
    return false;
  }
  function pump(): void {
    clearRetryTimer(); workerRunning.value = resolving.size > 0 || transfers.size > 0 || cleanupJobs.size > 0;
    if (blocked()) return;
    queue = queue.filter((ticket) => current(ticket) && pending(ticket.record.status));
    const downloadLimit = Math.min(downloadConcurrency.value, MAX_MUSIC_DOWNLOAD_CONCURRENCY);
    if (autoStartDownloads.value) for (const ticket of queue) {
      if (transfers.size >= downloadLimit) break;
      if (ticket.record.status === 'ready') transferTicket(ticket);
      if (blocked()) return;
    }
    const parseLimit = Math.min(parseBatchSize.value, MAX_MUSIC_PARSE_CONCURRENCY);
    let buffered = queue.filter((ticket) => ticket.record.status === 'ready' || ticket.record.status === 'resolving').length, wakeAt = Infinity;
    for (const ticket of queue) {
      if (ticket.record.status !== 'queued') continue;
      const due = ticket.record.nextRetryAt;
      if (due !== null && due > Date.now()) { wakeAt = Math.min(wakeAt, due); continue; }
      if (buffered < parseLimit && resolving.size < parseLimit) { resolveTicket(ticket); buffered += 1; }
    }
    if (Number.isFinite(wakeAt)) retryTimer = setTimeout(() => { retryTimer = null; schedule(); }, Math.max(1, wakeAt - Date.now()));
    workerRunning.value = resolving.size > 0 || transfers.size > 0 || cleanupJobs.size > 0;
  }
  function startDownload(target: MusicDownloadTarget): Promise<void> { enqueueMany([target]); return Promise.resolve(); }
  function retryDownload(key: string): Promise<void> {
    const r = recordsByKey.value[key]; if (r && pushRecords([{ target: r.target, kind: r.kind, preference: { ...preference.value }, status: 'queued', createdAt: r.createdAt }], true).added) resumeQueue(); return Promise.resolve();
  }
  function retryFailed(): void { if (pushRecords(records.value.filter((r) => r.status === 'error').map((r) => ({ target: r.target, kind: r.kind, preference: { ...preference.value }, status: 'queued', createdAt: r.createdAt })), true).added) resumeQueue(); }
  function cancelDownload(key: string): void {
    const record = recordsByKey.value[key]; if (!record || !pending(record.status)) return;
    const active = [...transfers].find(([ticket]) => ticket.record === record);
    if (active) { const session = active[1]; if (record.result) session.cleanup ??= clean(record.result.token); session.controller.abort(); }
    else if (record.result) { void clean(record.result.token); record.result = null; }
    record.status = 'cancelled'; record.error = null; record.nextRetryAt = null; record.updatedAt = Date.now();
    for (const [ticket, controller] of resolving) if (ticket.record === record) controller.abort();
    changed(); clearRetryTimer(); schedule();
  }
  function pauseQueue(): void { clearRetryTimer(); paused.value = true; queueMessage.value = '队列已暂停；当前解析/传输允许结束，后续等待继续。'; }
  function resumeQueue(): void { if (disposed) return; paused.value = false; queueMessage.value = ''; for (const token of [...cleanupTokens]) void clean(token); schedule(); }
  function downloadReady(key: string): boolean {
    const record = recordsByKey.value[key]; if (!record || record.status !== 'ready' || blocked() || transfers.size >= downloadConcurrency.value) return false;
    const ticket = queue.find((item) => item.record === record && current(item)); if (!ticket) return false;
    transferTicket(ticket); return recordsByKey.value[key]?.status === 'downloading';
  }
  function setAutoStartDownloads(value: boolean): void { autoStartDownloads.value = value; schedule(); }
  function cancelAll(): void { pauseQueue(); for (const record of records.value) if (pending(record.status)) cancelDownload(record.key); }
  function removeRecord(key: string): void {
    const r = recordsByKey.value[key]; if (!r || pending(r.status)) return;
    identities.delete(identity(r.target, r.kind)); delete recordsByKey.value[key]; recordOrder.value = recordOrder.value.filter((value) => value !== key); changed();
  }
  function clearFinished(): void {
    const next: Record<string, DownloadRecord> = {}, order: string[] = [];
    for (const r of records.value) if (pending(r.status)) { next[r.key] = r; order.push(r.key); } else identities.delete(identity(r.target, r.kind));
    recordsByKey.value = next; recordOrder.value = order; changed();
  }
  function exportDownloadList(): DownloadListFile { return parseDownloadList({ version: 2, records: records.value.map((r) => ({ target: portableTarget(r.target), kind: r.kind, preference: { ...r.preference }, status: r.status, createdAt: r.createdAt, ...(r.outcome ? { outcome: r.outcome } : {}) })) }); }
  function importDownloadList(value: unknown): { added: number; skipped: number; completed: number; queued: number } {
    const file = parseDownloadList(value); pauseQueue(); queueMessage.value = '列表已合并并暂停；未完成文件重新解析并从头传输。'; return pushRecords(file.records.map((r) => ({ ...r, status: pending(r.status) ? 'queued' : r.status })));
  }
  function flushDownloadPersistence(): Promise<void> {
    if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null; }
    if (!persistence || !hydrated || loadFailed) return Promise.resolve();
    if (saving) return saving.then(() => { if (dirty && persistenceStatus.value !== 'error') return flushDownloadPersistence(); });
    if (!dirty) return Promise.resolve();
    saving = (async () => {
      while (dirty) {
        const version = revision; persistenceStatus.value = 'saving';
        try { const snapshot = exportDownloadList(); await persistence!.save(snapshot); if (revision === version) dirty = false; persistenceError.value = ''; persistenceStatus.value = dirty ? 'saving' : 'saved'; }
        catch { persistenceStatus.value = 'error'; persistenceError.value = '下载列表未能保存，请立即导出 JSON 备份；可稍后重试保存。'; break; }
      }
    })().finally(() => { saving = null; }); return saving;
  }
  function mergeRestored(snapshot: DownloadListFile): void {
    for (const saved of snapshot.records) {
      const key = identities.get(identity(saved.target, saved.kind)), existing = key ? recordsByKey.value[key] : undefined;
      if (saved.status === 'started' && existing?.status === 'queued' && existing.retryCount === 0 && ![...resolving.keys(), ...transfers.keys()].some((ticket) => ticket.record === existing)) {
        existing.status = 'started'; existing.target = { ...saved.target, artists: [...saved.target.artists], metadata: saved.target.metadata ? { ...saved.target.metadata } : undefined };
        existing.preference = { ...saved.preference }; existing.outcome = saved.outcome ? { ...saved.outcome } : undefined; existing.createdAt = saved.createdAt; existing.nextRetryAt = null;
      }
    }
    pushRecords(snapshot.records.map((r) => ({ ...r, status: pending(r.status) ? 'queued' : r.status })));
  }
  function hydrateDownloadList(): Promise<void> {
    if (hydration) return hydration; if (!persistence || hydrated) return Promise.resolve();
    hydration = (async () => {
      try {
        const value = await persistence.load(); if (disposed) return;
        if (value !== undefined && value !== null) {
          const snapshot = parseDownloadList(value); hydrating = true; try { mergeRestored(snapshot); } finally { hydrating = false; }
          if (snapshot.records.length) { paused.value = true; queueMessage.value = '已恢复本地下载列表；未完成文件会重新解析，请点击继续。'; }
        }
        loadFailed = false; persistenceStatus.value = dirty ? 'saving' : 'saved'; persistenceError.value = '';
      } catch { loadFailed = true; if (!disposed) { persistenceStatus.value = 'error'; persistenceError.value = '未能恢复本地列表，已停止自动覆盖本地快照；请导出当前列表并重试存储。'; } }
      finally { hydrated = true; if (!disposed) { if (dirty && !loadFailed) void flushDownloadPersistence(); schedule(); } }
    })().finally(() => { hydration = null; }); return hydration;
  }
  async function retryDownloadPersistence(): Promise<void> {
    if (!persistence || disposed) return; if (hydration) { await hydration; return; }
    if (loadFailed) { hydrated = false; persistenceStatus.value = 'loading'; await hydrateDownloadList(); } else { dirty = true; revision += 1; await flushDownloadPersistence(); }
  }
  async function loadSources(force = false): Promise<void> {
    if (sourcesLoading.value || (sourcesLoaded.value && !force) || disposed) return;
    sourcesLoading.value = true; sourcesError.value = null;
    try { const response = await fetchMusicSources(); if (!disposed) { sources.value = response.sources; sourcesLoaded.value = true; } }
    catch (error) { if (!disposed) sourcesError.value = failureOf(error); } finally { sourcesLoading.value = false; }
  }
  function setSourceId(sourceId: string): void { preference.value = { ...preference.value, sourceId: sources.value.some((s) => s.id === sourceId) ? sourceId : 'auto' }; }
  function setQuality(quality: AudioQualityPreference): void { preference.value = { ...preference.value, quality }; }
  function setDownloadContent(value: DownloadContent): void { if (value === 'all' || isMusicDownloadKind(value)) downloadContent.value = value; }
  function setParseBatchSize(value: MusicParseConcurrency): void { if (MUSIC_PARSE_CONCURRENCY_OPTIONS.includes(value)) { parseBatchSize.value = value; schedule(); } }
  function setDownloadConcurrency(value: MusicDownloadConcurrency): void { if (MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS.includes(value)) { downloadConcurrency.value = value; schedule(); } }
  function setStatusFilter(value: DownloadStatusFilter): void { if (value === 'all' || value === 'completed' || value === 'remaining' || statuses.includes(value)) statusFilter.value = value; }
  function isResolving(key: string): boolean { return recordsByKey.value[key]?.status === 'resolving'; }
  function recordFor(target: MusicDownloadTarget, kind: MusicDownloadKind = 'audio'): DownloadRecord | null { const key = identities.get(identity(target, kind)); return key === undefined ? null : recordsByKey.value[key] ?? null; }
  function recordsFor(target: MusicDownloadTarget, kinds?: readonly MusicDownloadKind[]): DownloadRecord[] { return [...new Set(kinds ?? selectedKinds.value)].flatMap((kind) => { const record = recordFor(target, kind); return record ? [record] : []; }); }
  function errorView(r: DownloadRecord): DownloadRecordErrorView | null { return r.error ? { code: r.error.code, message: r.error.message, retryable: r.error.retryable } : null; }
  if (persistence) void hydrateDownloadList();
  onScopeDispose(() => {
    if (persistence && hydrated) { dirty = true; revision += 1; void flushDownloadPersistence().finally(() => persistence.close()); } else persistence?.close();
    disposed = true; clearRetryTimer(); if (saveTimer !== null) clearTimeout(saveTimer);
    for (const controller of resolving.values()) controller.abort();
    for (const [ticket, session] of transfers) { if (ticket.record.result) session.cleanup ??= clean(ticket.record.result.token); session.controller.abort(); }
    for (const ticket of queue) if (ticket.record.status === 'ready' && ticket.record.result) void clean(ticket.record.result.token);
  });
  return {
    sources, sourcesLoading, sourcesError, sourcesLoaded, preference, recordsByKey, records,
    downloadContent, selectedKinds, setDownloadContent, resolvingCount, queuedCount, readyCount, downloadingCount,
    hasRecords, readySources, effectiveSourceId, sourceOptions, qualityOptions, paused, queueMessage, observationMessage, workerRunning,
    errorView, isResolving, recordFor, recordsFor, loadSources, setSourceId, setQuality, enqueueMany, startDownload,
    retryDownload, retryFailed, cancelDownload, removeRecord, clearFinished, cancelAll, pauseQueue, resumeQueue,
    parseBatchSize, setParseBatchSize, statusFilter, setStatusFilter, filteredRecords, progressSummary,
    exportDownloadList, importDownloadList, downloadConcurrency, setDownloadConcurrency,
    autoStartDownloads, setAutoStartDownloads, downloadReady, persistenceStatus, persistenceError,
    hydrateDownloadList, flushDownloadPersistence, retryDownloadPersistence,
  };
});
