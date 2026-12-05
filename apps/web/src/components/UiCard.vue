<script setup lang="ts">
/**
 * UiCard —— 内容容器（design.md 9.2）。
 *
 * 视觉语言：`bg-surface-container-lowest` 底 + `border-outline-variant` 细描边，
 * **不用阴影**（主站也是细描边分隔而非 elevation 阴影）。
 * 卡片使用 MD3 medium（12px）形状，标题用 Manrope。
 */
withDefaults(
  defineProps<{
    title?: string;
    /** 标题下方的一句话说明 */
    description?: string;
    /** 紧凑内边距（表格卡片等） */
    dense?: boolean;
    /** 内容区不额外加内边距（需要铺满的表格场景） */
    flush?: boolean;
  }>(),
  { title: undefined, description: undefined, dense: false, flush: false },
);
</script>

<template>
  <section
    class="rounded-card border border-outline-variant bg-surface-container-lowest"
  >
    <header
      v-if="title || $slots.header || $slots.actions"
      class="flex items-start justify-between gap-4 border-b border-outline-variant/20"
      :class="dense ? 'px-4 py-3' : 'px-5 py-4'"
    >
      <div class="min-w-0">
        <slot name="header">
          <h2 class="truncate font-headline text-base font-bold text-on-surface">
            {{ title }}
          </h2>
          <p v-if="description" class="mt-1 text-[13px] leading-relaxed text-secondary">
            {{ description }}
          </p>
        </slot>
      </div>
      <div v-if="$slots.actions" class="flex shrink-0 items-center gap-2">
        <slot name="actions" />
      </div>
    </header>

    <div :class="flush ? '' : dense ? 'p-4' : 'p-5'">
      <slot />
    </div>

    <footer
      v-if="$slots.footer"
      class="border-t border-outline-variant/20"
      :class="dense ? 'px-4 py-3' : 'px-5 py-4'"
    >
      <slot name="footer" />
    </footer>
  </section>
</template>
