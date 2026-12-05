import type { Config } from 'tailwindcss';

/**
 * Tailwind 配置（implement.md C2 / design.md 9.2）。
 *
 * 颜色/字体保留既有主题；形状按 Material3 组件角色使用统一 CSS tokens。
 * 官方依据：material-web tokens/versions/v0_192/_md-sys-shape.scss。
 *
 * 深色模式下的 surface 层级替换不在这里做（Tailwind 的固定色值无法表达），
 * 而是在 `src/styles/tokens.css` 里用 `.dark .bg-surface-container-*` 覆盖，
 * 与主站 `app/css/dark-overrides.css` 的做法保持一致。
 */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{vue,ts}'],
  theme: {
    extend: {
      // === 复刻自主站 tailwind.config.js: colors ===
      colors: {
        'tertiary-fixed-dim': '#ffb693',
        'primary-fixed': '#d7e2ff',
        'surface-container-highest': '#e0e3e5',
        'surface-bright': '#f7f9fb',
        primary: '#005ab7',
        'inverse-surface': '#2d3133',
        'on-error-container': '#93000a',
        'surface-container-lowest': '#ffffff',
        'inverse-primary': '#abc7ff',
        'on-primary-container': '#fefcff',
        tertiary: '#9d3f00',
        'surface-container': '#eceef0',
        'on-surface': '#191c1e',
        'on-secondary-fixed-variant': '#3a485b',
        'on-primary': '#ffffff',
        background: '#f7f9fb',
        'on-primary-fixed': '#001b3f',
        'primary-fixed-dim': '#abc7ff',
        'on-tertiary-fixed': '#351000',
        'secondary-fixed-dim': '#b9c7df',
        'secondary-fixed': '#d5e3fc',
        'on-tertiary': '#ffffff',
        'inverse-on-surface': '#eff1f3',
        error: '#ba1a1a',
        secondary: '#515f74',
        'primary-container': '#0072e5',
        'on-secondary-container': '#57657a',
        'outline-variant': '#c1c6d7',
        'on-tertiary-container': '#fffbff',
        'on-secondary': '#ffffff',
        'surface-container-high': '#e6e8ea',
        'surface-container-low': '#f2f4f6',
        'surface-tint': '#005cbc',
        'secondary-container': '#d5e3fc',
        'on-primary-fixed-variant': '#004590',
        'tertiary-fixed': '#ffdbcc',
        'on-surface-variant': '#414754',
        'error-container': '#ffdad6',
        'on-secondary-fixed': '#0d1c2e',
        'on-background': '#191c1e',
        'on-error': '#ffffff',
        surface: '#f7f9fb',
        'on-tertiary-fixed-variant': '#7a2f00',
        'tertiary-container': '#c45100',
        'surface-variant': '#e0e3e5',
        'surface-dim': '#d8dadc',
        outline: '#717786',
      },
      // === 复刻自主站 tailwind.config.js: fontFamily ===
      fontFamily: {
        headline: ['Manrope'],
        body: ['Inter'],
        label: ['Inter'],
      },
      // MD3 shape scale: 0 / 4 / 8 / 12 / 16 / 28 / full.
      borderRadius: {
        none: 'var(--md-sys-shape-corner-none)',
        DEFAULT: 'var(--md-sys-shape-corner-extra-small)',
        sm: 'var(--md-sys-shape-corner-extra-small)',
        md: 'var(--md-sys-shape-corner-small)',
        lg: 'var(--md-sys-shape-corner-medium)',
        xl: 'var(--md-sys-shape-corner-large)',
        '2xl': 'var(--md-sys-shape-corner-extra-large)',
        full: 'var(--md-sys-shape-corner-full)',
        card: 'var(--md-sys-shape-corner-medium)',
        button: 'var(--md-sys-shape-corner-full)',
        field: 'var(--md-sys-shape-corner-extra-small)',
        chip: 'var(--md-sys-shape-corner-small)',
        dialog: 'var(--md-sys-shape-corner-extra-large)',
        segmented: 'var(--md-sys-shape-corner-full)',
      },
    },
  },
  plugins: [],
} satisfies Config;
