import { describe, expect, it } from 'vitest';
import { redactMusicUrl } from './music-log.js';

describe('music request log redaction', () => {
  it('removes download tokens and signed query strings', () => {
    expect(redactMusicUrl('/api/music/download/secret-ticket?signature=private')).toBe('/api/music/download/:token');
    expect(redactMusicUrl('/api/music/download/'+ 'x'.repeat(32) +'/status?signature=private')).toBe('/api/music/download/:token/status');
    expect(redactMusicUrl('/api/music/download/short/status')).toBe('/api/music/download/:token');
    expect(redactMusicUrl('/api/music/download/'+ 'x'.repeat(32) +'/status/unknown')).toBe('/api/music/download/:token');
    expect(redactMusicUrl('/api/music/download/token/unknown')).toBe('/api/music/download/:token');
    expect(redactMusicUrl('/api/music/sources?credential=private')).toBe('/api/music/sources');
    expect(redactMusicUrl('/api/playlist/qq/1234')).toBe('/api/playlist/qq/1234');
  });
});
