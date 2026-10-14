<script setup lang="ts">
import { computed } from 'vue';

import type { CompareResult } from '@music-tool/shared';

/**
 * StatBar —— 比对统计摘要（R3.5）。
 *
 * 视觉：一行等宽格子，用 `divide-x divide-outline-variant/20` 做细线分隔，
 * 不用卡片嵌套卡片。**只有「交集」数字用主色 `primary`**，
 * 其余全部走中性灰阶 —— 这是 design.md 9.2「主色克制使用」的落点。
 */

const props = defineProps<{ stats: CompareResult['stats'] }>();

interface StatCell {
  label: string;
  value: number | string;
  /** 是否使用主色 */
  accent: boolean;
  hint?: string;
}

const cells = computed<StatCell[]>(() => [
  { label: 'A 侧曲目', value: props.stats.totalA, accent: false },
  { label: 'B 侧曲目', value: props.stats.totalB, accent: false },
  { label: '交集', value: props.stats.both, accent: true, hint: '两侧都存在' },
  { label: '仅 A 有', value: props.stats.onlyA, accent: false, hint: '只在第一个歌单' },
  { label: '仅 B 有', value: props.stats.onlyB, accent: false, hint: '只在第二个歌单' },
  {
    label: '覆盖率',
    value: `${(props.stats.coverage * 100).toFixed(1)}%`,
    accent: false,
    hint: '交集 / 较大歌单',
  },
]);
</script>

<template>
  <div
    class="grid grid-cols-2 divide-y divide-outline-variant/20 rounded-lg border border-outline-variant bg-surface-container-lowest sm:grid-cols-3 lg:grid-cols-6 lg:divide-y-0 lg:divide-x"
  >
    <div
      v-for="cell in cells"
      :key="cell.label"
      class="px-4 py-3"
    >
      <p class="font-body text-[11px] uppercase tracking-wide text-secondary">
        {{ cell.label }}
      </p>
      <p
        class="mt-1 font-headline text-xl font-bold tabular-nums"
        :class="cell.accent ? 'text-primary' : 'text-on-surface'"
      >
        {{ cell.value }}
      </p>
      <p v-if="cell.hint" class="mt-0.5 text-[11px] text-outline">
        {{ cell.hint }}
      </p>
    </div>
  </div>
</template>
