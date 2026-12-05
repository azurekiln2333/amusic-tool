<script setup lang="ts">
import { computed } from 'vue';

import UiIcon from './UiIcon.vue';
import type { IconName } from './UiIcon.vue';

/**
 * UiInput —— 文本输入（design.md 9.2）。
 *
 * 描边 `outline-variant`，聚焦切 `primary`（主色克制使用之一：仅聚焦态描边）。
 * Outlined 输入框使用 MD3 extra-small（4px）；右侧可放图标或插槽。
 */

const props = withDefaults(
  defineProps<{
    modelValue: string;
    placeholder?: string;
    /** 错误态：描边与文字转 error 色 */
    invalid?: boolean;
    disabled?: boolean;
    /** 输入框右侧的线性图标 */
    iconRight?: IconName;
    iconLeft?: IconName;
    size?: 'sm' | 'md';
  }>(),
  {
    placeholder: '',
    invalid: false,
    disabled: false,
    iconRight: undefined,
    iconLeft: undefined,
    size: 'md',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'enter'): void;
  (e: 'blur'): void;
}>();

const sizeClass = computed<string>(() => (props.size === 'sm' ? 'h-8 text-[13px]' : 'h-10 text-sm'));

function onInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    emit('update:modelValue', target.value);
  }
}
</script>

<template>
  <div
    class="flex w-full items-center gap-2 rounded-field border bg-surface-container-lowest px-3 transition-colors"
    :class="[
      sizeClass,
      invalid
        ? 'border-error'
        : 'border-outline-variant focus-within:border-primary',
      disabled ? 'opacity-50' : '',
    ]"
  >
    <UiIcon v-if="iconLeft" :name="iconLeft" :size="15" class="text-outline" />
    <input
      :value="modelValue"
      :placeholder="placeholder"
      :disabled="disabled"
      class="min-w-0 flex-1 border-0 bg-transparent font-body outline-none placeholder:text-outline"
      :class="invalid ? 'text-error' : 'text-on-surface'"
      type="text"
      spellcheck="false"
      autocomplete="off"
      @input="onInput"
      @keydown.enter="emit('enter')"
      @blur="emit('blur')"
    />
    <slot name="suffix">
      <UiIcon v-if="iconRight" :name="iconRight" :size="15" class="text-outline" />
    </slot>
  </div>
</template>
