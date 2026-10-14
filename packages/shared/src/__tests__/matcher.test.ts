import { describe, expect, it } from 'vitest';

import { compare } from '../matcher.js';
import type { MatchMode, Playlist, Platform, Song } from '../types.js';

/** 构造一首歌；index 默认由调用方给出，避免依赖隐式行为 */
function song(
  index: number,
  title: string,
  artists: string[],
  duration = 200,
  id = `id-${index}-${title}`,
): Song {
  return { id, index, title, artists, album: '专辑', duration };
}

/** 构造歌单；platform 仅影响元信息，不影响匹配 */
function playlist(songs: Song[], platform: Platform = 'qq'): Playlist {
  return {
    platform,
    id: 'pl',
    name: '测试歌单',
    creator: 'tester',
    coverUrl: '',
    declaredCount: songs.length,
    songs,
    fetchedAt: new Date(0).toISOString(),
  };
}

describe('compare - 基础三组结果', () => {
  it('完全相同的两歌单：both 为全部，onlyA / onlyB 为空', () => {
    const a = playlist([song(1, '稻香', ['周杰伦']), song(2, '晴天', ['周杰伦'])]);
    const b = playlist([song(1, '稻香', ['周杰伦']), song(2, '晴天', ['周杰伦'])], 'netease');

    const result = compare(a, b, 'standard');

    expect(result.both).toHaveLength(2);
    expect(result.onlyA).toHaveLength(0);
    expect(result.onlyB).toHaveLength(0);
    expect(result.stats).toMatchObject({
      totalA: 2,
      totalB: 2,
      both: 2,
      onlyA: 0,
      onlyB: 0,
      coverage: 1,
    });
  });

  it('完全无交集：both 为空，两侧歌曲分别归入 onlyA / onlyB', () => {
    const a = playlist([song(1, '稻香', ['周杰伦']), song(2, '晴天', ['周杰伦'])]);
    const b = playlist([song(1, 'Lemon', ['米津玄師']), song(2, 'Loser', ['米津玄師'])], 'netease');

    const result = compare(a, b, 'standard');

    expect(result.both).toHaveLength(0);
    expect(result.onlyA.map((s) => s.title)).toEqual(['稻香', '晴天']);
    expect(result.onlyB.map((s) => s.title)).toEqual(['Lemon', 'Loser']);
    expect(result.stats.coverage).toBe(0);
  });

  it('部分交集：onlyA / onlyB 数量正确且 coverage 以 max 为分母', () => {
    const a = playlist([
      song(1, '稻香', ['周杰伦']),
      song(2, '晴天', ['周杰伦']),
      song(3, '老歌', ['周杰伦']),
    ]);
    const b = playlist([song(1, '稻香', ['周杰伦']), song(2, '新歌', ['周杰伦'])], 'netease');

    const result = compare(a, b, 'standard');

    expect(result.stats).toMatchObject({ totalA: 3, totalB: 2, both: 1, onlyA: 2, onlyB: 1 });
    expect(result.stats.coverage).toBeCloseTo(1 / 3);
  });
});

describe('compare - 一对多消费（关键边界）', () => {
  it('A 有 2 首同名同歌手，B 有 1 首 → both=1, onlyA=1（而非 onlyA=2）', () => {
    const a = playlist([
      song(1, '同名歌', ['同一歌手']),
      song(2, '同名歌', ['同一歌手']),
    ]);
    const b = playlist([song(1, '同名歌', ['同一歌手'])], 'netease');

    const result = compare(a, b, 'standard');

    expect(result.stats.both).toBe(1);
    expect(result.stats.onlyA).toBe(1);
    expect(result.stats.onlyB).toBe(0);
    expect(result.both[0]?.a.index).toBe(1);
    expect(result.onlyA[0]?.index).toBe(2);
  });

  it('B 侧重复同理：A 有 1 首、B 有 2 首 → both=1, onlyB=1', () => {
    const a = playlist([song(1, '同名歌', ['同一歌手'])]);
    const b = playlist(
      [song(1, '同名歌', ['同一歌手']), song(2, '同名歌', ['同一歌手'])],
      'netease',
    );

    const result = compare(a, b, 'standard');

    expect(result.stats).toMatchObject({ both: 1, onlyA: 0, onlyB: 1 });
  });

  it('两边各 2 首重复 → both=2，无剩余', () => {
    const a = playlist([song(1, '同名歌', ['同一歌手']), song(2, '同名歌', ['同一歌手'])]);
    const b = playlist(
      [song(1, '同名歌', ['同一歌手']), song(2, '同名歌', ['同一歌手'])],
      'netease',
    );

    const result = compare(a, b, 'standard');

    expect(result.stats).toMatchObject({ both: 2, onlyA: 0, onlyB: 0 });
  });

  it('同名但不同歌手在 standard 模式不匹配（主歌手不同）', () => {
    const a = playlist([song(1, '同名歌', ['歌手A']), song(2, '同名歌', ['歌手B'])]);
    const b = playlist([song(1, '同名歌', ['歌手A'])], 'netease');

    const result = compare(a, b, 'standard');

    // 只消费 key 为「同名歌\0歌手a」的那一首
    expect(result.stats).toMatchObject({ both: 1, onlyA: 1, onlyB: 0 });
    expect(result.onlyA[0]?.artists).toEqual(['歌手B']);
  });
});

describe('compare - 三种模式的收敛关系', () => {
  // 构造：strict 匹配 1 对，standard 多匹配 1 对，loose 再多匹配 1 对
  const a = playlist([
    // 严格可匹配：曲名 + 全部歌手 + 时长都一致
    song(1, '全同歌', ['甲', '乙'], 200),
    // standard 可匹配：主歌手一致，第二歌手不同 → strict 键不一致
    song(2, '主歌手歌', ['甲', '丙'], 200),
    // 只有 loose 可匹配：歌手完全不同
    song(3, '仅曲名歌', ['丁'], 200),
  ]);
  const b = playlist(
    [
      song(1, '全同歌', ['甲', '乙'], 200),
      song(2, '主歌手歌', ['甲', '戊'], 200),
      song(3, '仅曲名歌', ['己'], 200),
    ],
    'netease',
  );

  it('交集大小满足 strict ⊆ standard ⊆ loose', () => {
    const strict = compare(a, b, 'strict');
    const standard = compare(a, b, 'standard');
    const loose = compare(a, b, 'loose');

    expect(strict.stats.both).toBe(1);
    expect(standard.stats.both).toBe(2);
    expect(loose.stats.both).toBe(3);
    expect(strict.stats.both).toBeLessThanOrEqual(standard.stats.both);
    expect(standard.stats.both).toBeLessThanOrEqual(loose.stats.both);
  });

  it('每种模式都保持守恒：both + onlyA = totalA 且 both + onlyB = totalB', () => {
    for (const mode of ['strict', 'standard', 'loose'] as MatchMode[]) {
      const r = compare(a, b, mode);
      expect(r.stats.both + r.stats.onlyA).toBe(r.stats.totalA);
      expect(r.stats.both + r.stats.onlyB).toBe(r.stats.totalB);
      expect(r.both.length).toBe(r.stats.both);
      expect(r.onlyA.length).toBe(r.stats.onlyA);
      expect(r.onlyB.length).toBe(r.stats.onlyB);
    }
  });
});

describe('compare - strict 模式时长约束', () => {
  it('时长差 = 5 秒仍可匹配（边界内）', () => {
    const a = playlist([song(1, '边界歌', ['甲'], 200)]);
    const b = playlist([song(1, '边界歌', ['甲'], 205)], 'netease');

    expect(compare(a, b, 'strict').stats.both).toBe(1);
  });

  it('时长差 > 5 秒不匹配，落入 onlyA / onlyB', () => {
    const a = playlist([song(1, '长差歌', ['甲'], 200), song(2, '大差歌', ['甲'], 200)]);
    const b = playlist([song(1, '大差歌', ['甲'], 206)], 'netease');

    const result = compare(a, b, 'strict');

    expect(result.stats.both).toBe(0);
    expect(result.stats.onlyA).toBe(2);
    expect(result.stats.onlyB).toBe(1);
  });

  it('时长约束不生效于 standard / loose 模式（同名即匹配）', () => {
    const a = playlist([song(1, '长差歌', ['甲'], 200)]);
    const b = playlist([song(1, '长差歌', ['甲'], 400)], 'netease');

    expect(compare(a, b, 'standard').stats.both).toBe(1);
    expect(compare(a, b, 'loose').stats.both).toBe(1);
  });

  it('strict 下多个候选时优先选择时长最接近的一首', () => {
    const a = playlist([song(1, '多版本歌', ['甲'], 200), song(2, '多版本歌', ['甲'], 215)]);
    const b = playlist([song(1, '多版本歌', ['甲'], 214)], 'netease');

    const result = compare(a, b, 'strict');

    expect(result.stats.both).toBe(1);
    // 214 与 215 差 1 秒，应配对 index=2 那首
    expect(result.both[0]?.a.index).toBe(2);
    expect(result.onlyA[0]?.index).toBe(1);
  });

  it('时长为 0（平台缺失）时不做拦截，避免误判整张歌单', () => {
    const a = playlist([song(1, '缺时长歌', ['甲'], 0)]);
    const b = playlist([song(1, '缺时长歌', ['甲'], 300)], 'netease');

    expect(compare(a, b, 'strict').stats.both).toBe(1);
  });
});

describe('compare - 空歌单与单侧为空', () => {
  it('两边都为空：所有计数为 0，coverage 定义为 0 而非 NaN', () => {
    const result = compare(playlist([]), playlist([], 'netease'), 'standard');

    expect(result.stats).toEqual({
      totalA: 0,
      totalB: 0,
      both: 0,
      onlyA: 0,
      onlyB: 0,
      coverage: 0,
    });
    expect(Number.isNaN(result.stats.coverage)).toBe(false);
  });

  it('A 为空、B 非空：全部归 onlyB', () => {
    const b = playlist([song(1, '稻香', ['周杰伦']), song(2, '晴天', ['周杰伦'])], 'netease');
    const result = compare(playlist([]), b, 'standard');

    expect(result.stats).toMatchObject({ totalA: 0, totalB: 2, both: 0, onlyA: 0, onlyB: 2, coverage: 0 });
    expect(result.onlyB).toHaveLength(2);
  });

  it('B 为空、A 非空：全部归 onlyA', () => {
    const a = playlist([song(1, '稻香', ['周杰伦'])]);
    const result = compare(a, playlist([], 'netease'), 'standard');

    expect(result.stats).toMatchObject({ totalA: 1, totalB: 0, both: 0, onlyA: 1, onlyB: 0, coverage: 0 });
  });
});

describe('compare - 结果内容与稳定性', () => {
  it('both 中保留两侧完整 Song 数据而非仅匹配键', () => {
    const a = playlist([song(1, '稻香', ['周杰伦'], 223, 'qq-mid')]);
    const b = playlist([song(1, '稻香', ['周杰伦'], 223, '163-id')], 'netease');

    const result = compare(a, b, 'standard');
    const pair = result.both[0];

    expect(pair?.a.id).toBe('qq-mid');
    expect(pair?.b.id).toBe('163-id');
    expect(pair?.a.album).toBe('专辑');
    expect(pair?.b.duration).toBe(223);
  });

  it('onlyA / onlyB 按歌单原始序号排序，多次调用结果一致', () => {
    const a = playlist([
      song(3, 'C', ['甲']),
      song(1, 'A', ['甲']),
      song(2, 'B', ['甲']),
    ]);
    const b = playlist([song(2, 'D', ['甲']), song(1, 'E', ['甲'])], 'netease');

    const first = compare(a, b, 'standard');
    const second = compare(a, b, 'standard');

    expect(first.onlyA.map((s) => s.index)).toEqual([1, 2, 3]);
    expect(first.onlyB.map((s) => s.index)).toEqual([1, 2]);
    expect(second.onlyA.map((s) => s.index)).toEqual(first.onlyA.map((s) => s.index));
  });

  it('跨平台写法差异（全角 / 括号 / feat.）在 standard 下仍能匹配', () => {
    const a = playlist([song(1, 'Hello（Live）feat. Guest', ['Adele/Someone'])]);
    const b = playlist([song(1, 'hello', ['ＡＤＥＬＥ'])], 'netease');

    const result = compare(a, b, 'standard');

    expect(result.stats.both).toBe(1);
    expect(result.both[0]?.key).toBe('hello\u0000adele');
  });

  it('mode 字段回显传入的模式', () => {
    const a = playlist([song(1, 'X', ['甲'])]);
    const b = playlist([song(1, 'X', ['甲'])], 'netease');

    expect(compare(a, b, 'loose').mode).toBe('loose');
    expect(compare(a, b, 'strict').mode).toBe('strict');
  });
});

describe('compare 空键保护', () => {
  /**
   * 曲名全是符号时归一化结果为空串。若不加保护，多首毫不相关的「无名曲」
   * 会因共享空键而互相匹配，把不是交集的东西算成交集。
   */
  it('归一化后为空的曲目不互相匹配', () => {
    const a = playlist([song(1, '🎵', ['甲']), song(2, '...', ['乙'])]);
    const b = playlist([song(1, '🎵', ['甲']), song(2, '...', ['乙'])], 'netease');

    const result = compare(a, b, 'standard');

    expect(result.stats.both).toBe(0);
    expect(result.stats.onlyA).toBe(2);
    expect(result.stats.onlyB).toBe(2);
  });

  it('归一化后为空的曲目不会丢失（仍计入 onlyA）', () => {
    const a = playlist([song(1, '!!!', ['丙']), song(2, 'Real Song', ['甲'])]);
    const b = playlist([song(1, 'Real Song', ['甲'])], 'netease');

    const result = compare(a, b, 'standard');

    expect(result.stats.both).toBe(1);
    expect(result.stats.onlyA).toBe(1);
    expect(result.onlyA[0]?.index).toBe(1);
    // 守恒：both + onlyA 必须等于 A 的总数
    expect(result.stats.both + result.stats.onlyA).toBe(a.songs.length);
  });
});
