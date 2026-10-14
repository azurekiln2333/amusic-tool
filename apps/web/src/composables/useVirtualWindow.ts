import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ComputedRef, Ref } from 'vue';

/**
 * useVirtualWindow —— 定高行窗口化的公共逻辑。
 *
 * 抽出来是为了让 `SongTable` / `VirtualList` / `VirtualPairList` 三个组件共用同一套
 * 窗口计算 + rAF 节流 + ResizeObserver 逻辑，避免三份手写实现出现行为漂移
 * （例如某一份忘了取消 rAF，或某一份的 overscan 口径不同）。
 *
 * ## 为什么这是 O(1) 而不是 O(n)
 * 组件只渲染 `[startIndex, endIndex)` 区间的行：
 * - `startIndex = scrollTop / rowHeight - overscan`
 * - `endIndex   = startIndex + ceil(viewportHeight / rowHeight) + 2 * overscan`
 * 两者都与 `total` 无关，因此 4413 行的歌单和 10 行的歌单渲染的 DOM 数量相同（约 40 个 `<tr>`）。
 *
 * ## 关键性能约定
 * 1. `scrollTop` 更新走 `requestAnimationFrame` 节流 —— 高频滚动不会触发重复渲染。
 * 2. **绝不调用 `items.slice()`**。slice 会为每次滚动创建长度为 n 的新数组，
 *    使 Vue 的 diff 退化为 O(n)。调用方按绝对索引直接取原数组元素。
 * 3. 行高必须固定（`rowHeight` 常量）。动态测高会强制同步布局（layout thrashing），
 *    是虚拟列表最常见的性能陷阱。
 *
 * @param total  数据总条数（响应式）
 * @param options.rowHeight   行高 px，必须与 CSS 中的行高一致
 * @param options.viewportHeight  行区域可用高度 px（不含表头）
 * @param options.overscan    上下额外渲染的行数
 * @param options.headerHeight 表头高度 px（sticky 表头占位）
 */
export interface VirtualWindowOptions {
  rowHeight?: number;
  viewportHeight?: number;
  overscan?: number;
  headerHeight?: number;
  /** 默认可用高度（未测量到 DOM 高度前使用） */
  fallbackHeight?: number;
}

export interface VirtualWindow {
  /** 滚动容器 ref，必须绑到模板上的 `ref="viewport"` */
  viewport: Ref<HTMLDivElement | null>;
  /** 窗口起始索引（含 overscan） */
  startIndex: ComputedRef<number>;
  /** 窗口结束索引（不含） */
  endIndex: ComputedRef<number>;
  /** 上占位高度 px */
  topSpacerHeight: ComputedRef<number>;
  /** 下占位高度 px */
  bottomSpacerHeight: ComputedRef<number>;
  /** 「1–40 / 4413」文案 */
  rangeLabel: ComputedRef<string>;
  /** 跳到指定行（0 基） */
  scrollToIndex: (index: number) => void;
  /** 回到顶部 */
  scrollToTop: () => void;
}

export function useVirtualWindow(
  total: Ref<number> | ComputedRef<number>,
  options: VirtualWindowOptions = {},
): VirtualWindow {
  const rowHeight = options.rowHeight ?? 32;
  const overscan = options.overscan ?? 8;
  const headerHeight = options.headerHeight ?? 33;

  const viewport = ref<HTMLDivElement | null>(null);
  const scrollTop = ref(0);
  const measuredHeight = ref<number>(options.viewportHeight ?? options.fallbackHeight ?? 400);

  // ---- 滚动：rAF 节流 ----
  let rafHandle = 0;

  function onScroll(): void {
    if (rafHandle !== 0) {
      return;
    }
    rafHandle = requestAnimationFrame(() => {
      rafHandle = 0;
      const element = viewport.value;
      if (element !== null) {
        // 读 scrollTop 不会触发布局重排：浏览器已在合成阶段算好
        scrollTop.value = element.scrollTop;
      }
    });
  }

  // ---- 尺寸变化：ResizeObserver ----
  let observer: ResizeObserver | null = null;

  onMounted(() => {
    const element = viewport.value;
    if (element === null) {
      return;
    }
    element.addEventListener('scroll', onScroll, { passive: true });

    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry !== undefined) {
          measuredHeight.value = Math.max(0, entry.contentRect.height - headerHeight);
        }
      });
      observer.observe(element);
    }
  });

  onBeforeUnmount(() => {
    if (rafHandle !== 0) {
      cancelAnimationFrame(rafHandle);
      rafHandle = 0;
    }
    viewport.value?.removeEventListener('scroll', onScroll);
    observer?.disconnect();
    observer = null;
  });

  // 数据源变化（换歌单 / 改筛选）时回到顶部，避免停在一个越界的 scrollTop
  watch(total, () => {
    scrollToTop();
  });

  const startIndex = computed<number>(() => {
    const raw = Math.floor(scrollTop.value / rowHeight) - overscan;
    return Math.max(0, raw);
  });

  const endIndex = computed<number>(() => {
    const visible = Math.ceil(measuredHeight.value / rowHeight);
    const raw = startIndex.value + visible + overscan * 2;
    return Math.min(total.value, raw);
  });

  const topSpacerHeight = computed<number>(() => startIndex.value * rowHeight);

  const bottomSpacerHeight = computed<number>(() =>
    Math.max(0, (total.value - endIndex.value) * rowHeight),
  );

  const rangeLabel = computed<string>(() => {
    if (total.value === 0) {
      return '0 / 0';
    }
    return `${startIndex.value + 1}–${endIndex.value} / ${total.value}`;
  });

  function scrollToIndex(index: number): void {
    const element = viewport.value;
    if (element === null || total.value === 0) {
      return;
    }
    const target = Math.max(0, Math.min(index, total.value - 1));
    element.scrollTop = target * rowHeight;
  }

  function scrollToTop(): void {
    const element = viewport.value;
    if (element !== null && element.scrollTop !== 0) {
      element.scrollTop = 0;
    }
    scrollTop.value = 0;
  }

  return {
    viewport,
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
    rangeLabel,
    scrollToIndex,
    scrollToTop,
  };
}

/** 秒 → `m:ss`，表格共用的时长格式化（0 或负数显示破折号） */
export function formatDuration(seconds: number): string {
  if (seconds <= 0) {
    return '—';
  }
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
