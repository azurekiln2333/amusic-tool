import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { compare } from '@music-tool/shared';
import type { CompareResult, MatchMode, Playlist } from '@music-tool/shared';

import { ApiError, fetchPlaylist, resolvePlaylist, streamPlaylist } from '@/api/client';
import type { FetchProgress } from '@/api/client';

/** 单个槽位（A / B）的状态 */
export type SlotStatus = 'idle' | 'resolving' | 'fetching' | 'ready' | 'error';

/** 槽位标识 */
export type SlotKey = 'a' | 'b';

/**
 * 一个歌单槽位的完整状态。
 *
 * 状态机：idle → resolving → fetching → ready | error
 *  - resolving：链接已提交，正在调 `/resolve` 拿平台 + id
 *  - fetching：已拿到 id，正在 SSE 流式抓取（带真实进度）
 */
export interface PlaylistSlot {
  status: SlotStatus;
  /** 用户输入的原始链接 */
  rawInput: string;
  /** 解析出的平台（resolving 成功后填充） */
  platform: Playlist['platform'] | null;
  /** 解析出的歌单 ID */
  id: string | null;
  /** 稳定展示用的进度百分比 0–100；idle 时为 0 */
  percent: number;
  /** 原始进度计数（fetched / total），用于文案「1234 / 4413」 */
  fetched: number;
  total: number;
  /** 抓取阶段，用于给进度条配一句人话 */
  phase: FetchProgress['phase'] | null;
  /** 抓到的歌单 */
  playlist: Playlist | null;
  /** 错误信息（message 已是中文，可直接渲染） */
  error: ApiError | null;
}

function createSlot(): PlaylistSlot {
  return {
    status: 'idle',
    rawInput: '',
    platform: null,
    id: null,
    percent: 0,
    fetched: 0,
    total: 0,
    phase: null,
    playlist: null,
    error: null,
  };
}

/** 进度阶段的文案（不用 emoji，纯文字） */
const PHASE_LABEL: Record<FetchProgress['phase'], string> = {
  meta: '读取歌单元信息',
  tracks: '抓取曲目列表',
  hydrating: '补齐歌曲详情',
};

/** 把 state 里的错误对象转成可渲染的结构，避免模板里碰 Error 实例 */
export interface SlotErrorView {
  code: string;
  message: string;
  retryable: boolean;
}

export const usePlaylistStore = defineStore('playlist', () => {
  // -------- state --------
  const slots = ref<Record<SlotKey, PlaylistSlot>>({ a: createSlot(), b: createSlot() });
  const mode = ref<MatchMode>('standard');
  /** 当前正在进行的流的取消函数（切换输入时先取消，避免竞态） */
  const cancelers = new Map<SlotKey, () => void>();
  /** 递增令牌：只有最新一次请求的结果会被接受，杜绝「先发的后到」覆盖 */
  const requestTokens = new Map<SlotKey, number>();

  const compareResult = ref<CompareResult | null>(null);
  const compareComputing = ref(false);

  // -------- getters --------
  const slotA = computed<PlaylistSlot>(() => slots.value.a);
  const slotB = computed<PlaylistSlot>(() => slots.value.b);

  /** 两侧都抓取完成才能比对（R4/design 9.4） */
  const canCompare = computed<boolean>(
    () => slots.value.a.status === 'ready' && slots.value.b.status === 'ready',
  );

  /** 任一槽位在忙碌（用于禁用整体操作） */
  const anyBusy = computed<boolean>(() => {
    const busy = (s: SlotStatus): boolean =>
      s === 'resolving' || s === 'fetching';
    return busy(slots.value.a.status) || busy(slots.value.b.status);
  });

  /** 当前槽位的错误视图 */
  function errorView(key: SlotKey): SlotErrorView | null {
    const error = slots.value[key].error;
    if (error === null) {
      return null;
    }
    return { code: error.code, message: error.message, retryable: error.retryable };
  }

  /** 进度阶段文案 */
  function phaseLabel(key: SlotKey): string {
    const phase = slots.value[key].phase;
    return phase === null ? '' : PHASE_LABEL[phase];
  }

  // -------- actions --------

  /** 取消某槽位正在进行的抓取 */
  function cancel(key: SlotKey): void {
    const canceler = cancelers.get(key);
    if (canceler !== undefined) {
      canceler();
      cancelers.delete(key);
    }
  }

  /** 重置槽位到 idle（清空链接也走这里） */
  function resetSlot(key: SlotKey): void {
    cancel(key);
    requestTokens.set(key, (requestTokens.get(key) ?? 0) + 1);
    slots.value[key] = createSlot();
  }

  /** 记录一次输入（仅存原始文本，不改状态机，交给 resolveLink 处理） */
  function setRawInput(key: SlotKey, value: string): void {
    slots.value[key].rawInput = value;
  }

  /**
   * 解析链接 → 抓取歌单（完整流程）。
   *
   * 失败时把中文错误写进槽位，UI 直接渲染，绝不抛到未捕获层。
   */
  async function loadSlot(key: SlotKey, rawInput: string): Promise<void> {
    const input = rawInput.trim();
    if (input.length === 0) {
      resetSlot(key);
      return;
    }

    // 换链接：先掐掉上一条流，再作废旧令牌，避免旧结果乱入
    cancel(key);
    const token = (requestTokens.get(key) ?? 0) + 1;
    requestTokens.set(key, token);
    const isStale = (): boolean => requestTokens.get(key) !== token;

    const slot = slots.value[key];
    slot.rawInput = input;
    slot.status = 'resolving';
    slot.error = null;
    slot.playlist = null;
    slot.platform = null;
    slot.id = null;
    slot.percent = 0;
    slot.fetched = 0;
    slot.total = 0;
    slot.phase = null;

    // 链接变化后旧的比对结果不再有效
    compareResult.value = null;

    let resolved;
    try {
      resolved = await resolvePlaylist(input);
    } catch (error) {
      if (isStale()) {
        return;
      }
      slot.status = 'error';
      slot.error =
        error instanceof ApiError
          ? error
          : new ApiError('INTERNAL_ERROR', '链接解析失败，请重试', 0);
      return;
    }

    if (isStale()) {
      return;
    }

    slot.platform = resolved.platform;
    slot.id = resolved.id;
    slot.status = 'fetching';

    await new Promise<void>((resolve) => {
      const canceler = streamPlaylist(resolved.platform, resolved.id, {
        onProgress: (progress) => {
          if (isStale()) {
            return;
          }
          slot.fetched = progress.fetched;
          slot.total = progress.total;
          slot.phase = progress.phase;
          slot.percent =
            progress.total > 0
              ? Math.min(100, Math.round((progress.fetched / progress.total) * 100))
              : 0;
        },
        onDone: (playlist) => {
          if (isStale()) {
            resolve();
            return;
          }
          slot.playlist = playlist;
          slot.status = 'ready';
          slot.percent = 100;
          slot.fetched = playlist.songs.length;
          slot.total = playlist.songs.length;
          slot.phase = null;
          slot.error = null;
          cancelers.delete(key);
          resolve();
        },
        onError: (error) => {
          if (isStale()) {
            resolve();
            return;
          }
          slot.status = 'error';
          slot.error = error;
          cancelers.delete(key);
          resolve();
        },
      });
      cancelers.set(key, canceler);
    });
  }

  /** 重新抓取（错误态的「重试」按钮） */
  function retry(key: SlotKey): Promise<void> {
    return loadSlot(key, slots.value[key].rawInput);
  }

  /**
   * 执行比对 —— **本地调用 shared 的 `compare`**（design.md 9.3）。
   *
   * 这里刻意不发网络请求：
   * 1. 模式切换要零延迟，请求会带来几百毫秒等待和 loading 闪烁；
   * 2. 前后端共用同一份算法（shared），结果与服务端 `/api/compare` 完全一致。
   */
  function runCompare(): void {
    const a = slots.value.a.playlist;
    const b = slots.value.b.playlist;
    if (a === null || b === null) {
      return;
    }

    compareComputing.value = true;
    try {
      compareResult.value = compare(a, b, mode.value);
    } finally {
      compareComputing.value = false;
    }
  }

  /** 切换匹配模式：仅更新 mode 并本地重算，无网络请求 */
  function setMode(next: MatchMode): void {
    if (mode.value === next) {
      return;
    }
    mode.value = next;
    if (compareResult.value !== null) {
      runCompare();
    }
  }

  /** 清空全部状态（「重新开始」按钮） */
  function resetAll(): void {
    resetSlot('a');
    resetSlot('b');
    compareResult.value = null;
    compareComputing.value = false;
  }

  /**
   * 非流式补抓（例如从 URL 直接进入、想跳过 SSE）。
   * 当前 UI 不暴露，保留给「后端已有缓存想秒回」的场景。
   */
  async function loadSlotDirect(key: SlotKey, platform: Playlist['platform'], id: string): Promise<void> {
    const token = (requestTokens.get(key) ?? 0) + 1;
    requestTokens.set(key, token);
    const slot = slots.value[key];
    slot.status = 'fetching';
    slot.phase = 'meta';
    try {
      const playlist = await fetchPlaylist(platform, id);
      if (requestTokens.get(key) !== token) {
        return;
      }
      slot.playlist = playlist;
      slot.platform = platform;
      slot.id = id;
      slot.status = 'ready';
      slot.percent = 100;
    } catch (error) {
      if (requestTokens.get(key) !== token) {
        return;
      }
      slot.status = 'error';
      slot.error =
        error instanceof ApiError
          ? error
          : new ApiError('INTERNAL_ERROR', '歌单抓取失败，请重试', 0);
    }
  }

  return {
    // state
    slots,
    mode,
    compareResult,
    compareComputing,
    // getters
    slotA,
    slotB,
    canCompare,
    anyBusy,
    // helpers
    errorView,
    phaseLabel,
    // actions
    setRawInput,
    loadSlot,
    loadSlotDirect,
    retry,
    resetSlot,
    resetAll,
    runCompare,
    setMode,
    cancel,
  };
});
