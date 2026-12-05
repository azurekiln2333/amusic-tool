export type {
  CompareBucket,
  CompareExportFormat,
  CompareExportScope,
  CompareResult,
  MatchedPair,
  MatchMode,
  Platform,
  Playlist,
  Song,
  SongMetadata,
} from './types.js';

export {
  KEY_SEPARATOR,
  STRICT_DURATION_TOLERANCE_SECONDS,
  makeKey,
  normalizeArtist,
  normalizeArtists,
  normalizeTitle,
} from './normalize.js';

export { compare } from './matcher.js';

// 音频下载契约（音源任务）：类型 + 运行期常量/纯函数
export type {
  MusicDownloadConcurrency,
  MusicParseConcurrency,
  AudioQuality,
  AudioQualityPreference,
  DownloadSide,
  MusicDownloadPreference,
  MusicDownloadKind,
  MusicDownloadTarget,
  MusicDownloadTransferStatus,
  MusicResolveRequest,
  MusicResolveResult,
  MusicSourceInfo,
  MusicSourceListResponse,
  MusicSourceMetadata,
  MusicSourceStatus,
} from './download.js';

export {
  MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS,
  DEFAULT_MUSIC_DOWNLOAD_CONCURRENCY,
  MAX_MUSIC_DOWNLOAD_CONCURRENCY,
  MUSIC_PARSE_CONCURRENCY_OPTIONS,
  DEFAULT_MUSIC_PARSE_CONCURRENCY,
  MAX_MUSIC_PARSE_CONCURRENCY,
  AUDIO_QUALITY_FALLBACK_ORDER,
  AUDIO_QUALITY_LABELS,
  MUSIC_SOURCE_STATUS_LABELS,
  MUSIC_DOWNLOAD_KIND_LABELS,
  isAudioQuality,
  isMusicDownloadKind,
  makeDownloadIdentityKey,
  makeDownloadRecordKey,
  makeDownloadTarget,
} from './download.js';
