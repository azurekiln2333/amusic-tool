<script setup lang="ts">
import { computed, ref } from 'vue';

import type {
  CompareExportFormat,
  CompareExportScope,
  CompareResult,
  MatchMode,
  MusicDownloadTarget,
  Playlist,
  Song,
} from '@music-tool/shared';
import { makeDownloadTarget } from '@music-tool/shared';

import BulkDownloadButton from './BulkDownloadButton.vue';
import MatchModeSelect from './MatchModeSelect.vue';
import StatBar from './StatBar.vue';
import UiButton from './UiButton.vue';
import UiCard from './UiCard.vue';
import UiIcon from './UiIcon.vue';
import VirtualList from './VirtualList.vue';
import VirtualPairList from './VirtualPairList.vue';
import { formatDuration } from '@/composables/useVirtualWindow';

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

const props = defineProps<{
  result: CompareResult;
  mode: MatchMode;
  computing: boolean;
  loading?: boolean;
  playlistA: Pick<Playlist, 'platform' | 'id'>;
  playlistB: Pick<Playlist, 'platform' | 'id'>;
}>();

const emit = defineEmits<{
  (e: 'update:mode', value: MatchMode): void;
  /** 导出事件显式携带格式与分组范围，避免模板只能传格式而丢失范围 */
  (e: 'export', payload: { format: CompareExportFormat; scope: CompareExportScope }): void;
}>();

/** 统一的导出入口：参数顺序固定为 format + scope，事件载荷为对象 */
function emitExport(format: CompareExportFormat, scope: CompareExportScope): void {
  emit('export', { format, scope });
}

/** 按导出同一范围构造原始目标；交集严格保留 A/B 两侧，不从展示投影反推身份。 */
function downloadTargets(scope: CompareExportScope): MusicDownloadTarget[] {
  if (props.computing || props.loading) return [];
  const targets: MusicDownloadTarget[] = [];
  if (scope === 'all' || scope === 'both') {
    for (const pair of props.result.both) {
      targets.push(
        makeDownloadTarget(pair.a, props.playlistA.platform, { playlistId: props.playlistA.id, side: 'A' }),
        makeDownloadTarget(pair.b, props.playlistB.platform, { playlistId: props.playlistB.id, side: 'B' }),
      );
    }
  }
  if (scope === 'all' || scope === 'onlyA') {
    for (const song of props.result.onlyA) {
      targets.push(makeDownloadTarget(song, props.playlistA.platform, { playlistId: props.playlistA.id, side: 'A' }));
    }
  }
  if (scope === 'all' || scope === 'onlyB') {
    for (const song of props.result.onlyB) {
      targets.push(makeDownloadTarget(song, props.playlistB.platform, { playlistId: props.playlistB.id, side: 'B' }));
    }
  }
  return targets;
}

/** 视图模式：三区 / 合并表格 */
type ViewMode = 'zones' | 'merged';
const view = ref<ViewMode>('zones');

/** 合并视图的状态筛选 */
type StatusFilter = 'all' | 'both' | 'onlyA' | 'onlyB';
const statusFilter = ref<StatusFilter>('all');

/** 合并视图的一行 */
interface MergedRow {
  downloadTargets: MusicDownloadTarget[];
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
  durationLabel?: string;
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
  const playlist = status === 'onlyB' ? props.playlistB : props.playlistA;
  return {
    downloadTargets: [makeDownloadTarget(song, playlist.platform, { playlistId: playlist.id, side: status === 'onlyB' ? 'B' : 'A' })],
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
 * 交集行的曲名、歌手、专辑和时长均明确展示 A / B；
 * 宽松匹配时仍能分别核对两个版本及其下载入口。
 */
const allMergedRows = computed<MergedRow[]>(() => {
  const rows: MergedRow[] = [];
  for (const pair of props.result.both) {
    const meta = STATUS_META.both;
    rows.push({
      key: `both:${pair.key}:${pair.a.id}:${pair.a.index}:${pair.b.index}`,
      downloadTargets: [
        makeDownloadTarget(pair.a, props.playlistA.platform, { playlistId: props.playlistA.id, side: 'A' }),
        makeDownloadTarget(pair.b, props.playlistB.platform, { playlistId: props.playlistB.id, side: 'B' }),
      ],
      status: 'both',
      statusLabel: meta.label,
      accent: true,
      artist: `A：${pair.a.artists.join(' / ')} / B：${pair.b.artists.join(' / ')}`,
      album: `A：${pair.a.album} / B：${pair.b.album}`,
      duration: pair.a.duration,
      durationLabel: `A ${formatDuration(pair.a.duration)} / B ${formatDuration(pair.b.duration)}`,
      index: pair.a.index,
      title: `A：${pair.a.title} / B：${pair.b.title}`,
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

/** 当前筛选的中文标签，用于合并视图导出按钮的 tooltip */
const currentFilterLabel = computed<string>(
  () => filterOptions.value.find((option) => option.value === statusFilter.value)?.label ?? '全部',
);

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
            <div class="inline-flex overflow-hidden rounded-segmented border border-outline-variant">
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

            <UiButton variant="outlined" size="sm" icon="download" @click="emitExport('csv', 'all')">
              导出全部 CSV
            </UiButton>
            <UiButton variant="outlined" size="sm" icon="download" @click="emitExport('xlsx', 'all')">
              导出全部 Excel
            </UiButton>
            <BulkDownloadButton
              label="下载全部结果"
              :get-targets="() => downloadTargets('all')"
              :disabled="computing || loading || allMergedRows.length === 0"
            />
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
        <template #actions>
          <UiButton
            variant="outlined"
            size="sm"
            icon="download"
            :disabled="result.stats.both === 0"
            :title="result.stats.both === 0 ? '交集为空，无可导出内容' : '仅导出交集分组'"
            @click="emitExport('csv', 'both')"
          >
            CSV
          </UiButton>
          <UiButton
            variant="outlined"
            size="sm"
            icon="download"
            :disabled="result.stats.both === 0"
            :title="result.stats.both === 0 ? '交集为空，无可导出内容' : '仅导出交集分组'"
            @click="emitExport('xlsx', 'both')"
          >
            Excel
          </UiButton>
          <BulkDownloadButton
            :get-targets="() => downloadTargets('both')"
            :disabled="computing || loading || result.both.length === 0"
          />
        </template>
        <VirtualPairList :pairs="bothPairs" :playlist-a="playlistA" :playlist-b="playlistB" :height="460" />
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
        <template #actions>
          <UiButton
            variant="outlined"
            size="sm"
            icon="download"
            :disabled="result.stats.onlyA === 0"
            :title="result.stats.onlyA === 0 ? '仅 A 有 为空，无可导出内容' : '仅导出仅 A 有分组'"
            @click="emitExport('csv', 'onlyA')"
          >
            CSV
          </UiButton>
          <UiButton
            variant="outlined"
            size="sm"
            icon="download"
            :disabled="result.stats.onlyA === 0"
            :title="result.stats.onlyA === 0 ? '仅 A 有 为空，无可导出内容' : '仅导出仅 A 有分组'"
            @click="emitExport('xlsx', 'onlyA')"
          >
            Excel
          </UiButton>
          <BulkDownloadButton
            :get-targets="() => downloadTargets('onlyA')"
            :disabled="computing || loading || result.onlyA.length === 0"
          />
        </template>
        <VirtualList :songs="result.onlyA" :platform="playlistA.platform" :playlist-id="playlistA.id" side="A" :height="460" empty-text="A 侧歌曲全部在 B 侧存在" />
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
        <template #actions>
          <UiButton
            variant="outlined"
            size="sm"
            icon="download"
            :disabled="result.stats.onlyB === 0"
            :title="result.stats.onlyB === 0 ? '仅 B 有 为空，无可导出内容' : '仅导出仅 B 有分组'"
            @click="emitExport('csv', 'onlyB')"
          >
            CSV
          </UiButton>
          <UiButton
            variant="outlined"
            size="sm"
            icon="download"
            :disabled="result.stats.onlyB === 0"
            :title="result.stats.onlyB === 0 ? '仅 B 有 为空，无可导出内容' : '仅导出仅 B 有分组'"
            @click="emitExport('xlsx', 'onlyB')"
          >
            Excel
          </UiButton>
          <BulkDownloadButton
            :get-targets="() => downloadTargets('onlyB')"
            :disabled="computing || loading || result.onlyB.length === 0"
          />
        </template>
        <VirtualList :songs="result.onlyB" :platform="playlistB.platform" :playlist-id="playlistB.id" side="B" :height="460" empty-text="B 侧歌曲全部在 A 侧存在" />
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
        <div class="inline-flex overflow-hidden rounded-segmented border border-outline-variant">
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
        <!-- 合并视图唯一新增的导出按钮对：按当前筛选范围导出（不再重复全部导出对） -->
        <UiButton
          variant="outlined"
          size="sm"
          icon="download"
          :disabled="mergedRows.length === 0"
          :title="
            mergedRows.length === 0
              ? '当前筛选无记录，无可导出内容'
              : `导出当前筛选（${currentFilterLabel}）为 CSV`
          "
          @click="emitExport('csv', statusFilter)"
        >
          导出当前筛选 CSV
        </UiButton>
        <UiButton
          variant="outlined"
          size="sm"
          icon="download"
          :disabled="mergedRows.length === 0"
          :title="
            mergedRows.length === 0
              ? '当前筛选无记录，无可导出内容'
              : `导出当前筛选（${currentFilterLabel}）为 Excel`
          "
          @click="emitExport('xlsx', statusFilter)"
        >
          导出当前筛选 Excel
        </UiButton>
        <BulkDownloadButton
          label="下载当前筛选"
          :get-targets="() => downloadTargets(statusFilter)"
          :disabled="computing || loading || mergedRows.length === 0"
        />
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
