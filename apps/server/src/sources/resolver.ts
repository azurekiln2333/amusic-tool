import type {
  AudioQuality,
  AudioQualityPreference,
  MusicDownloadPreference,
  MusicDownloadTarget,
  Platform,
} from '@music-tool/shared';
import { AUDIO_QUALITY_FALLBACK_ORDER } from '@music-tool/shared';

import { musicUnavailable } from '../errors.js';

import type { MusicLimits } from './limits.js';
import { outboundStream, readBounded } from './outbound.js';
import type { SourceRecord } from './registry.js';
import { PLATFORM_TO_LX, REQUIRED_ACTION } from './types.js';

/** 解析阶段实际格式探测（主会话可注入自己的实现） */
export type AudioInspect = (input: {
  url: string;
  headers?: Record<string, string>;
  maxBytes?: number;
  signal?: AbortSignal;
  expectedDuration?: number;
}) => Promise<{ format: string | null }>;

/** 解析成功后交给传输层的候选 */
export interface ResolvedSourceCandidate {
  url: string;
  headers?: Record<string, string>;
  sourceId: string;
  requestedQuality: AudioQuality;
  /** 解析阶段探测到的格式；null 表示无法确认 */
  detectedFormat: string | null;
}

/** 无损容器集合（用于“不接受 MP3 当无损”） */
const LOSSLESS_FORMATS = new Set(['flac', 'wav']);

/** 由 magic bytes 判断格式 */
export function detectFormatFromBytes(prefix: Buffer): string | null {
  if (prefix.byteLength >= 4) {
    const magic = prefix.subarray(0, 4).toString('latin1');
    if (magic === 'fLaC') return 'flac';
    if (magic === 'OggS') return 'ogg';
    if (magic === 'RIFF' && prefix.byteLength >= 12) {
      const wave = prefix.subarray(8, 12).toString('latin1');
      if (wave === 'WAVE') return 'wav';
    }
    if (magic.startsWith('ID3')) return 'mp3';
    if (prefix.subarray(4, 8).toString('latin1') === 'ftyp') return 'm4a';
  }
  if (prefix.byteLength >= 2) {
    const b0 = prefix[0] ?? 0;
    const b1 = prefix[1] ?? 0;
    if (b0 === 0xff && (b1 & 0xe0) === 0xe0) {
      // MPEG 音频帧同步；ADTS AAC 也是 0xFFF
      return (b1 & 0xf6) === 0xf0 ? 'aac' : 'mp3';
    }
  }
  return null;
}

/** 默认 inspect：有界前缀探测（Range 优先，否则有界 GET 后取消） */
export function createDefaultInspect(limits: MusicLimits): AudioInspect {
  return async ({ url, headers, maxBytes, signal }) => {
    const bytes = maxBytes ?? limits.inspectPrefixBytes;
    const mergedHeaders: Record<string, string> = { ...(headers ?? {}), Range: `bytes=0-${String(bytes - 1)}` };
    let response;
    try {
      response = await outboundStream({
        url,
        headers: mergedHeaders,
        timeoutMs: limits.guestHttpTimeoutMs,
        maxRedirects: limits.guestHttpMaxRedirects,
        signal,
        addressPolicy: 'public',
      });
    } catch {
      throw musicUnavailable('音频探测请求失败');
    }
    try {
      if (response.statusCode !== 200 && response.statusCode !== 206) throw musicUnavailable('音频探测状态异常');
      const prefix = await readBounded(response.stream, bytes, signal);
      const format = detectFormatFromBytes(prefix);
      if (format === null) throw musicUnavailable('未检测到有效音频');
      return { format };
    } finally {
      response.abort();
    }
  };
}

/** 构造交给 LX 的解析载荷（musicInfo 键名严格按已核实字段） */
export function buildResolvePayload(
  target: MusicDownloadTarget,
  quality: AudioQuality,
  wireQuality: string = quality,
): { source: string; action: string; info: { type: string; musicInfo: Record<string, unknown>; quality: AudioQuality } } {
  const lxCode = PLATFORM_TO_LX[target.platform];
  const metadata = target.metadata ?? {};
  const meta: Record<string, unknown> = { ...metadata, albumName: target.album };

  const musicInfo: Record<string, unknown> = {
    id: target.songId,
    songmid: target.songId,
    mid: target.songId,
    name: target.title,
    singer: target.artists.join('/'),
    source: lxCode,
    album: target.album,
    albumName: target.album,
    interval: String(target.duration),
    meta,
  };

  // 数字 songId 仅在已核实（metadata.songid）时提供；绝不拿 songmid 冒充
  const numericSongId = metadata['songid'];
  const isNumeric =
    (typeof numericSongId === 'number' && Number.isFinite(numericSongId)) ||
    (typeof numericSongId === 'string' && /^\d+$/.test(numericSongId));
  if (isNumeric) {
    musicInfo['songId'] = numericSongId;
    meta['songId'] = numericSongId;
  }

  // strMediaMid 仅在已核实时提供（与 songmid 不是同一个值）
  const strMediaMid = metadata['strMediaMid'];
  if (typeof strMediaMid === 'string' && strMediaMid !== '' && strMediaMid !== target.songId) {
    musicInfo['strMediaMid'] = strMediaMid;
    musicInfo['mediaMid'] = strMediaMid;
  }

  return {
    source: lxCode,
    action: REQUIRED_ACTION,
    info: { type: wireQuality, musicInfo, quality },
  };
}

export type ResolveOnce = (
  record: SourceRecord,
  payload: unknown,
  quality: AudioQuality,
  options?: {signal: AbortSignal; deadline: number; onAttempt?:()=>void},
) => Promise<{ ok: boolean; result?: unknown; error?: string }>;

export class SuccessfulSourcePreference {
  private readonly ids = new Map<string, string>();
  get(platform: Platform, quality: AudioQuality): string | undefined {
    return this.ids.get(`${platform}:${quality}`);
  }
  success(platform: Platform, quality: AudioQuality, id: string): void {
    this.ids.set(`${platform}:${quality}`, id); // Fixed 2 platforms × 4 qualities: at most eight IDs.
  }
  failure(platform: Platform, quality: AudioQuality, id: string): void {
    const key = `${platform}:${quality}`;
    if (this.ids.get(key) === id) this.ids.delete(key);
  }
}

export class AutomaticSourceHealth {
  private readonly entries = new Map<string, { count: number; until: number; lastSong: string }>();
  private key(platform: Platform, quality: AudioQuality, id: string): string { return `${platform}:${quality}:${id}`; }
  cooling(platform: Platform, quality: AudioQuality, id: string, now: number): boolean {
    return (this.entries.get(this.key(platform,quality,id))?.until ?? 0) > now;
  }
  success(platform: Platform, quality: AudioQuality, id: string): void { this.entries.delete(this.key(platform,quality,id)); }
  failure(platform: Platform, quality: AudioQuality, id: string, songId: string, now: number): void {
    // Only fixed manifest source IDs may occupy health memory (2×4×16 keys maximum).
    if (!/^src-(?:0[1-9]|1[0-5]|exclusive-v6)$/.test(id)) return;
    const key=this.key(platform,quality,id), old=this.entries.get(key);
    if(old?.lastSong===songId)return;
    const count=(old?.count??0)+1;
    this.entries.set(key,{count:Math.min(2,count),until:count>=2?now+30000:0,lastSong:songId});
  }
}

export interface ResolverDeps {
  health?: AutomaticSourceHealth;
  automaticCandidateBudgetMs?: number;
  sourcePreference?: SuccessfulSourcePreference;
  records: readonly SourceRecord[];
  resolveOnce: ResolveOnce;
  inspect: AudioInspect;
  limits: MusicLimits;
  now: () => number;
  log?: (message: string) => void;
  signal?: AbortSignal;
  deadline?: number;
}

/** 从 guest 返回值中抽取 http(s) URL */
export function extractUrl(result: unknown): string | null {
  if (typeof result === 'string' && /^https?:\/\//i.test(result)) {
    return result;
  }
  if (typeof result !== 'object' || result === null) {
    return null;
  }
  const record = result as Record<string, unknown>;
  const url = record['url'];
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    return url;
  }
  // 部分源把 URL 放在 data 字段（data 为字符串且是 http）
  const data = record['data'];
  if (typeof data === 'string' && /^https?:\/\//i.test(data)) {
    return data;
  }
  return null;
}

function platformCapability(record: SourceRecord, platform: Platform) {
  return record.result.capabilities[platform];
}

/** 该源是否可用于该平台该档位的自动候选 */
export function isEligible(record: SourceRecord, platform: Platform, quality: AudioQuality): boolean {
  if (record.result.state !== 'ready') {
    return false;
  }
  const capability = platformCapability(record, platform);
  if (capability === undefined) {
    return false;
  }
  if (!capability.actions.includes(REQUIRED_ACTION)) {
    return false;
  }
  return capability.qualities.includes(quality);
}

/** 音质阶梯：手动档位允许向下降级 */
function ladderFor(preference: AudioQualityPreference): readonly AudioQuality[] {
  if (preference === 'auto') {
    return AUDIO_QUALITY_FALLBACK_ORDER;
  }
  const start = AUDIO_QUALITY_FALLBACK_ORDER.indexOf(preference);
  return start < 0 ? AUDIO_QUALITY_FALLBACK_ORDER : AUDIO_QUALITY_FALLBACK_ORDER.slice(start);
}

/**
 * 质量优先、同平台精确曲目的解析。
 *
 * 顺序：同一档位遍历所有合格源 → 全失败后降一档。
 * 无损档位若探测到明显有损格式（mp3/m4a/aac/ogg），该候选**不算成功**，继续尝试。
 */
export async function resolveCandidate(
  target: MusicDownloadTarget,
  preference: MusicDownloadPreference,
  deps: ResolverDeps,
): Promise<ResolvedSourceCandidate> {
  const deadline = deps.deadline ?? deps.now() + deps.limits.totalResolveBudgetMs;
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  deps.signal?.addEventListener('abort', abort, { once: true });
  if (deps.signal?.aborted) controller.abort();
  const timer = setTimeout(abort, Math.max(0, deadline - deps.now()));
  try {
  const platform = target.platform;
  const manual = preference.sourceId !== 'auto' ? preference.sourceId : null;
  const ladder = ladderFor(preference.quality);
  const failures: string[] = [];
  let attempts = 0;

  for (const [tierIndex, quality] of ladder.entries()) {
    if (controller.signal.aborted) throw musicUnavailable('解析已取消或总预算耗尽');
    const tiersRemaining = ladder.length-tierIndex;
    const quota = Math.max(1, Math.floor((deps.limits.maxCandidates-attempts)/tiersRemaining));
    const tierDeadline = Math.min(deadline, deps.now()+Math.max(1,Math.floor((deadline-deps.now())/tiersRemaining)));
    const tier = new AbortController();
    const cancelTier = (): void => tier.abort();
    controller.signal.addEventListener('abort',cancelTier,{once:true});
    const tierTimer = setTimeout(cancelTier,Math.max(0,tierDeadline-deps.now()));
    let tierAttempts=0;
    try {
    let candidates: SourceRecord[];
    if (manual !== null) {
      const record = deps.records.find((r) => r.manifest.id === manual);
      candidates = record === undefined ? [] : [record];
      if (record !== undefined && !isEligible(record, platform, quality)) {
        const capability = platformCapability(record, platform);
        const reason =
          record.result.state !== 'ready'
            ? `状态为 ${record.result.state}`
            : capability === undefined
              ? '未声明该平台'
              : !capability.actions.includes(REQUIRED_ACTION)
                ? '缺少 musicUrl 能力'
                : `未声明音质 ${quality}`;
        failures.push(`${record.manifest.id}: ${reason}`);
        continue;
      }
    } else {
      candidates = deps.records.filter((record) => isEligible(record, platform, quality));
      const available=candidates.filter(record=>!deps.health?.cooling(platform,quality,record.manifest.id,deps.now()));
      // Keep one bounded recovery probe when every eligible source is cooling.
      candidates=available.length?available:candidates.slice(0,1);
    }

    const preferredId = manual === null ? deps.sourcePreference?.get(platform, quality) : undefined;
    const preferred = preferredId ? candidates.find(r => r.manifest.id === preferredId) : undefined;
    if (preferredId && !preferred) deps.sourcePreference?.failure(platform, quality, preferredId);

    // Preserve exactly the ordinary no-history sample. A failed preference must
    // never displace a working same-tier fallback, especially with quota=1.
    const ordinary = candidates.length > quota
      ? Array.from({ length: quota }, (_, i) => candidates[quota === 1 ? candidates.length - 1 : Math.round(i * (candidates.length - 1) / (quota - 1))]!).filter(Boolean)
      : candidates;
    const reserveForLowerTiers = tiersRemaining - 1;
    const spare = deps.limits.maxCandidates - attempts - ordinary.length - reserveForLowerTiers;
    if (preferred && ordinary.includes(preferred)) {
      candidates = [preferred, ...ordinary.filter(r => r !== preferred)];
    } else if (preferred && spare > 0) {
      candidates = [preferred, ...ordinary];
    } else {
      candidates = ordinary;
    }
    const tierAttemptLimit = candidates.length;
    for (const record of candidates) {
      if (tierAttempts >= tierAttemptLimit || tier.signal.aborted || deps.now() >= tierDeadline) break;
      if (controller.signal.aborted || deps.now() >= deadline) throw musicUnavailable('解析已取消或总预算耗尽');
      if (attempts >= deps.limits.maxCandidates) {
        failures.push('候选数达到上限');
        break;
      }
      if (deps.now() >= deadline) {
        failures.push('解析预算耗尽');
        break;
      }
      attempts += 1;
      tierAttempts += 1;

      const candidate = new AbortController();
      const candidateDeadline = manual===null ? Math.min(tierDeadline,deps.now()+(deps.automaticCandidateBudgetMs??5000)) : tierDeadline;
      const cancelCandidate=():void=>candidate.abort();
      tier.signal.addEventListener('abort',cancelCandidate,{once:true});
      const candidateTimer=setTimeout(cancelCandidate,Math.max(0,candidateDeadline-deps.now()));
      let attempted=false;
      try {
      const payload = buildResolvePayload(target, quality, record.result.capabilities[platform]?.wireQualities?.[quality] ?? quality);
      const failed = (): void => {
        if (manual === null) {
          deps.sourcePreference?.failure(platform, quality, record.manifest.id);
          if(attempted && !controller.signal.aborted && !tier.signal.aborted && deps.now()<deadline && deps.now()<tierDeadline)
            deps.health?.failure(platform,quality,record.manifest.id,target.songId,deps.now());
        }
      };
      let outcome;
      try {
        outcome = await abortable(deps.resolveOnce(record, payload, quality, {signal:candidate.signal,deadline:candidateDeadline, onAttempt:()=>{attempted=true;}}), candidate.signal);
        if(outcome.ok)attempted=true;
      } catch {
        if (controller.signal.aborted) throw musicUnavailable('解析已取消或总预算耗尽');
        failed();
        if (tier.signal.aborted) break;
        continue;
      }
      // Timers cannot run while injected/native synchronous work blocks the event loop.
      // Re-check the absolute clocks after every await before accepting its result.
      if (controller.signal.aborted || deps.now() >= deadline) {
        controller.abort();
        throw musicUnavailable('解析总预算耗尽');
      }
      if (tier.signal.aborted || deps.now() >= tierDeadline) {
        tier.abort();
        break;
      }
      if(candidate.signal.aborted || deps.now()>=candidateDeadline){candidate.abort();failed();continue;}
      if (!outcome.ok) {
        failed();
        failures.push(`${record.manifest.id}/${quality}: ${outcome.error ?? '解析失败'}`);
        continue;
      }
      const url = extractUrl(outcome.result);
      if (url === null) {
        failed();
        failures.push(`${record.manifest.id}/${quality}: 未返回可下载地址`);
        continue;
      }

      // 解析阶段格式探测：无损档位拒绝明显有损格式
      let detectedFormat: string | null = null;
      try {
        const inspected = await abortable(deps.inspect({ url, maxBytes: deps.limits.inspectPrefixBytes, signal: candidate.signal, expectedDuration: target.duration }), candidate.signal);
        if(candidate.signal.aborted || deps.now()>=candidateDeadline){candidate.abort();failed();continue;}
        detectedFormat = inspected.format;
        if (controller.signal.aborted || deps.now() >= deadline) {
          controller.abort();
          throw musicUnavailable('解析总预算耗尽');
        }
        if (tier.signal.aborted || deps.now() >= tierDeadline) {
          tier.abort();
          break;
        }
      } catch {
        if (controller.signal.aborted) throw musicUnavailable('解析已取消或总预算耗尽');
        failed();
        failures.push(`${record.manifest.id}/${quality}: 音频探测失败`);
        continue;
      }
      if (detectedFormat === null) {
        failed();
        failures.push(`${record.manifest.id}/${quality}: 无法确认有效音频`);
        continue;
      }

      const losslessTier = quality === 'flac24bit' || quality === 'flac';
      if (losslessTier && detectedFormat !== null && !LOSSLESS_FORMATS.has(detectedFormat)) {
        failed();
        failures.push(
          `${record.manifest.id}/${quality}: 实际格式为 ${detectedFormat}，不计为无损`,
        );
        deps.log?.(
          `[resolver] ${record.manifest.id} 请求 ${quality} 实际返回 ${detectedFormat}，继续其他候选`,
        );
        continue;
      }

      if (manual === null) {
        deps.sourcePreference?.success(platform, quality, record.manifest.id);
        deps.health?.success(platform,quality,record.manifest.id);
      }
      return {
        url,
        sourceId: record.manifest.id,
        requestedQuality: quality,
        detectedFormat,
      };
      } finally {
        clearTimeout(candidateTimer);
        tier.signal.removeEventListener('abort',cancelCandidate);
      }
    }
    } finally {
      clearTimeout(tierTimer);
      controller.signal.removeEventListener('abort',cancelTier);
    }
  }

  const summary = failures.slice(0, 6).join('；');
  throw musicUnavailable(
    summary === '' ? `没有可用于 ${platform} 的音源` : `所有候选均失败（${summary}）`,
  );
  } finally {
    clearTimeout(timer);
    deps.signal?.removeEventListener('abort', abort);
  }
}

/** Abort race also handles transports/fixtures that fail to settle voluntarily. */
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(musicUnavailable('解析已取消或总预算耗尽'));
    if (signal.aborted) { void work.catch(() => undefined); abort(); return; }
    signal.addEventListener('abort', abort, {once:true});
    work.then(resolve,reject).finally(() => signal.removeEventListener('abort',abort));
  });
}
