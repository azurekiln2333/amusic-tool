import type { Playlist, Song } from '@music-tool/shared';

import { emptyPlaylist, playlistNotFound, truncatedResult, upstreamError, unsupportedUrl } from '../errors.js';
import {
  DESKTOP_CHROME_UA,
  DEFAULT_TIMEOUT_MS,
  extractHost,
  getJson,
  probeRedirect,
} from '../http.js';
import type { FetchProgress, PlaylistAdapter } from './types.js';

/**
 * QQ音乐适配器（design.md 4.1）。
 *
 * 平台接口事实（已实测，勿随意改动参数）：
 * - 歌单详情为**明文 JSON**，一次请求返回全量（实测 4413 首），无需分页。
 * - 必须带 `Referer: https://y.qq.com/` + 桌面 Chrome UA。
 * - 曲目唯一 ID 是 `songmid`（**不是** `name` / `id` / `mid`）。
 * - `songnum` 是平台声明的曲目数，用于截断校验。
 */

const DETAIL_ENDPOINT = 'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg';

const QQ_HOSTS = new Set(['c6.y.qq.com', 'y.qq.com', 'i.y.qq.com', 'c.y.qq.com']);

/**
 * 平台原始响应形状（只声明我们真正读取的字段）。
 * 刻意不声明 `[key: string]: unknown` 索引签名，避免退化成 `any` 访问。
 */
interface QqSinger {
  name?: string;
}

interface QqSong {
  songname?: string;
  songmid?: string;
  /** Verified from the live playlist response; different identities from songmid. */
  songid?: number;
  strMediaMid?: string;
  albumname?: string;
  /** 时长（秒） */
  interval?: number;
  singer?: QqSinger[];
}

interface QqCdListItem {
  dissname?: string;
  nickname?: string;
  logo?: string;
  /** 平台声明的曲目总数 */
  songnum?: number;
  songlist?: QqSong[];
}

interface QqPlaylistResponse {
  code?: number;
  subcode?: number;
  /** 部分错误场景下出现 */
  msg?: string;
  cdlist?: QqCdListItem[];
}

/**
 * QQ 侧「歌单不存在」的标志：`code: 10` 且 `cdlist` 为空。
 * 实测响应：`{"code":10,"subcode":0,"cdnum":0,"cdlist":[],"realcdnum":0}`。
 * 这不是接口故障，而是业务上的「歌单不存在」，必须映射为 404 而非 502，
 * 否则前端会把「用户输错了 ID」显示成「平台接口故障」（AC7）。
 */
const QQ_NOT_FOUND_CODE = 10;

/** 判断字符串是否为纯数字（裸歌单 ID） */
function isNumericId(input: string): boolean {
  return /^\d{4,}$/.test(input.trim());
}

/**
 * 从文本中提取 QQ 歌单 ID。
 * 覆盖：`id=xxx`、`/playlist/xxx`、`disstid=xxx`、`taoge.html?id=xxx`。
 */
function extractIdFromText(text: string): string | null {
  const patterns: RegExp[] = [
    /[?&]id=(\d{4,})/i,
    /[?&]disstid=(\d{4,})/i,
    /\/playlist\/(\d{4,})/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const captured = match?.[1];
    if (captured !== undefined) {
      return captured;
    }
  }
  return null;
}

/** 把 QQ 原始曲目映射为统一 Song；映射不完整时返回 null */
function mapSong(raw: QqSong, index: number): Song | null {
  const songmid = raw.songmid;
  const title = raw.songname;
  if (typeof songmid !== 'string' || songmid.length === 0) {
    return null;
  }
  if (typeof title !== 'string' || title.length === 0) {
    return null;
  }
  const artists = (raw.singer ?? [])
    .map((s) => s.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
  const metadata: Record<string, string | number | boolean | null> = {};
  if (typeof raw.songid === 'number' && Number.isSafeInteger(raw.songid) && raw.songid > 0) metadata.songid = raw.songid;
  if (typeof raw.strMediaMid === 'string' && /^[a-zA-Z0-9]{1,128}$/.test(raw.strMediaMid)) metadata.strMediaMid = raw.strMediaMid;

  return {
    id: songmid,
    index,
    title,
    artists,
    album: typeof raw.albumname === 'string' ? raw.albumname : '',
    // 平台缺失时长时置 0，strict 模式会据此跳过时长校验而非误判
    duration: typeof raw.interval === 'number' && raw.interval > 0 ? raw.interval : 0,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
  };
}

export const qqAdapter: PlaylistAdapter = {
  platform: 'qq',

  canHandle(input: string): boolean {
    const trimmed = input.trim();
    if (isNumericId(trimmed)) {
      return true;
    }
    const host = extractHost(trimmed);
    if (host.length === 0) {
      return false;
    }
    // 覆盖 c6.y.qq.com（短链）、y.qq.com、i.y.qq.com（分享页）
    return QQ_HOSTS.has(host) || host.endsWith('.qq.com');
  },

  async resolveId(input: string): Promise<string> {
    const trimmed = input.trim();

    // 裸数字 ID：直接使用
    if (isNumericId(trimmed)) {
      return trimmed;
    }

    // 非 URL：无法解析
    if (extractHost(trimmed).length === 0) {
      throw unsupportedUrl(trimmed);
    }

    // 长链：直接从 URL 文本提 ID（taoge.html?id= / /playlist/ / disstid=）
    const direct = extractIdFromText(trimmed);
    if (direct !== null) {
      return direct;
    }

    // 短链：redirect:'manual' 读 Location（实测 302 → i.y.qq.com/...taoge.html?...&id=xxxx）
    const probe = await probeRedirect(trimmed, {
      platformName: 'QQ音乐',
      timeoutMs: DEFAULT_TIMEOUT_MS,
      headers: { 'User-Agent': DESKTOP_CHROME_UA, Referer: 'https://y.qq.com/' },
    });

    const location = probe.location;
    if (location !== null) {
      // Location 可能是相对路径，用原始 URL 解析成绝对地址
      let absolute = location;
      try {
        absolute = new URL(location, trimmed).toString();
      } catch {
        // 保持原值，后面正则仍可能命中
      }
      const fromLocation = extractIdFromText(absolute);
      if (fromLocation !== null) {
        return fromLocation;
      }
    }

    // 兜底：短链未给 Location（直接 200 返回 HTML）时跟随跳转再提一次
    if (probe.status >= 200 && probe.status < 300) {
      const followed = await probeRedirect(trimmed, {
        platformName: 'QQ音乐',
        timeoutMs: DEFAULT_TIMEOUT_MS,
        headers: { 'User-Agent': DESKTOP_CHROME_UA, Referer: 'https://y.qq.com/' },
      });
      const fromFollowed = followed.location === null ? null : extractIdFromText(followed.location);
      if (fromFollowed !== null) {
        return fromFollowed;
      }
    }

    throw unsupportedUrl(trimmed);
  },

  async fetch(id: string, onProgress?: (progress: FetchProgress) => void): Promise<Playlist> {
    onProgress?.({ fetched: 0, total: 0, phase: 'meta' });

    const query = new URLSearchParams({
      type: '1',
      json: '1',
      utf8: '1',
      onlysong: '0',
      nosign: '1',
      disstid: id,
      format: 'json',
      g_tk: '5381',
      loginUin: '0',
      hostUin: '0',
      inCharset: 'utf8',
      outCharset: 'utf-8',
      notice: '0',
      platform: 'yqq.json',
      needNewCode: '0',
    });

    const url = `${DETAIL_ENDPOINT}?${query.toString()}`;

    const payload = await getJson<QqPlaylistResponse>(url, {
      platformName: 'QQ音乐',
      headers: {
        'User-Agent': DESKTOP_CHROME_UA,
        Referer: 'https://y.qq.com/',
        Origin: 'https://y.qq.com',
      },
    });

    const cdlist = payload.cdlist;
    const cd = Array.isArray(cdlist) ? cdlist[0] : undefined;
    if (cd === undefined) {
      // 空 cdlist：区分「歌单不存在」与「接口异常」，两者前端提示完全不同
      if (payload.code === QQ_NOT_FOUND_CODE) {
        throw playlistNotFound(`disstid=${id}, code=${QQ_NOT_FOUND_CODE}, cdlist empty`);
      }
      if (payload.code !== undefined && payload.code !== 0) {
        throw upstreamError('QQ音乐返回了异常响应，接口可能已变更，请稍后重试', `code=${payload.code}`);
      }
      throw playlistNotFound(`disstid=${id}, cdlist empty`);
    }

    const rawSongs = Array.isArray(cd.songlist) ? cd.songlist : [];
    const songs: Song[] = [];
    let skipped = 0;

    for (const raw of rawSongs) {
      const mapped = mapSong(raw, songs.length + 1);
      if (mapped === null) {
        skipped += 1;
        continue;
      }
      songs.push(mapped);
    }

    const declaredCount = typeof cd.songnum === 'number' && cd.songnum > 0 ? cd.songnum : songs.length;

    if (songs.length === 0) {
      throw emptyPlaylist(`disstid=${id}, declared=${declaredCount}, mapped=0, skipped=${skipped}`);
    }

    // 截断校验：差异 >5% 视为接口异常（design.md 7）
    const diff = Math.abs(declaredCount - songs.length);
    if (declaredCount > 0 && diff / declaredCount > 0.05) {
      throw truncatedResult(
        `disstid=${id}, declared=${declaredCount}, got=${songs.length}, skipped=${skipped}`,
      );
    }

    onProgress?.({ fetched: songs.length, total: declaredCount, phase: 'tracks' });

    return {
      platform: 'qq',
      id,
      name: typeof cd.dissname === 'string' ? cd.dissname : '',
      creator: typeof cd.nickname === 'string' ? cd.nickname : '',
      coverUrl: typeof cd.logo === 'string' ? cd.logo : '',
      declaredCount,
      songs,
      fetchedAt: new Date().toISOString(),
    };
  },
};
