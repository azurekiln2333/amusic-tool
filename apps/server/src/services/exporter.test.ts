import { describe, expect, it } from 'vitest';

import { compare } from '@music-tool/shared';
import type { Playlist, Song } from '@music-tool/shared';
import ExcelJS from 'exceljs';

import {
  UTF8_BOM,
  buildContentDisposition,
  compareToCsv,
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
