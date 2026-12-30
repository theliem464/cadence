/** Xuất TipTap JSON (đã được sanitize theo whitelist) sang Markdown/HTML thuần, escape mọi text. */
interface N {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: N[];
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
  text?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
const hrefOk = (v: unknown) => typeof v === 'string' && /^(https?:|mailto:)/i.test(v);
const srcOk = (v: unknown) => typeof v === 'string' && /^https?:\/\//i.test(v);

function mdInline(node: N): string {
  let t = (node.text ?? '').replace(/([\\`*_{}\[\]()#+\-.!|>])/g, '\\$1');
  for (const m of node.marks ?? []) {
    if (m.type === 'bold') t = `**${t}**`;
    else if (m.type === 'italic') t = `*${t}*`;
    else if (m.type === 'strike') t = `~~${t}~~`;
    else if (m.type === 'code') t = `\`${t}\``;
    else if (m.type === 'underline' || m.type === 'highlight' || m.type === 'textStyle') t = `<u>${t}</u>`.replace('<u>', m.type === 'highlight' ? '<mark>' : '<u>').replace('</u>', m.type === 'highlight' ? '</mark>' : '</u>');
    else if (m.type === 'link' && hrefOk(m.attrs?.href)) t = `[${t}](${m.attrs!.href})`;
  }
  return t;
}

function mdChildren(n: N, sep = ''): string {
  return (n.content ?? []).map((c) => mdBlock(c)).join(sep);
}

function mdBlock(n: N): string {
  switch (n.type) {
    case 'paragraph':
      return (n.content ?? []).map(mdInline).join('') + '\n\n';
    case 'heading': {
      const lv = Math.min(6, Math.max(1, Number(n.attrs?.level) || 1));
      return `${'#'.repeat(lv)} ${(n.content ?? []).map(mdInline).join('')}\n\n`;
    }
    case 'blockquote':
      return mdChildren(n).split('\n').map((l) => `> ${l}`).join('\n') + '\n';
    case 'bulletList':
      return (n.content ?? []).map((li) => `- ${mdChildren(li).trim().replace(/\n/g, '\n  ')}\n`).join('') + '\n';
    case 'orderedList':
      return (n.content ?? []).map((li, i) => `${i + 1}. ${mdChildren(li).trim().replace(/\n/g, '\n   ')}\n`).join('') + '\n';
    case 'taskList':
      return (n.content ?? []).map((li) => `- [${li.attrs?.checked === true ? 'x' : ' '}] ${mdChildren(li).trim()}\n`).join('') + '\n';
    case 'codeBlock':
      return `\`\`\`${typeof n.attrs?.language === 'string' ? n.attrs.language : ''}\n${(n.content ?? []).map((c) => c.text ?? '').join('')}\n\`\`\`\n\n`;
    case 'horizontalRule':
      return '---\n\n';
    case 'image':
      return srcOk(n.attrs?.src) ? `![${String(n.attrs?.alt ?? '')}](${n.attrs!.src})\n\n` : '';
    case 'table': {
      const rows = (n.content ?? []).map((r) => (r.content ?? []).map((cell) => mdChildren(cell).trim().replace(/\n+/g, ' ')));
      if (rows.length === 0) return '';
      const width = rows[0].length;
      const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => (r[i] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`;
      return `${line(rows[0])}\n| ${Array.from({ length: width }, () => '---').join(' | ')} |\n${rows.slice(1).map(line).join('\n')}\n\n`;
    }
    case 'text':
      return mdInline(n);
    default:
      return n.content ? mdChildren(n) : '';
  }
}

export function tiptapToMarkdown(doc: unknown): string {
  const root = doc as N | null;
  if (!root || typeof root !== 'object') return '';
  return (root.content ?? []).map(mdBlock).join('').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function htmlInline(node: N): string {
  let t = esc(node.text ?? '');
  for (const m of node.marks ?? []) {
    if (m.type === 'bold') t = `<strong>${t}</strong>`;
    else if (m.type === 'italic') t = `<em>${t}</em>`;
    else if (m.type === 'underline') t = `<u>${t}</u>`;
    else if (m.type === 'strike') t = `<s>${t}</s>`;
    else if (m.type === 'code') t = `<code>${t}</code>`;
    else if (m.type === 'highlight') t = `<mark>${t}</mark>`;
    else if (m.type === 'textStyle' && typeof m.attrs?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(m.attrs.color)) t = `<span style="color:${m.attrs.color}">${t}</span>`;
    else if (m.type === 'link' && hrefOk(m.attrs?.href)) t = `<a href="${esc(String(m.attrs!.href))}" rel="noopener noreferrer nofollow">${t}</a>`;
  }
  return t;
}

function htmlBlock(n: N): string {
  const kids = () => (n.content ?? []).map(htmlBlock).join('');
  const align = typeof n.attrs?.textAlign === 'string' && ['left', 'center', 'right', 'justify'].includes(n.attrs.textAlign) ? ` style="text-align:${n.attrs.textAlign}"` : '';
  switch (n.type) {
    case 'paragraph':
      return `<p${align}>${(n.content ?? []).map(htmlInline).join('')}</p>`;
    case 'heading': {
      const lv = Math.min(6, Math.max(1, Number(n.attrs?.level) || 1));
      return `<h${lv}${align}>${(n.content ?? []).map(htmlInline).join('')}</h${lv}>`;
    }
    case 'blockquote':
      return `<blockquote>${kids()}</blockquote>`;
    case 'bulletList':
      return `<ul>${kids()}</ul>`;
    case 'orderedList':
      return `<ol>${kids()}</ol>`;
    case 'listItem':
      return `<li>${kids()}</li>`;
    case 'taskList':
      return `<ul>${kids()}</ul>`;
    case 'taskItem':
      return `<li><input type="checkbox" disabled${n.attrs?.checked === true ? ' checked' : ''}> ${kids()}</li>`;
    case 'codeBlock':
      return `<pre><code>${esc((n.content ?? []).map((c) => c.text ?? '').join(''))}</code></pre>`;
    case 'horizontalRule':
      return '<hr>';
    case 'image':
      return srcOk(n.attrs?.src) ? `<img src="${esc(String(n.attrs!.src))}" alt="${esc(String(n.attrs?.alt ?? ''))}">` : '';
    case 'table':
      return `<table>${kids()}</table>`;
    case 'tableRow':
      return `<tr>${kids()}</tr>`;
    case 'tableHeader':
      return `<th>${kids()}</th>`;
    case 'tableCell':
      return `<td>${kids()}</td>`;
    case 'text':
      return htmlInline(n);
    default:
      return n.content ? kids() : '';
  }
}

export function tiptapToHtml(doc: unknown): string {
  const root = doc as N | null;
  if (!root || typeof root !== 'object') return '';
  return (root.content ?? []).map(htmlBlock).join('\n');
}