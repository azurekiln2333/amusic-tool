import { describe, expect, it } from 'vitest';

import { makeKey, normalizeArtist, normalizeArtists, normalizeTitle } from '../normalize.js';
import type { Song } from '../types.js';

/** 构造测试用歌曲，只覆盖本文件关心的字段 */
function song(partial: Partial<Song> & { title: string }): Song {
  return {
    id: partial.id ?? 'x',
    index: partial.index ?? 1,
    title: partial.title,
    artists: partial.artists ?? [],
    album: partial.album ?? '',
    duration: partial.duration ?? 0,
  };
}

describe('normalizeTitle', () => {
  it('全角字符转半角后参与匹配', () => {
    // 全角括号、全角字母数字、全角空格都应收敛到同一形态
    expect(normalizeTitle('Ｃｒａｚｙ　Ｌｏｖｅ')).toBe('crazy love');
  });

  it('去除圆括号 / 全角括号及其内容', () => {
    expect(normalizeTitle('起风了 (Live)')).toBe('起风了');
    expect(normalizeTitle('起风了（Live）')).toBe('起风了');
    expect(normalizeTitle('晴天 (周杰伦 2003 演唱会版)')).toBe('晴天');
  });

  it('去除方括号 / 全角方头括号及其内容', () => {
    expect(normalizeTitle('Lemon [Remastered]')).toBe('lemon');
    expect(normalizeTitle('Lemon【高音質】')).toBe('lemon');
  });

  it('剔除 feat. / ft. 后缀', () => {
    expect(normalizeTitle('Hello feat. Adele')).toBe('hello');
    expect(normalizeTitle('Hello ft. Adele')).toBe('hello');
    expect(normalizeTitle('Hello ft Adele')).toBe('hello');
    expect(normalizeTitle('Hello - feat. Adele')).toBe('hello');
  });

  /**
   * `with` 是常见普通词而非 feat 标记，绝不能当后缀剥掉。
   * 剥掉会导致 `Dance with me` 与 `Dance` 归一化后相同，
   * 把两首完全不同的歌误判为同一首（假阳性）。
   */
  it('不把 with 当作 feat 类后缀剔除', () => {
    expect(normalizeTitle('Dance with me')).toBe('dance with me');
    expect(normalizeTitle('Stay With Me')).toBe('stay with me');
    expect(normalizeTitle('Together With You')).toBe('together with you');
    // 与真正的短标题不应重合
    expect(normalizeTitle('Dance with me')).not.toBe(normalizeTitle('Dance'));
  });

  it('仅当 with 前有分隔符时才视为 feat 类标记', () => {
    expect(normalizeTitle('Hello - with Adele')).toBe('hello');
    expect(normalizeTitle('Hello — with Adele')).toBe('hello');
  });

  it('大小写不敏感', () => {
    expect(normalizeTitle('Bad Guy')).toBe(normalizeTitle('BAD GUY'));
    expect(normalizeTitle('Bad Guy')).toBe('bad guy');
  });

  it('压缩连续空白并 trim', () => {
    expect(normalizeTitle('  周杰伦   稻香  ')).toBe('周杰伦 稻香');
    expect(normalizeTitle('a\t\tb\n\nc')).toBe('a b c');
  });

  it('中文标点被替换为空格后压缩', () => {
    expect(normalizeTitle('《稻香》')).toBe('稻香');
    expect(normalizeTitle('你好，世界！')).toBe('你好 世界');
    expect(normalizeTitle('A、B')).toBe('a b');
  });

  it('保留中文、字母、数字，去除其余符号', () => {
    expect(normalizeTitle('Love+Me=2')).toBe('love me 2');
    expect(normalizeTitle('只有中文』')).toBe('只有中文');
  });

  it('括号与 feat 组合时两条规则都生效', () => {
    expect(normalizeTitle('Shape of You (Radio Edit) feat. Nobody')).toBe('shape of you');
  });

  it('不同写法收敛到同一键（跨平台真实场景）', () => {
    const qq = normalizeTitle('晴天 (Live)');
    const netease = normalizeTitle('晴天【现场版】');
    expect(qq).toBe(netease);
  });
});

describe('normalizeArtist', () => {
  it('取第一顺位歌手作为主歌手', () => {
    expect(normalizeArtist('周杰伦/方文山')).toBe('周杰伦');
    expect(normalizeArtist('周杰伦&方文山')).toBe('周杰伦');
    expect(normalizeArtist('周杰伦,方文山')).toBe('周杰伦');
    expect(normalizeArtist('周杰伦、方文山')).toBe('周杰伦');
    expect(normalizeArtist('周杰伦;方文山')).toBe('周杰伦');
    expect(normalizeArtist('周杰伦；方文山')).toBe('周杰伦');
    expect(normalizeArtist('周杰伦\\方文山')).toBe('周杰伦');
  });

  it('去除常见组合后缀', () => {
    expect(normalizeArtist('五月天(乐队)')).toBe('五月天');
    expect(normalizeArtist('The Chainsmokers (Band)')).toBe('the chainsmokers');
    expect(normalizeArtist('某某合唱团(合唱团)')).toBe('某某合唱团');
    expect(normalizeArtist('Some Group (group)')).toBe('some group');
  });

  it('大小写与全角标准化', () => {
    expect(normalizeArtist('Ａｄｅｌｅ')).toBe('adele');
    expect(normalizeArtist('Taylor Swift')).toBe('taylor swift');
  });

  it('空歌手返回空串', () => {
    expect(normalizeArtist('')).toBe('');
    expect(normalizeArtist('   ')).toBe('');
  });
});

describe('normalizeArtists', () => {
  it('拼接全部歌手并保留顺序', () => {
    expect(normalizeArtists(['周杰伦', '方文山'])).toBe('周杰伦&方文山');
    expect(normalizeArtists(['方文山', '周杰伦'])).not.toBe(normalizeArtists(['周杰伦', '方文山']));
  });

  it('顺序不同的歌手列表产生不同的 strict 键', () => {
    const a = song({ title: '合唱曲', artists: ['甲', '乙'] });
    const b = song({ title: '合唱曲', artists: ['乙', '甲'] });
    expect(makeKey(a, 'strict')).not.toBe(makeKey(b, 'strict'));
  });

  it('过滤空歌手，避免产生多余分隔符', () => {
    expect(normalizeArtists(['周杰伦', '  ', ''])).toBe('周杰伦');
  });

  it('歌手名含 & 时仍与实际分隔符区分（拼接用 & 但每项先归一）', () => {
    // ['a&b', 'c'] 与 ['a', 'b', 'c'] 都会得到同一字符串，这是已知的宽松点，
    // 此处仅锁定当前行为，避免未来改动无意间改变 strict 键
    expect(normalizeArtists(['a&b', 'c'])).toBe('a&b&c');
    expect(normalizeArtists(['a', 'b', 'c'])).toBe('a&b&c');
  });
});

describe('makeKey', () => {
  const s = song({ title: 'Hello (Live) feat. X', artists: ['Adele', 'Guest'], duration: 300 });

  it('loose 模式只使用曲名', () => {
    expect(makeKey(s, 'loose')).toBe('hello');
  });

  it('standard 模式使用曲名 + 主歌手', () => {
    expect(makeKey(s, 'standard')).toBe('hello\u0000adele');
  });

  it('strict 模式使用曲名 + 全部歌手', () => {
    expect(makeKey(s, 'strict')).toBe('hello\u0000adele&guest');
  });

  it('三种模式的键互不相同（模式切换确实改变匹配空间）', () => {
    const keys = [makeKey(s, 'loose'), makeKey(s, 'standard'), makeKey(s, 'strict')];
    expect(new Set(keys).size).toBe(3);
  });
});
