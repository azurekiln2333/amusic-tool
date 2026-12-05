import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { compare } from '@music-tool/shared';
import type { CompareExportScope, CompareResult, MatchMode, Playlist } from '@music-tool/shared';

import { getAdapterByPlatform } from '../adapters/registry.js';
import { badRequest } from '../errors.js';
import {
  buildContentDisposition,
  compareToCsv,
  compareToXlsx,
} from '../services/exporter.js';
import type { PlaylistService } from '../services/playlist.js';

/**
 * 比对路由（design.md 6）。
 *
 * - `POST /api/compare`                  比对两张歌单
 * - `POST /api/compare/export?format=`   导出比对结果（带「状态」列）
 *
 * 匹配算法**必须**来自 `@music-tool/shared` 的 `compare()`：
 * 前后端共用同一份实现，避免「前端本地重算」与「后端结果」发生漂移。
 */

interface PlaylistRef {
  platform?: unknown;
  id?: unknown;
}

interface CompareBody {
  a?: PlaylistRef;
  b?: PlaylistRef;
  mode?: unknown;
  /** 表单提交时的 JSON 字符串载体（见 parseCompareBody） */
  payload?: unknown;
}

const MATCH_MODES: readonly MatchMode[] = ['strict', 'standard', 'loose'];

/**
 * 解析比对请求体，兼容两种提交方式。
 *
 * 为什么需要兼容表单：导出走浏览器原生下载（`<form method="POST" target="_blank">`），
 * 这样能拿到后端设置的文件名并流式落盘，避免把 1.2MB 结果读进 JS 内存。
 * 表单只能发 urlencoded，无法直接传嵌套 JSON，因此约定用 `payload` 字段承载 JSON 字符串。
 *
 * - JSON 请求（`POST /api/compare`）：直接读 `{a,b,mode}`
 * - 表单请求（`POST /api/compare/export`）：读 `payload` 并反序列化
 */
function parseCompareBody(raw: unknown): CompareBody {
  if (raw === null || typeof raw !== 'object') {
    throw badRequest('请求体格式不正确，需为 JSON 对象');
  }

  const body = raw as CompareBody;
  if (body.payload === undefined) {
    return body;
  }

  if (typeof body.payload !== 'string') {
    throw badRequest('payload 字段需为 JSON 字符串');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body.payload);
  } catch {
    throw badRequest('payload 不是合法的 JSON 字符串');
  }

  if (parsed === null || typeof parsed !== 'object') {
    throw badRequest('payload 解析后需为对象');
  }

  return parsed as CompareBody;
}

/** 校验匹配模式，默认 standard */
function parseMode(raw: unknown): MatchMode {
  if (raw === undefined || raw === null) {
    return 'standard';
  }
  if (typeof raw !== 'string' || !MATCH_MODES.includes(raw as MatchMode)) {
    throw badRequest(`不支持的匹配模式「${String(raw)}」，仅支持 strict / standard / loose`);
  }
  return raw as MatchMode;
}

/** 校验单个歌单引用 */
function parseRef(input: PlaylistRef | undefined, label: string): { platform: 'qq' | 'netease'; id: string } {
  if (input === undefined || input === null || typeof input !== 'object') {
    throw badRequest(`缺少歌单 ${label}，请提供 { platform, id }`);
  }
  const { platform, id } = input;
  if (typeof platform !== 'string' || platform.length === 0) {
    throw badRequest(`歌单 ${label} 缺少 platform 字段`);
  }
  if (typeof id !== 'string' || id.length === 0) {
    throw badRequest(`歌单 ${label} 缺少 id 字段`);
  }
  // getAdapterByPlatform 会在平台非法时抛 BAD_REQUEST
  const adapter = getAdapterByPlatform(platform);
  return { platform: adapter.platform, id };
}

/** 从查询串解析导出格式 */
function parseFormat(query: { format?: string }): 'csv' | 'xlsx' {
  const format = query.format;
  if (format === undefined || format === 'csv') {
    return 'csv';
  }
  if (format === 'xlsx') {
    return 'xlsx';
  }
  throw badRequest(`不支持的导出格式「${String(format)}」，仅支持 csv 或 xlsx`);
}

/** 支持的导出范围（与 @music-tool/shared 的 CompareExportScope 对齐） */
const EXPORT_SCOPES: readonly CompareExportScope[] = ['all', 'both', 'onlyA', 'onlyB'];

/**
 * 从查询串解析导出范围，默认 all（向后兼容旧的「只传 format」URL）。
 *
 * 只把 `undefined` 当成 all；空串 `''` 视为非法并返回 400 ——
 * 避免前端拼串 bug 被静默回退成全部导出。
 * 调用点必须在 runCompare() 之前执行，保证非法范围不触发任何抓取。
 */
function parseScope(query: { scope?: string }): CompareExportScope {
  const scope = query.scope;
  if (scope === undefined) {
    return 'all';
  }
  if (!EXPORT_SCOPES.includes(scope as CompareExportScope)) {
    throw badRequest(`不支持的导出范围「${String(scope)}」，仅支持 all / both / onlyA / onlyB`);
  }
  return scope as CompareExportScope;
}

/** 范围 → 文件名后缀；all 保持历史无后缀形式 */
const SCOPE_FILENAME_SUFFIX: Record<CompareExportScope, string> = {
  all: '',
  both: '-交集',
  onlyA: '-仅A',
  onlyB: '-仅B',
};

/** 构造比对导出的文件名（scope 非 all 时追加可辨认的分组后缀） */
function buildCompareFilename(
  a: Playlist,
  b: Playlist,
  extension: string,
  scope: CompareExportScope,
): string {
  const sanitize = (name: string): string =>
    name.replace(/[\\/:*?"<>|\r\n]/g, '_').trim() || 'playlist';
  return `比对-${sanitize(a.name)}-vs-${sanitize(b.name)}${SCOPE_FILENAME_SUFFIX[scope]}.${extension}`;
}

export interface CompareRoutesDeps {
  service: PlaylistService;
}

/** 解析请求体里的两个歌单引用（两条路由共用） */
function parseRefs(body: CompareBody | undefined): {
  a: { platform: 'qq' | 'netease'; id: string };
  b: { platform: 'qq' | 'netease'; id: string };
  mode: MatchMode;
} {
  const a = parseRef(body?.a, 'A');
  const b = parseRef(body?.b, 'B');
  const mode = parseMode(body?.mode);
  return { a, b, mode };
}

/** 执行比对：依赖缓存取两张歌单，再调 shared 的 compare */
async function runCompare(
  service: PlaylistService,
  refs: ReturnType<typeof parseRefs>,
): Promise<{ result: CompareResult; a: Playlist; b: Playlist }> {
  const [playlistA, playlistB] = await Promise.all([
    service.get(refs.a.platform, refs.a.id),
    service.get(refs.b.platform, refs.b.id),
  ]);
  const result = compare(playlistA, playlistB, refs.mode);
  return { result, a: playlistA, b: playlistB };
}

export async function registerCompareRoutes(
  app: FastifyInstance,
  deps: CompareRoutesDeps,
): Promise<void> {
  const { service } = deps;

  app.post(
    '/api/compare',
    async (request: FastifyRequest<{ Body: CompareBody }>, reply: FastifyReply) => {
      const refs = parseRefs(parseCompareBody(request.body));
      const { result } = await runCompare(service, refs);
      return reply.send(result);
    },
  );

  /** 导出比对结果（额外带「状态」列，R2.4；scope 选择分组） */
  app.post(
    '/api/compare/export',
    async (
      request: FastifyRequest<{
        Body: CompareBody;
        Querystring: { format?: string; scope?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const refs = parseRefs(parseCompareBody(request.body));
      // format / scope 校验必须在抓取之前：非法参数不触发任何歌单服务调用
      const format = parseFormat(request.query);
      const scope = parseScope(request.query);
      const { result, a, b } = await runCompare(service, refs);

      const filename = buildCompareFilename(a, b, format, scope);
      const disposition = buildContentDisposition(filename);

      if (format === 'csv') {
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', disposition)
          .send(compareToCsv(result, scope));
      }

      const buffer = await compareToXlsx(result, scope);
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
