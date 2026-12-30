import { common, createLowlight } from 'lowlight';

/** Bộ ngôn ngữ highlight.js phổ biến cho khối mã (lowlight). */
export const lowlight = createLowlight(common);

const PREFERRED_LANGUAGES = [
  'plaintext',
  'javascript',
  'typescript',
  'python',
  'json',
  'bash',
  'shell',
  'sql',
  'xml',
  'css',
  'scss',
  'markdown',
  'java',
  'csharp',
  'cpp',
  'c',
  'go',
  'rust',
  'php',
  'ruby',
  'yaml',
  'kotlin',
  'swift',
  'graphql',
  'diff',
  'lua',
  'r',
  'ini',
];

const registered = new Set(lowlight.listLanguages());

/** Danh sách ngôn ngữ có sẵn trong lowlight (đã lọc theo thứ tự ưu tiên). */
export const CODE_LANGUAGES: string[] = PREFERRED_LANGUAGES.filter((lang) => registered.has(lang));

const LANGUAGE_LABELS: Record<string, string> = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  python: 'Python',
  json: 'JSON',
  bash: 'Bash',
  shell: 'Shell',
  sql: 'SQL',
  xml: 'HTML / XML',
  css: 'CSS',
  scss: 'SCSS',
  markdown: 'Markdown',
  java: 'Java',
  csharp: 'C#',
  cpp: 'C++',
  c: 'C',
  go: 'Go',
  rust: 'Rust',
  php: 'PHP',
  ruby: 'Ruby',
  yaml: 'YAML',
  kotlin: 'Kotlin',
  swift: 'Swift',
  graphql: 'GraphQL',
  diff: 'Diff',
  lua: 'Lua',
  r: 'R',
  ini: 'INI',
};

export function languageLabel(lang: string, plaintextLabel: string): string {
  if (lang === 'plaintext') return plaintextLabel;
  return LANGUAGE_LABELS[lang] ?? lang.charAt(0).toUpperCase() + lang.slice(1);
}