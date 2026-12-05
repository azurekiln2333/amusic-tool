import type { AudioQuality, MusicSourceStatus, Platform } from '@music-tool/shared';

/**
 * 音源模块内部类型。
 *
 * 对外契约（下载目标、目录信息、解析结果）由 `packages/shared/src/download.ts` 拥有；
 * 这里只补充**服务端内部**需要的形状：LX 平台码、每平台能力、桥接结果。
 * 避免把 LX 协议细节泄漏到 HTTP/前端层。
 */

/** 音质档位直接复用共享契约，避免两处联合类型漂移 */
export type MusicQualityKey = AudioQuality;

/**
 * 质量阶梯：默认从无损到有损。
 *
 * 与 shared 的 `AUDIO_QUALITY_FALLBACK_ORDER` 保持一致：
 * flac24bit → flac → 320k → 128k。Atmos/master 不在阶梯内。
 */
export { AUDIO_QUALITY_FALLBACK_ORDER as QUALITY_LADDER } from '@music-tool/shared';

/**
 * 单个平台的能力声明（内部形状）。
 *
 * 关键：`qualities` 是**该平台自己的**音质集合，不能把别的平台的音质合并进来。
 * 源 1 的 wy/tx 音质表不同，合并会伪造能力（AC7）。
 */
export interface PlatformCapability {
  /** 规范化后的音质档位（该平台可用） */
  qualities: MusicQualityKey[];
  /** 该平台声明的 action 列表；解析前要求包含 `musicUrl` */
  actions: string[];
  /** 原始源音质键，例如 flac24bit 对应 hires */
  wireQualities?: Partial<Record<AudioQuality, string>>;
}

/** 源按平台分组的能力；平台用本项目 `Platform`（qq/netease），不是 LX 码 */
export type SourceCapabilities = Partial<Record<Platform, PlatformCapability>>;

/**
 * 归一化：把源声明的一个音质键折叠到共享档位。
 *
 * - `hires` 作为审计过的别名映射到 `flac24bit`（仅当源自己声明 hires 时才生效，
 *   不给其他源“补”这个能力）。
 * - `192k` / `256k` 等非标准有损键**不**折叠（返回 null），避免伪造档位。
 */
export function normalizeQuality(raw: unknown): MusicQualityKey | null {
  if (typeof raw !== 'string') {
    return null;
  }
  switch (raw.trim().toLowerCase()) {
    case '128k':
      return '128k';
    case '320k':
      return '320k';
    case 'flac':
      return 'flac';
    case 'flac24bit':
      return 'flac24bit';
    case 'hires':
      // 别名：仅在源已声明该键时成立，不代表所有源都有 24bit
      return 'flac24bit';
    default:
      return null;
  }
}

/** 源生命周期状态：直接复用共享联合，不新增状态 */
export type SourceState = MusicSourceStatus;

/** 清单条目：静态、可测试、不含运行结果 */
export interface SourceManifestEntry {
  /** 稳定 ID，例如 `src-01` */
  readonly id: string;
  /** 相对音源根目录的路径（POSIX 分隔符） */
  readonly relativePath: string;
  /** 审计得到的展示名（运行时以脚本头部为准，此值为回退） */
  readonly fallbackName: string;
  /** 审计得到的版本（运行时以脚本头部为准，此值为回退） */
  readonly fallbackVersion: string;
  /** 是否默认暂停（不加入自动候选） */
  readonly pausedByDefault: boolean;
}

/** 运行结果：由探测/初始化写入 */
export interface SourceRuntimeResult {
  state: SourceState;
  /** 脚本头部解析出的展示名 */
  name: string;
  version: string;
  /** 按平台分组的能力（已做 LX→本项目平台映射） */
  capabilities: SourceCapabilities;
  /** 可公开的失败原因（不含凭据/上游报文） */
  errorReason?: string;
  /** 最近检查时间 ISO */
  checkedAt?: string;
  /** 初始化耗时毫秒 */
  initMs?: number;
  /** 脚本文件 SHA-256 */
  sha256?: string;
}

/** LX 平台码 → 本项目歌单平台 */
export const LX_PLATFORM_TO_PLATFORM: Readonly<Record<string, Platform>> = {
  tx: 'qq',
  wy: 'netease',
};

/** 本项目歌单平台 → LX 平台码 */
export const PLATFORM_TO_LX: Readonly<Record<Platform, string>> = {
  qq: 'tx',
  netease: 'wy',
};

/** 解析前必须存在的 action */
export const REQUIRED_ACTION = 'musicUrl';

/** 判断平台能力是否可用于解析（必须声明 musicUrl 且有音质） */
export function isPlatformResolvable(capability: PlatformCapability | undefined): boolean {
  if (capability === undefined) {
    return false;
  }
  return capability.actions.includes(REQUIRED_ACTION) && capability.qualities.length > 0;
}
