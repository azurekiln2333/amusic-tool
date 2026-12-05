<script setup lang="ts">
import { onMounted, ref } from 'vue';

import AppHeader from '@/components/AppHeader.vue';
import HomeView from '@/views/HomeView.vue';
import UiIcon from '@/components/UiIcon.vue';
import { useTheme } from '@/composables/useTheme';
import type { ThemePreference } from '@/composables/useTheme';

/**
 * App —— 应用外壳（design.md 9.1）。
 *
 * 只有一层页头 + 主内容 + 声明页脚。不做侧边栏 / 路由 —— 需求是单页三步流程（R4.2），
 * 多一层导航只会增加认知负担。
 *
 * 页脚的合规声明是硬性要求（prd.md「部署与合规约束」）：本工具为公开部署的非商业工具，
 * 需明确标注用途与数据来源，并保留联系/下架渠道。
 */

const { preference, init, setPreference } = useTheme();

/**
 * 联系邮箱。
 *
 * 合规要求（prd.md「部署与合规约束」）：必须提供联系/下架渠道。
 * 实务中平台方先发函而非直接起诉，很大程度上取决于能否找到人沟通；
 * 留一个真实可达的邮箱是成本最低的风险缓冲。
 *
 * ⚠️ 部署前务必替换为真实邮箱，否则声明无效。可通过构建时环境变量注入：
 * `VITE_CONTACT_EMAIL=you@example.com`
 */
const CONTACT_EMAIL = (import.meta.env.VITE_CONTACT_EMAIL as string | undefined) || 'contact@example.com';

/** 声明默认折叠，避免干扰主流程；点击展开看完整内容 */
const noticeExpanded = ref(false);

onMounted(() => {
  // index.html 的内联脚本已处理首屏防闪，这里接管后续的响应式同步
  init();
});

function handleSetPreference(next: ThemePreference): void {
  setPreference(next);
}
</script>

<template>
  <div class="min-h-screen bg-background font-body text-on-surface">
    <AppHeader :preference="preference" @set-preference="handleSetPreference" />

    <main>
      <HomeView />
    </main>

    <footer class="border-t border-outline-variant py-6">
      <div class="mx-auto max-w-[1600px] px-6 text-[12px] text-secondary">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p>
            本工具仅供学习交流，非商业用途。数据通过各平台公开接口只读获取，
            <span class="text-on-surface-variant">不存储任何用户数据</span>。
          </p>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-button border border-outline-variant px-2 py-1 text-[11px] text-on-surface-variant transition-colors hover:bg-surface-container-low hover:text-on-surface"
            :aria-expanded="noticeExpanded"
            @click="noticeExpanded = !noticeExpanded"
          >
            <UiIcon name="info" :size="12" />
            {{ noticeExpanded ? '收起说明' : '使用说明与免责' }}
          </button>
        </div>

        <div v-if="noticeExpanded" class="mt-4 space-y-2.5 border-t border-outline-variant pt-4 leading-relaxed">
          <p>
            <span class="text-on-surface-variant">用途</span> ——
            本工具用于个人歌单比对、表格导出及经授权的歌曲下载。
            请仅下载您有权获取的音频，勿用于未经授权的传播或商业用途；本工具不提供音乐播放。
          </p>
          <p>
            <span class="text-on-surface-variant">数据来源</span> ——
            曲目信息来自 QQ音乐、网易云音乐的公开接口，属于非官方半公开接口，
            可能随时变更或失效。所有数据版权归原平台及权利人所有。
          </p>
          <p>
            <span class="text-on-surface-variant">数据与隐私</span> ——
            本服务无账号体系，不落库、不记录歌单内容、不追踪用户身份；
            歌单数据仅在服务端内存中短时缓存以减少对上游平台的请求次数。
          </p>
          <p>
            <span class="text-on-surface-variant">非商业声明</span> ——
            本站无广告、无付费、无赞助、无导流，不以任何形式营利。
          </p>
          <p>
            <span class="text-on-surface-variant">免责与联系</span> ——
            本工具按「现状」提供，不对服务可用性作任何保证。
            若权利人认为本工具存在不妥，请通过
            <a
              :href="`mailto:${CONTACT_EMAIL}`"
              class="text-primary underline decoration-outline-variant underline-offset-2 hover:decoration-primary"
            >{{ CONTACT_EMAIL }}</a>
            联系，将在核实后立即处理或下线相关功能。
          </p>
        </div>
      </div>
    </footer>
  </div>
</template>
