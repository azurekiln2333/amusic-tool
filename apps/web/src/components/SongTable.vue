<script setup lang="ts">
import { computed } from 'vue';

import type { DownloadSide, Platform, Song } from '@music-tool/shared';
import { makeDownloadTarget } from '@music-tool/shared';
import SongDownloadButton from './SongDownloadButton.vue';

import { formatDuration, useVirtualWindow } from '@/composables/useVirtualWindow';

/**
 * SongTable —— 单歌单曲目表（R4.3 / design.md 9.3）。
 *
 * **虚拟滚动**：只渲染视口内的 ~40 行，4413 首与 10 首的 DOM 规模相同（AC10）。
 * 窗口化逻辑在 `useVirtualWindow` 里（与 VirtualList / VirtualPairList 共用），
 * 本组件只负责列布局与单元格渲染。
 *
 * 列宽用 `<colgroup>` 百分比 + `table-fixed`：
 * 定宽可避免浏览器按单元格内容反复重算列宽（大表里这是主要卡顿来源之一）。
 */

const props = withDefaults(
  defineProps<{
    songs: Song[];
    platform: Platform;
    playlistId: string;
    side?: DownloadSide;
    /** 表格高度 px */
    height?: number;
    rowHeight?: number;
    overscan?: number;
  }>(),
  { height: 360, rowHeight: 32, overscan: 8 },
);

/** 表头高度：与 CSS 的 `h-8`（32px）+ border（1px）一致 */
const HEADER_HEIGHT = 33;

const total = computed<number>(() => props.songs.length);

const { viewport, startIndex, endIndex, topSpacerHeight, bottomSpacerHeight, rangeLabel } =
  useVirtualWindow(total, {
    rowHeight: props.rowHeight,
    overscan: props.overscan,
    headerHeight: HEADER_HEIGHT,
    viewportHeight: Math.max(0, props.height - HEADER_HEIGHT),
    fallbackHeight: Math.max(0, props.height - HEADER_HEIGHT),
  });

/**
 * 窗口内的行。
 *
 * 注意：**不使用 `songs.slice()`** —— slice 每次滚动都会新建长度为 n 的数组，
 * 让 Vue 的 key-based diff 退化为 O(n)。这里按绝对索引直接读原数组元素。
 */
const visibleRows = computed<Array<{ song: Song; absIndex: number }>>(() => {
  const rows: Array<{ song: Song; absIndex: number }> = [];
  const end = endIndex.value;
  for (let i = startIndex.value; i < end; i += 1) {
    const song = props.songs[i];
    if (song !== undefined) {
      rows.push({ song, absIndex: i });
    }
  }
  return rows;
});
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
          <col style="width: 64px" />
          <col />
          <col style="width: 21%" />
          <col style="width: 23%" />
          <col style="width: 74px" />
          <col style="width: 48px" />
        </colgroup>

        <thead class="sticky top-0 z-10">
          <tr class="h-8 bg-surface-container-low text-[11px] uppercase tracking-wide text-secondary">
            <th class="border-b border-outline-variant px-3 py-2 font-medium">#</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">曲名</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">歌手</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">专辑</th>
            <th class="border-b border-outline-variant px-3 py-2 text-right font-medium">时长</th>
            <th class="border-b border-outline-variant px-1 py-2 font-medium">下载</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="topSpacerHeight > 0" aria-hidden="true">
            <td colspan="6" :style="{ height: `${topSpacerHeight}px`, padding: 0 }" />
          </tr>

          <tr
            v-for="row in visibleRows"
            :key="`${row.song.id}:${row.absIndex}`"
            class="border-b border-outline-variant/20 hover:bg-surface-container-low"
            :style="{ height: `${rowHeight}px` }"
          >
            <td class="px-3 py-0 font-body text-[12px] tabular-nums text-outline">
              {{ row.song.index }}
            </td>
            <td class="truncate px-3 py-0 text-[13px] text-on-surface" :title="row.song.title">
              {{ row.song.title }}
            </td>
            <td
              class="truncate px-3 py-0 text-[13px] text-on-surface-variant"
              :title="row.song.artists.join(' / ')"
            >
              {{ row.song.artists.join(' / ') }}
            </td>
            <td class="truncate px-3 py-0 text-[13px] text-secondary" :title="row.song.album">
              {{ row.song.album }}
            </td>
            <td class="px-3 py-0 text-right font-body text-[12px] tabular-nums text-secondary">
              {{ formatDuration(row.song.duration) }}
            </td>
            <td class="px-1 py-0 text-center">
              <SongDownloadButton :target="makeDownloadTarget(row.song, platform, { playlistId, side })" />
            </td>
          </tr>

          <tr v-if="bottomSpacerHeight > 0" aria-hidden="true">
            <td colspan="6" :style="{ height: `${bottomSpacerHeight}px`, padding: 0 }" />
          </tr>

          <tr v-if="songs.length === 0">
            <td colspan="6" class="px-3 py-10 text-center text-[13px] text-secondary">暂无曲目</td>
          </tr>
        </tbody>
      </table>
    </div>

    <span
      class="pointer-events-none absolute bottom-1 right-2 rounded border border-outline-variant bg-surface-container-lowest px-1.5 py-0.5 font-body text-[11px] tabular-nums text-outline"
      aria-hidden="true"
    >
      {{ rangeLabel }}
    </span>
  </div>
</template>
