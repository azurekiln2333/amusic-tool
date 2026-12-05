import type { CompareExportScope, CompareResult, Playlist, Song } from '@music-tool/shared';
import ExcelJS from 'exceljs';

/**
 * CSV / XLSX 导出（design.md 6 / implement.md B9）。
 *
 * 关键约束：CSV **必须**带 UTF-8 BOM（`\uFEFF`）。
 * 缺了 BOM，Excel 会按系统默认编码（中文 Windows 上是 GBK）解析，
 * 中文列全部乱码 —— 这是 AC5 的硬性验收点。
 */

/** UTF-8 BOM，Excel 据此识别文件为 UTF-8 */
export const UTF8_BOM = '\uFEFF';

/** 单歌单导出的列定义（design.md 6） */
const PLAYLIST_HEADERS = [
  '序号',
  '曲名',
  '歌手',
  '专辑',
  '时长',
  '时长(格式化)',
  '平台',
  '歌曲ID',
] as const;

/** 比对结果导出的列定义：在单歌单列基础上追加「状态」与来源标识 */
const COMPARE_HEADERS = [
  '状态',
  '来源',
  '序号',
  '曲名',
  '歌手',
  '专辑',
  '时长',
  '时长(格式化)',
  '平台',
  '歌曲ID',
] as const;

/** 把秒格式化为 `m:ss`；0 表示平台未提供时长 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '';
  }
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/**
 * 防 CSV 公式注入。
 *
 * 以 `= + - @` 或制表符/回车开头的字段，会被 Excel / LibreOffice
 * 当作公式执行（如 `=cmd|'/C calc'!A0` 可弹出计算器，`=HYPERLINK(...)` 可钓鱼）。
 * 曲名/歌手/专辑都是外部可控字符串，必须防护。
 *
 * 做法：前置一个单引号，让表格软件按文本处理（单引号本身不会显示）。
 * 这是 OWASP 推荐的处理方式。
 */
function neutralizeFormula(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/**
 * CSV 单元格转义（RFC 4180）。
 * 含 `,` `"` 换行 或首尾空格的字段用双引号包裹，内部 `"` 翻倍。
 * 转义前先做公式注入防护。
 */
function escapeCsvCell(value: string | number): string {
  const text = neutralizeFormula(String(value));
  if (/[",\r\n]/.test(text) || text !== text.trim()) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

/** 把「行数组」渲染成带 BOM 的 CSV 文本 */
function renderCsv(rows: ReadonlyArray<ReadonlyArray<string | number>>): string {
  const body = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  // BOM 必须在最前面；行尾用 CRLF，Excel 兼容性最好
  return `${UTF8_BOM}${body}\r\n`;
}

/** 把一首歌映射为单歌单导出行 */
function songToRow(song: Song, platform: string): Array<string | number> {
  return [
    song.index,
    song.title,
    song.artists.join(' / '),
    song.album,
    song.duration,
    formatDuration(song.duration),
    platform,
    song.id,
  ];
}

/** 导出单歌单为 CSV（design.md 6 列定义） */
export function playlistToCsv(playlist: Playlist): string {
  const rows: Array<Array<string | number>> = [Array.from(PLAYLIST_HEADERS)];
  for (const song of playlist.songs) {
    rows.push(songToRow(song, playlist.platform));
  }
  return renderCsv(rows);
}

/** 比对结果的状态标签 */
export type CompareStatus = '交集' | '仅A有' | '仅B有';

/** 把比对结果摊平成带「状态」列的行（按 scope 只输出对应分组） */
function compareToRows(
  result: CompareResult,
  scope: CompareExportScope = 'all',
): Array<Array<string | number>> {
  const rows: Array<Array<string | number>> = [Array.from(COMPARE_HEADERS)];

  // `all` / `both` 都要输出交集；交集歌曲两侧都有，用两行呈现（来源标明 A/B），便于人工核对 R3.4
  if (scope === 'all' || scope === 'both') {
    for (const pair of result.both) {
      rows.push([...compareRow('交集', 'A', pair.a)]);
      rows.push([...compareRow('交集', 'B', pair.b)]);
    }
  }
  if (scope === 'all' || scope === 'onlyA') {
    for (const song of result.onlyA) {
      rows.push([...compareRow('仅A有', 'A', song)]);
    }
  }
  if (scope === 'all' || scope === 'onlyB') {
    for (const song of result.onlyB) {
      rows.push([...compareRow('仅B有', 'B', song)]);
    }
  }

  return rows;
}

/** 单行构造：状态 + 来源 + 歌曲字段 */
function compareRow(
  status: CompareStatus,
  source: 'A' | 'B',
  song: Song,
): Array<string | number> {
  return [
    status,
    source,
    song.index,
    song.title,
    song.artists.join(' / '),
    song.album,
    song.duration,
    formatDuration(song.duration),
    '',
    song.id,
  ];
}

/** 导出比对结果为 CSV（额外带「状态」列，R2.4）；scope 决定只输出哪个分组 */
export function compareToCsv(result: CompareResult, scope: CompareExportScope = 'all'): string {
  return renderCsv(compareToRows(result, scope));
}

/** 浏览器端 Excel 单元格宽度上限，超出会损坏文件 */
const EXCEL_MAX_COL_WIDTH = 255;

/**
 * 把二维行数组写入 worksheet 并自动列宽。
 *
 * 注：XLSX 侧无需 CSV 那样的公式注入中和。
 * exceljs 把 `string` 类型的值写入为文本单元格（`t="s"`），
 * 以 `=` 开头的字符串不会被 Excel 当公式执行（公式需 `{formula:...}` 对象）。
 */
function fillWorksheet(
  worksheet: ExcelJS.Worksheet,
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): void {
  rows.forEach((row, rowIndex) => {
    const excelRow = worksheet.getRow(rowIndex + 1);
    row.forEach((value, colIndex) => {
      excelRow.getCell(colIndex + 1).value = value;
    });
    excelRow.commit();
  });

  // 依据内容估算列宽（中文按 2 个字符宽度计）
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  for (let col = 1; col <= columnCount; col += 1) {
    let width = 8;
    for (const row of rows) {
      const value = row[col - 1];
      if (value === undefined) {
        continue;
      }
      const text = String(value);
      let visualWidth = 0;
      for (const ch of text) {
        visualWidth += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
      }
      width = Math.max(width, visualWidth + 2);
    }
    worksheet.getColumn(col).width = Math.min(width, EXCEL_MAX_COL_WIDTH);
  }
}

/** 导出单歌单为 XLSX（返回 Buffer） */
export async function playlistToXlsx(playlist: Playlist): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'music-tool';
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet('歌单');
  fillWorksheet(worksheet, [
    Array.from(PLAYLIST_HEADERS),
    ...playlist.songs.map((song) => songToRow(song, playlist.platform)),
  ]);
  worksheet.getRow(1).font = { bold: true };

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

/** 导出比对结果为 XLSX（返回 Buffer，含「状态」列）；scope 决定只输出哪个分组 */
export async function compareToXlsx(
  result: CompareResult,
  scope: CompareExportScope = 'all',
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'music-tool';
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet('比对结果');
  fillWorksheet(worksheet, compareToRows(result, scope));
  worksheet.getRow(1).font = { bold: true };

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

/**
 * 构造 `Content-Disposition` 头。
 * 按 RFC 5987 用 `filename*=UTF-8''<percent-encoded>` 承载中文文件名，
 * 同时给一个 ASCII 回退名以兼容老客户端。
 */
export function buildContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
