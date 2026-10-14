<script setup lang="ts">
import { computed } from 'vue';

import type { MatchMode } from '@music-tool/shared';

import UiIcon from './UiIcon.vue';

/**
 * MatchModeSelect —— 三种匹配模式切换（R3.3 / design.md 9.4）。
 *
 * 注意：关键：切换**不发网络请求**。
 * 只 emit `update:modelValue`，由 store 用 shared 的 `compare()` 本地重算（design.md 9.3）。
 *
 * 视觉：分段控件（segmented control）；选中态用 `border-primary text-primary`
 * + `bg-primary/5` 之类的克制强调，而不是整块实心主色（避免主色滥用）。
 * 圆角 `rounded`（0.125rem），保持直角感，不使用胶囊形态。
 */

const props = defineProps<{ modelValue: MatchMode }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: MatchMode): void }>();

interface ModeOption {
  value: MatchMode;
  label: string;
  /** 一句话规则说明，直接展示给用户，避免"严格/标准/宽松"含义不明 */
  rule: string;
}

const OPTIONS: readonly ModeOption[] = [
  { value: 'strict', label: '严格', rule: '曲名 + 全部歌手一致，且时长差 ≤ 5 秒' },
  { value: 'standard', label: '标准', rule: '曲名 + 主歌手一致（默认）' },
  { value: 'loose', label: '宽松', rule: '仅曲名一致' },
];

const active = computed<ModeOption>(
  () => OPTIONS.find((option) => option.value === props.modelValue) ?? OPTIONS[1]!,
);
</script>

<template>
  <div class="flex flex-wrap items-center gap-4">
    <div
      class="inline-flex overflow-hidden rounded border border-outline-variant bg-surface-container-lowest"
      role="radiogroup"
      aria-label="匹配模式"
    >
      <button
        v-for="option in OPTIONS"
        :key="option.value"
        type="button"
        role="radio"
        :aria-checked="option.value === modelValue"
        class="h-9 border-r border-outline-variant px-4 font-body text-[13px] font-medium transition-colors last:border-r-0"
        :class="
          option.value === modelValue
            ? 'bg-surface-container text-primary'
            : 'text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface'
        "
        @click="emit('update:modelValue', option.value)"
      >
        <span class="inline-flex items-center gap-1.5">
          <UiIcon v-if="option.value === modelValue" name="check" :size="13" />
          {{ option.label }}
        </span>
      </button>
    </div>

    <!-- 当前模式的规则说明：让用户明确知道「严格/宽松」到底差在哪 -->
    <p class="text-[12px] leading-relaxed text-secondary">
      匹配规则：{{ active.rule }}
      <span class="ml-1 text-outline">（本地即时重算，不重新抓取）</span>
    </p>
  </div>
</template>
