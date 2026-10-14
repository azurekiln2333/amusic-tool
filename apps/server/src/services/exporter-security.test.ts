import { describe, expect, it } from 'vitest';

import type { CompareResult, Playlist, Song } from '@music-tool/shared';

import { compareToCsv, playlistToCsv } from './exporter.js';

/**
 * 导出器安全与格式测试（独立质量复核发现的 CSV 公式注入问题）。
 *
 * 以 `=` `+` `-` `@` 开头的字段会被 Excel / LibreOffice 当作公式执行，
 * 如 `=cmd|'/C calc'!A0` 可弹出计算器、`=HYPERLINK(...)` 可用于钓鱼。
 * 曲名 / 歌手 / 专辑都是外部可控字符串，必须防护。
 */

function song(index: number, title: string, artists: string[] = ['歌手'], album = '专辑'): Song {
  return { id: `s${index}`, index, title, artists, album, duration: 200 };
}

function playlistOf(songs: Song[]): Playlist {
  return {
    platform: 'qq',
    id: '1',
    name: '测试歌单',
    creator: 'tester',
    coverUrl: '',
    declaredCount: songs.length,
    songs,
    fetchedAt: new Date(0).toISOString(),
  };
}

describe('CSV 公式注入防护', () => {
  it('以 = 开头的曲名被前置单引号中和', () => {
    const csv = playlistToCsv(playlistOf([song(1, '=1+1')]));
    expect(csv).toContain("'=1+1");
    // 不能以裸 '=' 开头出现在单元格里
    expect(csv).not.toMatch(/,=1\+1/);
  });

  it('以 + - @ 开头的字段同样被中和', () => {
    const csv = playlistToCsv(
      playlistOf([song(1, '+cmd', ['-evil'], '@SUM(A1)')]),
    );
    expect(csv).toContain("'+cmd");
    expect(csv).toContain("'-evil");
    expect(csv).toContain("'@SUM(A1)");
  });

  it('DDE 攻击载荷被中和', () => {
    const payload = "=cmd|'/C calc'!A0";
    const csv = playlistToCsv(playlistOf([song(1, payload)]));
    // 前置单引号后，Excel 按文本处理
    expect(csv).toContain(`'${payload}`);
  });

  it('正常曲名不受影响（不加多余引号）', () => {
    const csv = playlistToCsv(playlistOf([song(1, '稻香', ['周杰伦'], '我很忙')]));
    expect(csv).toContain('稻香');
    expect(csv).not.toContain("'稻香");
    expect(csv).not.toContain("'周杰伦");
  });

  it('数字字段不受中和影响（序号/时长保持数字）', () => {
    const csv = playlistToCsv(playlistOf([song(1, '正常歌曲')]));
    const lines = csv.split('\r\n');
    // 数据行以序号 1 开头，不应变成 '1
    expect(lines[1]?.startsWith('1,')).toBe(true);
  });

  it('含逗号 / 引号 / 换行的字段仍按 RFC4180 正确转义', () => {
    const csv = playlistToCsv(playlistOf([song(1, 'A,B', ['C"D'], 'E\nF')]));
    expect(csv).toContain('"A,B"');
    expect(csv).toContain('"C""D"');
    expect(csv).toContain('"E\nF"');
  });

  it('比对结果 CSV 同样受保护（含两侧字段）', () => {
    const result: CompareResult = {
      mode: 'standard',
      both: [
        {
          key: 'k',
          a: song(1, '=evilA'),
          b: song(1, '=evilB'),
        },
      ],
      onlyA: [song(2, '@onlyA')],
      onlyB: [song(3, '+onlyB')],
      stats: {
        totalA: 2,
        totalB: 2,
        both: 1,
        onlyA: 1,
        onlyB: 1,
        coverage: 0.5,
      },
    };

    const csv = compareToCsv(result);
    expect(csv).toContain("'=evilA");
    expect(csv).toContain("'=evilB");
    expect(csv).toContain("'@onlyA");
    expect(csv).toContain("'+onlyB");
  });
});
