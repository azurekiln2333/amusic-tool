import type { Platform, Playlist } from '@music-tool/shared';

/**
 * 抓取进度（design.md 3）。
 *
 * 抓取 4000+ 首歌单时前端需要真实进度反馈，因此适配器必须「边抓边回报」。
 * - `meta`      正在解析歌单元信息（歌名 / 创建者 / 封面 / 总数）
 * - `tracks`    正在抓取曲目（QQ 单请求全量时只有一次回调）
 * - `hydrating` 正在按 ID 补齐曲目详情（网易云分批阶段）
 */
export interface FetchProgress {
  /** 已获取的曲目数 */
  fetched: number;
  /** 平台声明的曲目总数 */
  total: number;
  /** 当前所处阶段 */
  phase: 'meta' | 'tracks' | 'hydrating';
}

/**
 * 平台适配器接口（design.md 3）。
 *
 * 所有平台差异必须收敛在适配器内部：路由层只认 `Platform`，
 * 上层拿到的一律是 shared 包定义的统一 `Playlist`。
 */
export interface PlaylistAdapter {
  /** 本适配器对应的平台标识 */
  readonly platform: Platform;

  /**
   * 判断输入（分享链接或裸 ID）能否被本适配器处理。
   * 约定：先匹配 URL host，再兜底纯数字 ID。
   */
  canHandle(input: string): boolean;

  /**
   * 从分享链接 / 裸 ID 解析出规范化歌单 ID。
   * 无法解析时抛 `AppError(UNSUPPORTED_URL)`。
   */
  resolveId(input: string): Promise<string>;

  /**
   * 抓取元信息 + 全量曲目。
   * @param id         规范化歌单 ID
   * @param onProgress 进度回调（可选，SSE 路由使用）
   */
  fetch(id: string, onProgress?: (progress: FetchProgress) => void): Promise<Playlist>;
}
