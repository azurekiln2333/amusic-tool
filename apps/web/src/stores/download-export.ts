import type { DownloadRecord } from './download';

const HEADERS = ['平台', '歌曲ID', '歌名', '歌手', '专辑', '类别', '状态', '偏好音质', '请求档位', '检测格式', '命中源', '创建时间', '更新时间'] as const;

/** RFC 4180 escaping plus spreadsheet formula protection for all external text. */
function cell(value: string): string {
  const safe = /^[\s\u0000-\u001f]*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) || safe !== safe.trim() ? `"${safe.replaceAll('"', '""')}"` : safe;
}
function timestamp(value: number): string {
  return Number.isFinite(value) && !Number.isNaN(new Date(value).getTime()) ? new Date(value).toISOString() : '';
}

/** Portable observations only: never export tokens, download URLs or raw errors. */
export function downloadRecordsCsv(records: readonly DownloadRecord[]): string {
  const rows: string[][] = [Array.from(HEADERS)];
  for (const record of records) {
    const outcome = record.outcome ?? record.result;
    rows.push([
      record.target.platform,
      record.target.songId,
      record.target.title,
      record.target.artists.join(' / '),
      record.target.album,
      record.kind,
      record.status,
      record.kind === 'audio' ? record.preference.quality : '',
      record.kind === 'audio' ? outcome?.requestedQuality ?? '' : '',
      outcome?.detectedFormat ?? '',
      outcome?.sourceId ?? '',
      timestamp(record.createdAt),
      timestamp(record.updatedAt),
    ]);
  }
  return `\uFEFF${rows.map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
}
