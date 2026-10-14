import { readonly, ref } from 'vue';

/** 用户可选的三种主题偏好 */
export type ThemePreference = 'light' | 'dark' | 'system';

/** 实际生效的渲染主题 */
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'music-tool-theme';

/** 读取持久化偏好（localStorage 不可用时退回 system） */
function readStoredPreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    // 隐私模式下 localStorage 可能抛异常，忽略
  }
  return 'system';
}

const preference = ref<ThemePreference>(readStoredPreference());
const resolved = ref<ResolvedTheme>('light');
const systemDark = ref(false);

let mediaQuery: MediaQueryList | null = null;
let initialized = false;

/** 把当前偏好 + 系统偏好换算成最终渲染主题，并同步到 <html class="dark"> */
function apply(): void {
  const shouldDark =
    preference.value === 'dark' || (preference.value === 'system' && systemDark.value);
  resolved.value = shouldDark ? 'dark' : 'light';
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', shouldDark);
  }
}

/** 监听系统偏好变化（仅 system 模式下会影响渲染，但仍保持同步便于展示） */
function handleSystemChange(event: MediaQueryListEvent | MediaQueryList): void {
  systemDark.value = event.matches;
  apply();
}

function persist(next: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // 存不进去也不影响本次会话的切换效果
  }
}

/**
 * 深色模式控制（implement.md C12 / R4.5）。
 *
 * 三态：light / dark / system。
 * - 默认 `system`，跟随 `prefers-color-scheme`
 * - 手动切换写入 localStorage，刷新后保留
 * - index.html 里的内联脚本已在首屏渲染前打好 `.dark`，这里只负责后续同步
 */
export function useTheme(): {
  preference: Readonly<typeof preference>;
  resolved: Readonly<typeof resolved>;
  init: () => void;
  setPreference: (next: ThemePreference) => void;
  toggle: () => void;
} {
  function init(): void {
    if (initialized || typeof window === 'undefined') {
      return;
    }
    initialized = true;

    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    systemDark.value = mediaQuery.matches;
    mediaQuery.addEventListener('change', handleSystemChange);
    apply();
  }

  function setPreference(next: ThemePreference): void {
    preference.value = next;
    persist(next);
    apply();
  }

  /** 在两态间快速切换（system 视为其当前解析值取反） */
  function toggle(): void {
    setPreference(resolved.value === 'dark' ? 'light' : 'dark');
  }

  return {
    preference: readonly(preference),
    resolved: readonly(resolved),
    init,
    setPreference,
    toggle,
  };
}
