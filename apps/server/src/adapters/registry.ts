import type { Platform } from '@music-tool/shared';

import { badRequest, unsupportedUrl } from '../errors.js';
import { extractHost } from '../http.js';
import { neteaseAdapter } from './netease.js';
import { qqAdapter } from './qq.js';
import type { PlaylistAdapter } from './types.js';

/**
 * 适配器注册表（implement.md B7 / design.md 3）。
 *
 * 路由策略：**先按 URL host 精确匹配，再兜底纯数字 ID**。
 * 纯数字 ID 天然有二义性（两个平台的 ID 空间都是数字），
 * 因此当用户只给了裸数字时，必须由调用方显式指定平台（见 `getAdapterByPlatform`），
 * 不能猜 —— 猜错会抓到一张完全不相干的歌单，比报错更糟。
 */

/** 全部适配器，顺序即 host 精确匹配的兜底尝试顺序 */
const ADAPTERS: readonly PlaylistAdapter[] = [qqAdapter, neteaseAdapter];

const BY_PLATFORM: Record<Platform, PlaylistAdapter> = {
  qq: qqAdapter,
  netease: neteaseAdapter,
};

/** 是否为纯数字 ID（无 host，无法据 URL 判定平台） */
function isBareId(input: string): boolean {
  return /^\d+$/.test(input.trim());
}

/**
 * 按平台标识取适配器。
 * @throws AppError('BAD_REQUEST') 平台不支持
 */
export function getAdapterByPlatform(platform: string): PlaylistAdapter {
  if (platform === 'qq' || platform === 'netease') {
    return BY_PLATFORM[platform];
  }
  throw badRequest(`不支持的平台「${platform}」，目前仅支持 QQ音乐 与 网易云音乐`);
}

/**
 * 按输入（URL 或裸 ID）路由到适配器。
 *
 * 注意：裸数字 ID 会返回**第一个** `canHandle` 命中的适配器，但这只用于
 * 「用户确实只粘贴了数字」的场景；由于两平台 ID 空间冲突，
 * 路由层在拿到裸 ID 时会优先要求显式平台参数。
 *
 * @throws AppError('UNSUPPORTED_URL') 无适配器可处理
 */
export function resolveAdapter(input: string): PlaylistAdapter {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw badRequest('请输入歌单链接或歌单 ID');
  }

  if (isBareId(trimmed)) {
    // 裸数字无法从字面判断平台：两平台 ID 空间都是数字，存在冲突
    // （如 5201445919 在两边都可能是合法 ID）。此处必须由调用方显式指定平台。
    //
    // 为什么不自动逐个试：一是会白白多发一轮上游请求，二是上游故障时
    // 无法区分「该平台没这张歌单」与「接口挂了」，会把用户引向错误方向。
    // 猜错平台会抓到一张完全不相干的歌单 —— 比直接报错更糟。
    throw badRequest(
      '仅提供数字 ID 时无法判断平台，请粘贴完整分享链接，或同时指定平台',
      `bare id=${trimmed}`,
    );
  }

  const host = extractHost(trimmed);
  if (host.length === 0) {
    throw unsupportedUrl(trimmed);
  }

  for (const adapter of ADAPTERS) {
    if (adapter.canHandle(trimmed)) {
      return adapter;
    }
  }

  throw unsupportedUrl(trimmed);
}

/** 按 host 判定平台（不抛错，识别不出返回 null；前端输入框实时识别平台徽标用） */
export function detectPlatform(input: string): Platform | null {
  const trimmed = input.trim();
  if (trimmed.length === 0 || isBareId(trimmed)) {
    return null;
  }
  if (extractHost(trimmed).length === 0) {
    return null;
  }
  for (const adapter of ADAPTERS) {
    if (adapter.canHandle(trimmed)) {
      return adapter.platform;
    }
  }
  return null;
}
