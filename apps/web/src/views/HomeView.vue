<script setup lang="ts">
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';

import type {
  CompareExportFormat,
  CompareExportScope,
  MatchMode,
  Platform,
} from '@music-tool/shared';

import CompareView from '@/components/CompareView.vue';
import DownloadPanel from '@/components/DownloadPanel.vue';
import LinkInput from '@/components/LinkInput.vue';
import PlaylistPanel from '@/components/PlaylistPanel.vue';
import UiButton from '@/components/UiButton.vue';
import UiIcon from '@/components/UiIcon.vue';
import { downloadCompareExport } from '@/api/client';
import { usePlaylistStore } from '@/stores/playlist';

/** HomeView — 输入、预览、比对；业务状态由 playlist store 推导。 */
const store = usePlaylistStore();
const { slotA, slotB, mode, compareResult, canCompare, anyBusy } = storeToRefs(store);

const errorA = computed(() => store.errorView('a'));
const errorB = computed(() => store.errorView('b'));
const phaseA = computed(() => store.phaseLabel('a'));
const phaseB = computed(() => store.phaseLabel('b'));

const currentStep = computed<1 | 2 | 3>(() => {
  if (compareResult.value !== null) return 3;
  if (slotA.value.status !== 'idle' || slotB.value.status !== 'idle') return 2;
  return 1;
});

const STEPS: ReadonlyArray<{ step: 1 | 2 | 3; label: string }> = [
  { step: 1, label: '输入链接' },
  { step: 2, label: '抓取预览' },
  { step: 3, label: '比对结果' },
];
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
function handleCompareExport(payload: {
  format: CompareExportFormat;
  scope: CompareExportScope;
}): void {
  const a = slotA.value.playlist;
  const b = slotB.value.playlist;
  if (a === null || b === null) return;
  downloadCompareExport(
    { platform: a.platform, id: a.id },
    { platform: b.platform, id: b.id },
    mode.value,
    payload.format,
    payload.scope,
  );
}
function handleModeChange(next: MatchMode): void {
  store.setMode(next);
}
function startCompare(): void {
  store.runCompare();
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
            <p
              class="font-headline text-[13px] font-bold"
              :class="currentStep >= item.step ? 'text-on-surface' : 'text-outline'"
            >
              {{ item.label }}
            </p>
          </div>
          <div
            v-if="index < STEPS.length - 1"
            class="h-px flex-1 bg-outline-variant/40"
            aria-hidden="true"
          />
        </li>
      </ol>
    </nav>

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
      <div class="flex flex-wrap items-center justify-end gap-2 border-t border-outline-variant/20 pt-4 lg:col-span-2">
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
    </section>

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

    <div ref="resultAnchor" />
    <section v-if="compareResult" aria-labelledby="step-result-heading">
      <h2 id="step-result-heading" class="mb-3 font-headline text-base font-bold text-on-surface">比对结果</h2>
      <CompareView
        v-if="slotA.playlist && slotB.playlist"
        :playlist-a="slotA.playlist"
        :playlist-b="slotB.playlist"
        :result="compareResult"
        :mode="mode"
        :computing="store.compareComputing"
        :loading="anyBusy"
        @update:mode="handleModeChange"
        @export="handleCompareExport"
      />
    </section>
    <section
      v-else
      class="rounded-lg border border-dashed border-outline-variant px-6 py-8 text-center"
    >
      <p class="text-sm text-secondary">尚无比对结果</p>
    </section>

    <DownloadPanel />
  </div>
</template>
