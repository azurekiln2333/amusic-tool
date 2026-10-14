<script setup lang="ts">
import { computed } from 'vue';

import type { Platform, Playlist } from '@music-tool/shared';

import SongTable from './SongTable.vue';
import UiButton from './UiButton.vue';
import UiCard from './UiCard.vue';
import UiIcon from './UiIcon.vue';
import type { PlaylistSlot, SlotErrorView } from '@/stores/playlist';

/**
 * PlaylistPanel —— 歌单元信息 + 曲目表格 + 导出（R1.4 / R1.6 / R2.1–R2.3 / R4.3）。
 *
 * 布局语言：卡片 + 细描边分隔，元信息一行灰字，曲目表格用虚拟滚动（SongTable）。
 * 导出按钮是 `outlined`，不是主色填充 —— 主操作留给整条流程的「开始比对」。
 */

const props = withDefaults(
  defineProps<{
    slotKey: 'a' | 'b';
    label: string;
    slot: PlaylistSlot;
    error: SlotErrorView | null;
    phaseLabel: string;
    /** 表格可用高度 */
    tableHeight?: number;
  }>(),
  { tableHeight: 360 },
);

const emit = defineEmits<{
  (e: 'export', payload: { platform: Platform; id: string; format: 'csv' | 'xlsx' }): void;
  (e: 'retry'): void;
}>();

const playlist = computed<Playlist | null>(() => props.slot.playlist);

const busy = computed<boolean>(
  () => props.slot.status === 'resolving' || props.slot.status === 'fetching',
);

/** 声明数与实际抓取数的差异提示（后端也可能已用 TRUNCATED_RESULT 拦截） */
const countMismatch = computed<boolean>(() => {
  const current = playlist.value;
  if (current === null || current.declaredCount <= 0) {
    return false;
  }
  return current.songs.length !== current.declaredCount;
});

const PLATFORM_LABEL: Record<Platform, string> = { qq: 'QQ音乐', netease: '网易云音乐' };

function requestExport(format: 'csv' | 'xlsx'): void {
  const current = playlist.value;
  if (current === null) {
    return;
  }
  emit('export', { platform: current.platform, id: current.id, format });
}
</script>

<template>
  <UiCard :dense="true" flush>
    <template #header>
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <span
            class="rounded border border-outline-variant bg-surface-container-low px-1.5 py-0.5 font-body text-[11px] text-on-surface-variant"
          >
            {{ label }}
          </span>
          <h2 class="truncate font-headline text-base font-bold text-on-surface">
            {{ playlist?.name ?? '未加载' }}
          </h2>
        </div>
        <p v-if="playlist" class="mt-1 truncate text-[12px] text-secondary">
          {{ PLATFORM_LABEL[playlist.platform] }}
          <span class="text-outline">·</span>
          创建者 {{ playlist.creator || '未知' }}
          <span class="text-outline">·</span>
          <span class="tabular-nums">{{ playlist.songs.length }}</span> 首
          <span v-if="countMismatch" class="ml-1 text-error">
            （平台声明 <span class="tabular-nums">{{ playlist.declaredCount }}</span> 首，存在差异）
          </span>
        </p>
        <p v-else class="mt-1 text-[12px] text-outline">
          {{ busy ? phaseLabel || '正在抓取' : '等待输入链接' }}
        </p>
      </div>
    </template>

    <template #actions>
      <UiButton
        v-if="playlist"
        variant="outlined"
        size="sm"
        icon="download"
        @click="requestExport('csv')"
      >
        CSV
      </UiButton>
      <UiButton
        v-if="playlist"
        variant="outlined"
        size="sm"
        icon="download"
        @click="requestExport('xlsx')"
      >
        Excel
      </UiButton>
    </template>

    <!-- 进度条：主色仅此一处 + 主按钮 -->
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
        <div
          class="h-full rounded bg-primary transition-[width] duration-200 ease-out"
          :style="{ width: `${slot.percent}%` }"
        />
      </div>
    </div>

    <!-- 错误态：给中文原因 + 重试 -->
    <div v-if="error" class="px-4 py-10 text-center">
      <p class="flex items-center justify-center gap-2 text-[13px] text-error">
        <UiIcon name="alert" :size="14" />
        {{ error.message }}
      </p>
      <div class="mt-3 flex justify-center">
        <UiButton size="sm" icon="refresh" @click="emit('retry')">重新抓取</UiButton>
      </div>
    </div>

    <!-- 空闲态 -->
    <div v-else-if="!playlist && !busy" class="px-4 py-12 text-center">
      <UiIcon name="list" :size="20" class="mx-auto text-outline" />
      <p class="mt-2 text-[13px] text-secondary">还没有曲目</p>
      <p class="mt-0.5 text-[12px] text-outline">在上方粘贴歌单链接后自动抓取</p>
    </div>

    <!-- 表格（虚拟滚动） -->
    <SongTable v-else-if="playlist" :songs="playlist.songs" :height="tableHeight" :label="label" />

    <!-- 下架歌曲提示（网易云 trackIds 有但详情查不到的情况） -->
    <div
      v-if="playlist && playlist.missing && playlist.missing.length > 0"
      class="border-t border-outline-variant/20 px-4 py-2 text-[12px] text-secondary"
    >
      其中 <span class="tabular-nums">{{ playlist.missing.length }}</span> 首在平台侧已下架，
      列表中标记为「[已下架]」占位。
    </div>
  </UiCard>
</template>
