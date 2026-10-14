<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import type { Platform } from '@music-tool/shared';

import UiButton from './UiButton.vue';
import UiIcon from './UiIcon.vue';
import UiInput from './UiInput.vue';
import type { SlotErrorView, PlaylistSlot } from '@/stores/playlist';

/**
 * LinkInput —— 单链接输入 + 平台识别 + 错误提示（R1.3 / R4.6 / design.md 9.4）。
 *
 * 交互：
 * - 失焦 / 回车时立即调用 store 的 `loadSlot`（内部走 `/resolve` + SSE 抓取）
 * - 解析出平台后展示平台徽标（纯文字 + 细描边，**不用 emoji、不用品牌色块**）
 * - 识别失败时输入框转 error 色 + 下方红字提示（AC7）
 *
 * 本地即时预判平台（纯正则，不发请求）用于「粘贴即识别」的即时反馈，
 * 最终以后端 `/resolve` 的结果为准（后端记录了权威解析逻辑，避免前后端规则漂移）。
 */

const props = withDefaults(
  defineProps<{
    /** 槽位标识，用于标识 A/B */
    slotKey: 'a' | 'b';
    slot: PlaylistSlot;
    error: SlotErrorView | null;
    /** 进度阶段文案 */
    phaseLabel: string;
    /** 标题，如「歌单 A」 */
    label: string;
    placeholder?: string;
  }>(),
  { placeholder: '粘贴 QQ音乐 / 网易云歌单分享链接' },
);

const emit = defineEmits<{
  (e: 'submit', value: string): void;
  (e: 'retry'): void;
  (e: 'clear'): void;
}>();

const draft = ref<string>(props.slot.rawInput);

// 外部状态变化（重试、清空、从历史恢复）时同步回输入框
watch(
  () => props.slot.rawInput,
  (next) => {
    if (next !== draft.value) {
      draft.value = next;
    }
  },
);

/** 本地正则预判平台 —— 仅用于即时徽标，权威结果来自后端 */
const guessedPlatform = computed<Platform | null>(() => {
  const value = draft.value.trim();
  if (value.length === 0) {
    return null;
  }
  if (/y\.qq\.com|qq\.com\/.*taoge|qq\.com\/n\/ryqq/i.test(value)) {
    return 'qq';
  }
  if (/music\.163\.com|163cn\.tv/i.test(value)) {
    return 'netease';
  }
  // 裸数字无法区分平台，交给后端
  return null;
});

/** 已确认的平台（优先用后端解析结果） */
const confirmedPlatform = computed<Platform | null>(() => props.slot.platform);

const PLATFORM_LABEL: Record<Platform, string> = {
  qq: 'QQ音乐',
  netease: '网易云音乐',
};

const badgeLabel = computed<string | null>(() => {
  const platform = confirmedPlatform.value ?? guessedPlatform.value;
  return platform === null ? null : PLATFORM_LABEL[platform];
});

/** 徽标是否已由后端确认（未确认时用弱化样式区分） */
const badgeConfirmed = computed<boolean>(() => confirmedPlatform.value !== null);

const busy = computed<boolean>(
  () => props.slot.status === 'resolving' || props.slot.status === 'fetching',
);

const isInvalid = computed<boolean>(() => props.error !== null);

/** 输入为空时允许清空 */
const canSubmit = computed<boolean>(() => draft.value.trim().length > 0 && !busy.value);

function submit(): void {
  const value = draft.value.trim();
  if (value.length === 0 || busy.value) {
    return;
  }
  emit('submit', value);
}

function clear(): void {
  draft.value = '';
  emit('clear');
}

defineExpose({ focus: () => undefined });
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between gap-3">
      <label class="font-headline text-sm font-bold text-on-surface" :for="`link-input-${slotKey}`">
        {{ label }}
      </label>

      <!-- 平台徽标：细描边小标签，不是彩色胶囊 -->
      <span
        v-if="badgeLabel"
        class="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-body text-[11px]"
        :class="
          badgeConfirmed
            ? 'border-outline-variant bg-surface-container-low text-on-surface-variant'
            : 'border-outline-variant/50 text-outline'
        "
      >
        <UiIcon name="music" :size="11" />
        {{ badgeLabel }}
        <template v-if="badgeConfirmed && slot.id">
          <span class="text-outline">·</span>
          <span class="tabular-nums">{{ slot.id }}</span>
        </template>
      </span>
    </div>

    <div class="flex items-stretch gap-2">
      <div class="min-w-0 flex-1">
        <UiInput
          :model-value="draft"
          :placeholder="placeholder"
          :invalid="isInvalid"
          :disabled="busy"
          icon-left="link"
          @update:model-value="draft = $event"
          @enter="submit"
          @blur="submit"
        >
          <template #suffix>
            <button
              v-if="draft.length > 0 && !busy"
              type="button"
              class="text-outline transition-colors hover:text-on-surface"
              aria-label="清空输入"
              @click="clear"
            >
              <UiIcon name="close" :size="13" />
            </button>
          </template>
        </UiInput>
      </div>

      <UiButton
        variant="filled"
        :loading="slot.status === 'resolving'"
        :disabled="!canSubmit"
        icon="search"
        @click="submit"
      >
        识别
      </UiButton>
    </div>

    <!-- 状态行：忙碌时显示阶段 + 计数，出错时显示红字 -->
    <div class="min-h-[20px] text-[12px] leading-5">
      <p v-if="busy" class="flex items-center gap-2 text-secondary">
        <UiIcon name="refresh" :size="12" class="animate-spin" />
        <span>{{ phaseLabel || '正在解析链接' }}</span>
        <span v-if="slot.total > 0" class="tabular-nums text-outline">
          {{ slot.fetched }} / {{ slot.total }}
        </span>
      </p>

      <p v-else-if="error" class="flex items-start gap-1.5 text-error">
        <UiIcon name="alert" :size="13" class="mt-0.5" />
        <span class="flex-1">{{ error.message }}</span>
        <button
          v-if="error.retryable"
          type="button"
          class="ml-1 shrink-0 border-b border-error/40 font-medium hover:border-error"
          @click="emit('retry')"
        >
          重试
        </button>
      </p>

      <p v-else-if="slot.status === 'ready'" class="flex items-center gap-1.5 text-secondary">
        <UiIcon name="check" :size="13" />
        <span>已抓取 {{ slot.playlist?.songs.length ?? 0 }} 首</span>
      </p>
    </div>
  </div>
</template>
