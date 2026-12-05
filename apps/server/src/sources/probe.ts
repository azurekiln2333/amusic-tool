import type { AudioQuality, MusicSourceStatus, Platform } from '@music-tool/shared';

import { resolveSourcesDir } from './manifest.js';
import { mergeLimits, type MusicLimits } from './limits.js';
import { SourceRegistry } from './registry.js';
import { realGuestFactory, type GuestFactory } from './host.js';

/**
 * 16 源有界初始化探测（AC1 / AC5 / design.md 第 1 步）。
 *
 * 产出**逐源运行结果**，不是“通过报告”：暂停源仍保留 paused 状态，
 * 浏览器包装依赖或缺失桥接的源如实记为 unsupported/error。
 * 首轮探测不请求音频；允许脚本自身初始化所需的出网（经父进程守卫）。
 */

export interface SourceProbeEntry {
  id: string;
  name: string;
  version: string;
  state: MusicSourceStatus;
  /** 按平台的能力（音质） */
  capabilities: Partial<Record<Platform, AudioQuality[]>>;
  /** 该源声明支持的平台（已映射到本项目平台） */
  platforms: Platform[];
  errorReason?: string;
  initMs?: number;
  sha256?: string | null;
}

export interface SourceProbeReport {
  generatedAt: string;
  sourcesDir: string;
  total: number;
  readyCount: number;
  entries: SourceProbeEntry[];
}

export interface SourceProbeOptions {
  sourcesDir?: string;
  limits?: Partial<MusicLimits>;
  guestFactory?: GuestFactory;
  log?: (message: string) => void;
  /** 默认 true：为暂停源也跑一次诊断初始化 */
  probePaused?: boolean;
}

export async function runSourceProbe(options: SourceProbeOptions = {}): Promise<SourceProbeReport> {
  const limits = mergeLimits(options.limits);
  const registry = new SourceRegistry({
    ...(options.sourcesDir === undefined ? {} : { sourcesDir: options.sourcesDir }),
    limits,
    guestFactory: options.guestFactory ?? realGuestFactory,
    ...(options.log === undefined ? {} : { log: options.log }),
    probePaused: options.probePaused ?? true,
  });

  await registry.initialize();

  const entries: SourceProbeEntry[] = registry.all.map((record) => {
    const platforms = Object.keys(record.result.capabilities) as Platform[];
    const capabilities: Partial<Record<Platform, AudioQuality[]>> = {};
    for (const platform of platforms) {
      capabilities[platform] = record.result.capabilities[platform]?.qualities ?? [];
    }
    const entry: SourceProbeEntry = {
      id: record.manifest.id,
      name: record.result.name,
      version: record.result.version,
      state: record.result.state,
      capabilities,
      platforms,
      sha256: record.sha256,
    };
    if (record.result.errorReason !== undefined) {
      entry.errorReason = record.result.errorReason;
    }
    if (record.result.initMs !== undefined) {
      entry.initMs = record.result.initMs;
    }
    return entry;
  });

  return {
    generatedAt: new Date().toISOString(),
    sourcesDir: resolveSourcesDir(options.sourcesDir),
    total: entries.length,
    readyCount: entries.filter((entry) => entry.state === 'ready').length,
    entries,
  };
}
