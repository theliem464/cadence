import type { Config } from 'tailwindcss';

const withVar = (name: string) => `rgb(var(${name}) / <alpha-value>)`;

const config: Config = {
  darkMode: 'class',
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: withVar('--c-canvas'),
        panel: withVar('--c-panel'),
        'panel-2': withVar('--c-panel-2'),
        line: withVar('--c-line'),
        ink: withVar('--c-ink'),
        muted: withVar('--c-muted'),
        accent: {
          DEFAULT: withVar('--c-accent'),
          hover: withVar('--c-accent-hover'),
          fg: withVar('--c-accent-fg'),
          soft: withVar('--c-accent-soft'),
        },
        danger: {
          DEFAULT: withVar('--c-danger'),
          hover: withVar('--c-danger-hover'),
        },
        success: withVar('--c-success'),
        warn: withVar('--c-warn'),
      },
      fontFamily: {
        sans: [
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'Roboto',
          'Noto Sans',
          'Arial',
          'sans-serif',
        ],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'Liberation Mono', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgb(15 23 42 / 0.05), 0 1px 3px rgb(15 23 42 / 0.07)',
        pop: '0 10px 30px -10px rgb(15 23 42 / 0.35)',
      },
      zIndex: {
        60: '60',
        70: '70',
      },
    },
  },
  plugins: [],
};

export default config;
