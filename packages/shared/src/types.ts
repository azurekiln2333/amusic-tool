/**
 * 跨平台统一数据模型。
 *
 * 设计原则：所有平台适配器（QQ音乐 / 网易云）在抓取阶段就把各自的原始字段
 * 映射成本模型，后续的比对、导出、前端渲染都只依赖这里定义的结构，
 * 平台差异被完全隔离在适配器内部。
 */

/** 支持的音乐平台标识 */
export type Platform = 'qq' | 'netease';

/**
 * 比对结果导出的分组范围。
 * - `all`：三组完整导出（历史默认行为）
 * - `both`：仅交集（每对 A/B 两行）
 * - `onlyA`：仅 A 有
 * - `onlyB`：仅 B 有
 */
export type CompareExportScope = 'all' | 'both' | 'onlyA' | 'onlyB';

/** 比对结果导出格式 */
export type CompareExportFormat = 'csv' | 'xlsx';

/** 平台附加元信息：只允许标量，避免把原始上游报文塞进共享模型 */
export type SongMetadata = Record<string, string | number | boolean | null>;

/** 一首歌的统一表示 */
export interface Song {
  /** 平台内歌曲唯一标识：QQ=songmid（字符串），网易云=数字 id 的字符串形式 */
  id: string;
  /** 在歌单中的序号，从 1 开始 */
  index: number;
  /** 曲名 */
  title: string;
  /** 歌手列表，保持平台返回顺序，第一位视为主歌手 */
  artists: string[];
  /** 专辑名 */
  album: string;
  /** 时长（秒） */
  duration: number;
  /**
   * 适配器已核实的附加媒体标识（可选）。
   *
   * 用途：音源解析需要的额外标识（如 QQ 的数字 songid、strMediaMid）。
   * 约定：
   * - `id` 语义不变（QQ 仍是 songmid），这里**只**放补充字段，绝不替换 `id`；
   * - 只有适配器从真实响应中映射过的字段才允许出现，缺失时保持 undefined；
   * - 不存在该字段的歌曲（如网易云）完全合法，消费方必须容忍。
   */
  metadata?: SongMetadata;
}

/** 一张歌单元信息 + 全量曲目 */
export interface Playlist {
  platform: Platform;
  /** 歌单 ID（跨平台统一为字符串形式） */
  id: string;
  name: string;
  creator: string;
  coverUrl: string;
  /**
   * 平台声明的曲目总数。
   * 可能与 songs.length 不等，用于校验是否发生截断（差异过大时后端报 TRUNCATED_RESULT）。
   */
  declaredCount: number;
  songs: Song[];
  /**
   * 抓取时在平台侧存在、但详情接口查不到的歌曲 ID。
   * 典型场景：网易云 `trackIds` 里有该 ID，但 `song/detail` 返回空（版权下架）。
   * 这些 ID 仍会在 songs 中以占位条目出现（title 标记为 `[已下架]`）。
   */
  missing?: string[];
  /** 抓取完成时间，ISO 8601 字符串 */
  fetchedAt: string;
}

/**
 * 匹配模式：
 * - `strict`   严格：标准化曲名 + 全部歌手，且时长差 ≤ 5 秒
 * - `standard` 标准（默认）：标准化曲名 + 主歌手
 * - `loose`    宽松：仅标准化曲名
 */
export type MatchMode = 'strict' | 'standard' | 'loose';

/** 交集中的一条配对记录 */
export interface MatchedPair {
  /** 来自 A 歌单的歌曲 */
  a: Song;
  /** 来自 B 歌单的歌曲 */
  b: Song;
  /** 两者命中的匹配键 */
  key: string;
}

/** 比对结果的三组数据 */
export interface CompareBucket {
  /** 交集：A、B 两侧一一配对的歌曲 */
  both: MatchedPair[];
  /** 仅 A 有 */
  onlyA: Song[];
  /** 仅 B 有 */
  onlyB: Song[];
}

/** 比对结果（含模式与统计摘要） */
export interface CompareResult extends CompareBucket {
  mode: MatchMode;
  stats: {
    /** A 歌单曲目总数 */
    totalA: number;
    /** B 歌单曲目总数 */
    totalB: number;
    /** 交集数 */
    both: number;
    /** 仅 A 有数量 */
    onlyA: number;
    /** 仅 B 有数量 */
    onlyB: number;
    /**
     * 覆盖率 = both / max(totalA, totalB)。
     * 两边歌单都为空时定义为 0（避免除零）。
     */
    coverage: number;
  };
}
