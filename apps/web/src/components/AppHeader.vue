<script setup lang="ts">
import UiIcon from './UiIcon.vue';

/**
 * AppHeader —— 顶部应用栏（design.md 9.1）。
 *
 * 视觉：`bg-surface-container-lowest` + 底部 1px 细描边，无阴影。
 * 深色模式切换按钮是三段式（浅色 / 深色 / 跟随系统），用线性 SVG，不用 emoji。
 */

const props = defineProps<{
  preference: 'light' | 'dark' | 'system';
}>();

const emit = defineEmits<{
  (e: 'set-preference', value: 'light' | 'dark' | 'system'): void;
  (e: 'reset'): void;
}>();

const THEME_OPTIONS: ReadonlyArray<{
  value: 'light' | 'dark' | 'system';
  label: string;
  icon: 'sun' | 'moon' | 'monitor';
}> = [
  { value: 'light', label: '浅色', icon: 'sun' },
  { value: 'dark', label: '深色', icon: 'moon' },
  { value: 'system', label: '跟随系统', icon: 'monitor' },
];
</script>

<template>
  <header
    class="sticky top-0 z-30 border-b border-outline-variant bg-surface-container-lowest"
  >
    <div class="mx-auto flex h-14 max-w-[1600px] items-center justify-between gap-4 px-6">
      <!-- 品牌：线性 SVG 标记 + Manrope 标题 -->
      <div class="flex items-center gap-2.5">
        <span
          class="flex h-7 w-7 items-center justify-center rounded-chip border border-outline-variant text-primary"
        >
          <UiIcon name="music" :size="15" />
        </span>
        <div class="leading-tight">
          <h1 class="font-headline text-[15px] font-bold tracking-tight text-on-surface">
            歌单比对
          </h1>
          <p class="text-[11px] text-secondary">QQ音乐 / 网易云 跨平台差异分析</p>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <button
          type="button"
          class="inline-flex h-8 items-center gap-1.5 rounded-button border border-outline-variant px-2.5 font-body text-[12px] text-on-surface-variant transition-colors hover:bg-surface-container-low hover:text-on-surface"
          @click="emit('reset')"
        >
          <UiIcon name="refresh" :size="13" />
          重新开始
        </button>

        <!-- 主题切换：分段控件 -->
        <div
          class="inline-flex overflow-hidden rounded-segmented border border-outline-variant"
          role="radiogroup"
          aria-label="外观主题"
        >
          <button
            v-for="option in THEME_OPTIONS"
            :key="option.value"
            type="button"
            role="radio"
            :aria-checked="preference === option.value"
            :title="option.label"
            class="flex h-8 w-8 items-center justify-center border-r border-outline-variant transition-colors last:border-r-0"
            :class="
              preference === option.value
                ? 'bg-surface-container text-primary'
                : 'text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface'
            "
            @click="emit('set-preference', option.value)"
          >
            <UiIcon :name="option.icon" :size="14" />
          </button>
        </div>
      </div>
    </div>
  </header>
</template>
