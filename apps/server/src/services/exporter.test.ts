import { describe, expect, it } from 'vitest';

import { compare } from '@music-tool/shared';
import type { Playlist, Song } from '@music-tool/shared';
import ExcelJS from 'exceljs';

import {
  UTF8_BOM,
  buildContentDisposition,
  compareToCsv,
  compareToXlsx,
  formatDuration,
  playlistToCsv,
  playlistToXlsx,
} from './exporter.js';

/**
 * 导出测试。
 *
 * 最关键的一条：CSV 必须以 UTF-8 BOM 开头（AC5）。
 * 少了 BOM，Excel 在中文 Windows 上按 GBK 解析，整张表乱码。
 */

function song(partial: Partial<Song> & { index: number; title: string }): Song {
  return {
    id: `id-${partial.index}`,
    artists: ['默认歌手'],
    album: '默认专辑',
    duration: 200,
    ...partial,
  };
}

function makePlaylist(songs: Song[]): Playlist {
  return {
    platform: 'qq',
    id: '9792143213',
    name: '新建歌单',
    creator: 'azurekiln',
    coverUrl: '',
    declaredCount: songs.length,
    songs,
    fetchedAt: new Date(0).toISOString(),
  };
}

describe('formatDuration', () => {
  it('秒 → m:ss', () => {
    expect(formatDuration(241)).toBe('4:01');
    expect(formatDuration(59)).toBe('0:59');
    expect(formatDuration(600)).toBe('10:00');
  });

  it('0 / 非法值返回空串（平台未提供时长）', () => {
    expect(formatDuration(0)).toBe('');
    expect(formatDuration(Number.NaN)).toBe('');
    expect(formatDuration(-5)).toBe('');
  });
});

describe('playlistToCsv', () => {
  it('以 UTF-8 BOM 开头', () => {
    const csv = playlistToCsv(makePlaylist([song({ index: 1, title: '紫藤花' })]));
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    // BOM 的具体码点必须是 U+FEFF
    expect(csv.codePointAt(0)).toBe(0xfeff);
  });

  it('表头为设计的 8 列', () => {
    const csv = playlistToCsv(makePlaylist([]));
    const header = csv.replace(UTF8_BOM, '').split('\r\n')[0];
    expect(header).toBe('序号,曲名,歌手,专辑,时长,时长(格式化),平台,歌曲ID');
  });

  it('多歌手用 / 连接，含逗号的字段被引号包裹', () => {
    const csv = playlistToCsv(
      makePlaylist([
        song({ index: 1, title: '一事无成', artists: ['周柏豪', '郑融'], album: 'Continue' }),
        song({ index: 2, title: 'Comma, Song', artists: ['X'] }),
      ]),
    );
    expect(csv).toContain('1,一事无成,周柏豪 / 郑融,Continue,200,3:20,qq,id-1');
    // 含逗号的曲名必须被引号包裹
    expect(csv).toContain('"Comma, Song"');
  });

  it('内部双引号翻倍转义', () => {
    const csv = playlistToCsv(makePlaylist([song({ index: 1, title: 'He said "hi"' })]));
    expect(csv).toContain('"He said ""hi"""');
  });

  it('中文内容在 CSV 中保持原样（依赖 BOM 由 Excel 正确解码）', () => {
    const csv = playlistToCsv(makePlaylist([song({ index: 1, title: '中文标题', album: '中文专辑' })]));
    expect(csv).toContain('中文标题');
    expect(csv).toContain('中文专辑');
  });
});

describe('playlistToXlsx', () => {
  it('产出可被 exceljs 回读的合法 xlsx，且含全部曲目', async () => {
    const buffer = await playlistToXlsx(
      makePlaylist([
        song({ index: 1, title: '紫藤花' }),
        song({ index: 2, title: '年少心动雨季' }),
      ]),
    );
    expect(Buffer.isBuffer(buffer)).toBe(true);
    // xlsx 是 zip：以 PK 魔数开头
    expect(buffer.subarray(0, 2).toString('latin1')).toBe('PK');

    const workbook = new ExcelJS.Workbook();
    // exceljs 的类型签名写死了全局 Buffer；@types/node 22 起 Buffer 变为泛型（Buffer<ArrayBufferLike>），
    // 二者在类型层面不兼容，但运行时完全一致。此处用一次窄化断言桥接该已知的库类型缺陷。
    const loadable = buffer as unknown as Parameters<typeof workbook.xlsx.load>[0];
    await workbook.xlsx.load(loadable);
    const sheet = workbook.getWorksheet('歌单');
    expect(sheet).toBeDefined();
    // 表头 1 行 + 2 首
    expect(sheet?.rowCount).toBe(3);
    expect(sheet?.getRow(1).getCell(2).value).toBe('曲名');
    expect(sheet?.getRow(2).getCell(2).value).toBe('紫藤花');
  });
});

describe('compareToCsv', () => {
  it('带 BOM 且含「状态」列；交集歌曲展开为 A/B 两行', () => {
    const a = makePlaylist([
      song({ index: 1, title: '共同曲' }),
      song({ index: 2, title: '仅A曲' }),
    ]);
    const b: Playlist = { ...makePlaylist([song({ index: 1, title: '共同曲' })]), platform: 'netease' };
    const result = compare(a, b, 'standard');

    const csv = compareToCsv(result);
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    const lines = csv.replace(UTF8_BOM, '').trim().split('\r\n');
    expect(lines[0]?.startsWith('状态,来源,')).toBe(true);
    // 交集 1 首（A、B 两行）+ 仅A 1 首 = 3 数据行
    expect(lines).toHaveLength(4);
    expect(lines[1]?.startsWith('交集,A,')).toBe(true);
    expect(lines[2]?.startsWith('交集,B,')).toBe(true);
    expect(lines[3]?.startsWith('仅A有,A,')).toBe(true);
  });
});

describe('buildContentDisposition', () => {
  it('同时给出 ASCII 回退名与 RFC 5987 的 UTF-8 名', () => {
    const header = buildContentDisposition('新建歌单-qq-9792143213.csv');
    expect(header).toContain('attachment;');
    expect(header).toContain('filename=');
    expect(header).toContain("filename*=UTF-8''");
    // 中文必须被百分号编码，不能出现在 ASCII 回退段里
    expect(header).toContain(encodeURIComponent('新建歌单-qq-9792143213.csv'));
  });
});

// ---------------------------------------------------------------------------
// 分组范围（scope）
// ---------------------------------------------------------------------------

/** both=2 / onlyA=1 / onlyB=1 的固定双子：四范围行数各不相同，断言不会含糊 */
function scopedResult() {
  const a = makePlaylist([
    song({ index: 1, title: '共同一' }),
    song({ index: 2, title: '共同二' }),
    song({ index: 3, title: '仅A曲' }),
  ]);
  const b: Playlist = {
    ...makePlaylist([
      song({ index: 1, title: '共同一' }),
      song({ index: 2, title: '共同二' }),
      song({ index: 3, title: '仅B曲' }),
    ]),
    platform: 'netease',
  };
  return compare(a, b, 'standard');
}

/** 去掉 BOM 并按 CRLF 拆行 */
function csvLines(csv: string): string[] {
  return csv.replace(UTF8_BOM, '').trim().split('\r\n');
}

/** 读回 XLSX 的「比对结果」工作表 */
async function readCompareSheet(buffer: Buffer) {
  const workbook = new ExcelJS.Workbook();
  const loadable = buffer as unknown as Parameters<typeof workbook.xlsx.load>[0];
  await workbook.xlsx.load(loadable);
  return workbook.getWorksheet('比对结果');
}

describe('compareToCsv 分组范围（scope）', () => {
  it('固定子数据符合预期（both=2 / onlyA=1 / onlyB=1）', () => {
    expect(scopedResult().stats).toMatchObject({ both: 2, onlyA: 1, onlyB: 1 });
  });

  it('省略 scope 与显式 all 完全一致（向后兼容）', () => {
    const result = scopedResult();
    expect(compareToCsv(result)).toBe(compareToCsv(result, 'all'));
  });

  it('all 输出三组：2*both + onlyA + onlyB 数据行', () => {
    const lines = csvLines(compareToCsv(scopedResult(), 'all'));
    expect(lines).toHaveLength(1 + 2 * 2 + 1 + 1);
    expect(lines[1]?.startsWith('交集,A,')).toBe(true);
    expect(lines[2]?.startsWith('交集,B,')).toBe(true);
  });

  it('both 只输出交集，且保留 A/B 双行与来源标识', () => {
    const result = scopedResult();
    const body = csvLines(compareToCsv(result, 'both')).slice(1);
    expect(body).toHaveLength(2 * 2);
    expect(body.every((line) => line.startsWith('交集,'))).toBe(true);
    expect(body.map((line) => line.split(',')[1])).toEqual(['A', 'B', 'A', 'B']);
    expect(compareToCsv(result, 'both')).not.toContain('仅A有');
    expect(compareToCsv(result, 'both')).not.toContain('仅B有');
  });

  it('onlyA 只输出仅A 行，状态与来源正确', () => {
    const result = scopedResult();
    const lines = csvLines(compareToCsv(result, 'onlyA'));
    expect(lines).toHaveLength(1 + 1);
    expect(lines[1]?.startsWith('仅A有,A,')).toBe(true);
    expect(compareToCsv(result, 'onlyA')).not.toContain('交集');
    expect(compareToCsv(result, 'onlyA')).not.toContain('仅B有');
  });

  it('onlyB 只输出仅B 行，状态与来源正确', () => {
    const result = scopedResult();
    const lines = csvLines(compareToCsv(result, 'onlyB'));
    expect(lines).toHaveLength(1 + 1);
    expect(lines[1]?.startsWith('仅B有,B,')).toBe(true);
    expect(compareToCsv(result, 'onlyB')).not.toContain('交集');
    expect(compareToCsv(result, 'onlyB')).not.toContain('仅A有');
  });

  it('scoped 导出仍以 UTF-8 BOM 开头', () => {
    const result = scopedResult();
    expect(compareToCsv(result, 'onlyA').startsWith(UTF8_BOM)).toBe(true);
    expect(compareToCsv(result, 'onlyB').codePointAt(0)).toBe(0xfeff);
  });

  it('表头恒为 10 列（scoped 不改变列结构）', () => {
    const header = csvLines(compareToCsv(scopedResult(), 'onlyA'))[0];
    expect(header).toBe('状态,来源,序号,曲名,歌手,专辑,时长,时长(格式化),平台,歌曲ID');
  });

  it('空分组只输出表头，不混入其他组', () => {
    const a = makePlaylist([song({ index: 1, title: '共同曲' })]);
    const b: Playlist = {
      ...makePlaylist([song({ index: 1, title: '共同曲' })]),
      platform: 'netease',
    };
    const result = compare(a, b, 'standard'); // both=1, onlyA=0, onlyB=0

    const linesA = csvLines(compareToCsv(result, 'onlyA'));
    expect(linesA).toHaveLength(1);
    expect(linesA[0]?.startsWith('状态,来源,')).toBe(true);
    expect(compareToCsv(result, 'onlyA')).not.toContain('共同曲');

    const linesB = csvLines(compareToCsv(result, 'onlyB'));
    expect(linesB).toHaveLength(1);
    expect(compareToCsv(result, 'onlyB')).not.toContain('共同曲');
  });

  it('交集为空而两侧独有非空时，both 分组只输出表头且不泄漏独有数据', () => {
    const a = makePlaylist([song({ index: 1, title: '仅A曲' })]);
    const b: Playlist = {
      ...makePlaylist([song({ index: 1, title: '仅B曲' })]),
      platform: 'netease',
    };
    const result = compare(a, b, 'standard'); // both=0, onlyA=1, onlyB=1
    expect(result.stats).toMatchObject({ both: 0, onlyA: 1, onlyB: 1 });

    const lines = csvLines(compareToCsv(result, 'both'));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.startsWith('状态,来源,')).toBe(true);
    expect(compareToCsv(result, 'both')).not.toContain('仅A曲');
    expect(compareToCsv(result, 'both')).not.toContain('仅B曲');
    expect(compareToCsv(result, 'both')).not.toContain('仅A有');
    expect(compareToCsv(result, 'both')).not.toContain('仅B有');
  });

  it('公式中和在 scoped 导出下仍生效', () => {
    const a = makePlaylist([
      song({ index: 1, title: '=cmd|calc' }),
      song({ index: 2, title: '仅A曲' }),
    ]);
    const b: Playlist = {
      ...makePlaylist([song({ index: 1, title: '=cmd|calc' })]),
      platform: 'netease',
    };
    const result = compare(a, b, 'standard');
    // 交集 A/B 两行的曲名以 = 开头，必须被前置单引号中和
    const csv = compareToCsv(result, 'both');
    expect(csv).toContain("'=cmd|calc");
    expect(csv).not.toMatch(/(^|,)=cmd/m);
  });
});

describe('compareToXlsx 分组范围（scope）', () => {
  it('省略 scope 与显式 all 行数一致', async () => {
    const result = scopedResult();
    const omitted = await readCompareSheet(await compareToXlsx(result));
    const explicit = await readCompareSheet(await compareToXlsx(result, 'all'));
    expect(omitted?.rowCount).toBe(1 + 2 * 2 + 1 + 1);
    expect(explicit?.rowCount).toBe(omitted?.rowCount);
  });

  it('both 工作表行数为 1 + 2*both，且来源列 A/B 交替', async () => {
    const sheet = await readCompareSheet(await compareToXlsx(scopedResult(), 'both'));
    expect(sheet?.rowCount).toBe(1 + 2 * 2);
    // 第 2 列是「来源」
    const sources = [2, 3, 4, 5].map((row) => sheet?.getRow(row).getCell(2).value);
    expect(sources).toEqual(['A', 'B', 'A', 'B']);
  });

  it('onlyA 工作表只含表头 + onlyA 行，不混入其他组', async () => {
    const sheet = await readCompareSheet(await compareToXlsx(scopedResult(), 'onlyA'));
    expect(sheet?.rowCount).toBe(1 + 1);
    expect(sheet?.getRow(1).getCell(1).value).toBe('状态');
    expect(sheet?.getRow(2).getCell(1).value).toBe('仅A有');
    expect(sheet?.getRow(2).getCell(4).value).toBe('仅A曲');
  });

  it('onlyB 工作表只含表头 + onlyB 行', async () => {
    const sheet = await readCompareSheet(await compareToXlsx(scopedResult(), 'onlyB'));
    expect(sheet?.rowCount).toBe(1 + 1);
    expect(sheet?.getRow(2).getCell(1).value).toBe('仅B有');
    expect(sheet?.getRow(2).getCell(4).value).toBe('仅B曲');
  });

  it('空分组只含表头（工作表仍合法）', async () => {
    const a = makePlaylist([song({ index: 1, title: '共同曲' })]);
    const b: Playlist = {
      ...makePlaylist([song({ index: 1, title: '共同曲' })]),
      platform: 'netease',
    };
    const result = compare(a, b, 'standard');
    const sheet = await readCompareSheet(await compareToXlsx(result, 'onlyA'));
    expect(sheet?.rowCount).toBe(1);
    expect(sheet?.getRow(1).getCell(1).value).toBe('状态');
  });

  it('交集为空而独有非空时，both 工作表只含表头', async () => {
    const a = makePlaylist([song({ index: 1, title: '仅A曲' })]);
    const b: Playlist = {
      ...makePlaylist([song({ index: 1, title: '仅B曲' })]),
      platform: 'netease',
    };
    const result = compare(a, b, 'standard');
    const sheet = await readCompareSheet(await compareToXlsx(result, 'both'));
    expect(sheet?.rowCount).toBe(1);
    expect(sheet?.getRow(1).getCell(1).value).toBe('状态');
  });
});
