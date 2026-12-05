<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { AUDIO_QUALITY_LABELS, MUSIC_DOWNLOAD_KIND_LABELS, MUSIC_PARSE_CONCURRENCY_OPTIONS, MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS, MUSIC_SOURCE_STATUS_LABELS, isAudioQuality } from '@music-tool/shared';
import type { AudioQualityPreference } from '@music-tool/shared';
import UiButton from './UiButton.vue';
import UiCard from './UiCard.vue';
import { useDownloadStore, MAX_AUTO_DOWNLOAD_RETRIES } from '@/stores/download';
import { MAX_DOWNLOAD_LIST_BYTES } from '@/stores/download-list';
import { downloadRecordsCsv } from '@/stores/download-export';
import type { DownloadRecord, DownloadRecordStatus } from '@/stores/download';
import { useVirtualWindow } from '@/composables/useVirtualWindow';

const store = useDownloadStore();
const clock = ref(Date.now());
const mounted = ref(false);
let retryClock: ReturnType<typeof setInterval> | undefined;
const waitingRetry = computed(() => store.records.some(record => record.status === 'queued' && record.nextRetryAt !== null));
const hasReadyLinks = computed(() => store.records.some(record => record.status === 'ready' && record.result !== null));
const detailKey = ref<string | null>(null);
const detailRecord = computed(() => store.records.find(record => record.key === detailKey.value) ?? null);
const linkFeedback = ref('');
function stopRetryClock(): void {
  if (retryClock !== undefined) { clearInterval(retryClock); retryClock = undefined; }
}
watch([mounted, waitingRetry, hasReadyLinks, () => store.paused], ([isMounted, waiting, ready, paused]) => {
  stopRetryClock();
  clock.value = Date.now();
  if (isMounted && ((waiting && !paused) || ready)) retryClock = setInterval(() => { clock.value = Date.now(); }, 500);
}, { immediate: true });
onBeforeUnmount(stopRetryClock);
function retryLabel(record: DownloadRecord): string {
  if (record.status === 'queued' && record.nextRetryAt !== null) {
    const count = `自动重试 ${record.retryCount}/${MAX_AUTO_DOWNLOAD_RETRIES}`;
    if (store.paused) return `${count}等待中，队列已暂停；继续后重试`;
    const seconds = Math.max(0, Math.ceil((record.nextRetryAt - clock.value) / 1000));
    return seconds > 0 ? `${count}，约 ${seconds} 秒后重试` : `${count}，等待调度`;
  }
  return record.retryCount > 0 ? `已安排自动重试 ${record.retryCount}/${MAX_AUTO_DOWNLOAD_RETRIES}` : '';
}
const statusLabels: Record<DownloadRecordStatus, string> = {
  queued: '待解析（排队中）', resolving: '解析中', ready: '解析完成，等待下载', downloading: '下载中（浏览器已领取）',
  started: '服务端传输结束（不代表浏览器已保存）', error: '失败', cancelled: '已取消',
};
const audioSelected = computed(() => store.selectedKinds.includes('audio'));
const total = computed(() => store.records.length);
const filteredTotal = computed(() => store.filteredRecords.length);
const listMessage = ref('');
const listError = ref(false);
const importing = ref(false);
const retryingStorage = ref(false);
async function retryStorage(): Promise<void> {
  if (retryingStorage.value) return;
  retryingStorage.value = true;
  try { await store.retryDownloadPersistence(); }
  catch { listError.value = true; listMessage.value = '重试本地存储失败，请保留 JSON 备份后再试。'; }
  finally { retryingStorage.value = false; }
}
const fileInput = ref<HTMLInputElement | null>(null);
const filterOptions = computed<Array<{ value: 'all' | 'remaining' | 'completed'; label: string }>>(() => [
  { value: 'all', label: `全部（${total.value}）` },
  { value: 'remaining', label: `剩余（${total.value - store.progressSummary.succeeded}）` },
  { value: 'completed', label: `已完成（${store.progressSummary.succeeded}）` },
]);
const { viewport, startIndex, endIndex, topSpacerHeight, bottomSpacerHeight, rangeLabel, scrollToTop } = useVirtualWindow(filteredTotal, {
  rowHeight: 200, headerHeight: 0, viewportHeight: 600, overscan: 3,
});
const visibleRecords = computed(() => {
  const rows: DownloadRecord[] = [];
  for (let index = startIndex.value; index < endIndex.value; index += 1) {
    const record = store.filteredRecords[index];
    if (record) rows.push(record);
  }
  return rows;
});
const pending = (status: DownloadRecordStatus): boolean => ['queued', 'resolving', 'ready', 'downloading'].includes(status);
function changeFilter(event: Event): void {
  if (!(event.target instanceof HTMLSelectElement)) return;
  const value = event.target.value;
  const option = filterOptions.value.find((item) => item.value === value);
  if (option) store.setStatusFilter(option.value);
  scrollToTop();
}
function changeBatchSize(event: Event): void {
  if (!(event.target instanceof HTMLSelectElement)) return;
  const value = event.target.value;
  const size = MUSIC_PARSE_CONCURRENCY_OPTIONS.find((option) => String(option) === value);
  if (size !== undefined) store.setParseBatchSize(size);
}
function changeDownloadConcurrency(event: Event): void {
  if (!(event.target instanceof HTMLSelectElement)) return;
  const value = event.target.value;
  const size = MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS.find(option => String(option) === value);
  if (size !== undefined) store.setDownloadConcurrency(size);
}
function outcomeFor(record: DownloadRecord) {
  return record.result ?? record.outcome;
}
/** Only unclaimed, unexpired same-origin tickets can be copied or submitted. */
function readyLink(record: DownloadRecord, now = clock.value): string | undefined {
  const result = record.result;
  if (record.status !== 'ready' || !result || !Number.isFinite(Date.parse(result.expiresAt)) || Date.parse(result.expiresAt) <= now) return undefined;
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(result.token) || result.downloadPath !== `/api/music/download/${result.token}`) return undefined;
  if (typeof window === 'undefined') return undefined;
  return new URL(result.downloadPath, window.location.origin).href;
}
function linkState(record: DownloadRecord): string {
  if (record.status === 'downloading' || record.status === 'started') return '链接已领取，不能重复使用';
  if (record.status !== 'ready' || !record.result) return '当前没有可领取的解析链接';
  if (Date.parse(record.result.expiresAt) <= clock.value) return '链接已过期，将由队列重新解析';
  return readyLink(record) ? '短时同源链接，领取后失效' : '链接不可用';
}
async function copyLink(record: DownloadRecord): Promise<void> {
  clock.value = Date.now();
  const link = readyLink(record, clock.value);
  if (!link) { linkFeedback.value = '链接已领取或过期，请通过队列重新解析。'; return; }
  try { await navigator.clipboard.writeText(link); linkFeedback.value = '已复制'; }
  catch { linkFeedback.value = '无法自动复制，请选中上方链接手动复制。'; }
}
function claimReady(record: DownloadRecord): void {
  clock.value = Date.now();
  if (!readyLink(record, clock.value)) { linkFeedback.value = '链接已领取或过期，请等待队列重新解析。'; return; }
  const accepted = store.downloadReady(record.key);
  linkFeedback.value = accepted ? '已加入下载' : '暂时无法下载，请继续队列或重新解析。';
}
function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${Math.floor(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}
function filePercentage(record: DownloadRecord): number | undefined {
  return record.totalBytes !== undefined && record.totalBytes > 0
    ? Math.min(100, Math.max(0, record.transferredBytes / record.totalBytes * 100)) : undefined;
}
function recordColor(status: DownloadRecordStatus): string {
  return status === 'started' ? 'text-green-600 dark:text-green-400' : status === 'error' ? 'text-error' : 'text-on-surface-variant';
}
function exportList(): void {
  let url: string | undefined;
  let anchor: HTMLAnchorElement | undefined;
  try {
    const json = JSON.stringify(store.exportDownloadList());
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    if (blob.size > MAX_DOWNLOAD_LIST_BYTES) throw new Error('下载列表超过大小限制');
    url = URL.createObjectURL(blob);
    anchor = document.createElement('a');
    anchor.href = url; anchor.download = 'music-download-list.json';
    document.body.appendChild(anchor); anchor.click();
    listError.value = false; listMessage.value = '';
  } catch {
    listError.value = true; listMessage.value = '下载列表导出失败，请重试。';
  } finally {
    anchor?.remove();
    if (url) { const objectUrl = url; setTimeout(() => URL.revokeObjectURL(objectUrl), 1000); }
  }
}
function exportCsv(): void {
  let url: string | undefined;
  let anchor: HTMLAnchorElement | undefined;
  try {
    const csv = downloadRecordsCsv(store.records);
    url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    anchor = document.createElement('a'); anchor.href = url; anchor.download = 'music-download-records.csv';
    document.body.appendChild(anchor); anchor.click();
    listError.value = false; listMessage.value = '';
  } catch { listError.value = true; listMessage.value = '下载记录 CSV 导出失败，请重试。'; }
  finally { anchor?.remove(); if (url) { const objectUrl = url; setTimeout(() => URL.revokeObjectURL(objectUrl), 1000); } }
}
function persistenceLabel(): string {
  switch (store.persistenceStatus) {
    case 'loading': return '正在恢复列表…';
    case 'saving': return '正在保存…';
    case 'saved': return '';
    case 'unavailable': return '本地存储不可用，请导出 JSON 备份。';
    case 'error': return '本地存储失败，请重试或导出 JSON 备份。';
    default: return '正在准备本地下载列表…';
  }
}
async function importList(event: Event): Promise<void> {
  if (!(event.target instanceof HTMLInputElement)) return;
  const input = event.target;
  const file = input.files?.[0];
  if (!file || importing.value) return;
  importing.value = true;
  try {
    if (file.size > MAX_DOWNLOAD_LIST_BYTES) throw new Error('文件超过 20 MiB，未导入任何记录。');
    const value: unknown = JSON.parse(await file.text());
    const result = store.importDownloadList(value);
    listError.value = false;
    listMessage.value = `已导入 ${result.added} 项，跳过 ${result.skipped} 项。点击“继续队列”开始。`;
  } catch (error) {
    listError.value = true;
    listMessage.value = error instanceof SyntaxError ? '文件不是有效 JSON，未导入任何记录。' : `${error instanceof Error ? error.message : '列表格式无效'} 导入失败，原列表保持不变。`;
  } finally { importing.value = false; input.value = ''; }
}
onMounted(() => { mounted.value = true; void store.loadSources(); });
function changeContent(event: Event): void {
  if (!(event.target instanceof HTMLSelectElement)) return;
  const value = event.target.value;
  if (value === 'audio' || value === 'cover' || value === 'lyrics' || value === 'all') {
    store.setDownloadContent(value);
  }
}
function changeSource(event: Event): void {
  if (event.target instanceof HTMLSelectElement) store.setSourceId(event.target.value);
}
function changeQuality(event: Event): void {
  if (!(event.target instanceof HTMLSelectElement)) return;
  const value = event.target.value;
  if (value === 'auto' || isAudioQuality(value)) store.setQuality(value);
}
function qualityLabel(value: AudioQualityPreference): string {
  return value === 'auto' ? '自动（无损优先）' : AUDIO_QUALITY_LABELS[value];
}
function sourceName(id: string): string {
  if (id === 'platform-qq') return 'QQ音乐平台资源';
  if (id === 'platform-netease') return '网易云音乐平台资源';
  return id === 'auto' ? '自动选源' : store.sources.find((source) => source.id === id)?.name ?? id;
}
</script>

<template>
  <UiCard id="music-downloads" title="歌曲资源下载">
    <template #actions>
      <div class="flex flex-wrap justify-end gap-2">
      <UiButton size="sm" :disabled="!store.hasRecords" @click="exportCsv">导出下载记录CSV</UiButton>
      <UiButton size="sm" :disabled="!store.hasRecords" @click="exportList">导出列表 JSON</UiButton>
      <UiButton size="sm" :loading="importing" @click="fileInput?.click()">导入列表 JSON</UiButton>
      <UiButton size="sm" :loading="store.sourcesLoading" @click="store.loadSources(true)">刷新音源</UiButton>
      <UiButton size="sm" variant="text" :disabled="!store.hasRecords" @click="store.clearFinished()">清除已结束记录</UiButton>
      </div>
    </template>
    <input ref="fileInput" type="file" accept=".json,application/json" class="hidden" aria-label="导入下载列表 JSON" @change="importList" />
    <p v-if="listMessage" role="status" class="mb-3 text-[13px]" :class="listError ? 'text-error' : 'text-on-surface'">{{ listMessage }}</p>
    <div v-if="store.persistenceStatus !== 'saved'" class="mb-2 flex flex-wrap items-center gap-2">
      <p role="status" class="text-[12px]" :class="store.persistenceStatus === 'error' || store.persistenceStatus === 'unavailable' ? 'text-error' : 'text-secondary'">{{ persistenceLabel() }}<span v-if="store.persistenceError">：{{ store.persistenceError }}</span></p>
      <UiButton v-if="store.persistenceStatus === 'error'" size="sm" :loading="retryingStorage" @click="retryStorage">重试本地存储</UiButton>
    </div>
    <div class="flex flex-wrap items-end gap-4">
      <label class="flex flex-col gap-1 text-[13px] text-secondary">
        下载内容
        <select class="h-9 rounded-field border border-outline-variant bg-surface-container-lowest px-2 text-on-surface" :value="store.downloadContent" @change="changeContent">
          <option value="audio">音频</option>
          <option value="cover">封面</option>
          <option value="lyrics">歌词</option>
          <option value="all">全部（音频 + 封面 + 歌词）</option>
        </select>
      </label>
      <label class="flex min-w-0 flex-col gap-1 text-[13px] text-secondary">
        音源偏好（仅音频适用）
        <select class="h-9 max-w-full rounded-field border border-outline-variant bg-surface-container-lowest px-2 text-on-surface disabled:opacity-50" :disabled="!audioSelected" :value="store.effectiveSourceId" @change="changeSource">
          <option value="auto">自动选择音源</option>
          <option v-for="source in store.sources" :key="source.id" :value="source.id" :disabled="source.status === 'initializing'">{{ source.name }} · {{ MUSIC_SOURCE_STATUS_LABELS[source.status] }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1 text-[13px] text-secondary">
        音质偏好（仅音频适用）
        <select class="h-9 rounded-field border border-outline-variant bg-surface-container-lowest px-2 text-on-surface disabled:opacity-50" :disabled="!audioSelected" :value="store.preference.quality" @change="changeQuality">
          <option v-for="option in store.qualityOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
      </label>
    </div>
    <div class="mt-4 flex flex-wrap items-center gap-2">
      <UiButton v-if="store.paused" size="sm" @click="store.resumeQueue()">继续队列</UiButton>
      <UiButton v-else size="sm" @click="store.pauseQueue()">暂停队列</UiButton>
      <UiButton size="sm" variant="text" :disabled="!store.progressSummary.failed" @click="store.retryFailed()">重试失败项并继续</UiButton>
      <UiButton size="sm" variant="text" :disabled="!store.hasRecords" @click="store.cancelAll()">取消全部待处理</UiButton>
      <label class="flex items-center gap-2 text-[12px] text-secondary">同时解析
        <select class="h-8 rounded-field border border-outline-variant bg-surface-container-lowest px-2 text-on-surface" :value="store.parseBatchSize" @change="changeBatchSize">
          <option v-for="size in MUSIC_PARSE_CONCURRENCY_OPTIONS" :key="size" :value="size" :selected="store.parseBatchSize === size">{{ size === 1 ? '逐条' : `${size}条` }}</option>
        </select>
      </label>
      <label class="flex items-center gap-2 text-[12px] text-secondary"><input type="checkbox" :checked="store.autoStartDownloads" @change="store.setAutoStartDownloads(($event.target as HTMLInputElement).checked)" />解析后自动下载</label>
      <label class="flex items-center gap-2 text-[12px] text-secondary">同时下载
        <select class="h-8 rounded-field border border-outline-variant bg-surface-container-lowest px-2 text-on-surface" :value="store.downloadConcurrency" @change="changeDownloadConcurrency">
          <option v-for="size in MUSIC_DOWNLOAD_CONCURRENCY_OPTIONS" :key="size" :value="size" :selected="store.downloadConcurrency === size">{{ size }}条</option>
        </select>
      </label>
      <span class="text-[12px] text-secondary">排队 {{ store.queuedCount }} · 解析 {{ store.resolvingCount }} · 已解析 {{ store.readyCount }} · 传输 {{ store.downloadingCount }} · 共 {{ total }} 项</span>
    </div>
    <div class="mt-3" aria-label="全部下载任务总进度">
      <div class="mb-1 flex flex-wrap justify-between gap-2 text-[12px] text-secondary">
        <span>总处理 {{ store.progressSummary.processed }} / {{ store.progressSummary.total }} 项 · {{ store.progressSummary.percentage.toFixed(1) }}%</span>
        <span><span class="text-green-600 dark:text-green-400">成功 {{ store.progressSummary.succeeded }}</span> · <span class="text-error">失败 {{ store.progressSummary.failed }}</span> · 取消 {{ store.progressSummary.cancelled }}</span>
      </div>
      <div role="progressbar" aria-label="总处理进度" :aria-valuenow="store.progressSummary.percentage" :aria-valuemin="0" :aria-valuemax="100" class="h-2 overflow-hidden rounded-full bg-surface-container-high">
        <div class="h-full bg-primary transition-[width]" :style="{ width: `${store.progressSummary.percentage}%` }" />
      </div>
    </div>
    <p v-if="store.observationMessage" role="status" class="mt-2 text-[13px] text-secondary">{{ store.observationMessage }}</p>
    <p v-if="store.queueMessage" role="status" class="mt-2 text-[13px] text-on-surface">{{ store.queueMessage }}</p>
    <p v-if="store.sourcesError" role="alert" class="mt-3 text-[13px] text-error">{{ store.sourcesError.message }}；可刷新目录重试。</p>
    <details class="mt-4 text-[12px] text-secondary">
      <summary class="cursor-pointer">音源状态（{{ store.sources.length }} 条；{{ store.readySources.length }} 条初始化通过）</summary>
      <ul class="max-h-64 space-y-2 overflow-auto">
        <li v-for="source in store.sources" :key="source.id" class="border-t border-outline-variant/20 pt-2">
          <span class="font-medium text-on-surface">{{ source.name }} {{ source.version }}</span> · {{ MUSIC_SOURCE_STATUS_LABELS[source.status] }}
          <span v-if="source.message"> · {{ source.message }}</span>
        </li>
      </ul>
    </details>
    <div class="mt-4 border-t border-outline-variant/30 pt-4">
      <p v-if="!store.hasRecords" class="py-4 text-center text-[13px] text-secondary">暂无下载记录</p>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <label class="text-[12px] text-secondary">分组
          <select class="ml-2 h-8 rounded-field border border-outline-variant bg-surface-container-lowest px-2 text-on-surface" :value="store.statusFilter" @change="changeFilter">
            <option v-for="option in filterOptions" :key="option.value" :value="option.value" :selected="store.statusFilter === option.value">{{ option.label }}</option>
          </select>
        </label>
        <span class="text-[12px] text-secondary">显示 {{ filteredTotal }} / {{ total }} 项</span>
      </div>
      <p v-if="store.hasRecords && filteredTotal === 0" class="py-4 text-center text-[13px] text-secondary">此分组暂无记录</p>
      <!-- Always mounted so useVirtualWindow can install its scroll listener. -->
      <div ref="viewport" class="scroll-thin mt-3 overflow-auto" :style="{ height: store.hasRecords ? '600px' : '0px' }" role="list" aria-label="歌曲资源下载记录">
        <div :style="{ height: `${topSpacerHeight}px` }" aria-hidden="true" />
        <div v-for="record in visibleRecords" :key="record.key" role="listitem" class="box-border flex h-[200px] items-start justify-between gap-3 overflow-hidden border-b border-outline-variant/20 py-3">
          <div class="min-w-0 flex-1 text-[12px] text-secondary">
            <p class="truncate text-[13px] font-medium text-on-surface" :title="record.target.title"><span class="text-primary">{{ MUSIC_DOWNLOAD_KIND_LABELS[record.kind] }} · </span><span v-if="record.target.side">{{ record.target.side }} 侧 · </span>{{ record.target.title }}</p>
            <p class="mt-1 truncate" :title="record.target.artists.join(' / ')">{{ record.target.artists.join(' / ') || '歌手信息不全' }} · {{ record.target.platform === 'qq' ? 'QQ音乐' : '网易云音乐' }} · ID {{ record.target.songId }} · 第 {{ record.target.index ?? '—' }} 首</p>
            <p v-if="record.kind === 'audio'" class="mt-1 truncate">偏好：{{ sourceName(record.preference.sourceId) }} · {{ qualityLabel(record.preference.quality) }}</p>
            <p v-else class="mt-1 truncate">来源：{{ record.target.platform === 'qq' ? 'QQ音乐平台资源' : '网易云音乐平台资源' }} · 独立{{ MUSIC_DOWNLOAD_KIND_LABELS[record.kind] }}文件</p>
            <p class="mt-1 truncate" :class="recordColor(record.status)" :title="[statusLabels[record.status], retryLabel(record), record.error?.message].filter(Boolean).join('；')" role="status">{{ statusLabels[record.status] }}<span v-if="retryLabel(record)"> · {{ retryLabel(record) }}</span><span v-if="record.error">：{{ record.error.message }}</span></p>
            <p v-if="outcomeFor(record)" class="mt-1 truncate" :title="`解析命中：${sourceName(outcomeFor(record)!.sourceId)}；检测格式：${outcomeFor(record)!.detectedFormat || '未知'}`">命中：{{ sourceName(outcomeFor(record)!.sourceId) }}<template v-if="record.kind === 'audio' && outcomeFor(record)!.requestedQuality"> · 请求档位：{{ qualityLabel(outcomeFor(record)!.requestedQuality!) }}</template> · 检测格式：{{ outcomeFor(record)!.detectedFormat || '未知' }}</p>
            <div class="mt-2" :class="recordColor(record.status)">
              <p class="truncate text-[11px]">已传输 {{ formatBytes(record.transferredBytes) }}<template v-if="record.totalBytes !== undefined"> / {{ formatBytes(record.totalBytes) }}</template><template v-if="filePercentage(record) !== undefined"> · {{ filePercentage(record)?.toFixed(1) }}%</template><template v-else> · 总大小未知</template></p>
              <div role="progressbar" :aria-label="`${record.target.title}文件传输进度`" :aria-valuenow="filePercentage(record)" :aria-valuemin="0" :aria-valuemax="100" class="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-container-high">
                <div v-if="filePercentage(record) !== undefined" class="h-full transition-[width]" :class="record.status === 'started' ? 'bg-green-600 dark:bg-green-400' : record.status === 'error' ? 'bg-error' : 'bg-primary'" :style="{ width: `${filePercentage(record)}%` }" />
                <div v-else-if="record.status === 'downloading'" class="h-full w-1/3 animate-pulse bg-primary" />
              </div>
            </div>
          </div>
          <div class="flex shrink-0 flex-col gap-2">
            <UiButton size="sm" variant="text" @click="detailKey = record.key; linkFeedback = ''">解析详情 / 链接</UiButton>
            <UiButton v-if="pending(record.status)" size="sm" @click="store.cancelDownload(record.key)">取消</UiButton>
            <template v-else>
              <UiButton size="sm" @click="store.retryDownload(record.key)">{{ record.status === 'started' ? '重新入队并继续' : '重试并继续' }}</UiButton>
              <UiButton size="sm" variant="text" @click="store.removeRecord(record.key)">移除</UiButton>
            </template>
          </div>
        </div>
        <div :style="{ height: `${bottomSpacerHeight}px` }" aria-hidden="true" />
      </div>
      <section v-if="detailRecord" class="mt-3 min-w-0 rounded-card border border-outline-variant p-3 text-[12px] text-secondary" aria-label="歌曲解析详情">
        <div class="flex items-center justify-between gap-2"><h3 class="truncate font-medium text-on-surface">{{ detailRecord.target.title }} · {{ MUSIC_DOWNLOAD_KIND_LABELS[detailRecord.kind] }}</h3><UiButton size="sm" variant="text" @click="detailKey = null">关闭详情</UiButton></div>
        <p class="mt-1">{{ statusLabels[detailRecord.status] }} · {{ linkState(detailRecord) }}</p>
        <p v-if="outcomeFor(detailRecord)" class="mt-1 break-words">解析命中：{{ sourceName(outcomeFor(detailRecord)!.sourceId) }}<template v-if="detailRecord.kind === 'audio' && outcomeFor(detailRecord)!.requestedQuality"> · 请求档位：{{ qualityLabel(outcomeFor(detailRecord)!.requestedQuality!) }}</template> · 检测格式：{{ outcomeFor(detailRecord)!.detectedFormat || '未知' }}。请求档位不代表已验证音质。</p>
        <template v-if="detailRecord.status === 'ready' && detailRecord.result">
          <p class="mt-1">过期时间：{{ detailRecord.result.expiresAt }}</p>
          <input v-if="readyLink(detailRecord)" readonly aria-label="短时同源下载链接" class="mt-2 w-full rounded-field border border-outline-variant bg-surface-container-lowest p-2 text-on-surface" :value="readyLink(detailRecord)" />
          <div class="mt-2 flex flex-wrap gap-2"><UiButton size="sm" :disabled="!readyLink(detailRecord)" @click="claimReady(detailRecord)">通过队列开始下载</UiButton><UiButton size="sm" :disabled="!readyLink(detailRecord)" @click="copyLink(detailRecord)">复制下载链接</UiButton></div>
        </template>
        <p v-if="linkFeedback" class="mt-2" role="status">{{ linkFeedback }}</p>
      </section>
      <p v-if="store.hasRecords" class="mt-1 text-right text-[11px] text-secondary">{{ rangeLabel }}</p>
    </div>
  </UiCard>
</template>
