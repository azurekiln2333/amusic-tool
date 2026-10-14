<script setup lang="ts">
import { computed } from 'vue';

/**
 * UiIcon —— 线性 SVG 图标（design.md 9.2）。
 *
 * 硬性约束：
 * - **禁止 emoji 作图标**，全部用内联 SVG path
 * - `stroke-width: 1.5`、`stroke: currentColor`、`fill: none`
 * - 24×24 viewBox（Feather 风格），与主站 MD3 的弱化描边语言一致
 *
 * 新增图标只需往 `PATHS` 里加一条 path 的 `d`，不要在调用处内联 SVG。
 */

export type IconName =
  | 'link'
  | 'search'
  | 'music'
  | 'list'
  | 'download'
  | 'sun'
  | 'moon'
  | 'monitor'
  | 'check'
  | 'alert'
  | 'close'
  | 'refresh'
  | 'arrow-right'
  | 'layers'
  | 'table'
  | 'chevron-down'
  | 'copy'
  | 'info'
  | 'apple'
  | 'window';

/** 单条 path 的 d。所有图标统一 24×24，线性描边 */
const PATHS: Record<IconName, string> = {
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35',
  music: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42',
  moon: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z',
  monitor: 'M3 4h18v12H3zM8 20h8M12 16v4',
  check: 'M20 6L9 17l-5-5',
  alert: 'M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
  close: 'M18 6L6 18M6 6l12 12',
  refresh: 'M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15',
  'arrow-right': 'M5 12h14M12 5l7 7-7 7',
  layers: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  table: 'M3 5h18v14H3zM3 10h18M9 10v9M15 10v9',
  'chevron-down': 'M6 9l6 6 6-6',
  copy: 'M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16v-4M12 8h.01',
  apple: 'M12 2v20M2 12h20',
  window: 'M4 4h16v16H4zM4 9h16',
};

const props = withDefaults(
  defineProps<{
    name: IconName;
    /** 像素尺寸，默认 16（正文内小图标） */
    size?: number | string;
  }>(),
  { size: 16 },
);

const dimension = computed<string>(() =>
  typeof props.size === 'number' ? `${props.size}px` : props.size,
);
</script>

<template>
  <svg
    :width="dimension"
    :height="dimension"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    class="shrink-0"
  >
    <path :d="PATHS[name]" />
  </svg>
</template>
