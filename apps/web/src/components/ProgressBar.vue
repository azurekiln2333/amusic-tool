<script setup lang="ts">
import { computed } from 'vue';

/**
 * ProgressBar —— 抓取进度（R1.7 / AC10）。
 *
 * 主色 `primary` 用于填充条（design.md 9.2：主色仅用于主按钮 / 进度条 / 选中态 / 交集数字）。
 * 轨道用 `surface-container-high`，高度 2px（细线，符合「细描边、克制」的语言）。
 * 轨道和填充采用 MD3 full，细进度条端部圆润。
 */

const props = withDefaults(
  defineProps<{
    /** 0–100 */
    percent: number;
    /** 是否处于不确定态（总数为 0 时） */
    indeterminate?: boolean;
    /** 高度档位 */
    size?: 'thin' | 'md';
  }>(),
  { indeterminate: false, size: 'thin' },
);

const clamped = computed<number>(() => Math.max(0, Math.min(100, props.percent)));
const heightClass = computed<string>(() => (props.size === 'md' ? 'h-1.5' : 'h-0.5'));
</script>

<template>
  <div
    class="w-full overflow-hidden rounded-full bg-surface-container-high"
    :class="heightClass"
    role="progressbar"
    :aria-valuenow="indeterminate ? undefined : Math.round(clamped)"
    aria-valuemin="0"
    aria-valuemax="100"
  >
    <div
      v-if="indeterminate"
      class="h-full w-1/3 animate-pulse rounded-full bg-primary"
    />
    <div
      v-else
      class="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
      :style="{ width: `${clamped}%` }"
    />
  </div>
</template>
