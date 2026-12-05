import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SourceManifestEntry } from './types.js';

/**
 * 16 个音源的静态清单（R1 / AC1）。
 *
 * 设计原则：
 * - **全部登记**，不遗漏暂停源；运行时状态由探测写入，清单本身不做可用性声明。
 * - 稳定 ID 与相对路径固定，脚本文件保持原始字节，不改写、不重命名。
 * - SHA-256、头部名称/版本在运行时计算/解析后写入运行结果，不在此静态固化，
 *   以免用户更新脚本后清单失配。
 *
 * 路径锚定见 `resolveSourcesDir()`：不依赖 cwd，开发树与 release 布局都可定位。
 */

/** 普通音源目录（15 个） */
const COMMON_DIR = 'common';

/** 暂停音源目录（1 个） */
const PAUSED_DIR = 'paused';

function common(index: number): SourceManifestEntry {
  const padded = String(index).padStart(2, '0');
  return {
    id: `src-${padded}`,
    relativePath: `${COMMON_DIR}/source-${padded}.js`,
    fallbackName: `本地音源 ${String(index)}`,
    fallbackVersion: 'unknown',
    pausedByDefault: false,
  };
}

export const SOURCE_MANIFEST: readonly SourceManifestEntry[] = [
  common(1),
  common(2),
  common(3),
  common(4),
  common(5),
  common(6),
  common(7),
  common(8),
  common(9),
  common(10),
  common(11),
  common(12),
  common(13),
  common(14),
  common(15),
  {
    id: 'src-exclusive-v6',
    relativePath: `${PAUSED_DIR}/lx-music-source-v6-fixed.js`,
    fallbackName: '独家音源 v6',
    fallbackVersion: '6',
    pausedByDefault: true,
  },
];

/** 清单中的 ID 集合，供快速校验 */
const MANIFEST_BY_ID: ReadonlyMap<string, SourceManifestEntry> = new Map(
  SOURCE_MANIFEST.map((entry) => [entry.id, entry]),
);

export function getManifestEntry(id: string): SourceManifestEntry | undefined {
  return MANIFEST_BY_ID.get(id);
}

/**
 * 定位音源根目录（开发树的 `music-sources/` 或发布包的 `sources/`）。
 *
 * 解析顺序（显式优先，且**不依赖 cwd**）：
 * 1. `explicit` 参数（主会话的 `config.musicSourcesDir`，来自 `MUSIC_SOURCES_DIR`/`SOURCES_DIR`）
 * 2. `SOURCES_DIR` 环境变量
 * 3. 模块相对路径候选——注意两种布局**层级不同**，不能共用一个 `../..` 数：
 *    - 源码树：`<repo>/apps/server/src/sources` → 4 层到 `<repo>`，候选 `<repo>/music-sources`
 *    - 发布包：`<release>/server/sources`   → 2 层到 `<release>`，候选 `<release>/sources`
 *
 * 返回目录路径，**不保证存在**；调用方用 `existsSync` 判定，并把缺失当作
 * `error` 状态的原因（不新增状态、不崩溃）。
 */
export function resolveSourcesDir(explicit?: string): string {
  if (explicit !== undefined && explicit.trim() !== '') {
    return isAbsolute(explicit) ? explicit : resolve(process.cwd(), explicit);
  }
  const envDir = process.env.SOURCES_DIR?.trim();
  if (envDir !== undefined && envDir !== '') {
    return isAbsolute(envDir) ? envDir : resolve(process.cwd(), envDir);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, '..', '..', '..', '..');
  const releaseRoot = resolve(here, '..', '..');

  // 顺序：发布布局 → 源码布局 → 两边的兜底同名目录
  const candidates = [
    join(releaseRoot, 'sources'), // <release>/server/sources → <release>/sources
    join(repoRoot, 'music-sources'), // <repo>/apps/server/src/sources → <repo>/music-sources
    join(repoRoot, 'sources'), // 源码树显式 SOURCES_DIR 之外的兜底
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  // 都不存在时返回源码布局候选，让上层记录「目录缺失」的 error 原因
  return candidates[1] ?? join(repoRoot, 'music-sources');
}

/** 校验清单中每个条目在给定根目录下是否存在 */
export function findMissingSources(
  sourcesDir: string,
  manifest: readonly SourceManifestEntry[] = SOURCE_MANIFEST,
): SourceManifestEntry[] {
  return manifest.filter((entry) => {
    const full = join(sourcesDir, ...entry.relativePath.split('/'));
    return !existsSync(full);
  });
}
