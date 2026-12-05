<script setup lang="ts">
import { computed } from 'vue';

import type { DownloadSide, MusicDownloadTarget, Platform, Song } from '@music-tool/shared';
import { makeDownloadTarget } from '@music-tool/shared';
import SongDownloadButton from './SongDownloadButton.vue';

import UiIcon from './UiIcon.vue';
import { formatDuration, useVirtualWindow } from '@/composables/useVirtualWindow';

/**
 * VirtualList —— 通用窗口化列表（仅 A / 仅 B / 合并表格共用）。
 *
 * 两种数据形态：
 * - `songs`：仅 A / 仅 B 的曲目列表（序号 / 曲名 / 歌手 / 专辑 / 时长）
 * - `rows` + `showStatus`：合并表格，多一列「状态」（交集 / 仅 A / 仅 B）
 *
 * 两种形态共用同一套窗口化逻辑与行高，因此筛选状态变化时滚动行为一致。
 * 虚拟滚动实现细节见 `useVirtualWindow` 的注释（O(1) 渲染 + rAF 节流 + 不用 slice）。
 */

/** 合并表格的一行（由 CompareView 组装，含状态列） */
export interface StatusRow {
  downloadTargets?: MusicDownloadTarget[];
  key: string;
  status: 'both' | 'onlyA' | 'onlyB';
  statusLabel: string;
  accent: boolean;
  index: number;
  title: string;
  artist: string;
  album: string;
  duration: number;
  durationLabel?: string;
}

const props = withDefaults(
  defineProps<{
    /** 单曲目列表模式的数据 */
    songs?: Song[];
    platform?: Platform;
    playlistId?: string;
    side?: DownloadSide;
    /** 合并表格模式的数据（优先于 songs） */
    rows?: StatusRow[];
    /** 是否渲染「状态」列 */
    showStatus?: boolean;
    height?: number;
    rowHeight?: number;
    overscan?: number;
    emptyText?: string;
  }>(),
  {
    songs: () => [],
    rows: () => [],
    showStatus: false,
    height: 360,
    rowHeight: 32,
    overscan: 8,
    emptyText: '暂无记录',
  },
);

/** 表头高度：`h-8`(32px) + 1px 下描边 */
const HEADER_HEIGHT = 33;

/** 统一成「行视图模型」，让两种数据形态走同一套渲染分支 */
interface ViewRow {
  downloadTargets: MusicDownloadTarget[];
  key: string;
  index: number;
  title: string;
  artist: string;
  album: string;
  duration: number;
  durationLabel?: string;
  statusLabel: string;
  accent: boolean;
}

const isMergeMode = computed<boolean>(() => props.rows.length > 0 || props.showStatus);

const viewRows = computed<ViewRow[]>(() => {
  if (props.showStatus) {
    return props.rows.map((row) => ({
      key: row.key,
      downloadTargets: row.downloadTargets ?? [],
      index: row.index,
      title: row.title,
      artist: row.artist,
      album: row.album,
      duration: row.duration,
      durationLabel: row.durationLabel,
      statusLabel: row.statusLabel,
      accent: row.accent,
    }));
  }
  return props.songs.map((song) => ({
    key: `${song.id}:${String(song.index)}`,
    downloadTargets: props.platform === undefined ? [] : [makeDownloadTarget(song, props.platform, { playlistId: props.playlistId, side: props.side })],
    index: song.index,
    title: song.title,
    artist: song.artists.join(' / '),
    album: song.album,
    duration: song.duration,
    statusLabel: '',
    accent: false,
  }));
});

const total = computed<number>(() => viewRows.value.length);

const { viewport, startIndex, endIndex, topSpacerHeight, bottomSpacerHeight, rangeLabel } =
  useVirtualWindow(total, {
    rowHeight: props.rowHeight,
    overscan: props.overscan,
    headerHeight: HEADER_HEIGHT,
    viewportHeight: Math.max(0, props.height - HEADER_HEIGHT),
    fallbackHeight: Math.max(0, props.height - HEADER_HEIGHT),
  });

/** 窗口内的行：按绝对索引取原数组元素，**不做 slice**（见 useVirtualWindow 注释） */
const visibleRows = computed<ViewRow[]>(() => {
  const source = viewRows.value;
  const rows: ViewRow[] = [];
  const end = endIndex.value;
  for (let i = startIndex.value; i < end; i += 1) {
    const row = source[i];
    if (row !== undefined) {
      rows.push(row);
    }
  }
  return rows;
});

/** 合并模式的列数（含状态列） */
const columnCount = computed<number>(() => (isMergeMode.value ? 7 : 6));
</script>

<template>
  <div class="relative">
    <div
      ref="viewport"
      class="scroll-thin overflow-auto border-t border-outline-variant bg-surface-container-lowest"
      :style="{ height: `${height}px` }"
    >
      <table class="w-full table-fixed border-collapse text-left">
        <colgroup>
          <template v-if="isMergeMode">
            <col style="width: 72px" />
            <col style="width: 60px" />
            <col />
            <col style="width: 20%" />
            <col style="width: 22%" />
            <col style="width: 70px" />
          </template>
          <template v-else>
            <col style="width: 60px" />
            <col />
            <col style="width: 24%" />
            <col style="width: 28%" />
            <col style="width: 70px" />
          </template>
          <col style="width: 92px" />
        </colgroup>

        <thead class="sticky top-0 z-10">
          <tr class="h-8 bg-surface-container-low text-[11px] uppercase tracking-wide text-secondary">
            <th v-if="isMergeMode" class="border-b border-outline-variant px-3 py-2 font-medium">
              状态
            </th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">#</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">曲名</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">歌手</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">专辑</th>
            <th class="border-b border-outline-variant px-3 py-2 text-right font-medium">时长</th>
            <th class="border-b border-outline-variant px-1 py-2 font-medium">音频下载</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="topSpacerHeight > 0" aria-hidden="true">
            <td
              :colspan="columnCount"
              :style="{ height: `${topSpacerHeight}px`, padding: 0 }"
            />
          </tr>

          <tr
            v-for="row in visibleRows"
            :key="row.key"
            class="border-b border-outline-variant/20 hover:bg-surface-container-low"
            :style="{ height: `${rowHeight}px` }"
          >
            <!-- 状态列：交集用主色（design.md 9.2 主色的用途之一），其余中性 -->
            <td v-if="isMergeMode" class="px-3 py-0">
              <span
                class="inline-flex items-center gap-1 font-body text-[12px]"
                :class="row.accent ? 'text-primary' : 'text-on-surface-variant'"
              >
                <UiIcon
                  v-if="row.accent"
                  name="check"
                  :size="12"
                />
                {{ row.statusLabel }}
              </span>
            </td>
            <td class="px-3 py-0 font-body text-[12px] tabular-nums text-outline">
              {{ row.index }}
            </td>
            <td class="truncate px-3 py-0 text-[13px] text-on-surface" :title="row.title">
              {{ row.title }}
            </td>
            <td
              class="truncate px-3 py-0 text-[13px] text-on-surface-variant"
              :title="row.artist"
            >
              {{ row.artist }}
            </td>
            <td class="truncate px-3 py-0 text-[13px] text-secondary" :title="row.album">
              {{ row.album }}
            </td>
            <td class="truncate px-3 py-0 text-right font-body text-[12px] tabular-nums text-secondary" :title="row.durationLabel">
              {{ row.durationLabel ?? formatDuration(row.duration) }}
            </td>
            <td class="whitespace-nowrap px-1 py-0">
              <SongDownloadButton
                v-for="target in row.downloadTargets"
                :key="`${target.side}:${target.platform}:${target.songId}:${target.index}`"
                :target="target"
                :label="target.side"
              />
            </td>
          </tr>

          <tr v-if="bottomSpacerHeight > 0" aria-hidden="true">
            <td
              :colspan="columnCount"
              :style="{ height: `${bottomSpacerHeight}px`, padding: 0 }"
            />
          </tr>

          <tr v-if="total === 0">
            <td :colspan="columnCount" class="px-3 py-10 text-center text-[13px] text-secondary">
              {{ emptyText }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <span
      v-if="total > 0"
      class="pointer-events-none absolute bottom-1 right-2 rounded border border-outline-variant bg-surface-container-lowest px-1.5 py-0.5 font-body text-[11px] tabular-nums text-outline"
      aria-hidden="true"
    >
      {{ rangeLabel }}
    </span>
  </div>
</template>
