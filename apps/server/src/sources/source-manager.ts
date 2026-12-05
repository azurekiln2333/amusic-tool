import type { MusicDownloadPreference, MusicDownloadTarget, MusicSourceInfo } from '@music-tool/shared';
import { musicUnavailable } from '../errors.js';
import { runWithConcurrency, realGuestFactory, type GuestFactory, type GuestLike, GuestHttpSemaphore } from './host.js';
import { mergeLimits, type MusicLimits } from './limits.js';
import { SourceRegistry, type SourceRecord } from './registry.js';
import { abortable, AutomaticSourceHealth, SuccessfulSourcePreference, createDefaultInspect, resolveCandidate, type AudioInspect, type ResolvedSourceCandidate } from './resolver.js';
export interface LoggerLike {
  info?: (obj: unknown, message?: string) => void;
  warn?: (obj: unknown, message?: string) => void;
  error?: (obj: unknown, message?: string) => void;
}
export interface SourceManagerOptions {
  sourcesDir?: string;
  enabled?: boolean;
  logger?: LoggerLike;
  limits?: Partial<MusicLimits>;
  inspect?: AudioInspect;
  guestFactory?: GuestFactory;
  now?: () => number;
  probePaused?: boolean;
}
interface Slot {
  id: string;
  guest: GuestLike;
  busy: boolean;
}
interface Lease {
  guest: GuestLike;
  release: (healthy: boolean) => void;
}
/** Every active operation owns a distinct guest, even when source IDs match.
 * Permits include creation/init, so in-flight creations cannot exceed capacity.
 * Only idle slots can be reused or evicted. Waiters are bounded and cancellable.
 */
class LeasePool {
  private readonly slots = new Set<Slot>();
  private readonly permits: GuestHttpSemaphore;
  private readonly closing = new AbortController();
  constructor(private readonly factory: GuestFactory, private readonly limits: MusicLimits, private readonly log: (m: string) => void) {
    this.permits = new GuestHttpSemaphore(limits.maxSourceProcesses, 64);
  }
  private discard(slot: Slot): void {
    if (this.slots.delete(slot))
      slot.guest.close();
  }
  async acquire(record: SourceRecord, caller: AbortSignal, deadline: number, now: () => number, onAttempt?:()=>void): Promise<Lease> {
    const controller = new AbortController();
    const signal = AbortSignal.any([caller, this.closing.signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - now()));
    let releasePermit: (() => void) | undefined;
    let slot: Slot | undefined;
    try {
      releasePermit = await this.permits.acquire(signal);
      if (signal.aborted || now() >= deadline)
        throw musicUnavailable('解析租用已取消');
      onAttempt?.();
      slot = [...this.slots].find(s => !s.busy && s.id === record.manifest.id);
      if (slot)
        slot.busy = true;
      else {
        // A permit ensures that if the physical pool is full at least one slot is idle.
        if (this.slots.size >= this.limits.maxSourceProcesses) {
          const idle = [...this.slots].find(s => !s.busy);
          if (idle)
            this.discard(idle);
        }
        if (record.script === null)
          throw musicUnavailable('音源脚本缺失');
        const remaining = Math.max(1, deadline - now());
        const creation = this.factory({ signal, sourceId: record.manifest.id, script: record.script, limits: { ...this.limits, initTimeoutMs: Math.min(remaining, this.limits.initTimeoutMs), guestStartTimeoutMs: Math.min(remaining, this.limits.guestStartTimeoutMs) }, log: this.log });
        void creation.then(g => {
          if (signal.aborted)
            g.close();
        }).catch(() => undefined);
        const guest = await abortable(creation, signal);
        slot = { id: record.manifest.id, guest, busy: true };
        this.slots.add(slot);
        const initController = new AbortController();
        const initSignal = AbortSignal.any([signal, initController.signal]);
        const close = (): void => {
          if (slot)
            this.discard(slot);
        };
        initSignal.addEventListener('abort', close, { once: true });
        const initTimer = setTimeout(() => initController.abort(), Math.max(0, Math.min(this.limits.initTimeoutMs, deadline - now())));
        try {
          const init = await abortable(guest.init(), initSignal);
          if (!init.ok)
            throw musicUnavailable('音源初始化失败');
        }
        finally {
          clearTimeout(initTimer);
          initSignal.removeEventListener('abort', close);
        }
      }
      if (signal.aborted || now() >= deadline)
        throw musicUnavailable('解析租用已取消');
      const owned = slot;
      const permit = releasePermit;
      let released = false;
      const cancel = (): void => release(false);
      const release = (healthy: boolean): void => {
        if (released)
          return;
        released = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        if (!healthy || signal.aborted)
          this.discard(owned);
        else
          owned.busy = false;
        permit();
      };
      signal.addEventListener('abort', cancel, { once: true });
      return { guest: owned.guest, release };
    }
    catch (error) {
      if (slot)
        this.discard(slot);
      releasePermit?.();
      clearTimeout(timer);
      throw error;
    }
  }
  closeAll(): void {
    this.closing.abort(); for (const slot of [...this.slots])
      this.discard(slot);
  }
}
export class SourceManager {
  private readonly health = new AutomaticSourceHealth();
  private readonly sourcePreference = new SuccessfulSourcePreference();
  private readonly limits: MusicLimits;
  private readonly registry: SourceRegistry;
  private readonly pool: LeasePool;
  private readonly inspect: AudioInspect;
  private readonly now: () => number;
  private readonly enabled: boolean;
  private readonly log: (message: string) => void;
  private closed = false;
  private readonly operations = new Set<AbortController>();
  constructor(options: SourceManagerOptions = {}) {
    this.limits = mergeLimits(options.limits);
    this.enabled = options.enabled ?? true;
    this.now = options.now ?? Date.now;
    this.log = message => options.logger?.warn?.({}, message);
    const factory = options.guestFactory ?? realGuestFactory;
    this.registry = new SourceRegistry({ sourcesDir: options.sourcesDir, limits: this.limits, guestFactory: factory, log: this.log, probePaused: options.probePaused });
    this.pool = new LeasePool(factory, this.limits, this.log);
    this.inspect = options.inspect ?? createDefaultInspect(this.limits);
  }
  async listSources(): Promise<MusicSourceInfo[]> {
    if (!this.enabled)
      return this.registry.publicInfos().map(i => ({ ...i, message: '音源功能已关闭' })); await this.registry.initialize(); return this.registry.publicInfos();
  }
  async ensureInitialized(): Promise<void> {
    if (this.enabled && !this.closed)
      await this.registry.initialize();
  }
  resolve(target: MusicDownloadTarget, preference: MusicDownloadPreference, options: {
    signal?: AbortSignal;
  } = {}): Promise<ResolvedSourceCandidate> {
    const deadline = this.now() + this.limits.totalResolveBudgetMs;
    const controller = new AbortController();
    this.operations.add(controller);
    const abort = (): void => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted || this.closed)
      abort();
    const timer = setTimeout(abort, Math.max(0, deadline - this.now()));
    return abortable(this.resolveWithin(target, preference, controller.signal, deadline), controller.signal).finally(() => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); this.operations.delete(controller); });
  }
  private async resolveWithin(target: MusicDownloadTarget, preference: MusicDownloadPreference, signal: AbortSignal, deadline: number): Promise<ResolvedSourceCandidate> {
    if (!this.enabled || this.closed || signal.aborted)
      throw musicUnavailable();
    await abortable(this.registry.initialize(signal), signal);
    return resolveCandidate(target, preference, {
      health: this.health,
      sourcePreference: this.sourcePreference,
      records: this.registry.all, signal, deadline, limits: this.limits, now: this.now, inspect: this.inspect, log: this.log,
      resolveOnce: async (record, payload, _quality, stageOptions) => {
        const activeSignal = stageOptions?.signal ?? signal;
        const activeDeadline = Math.min(deadline, stageOptions?.deadline ?? deadline);
        let lease: Lease | undefined;
        let healthy = false;
        const stage = new AbortController();
        const joined = AbortSignal.any([activeSignal, stage.signal]);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          lease = await this.pool.acquire(record, joined, activeDeadline, this.now, stageOptions?.onAttempt);
          const remaining = Math.max(1, Math.min(this.limits.resolveTimeoutMs, activeDeadline - this.now()));
          timer = setTimeout(() => stage.abort(), remaining);
          const outcome = await abortable(lease.guest.resolve(payload, remaining), joined);
          healthy = outcome.ok && !joined.aborted && this.now() < activeDeadline;
          return outcome;
        }
        catch {
          return { ok: false, error: '音源解析失败或超时' };
        }
        finally {
          if (timer)
            clearTimeout(timer);
          lease?.release(healthy);
        }
      }
    });
  }
  async close(): Promise<void> {
    if (this.closed)
      return; this.closed = true; for (const c of this.operations)
      c.abort(); this.registry.close(); this.pool.closeAll();
  }
}
export async function initializeRecords(records: readonly SourceRecord[], limit: number, worker: (record: SourceRecord) => Promise<void>): Promise<void> { await runWithConcurrency(records, limit, record => worker(record)); }
