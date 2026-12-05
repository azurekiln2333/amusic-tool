import { MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS, DEFAULT_MUSIC_DOWNLOAD_CONCURRENCY, MAX_MUSIC_DOWNLOAD_CONCURRENCY } from '../download.js';
import { describe, expect, it } from 'vitest';
import { MUSIC_PARSE_CONCURRENCY_OPTIONS, DEFAULT_MUSIC_PARSE_CONCURRENCY, MAX_MUSIC_PARSE_CONCURRENCY } from '../download.js';
import { isMusicDownloadKind, makeDownloadRecordKey, makeDownloadTarget } from '../download.js';

const song = { id: 'QQMID', index: 7, title: '歌曲', artists: ['歌手'], album: '专辑', duration: 180 };

describe('download concurrency contract',()=>{
  it('exports download choices/default separately from parse concurrency',()=>{
    expect(MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS).toEqual([1,2,3,5,10,20]);
    expect(DEFAULT_MUSIC_DOWNLOAD_CONCURRENCY).toBe(3);expect(MAX_MUSIC_DOWNLOAD_CONCURRENCY).toBe(20);
  });
});

describe('parse concurrency contract',()=>{
 it('exports actual concurrency choices, default five and maximum twenty',()=>{
  expect(MUSIC_PARSE_CONCURRENCY_OPTIONS).toEqual([1,2,5,10,20]);
  expect(DEFAULT_MUSIC_PARSE_CONCURRENCY).toBe(5);expect(MAX_MUSIC_PARSE_CONCURRENCY).toBe(20);
 });
});

describe('download resource identity', () => {
  it('preserves legacy audio keys and separates side, row and resource kinds', () => {
    const a = makeDownloadTarget(song, 'qq', { playlistId: 'list', side: 'A' });
    const b = makeDownloadTarget(song, 'qq', { playlistId: 'list', side: 'B' });
    expect(makeDownloadRecordKey(a)).toBe('A:qq:list:QQMID:7');
    expect(makeDownloadRecordKey(a, 'audio')).toBe(makeDownloadRecordKey(a));
    const keys = [a, b, { ...a, index: 8 }].flatMap((target) =>
      (['audio', 'cover', 'lyrics'] as const).map((kind) => makeDownloadRecordKey(target, kind)));
    expect(new Set(keys).size).toBe(9);
  });

  it('admits only supported kinds without coercing omitted or misspelled requests', () => {
    expect(['audio', 'cover', 'lyrics'].every(isMusicDownloadKind)).toBe(true);
    for (const value of [undefined, null, '', 'lyric', 'all', 'video', 1, {}]) expect(isMusicDownloadKind(value)).toBe(false);
  });
});
