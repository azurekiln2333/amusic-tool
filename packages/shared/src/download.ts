/**
 * 歌曲音频、封面和歌词下载的跨端契约。
 *
 * 设计原则（与 `types.ts` 一致）：前端、后端路由、音源解析器共用同一份类型，
 * 平台差异和音源差异都留在服务端，浏览器只看到「目标歌曲 + 偏好 + 结果」。
 *
 * 重要边界（audio task design.md）：
 * - 这里的 `platform` / `songId` 沿用 `Song` 的原语义，**不**因为音源要求别的 ID 就替换；
 *   音源需要的附加标识（如 QQ 的数值 songid、strMediaMid）只能来自适配器已核实的字段，
 *   通过可选 `metadata` 携带。
 * - `requestedQuality` 是用户/策略请求的档位，`detectedFormat` 是服务端实际探测到的格式；
 *   两者不得混用，源内部降级不能被报告成无损。
 * - token 是不透明的一次性凭证，前端只能把它当作 `downloadPath` 的一部分，
 *   不允许构造任意上游 URL 或自带 headers。
 */

import type { Platform, Song, SongMetadata } from './types.js';

/**
 * 音频音质档位，从高到低。
 *
 * 顺序即无损优先策略的降级顺序：`flac24bit`/hires → `flac` → `320k` → `128k`。
 * 注意：这也是「请求档位」。源码内部可能自行降级，实际格式见 `MusicResolveResult.detectedFormat`。
 */
export type AudioQuality = 'flac24bit' | 'flac' | '320k' | '128k';

/** 请求音质：`auto` 表示交给服务端按无损优先策略决定 */
export type AudioQualityPreference = 'auto' | AudioQuality;

/** Separate files in the same download queue; an audio omission keeps old callers compatible. */
export const MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS = [1, 2, 3, 5, 10, 20] as const;
export type MusicDownloadConcurrency = typeof MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS[number];
export const DEFAULT_MUSIC_DOWNLOAD_CONCURRENCY: MusicDownloadConcurrency = 3;
export const MAX_MUSIC_DOWNLOAD_CONCURRENCY = 20;

export const MUSIC_PARSE_CONCURRENCY_OPTIONS = [1, 2, 5, 10, 20] as const;
export type MusicParseConcurrency = typeof MUSIC_PARSE_CONCURRENCY_OPTIONS[number];
export const DEFAULT_MUSIC_PARSE_CONCURRENCY: MusicParseConcurrency = 5;
export const MAX_MUSIC_PARSE_CONCURRENCY = 20;

export type MusicDownloadKind = 'audio' | 'cover' | 'lyrics';
export const MUSIC_DOWNLOAD_KIND_LABELS: Record<MusicDownloadKind, string> = {
  audio: '音频', cover: '封面', lyrics: '歌词',
};
export function isMusicDownloadKind(value: unknown): value is MusicDownloadKind {
  return value === 'audio' || value === 'cover' || value === 'lyrics';
}

/** 下载偏好：源（`auto` 或登记 ID）+ 请求音质 */
export interface MusicDownloadPreference {
  /**
   * `auto` = 按策略自动选源；否则为 `MusicSourceInfo.id`。
   * 手动指定源时服务端只尝试该源，不换源。
   */
  sourceId: string;
  quality: AudioQualityPreference;
}

/** 侧别：比对两侧（A / B）的身份标记，不参与跨平台歌曲身份 */
export type DownloadSide = 'A' | 'B';

/** 来源元信息：只允许已核实的标量，避免把原始上游报文塞进共享类型 */
export type MusicSourceMetadata = SongMetadata;

/**
 * 一次下载请求的目标歌曲。
 *
 * 与 `Song` 的区别：这里额外携带**平台**和（可选的）歌单/侧别/行号，
 * 因为 `Song.id` 本身没有平台维度，A/B 两侧可能是不同平台。
 */
export interface MusicDownloadTarget {
  /** 歌曲所属音乐平台（歌单来源平台，不是音源声明平台） */
  platform: Platform;
  /** 平台内歌曲标识，语义与 `Song.id` 完全一致（QQ=songmid，网易=数字 ID 字符串） */
  songId: string;
  /** 展示信息快照：记录里要能显示用户当时点的是哪首歌，不随歌单变化 */
  title: string;
  artists: string[];
  album: string;
  /** 时长（秒） */
  duration: number;
  /** 来源歌单 ID（可选，服务端在有歌单上下文时可能用到） */
  playlistId?: string;
  /** 该歌曲来自比对的哪一侧；预览等单歌单场景留空 */
  side?: DownloadSide;
  /** 原歌单内的行号（1 起），用于重复曲目的 UI 定位 */
  index?: number;
  /** 已核实的附加来源元信息（如音源要求的其他媒体标识） */
  metadata?: MusicSourceMetadata;
}

/**
 * 音源运行状态。
 *
 * - `uninitialized`：尚未探测
 * - `initializing`：正在初始化
 * - `ready`：初始化兼容（**不代表**每首歌都能解析出有效音频）
 * - `paused`：音源清单中标记为默认暂停
 * - `unsupported`：运行环境不兼容（如依赖浏览器 API）
 * - `error`：初始化失败或超时
 */
export type MusicSourceStatus =
  | 'uninitialized'
  | 'initializing'
  | 'ready'
  | 'paused'
  | 'unsupported'
  | 'error';

/**
 * 音源目录里的一条记录。
 *
 * 服务端必须为**全部**登记音源各返回一条，包括暂停/不受支持的源，
 * 不能只返回成功初始化的那些。
 */
export interface MusicSourceInfo {
  /** 稳定 ID（跨重启不变，前端用它做偏好持久化） */
  id: string;
  /** 可展示名称（来自脚本头部名称） */
  name: string;
  /** 脚本头部版本 */
  version: string;
  status: MusicSourceStatus;
  /** 声明能力：平台 → 音质档位。声明不代表实际可用 */
  capabilities: Partial<Record<Platform, AudioQuality[]>>;
  /** 可公开的失败/状态说明（中文，可直接渲染） */
  message?: string;
  /** 最近一次检查时间，ISO 8601 */
  lastCheckedAt?: string;
}

/** 服务端附件传输状态；finished 不表示浏览器已经保存文件。 */
export interface MusicDownloadTransferStatus {
  state: 'pending' | 'streaming' | 'finished' | 'failed';
  /** 实际交给服务端输出流的字节（含验证前缀一次）；不是浏览器落盘确认。 */
  transferredBytes?: number;
  /** 仅在可信 Content-Length 或完整资源缓冲长度可确认时提供。未知时省略。 */
  totalBytes?: number;
  error?: { code: string; message: string };
}

/** `GET /api/music/sources` 的响应 */
export interface MusicSourceListResponse {
  sources: MusicSourceInfo[];
}

/** `POST /api/music/resolve` 的请求体 */
export interface MusicResolveRequest {
  target: MusicDownloadTarget;
  preference: MusicDownloadPreference;
  /** Omitted means audio. Cover/lyrics do not use the audio source or quality preference. */
  kind?: MusicDownloadKind;
}

/**
 * 解析成功的结果。
 *
 * `downloadPath` 只允许是本站路径（`/api/music/download/<token>`），
 * 前端用它触发浏览器原生附件下载（原生导航，不做 fetch+Blob 缓冲）。
 */
export interface MusicResolveResult {
  /** Omitted means audio for compatibility with existing tickets. */
  kind?: MusicDownloadKind;
  /** 不透明、短时效、单次消费的令牌 */
  token: string;
  /** 同源下载路径，浏览器直接导航即可拿到附件 */
  downloadPath: string;
  /** 令牌过期时间，ISO 8601 */
  expiresAt: string;
  /** 实际命中的音源 ID */
  sourceId: string;
  /** 请求的档位（策略决定或用户指定） */
  requestedQuality?: AudioQuality;
  /**
   * 服务端探测到的实际格式（如 `flac`、`mp3`、`flac/24bit/96kHz`）。
   * 无法确认时留空，不得用请求档位填充。
   */
  detectedFormat?: string;
}

/** 音质档位的中文展示名（前端多处复用，避免各写一份） */
export const AUDIO_QUALITY_LABELS: Record<AudioQuality, string> = {
  flac24bit: '无损 24bit',
  flac: '无损 FLAC',
  '320k': '高品质 320K',
  '128k': '标准 128K',
};

/** 音源状态的中文展示名 */
export const MUSIC_SOURCE_STATUS_LABELS: Record<MusicSourceStatus, string> = {
  uninitialized: '未探测',
  initializing: '初始化中',
  ready: '初始化通过',
  paused: '已暂停',
  unsupported: '环境不支持',
  error: '初始化失败',
};

/**
 * 音质档位的降级顺序（无损优先）。
 *
 * 服务端策略与前端展示都以此为准：同一档位遍历所有合格源，全部失败后才降一档。
 */
export const AUDIO_QUALITY_FALLBACK_ORDER: readonly AudioQuality[] = [
  'flac24bit',
  'flac',
  '320k',
  '128k',
];

/** 判断某值是否为合法音质档位（前端解析用户偏好时用） */
export function isAudioQuality(value: unknown): value is AudioQuality {
  return (
    value === 'flac24bit' || value === 'flac' || value === '320k' || value === '128k'
  );
}

/**
 * 从 `Song` + 歌单上下文构造下载目标。
 *
 * 这是**唯一**的目标构造入口，保证：
 * - `songId` 永远等于 `song.id`（QQ=songmid / 网易=数字 ID），不做任何替换；
 * - `song.metadata` 原样携带（适配器已核实的附加标识）；
 * - `index` 默认取歌曲自身行号，避免调用方漏传导致记录键碰撞。
 */
export function makeDownloadTarget(
  song: Song,
  platform: Platform,
  options: {
    playlistId?: string;
    side?: DownloadSide;
    /** 显式行号（虚拟列表里的绝对索引）；缺省用 `song.index` */
    index?: number;
  } = {},
): MusicDownloadTarget {
  return {
    platform,
    songId: song.id,
    title: song.title,
    artists: [...song.artists],
    album: song.album,
    duration: song.duration,
    playlistId: options.playlistId,
    side: options.side,
    index: options.index ?? song.index,
    metadata: song.metadata === undefined ? undefined : { ...song.metadata },
  };
}

/**
 * 构造「界面记录键」。
 *
 * 注意：这不是歌曲身份。同一个 `Song.id` 可能在歌单内重复出现（不同版本），
 * 也可能同时出现在 A、B 两侧，所以键里必须带侧别、歌单与行号，
 * 否则换歌单/重复曲目会让两条下载记录互相覆盖。
 */
export function makeDownloadRecordKey(target: MusicDownloadTarget, kind: MusicDownloadKind = 'audio'): string {
  const side = target.side ?? '-';
  const playlist = target.playlistId ?? '-';
  const index = target.index === undefined ? '-' : String(target.index);
  const key = `${side}:${target.platform}:${playlist}:${target.songId}:${index}`;
  return kind === 'audio' ? key : `${kind}:${key}`;
}

/**
 * 构造「歌曲身份」键，用于服务端解析去重与同曲并发合并。
 *
 * 与 `makeDownloadRecordKey` 的区别：只包含平台 + 歌曲 ID，
 * 同一首歌从 A 侧或 B 侧点击都应命中同一份解析结果。
 */
export function makeDownloadIdentityKey(target: MusicDownloadTarget): string {
  return `${target.platform}:${target.songId}`;
}
