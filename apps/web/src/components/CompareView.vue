<script setup lang="ts">
import { computed, ref } from 'vue';

import type { CompareResult, MatchMode, Song } from '@music-tool/shared';

import MatchModeSelect from './MatchModeSelect.vue';
import StatBar from './StatBar.vue';
import UiButton from './UiButton.vue';
import UiCard from './UiCard.vue';
import UiIcon from './UiIcon.vue';
import VirtualList from './VirtualList.vue';
import VirtualPairList from './VirtualPairList.vue';

/**
 * CompareView —— 比对结果视图（R4.4 / design.md 9.4）。
 *
 * 两种视图：
 * 1. **三区视图**：交集 / 仅A / 仅B 三个并列区域，各自可滚动
 * 2. **合并表格**：单表 + 「状态」列，支持按状态筛选
 *
 * 注意：模式切换只 emit，由 store 本地调 shared `compare()` 重算，**零网络请求**（design.md 9.3）。
 * 这里所有大列表都用虚拟滚动组件渲染（交集可达 4000 条）。
 */

const props = defineProps<{ result: CompareResult; mode: MatchMode; computing: boolean }>();

const emit = defineEmits<{
  (e: 'update:mode', value: MatchMode): void;
  (e: 'export', format: 'csv' | 'xlsx'): void;
}>();

/** 视图模式：三区 / 合并表格 */
type ViewMode = 'zones' | 'merged';
const view = ref<ViewMode>('zones');

/** 合并视图的状态筛选 */
type StatusFilter = 'all' | 'both' | 'onlyA' | 'onlyB';
const statusFilter = ref<StatusFilter>('all');

/** 合并视图的一行 */
interface MergedRow {
  /** 稳定的行 key */
  key: string;
  status: 'both' | 'onlyA' | 'onlyB';
  /** 状态中文标签，直接渲染 */
  statusLabel: string;
  /** 是否主色强调（交集） */
  accent: boolean;
  artist: string;
  album: string;
  duration: number;
  index: number;
  title: string;
}

const STATUS_META: Record<MergedRow['status'], { label: string; accent: boolean }> = {
  both: { label: '交集', accent: true },
  onlyA: { label: '仅 A', accent: false },
  onlyB: { label: '仅 B', accent: false },
};

function toMergedRow(
  song: Song,
  status: MergedRow['status'],
  key: string,
): MergedRow {
  const meta = STATUS_META[status];
  return {
    key,
    status,
    statusLabel: meta.label,
    accent: meta.accent,
    artist: song.artists.join(' / '),
    album: song.album,
    duration: song.duration,
    index: song.index,
    title: song.title,
  };
}

/**
 * 合并行数据（含状态列）。
 *
 * 交集行把两侧信息拼在一起展示（`A → B`），因为 R3.4 要求"展示两侧的完整歌曲信息对照"；
 * 曲名/歌手/专辑取 A 侧（标准化后两侧一致），时长显示 `A / B` 便于人工核对。
 */
const allMergedRows = computed<MergedRow[]>(() => {
  const rows: MergedRow[] = [];
  for (const pair of props.result.both) {
    const meta = STATUS_META.both;
    rows.push({
      key: `both:${pair.key}:${pair.a.id}`,
      status: 'both',
      statusLabel: meta.label,
      accent: true,
      artist: pair.a.artists.join(' / '),
      album: pair.a.album,
      duration: pair.a.duration,
      index: pair.a.index,
      title: pair.a.title,
    });
  }
  for (const song of props.result.onlyA) {
    rows.push(toMergedRow(song, 'onlyA', `onlyA:${song.id}:${String(song.index)}`));
  }
  for (const song of props.result.onlyB) {
    rows.push(toMergedRow(song, 'onlyB', `onlyB:${song.id}:${String(song.index)}`));
  }
  return rows;
});

const mergedRows = computed<MergedRow[]>(() => {
  if (statusFilter.value === 'all') {
    return allMergedRows.value;
  }
  return allMergedRows.value.filter((row) => row.status === statusFilter.value);
});

/** 状态筛选项（带计数） */
const filterOptions = computed<Array<{ value: StatusFilter; label: string; count: number }>>(() => [
  { value: 'all', label: '全部', count: allMergedRows.value.length },
  { value: 'both', label: '交集', count: props.result.stats.both },
  { value: 'onlyA', label: '仅 A', count: props.result.stats.onlyA },
  { value: 'onlyB', label: '仅 B', count: props.result.stats.onlyB },
]);

/** 交集区展示用（A/B 双列对照） */
const bothPairs = computed(() => props.result.both);
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- 统计摘要 -->
    <StatBar :stats="result.stats" />

    <!-- 工具条：模式切换 + 视图切换 + 导出 -->
    <UiCard :dense="true">
      <div class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <MatchModeSelect
            :model-value="mode"
            @update:model-value="emit('update:mode', $event)"
          />

          <div class="flex flex-wrap items-center gap-2">
            <!-- 视图切换：分段控件，选中态用 surface-container + primary 文字 -->
            <div class="inline-flex overflow-hidden rounded border border-outline-variant">
              <button
                type="button"
                class="inline-flex h-9 items-center gap-1.5 border-r border-outline-variant px-3 font-body text-[13px] transition-colors"
                :class="
                  view === 'zones'
                    ? 'bg-surface-container text-primary'
                    : 'text-on-surface-variant hover:bg-surface-container-low'
                "
                @click="view = 'zones'"
              >
                <UiIcon name="layers" :size="13" />
                三区视图
              </button>
              <button
                type="button"
                class="inline-flex h-9 items-center gap-1.5 px-3 font-body text-[13px] transition-colors"
                :class="
                  view === 'merged'
                    ? 'bg-surface-container text-primary'
                    : 'text-on-surface-variant hover:bg-surface-container-low'
                "
                @click="view = 'merged'"
              >
                <UiIcon name="table" :size="13" />
                合并表格
              </button>
            </div>

            <UiButton variant="outlined" size="sm" icon="download" @click="emit('export', 'csv')">
              导出 CSV
            </UiButton>
            <UiButton variant="outlined" size="sm" icon="download" @click="emit('export', 'xlsx')">
              导出 Excel
            </UiButton>
          </div>
        </div>

        <p v-if="computing" class="text-[12px] text-secondary">正在本地重算…</p>
      </div>
    </UiCard>

    <!-- ============ 三区视图 ============ -->
    <div v-if="view === 'zones'" class="grid gap-4 xl:grid-cols-3">
      <!-- 交集：A/B 双列对照 -->
      <UiCard :dense="true" flush>
        <template #header>
          <div class="flex items-baseline gap-2">
            <h3 class="font-headline text-sm font-bold text-on-surface">交集</h3>
            <!-- 交集数字用主色（design.md 9.2） -->
            <span class="font-headline text-sm font-bold tabular-nums text-primary">
              {{ result.stats.both }}
            </span>
          </div>
        </template>
        <VirtualPairList :pairs="bothPairs" :height="460" />
      </UiCard>

      <!-- 仅 A 有 -->
      <UiCard :dense="true" flush>
        <template #header>
          <div class="flex items-baseline gap-2">
            <h3 class="font-headline text-sm font-bold text-on-surface">仅 A 有</h3>
            <span class="font-headline text-sm font-bold tabular-nums text-on-surface-variant">
              {{ result.stats.onlyA }}
            </span>
          </div>
        </template>
        <VirtualList :songs="result.onlyA" :height="460" empty-text="A 侧歌曲全部在 B 侧存在" />
      </UiCard>

      <!-- 仅 B 有 -->
      <UiCard :dense="true" flush>
        <template #header>
          <div class="flex items-baseline gap-2">
            <h3 class="font-headline text-sm font-bold text-on-surface">仅 B 有</h3>
            <span class="font-headline text-sm font-bold tabular-nums text-on-surface-variant">
              {{ result.stats.onlyB }}
            </span>
          </div>
        </template>
        <VirtualList :songs="result.onlyB" :height="460" empty-text="B 侧歌曲全部在 A 侧存在" />
      </UiCard>
    </div>

    <!-- ============ 合并表格 ============ -->
    <UiCard v-else :dense="true" flush>
      <template #header>
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-headline text-sm font-bold text-on-surface">合并表格</span>
          <span class="text-[12px] text-outline">
            共 <span class="tabular-nums">{{ mergedRows.length }}</span> 行
          </span>
        </div>
      </template>
      <template #actions>
        <div class="inline-flex overflow-hidden rounded border border-outline-variant">
          <button
            v-for="option in filterOptions"
            :key="option.value"
            type="button"
            class="inline-flex h-8 items-center gap-1.5 border-r border-outline-variant px-3 font-body text-[12px] transition-colors last:border-r-0"
            :class="
              statusFilter === option.value
                ? 'bg-surface-container text-primary'
                : 'text-on-surface-variant hover:bg-surface-container-low'
            "
            @click="statusFilter = option.value"
          >
            {{ option.label }}
            <span class="tabular-nums text-outline">{{ option.count }}</span>
          </button>
        </div>
      </template>

      <VirtualList
        :rows="mergedRows"
        show-status
        :height="560"
        empty-text="没有符合筛选条件的记录"
      />
    </UiCard>
  </div>
</template>
