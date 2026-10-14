import type { MatchMode, Song } from './types.js';

/**
 * 歌名 / 歌手标准化。
 *
 * 跨平台比对的核心难点：同一首歌在 QQ音乐 与 网易云 的曲名写法常常不同
 * （全角括号、`feat.` 后缀、大小写、连续空格、平台附加的版本说明等）。
 * 这里用一套确定性的规则把两边折叠到同一个「匹配键」空间，
 * 规则必须与 design.md 5.1 节严格一致，否则前后端结果会漂移。
 */

/**
 * 全角字符转半角。
 * 覆盖：全角 ASCII（U+FF01–U+FF5E）、全角空格（U+3000）。
 * 中文汉字不在该区间内，保持原样。
 */
function toHalfWidth(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.codePointAt(0);
    if (code === undefined) {
      continue;
    }
    if (code === 0x3000) {
      // 全角空格 → 半角空格
      out += ' ';
    } else if (code >= 0xff01 && code <= 0xff5e) {
      // 全角 ASCII 区：整体左移 0xFEE0 即为对应半角字符
      out += String.fromCodePoint(code - 0xfee0);
    } else {
      out += ch;
    }
  }
  return out;
}

/** 压缩连续空白并去除首尾空白 */
function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

/**
 * 曲名标准化（design.md 5.1，6 步）：
 *  1. 全角 → 半角
 *  2. 转小写
 *  3. 去除括号及其内容：() （） [] 【】
 *  4. 去除尾部 feat / ft / with 段（允许前导 `-`、`–`、`—`）
 *  5. 去除标点：只保留中文、字母、数字，其余替换为空格
 *  6. 压缩连续空白 + trim
 *
 * 注意步骤顺序不可调整：去括号必须在去标点之前，
 * 否则括号内的文字会先被标点替换成空格而残留在键里。
 */
export function normalizeTitle(s: string): string {
  const step1 = toHalfWidth(s);
  const step2 = step1.toLowerCase();
  const step3 = step2.replace(/[(（[【][^)）\]】]*[)）\]】]/g, '');
  // 只去除 `feat.` / `ft.` 后缀（PRD R3.2）。
  //
  // 为什么**不**包含 `with`：实测 `with` 是常见普通词而非 feat 标记，
  // 若一并去除会把 `Dance with me` / `Stay With Me` 错误归一化为 `dance` / `stay`，
  // 导致完全不同的歌被误判为同一首（假阳性）。
  // 仅当 `with` 前有 `-`/`–`/`—` 分隔符时才视为 feat 类标记（如 `Song - with X`）。
  const step4 = step3
    .replace(/\s*[-–—]\s*(feat|ft|with)\.?\s.+$/i, '')
    .replace(/\s*(feat|ft)\.?\s.*$/i, '');
  // 保留：中文（含扩展区）、字母、数字；其余（含 `、`、`-`、`&` 等）一律变空格
  const step5 = step4.replace(/[^\p{Script=Han}\p{Letter}\p{Number}]+/gu, ' ');
  return collapseWhitespace(step5);
}

/**
 * 歌手标准化（design.md 5.1，4 步）：
 *  1. 全角 → 半角、转小写
 *  2. 按 `/`、`\`、`&`、`,`、`、`、`;`、`；` 分割，取第一个（主歌手）
 *  3. 去除常见后缀：`(乐队)`、`(合唱团)`、`(group)`、`(band)`
 *  4. 压缩空白 + trim
 *
 * 步骤 3 放在分割之后：后缀只会出现在单个歌手名上，
 * 且分割符本身不参与后续处理，顺序交换会改变结果。
 */
export function normalizeArtist(s: string): string {
  const step1 = toHalfWidth(s).toLowerCase();
  const parts = step1.split(/[/\\&,、;；]/);
  const primary = parts[0] ?? '';
  const step3 = primary.replace(/\((?:乐队|合唱团|group|band)\)/gi, '');
  return collapseWhitespace(step3);
}

/**
 * 标准化并拼接全部歌手，用于严格模式的匹配键。
 * 保留平台原始顺序：顺序本身就是「哪些人合作」的信息的一部分。
 * 分隔符用 `&`（原始数据里已被视为歌手分隔符），并在每个歌手名之间统一用 `\u0000` 之外的分隔，
 * 以避免 `['a','b']` 与 `['ab']` 折叠成同一键。
 */
export function normalizeArtists(artists: string[]): string {
  return artists
    .map((a) => collapseWhitespace(toHalfWidth(a).toLowerCase()))
    .filter((a) => a.length > 0)
    .join('&');
}

/** 匹配键内部的分隔符：用 NUL，避免与真实曲名/歌手名中的任何字符冲突 */
const KEY_SEPARATOR = '\u0000';

/**
 * 根据匹配模式为歌曲生成匹配键（design.md 5.2）。
 *
 * | 模式       | 匹配键                                   | 额外约束                  |
 * |-----------|------------------------------------------|--------------------------|
 * | `strict`  | normTitle + NUL + normArtistsAll          | 时长差 ≤ 5s（在 compare 中校验） |
 * | `standard`| normTitle + NUL + normArtist（主歌手）    | 无                       |
 * | `loose`   | normTitle                                 | 无                       |
 *
 * 注意 strict 的时长约束**不编码进 key**，而是由 compare 在配对时校验：
 * 若写进 key，则同一首歌只要时长差 1 秒就会退化为「完全不匹配」，
 * 无法再选择「次优但同名的候选」进行配对。
 */
export function makeKey(song: Song, mode: MatchMode): string {
  const normTitle = normalizeTitle(song.title);
  switch (mode) {
    case 'strict':
      return `${normTitle}${KEY_SEPARATOR}${normalizeArtists(song.artists)}`;
    case 'standard':
      return `${normTitle}${KEY_SEPARATOR}${normalizeArtist(song.artists[0] ?? '')}`;
    case 'loose':
      return normTitle;
    default: {
      // 穷尽性检查：新增 MatchMode 时此处会在编译期报错
      const exhaustive: never = mode;
      throw new Error(`未知的匹配模式: ${String(exhaustive)}`);
    }
  }
}

/** strict 模式下允许的时长差（秒） */
export const STRICT_DURATION_TOLERANCE_SECONDS = 5;

export { KEY_SEPARATOR };
