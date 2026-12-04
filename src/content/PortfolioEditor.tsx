import React, { useState } from 'react';
import { allowsLinks } from './model';
import type {
  ItemLayout,
  PortfolioBlock,
  PortfolioDocument,
  PortfolioImage,
  PortfolioItem,
  PortfolioPageData,
  PortfolioSection,
  SectionLayout,
  TextFormat,
  UpdatePortfolio,
} from './model';
import { appendItemImage, canAddItemImage, createImageBlock, MAX_ITEM_IMAGES, movePortfolioItem } from './portfolioEdits';
import './portfolio-editor.css';

type Change<Value> = (value: Value) => Value;
type Direction = -1 | 1;
type Identified = { id: string };

type Props = {
  document: PortfolioDocument;
  page: PortfolioPageData | null;
  update: UpdatePortfolio;
  onSelectPage: (path: string) => void;
  saving: boolean;
};

const sectionLayouts: Record<SectionLayout, string> = {
  stack: '1列',
  'two-columns': '2列',
  'three-columns': '3列',
  timeline: 'タイムライン',
};

const itemLayouts: Record<ItemLayout, string> = {
  card: '通常のカード',
  split: '画像と本文を左右に表示',
  accent: 'アクセント付き',
  dark: '濃紺のカード',
  skill: 'スキルカード',
  social: 'プロフィールカード',
};

const textFormats: Record<TextFormat, string> = {
  body: '本文',
  label: '補足',
  heading: '小見出し',
  list: '箇条書き',
  tags: 'タグ',
  callout: '強調枠',
};

const emptyImage = { src: '', alt: '' };

function replaceById<Value extends Identified>(values: Value[], id: string, change: Change<Value>) {
  return values.map(value => value.id === id ? change(value) : value);
}

function moveById<Value extends Identified>(values: Value[], id: string, direction: Direction) {
  const from = values.findIndex(value => value.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= values.length) return values;
  const reordered = values.slice();
  [reordered[from], reordered[to]] = [reordered[to], reordered[from]];
  return reordered;
}

function MoveButtons({ label, index, count, onMove }: {
  label: string;
  index: number;
  count: number;
  onMove: (direction: Direction) => void;
}) {
  return (
    <>
      <button type="button" className="portfolio-edit-button" disabled={index === 0}
        aria-label={label + 'を上へ移動'} onClick={() => onMove(-1)}>↑ 上へ</button>
      <button type="button" className="portfolio-edit-button" disabled={index === count - 1}
        aria-label={label + 'を下へ移動'} onClick={() => onMove(1)}>↓ 下へ</button>
    </>
  );
}

function LayoutSelect<Value extends string>({ label, value, options, onChange }: {
  label: string;
  value: Value;
  options: Record<Value, string>;
  onChange: (value: Value) => void;
}) {
  return (
    <label className="portfolio-edit-field">
      {label}
      <select value={value} onChange={event => onChange(event.currentTarget.value as Value)}>
        {(Object.keys(options) as Value[]).map(option => (
          <option key={option} value={option}>{options[option]}</option>
        ))}
      </select>
    </label>
  );
}

function ImageFields({ image, change, onRemove }: {
  image: PortfolioImage;
  change: (transform: Change<PortfolioImage>) => void;
  onRemove?: () => void;
}) {
  return (
    <div className="portfolio-edit-fields">
      {!image.src && <p className="portfolio-edit-hint">ページ上の画像枠をクリックして画像を選択します。</p>}
      <label className="portfolio-edit-field">
        画像の説明（代替テキスト）
        <input value={image.alt} maxLength={500} onChange={event => {
          const alt = event.currentTarget.value;
          change(current => ({ ...current, alt }));
        }} />
      </label>
      {onRemove && image.src && (
        <button type="button" className="portfolio-edit-button portfolio-edit-danger" onClick={onRemove}>
          画像を取り除く
        </button>
      )}
    </div>
  );
}

function BlockFields({ block, change, linksAllowed }: {
  block: PortfolioBlock;
  change: (transform: Change<PortfolioBlock>) => void;
  linksAllowed: boolean;
}) {
  if (block.type === 'image') {
    return <ImageFields image={block}
      change={transform => change(current => current.type === 'image' ? { ...current, ...transform(current) } : current)} />;
  }
  if (block.type === 'link') {
    if (!linksAllowed) return null;
    return (
      <>
        <label className="portfolio-edit-field">
          リンク先URL
          <input type="url" value={block.href} maxLength={2048} placeholder="https://example.com" onChange={event => {
            const href = event.currentTarget.value;
            change(current => current.type === 'link' ? { ...current, href } : current);
          }} />
        </label>
        <label className="portfolio-edit-field">
          リンクの表示文字
          <input value={block.label} maxLength={200} onChange={event => {
            const label = event.currentTarget.value;
            change(current => current.type === 'link' ? { ...current, label } : current);
          }} />
        </label>
      </>
    );
  }

  return (
    <>
      <LayoutSelect label="テキストの表示形式" value={block.format ?? 'body'} options={textFormats}
        onChange={format => change(current => current.type === 'text' ? { ...current, format } : current)} />
      <label className="portfolio-edit-field">
        テキスト
        <textarea value={block.text} maxLength={20000} rows={3} onChange={event => {
          const text = event.currentTarget.value;
          change(current => current.type === 'text' ? { ...current, text } : current);
        }} />
      </label>
    </>
  );
}

function blockLabel(block: PortfolioBlock) {
  if (block.type === 'text') return textFormats[block.format ?? 'body'];
  return block.type === 'image' ? '画像' : 'リンク';
}

function ItemEditor({ item, section, sections, change, moveToSection, onDelete, linksAllowed }: {
  item: PortfolioItem;
  section: PortfolioSection;
  sections: PortfolioSection[];
  change: (transform: Change<PortfolioSection>) => void;
  moveToSection: (targetId: string) => void;
  onDelete: () => void;
  linksAllowed: boolean;
}) {
  const [expanded, setExpanded] = useState(() =>
    item.blocks.every(block => (block.type === 'text' && !block.text) || (block.type === 'image' && !block.src)),
  );
  const itemLabel = item.title || '項目';
  const imageLimitReached = !canAddItemImage(item);
  const itemIndex = section.items.findIndex(current => current.id === item.id);
  const updateItem = (transform: Change<PortfolioItem>) => change(current => ({
    ...current,
    items: replaceById(current.items, item.id, transform),
  }));
  const updateBlocks = (transform: Change<PortfolioBlock[]>) => updateItem(current => ({
    ...current, blocks: transform(current.blocks),
  }));
  function addBlock(type: PortfolioBlock['type']) {
    if (type === 'image') {
      const block = createImageBlock();
      updateItem(current => appendItemImage(current, block));
      return;
    }
    const id = crypto.randomUUID();
    const block: PortfolioBlock = type === 'link'
      ? { id, type, href: '', label: 'リンク' }
      : { id, type, text: '', format: 'body' };
    updateBlocks(blocks => [...blocks, block]);
  }

  return (
    <details className="portfolio-edit-item" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{itemLabel}</summary>
      <div className="portfolio-edit-fields">
        <div className="portfolio-edit-actions">
          <MoveButtons label={itemLabel} index={itemIndex} count={section.items.length}
            onMove={direction => change(current => ({ ...current, items: moveById(current.items, item.id, direction) }))} />
          <button type="button" className="portfolio-edit-button portfolio-edit-danger" onClick={onDelete}>
            項目を削除
          </button>
        </div>
        {sections.length > 1 && (
          <label className="portfolio-edit-field">
            項目を移動するセクション
            <select value={section.id} onChange={event => moveToSection(event.currentTarget.value)}>
              {sections.map(entry => <option key={entry.id} value={entry.id}>{entry.title || '無題のセクション'}</option>)}
            </select>
          </label>
        )}
        <LayoutSelect label="項目のレイアウト" value={item.layout} options={itemLayouts}
          onChange={layout => updateItem(current => ({ ...current, layout }))} />
        <div className="portfolio-edit-actions">
          <button type="button" className="portfolio-edit-button" onClick={() => addBlock('text')}>テキストを追加</button>
          <button type="button" className="portfolio-edit-button" disabled={imageLimitReached} onClick={() => addBlock('image')}>
            {imageLimitReached ? `画像枠は最大${MAX_ITEM_IMAGES}個` : '画像項目を追加'}
          </button>
          {linksAllowed && (
            <button type="button" className="portfolio-edit-button" onClick={() => addBlock('link')}>URLを追加</button>
          )}
        </div>
        <ol className="portfolio-edit-blocks">
          {item.blocks.map((block, index) => (
            <li key={block.id} className="portfolio-edit-block">
              <div className="portfolio-edit-actions">
                <strong>{blockLabel(block)}</strong>
                <MoveButtons label={blockLabel(block)} index={index} count={item.blocks.length}
                  onMove={direction => updateBlocks(blocks => moveById(blocks, block.id, direction))} />
                <button type="button" className="portfolio-edit-button portfolio-edit-danger"
                  onClick={() => updateBlocks(blocks => blocks.filter(entry => entry.id !== block.id))}>
                  {blockLabel(block)}を削除
                </button>
              </div>
              <BlockFields block={block} linksAllowed={linksAllowed}
                change={transform => updateBlocks(blocks => replaceById(blocks, block.id, transform))} />
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}

export function PortfolioSectionEditor({ section, page, updatePage, onDeleteItem, saving }: {
  section: PortfolioSection;
  page: PortfolioPageData;
  updatePage: (transform: Change<PortfolioPageData>) => void;
  onDeleteItem: (itemId: string) => void;
  saving: boolean;
}) {
  const sectionLabel = section.title || 'セクション';
  const sectionIndex = page.sections.findIndex(current => current.id === section.id);
  const changeSection = (transform: Change<PortfolioSection>) => updatePage(current => ({
    ...current,
    sections: replaceById(current.sections, section.id, transform),
  }));

  return (
    <fieldset className="portfolio-edit-fields" disabled={saving}>
      <legend className="visually-hidden">{sectionLabel}の設定</legend>
      <LayoutSelect label="セクション内の項目の配置" value={section.layout} options={sectionLayouts}
        onChange={layout => changeSection(current => ({ ...current, layout }))} />
      <div className="portfolio-edit-actions">
        <MoveButtons label={sectionLabel} index={sectionIndex} count={page.sections.length}
          onMove={direction => updatePage(current => ({
            ...current, sections: moveById(current.sections, section.id, direction),
          }))} />
      </div>
      {section.items.map(item => (
        <ItemEditor key={item.id} item={item} section={section} sections={page.sections} change={changeSection}
          linksAllowed={allowsLinks(page.path)} onDelete={() => onDeleteItem(item.id)}
          moveToSection={targetId => updatePage(current => movePortfolioItem(current, item.id, targetId, null))} />
      ))}
    </fieldset>
  );
}

export default function PortfolioEditor({ document, page, update, onSelectPage, saving }: Props) {
  function deletePage(id: string) {
    const index = document.pages.findIndex(entry => entry.id === id);
    const replacement = document.pages[index + 1] ?? document.pages[index - 1];
    update(current => ({ ...current, pages: current.pages.filter(entry => entry.id !== id) }));
    onSelectPage(replacement?.path ?? '/');
  }

  function changePage(id: string, transform: Change<PortfolioPageData>) {
    update(current => ({ ...current, pages: replaceById(current.pages, id, transform) }));
  }

  return (
    <aside className="portfolio-structure-editor" aria-label="ページ設定">
      <h2>ページ設定</h2>
      <fieldset className="portfolio-edit-fields" disabled={saving}>
        <legend className="visually-hidden">ページ編集操作</legend>
        {document.pages.length === 0 && <p>ナビゲーションの「＋」からページを追加できます。</p>}
        {page && (
          <div className="portfolio-edit-fields" key={page.id}>
            <label className="portfolio-edit-field">
              ナビゲーションの表示名
              <input value={page.navLabel} maxLength={100} onChange={event => {
                const navLabel = event.currentTarget.value;
                changePage(page.id, current => ({ ...current, navLabel }));
              }} />
            </label>
            <div className="portfolio-edit-actions">
              <MoveButtons label={page.navLabel || 'ページ'} index={document.pages.findIndex(entry => entry.id === page.id)}
                count={document.pages.length} onMove={direction => update(current => ({
                  ...current, pages: moveById(current.pages, page.id, direction),
                }))} />
              <button type="button" className="portfolio-edit-button portfolio-edit-danger" onClick={() => deletePage(page.id)}>
                ページを削除
              </button>
            </div>
            <details className="portfolio-edit-section">
              <summary>ページのメイン画像</summary>
              <div className="portfolio-edit-fields">
                <ImageFields image={page.image ?? emptyImage}
                  change={transform => changePage(page.id, current => ({
                    ...current, image: transform(current.image ?? emptyImage),
                  }))}
                  onRemove={() => changePage(page.id, current => ({ ...current, image: undefined }))} />
              </div>
            </details>
          </div>
        )}
      </fieldset>
    </aside>
  );
}
