'use client';

import type { ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import type { TranslationKey } from '@/i18n/vi';
import { useI18n } from '@/lib/i18n';
import { CODE_LANGUAGES, languageLabel } from '@/lib/lowlight';
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BoldIcon,
  BulletListIcon,
  CodeIcon,
  EraserIcon,
  HighlightIcon,
  ItalicIcon,
  LinkIcon,
  OrderedListIcon,
  QuoteIcon,
  RedoIcon,
  StrikeIcon,
  TableIcon,
  TaskListIcon,
  TextColorIcon,
  UnderlineIcon,
  UndoIcon,
} from '@/components/icons';
import { cn } from '@/components/ui';

const HEADING_KEYS: Record<number, TranslationKey> = {
  1: 'editor.heading1',
  2: 'editor.heading2',
  3: 'editor.heading3',
  4: 'editor.heading4',
  5: 'editor.heading5',
  6: 'editor.heading6',
};

function ToolButton({
  active = false,
  disabled = false,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={cn(
        'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[0.95rem] transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-panel-2 hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

function Separator() {
  return <span className="mx-0.5 hidden h-6 w-px shrink-0 bg-line sm:inline-block" aria-hidden="true" />;
}

const compactSelectClass =
  'h-8 shrink-0 rounded-lg border border-line bg-panel px-2 text-xs font-medium text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-50';

/**
 * Thanh công cụ TipTap: định dạng chữ, màu chữ/nền, căn lề, tiêu đề H1–H6, trích dẫn,
 * danh sách (kể cả checklist), bảng, khối mã có chọn ngôn ngữ, liên kết, hoàn tác/làm lại.
 */
export function EditorToolbar({
  editor,
  onOpenLink,
  disabled = false,
}: {
  editor: Editor | null;
  onOpenLink: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  if (!editor) return null;

  const chain = () => editor.chain().focus();
  const editable = editor.isEditable && !disabled;

  const activeHeading = editor.isActive('heading', { level: 1 })
    ? '1'
    : editor.isActive('heading', { level: 2 })
      ? '2'
      : editor.isActive('heading', { level: 3 })
        ? '3'
        : editor.isActive('heading', { level: 4 })
          ? '4'
          : editor.isActive('heading', { level: 5 })
            ? '5'
            : editor.isActive('heading', { level: 6 })
              ? '6'
              : 'p';

  const align = editor.isActive({ textAlign: 'center' })
    ? 'center'
    : editor.isActive({ textAlign: 'right' })
      ? 'right'
      : editor.isActive({ textAlign: 'justify' })
        ? 'justify'
        : 'left';

  const textColor = (editor.getAttributes('textStyle').color as string | undefined) ?? '#111827';
  const highlightColor = (editor.getAttributes('highlight').color as string | undefined) ?? '#fde047';
  const inTable = editor.isActive('table');
  const inCode = editor.isActive('codeBlock');
  const codeLanguage = inCode ? ((editor.getAttributes('codeBlock').language as string | null) ?? '') : '';

  return (
    <div
      role="toolbar"
      aria-label={t('editor.toolbar')}
      aria-disabled={!editable || undefined}
      className="sticky top-14 z-20 rounded-xl border border-line bg-panel/95 px-1.5 py-1.5 shadow-card backdrop-blur"
    >
      <div className="flex flex-wrap items-center gap-0.5">
        <ToolButton label={t('editor.undo')} onClick={() => chain().undo().run()} disabled={!editable || !editor.can().chain().focus().undo().run()}>
          <UndoIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton label={t('editor.redo')} onClick={() => chain().redo().run()} disabled={!editable || !editor.can().chain().focus().redo().run()}>
          <RedoIcon className="h-4 w-4" />
        </ToolButton>

        <Separator />

        <select
          aria-label={t('editor.style')}
          title={t('editor.style')}
          value={activeHeading}
          disabled={!editable}
          onChange={(event) => {
            const value = event.target.value;
            if (value === 'p') chain().setParagraph().run();
            else chain().toggleHeading({ level: Number(value) as 1 | 2 | 3 | 4 | 5 | 6 }).run();
          }}
          className={cn(compactSelectClass, 'w-[7.25rem]')}
        >
          <option value="p">{t('editor.paragraph')}</option>
          {[1, 2, 3, 4, 5, 6].map((level) => (
            <option key={level} value={String(level)}>
              {t(HEADING_KEYS[level])}
            </option>
          ))}
        </select>

        <ToolButton label={t('editor.bold')} active={editor.isActive('bold')} onClick={() => chain().toggleBold().run()} disabled={!editable}>
          <BoldIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton label={t('editor.italic')} active={editor.isActive('italic')} onClick={() => chain().toggleItalic().run()} disabled={!editable}>
          <ItalicIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton label={t('editor.underline')} active={editor.isActive('underline')} onClick={() => chain().toggleUnderline().run()} disabled={!editable}>
          <UnderlineIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton label={t('editor.strike')} active={editor.isActive('strike')} onClick={() => chain().toggleStrike().run()} disabled={!editable}>
          <StrikeIcon className="h-4 w-4" />
        </ToolButton>

        <Separator />

        {/* Màu chữ */}
        <label
          title={t('editor.textColor')}
          className="relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-panel-2 hover:text-ink focus-within:ring-2 focus-within:ring-accent/40"
        >
          <span className="pointer-events-none flex flex-col items-center leading-none" aria-hidden="true">
            <TextColorIcon className="h-4 w-4" />
            <span className="mt-0.5 block h-[3px] w-4 rounded-sm" style={{ backgroundColor: textColor }} />
          </span>
          <input
            type="color"
            value={textColor}
            disabled={!editable}
            onChange={(event) => chain().setColor(event.target.value).run()}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            aria-label={t('editor.textColor')}
          />
        </label>
        <ToolButton
          label={t('editor.clearColor')}
          onClick={() => chain().unsetColor().run()}
          disabled={!editable || !editor.isActive('textStyle')}
        >
          <EraserIcon className="h-4 w-4" />
        </ToolButton>

        {/* Màu nền (highlight) */}
        <label
          title={t('editor.highlight')}
          className="relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-panel-2 hover:text-ink focus-within:ring-2 focus-within:ring-accent/40"
        >
          <span className="pointer-events-none flex flex-col items-center leading-none" aria-hidden="true">
            <HighlightIcon className="h-4 w-4" />
            <span className="mt-0.5 block h-[3px] w-4 rounded-sm" style={{ backgroundColor: highlightColor }} />
          </span>
          <input
            type="color"
            value={highlightColor}
            disabled={!editable}
            onChange={(event) => chain().setHighlight({ color: event.target.value }).run()}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            aria-label={t('editor.highlight')}
          />
        </label>
        <ToolButton
          label={t('editor.clearHighlight')}
          onClick={() => chain().unsetHighlight().run()}
          disabled={!editable || !editor.isActive('highlight')}
        >
          <EraserIcon className="h-4 w-4" />
        </ToolButton>

        <Separator />

        <ToolButton label={t('editor.alignLeft')} active={align === 'left'} onClick={() => chain().setTextAlign('left').run()} disabled={!editable}>
          <AlignLeftIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton label={t('editor.alignCenter')} active={align === 'center'} onClick={() => chain().setTextAlign('center').run()} disabled={!editable}>
          <AlignCenterIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton label={t('editor.alignRight')} active={align === 'right'} onClick={() => chain().setTextAlign('right').run()} disabled={!editable}>
          <AlignRightIcon className="h-4 w-4" />
        </ToolButton>

        <Separator />

        <ToolButton label={t('editor.bulletList')} active={editor.isActive('bulletList')} onClick={() => chain().toggleBulletList().run()} disabled={!editable}>
          <BulletListIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton label={t('editor.orderedList')} active={editor.isActive('orderedList')} onClick={() => chain().toggleOrderedList().run()} disabled={!editable}>
          <OrderedListIcon className="h-4 w-4" />
        </ToolButton>
        <ToolButton label={t('editor.taskList')} active={editor.isActive('taskList')} onClick={() => chain().toggleTaskList().run()} disabled={!editable}>
          <TaskListIcon className="h-4 w-4" />
        </ToolButton>

        <Separator />

        <ToolButton label={t('editor.blockquote')} active={editor.isActive('blockquote')} onClick={() => chain().toggleBlockquote().run()} disabled={!editable}>
          <QuoteIcon className="h-4 w-4" />
        </ToolButton>

        <ToolButton
          label={t('editor.insertTable')}
          onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
          disabled={!editable}
        >
          <TableIcon className="h-4 w-4" />
        </ToolButton>

        <Separator />

        <ToolButton label={t('editor.codeBlock')} active={inCode} onClick={() => chain().toggleCodeBlock().run()} disabled={!editable}>
          <CodeIcon className="h-4 w-4" />
        </ToolButton>
        <select
          aria-label={t('editor.language')}
          title={t('editor.language')}
          value={codeLanguage}
          disabled={!editable || !inCode}
          onChange={(event) => {
            // Chuỗi rỗng = tự động nhận diện ngôn ngữ (CodeBlockLowlight dùng highlightAuto).
            const value = event.target.value;
            chain().setCodeBlock({ language: value }).run();
          }}
          className={cn(compactSelectClass, 'w-[7.5rem]')}
        >
          <option value="">{t('editor.langAuto')}</option>
          {CODE_LANGUAGES.map((lang) => (
            <option key={lang} value={lang}>
              {languageLabel(lang, t('editor.langPlain'))}
            </option>
          ))}
        </select>

        <Separator />

        <ToolButton label={t('editor.link')} active={editor.isActive('link')} onClick={onOpenLink} disabled={!editable}>
          <LinkIcon className="h-4 w-4" />
        </ToolButton>
      </div>

      {inTable && editable ? (
        <div
          role="group"
          aria-label={t('editor.tableGroup')}
          className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-line px-0.5 pt-1.5"
        >
          <span className="mr-1 text-xs font-semibold text-muted">{t('editor.tableGroup')}:</span>
          <TableAction label={t('editor.addRow')} onClick={() => chain().addRowAfter().run()} />
          <TableAction label={t('editor.addColumn')} onClick={() => chain().addColumnAfter().run()} />
          <TableAction label={t('editor.deleteRow')} onClick={() => chain().deleteRow().run()} />
          <TableAction label={t('editor.deleteColumn')} onClick={() => chain().deleteColumn().run()} />
          <TableAction label={t('editor.deleteTable')} onClick={() => chain().deleteTable().run()} danger />
        </div>
      ) : null}
    </div>
  );
}

function TableAction({ label, onClick, danger = false }: { label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'rounded-md border border-line bg-panel px-2 py-1 text-xs font-medium transition-colors hover:bg-panel-2',
        danger ? 'text-red-600 hover:border-red-300 dark:text-red-300' : 'text-ink',
      )}
    >
      {label}
    </button>
  );
}