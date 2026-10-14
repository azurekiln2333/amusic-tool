<script setup lang="ts">
import { computed } from 'vue';

import UiIcon from './UiIcon.vue';
import type { IconName } from './UiIcon.vue';

/**
 * UiButton —— 三种变体（design.md 9.2）。
 *
 * - `filled`   ：bg-primary / text-on-primary —— 主操作，**全局唯一主色用法之一**
 * - `outlined` ：透明底 + border-outline-variant —— 次要操作
 * - `text`     ：无描边无底色 —— 三级操作 / 行内操作
 *
 * 圆角固定 `rounded`（0.125rem）。禁止胶囊形按钮（主站语言中不存在 pill 形态）。
 */

const props = withDefaults(
  defineProps<{
    variant?: 'filled' | 'outlined' | 'text';
    size?: 'sm' | 'md';
    type?: 'button' | 'submit';
    disabled?: boolean;
    loading?: boolean;
    /** 前置线性 SVG 图标；不用图标时传 undefined，绝不传 emoji 字符 */
    icon?: IconName;
    block?: boolean;
  }>(),
  {
    variant: 'outlined',
    size: 'md',
    type: 'button',
    disabled: false,
    loading: false,
    icon: undefined,
    block: false,
  },
);

const emit = defineEmits<{ (e: 'click', event: MouseEvent): void }>();

const isInert = computed<boolean>(() => props.disabled || props.loading);

/** 变体类 —— 只组合已在 tailwind.config.ts 定义的令牌色 */
const variantClass = computed<string>(() => {
  if (props.variant === 'filled') {
    return 'bg-primary text-on-primary border border-primary hover:bg-surface-tint active:bg-primary';
  }
  if (props.variant === 'text') {
    return 'bg-transparent text-on-surface-variant border border-transparent hover:text-on-surface hover:bg-surface-container';
  }
  return 'bg-transparent text-on-surface border border-outline-variant hover:bg-surface-container-low hover:border-outline';
});

const sizeClass = computed<string>(() =>
  props.size === 'sm' ? 'h-8 px-3 text-[13px] gap-1.5' : 'h-10 px-4 text-sm gap-2',
);

function onClick(event: MouseEvent): void {
  if (isInert.value) {
    event.preventDefault();
    return;
  }
  emit('click', event);
}
</script>

<template>
  <button
    :type="type"
    :disabled="isInert"
    class="inline-flex items-center justify-center whitespace-nowrap rounded border font-body font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45"
    :class="[variantClass, sizeClass, block ? 'w-full' : '']"
    @click="onClick"
  >
    <!-- loading 时用旋转的线性图标，不用 spinner 图片 -->
    <UiIcon
      v-if="loading"
      name="refresh"
      :size="size === 'sm' ? 13 : 15"
      class="animate-spin"
    />
    <UiIcon v-else-if="icon" :name="icon" :size="size === 'sm' ? 13 : 15" />
    <slot />
  </button>
</template>
