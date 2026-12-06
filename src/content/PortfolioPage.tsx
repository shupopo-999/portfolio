import React, { useEffect, useRef, useState } from 'react';
import { allowsLinks } from './model';
import type { InlineEditing, PortfolioBlock, PortfolioItem, PortfolioPageData, PortfolioSection } from './model';
import { useItemDrag } from './itemDrag';
import { canAddItemImage, MAX_ITEM_IMAGES } from './portfolioEdits';
import PortfolioImageView from './PortfolioImageView';
import type { ImageSourceEdit, UploadImage } from './PortfolioImageView';
import '../components/HomePage.css';
import '../components/portfolio-content.css';
import './PortfolioPage.css';

type TextFieldProps = {
  value: string;
  label: string;
  onChange?: (value: string) => void;
  multiline?: boolean;
  structured?: React.ReactNode;
};

function EditableText({ value, label, onChange, multiline = false, structured }: TextFieldProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLElement>(null);
  const returnFocus = useRef(false);
  const finished = useRef(false);

  useEffect(() => {
    if (isEditing) {
      returnFocus.current = false;
      (multiline ? textarea.current : input.current)?.focus();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      editButton.current?.focus();
    }
  }, [isEditing, multiline]);

  if (!onChange) return <>{structured ?? value}</>;

  function start() {
    finished.current = false;
    setDraft(value);
    setIsEditing(true);
  }

  function finish(commit: boolean, refocus: boolean) {
    if (finished.current) return;
    finished.current = true;
    returnFocus.current = refocus;
    setIsEditing(false);
    if (commit && draft !== value) onChange?.(draft);
  }

  function handleKey(event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' || (event.key === 'Enter' && (!multiline || event.ctrlKey || event.metaKey))) {
      event.preventDefault();
      finish(event.key === 'Enter', true);
    }
  }

  if (isEditing) {
    const fieldProps = {
      className: 'portfolio-inline-field',
      'aria-label': label,
      value: draft,
      onBlur: () => finish(true, false),
      onKeyDown: handleKey,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value),
    };
    return multiline
      ? <textarea {...fieldProps} ref={textarea} rows={4} />
      : <input {...fieldProps} ref={input} />;
  }

  const Tag = structured ? 'div' : 'span';
  return (
    <Tag
      ref={(element) => { editButton.current = element; }}
      className={`portfolio-inline-value${value ? '' : ' portfolio-inline-placeholder'}`}
      tabIndex={0}
      role="button"
      aria-label={`${label}を編集${value ? `（${value}）` : ''}`}
      onDoubleClick={start}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          start();
        }
      }}
    >
      {value ? structured ?? value : `${label}を入力`}
    </Tag>
  );
}

type BlockProps = {
  block: PortfolioBlock;
  onText?: (value: string) => void;
  imageEdit?: ImageSourceEdit;
  permitLinks: boolean;
  editing: boolean;
  labelClass?: string;
};

function PortfolioBlockView({ block, onText, imageEdit, permitLinks, editing, labelClass = 'portfolio-content-label' }: BlockProps) {
  if (block.type === 'image') {
    return <PortfolioImageView image={block} className="portfolio-content-block" edit={imageEdit}
      imageClassName={`portfolio-content-media${imageEdit ? '' : ' portfolio-content-block'}`} />;
  }
  if (block.type === 'link') {
    if (!permitLinks) return null;
    return editing
      ? <div className="portfolio-link"><EditableText value={block.label} label="リンクの表示名" onChange={onText} /></div>
      : <a className="portfolio-link" href={block.href} target="_blank" rel="noopener noreferrer">{block.label || 'リンクを開く'}</a>;
  }
  if (!block.text && !editing) return null;

  if (block.format === 'list' || block.format === 'tags' || block.format === 'callout') {
    const lines = block.text.split('\n');
    let content: React.ReactNode;
    if (block.format === 'list') {
      content = <ul>{lines.filter(Boolean).map((line, index) => <li key={index}>{line}</li>)}</ul>;
    } else if (block.format === 'tags') {
      content = <div className="career-tags">{lines.filter(Boolean).map((line, index) => <span key={index}>{line}</span>)}</div>;
    } else {
      const [heading, ...paragraphs] = lines;
      content = (
        <div className="career-achievement">
          <strong>{heading}</strong>
          {paragraphs.length > 0 && <p>{paragraphs.join('\n')}</p>}
        </div>
      );
    }
    return (
      <div className="portfolio-content-block">
        <EditableText value={block.text} label="本文" onChange={onText} multiline structured={content} />
      </div>
    );
  }
  if (block.format === 'heading') {
    return <h4 className="portfolio-content-block"><EditableText value={block.text} label="小見出し" onChange={onText} /></h4>;
  }
  return (
    <p className={`portfolio-content-block ${block.format === 'label' ? labelClass : ''}`.trim()}>
      <EditableText value={block.text} label={block.format === 'label' ? 'ラベル' : '本文'} onChange={onText}
        multiline={block.format !== 'label'} />
    </p>
  );
}

type ItemProps = {
  item: PortfolioItem;
  section: PortfolioSection;
  inline?: InlineEditing;
  imageEditing?: ImageEditing;
  permitLinks: boolean;
  isWorksPage: boolean;
  isHomeSkillSection: boolean;
  insideAccent: boolean;
  dragEvents?: Pick<React.HTMLAttributes<HTMLElement>,
    'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture' | 'onClickCapture'>;
  onMoveKey?: React.KeyboardEventHandler<HTMLElement>;
  onDelete?: React.MouseEventHandler<HTMLButtonElement>;
  onAddImage?: () => void;
  dragging?: boolean;
  dropBefore?: 'inline' | 'block';
};

function PortfolioItemView({
  item, section, inline, imageEditing, permitLinks, isWorksPage, isHomeSkillSection, insideAccent,
  dragEvents, onMoveKey, onDelete, onAddImage, dragging, dropBefore,
}: ItemProps) {
  const timeline = section.layout === 'timeline';
  const layout = isHomeSkillSection ? 'skill' : item.layout;
  const firstBlock = item.blocks[0];
  const leadingLabel = !isHomeSkillSection && (timeline || layout === 'dark') &&
    firstBlock?.type === 'text' && firstBlock.format === 'label'
    ? firstBlock : undefined;
  const body = leadingLabel ? item.blocks.slice(1) : item.blocks;
  const media = body.filter((block): block is Extract<PortfolioBlock, { type: 'image' }> =>
    block.type === 'image' && Boolean(block.src || imageEditing));
  const workColumns = isWorksPage && media.length > 0;
  const groupedMedia = media.length > 0 && (isWorksPage || ['split', 'skill', 'social'].includes(layout));
  const split = !workColumns && layout === 'split' && groupedMedia;
  const social = !workColumns && layout === 'social' && groupedMedia;
  const Heading = section.title ? 'h3' : 'h2';
  const classes = [
    'portfolio-content-item',
    insideAccent ? '' : item.layout === 'accent' ? 'portfolio-accent-card' : 'portfolio-card',
    split ? 'portfolio-story' : '',
    workColumns ? 'portfolio-work-item' : '',
    social ? 'social-card' : '',
    item.layout === 'dark' ? 'portfolio-content-item-dark' : '',
    timeline ? 'career-card' : '',
  ].filter(Boolean).join(' ');

  function editImage(blockId: string): ImageSourceEdit | undefined {
    if (!imageEditing) return undefined;
    return {
      uploadImage: imageEditing.uploadImage,
      disabled: imageEditing.disabled,
      onSourceChange: src => imageEditing.blockSource(section.id, item.id, blockId, src),
      remove: {
        label: `画像枠${media.findIndex(block => block.id === blockId) + 1}を削除`,
        onClick: () => imageEditing.removeBlock(section.id, item.id, blockId),
      },
    };
  }

  const title = (item.title || inline) && (
    <Heading className={`portfolio-content-item-title${split ? ' portfolio-story-title' : ''}`}>
      <EditableText value={item.title} label="項目の見出し"
        onChange={inline && (value => inline.itemTitle(section.id, item.id, value))} />
    </Heading>
  );
  const copy = (
    <div className={`portfolio-content-copy${split ? ' portfolio-story-body' : ''}`}>
      {body.filter(block => !groupedMedia || block.type !== 'image').map(block => (
        <PortfolioBlockView
          key={block.id}
          block={block}
          permitLinks={permitLinks}
          editing={Boolean(inline)}
          labelClass={timeline ? 'career-position' : undefined}
          onText={inline && (value => inline.blockText(section.id, item.id, block.id, value))}
          imageEdit={block.type === 'image' ? editImage(block.id) : undefined}
        />
      ))}
    </div>
  );
  const images = groupedMedia && (
    <div className={workColumns ? 'portfolio-work-media' : split ? 'portfolio-story-media' : social ? 'portfolio-content-social-media' : 'home-skill-media'}>
      {media.map(block => (
        <PortfolioImageView key={block.id} image={block} edit={editImage(block.id)}
          imageClassName={split || workColumns ? 'portfolio-content-media' : social ? 'social-logo' : undefined} />
      ))}
    </div>
  );
  const label = leadingLabel && (
    <PortfolioBlockView
      block={leadingLabel}
      permitLinks={permitLinks}
      editing={Boolean(inline)}
      labelClass="career-period"
      onText={inline && (value => inline.blockText(section.id, item.id, leadingLabel.id, value))}
    />
  );
  const imageLimitReached = !canAddItemImage(item);
  const itemActions = onDelete && (
    <div className="portfolio-item-actions">
      {onAddImage && (
        <button type="button" className="portfolio-edit-button portfolio-add-image"
          disabled={imageLimitReached} onClick={onAddImage}>
          {imageLimitReached ? `画像枠は最大${MAX_ITEM_IMAGES}個` : '画像枠を追加'}
        </button>
      )}
      <button type="button" className="portfolio-edit-button portfolio-edit-danger"
        aria-label={`項目を削除（${item.title || '無題'}）`} onClick={onDelete}>
        項目を削除
      </button>
    </div>
  );

  return (
    <article className={classes} data-canvas-item={dragEvents ? item.id : undefined}
      data-canvas-source={dragging || undefined} data-canvas-before={dropBefore} {...dragEvents}
      tabIndex={onMoveKey ? 0 : undefined} aria-label={onMoveKey ? item.title || '無題の項目' : undefined}
      aria-keyshortcuts={onMoveKey ? 'ArrowUp ArrowDown' : undefined} onKeyDown={onMoveKey}
      onDragStart={dragEvents && (event => {
        if (event.target instanceof HTMLImageElement) event.preventDefault();
      })}>
      {timeline && <div className="career-marker" aria-hidden="true" />}
      {!workColumns && label}
      {workColumns ? (
        <>
          <div className="portfolio-work-columns">
            {images}
            <div className="portfolio-work-copy">{label}{title}{copy}</div>
          </div>
          {itemActions}
        </>
      ) : social ? <>{images}<div className="social-details">{title}{copy}{itemActions}</div></> : (
        <>
          {layout === 'skill' && images}
          {title}
          {layout !== 'skill' && images}
          {copy}
          {itemActions}
        </>
      )}
    </article>
  );
}

const sectionLayouts = {
  stack: 'portfolio-story-list',
  'two-columns': 'social-grid',
  'three-columns': 'portfolio-grid',
  timeline: 'career-timeline',
};

type CanvasActions = {
  addSection: () => void;
  addItem: (sectionId: string) => string;
  deleteSection: (sectionId: string) => void;
  deleteItem: (sectionId: string, itemId: string) => void;
  addItemImage: (sectionId: string, itemId: string) => void;
  moveItem: (itemId: string, sectionId: string, beforeItemId: string | null) => void;
};

export type ImageEditing = {
  uploadImage: UploadImage;
  disabled: boolean;
  pageSource: (src: string) => void;
  blockSource: (sectionId: string, itemId: string, blockId: string, src: string) => void;
  removeBlock: (sectionId: string, itemId: string, blockId: string) => void;
};

export default function PortfolioPage({ page, inline, actions, imageEditing, renderSectionSettings }: {
  page: PortfolioPageData;
  inline?: InlineEditing;
  actions?: CanvasActions;
  imageEditing?: ImageEditing;
  renderSectionSettings?: (section: PortfolioSection) => React.ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const addSectionButton = useRef<HTMLButtonElement>(null);
  const [openSectionSettings, setOpenSectionSettings] = useState<string | null>(null);
  const drag = useItemDrag(root, actions?.moveItem);
  const permitLinks = allowsLinks(page.path);
  const isWorksPage = page.path === '/deli';
  const portrait = page.image?.src || imageEditing ? (
    <PortfolioImageView image={page.image} imageClassName="home-profile-photo" label="メイン画像" lazy={false}
      edit={imageEditing && {
        uploadImage: imageEditing.uploadImage,
        disabled: imageEditing.disabled,
        onSourceChange: imageEditing.pageSource,
      }} />
  ) : null;

  function moveWithKeyboard(event: React.KeyboardEvent<HTMLElement>, section: PortfolioSection, itemIndex: number) {
    if (event.target !== event.currentTarget || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const nextIndex = itemIndex + (event.key === 'ArrowUp' ? -1 : 1);
    if (nextIndex < 0 || nextIndex >= section.items.length) return;
    const itemId = section.items[itemIndex].id;
    const beforeIndex = event.key === 'ArrowUp' ? nextIndex : nextIndex + 1;
    const card = event.currentTarget;
    actions?.moveItem(itemId, section.id, section.items[beforeIndex]?.id ?? null);
    requestAnimationFrame(() => card.focus());
  }

  function deleteItemFromCanvas(event: React.MouseEvent<HTMLButtonElement>, sectionId: string, itemId: string) {
    const card = event.currentTarget.closest('[data-canvas-item]');
    const next = card?.nextElementSibling ?? card?.previousElementSibling ??
      card?.closest('[data-canvas-section]')?.querySelector('.portfolio-canvas-add-item');
    actions?.deleteItem(sectionId, itemId);
    if (event.detail === 0 && next instanceof HTMLElement) requestAnimationFrame(() => next.focus());
  }

  function addItemFromCanvas(sectionId: string) {
    if (!actions) return;
    const itemId = actions.addItem(sectionId);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-canvas-item="${itemId}"]`)?.focus());
  }

  function deleteFromCanvas(event: React.MouseEvent<HTMLButtonElement>, sectionId: string) {
    const nextHeading = event.currentTarget.closest('section')?.nextElementSibling
      ?.querySelector<HTMLElement>('h2 .portfolio-inline-value');
    actions?.deleteSection(sectionId);
    if (event.detail === 0) {
      requestAnimationFrame(() => (nextHeading ?? addSectionButton.current)?.focus());
    }
  }

  return (
    <main className="portfolio-page" ref={root} data-canvas-dragging={Boolean(drag.view) || undefined}>
      <section className={`portfolio-hero${portrait ? ' home-profile-hero' : ''}${portrait && isWorksPage ? ' portfolio-work-hero' : ''}`}>
        {isWorksPage && portrait}
        <div className="portfolio-hero-content">
          {(page.eyebrow || inline) && (
            <p className="portfolio-hero-eyebrow"><EditableText value={page.eyebrow ?? ''} label="見出しの補足"
              onChange={inline && (value => inline.pageText('eyebrow', value))} /></p>
          )}
          <h1><EditableText value={page.title} label="ページの見出し"
            onChange={inline && (value => inline.pageText('title', value))} /></h1>
          {(page.subtitle || inline) && (
            <p className={page.path === '/' ? 'home-profile-kana' : undefined}>
              <EditableText value={page.subtitle ?? ''} label="ページの説明" multiline
                onChange={inline && (value => inline.pageText('subtitle', value))} />
            </p>
          )}
        </div>
        {!isWorksPage && portrait}
      </section>

      {page.sections.map(section => {
        const isHomeSkillSection = page.path === '/' && (section.id === 'work-skills' || section.id === 'school-skills');
        const insideAccent = section.layout === 'stack' && section.items.length === 1 &&
          section.items[0].layout === 'accent' && !section.items[0].title;
        const headingVisible = Boolean(section.title || inline);
        const target = drag.view?.target?.sectionId === section.id ? drag.view.target : null;
        const settingsOpen = openSectionSettings === section.id;
        const settingsId = `portfolio-section-settings-${section.id}`;
        const heading = headingVisible && (
          <h2 id={section.id}><EditableText value={section.title} label="セクションの見出し"
            onChange={inline && (value => inline.sectionTitle(section.id, value))} /></h2>
        );
        return (
          <section key={section.id} className={`portfolio-section${insideAccent ? ' portfolio-accent-card' : ''}`}
            data-canvas-section={actions ? section.id : undefined}
            aria-labelledby={headingVisible ? section.id : undefined}>
            {renderSectionSettings ? (
              <div className="portfolio-canvas-section-header">
                {heading}
                <div className="portfolio-canvas-section-actions">
                  <button type="button" className="portfolio-edit-button"
                    aria-label={`セクション設定（${section.title || '無題'}）`} aria-expanded={settingsOpen}
                    aria-controls={settingsOpen ? settingsId : undefined} disabled={!actions}
                    onClick={() => setOpenSectionSettings(settingsOpen ? null : section.id)}>
                    セクション設定
                  </button>
                  <button type="button" className="portfolio-section-delete"
                    aria-label={`セクションを削除（${section.title || '無題'}）`} disabled={!actions}
                    onClick={event => deleteFromCanvas(event, section.id)}>
                    セクションを削除
                  </button>
                </div>
              </div>
            ) : heading}
            {renderSectionSettings && settingsOpen && (
              <div className="portfolio-structure-editor portfolio-canvas-section-settings" id={settingsId}>
                {renderSectionSettings(section)}
              </div>
            )}
            <div className={sectionLayouts[section.layout]} data-canvas-items={Boolean(actions) || undefined}>
              {section.items.map((item, index) => (
                <PortfolioItemView key={item.id} item={item} section={section} inline={inline} imageEditing={imageEditing}
                  permitLinks={permitLinks} isWorksPage={isWorksPage} isHomeSkillSection={isHomeSkillSection}
                  insideAccent={insideAccent}
                  dragging={drag.view?.itemId === item.id}
                  dropBefore={target?.beforeItemId === item.id ? target.edge : undefined}
                  onMoveKey={actions && (event => moveWithKeyboard(event, section, index))}
                  onDelete={actions && (event => deleteItemFromCanvas(event, section.id, item.id))}
                  onAddImage={actions && (() => actions.addItemImage(section.id, item.id))}
                  dragEvents={actions && {
                    onPointerDown: event => drag.start(event, item.id),
                    onPointerMove: drag.move,
                    onPointerUp: drag.finish,
                    onPointerCancel: drag.cancelPointer,
                    onLostPointerCapture: drag.cancelPointer,
                    onClickCapture: drag.preventClickAfterDrag,
                  }} />
              ))}
            </div>
            {actions && (
              <button type="button" className="portfolio-canvas-add portfolio-canvas-add-item"
                data-canvas-end={target?.beforeItemId === null || undefined} onClick={() => addItemFromCanvas(section.id)}>
                <span aria-hidden="true">＋</span> 項目を追加
              </button>
            )}
          </section>
        );
      })}
      {actions && (
        <button ref={addSectionButton} type="button" className="portfolio-canvas-add portfolio-canvas-add-section"
          onClick={actions.addSection}>
          <span aria-hidden="true">＋</span> セクションを追加
        </button>
      )}
    </main>
  );
}
