import { KEY_SEPARATOR, makeKey, STRICT_DURATION_TOLERANCE_SECONDS } from './normalize.js';
import type { CompareResult, MatchedPair, MatchMode, Playlist, Song } from './types.js';

/**
 * 歌单比对算法（design.md 5.3）。
 *
 * 核心约束：必须使用「一对多消费」而非集合差。
 * 同一首歌在真实歌单里可能重复出现（不同版本、平台重复收录、同名不同专辑），
 * 如果用 Set 做集合差，`A 有 2 首同名 → B 有 1 首` 会被算成 onlyA=2，
 * 而正确结果应是 both=1, onlyA=1。
 *
 * 做法：为 A 建 `Map<key, Song[]>`，遍历 B 时每命中一个 key 就消费（shift）一个 A 的条目；
 * A 中剩余未消费的才是 onlyA。
 */

/**
 * 判断 strict 模式下的时长约束是否满足。
 * 任一侧时长为 0（平台未提供）时视为「无法判断」，不做拦截，
 * 否则会因为某个平台缺时长字段而把整张歌单的交集清空。
 */
function withinDurationTolerance(a: Song, b: Song): boolean {
  if (a.duration <= 0 || b.duration <= 0) {
    return true;
  }
  return Math.abs(a.duration - b.duration) <= STRICT_DURATION_TOLERANCE_SECONDS;
}

/**
 * 在候选列表中挑选与目标最匹配的一首。
 *
 * - `loose` / `standard` 模式下 key 已经承载了全部约束，直接取第一个即可。
 * - `strict` 模式下 key 只保证「曲名 + 全部歌手」一致，还需校验时长；
 *   优先选择时长最接近的候选，保证配对结果稳定且合理。
 *   若没有任何候选满足时长约束，则本首歌不匹配（进入 onlyB）。
 */
function pickCandidate(
  candidates: Song[],
  target: Song,
  mode: MatchMode,
): { song: Song; index: number } | null {
  if (candidates.length === 0) {
    return null;
  }

  if (mode !== 'strict') {
    const song = candidates[0];
    if (song === undefined) {
      return null;
    }
    return { song, index: 0 };
  }

  let bestIndex = -1;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    if (candidate === undefined || !withinDurationTolerance(candidate, target)) {
      continue;
    }
    const diff = Math.abs(candidate.duration - target.duration);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIndex = i;
    }
  }

  if (bestIndex < 0) {
    return null;
  }
  const best = candidates[bestIndex];
  if (best === undefined) {
    return null;
  }
  return { song: best, index: bestIndex };
}

/**
 * 比对两张歌单。
 *
 * @param a    歌单 A
 * @param b    歌单 B
 * @param mode 匹配模式，默认由调用方显式传入
 * @returns    交集 / 仅A / 仅B / 统计摘要
 */
/**
 * 判断匹配键是否「不可匹配」。
 *
 * 曲名归一化后可能变成空串（例如曲名全是符号：`🎵`、`...`、`!!!`）。
 * 这类曲目如果参与匹配，会因彼此共享同一个空键而相互配对，
 * 把毫不相关的歌误报成交集。因此直接排除在匹配之外，归入各自侧的「独有」。
 *
 * 键的格式为 `曲名` 或 `曲名\u0000歌手`，因此键以分隔符开头即代表曲名为空。
 */
function isUnmatchableKey(key: string): boolean {
  return key.length === 0 || key.startsWith(KEY_SEPARATOR);
}

export function compare(a: Playlist, b: Playlist, mode: MatchMode): CompareResult {
  // 步骤 1：按匹配键为 A 建索引，值必须为数组以支持一对多消费
  const buckets = new Map<string, Song[]>();
  // 空键（无法匹配）的 A 侧曲目单独收集，否则会从 onlyA 中丢失
  const unmatchableA: Song[] = [];
  for (const song of a.songs) {
    const key = makeKey(song, mode);
    // 空键不入索引，避免多首无关「无名曲」互相误配
    if (isUnmatchableKey(key)) {
      unmatchableA.push(song);
      continue;
    }
    const existing = buckets.get(key);
    if (existing === undefined) {
      buckets.set(key, [song]);
    } else {
      existing.push(song);
    }
  }

  // 步骤 2：遍历 B，命中则从 A 的桶里消费一个，否则归入 onlyB
  const both: MatchedPair[] = [];
  const onlyB: Song[] = [];

  for (const songB of b.songs) {
    const key = makeKey(songB, mode);
    if (isUnmatchableKey(key)) {
      onlyB.push(songB);
      continue;
    }
    const candidates = buckets.get(key);
    if (candidates === undefined) {
      onlyB.push(songB);
      continue;
    }

    const picked = pickCandidate(candidates, songB, mode);
    if (picked === null) {
      // key 相同但 strict 模式的时长约束不满足 → 不算交集
      onlyB.push(songB);
      continue;
    }

    // 消费掉命中的那一首，剩余候选留给后续同名歌曲配对
    candidates.splice(picked.index, 1);
    if (candidates.length === 0) {
      buckets.delete(key);
    }

    both.push({ a: picked.song, b: songB, key });
  }

  // 步骤 3：A 中未被消费的全部归入 onlyA
  const onlyA: Song[] = [...unmatchableA];
  for (const remaining of buckets.values()) {
    for (const song of remaining) {
      onlyA.push(song);
    }
  }

  // 保持输出稳定：按歌单原始序号排序，避免 Map 迭代顺序带来的不确定展示
  onlyA.sort((x, y) => x.index - y.index);
  onlyB.sort((x, y) => x.index - y.index);

  const totalA = a.songs.length;
  const totalB = b.songs.length;
  const maxTotal = Math.max(totalA, totalB);
  // 两边都空时定义为 0，避免 0/0 产生 NaN
  const coverage = maxTotal === 0 ? 0 : both.length / maxTotal;

  return {
    mode,
    both,
    onlyA,
    onlyB,
    stats: {
      totalA,
      totalB,
      both: both.length,
      onlyA: onlyA.length,
      onlyB: onlyB.length,
      coverage,
    },
  };
}

export { KEY_SEPARATOR };
