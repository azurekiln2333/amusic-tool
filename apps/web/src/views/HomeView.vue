<script setup lang="ts">
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';

import type { MatchMode, Platform } from '@music-tool/shared';

import CompareView from '@/components/CompareView.vue';
import LinkInput from '@/components/LinkInput.vue';
import PlaylistPanel from '@/components/PlaylistPanel.vue';
import UiButton from '@/components/UiButton.vue';
import UiIcon from '@/components/UiIcon.vue';
import { downloadCompareExport } from '@/api/client';
import { usePlaylistStore } from '@/stores/playlist';

/**
 * HomeView —— 单页三步主流程（R4.2）。
 *
 * ① 输入两个链接 → ② 抓取预览 → ③ 比对结果
 *
 * 步骤状态由 store 推导，不做「手动下一步」按钮 —— 用户粘贴完两个链接，
 * 抓取进度自动展示；两侧都 ready 后「开始比对」才可点（design.md 9.4）。
 */

const store = usePlaylistStore();
const { slotA, slotB, mode, compareResult, canCompare, anyBusy } = storeToRefs(store);

const errorA = computed(() => store.errorView('a'));
const errorB = computed(() => store.errorView('b'));
const phaseA = computed(() => store.phaseLabel('a'));
const phaseB = computed(() => store.phaseLabel('b'));

/** 当前处于第几步，用于顶部步骤指示 */
const currentStep = computed<1 | 2 | 3>(() => {
  if (compareResult.value !== null) {
    return 3;
  }
  if (slotA.value.status !== 'idle' || slotB.value.status !== 'idle') {
    return 2;
  }
  return 1;
});

const STEPS: ReadonlyArray<{ step: 1 | 2 | 3; label: string; hint: string }> = [
  { step: 1, label: '输入链接', hint: '粘贴两张歌单' },
  { step: 2, label: '抓取预览', hint: '核对曲目' },
  { step: 3, label: '比对结果', hint: '查看差异并导出' },
];

/** 比对结果区锚点：比对完成后滚动过去，避免用户以为没反应 */
const resultAnchor = ref<HTMLDivElement | null>(null);

function handleSubmit(key: 'a' | 'b', value: string): void {
  void store.loadSlot(key, value);
}

function handleRetry(key: 'a' | 'b'): void {
  void store.retry(key);
}

function handleClear(key: 'a' | 'b'): void {
  store.resetSlot(key);
}

/**
 * 单歌单导出：直接开新标签指向后端的 GET export 接口。
 * 走浏览器原生下载（保留后端 `Content-Disposition` 的中文文件名），
 * 不用 fetch + Blob（会把 590KB 结果读进内存且丢失文件名）。
 */
function handlePlaylistExport(payload: {
  platform: Platform;
  id: string;
  format: 'csv' | 'xlsx';
}): void {
  const url = `/api/playlist/${encodeURIComponent(payload.platform)}/${encodeURIComponent(
    payload.id,
  )}/export?format=${payload.format}`;
  window.open(url, '_blank', 'noopener');
}

/** 比对结果导出：POST + 隐藏表单，见 api/client.ts 的说明 */
function handleCompareExport(format: 'csv' | 'xlsx'): void {
  const a = slotA.value.playlist;
  const b = slotB.value.playlist;
  if (a === null || b === null) {
    return;
  }
  downloadCompareExport(
    { platform: a.platform, id: a.id },
    { platform: b.platform, id: b.id },
    mode.value,
    format,
  );
}

function handleModeChange(next: MatchMode): void {
  store.setMode(next);
}

function startCompare(): void {
  store.runCompare();
  // 等 DOM 更新后滚到结果区
  void Promise.resolve().then(() => {
    resultAnchor.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function resetAll(): void {
  store.resetAll();
}
</script>

<template>
  <div class="mx-auto flex max-w-[1600px] flex-col gap-6 px-6 py-6">
    <!-- ========== 步骤指示 ========== -->
    <nav aria-label="流程步骤">
      <ol class="flex flex-wrap items-stretch gap-0">
        <li
          v-for="(item, index) in STEPS"
          :key="item.step"
          class="flex items-center"
          :class="index < STEPS.length - 1 ? 'flex-1' : ''"
        >
          <div class="flex items-center gap-2.5 px-4 py-2">
            <span
              class="flex h-6 w-6 items-center justify-center rounded border font-body text-[12px] font-medium tabular-nums"
              :class="
                currentStep === item.step
                  ? 'border-primary bg-primary text-on-primary'
                  : currentStep > item.step
                    ? 'border-outline-variant bg-surface-container text-on-surface-variant'
                    : 'border-outline-variant text-outline'
              "
            >
              <UiIcon v-if="currentStep > item.step" name="check" :size="12" />
              <template v-else>{{ item.step }}</template>
            </span>
            <div class="leading-tight">
              <p
                class="font-headline text-[13px] font-bold"
                :class="currentStep >= item.step ? 'text-on-surface' : 'text-outline'"
              >
                {{ item.label }}
              </p>
              <p class="text-[11px] text-secondary">{{ item.hint }}</p>
            </div>
          </div>
          <div
            v-if="index < STEPS.length - 1"
            class="h-px flex-1 bg-outline-variant/40"
            aria-hidden="true"
          />
        </li>
      </ol>
    </nav>

    <!-- ========== ① 输入 ========== -->
    <section
      class="grid gap-6 rounded-lg border border-outline-variant bg-surface-container-lowest p-5 lg:grid-cols-2"
      aria-labelledby="step-input-heading"
    >
      <h2 id="step-input-heading" class="sr-only">输入歌单链接</h2>

      <LinkInput
        slot-key="a"
        label="歌单 A"
        :slot="slotA"
        :error="errorA"
        :phase-label="phaseA"
        @submit="handleSubmit('a', $event)"
        @retry="handleRetry('a')"
        @clear="handleClear('a')"
      />
      <LinkInput
        slot-key="b"
        label="歌单 B"
        :slot="slotB"
        :error="errorB"
        :phase-label="phaseB"
        @submit="handleSubmit('b', $event)"
        @retry="handleRetry('b')"
        @clear="handleClear('b')"
      />

      <div
        class="flex flex-wrap items-center justify-between gap-3 border-t border-outline-variant/20 pt-4 lg:col-span-2"
      >
        <p class="text-[12px] leading-relaxed text-secondary">
          支持 QQ音乐短链 / 长链、网易云歌单链接。请粘贴完整分享链接 —— 两平台歌单 ID 均为数字且会冲突，仅给数字无法判断平台。
          链接粘贴后自动识别平台并抓取全量曲目，页面不会因 4000+ 首而卡顿。
        </p>
        <div class="flex items-center gap-2">
          <UiButton variant="text" size="sm" icon="refresh" @click="resetAll">清空</UiButton>
          <UiButton
            variant="filled"
            icon="arrow-right"
            :disabled="!canCompare || anyBusy"
            :loading="anyBusy"
            @click="startCompare"
          >
            开始比对
          </UiButton>
        </div>
      </div>
    </section>

    <!-- ========== ② 抓取预览 ========== -->
    <section class="grid gap-6 xl:grid-cols-2" aria-labelledby="step-preview-heading">
      <h2 id="step-preview-heading" class="sr-only">抓取预览</h2>
      <PlaylistPanel
        slot-key="a"
        label="歌单 A"
        :slot="slotA"
        :error="errorA"
        :phase-label="phaseA"
        :table-height="420"
        @export="handlePlaylistExport"
        @retry="handleRetry('a')"
      />
      <PlaylistPanel
        slot-key="b"
        label="歌单 B"
        :slot="slotB"
        :error="errorB"
        :phase-label="phaseB"
        :table-height="420"
        @export="handlePlaylistExport"
        @retry="handleRetry('b')"
      />
    </section>

    <!-- ========== ③ 比对结果 ========== -->
    <div ref="resultAnchor" />
    <section v-if="compareResult" aria-labelledby="step-result-heading">
      <div class="mb-3 flex items-center gap-2">
        <h2
          id="step-result-heading"
          class="font-headline text-base font-bold text-on-surface"
        >
          比对结果
        </h2>
        <span class="text-[12px] text-outline">
          匹配模式变更时本地即时重算，不重新请求平台
        </span>
      </div>
      <CompareView
        :result="compareResult"
        :mode="mode"
        :computing="store.compareComputing"
        @update:mode="handleModeChange"
        @export="handleCompareExport"
      />
    </section>

    <!-- 未比对时的引导 -->
    <section
      v-else
      class="flex flex-col items-center justify-center rounded-lg border border-dashed border-outline-variant px-6 py-14 text-center"
    >
      <UiIcon name="layers" :size="22" class="text-outline" />
      <p class="mt-3 font-headline text-sm font-bold text-on-surface">尚无比对结果</p>
      <p class="mt-1 max-w-md text-[12px] leading-relaxed text-secondary">
        粘贴两张歌单链接并等待抓取完成后，点击「开始比对」即可看到交集 / 仅 A 有 / 仅 B 有
        三组结果，并支持导出为 CSV 或 Excel。
      </p>
    </section>
  </div>
</template>
