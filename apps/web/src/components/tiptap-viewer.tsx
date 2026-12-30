'use client';

import type { CSSProperties, ReactNode } from 'react';

/**
 * Trình hiển thị TipTap JSON an toàn: dựng React element thuần (không dùng dangerouslySetInnerHTML).
 * Hỗ trợ các node/mark trong whitelist của server: paragraph, heading, lists, taskList, blockquote,
 * codeBlock, table, image https, hardBreak, marks bold/italic/underline/strike/code/highlight/textStyle/link.
 */
interface DocNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
  text?: string;
}

function safeHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.toString() : null;
  } catch {
    return null;
  }
}

function safeImageSrc(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function renderText(node: DocNode, key: string): ReactNode {
  let el: ReactNode = node.text ?? '';
  const marks = Array.isArray(node.marks) ? node.marks : [];
  marks.forEach((mark, i) => {
    const mk = `${key}-m${i}`;
    switch (mark.type) {
      case 'bold':
        el = <strong key={mk}>{el}</strong>;
        break;
      case 'italic':
        el = <em key={mk}>{el}</em>;
        break;
      case 'underline':
        el = <u key={mk}>{el}</u>;
        break;
      case 'strike':
        el = <s key={mk}>{el}</s>;
        break;
      case 'code':
        el = (
          <code key={mk} className="rounded bg-panel-2 px-1 py-0.5 font-mono text-[0.9em]">
            {el}
          </code>
        );
        break;
      case 'highlight': {
        const color = typeof mark.attrs?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(mark.attrs.color) ? mark.attrs.color : '#fef08a';
        el = (
          <mark key={mk} style={{ backgroundColor: color, color: '#0f172a' }}>
            {el}
          </mark>
        );
        break;
      }
      case 'textStyle': {
        const color = typeof mark.attrs?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(mark.attrs.color) ? mark.attrs.color : null;
        el = color ? (
          <span key={mk} style={{ color }}>
            {el}
          </span>
        ) : (
          el
        );
        break;
      }
      case 'link': {
        const href = safeHref(mark.attrs?.href);
        if (href) {
          el = (
            <a key={mk} href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline">
              {el}
            </a>
          );
        }
        break;
      }
      default:
        break;
    }
  });
  return el;
}

function alignStyle(node: DocNode): CSSProperties | undefined {
  const align = node.attrs?.textAlign;
  if (align === 'center' || align === 'right' || align === 'justify' || align === 'left') return { textAlign: align };
  return undefined;
}

function renderNode(node: DocNode, key: string): ReactNode {
  if (!node || typeof node !== 'object') return null;
  const children = Array.isArray(node.content) ? node.content.map((c, i) => renderNode(c, `${key}-${i}`)) : null;
  switch (node.type) {
    case 'doc':
      return <div key={key}>{children}</div>;
    case 'text':
      return <span key={key}>{renderText(node, key)}</span>;
    case 'paragraph':
      return (
        <p key={key} style={alignStyle(node)} className="my-2 leading-relaxed">
          {children && children.length > 0 ? children : <br />}
        </p>
      );
    case 'heading': {
      const level = typeof node.attrs?.level === 'number' && node.attrs.level >= 1 && node.attrs.level <= 6 ? Math.floor(node.attrs.level) : 1;
      const sizes = ['text-2xl', 'text-xl', 'text-lg', 'text-base', 'text-base', 'text-sm'];
      const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      return (
        <Tag key={key} style={alignStyle(node)} className={`mt-4 mb-2 font-bold ${sizes[level - 1]}`}>
          {children}
        </Tag>
      );
    }
    case 'blockquote':
      return (
        <blockquote key={key} className="my-3 border-l-4 border-line pl-4 italic text-muted">
          {children}
        </blockquote>
      );
    case 'bulletList':
      return (
        <ul key={key} className="my-2 list-disc space-y-1 pl-6">
          {children}
        </ul>
      );
    case 'orderedList': {
      const start = typeof node.attrs?.start === 'number' ? node.attrs.start : 1;
      return (
        <ol key={key} start={start} className="my-2 list-decimal space-y-1 pl-6">
          {children}
        </ol>
      );
    }
    case 'listItem':
      return <li key={key}>{children}</li>;
    case 'taskList':
      return (
        <ul key={key} className="my-2 space-y-1">
          {children}
        </ul>
      );
    case 'taskItem': {
      const checked = node.attrs?.checked === true;
      return (
        <li key={key} className="flex items-start gap-2">
          <input type="checkbox" checked={checked} readOnly disabled aria-label={checked ? 'done' : 'todo'} className="mt-1" />
          <div className="min-w-0 flex-1 [&>p]:my-0">{children}</div>
        </li>
      );
    }
    case 'codeBlock': {
      const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
      return (
        <pre key={key} className="my-3 overflow-x-auto rounded-lg bg-panel-2 p-3 text-sm">
          <code data-language={lang || undefined} className="font-mono">
            {(node.content ?? []).map((c) => c.text ?? '').join('')}
          </code>
        </pre>
      );
    }
    case 'horizontalRule':
      return <hr key={key} className="my-4 border-line" />;
    case 'hardBreak':
      return <br key={key} />;
    case 'image': {
      const src = safeImageSrc(node.attrs?.src);
      if (!src) return null;
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
      return (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={key} src={src} alt={alt} className="my-3 max-h-96 max-w-full rounded-lg" loading="lazy" />
      );
    }
    case 'table':
      return (
        <div key={key} className="my-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">{children}</table>
        </div>
      );
    case 'tableRow':
      return <tr key={key}>{children}</tr>;
    case 'tableHeader':
      return (
        <th key={key} className="border border-line bg-panel-2 px-2 py-1 text-left font-semibold">
          {children}
        </th>
      );
    case 'tableCell':
      return (
        <td key={key} className="border border-line px-2 py-1 align-top">
          {children}
        </td>
      );
    default:
      // Node lạ (server đã lọc) → chỉ render con để an toàn
      return children ? <div key={key}>{children}</div> : null;
  }
}

export function TiptapViewer({ doc, className }: { doc: unknown; className?: string }) {
  if (!doc || typeof doc !== 'object') return null;
  return <div className={`break-words text-ink ${className ?? ''}`}>{renderNode(doc as DocNode, 'root')}</div>;
}
