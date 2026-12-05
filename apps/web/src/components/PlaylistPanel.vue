<script setup lang="ts">
import { computed } from 'vue';

import type { MusicDownloadTarget, Platform, Playlist } from '@music-tool/shared';
import { makeDownloadTarget } from '@music-tool/shared';

import BulkDownloadButton from './BulkDownloadButton.vue';
import SongTable from './SongTable.vue';
import UiButton from './UiButton.vue';
import UiCard from './UiCard.vue';
import UiIcon from './UiIcon.vue';
import type { PlaylistSlot, SlotErrorView } from '@/stores/playlist';

/** 歌单元信息、虚拟曲目表与独立导出/下载动作。 */
const props = withDefaults(
  defineProps<{
    slotKey: 'a' | 'b';
    label: string;
    slot: PlaylistSlot;
    error: SlotErrorView | null;
    phaseLabel: string;
    tableHeight?: number;
  }>(),
  { tableHeight: 360 },
);
const emit = defineEmits<{
  (e: 'export', payload: { platform: Platform; id: string; format: 'csv' | 'xlsx' }): void;
  (e: 'retry'): void;
}>();
const playlist = computed<Playlist | null>(() => props.slot.playlist);
const busy = computed<boolean>(() => props.slot.status === 'resolving' || props.slot.status === 'fetching');
const countMismatch = computed<boolean>(() => {
  const current = playlist.value;
  return current !== null && current.declaredCount > 0 && current.songs.length !== current.declaredCount;
});
const PLATFORM_LABEL: Record<Platform, string> = { qq: 'QQ音乐', netease: '网易云音乐' };
function downloadTargets(): MusicDownloadTarget[] {
  const current = playlist.value;
  if (current === null || busy.value || props.slot.status !== 'ready') return [];
  return current.songs.map((song) => makeDownloadTarget(song, current.platform, {
    playlistId: current.id,
    side: props.slotKey === 'a' ? 'A' : 'B',
  }));
}
function requestExport(format: 'csv' | 'xlsx'): void {
  const current = playlist.value;
  if (current !== null) emit('export', { platform: current.platform, id: current.id, format });
}
</script>

<template>
  <UiCard :dense="true" flush>
    <template #header>
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <span class="rounded border border-outline-variant bg-surface-container-low px-1.5 py-0.5 font-body text-[11px] text-on-surface-variant">{{ label }}</span>
          <h2 class="truncate font-headline text-base font-bold text-on-surface">{{ playlist?.name ?? '未加载' }}</h2>
        </div>
        <p v-if="playlist" class="mt-1 truncate text-[12px] text-secondary">
          {{ PLATFORM_LABEL[playlist.platform] }}
          <span class="text-outline">·</span>
          创建者 {{ playlist.creator || '未知' }}
          <span class="text-outline">·</span>
          <span class="tabular-nums">{{ playlist.songs.length }}</span> 首
          <span v-if="countMismatch" class="ml-1 text-error">（平台声明 {{ playlist.declaredCount }} 首，存在差异）</span>
        </p>
        <p v-else class="mt-1 text-[12px] text-outline">{{ busy ? phaseLabel || '正在抓取' : '等待输入链接' }}</p>
      </div>
    </template>
    <template #actions>
      <UiButton v-if="playlist" variant="outlined" size="sm" icon="download" @click="requestExport('csv')">CSV</UiButton>
      <UiButton v-if="playlist" variant="outlined" size="sm" icon="download" @click="requestExport('xlsx')">Excel</UiButton>
      <BulkDownloadButton :get-targets="downloadTargets" :disabled="busy || slot.status !== 'ready' || !playlist?.songs.length" />
    </template>

    <div v-if="busy" class="border-b border-outline-variant/20 px-4 py-3">
      <div class="mb-2 flex items-center justify-between text-[12px]">
        <span class="flex items-center gap-1.5 text-secondary">
          <UiIcon name="refresh" :size="12" class="animate-spin" />
          {{ phaseLabel || '正在抓取' }}
        </span>
        <span class="tabular-nums text-outline">
          <template v-if="slot.total > 0">{{ slot.fetched }} / {{ slot.total }}</template>
          <template v-else>—</template>
        </span>
      </div>
      <div class="h-0.5 w-full overflow-hidden rounded bg-surface-container-high">
        <div class="h-full rounded bg-primary transition-[width] duration-200 ease-out" :style="{ width: `${slot.percent}%` }" />
      </div>
    </div>
    <div v-if="error" class="px-4 py-10 text-center">
      <p class="flex items-center justify-center gap-2 text-[13px] text-error">
        <UiIcon name="alert" :size="14" />{{ error.message }}
      </p>
      <div class="mt-3 flex justify-center">
        <UiButton size="sm" icon="refresh" @click="emit('retry')">重新抓取</UiButton>
      </div>
    </div>
    <div v-else-if="!playlist && !busy" class="px-4 py-10 text-center">
      <p class="text-[13px] text-secondary">还没有曲目</p>
    </div>
    <SongTable
      v-else-if="playlist"
      :songs="playlist.songs"
      :platform="playlist.platform"
      :playlist-id="playlist.id"
      :side="slotKey === 'a' ? 'A' : 'B'"
      :height="tableHeight"
    />
    <div
      v-if="playlist && playlist.missing && playlist.missing.length > 0"
      class="border-t border-outline-variant/20 px-4 py-2 text-[12px] text-secondary"
    >
      已下架 {{ playlist.missing.length }} 首
    </div>
  </UiCard>
</template>
