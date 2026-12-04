import React from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import PortfolioEditor, { PortfolioSectionEditor } from '../content/PortfolioEditor';
import PortfolioPage from '../content/PortfolioPage';
import type { ImageEditing } from '../content/PortfolioPage';
import { InlineEditing, PortfolioItem, PortfolioPageData, PortfolioSection } from '../content/model';
import { appendItemImage, createImageBlock, createItem, createSection, movePortfolioItem } from '../content/portfolioEdits';
import { PortfolioState } from '../content/usePortfolio';
import './portfolio-workspace.css';

export default function PortfolioPages({ state, outgoing = false }: { state: PortfolioState; outgoing?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { document, editing, busy, update } = state;
  const pathname = location.pathname.toLowerCase().replace(/\/$/, '') || '/';
  const page = document?.pages.find(entry => entry.path === pathname) ?? null;

  function changePage(change: (current: PortfolioPageData) => PortfolioPageData) {
    if (!page) return;
    update(current => ({
      ...current,
      pages: current.pages.map(entry => entry.id === page.id ? change(entry) : entry),
    }));
  }

  function changeItem(sectionId: string, itemId: string, change: (item: PortfolioItem) => PortfolioItem) {
    changePage(current => ({
      ...current,
      sections: current.sections.map(section => section.id !== sectionId ? section : {
        ...section,
        items: section.items.map(item => item.id === itemId ? change(item) : item),
      }),
    }));
  }

  function deleteSection(sectionId: string) {
    changePage(current => ({
      ...current,
      sections: current.sections.filter(section => section.id !== sectionId),
    }));
  }

  function deleteItem(sectionId: string, itemId: string) {
    changePage(current => ({
      ...current,
      sections: current.sections.map(section => section.id === sectionId
        ? { ...section, items: section.items.filter(item => item.id !== itemId) }
        : section),
    }));
  }

  const renderSectionSettings = (section: PortfolioSection) => page && (
    <PortfolioSectionEditor section={section} page={page} updatePage={changePage}
      onDeleteItem={itemId => deleteItem(section.id, itemId)} saving={busy} />
  );

  const inline: InlineEditing = {
    pageText: (field, value) => changePage(current => ({ ...current, [field]: value })),
    sectionTitle: (sectionId, title) => changePage(current => ({
      ...current,
      sections: current.sections.map(section => section.id === sectionId ? { ...section, title } : section),
    })),
    itemTitle: (sectionId, itemId, title) => changeItem(sectionId, itemId, item => ({ ...item, title })),
    blockText: (sectionId, itemId, blockId, value) => changeItem(sectionId, itemId, item => ({
      ...item,
      blocks: item.blocks.map(block => {
        if (block.id !== blockId) return block;
        if (block.type === 'text') return { ...block, text: value };
        if (block.type === 'link') return { ...block, label: value };
        return block;
      }),
    })),
  };

  const imageEditing: ImageEditing = {
    uploadImage: state.uploadImage,
    disabled: busy,
    pageSource: src => changePage(current => ({ ...current, image: { src, alt: current.image?.alt ?? '' } })),
    blockSource: (sectionId, itemId, blockId, src) => changeItem(sectionId, itemId, item => ({
      ...item,
      blocks: item.blocks.map(block => block.id === blockId && block.type === 'image' ? { ...block, src } : block),
    })),
    removeBlock: (sectionId, itemId, blockId) => changeItem(sectionId, itemId, item => ({
      ...item,
      blocks: item.blocks.filter(block => block.type !== 'image' || block.id !== blockId),
    })),
  };

  const actions = {
    addSection() {
      const section = createSection();
      changePage(current => ({ ...current, sections: [...current.sections, section] }));
    },
    addItem(sectionId: string) {
      const item = createItem();
      changePage(current => ({
        ...current,
        sections: current.sections.map(section => section.id === sectionId
          ? { ...section, items: [...section.items, item] }
          : section),
      }));
      return item.id;
    },
    deleteSection,
    deleteItem,
    addItemImage(sectionId: string, itemId: string) {
      const block = createImageBlock();
      changeItem(sectionId, itemId, item => appendItemImage(item, block));
    },
    moveItem(itemId: string, targetSectionId: string, beforeItemId: string | null) {
      changePage(current => movePortfolioItem(current, itemId, targetSectionId, beforeItemId));
    },
  };

  if (!document) {
    if (outgoing) return null;
    return (
      <main className="portfolio-page">
        <section className="portfolio-card">
          {state.loadError ? (
            <>
              <p className="account-error" role="alert">{state.loadError}</p>
              <button className="account-button account-button-secondary" type="button" onClick={state.retry}>
                再読み込み
              </button>
            </>
          ) : <p role="status">ポートフォリオを読み込み中…</p>}
        </section>
      </main>
    );
  }

  if (!editing || outgoing) {
    if (!page && outgoing) return null;
    if (!page && document.pages[0]) return <Navigate to={document.pages[0].path} replace />;
    return page ? <PortfolioPage page={page} /> : <EmptyPortfolio />;
  }

  return (
    <div className="portfolio-workspace">
      <section className="portfolio-card portfolio-edit-toolbar" aria-label="編集モード">
        <div>
          <h2>ポートフォリオを編集中</h2>
          <p>項目や上部のページ名をドラッグして並べ替えます。文字の編集はダブルクリックします。</p>
        </div>
        <div className="account-actions">
          <button className="account-button" type="button" disabled={busy || !state.hasUnsavedChanges} onClick={state.save}>
            変更を保存
          </button>
          <button className="account-button account-button-secondary" type="button"
            disabled={busy || !state.hasUnsavedChanges} onClick={state.discard}>
            編集を破棄
          </button>
        </div>
        {busy && <p className="portfolio-edit-message" role="status">処理中…</p>}
        {state.editError && <p className="account-error portfolio-edit-message" role="alert">{state.editError}</p>}
      </section>
      <div className="portfolio-edit-layout">
        {page ? (
          <PortfolioPage key={page.id} page={page} inline={busy ? undefined : inline} actions={busy ? undefined : actions}
            imageEditing={imageEditing} renderSectionSettings={renderSectionSettings} />
        ) : <EmptyPortfolio />}
        <PortfolioEditor
          document={document}
          page={page}
          update={update}
          onSelectPage={path => navigate(path)}
          saving={busy}
        />
      </div>
    </div>
  );
}

function EmptyPortfolio() {
  return (
    <main className="portfolio-page">
      <section className="portfolio-card"><p>ポートフォリオのページがありません。</p></section>
    </main>
  );
}
