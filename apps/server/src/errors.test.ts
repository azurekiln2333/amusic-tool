import { describe, expect, it } from 'vitest';

import {
  AppError,
  badRequest,
  emptyPlaylist,
  downloadExpired,
  invalidAudio,
  isAppError,
  musicUnavailable,
  playlistNotFound,
  toErrorResponse,
  truncatedResult,
  unsupportedUrl,
  upstreamError,
  upstreamRateLimited,
} from './errors.js';

/**
 * 错误契约测试（design.md 7）。
 * 核心断言：每个错误码 → 正确的 HTTP 状态码，且 message 是中文。
 */

describe('错误码到 HTTP 状态码映射', () => {
  const cases: Array<[AppError, number, string]> = [
    [unsupportedUrl('x'), 400, 'UNSUPPORTED_URL'],
    [badRequest('x'), 400, 'BAD_REQUEST'],
    [playlistNotFound(), 404, 'PLAYLIST_NOT_FOUND'],
    [emptyPlaylist(), 422, 'EMPTY_PLAYLIST'],
    [upstreamRateLimited(), 429, 'UPSTREAM_RATE_LIMITED'],
    [upstreamError('x'), 502, 'UPSTREAM_ERROR'],
    [truncatedResult(), 502, 'TRUNCATED_RESULT'],
    [musicUnavailable(), 503, 'MUSIC_UNAVAILABLE'],
    [downloadExpired(), 410, 'DOWNLOAD_EXPIRED'],
    [invalidAudio(), 502, 'INVALID_AUDIO'],
    [new AppError('ASSET_NOT_FOUND', '该歌曲暂无歌词'), 404, 'ASSET_NOT_FOUND'],
  ];

  for (const [error, statusCode, code] of cases) {
    it(`${code} → HTTP ${statusCode}`, () => {
      expect(error.statusCode).toBe(statusCode);
      expect(error.code).toBe(code);
    });
  }
});

describe('中文可读 message', () => {
  it('所有面向用户的错误 message 含中文字符', () => {
    const errors: AppError[] = [
      unsupportedUrl('x'),
      playlistNotFound(),
      emptyPlaylist(),
      upstreamError('平台异常'),
      upstreamRateLimited(),
      truncatedResult(),
      badRequest('参数错误'),
      musicUnavailable(),
      downloadExpired(),
      invalidAudio(),
    ];
    for (const error of errors) {
      expect(/[\u4e00-\u9fff]/.test(error.message)).toBe(true);
    }
  });

  it('unsupportedUrl 给出引导性文案', () => {
    expect(unsupportedUrl('x').message).toContain('无法识别的链接');
  });
});

describe('isAppError', () => {
  it('识别真实 AppError', () => {
    expect(isAppError(badRequest('x'))).toBe(true);
  });

  it('拒绝普通 Error / null / 字符串', () => {
    expect(isAppError(new Error('x'))).toBe(false);
    expect(isAppError(null)).toBe(false);
    expect(isAppError('x')).toBe(false);
  });

  it('识别形状相同的跨 realm 对象', () => {
    // 模拟跨模块边界后 instanceof 失效、但结构仍合法的情形
    const shaped = { name: 'AppError', code: 'BAD_REQUEST', statusCode: 400, message: 'x' };
    expect(isAppError(shaped)).toBe(true);
  });
});

describe('toErrorResponse', () => {
  it('AppError → 统一 error 体', () => {
    const { statusCode, body } = toErrorResponse(playlistNotFound('detail here'));
    expect(statusCode).toBe(404);
    expect(body).toEqual({
      error: { code: 'PLAYLIST_NOT_FOUND', message: '歌单不存在或已被删除，请检查链接是否正确' },
    });
  });

  it('未知异常 → 500 且不泄露内部细节', () => {
    const { statusCode, body } = toErrorResponse(new Error('ECONNRESET at /secret/path'));
    expect(statusCode).toBe(500);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    // 内部堆栈信息绝不能出现在响应里
    expect(body.error.message).not.toContain('ECONNRESET');
    expect(body.error.message).not.toContain('/secret/path');
  });

  it('音源错误只返回公开文案，不泄露签名地址或凭据', () => {
    const detail = 'https://source.example/audio?token=private-token';
    for (const error of [musicUnavailable(detail), invalidAudio(detail)]) {
      const { body } = toErrorResponse(error);
      expect(JSON.stringify(body)).not.toContain('private-token');
      expect(JSON.stringify(body)).not.toContain('source.example');
    }
    expect(toErrorResponse(downloadExpired()).statusCode).toBe(410);
  });
});
