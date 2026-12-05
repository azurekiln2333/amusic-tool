import { abortable } from './resolver.js';
import { musicUnavailable } from '../errors.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AudioQuality, MusicSourceInfo, Platform } from '@music-tool/shared';
import { runWithConcurrency, type GuestFactory } from './host.js';
import type { MusicLimits } from './limits.js';
import { SOURCE_MANIFEST, resolveSourcesDir } from './manifest.js';
import { LX_PLATFORM_TO_PLATFORM, normalizeQuality, type PlatformCapability, type SourceCapabilities, type SourceManifestEntry, type SourceRuntimeResult, } from './types.js';
/** 一条音源的完整运行记录 */
export interface SourceRecord {
  manifest: SourceManifestEntry;
  filePath: string;
  /** 脚本原文；缺失时为 null */
  script: string | null;
  sha256: string | null;
  result: SourceRuntimeResult;
}
export interface SourceRegistryOptions {
  sourcesDir?: string;
  limits: MusicLimits;
  guestFactory: GuestFactory;
  log?: (message: string) => void;
  /** 是否为暂停源也执行一次诊断初始化（状态仍保留 paused） */
  probePaused?: boolean;
}
/** 从脚本头部注释解析名称/版本（容忍多种写法） */
export function parseScriptHeader(script: string): {
  name?: string;
  version?: string;
} {
  const head = script.slice(0, 4096);
  const comment = head.match(/\/\*[^]*?\*\//)?.[0] ?? '';
  const pick = (keys: readonly string[]): string | undefined => {
    for (const key of keys) {
      const re = new RegExp(`^\\s*[*\\s/]*@${key}\\s*(?:[:：]\\s*)?(.+)$`, 'im');
      const match = re.exec(comment);
      const value = match?.[1]?.trim();
      if (value !== undefined && value !== '' && value.length <= 120) {
        return value;
      }
    }
    return undefined;
  };
  return {
    name: pick(['name', '名称']),
    version: pick(['version', '版本']),
  };
}
interface RawInitedSource {
  name?: unknown;
  actions?: unknown;
  qualitys?: unknown;
  qualities?: unknown;
}
/**
 * 把 `inited` 载荷归一成按平台的能力。
 *
 * 关键：按平台分别记录音质，绝不把 A 平台的音质并到 B 平台。
 */
export function extractCapabilities(payload: unknown): SourceCapabilities {
  if (typeof payload !== 'object' || payload === null) {
    return {};
  }
  const record = payload as Record<string, unknown>;
  const sources = (record['sources'] ?? record) as unknown;
  if (typeof sources !== 'object' || sources === null) {
    return {};
  }
  const capabilities: SourceCapabilities = {};
  for (const [lxCode, raw] of Object.entries(sources as Record<string, unknown>)) {
    const platform = LX_PLATFORM_TO_PLATFORM[lxCode];
    if (platform === undefined) {
      // kw/kg/mg/local 等不在本项目歌单平台内，忽略（不扩展平台）
      continue;
    }
    if (typeof raw !== 'object' || raw === null) {
      continue;
    }
    const entry = raw as RawInitedSource;
    const actions = Array.isArray(entry.actions)
      ? entry.actions.filter((a): a is string => typeof a === 'string')
      : [];
    const qualitySource = entry.qualitys ?? entry.qualities;
    const qualities: AudioQuality[] = [];
    const wireQualities: Partial<Record<AudioQuality, string>> = {};
    if (Array.isArray(qualitySource)) {
      for (const q of qualitySource) {
        const normalized = normalizeQuality(q);
        if (normalized !== null && !qualities.includes(normalized)) {
          qualities.push(normalized);
          wireQualities[normalized] = String(q);
        }
      }
    }
    const capability: PlatformCapability = { actions, qualities, wireQualities };
    capabilities[platform] = capability;
  }
  return capabilities;
}
/** 把内部能力映射为共享目录契约（平台 → 音质数组） */
function toPublicCapabilities(capabilities: SourceCapabilities): Partial<Record<Platform, AudioQuality[]>> {
  const out: Partial<Record<Platform, AudioQuality[]>> = {};
  for (const [platform, capability] of Object.entries(capabilities) as Array<[
    Platform,
    PlatformCapability
  ]>) {
    out[platform] = capability.qualities;
  }
  return out;
}
/** 16 源注册表：静态清单 + 运行结果 */
export class SourceRegistry {
  private readonly records: SourceRecord[];
  private initialized = false;
  private initializing: Promise<void> | null = null;
  private closed = false;
  private initializationController: AbortController | null = null;
  private initializationWaiters = 0;
  private readonly activeGuests = new Set<import('./host.js').GuestLike>();
  close(): void {
    this.closed = true;
    this.initializationController?.abort();
    for (const guest of this.activeGuests)
      guest.close();
    this.activeGuests.clear();
  }
  constructor(private readonly options: SourceRegistryOptions) {
    const dir = resolveSourcesDir(options.sourcesDir);
    this.records = SOURCE_MANIFEST.map((manifest) => {
      const filePath = join(dir, ...manifest.relativePath.split('/'));
      let script: string | null = null;
      let sha256: string | null = null;
      if (existsSync(filePath)) {
        try {
          const buffer = readFileSync(filePath);
          script = buffer.toString('utf8');
          sha256 = createHash('sha256').update(buffer).digest('hex');
        }
        catch {
          script = null;
        }
      }
      return {
        manifest,
        filePath,
        script,
        sha256,
        result: {
          state: manifest.pausedByDefault ? 'paused' : 'uninitialized',
          name: manifest.fallbackName,
          version: manifest.fallbackVersion,
          capabilities: {},
          ...(script === null ? { errorReason: `音源文件缺失：${manifest.relativePath}` } : {}),
        },
      };
    });
    if (scriptMissing(this.records)) {
      // 记录目录缺失原因，供目录接口展示，不影响服务启动
      this.options.log?.(`音源目录缺失或为空：${dir}`);
    }
  }
  get all(): readonly SourceRecord[] {
    return this.records;
  }
  get(id: string): SourceRecord | undefined {
    return this.records.find((record) => record.manifest.id === id);
  }
  get isInitialized(): boolean {
    return this.initialized;
  }
  /** 触发一次全量初始化（幂等、可并发调用） */
  async initialize(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || this.closed)
      throw musicUnavailable('初始化已取消');
    if (this.initialized)
      return;
    // A cancelled generation must finish releasing its guests before a retry
    // creates new work. Never count the retry as a waiter of the dead generation.
    if (this.initializing && this.initializationController?.signal.aborted) {
      const previous = this.initializing;
      await (signal ? abortable(previous, signal) : previous);
      if (this.closed || signal?.aborted)
        throw musicUnavailable('初始化已取消');
      return this.initialize(signal);
    }
    this.initializationWaiters++;
    try {
      const work = this.initializeInternal();
      await (signal ? abortable(work, signal) : work);
    }
    finally {
      this.initializationWaiters--;
      if (this.initializationWaiters === 0 && !this.initialized) {
        this.initializationController?.abort();
        for (const guest of this.activeGuests)
          guest.close();
      }
    }
  }
  private async initializeInternal(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (this.initializing !== null) {
      return this.initializing;
    }
    const controller = new AbortController();
    this.initializationController = controller;
    this.initializing = this.runInitialization(controller.signal).finally(() => {
      this.initializing = null;
      this.initializationController = null;
      this.initialized = !controller.signal.aborted;
    });
    return this.initializing;
  }
  private async runInitialization(signal?: AbortSignal): Promise<void> {
    await runWithConcurrency(this.records, this.options.limits.maxSourceProcesses, async (record) => {
      await this.initializeOne(record, signal);
    });
  }
  private async initializeOne(record: SourceRecord, signal?: AbortSignal): Promise<void> {
    if (this.closed || signal?.aborted)
      return;
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, this.options.limits.initTimeoutMs);
    try {
      await this.initializeOneWithin(record, controller.signal);
    }
    finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  private async initializeOneWithin(record: SourceRecord, signal: AbortSignal): Promise<void> {
    if (this.closed || signal.aborted)
      return;
    const header = record.script === null ? {} : parseScriptHeader(record.script);
    const name = header.name ?? record.manifest.fallbackName;
    const version = header.version ?? record.manifest.fallbackVersion;
    if (record.script === null) {
      record.result = {
        state: 'error',
        name,
        version,
        capabilities: {},
        errorReason: `音源文件缺失：${record.manifest.relativePath}`,
        checkedAt: new Date().toISOString(),
        ...(record.sha256 === null ? {} : { sha256: record.sha256 }),
      };
      return;
    }
    const label = `${record.manifest.id}`;
    const paused = record.manifest.pausedByDefault && this.options.probePaused !== true;
    if (paused) {
      record.result = {
        state: 'paused',
        name,
        version,
        capabilities: {},
        errorReason: '该音源在来源中标记为暂停，未加入自动候选',
        checkedAt: new Date().toISOString(),
        ...(record.sha256 === null ? {} : { sha256: record.sha256 }),
      };
      return;
    }
    record.result = {
      state: 'initializing',
      name,
      version,
      capabilities: {},
      ...(record.sha256 === null ? {} : { sha256: record.sha256 }),
    };
    let guest: import('./host.js').GuestLike | undefined;
    try {
      const creation = this.options.guestFactory({
        signal,
        sourceId: label,
        script: record.script,
        limits: this.options.limits,
        log: this.options.log,
      });
      void creation.then(g => {
        if (this.closed || signal?.aborted)
          g.close();
      }).catch(() => undefined);
      guest = signal ? await abortable(creation, signal) : await creation;
      if (this.closed || signal?.aborted) {
        guest.close();
        return;
      }
      this.activeGuests.add(guest);
      const cancel = (): void => guest?.close();
      signal.addEventListener('abort', cancel, { once: true });
      let init;
      try {
        init = await abortable(guest.init(), signal);
      }
      finally {
        signal.removeEventListener('abort', cancel);
      }
      if (!init.ok) {
        const id = record.manifest.id;
        const pausedResult = record.manifest.pausedByDefault;
        record.result = {
          state: pausedResult ? 'paused' : 'error',
          name,
          version,
          capabilities: {},
          errorReason: '音源初始化失败或运行环境不兼容',
          checkedAt: new Date().toISOString(),
          initMs: init.elapsedMs,
          ...(record.sha256 === null ? {} : { sha256: record.sha256 }),
          ...(id === '' ? {} : {}),
        };
        return;
      }
      const capabilities = extractCapabilities(init.sources);
      const hasAny = Object.values(capabilities).some(cap => cap.actions.includes('musicUrl') && cap.qualities.length > 0);
      record.result = {
        state: record.manifest.pausedByDefault ? 'paused' : hasAny ? 'ready' : 'unsupported',
        name,
        version,
        capabilities,
        ...(record.manifest.pausedByDefault
          ? { errorReason: '诊断初始化完成，但来源标记为暂停，未加入自动候选' }
          : hasAny
            ? {}
            : { errorReason: '初始化完成但未声明支持 QQ 音乐/网易云（或缺少 musicUrl）' }),
        checkedAt: new Date().toISOString(),
        initMs: init.elapsedMs,
        ...(record.sha256 === null ? {} : { sha256: record.sha256 }),
      };
    }
    catch (error) {
      record.result = {
        state: record.manifest.pausedByDefault ? 'paused' : 'error',
        name,
        version,
        capabilities: {},
        errorReason: '音源运行环境启动失败',
        checkedAt: new Date().toISOString(),
        ...(record.sha256 === null ? {} : { sha256: record.sha256 }),
      };
    }
    finally {
      if (guest)
        this.activeGuests.delete(guest);
      guest?.close();
    }
  }
  /** 共享目录契约：16 条全量（含 paused/unsupported/error） */
  publicInfos(): MusicSourceInfo[] {
    return this.records.map((record) => {
      const info: MusicSourceInfo = {
        id: record.manifest.id,
        name: record.result.name,
        version: record.result.version,
        status: record.result.state,
        capabilities: toPublicCapabilities(record.result.capabilities),
      };
      if (record.result.errorReason !== undefined) {
        info.message = record.result.errorReason;
      }
      if (record.result.checkedAt !== undefined) {
        info.lastCheckedAt = record.result.checkedAt;
      }
      return info;
    });
  }
}
function scriptMissing(records: readonly SourceRecord[]): boolean {
  return records.every((record) => record.script === null);
}
