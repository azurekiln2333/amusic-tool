<script setup lang="ts">
import { computed, ref } from 'vue';
import type { MusicDownloadTarget } from '@music-tool/shared';
import { MUSIC_DOWNLOAD_KIND_LABELS } from '@music-tool/shared';
import UiIcon from './UiIcon.vue';
import { useDownloadStore } from '@/stores/download';

const props = withDefaults(defineProps<{ target: MusicDownloadTarget; label?: string; disabled?: boolean }>(), { label: undefined, disabled: false });
const store = useDownloadStore();
const records = computed(() => store.recordsFor(props.target));
const feedback = ref('');
const activeRecords = computed(() => records.value.filter((record) => ['queued', 'resolving', 'ready', 'downloading'].includes(record.status)));
const busy = computed(() => activeRecords.value.length > 0);
const contentLabel = computed(() => store.selectedKinds.map((kind) => MUSIC_DOWNLOAD_KIND_LABELS[kind]).join('、'));
const allStarted = computed(() => records.value.length === store.selectedKinds.length && records.value.every((record) => record.status === 'started'));
const failed = computed(() => records.value.find((record) => record.status === 'error'));
const title = computed(() => {
  const side = props.label ? `${props.label} 侧 · ` : '';
  if (busy.value) {
    const states = activeRecords.value.map((record) => `${MUSIC_DOWNLOAD_KIND_LABELS[record.kind]}：${record.status === 'queued' ? '排队中' : record.status === 'resolving' ? '解析中' : record.status === 'ready' ? '已解析待传输' : '等待服务端传输结束'}`).join('；');
    return `${side}${states}；点击取消当前所选资源的活动项目`;
  }
  if (allStarted.value) return `${side}${contentLabel.value}服务端传输已结束，不代表浏览器已保存；点击重新入队`;
  if (failed.value) return `${side}${MUSIC_DOWNLOAD_KIND_LABELS[failed.value.kind]}：${failed.value.error?.message || '下载失败'}；点击按当前选择重新入队`;
  if (feedback.value) return `${side}${feedback.value}`;
  return `${side}下载歌曲${contentLabel.value}（同曲同资源只保留一条）`;
});
const icon = computed<'refresh' | 'check' | 'alert' | 'download'>(() => busy.value ? 'refresh' : allStarted.value ? 'check' : failed.value ? 'alert' : 'download');
// Preserve the exact legacy audio accessible name for existing SSR acceptance.
const ariaLabel = computed(() => `${busy.value ? '取消' : '入队下载'} ${props.label || ''} ${props.target.title}${store.downloadContent === 'audio' ? '' : ` ${contentLabel.value}`}`);
function click(event: MouseEvent): void {
  event.stopPropagation();
  if (props.disabled) return;
  if (busy.value) {
    for (const record of activeRecords.value) store.cancelDownload(record.key);
    feedback.value = '已取消所选资源的待处理项目';
  } else {
    // 已存在记录显式重试；普通新增仍由 store 按曲目/类别全局去重。
    const existingKinds = new Set(records.value.map(record => record.kind));
    for (const record of records.value) void store.retryDownload(record.key);
    const missing = store.selectedKinds.filter(kind => !existingKinds.has(kind));
    const result = store.enqueueMany([props.target], missing);
    feedback.value = `已重新入队 ${existingKinds.size} 项，新增 ${result.added} 项，跳过 ${result.skipped} 项；请查看下载列表`;
  }
}
</script>

<template>
  <span class="inline-flex items-center gap-1">
    <button type="button" class="inline-flex h-6 items-center justify-center gap-1 rounded-button border font-body text-[11px] text-on-surface-variant transition-colors hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-45" :class="[label ? 'px-1.5' : 'w-6', allStarted ? 'text-green-600 dark:text-green-400' : failed ? 'text-error' : '']" :disabled="disabled" :title="title" :aria-label="ariaLabel" @click="click">
      <UiIcon :name="icon" :size="13" :class="busy ? 'animate-spin' : ''" />
      <span v-if="label" class="font-medium">{{ label }}</span>
    </button>
  </span>
</template>
