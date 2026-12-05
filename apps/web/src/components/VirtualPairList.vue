<script setup lang="ts">
import { computed } from 'vue';

import type { MatchedPair, Playlist } from '@music-tool/shared';
import { makeDownloadTarget } from '@music-tool/shared';
import SongDownloadButton from './SongDownloadButton.vue';

import { formatDuration, useVirtualWindow } from '@/composables/useVirtualWindow';

/**
 * VirtualPairList —— 交集区的 A/B 双列对照（R3.4）。
 *
 * 需求明确要求「展示两侧的完整歌曲信息对照，而非仅显示匹配键」，
 * 因此每行左边是 A 侧信息、右边是 B 侧信息，用户能直接看出同名歌曲在不同平台的
 * 专辑/时长差异（这也正是人工核对 AC4 时最需要的信息）。
 *
 * 虚拟滚动同 VirtualList：只渲染窗口内 ~40 行，交集 4000 条也不卡（AC10）。
 */

const props = withDefaults(
  defineProps<{
    pairs: MatchedPair[];
    playlistA: Pick<Playlist, 'platform' | 'id'>;
    playlistB: Pick<Playlist, 'platform' | 'id'>;
    height?: number;
    rowHeight?: number;
    overscan?: number;
  }>(),
  { height: 460, rowHeight: 44, overscan: 8 },
);

/** 表头高度：两行表头（平台名 + 列名），实测 49px */
const HEADER_HEIGHT = 49;

const total = computed<number>(() => props.pairs.length);

const { viewport, startIndex, endIndex, topSpacerHeight, bottomSpacerHeight, rangeLabel } =
  useVirtualWindow(total, {
    rowHeight: props.rowHeight,
    overscan: props.overscan,
    headerHeight: HEADER_HEIGHT,
    viewportHeight: Math.max(0, props.height - HEADER_HEIGHT),
    fallbackHeight: Math.max(0, props.height - HEADER_HEIGHT),
  });

/** 窗口内的配对行：按绝对索引取原数组元素，不做 slice */
const visibleRows = computed<Array<{ pair: MatchedPair; absIndex: number }>>(() => {
  const rows: Array<{ pair: MatchedPair; absIndex: number }> = [];
  const end = endIndex.value;
  for (let i = startIndex.value; i < end; i += 1) {
    const pair = props.pairs[i];
    if (pair !== undefined) {
      rows.push({ pair, absIndex: i });
    }
  }
  return rows;
});

/** 两侧时长不一致时高亮提示（人工核对时的重要线索） */
function durationDiffers(pair: MatchedPair): boolean {
  if (pair.a.duration <= 0 || pair.b.duration <= 0) {
    return false;
  }
  return Math.abs(pair.a.duration - pair.b.duration) > 5;
}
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
          <col style="width: 46px" />
          <col style="width: 27%" />
          <col style="width: 27%" />
          <col />
          <col style="width: 92px" />
        </colgroup>

        <thead class="sticky top-0 z-10">
          <tr class="h-4 bg-surface-container-low text-[10px] uppercase tracking-wide text-outline">
            <th class="border-b border-outline-variant/20 px-3 py-0.5 font-medium" />
            <th class="border-b border-outline-variant/20 px-3 py-0.5 font-medium" colspan="2">
              A 侧
            </th>
            <th class="border-b border-outline-variant/20 px-3 py-0.5 font-medium">B 侧</th>
            <th class="border-b border-outline-variant/20 px-1 py-0.5 font-medium">音频</th>
          </tr>
          <tr class="h-8 bg-surface-container-low text-[11px] uppercase tracking-wide text-secondary">
            <th class="border-b border-outline-variant px-3 py-2 font-medium">#</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">曲名 / 歌手</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">专辑</th>
            <th class="border-b border-outline-variant px-3 py-2 font-medium">
              B 侧专辑 / 时长
            </th>
            <th class="border-b border-outline-variant px-1 py-2 font-medium">下载 A / B</th>
          </tr>
        </thead>

        <tbody>
          <tr v-if="topSpacerHeight > 0" aria-hidden="true">
            <td colspan="5" :style="{ height: `${topSpacerHeight}px`, padding: 0 }" />
          </tr>

          <tr
            v-for="row in visibleRows"
            :key="`${row.pair.key}:${row.pair.a.id}:${row.pair.a.index}:${row.pair.b.index}`"
            class="border-b border-outline-variant/20 hover:bg-surface-container-low"
            :style="{ height: `${rowHeight}px` }"
          >
            <td class="px-3 py-0 font-body text-[12px] tabular-nums text-outline">
              {{ row.pair.a.index }}
            </td>

            <!-- A 侧：曲名 + 歌手 + 时长 -->
            <td class="px-3 py-0">
              <p class="truncate text-[13px] text-on-surface" :title="row.pair.a.title">
                {{ row.pair.a.title }}
              </p>
              <p class="truncate text-[11px] text-outline" :title="row.pair.a.artists.join(' / ')">
                {{ row.pair.a.artists.join(' / ') }}
                <span class="tabular-nums">· {{ formatDuration(row.pair.a.duration) }}</span>
              </p>
            </td>

            <!-- A 侧专辑 -->
            <td class="truncate px-3 py-0 text-[12px] text-secondary" :title="row.pair.a.album">
              {{ row.pair.a.album }}
            </td>

            <!-- 宽松匹配允许不同歌手，B 侧独立展示原始版本。 -->
            <td class="px-3 py-0">
              <p class="truncate text-[12px] text-on-surface" :title="`${row.pair.b.title} · ${row.pair.b.artists.join(' / ')}`">
                {{ row.pair.b.title }} · {{ row.pair.b.artists.join(' / ') }}
              </p>
              <p class="truncate text-[11px] text-secondary" :title="row.pair.b.album">
                {{ row.pair.b.album }}
                <span
                  class="tabular-nums"
                  :class="durationDiffers(row.pair) ? 'text-tertiary' : 'text-outline'"
                  :title="
                    durationDiffers(row.pair)
                      ? `两侧时长相差 ${Math.abs(row.pair.a.duration - row.pair.b.duration)} 秒`
                      : undefined
                  "
                >
                  · {{ formatDuration(row.pair.b.duration) }}
                </span>
              </p>
            </td>
            <td class="whitespace-nowrap px-1 py-0">
              <SongDownloadButton :target="makeDownloadTarget(row.pair.a, playlistA.platform, { playlistId: playlistA.id, side: 'A' })" label="A" />
              <SongDownloadButton :target="makeDownloadTarget(row.pair.b, playlistB.platform, { playlistId: playlistB.id, side: 'B' })" label="B" />
            </td>
          </tr>

          <tr v-if="bottomSpacerHeight > 0" aria-hidden="true">
            <td colspan="5" :style="{ height: `${bottomSpacerHeight}px`, padding: 0 }" />
          </tr>

          <tr v-if="total === 0">
            <td colspan="5" class="px-3 py-10 text-center text-[13px] text-secondary">
              两个歌单没有共同曲目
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
