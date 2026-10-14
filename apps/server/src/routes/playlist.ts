import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { Playlist } from '@music-tool/shared';

import { getAdapterByPlatform, resolveAdapter } from '../adapters/registry.js';
import type { FetchProgress } from '../adapters/types.js';
import { badRequest } from '../errors.js';
import {
  buildContentDisposition,
  playlistToCsv,
  playlistToXlsx,
} from '../services/exporter.js';
import type { PlaylistService } from '../services/playlist.js';

/**
 * 歌单路由（design.md 6）。
 *
 * - `POST /api/playlist/resolve`            链接 → 平台 + ID
 * - `GET  /api/playlist/:platform/:id`      抓取全量歌单（JSON）
 * - `GET  /api/playlist/:platform/:id/stream`  SSE 进度流
 * - `GET  /api/playlist/:platform/:id/export?format=csv|xlsx`
 */

interface ResolveBody {
  url?: unknown;
}

interface PlatformIdParams {
  platform?: string;
  id?: string;
}

interface ExportQuery {
  format?: string;
}

interface StreamQuery {
  /** 预留：当前固定走缓存 + 抓取，保留字段便于以后强制刷新 */
  refresh?: string;
}

/** 校验并取出 platform 参数 */
function parsePlatform(params: PlatformIdParams): string {
  const platform = params.platform;
  if (typeof platform !== 'string' || platform.length === 0) {
    throw badRequest('缺少平台参数');
  }
  return platform;
}

/** 校验并取出 id 参数（路由层保证是字符串，但仍做运行时校验以防畸形 URL） */
function parseId(params: PlatformIdParams): string {
  const id = params.id;
  if (typeof id !== 'string' || id.length === 0) {
    throw badRequest('缺少歌单 ID');
  }
  return id;
}

/** 从查询串解析导出格式，默认 csv */
function parseFormat(query: ExportQuery): 'csv' | 'xlsx' {
  const format = query.format;
  if (format === undefined || format === 'csv') {
    return 'csv';
  }
  if (format === 'xlsx') {
    return 'xlsx';
  }
  throw badRequest(`不支持的导出格式「${String(format)}」，仅支持 csv 或 xlsx`);
}

/** 依据歌单元信息生成导出文件名（sanitize 掉路径分隔符等非法字符） */
function buildFilename(playlist: Playlist, extension: string): string {
  const safeName = playlist.name.replace(/[\\/:*?"<>|\r\n]/g, '_').trim() || 'playlist';
  return `${safeName}-${playlist.platform}-${playlist.id}.${extension}`;
}

/** 把 SSE 事件按协议格式写入 reply 原始流 */
function writeSseEvent(
  raw: NodeJS.WritableStream,
  event: 'progress' | 'done' | 'error',
  data: unknown,
): void {
  raw.write(`event: ${event}\n`);
  // SSE 的 data 不能含裸换行，JSON.stringify 天然满足
  raw.write(`data: ${JSON.stringify(data)}\n\n`);
}

export interface PlaylistRoutesDeps {
  service: PlaylistService;
}

export async function registerPlaylistRoutes(
  app: FastifyInstance,
  deps: PlaylistRoutesDeps,
): Promise<void> {
  const { service } = deps;

  /** 解析链接 / 裸 ID 为平台 + 规范化 ID */
  app.post(
    '/api/playlist/resolve',
    async (request: FastifyRequest<{ Body: ResolveBody }>, reply: FastifyReply) => {
      const body = request.body;
      const url = body?.url;
      if (typeof url !== 'string' || url.trim().length === 0) {
        throw badRequest('请提供歌单链接或歌单 ID（字段名 url）');
      }

      const adapter = resolveAdapter(url);
      const id = await adapter.resolveId(url);
      return reply.send({ platform: adapter.platform, id });
    },
  );

  /** 抓取全量歌单（非流式，命中缓存直接返回） */
  app.get(
    '/api/playlist/:platform/:id',
    async (request: FastifyRequest<{ Params: PlatformIdParams }>, reply: FastifyReply) => {
      const platform = getAdapterByPlatform(parsePlatform(request.params)).platform;
      const id = parseId(request.params);
      const playlist = await service.get(platform, id);
      return reply.send(playlist);
    },
  );

  /**
   * SSE 进度流（design.md 6）。
   *
   * 事件序列：若干 `progress` → 一个 `done`；出错则一个 `error` 后结束。
   * 抓取 4000+ 首时前端靠这个展示真实进度（AC10）。
   */
  app.get(
    '/api/playlist/:platform/:id/stream',
    async (
      request: FastifyRequest<{ Params: PlatformIdParams; Querystring: StreamQuery }>,
      reply: FastifyReply,
    ) => {
      const platform = getAdapterByPlatform(parsePlatform(request.params)).platform;
      const id = parseId(request.params);

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        // 关闭 nginx 等反代的缓冲，否则进度会被攒到最后一次性吐出
        'X-Accel-Buffering': 'no',
      });

      let closed = false;
      const onClose = (): void => {
        closed = true;
      };
      request.raw.on('close', onClose);

      const onProgress = (progress: FetchProgress): void => {
        if (!closed) {
          writeSseEvent(reply.raw, 'progress', progress);
        }
      };

      try {
        const playlist = await service.get(platform, id, onProgress);
        if (!closed) {
          writeSseEvent(reply.raw, 'done', playlist);
        }
      } catch (error) {
        if (!closed) {
          // SSE 已经 200 开始了，无法再改状态码：错误通过 error 事件传递
          const normalized =
            typeof error === 'object' && error !== null && 'code' in error && 'message' in error
              ? {
                  code: String((error as { code: unknown }).code),
                  message: String((error as { message: unknown }).message),
                }
              : { code: 'INTERNAL_ERROR', message: '服务器内部错误，请稍后重试' };
          writeSseEvent(reply.raw, 'error', normalized);
        }
      } finally {
        request.raw.off('close', onClose);
        if (!closed) {
          reply.raw.end();
        }
      }

      // 已经手工接管响应流，告知 Fastify 不要再发送
      return reply;
    },
  );

  /** 导出单歌单（CSV 带 BOM / XLSX） */
  app.get(
    '/api/playlist/:platform/:id/export',
    async (
      request: FastifyRequest<{ Params: PlatformIdParams; Querystring: ExportQuery }>,
      reply: FastifyReply,
    ) => {
      const platform = getAdapterByPlatform(parsePlatform(request.params)).platform;
      const id = parseId(request.params);
      const format = parseFormat(request.query);

      const playlist = await service.get(platform, id);
      const filename = buildFilename(playlist, format);
      const disposition = buildContentDisposition(filename);

      if (format === 'csv') {
        // CSV 是文本：显式声明 charset=utf-8，与 BOM 一起保证 Excel 不乱码
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', disposition)
          .send(playlistToCsv(playlist));
      }

      const buffer = await playlistToXlsx(playlist);
      return reply
        .header(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        .header('Content-Disposition', disposition)
        .send(buffer);
    },
  );
}
