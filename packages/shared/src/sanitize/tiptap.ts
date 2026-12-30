import { LIMITS } from '../constants';

export interface TiptapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface TiptapNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TiptapNode[];
  marks?: TiptapMark[];
  text?: string;
}

export interface TiptapDoc extends TiptapNode {
  type: 'doc';
  content?: TiptapNode[];
}

export class TiptapValidationError extends Error {
  readonly code = 'INVALID_CONTENT';
  constructor(message: string) {
    super(message);
    this.name = 'TiptapValidationError';
  }
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const LANGUAGE = /^[a-zA-Z0-9_+#.\-]{1,32}$/;
const TEXT_ALIGN = new Set(['left', 'center', 'right', 'justify']);
const MAX_DEPTH = 50;
const MAX_NODES = 20_000;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function safeUrl(value: unknown, protocols: string[]): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const u = new URL(value);
    return protocols.includes(u.protocol) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeMarks(raw: unknown): TiptapMark[] {
  if (!Array.isArray(raw)) return [];
  const out: TiptapMark[] = [];
  for (const m of raw) {
    if (!isPlainObject(m) || typeof m.type !== 'string') continue;
    const attrs = isPlainObject(m.attrs) ? m.attrs : {};
    switch (m.type) {
      case 'bold':
      case 'italic':
      case 'underline':
      case 'strike':
      case 'code':
        out.push({ type: m.type });
        break;
      case 'highlight': {
        const color = typeof attrs.color === 'string' && HEX_COLOR.test(attrs.color) ? attrs.color : undefined;
        out.push(color ? { type: 'highlight', attrs: { color } } : { type: 'highlight' });
        break;
      }
      case 'textStyle': {
        if (typeof attrs.color === 'string' && HEX_COLOR.test(attrs.color)) {
          out.push({ type: 'textStyle', attrs: { color: attrs.color } });
        }
        break;
      }
      case 'link': {
        const href = safeUrl(attrs.href, ['http:', 'https:', 'mailto:']);
        if (href) {
          out.push({ type: 'link', attrs: { href, target: '_blank', rel: 'noopener noreferrer nofollow' } });
        }
        break;
      }
      default:
        // mark lạ bị loại bỏ
        break;
    }
  }
  return out;
}

function sanitizeAttrs(type: string, rawAttrs: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(rawAttrs)) return undefined;
  const a = rawAttrs;
  switch (type) {
    case 'paragraph': {
      return typeof a.textAlign === 'string' && TEXT_ALIGN.has(a.textAlign) ? { textAlign: a.textAlign } : undefined;
    }
    case 'heading': {
      const level = typeof a.level === 'number' && a.level >= 1 && a.level <= 6 ? Math.floor(a.level) : 1;
      const out: Record<string, unknown> = { level };
      if (typeof a.textAlign === 'string' && TEXT_ALIGN.has(a.textAlign)) out.textAlign = a.textAlign;
      return out;
    }
    case 'orderedList': {
      const start = typeof a.start === 'number' && a.start >= 1 && a.start <= 1_000_000 ? Math.floor(a.start) : 1;
      return { start };
    }
    case 'taskItem': {
      return { checked: a.checked === true };
    }
    case 'taskList':
      return undefined;
    case 'codeBlock': {
      if (typeof a.language === 'string' && LANGUAGE.test(a.language)) return { language: a.language };
      return {};
    }
    case 'tableCell':
    case 'tableHeader': {
      const out: Record<string, unknown> = {};
      if (typeof a.colspan === 'number' && a.colspan >= 1 && a.colspan <= 100) out.colspan = Math.floor(a.colspan);
      if (typeof a.rowspan === 'number' && a.rowspan >= 1 && a.rowspan <= 100) out.rowspan = Math.floor(a.rowspan);
      if (Array.isArray(a.colwidth) && a.colwidth.length <= 100) {
        const widths = a.colwidth.filter((w): w is number => typeof w === 'number' && w >= 0 && w <= 5000);
        if (widths.length === a.colwidth.length && widths.length > 0) out.colwidth = widths;
      }
      if (typeof a.colwidth === 'number' && a.colwidth >= 0 && a.colwidth <= 5000) out.colwidth = [a.colwidth];
      return Object.keys(out).length ? out : undefined;
    }
    case 'image': {
      const src = safeUrl(a.src, ['http:', 'https:']);
      if (!src) return undefined;
      const out: Record<string, unknown> = { src };
      if (typeof a.alt === 'string' && a.alt.length <= 500) out.alt = a.alt;
      if (typeof a.title === 'string' && a.title.length <= 500) out.title = a.title;
      return out;
    }
    default:
      return undefined;
  }
}

const ALLOWED_NODES = new Set([
  'doc',
  'paragraph',
  'text',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'codeBlock',
  'horizontalRule',
  'hardBreak',
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
  'image',
]);

const TEXT_LIMIT = LIMITS.NOTE_TEXT_MAX;
const state = { nodes: 0, textLength: 0 };

function sanitizeNode(raw: unknown, depth: number): TiptapNode | null {
  if (depth > MAX_DEPTH) throw new TiptapValidationError('Document is nested too deeply');
  if (!isPlainObject(raw) || typeof raw.type !== 'string') throw new TiptapValidationError('Node must be an object with a type');
  const type = raw.type;
  if (!ALLOWED_NODES.has(type)) return null;
  state.nodes += 1;
  if (state.nodes > MAX_NODES) throw new TiptapValidationError('Document has too many nodes');

  if (type === 'text') {
    if (typeof raw.text !== 'string') throw new TiptapValidationError('Text node requires a string');
    state.textLength += raw.text.length;
    if (state.textLength > TEXT_LIMIT) throw new TiptapValidationError('Document text is too long');
    const node: TiptapNode = { type: 'text', text: raw.text };
    const marks = sanitizeMarks(raw.marks);
    if (marks.length) node.marks = marks;
    return node;
  }

  if (type === 'image') {
    const attrs = sanitizeAttrs('image', raw.attrs);
    if (!attrs) return null; // ảnh với src không hợp lệ bị loại bỏ hoàn toàn
    return { type: 'image', attrs };
  }

  if (type === 'hardBreak' || type === 'horizontalRule') return { type };

  const node: TiptapNode = { type };
  const attrs = sanitizeAttrs(type, raw.attrs);
  if (attrs) node.attrs = attrs;

  if (Array.isArray(raw.content)) {
    const children: TiptapNode[] = [];
    for (const child of raw.content) {
      const clean = sanitizeNode(child, depth + 1);
      if (clean) children.push(clean);
    }
    if (children.length) node.content = children;
  }
  return node;
}

const BLOCK_TYPES = new Set([
  'paragraph', 'heading', 'blockquote', 'listItem', 'taskItem', 'codeBlock', 'tableRow', 'horizontalRule', 'image',
]);

function collectText(node: TiptapNode, out: string[]): void {
  if (node.type === 'text') {
    if (node.text) out.push(node.text);
    return;
  }
  if (node.type === 'hardBreak') {
    out.push('\n');
    return;
  }
  if (node.type === 'tableCell' || node.type === 'tableHeader') {
    if (node.content) for (const c of node.content) collectText(c, out);
    out.push('\t');
    return;
  }
  if (node.content) {
    for (const child of node.content) collectText(child, out);
  }
  if (BLOCK_TYPES.has(node.type)) out.push('\n');
}

/** Chuẩn hóa TipTap JSON về whitelist node/mark và sinh plain text cho tìm kiếm (chống XSS). */
export function sanitizeTiptapDoc(input: unknown): { doc: TiptapDoc; text: string } {
  if (!isPlainObject(input) || input.type !== 'doc') {
    throw new TiptapValidationError('Root must be a TipTap doc node');
  }
  // Giới hạn kích thước JSON đầu vào (trước khi duyệt) để chống payload lớn
  let serializedLength = 0;
  try {
    serializedLength = JSON.stringify(input).length;
  } catch {
    throw new TiptapValidationError('Document is not serializable');
  }
  if (serializedLength > LIMITS.NOTE_JSON_MAX_BYTES) throw new TiptapValidationError('Document is too large');

  state.nodes = 0;
  state.textLength = 0;
  const clean = sanitizeNode(input, 0);
  if (!clean || clean.type !== 'doc') throw new TiptapValidationError('Invalid doc');
  const doc: TiptapDoc = { type: 'doc', content: clean.content ?? [] };

  const parts: string[] = [];
  collectText(doc, parts);
  const text = parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { doc, text };
}

export const EMPTY_TIPTAP_DOC: TiptapDoc = { type: 'doc', content: [] };
export const EMPTY_TIPTAP_TEXT = '';