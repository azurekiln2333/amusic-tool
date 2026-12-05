<script setup lang="ts">
import { computed, ref } from 'vue';
import type { MusicDownloadTarget } from '@music-tool/shared';
import { MUSIC_DOWNLOAD_KIND_LABELS } from '@music-tool/shared';

import UiButton from './UiButton.vue';
import { useDownloadStore } from '@/stores/download';

const props = withDefaults(defineProps<{
  /** 点击时才生成整批快照，避免虚拟列表更新时重复展开整张歌单。 */
  getTargets: () => MusicDownloadTarget[];
  disabled?: boolean;
  label?: string;
}>(), { disabled: false, label: '下载全部' });

const store = useDownloadStore();
const feedback = ref('');
const selectedContent = computed(() => store.selectedKinds.map((kind) => MUSIC_DOWNLOAD_KIND_LABELS[kind]).join('、'));

function enqueue(): void {
  if (props.disabled) return;
  // 一次操作只提交一次批次，由 store 统一去重并顺序消费。
  const { added, skipped } = store.enqueueMany(props.getTargets());
  feedback.value = `加入 ${added} 项 · 跳过 ${skipped} 项`;
}

function showQueue(): void {
  document.getElementById('music-downloads')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
</script>

<template>
  <span class="inline-flex max-w-full flex-wrap items-center gap-1.5">
    <UiButton
      variant="outlined"
      size="sm"
      icon="download"
      :disabled="disabled"
      :title="`下载${selectedContent}`"
      @click="enqueue"
    >
      {{ label }}
    </UiButton>
    <span v-if="feedback" role="status" aria-live="polite" class="text-[12px] text-secondary">
      {{ feedback }}
      <button type="button" class="ml-1 text-primary underline underline-offset-2" @click="showQueue">查看队列</button>
    </span>
  </span>
</template>
