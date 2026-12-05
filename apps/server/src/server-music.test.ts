import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { MusicDownloadTarget } from '@music-tool/shared';
import { buildServer } from './server.js';
import { musicUnavailable } from './errors.js';
import type { MusicBackend } from './routes/music.js';
import { AudioDownloadService } from './services/audio-download.js';

describe('music server assembly', () => {
  it('keeps health and playlist validation available with music disabled and reports all sources', async () => {
    const app = await buildServer({ logger: false, config: { musicEnabled: false, rateLimitEnabled: false } });
    try {
      expect((await app.inject('/api/health')).json()).toEqual({ status: 'ok' });
      const catalogue = await app.inject('/api/music/sources');
      expect(catalogue.statusCode).toBe(200);
      expect(catalogue.json().sources).toHaveLength(16);
      expect(catalogue.json().sources.every((source: { message?: string }) => source.message === '音源功能已关闭')).toBe(true);
      const invalidPlaylist = await app.inject({ method: 'POST', url: '/api/playlist/resolve', payload: {} });
      expect(invalidPlaylist.statusCode).toBe(400);
    } finally { await app.close(); }
  });

  it('wires injected resolve, one-use native attachment and shutdown cleanup', async () => {
    const audio = Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(1024)]);
    const target: MusicDownloadTarget = { platform: 'netease', songId: '123456', title: '测试歌曲', artists: ['测试'], album: '', duration: 120 };
    const resolve = vi.fn(async () => ({ url: 'https://upstream.test/private?key=secret', sourceId: 'src-01', requestedQuality: 'flac' as const }));
    const close = vi.fn();
    const music: MusicBackend = { listSources: async () => [], resolve, close };
    const downloads = new AudioDownloadService({ transport: async () => {
      const stream = Readable.from([audio]);
      return { statusCode: 200, headers: {}, stream, finalUrl: 'https://upstream.test/private', abort: () => { stream.destroy(); } };
    } });
    const app = await buildServer({ logger: false, music, downloads, config: { rateLimitEnabled: false, musicEnabled: true } });
    try {
      const response = await app.inject({ method: 'POST', url: '/api/music/resolve', payload: { target, preference: { sourceId: 'auto', quality: 'auto' } } });
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('upstream.test');
      const path = response.json().downloadPath as string;
      const attachment = await app.inject(path);
      expect(attachment.statusCode).toBe(200);
      expect(attachment.rawPayload).toEqual(audio);
      expect(attachment.headers['content-disposition']).toContain('attachment');
      expect((await app.inject(path)).statusCode).toBe(410);
      expect(resolve).toHaveBeenCalledWith(target, { sourceId: 'auto', quality: 'auto' }, { signal: expect.any(AbortSignal) });
    } finally { await app.close(); }
    expect(close).toHaveBeenCalledOnce();
  });

  it('allows cancellation preflight and keeps status polls outside the request budget', async () => {
    const target: MusicDownloadTarget = { platform: 'netease', songId: '123', title: '测试', artists: [], album: '', duration: 1 };
    const music: MusicBackend = { listSources: async () => [], resolve: async () => { throw musicUnavailable(); }, close() {} };
    const downloads = new AudioDownloadService({ transport: async () => {
      const stream = Readable.from([Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(64)])]);
      return { statusCode: 200, headers: {}, stream, finalUrl: 'https://upstream.test/audio', abort: () => stream.destroy() };
    } });
    const ticket = await downloads.issue(target, { url: 'https://upstream.test/audio', sourceId: 'src15', requestedQuality: 'flac' });
    const app = await buildServer({ logger: false, music, downloads,
      config: { rateLimitEnabled: true, rateLimitMax: 2, rateLimitWindowMs: 60000, musicEnabled: true } });
    try {
      const preflight = await app.inject({ method: 'OPTIONS', url: ticket.downloadPath,
        headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'DELETE' } });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers['access-control-allow-methods']).toContain('DELETE');
      for (let index = 0; index < 5; index += 1) {
        const status = await app.inject(`${ticket.downloadPath}/status`);
        expect(status.statusCode).toBe(200);
        expect(status.json()).toEqual({ state: 'pending', transferredBytes: 0 });
        expect(status.json().totalBytes).toBeUndefined();
      }
      expect((await app.inject({ method: 'DELETE', url: ticket.downloadPath })).statusCode).toBe(204);
      expect((await app.inject('/api/health')).statusCode).toBe(200);
      expect((await app.inject('/api/health')).statusCode).toBe(429);
      const finalStatus = await app.inject(`${ticket.downloadPath}/status`);
      expect(finalStatus.statusCode).toBe(200);
      expect(finalStatus.json().state).toBe('failed');
    } finally { await app.close(); }
  });

  it('cancels backend work when the HTTP client disconnects and releases resolve capacity', async () => {
    const signals: AbortSignal[] = [];
    let cancelled = 0;
    const music: MusicBackend = {
      listSources: async () => [], close: () => undefined,
      resolve: async (_target, _preference, options) => new Promise((_resolve, reject) => {
        const signal = options?.signal;
        if (!signal) { reject(new Error('missing request signal')); return; }
        signals.push(signal);
        signal.addEventListener('abort', () => { cancelled += 1; reject(musicUnavailable()); }, { once: true });
      }),
    };
    const app = await buildServer({ logger: false, music, config: { rateLimitEnabled: false } });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      for (let index = 0; index < 3; index += 1) {
        const controller = new AbortController();
        const response = fetch(`${address}/api/music/resolve`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ target: { platform: 'netease', songId: '123', title: '测试', artists: [], album: '', duration: 1 }, preference: { sourceId: 'auto', quality: 'auto' } }),
        });
        const rejected = expect(response).rejects.toThrow();
        await vi.waitFor(() => expect(signals).toHaveLength(index + 1));
        controller.abort();
        await rejected;
        await vi.waitFor(() => expect(cancelled).toBe(index + 1));
        expect(signals[index]?.aborted).toBe(true);
      }
      expect((await app.inject('/api/health')).statusCode).toBe(200);
    } finally { await app.close(); }
  });
});
