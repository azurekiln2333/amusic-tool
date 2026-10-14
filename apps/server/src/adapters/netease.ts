import type { Playlist, Song } from '@music-tool/shared';

import { emptyPlaylist, playlistNotFound, truncatedResult, upstreamError, unsupportedUrl } from '../errors.js';
import { IPHONE_SAFARI_UA, extractHost, getJson } from '../http.js';
import type { FetchProgress, PlaylistAdapter } from './types.js';

/**
 * 网易云适配器（design.md 4.2）。
 *
 * 两阶段抓取，原因是大歌单下阶段 1 的 `tracks` 字段会被平台截断为 6 首：
 *  阶段 1（meta）      `api/v6/playlist/detail/` 取元信息 + `trackIds`
 *  阶段 2（hydrating） `api/v3/song/detail/` 按 200/批 补齐曲目详情
 *
 * 实测踩坑（均已固定在当前实现里）：
 * - ⚠️ 阶段 1 URL **尾部斜杠必须有**，否则返回空体（content-length: 0）
 * - ⚠️ 阶段 1 **必须用 iPhone Safari UA**，桌面 UA 返回 `{"msg":"","code":20001}`
 * - ⚠️ 阶段 2 **单批上限 200**，300 及以上返回 `code:400`
 * - ⚠️ 阶段 2 返回**不保序**，必须按 `trackIds` 原顺序重排
 */

const META_ENDPOINT = 'https://music.163.com/api/v6/playlist/detail/';
const DETAIL_ENDPOINT = 'https://music.163.com/api/v3/song/detail/';

/** 单批上限（实测 200）。改大会直接触发 code:400 */
const BATCH_SIZE = 200;
/** 批次间延迟，避免触发风控 */
const BATCH_DELAY_MS = 150;
/** 单批最大重试次数（指数退避） */
const MAX_RETRIES = 3;

/** 下架/查不到歌曲的占位标题 */
const MISSING_TITLE = '[已下架]';

/** 平台原始响应形状（只声明读取到的字段） */
interface NeteaseCreator {
  nickname?: string;
}

interface NeteaseTrackId {
  id?: number;
}

interface NeteasePlaylist {
  name?: string;
  coverImgUrl?: string;
  trackCount?: number;
  creator?: NeteaseCreator;
  trackIds?: NeteaseTrackId[];
}

interface NeteaseMetaResponse {
  code?: number;
  msg?: string;
  /** 新接口部分错误场景使用 `message` 字段 */
  message?: string;
  playlist?: NeteasePlaylist | null;
}

interface NeteaseArtist {
  name?: string;
}

interface NeteaseAlbum {
  name?: string;
}

interface NeteaseSong {
  id?: number;
  name?: string;
  /** 时长（毫秒） */
  dt?: number;
  ar?: NeteaseArtist[];
  al?: NeteaseAlbum;
}

interface NeteaseDetailResponse {
  code?: number;
  songs?: NeteaseSong[];
}

/** 延迟指定毫秒 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** 判断字符串是否为纯数字（裸歌单 ID；网易云 ID 为 8–12 位） */
function isNumericId(input: string): boolean {
  return /^\d{5,}$/.test(input.trim());
}

/** 从 URL 文本中提取 `id=xxx`（容忍 `uct2` 等多余 query 参数） */
function extractIdFromText(text: string): string | null {
  const match = /[?&]id=(\d{5,})/i.exec(text);
  return match?.[1] ?? null;
}

/** 把网易云原始曲目映射为统一 Song；映射不完整时返回 null */
function mapSong(raw: NeteaseSong, index: number, fallbackId: string): Song | null {
  const rawId = raw.id;
  const id = typeof rawId === 'number' && rawId > 0 ? String(rawId) : fallbackId;
  if (id.length === 0) {
    return null;
  }
  const title = raw.name;
  if (typeof title !== 'string' || title.length === 0) {
    return null;
  }
  const artists = (raw.ar ?? [])
    .map((a) => a.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);

  // dt 为毫秒，四舍五入到秒（design.md 4.2）
  const duration = typeof raw.dt === 'number' && raw.dt > 0 ? Math.round(raw.dt / 1000) : 0;

  return {
    id,
    index,
    title,
    artists,
    album: typeof raw.al?.name === 'string' ? raw.al.name : '',
    duration,
  };
}

/** 构造下架歌曲占位条目 */
function missingPlaceholder(id: string, index: number): Song {
  return {
    id,
    index,
    title: MISSING_TITLE,
    artists: [],
    album: '',
    duration: 0,
  };
}

/**
 * 拉取一批歌曲详情，带指数退避重试。
 *
 * 失败（网络抖动 / 限流）时退避重试，重试耗尽则整体抛错——
 * 这里刻意不「静默跳过」，否则会得到一张不完整的歌单却让用户以为比对成功了。
 */
async function fetchBatch(ids: number[]): Promise<NeteaseSong[]> {
  const c = JSON.stringify(ids.map((id) => ({ id })));
  const url = `${DETAIL_ENDPOINT}?c=${encodeURIComponent(c)}`;

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    if (attempt > 0) {
      // 指数退避：300ms → 600ms → 1200ms
      await delay(300 * 2 ** (attempt - 1));
    }
    try {
      const payload = await getJson<NeteaseDetailResponse>(url, {
        platformName: '网易云音乐',
        headers: {
          'User-Agent': IPHONE_SAFARI_UA,
          Referer: 'https://music.163.com/',
        },
      });
      if (payload.code !== undefined && payload.code !== 200) {
        throw upstreamError(
          '网易云音乐返回了异常响应，接口可能已变更，请稍后重试',
          `song/detail code=${payload.code}, batch=${ids.length}`,
        );
      }
      return Array.isArray(payload.songs) ? payload.songs : [];
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : upstreamError('网易云音乐曲目补齐失败，请稍后重试', `batch=${ids.length}`);
}

export const neteaseAdapter: PlaylistAdapter = {
  platform: 'netease',

  canHandle(input: string): boolean {
    const trimmed = input.trim();
    if (isNumericId(trimmed)) {
      return true;
    }
    const host = extractHost(trimmed);
    if (host.length === 0) {
      return false;
    }
    return host === 'music.163.com' || host.endsWith('.music.163.com');
  },

  async resolveId(input: string): Promise<string> {
    const trimmed = input.trim();

    if (isNumericId(trimmed)) {
      return trimmed;
    }

    if (extractHost(trimmed).length === 0) {
      throw unsupportedUrl(trimmed);
    }

    // `music.163.com/#/playlist?id=xxx` 的 fragment 也含 id，正则同时覆盖 query 与 fragment
    const id = extractIdFromText(trimmed);
    if (id !== null) {
      return id;
    }

    throw unsupportedUrl(trimmed);
  },

  async fetch(id: string, onProgress?: (progress: FetchProgress) => void): Promise<Playlist> {
    onProgress?.({ fetched: 0, total: 0, phase: 'meta' });

    // 阶段 1：元信息 + trackIds
    // ⚠️ 尾部斜杠 + 移动端 UA 均为硬性要求，缺任一项都会失败
    const metaUrl = `${META_ENDPOINT}?id=${encodeURIComponent(id)}&n=100000`;
    const meta = await getJson<NeteaseMetaResponse>(metaUrl, {
      platformName: '网易云音乐',
      headers: {
        'User-Agent': IPHONE_SAFARI_UA,
        Referer: 'https://music.163.com/',
      },
    });

    if (meta.code !== undefined && meta.code !== 200) {
      // 实测：不存在的歌单返回 code:404 且 message/msg 为「歌单不存在」，
      // 这是业务语义上的 404，不是接口故障；若混为 502，前端会把用户输错 ID
      // 显示成「平台接口故障」，误导排查方向（AC7）。
      const isNotFound =
        meta.code === 404 || meta.msg === '歌单不存在' || meta.message === '歌单不存在';
      if (isNotFound) {
        throw playlistNotFound(`id=${id}, code=${meta.code}, msg=${meta.msg ?? ''}`);
      }
      // code 20001 等通常意味着 UA/参数不对，视为上游异常
      throw upstreamError(
        '网易云音乐拒绝了本次请求，接口可能已变更，请稍后重试',
        `playlist/detail code=${meta.code}, msg=${meta.msg ?? ''}`,
      );
    }

    const playlist = meta.playlist;
    if (playlist === null || playlist === undefined) {
      throw playlistNotFound(`id=${id}`);
    }

    const rawTrackIds = Array.isArray(playlist.trackIds) ? playlist.trackIds : [];
    const trackIds: number[] = [];
    for (const entry of rawTrackIds) {
      const trackId = entry.id;
      if (typeof trackId === 'number' && trackId > 0) {
        trackIds.push(trackId);
      }
    }

    if (trackIds.length === 0) {
      throw emptyPlaylist(`id=${id}, declared=${playlist.trackCount ?? 0}, trackIds=0`);
    }

    /**
     * 以 `trackIds.length` 作为声明数，而非 `playlist.trackCount`。
     *
     * 原因：两者在网易云侧天然不一致。实测同一歌单 `trackCount=4050`
     * 而 `trackIds.length=4044`（且 4044 首全部能在 song/detail 查到）。
     * 若用 trackCount 作为 declaredCount，截断校验会平白因这 6 首的差异告警，
     * 前端也会在完全正常的歌单上显示红色「存在差异」提示，误导用户。
     *
     * `trackIds` 是平台实际返回的权威曲目清单，才是我们真正要抓全的对象。
     * 原始 `trackCount` 保留在 detail 里供排查。
     */
    const declaredCount = trackIds.length;

    // 阶段 2：分批补齐曲目详情
    // 用 Map 索引结果，最后按 trackIds 原顺序重排（song/detail 不保序）
    const songById = new Map<number, NeteaseSong>();
    let fetched = 0;

    for (let offset = 0; offset < trackIds.length; offset += BATCH_SIZE) {
      const batchIds = trackIds.slice(offset, offset + BATCH_SIZE);
      const songs = await fetchBatch(batchIds);
      for (const song of songs) {
        if (typeof song.id === 'number' && song.id > 0) {
          songById.set(song.id, song);
        }
      }
      fetched += batchIds.length;
      onProgress?.({
        fetched: Math.min(fetched, trackIds.length),
        total: trackIds.length,
        phase: 'hydrating',
      });

      // 批次间延迟，避免触发风控（最后一批无需等待）
      if (offset + BATCH_SIZE < trackIds.length) {
        await delay(BATCH_DELAY_MS);
      }
    }

    // 按 trackIds 原顺序重排 + 收集查不到的 ID
    const songs: Song[] = [];
    const missing: string[] = [];

    for (const trackId of trackIds) {
      const raw = songById.get(trackId);
      const index = songs.length + 1;
      if (raw === undefined) {
        // 版权下架：保留占位条目，保证序号与歌单一一对应
        missing.push(String(trackId));
        songs.push(missingPlaceholder(String(trackId), index));
        continue;
      }
      const mapped = mapSong(raw, index, String(trackId));
      if (mapped === null) {
        missing.push(String(trackId));
        songs.push(missingPlaceholder(String(trackId), index));
        continue;
      }
      songs.push(mapped);
    }

    if (songs.length === 0) {
      throw emptyPlaylist(`id=${id}, declared=${declaredCount}, trackIds=${trackIds.length}`);
    }

    // 截断校验：与 trackIds 长度比较（这是平台给出的权威清单）
    const diff = Math.abs(trackIds.length - songs.length);
    if (diff / trackIds.length > 0.05) {
      throw truncatedResult(
        `id=${id}, trackIds=${trackIds.length}, mapped=${songs.length}, missing=${missing.length}`,
      );
    }

    const result: Playlist = {
      platform: 'netease',
      id,
      name: typeof playlist.name === 'string' ? playlist.name : '',
      creator: typeof playlist.creator?.nickname === 'string' ? playlist.creator.nickname : '',
      coverUrl: typeof playlist.coverImgUrl === 'string' ? playlist.coverImgUrl : '',
      declaredCount,
      songs,
      fetchedAt: new Date().toISOString(),
    };

    if (missing.length > 0) {
      result.missing = missing;
    }

    return result;
  },
};
