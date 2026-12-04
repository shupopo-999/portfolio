import React, { DragEvent, FormEvent, useEffect, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import type { AccountUser } from '../accounts/api';
import type { PortfolioPageData } from '../content/model';
import type { PageDropPosition } from '../content/portfolioEdits';

type Props = {
  user: AccountUser | null;
  loggingOut: boolean;
  onLogout: () => void;
  pages: Pick<PortfolioPageData, 'path' | 'navLabel'>[];
  editing: boolean;
  editDisabled: boolean;
  onToggleEditing: () => void;
  onAddPage: (title: string) => void;
  onMovePage: (sourcePath: string, targetPath: string, position: PageDropPosition) => void;
};

function AddPageButton({ disabled, onAdd }: { disabled: boolean; onAdd: (title: string) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function addPage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = title.trim();
    if (disabled || !name) return;
    onAdd(name);
    setTitle('');
    close();
  }

  return (
    <li>
      <button ref={trigger} type="button" className="portfolio-nav-add" aria-label="ページを追加"
        aria-expanded={open} aria-controls={open ? 'portfolio-add-page-form' : undefined}
        disabled={disabled} onClick={() => open ? close() : setOpen(true)}>
        <span aria-hidden="true">＋</span>
      </button>
      {open && (
        <form className="portfolio-page-create" id="portfolio-add-page-form" onSubmit={addPage}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
            }
          }}>
          <label>
            新しいページの名前
            <input ref={input} value={title} required maxLength={100} onChange={event => setTitle(event.target.value)} />
          </label>
          <div>
            <button type="submit" className="portfolio-page-create-submit" disabled={disabled || !title.trim()}>追加</button>
            <button type="button" onClick={close}>キャンセル</button>
          </div>
        </form>
      )}
    </li>
  );
}

function PageNavigation({ pages, editing, editDisabled, onAddPage, onMovePage }: Pick<
  Props, 'pages' | 'editing' | 'editDisabled' | 'onAddPage' | 'onMovePage'
>) {
  const reorderEnabled = editing && !editDisabled && pages.length > 1;
  const [draggedPath, setDraggedPath] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ path: string; position: PageDropPosition } | null>(null);

  function clearDrag() {
    setDraggedPath(null);
    setDropTarget(null);
  }

  function startDrag(event: DragEvent<HTMLAnchorElement>, path: string) {
    if (!reorderEnabled) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-portfolio-page', path);
    setDraggedPath(path);
  }

  function positionAtPointer(event: DragEvent<HTMLLIElement>): PageDropPosition {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return event.clientX < left + width / 2 ? 'before' : 'after';
  }

  function showDropTarget(event: DragEvent<HTMLLIElement>, path: string) {
    if (!reorderEnabled || !draggedPath || draggedPath === path) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const position = positionAtPointer(event);
    setDropTarget(current => current?.path === path && current.position === position ? current : { path, position });
  }

  function dropPage(event: DragEvent<HTMLLIElement>, path: string) {
    if (!reorderEnabled || !draggedPath || draggedPath === path) return;
    event.preventDefault();
    onMovePage(draggedPath, path, positionAtPointer(event));
    clearDrag();
  }

  return (
    <nav className="portfolio-header-nav" aria-label="メインナビゲーション">
      <ul>
        {pages.map(page => (
          <li key={page.path} className="portfolio-nav-page"
            data-page-dragging={draggedPath === page.path || undefined}
            data-page-drop={dropTarget?.path === page.path ? dropTarget.position : undefined}
            onDragOver={event => showDropTarget(event, page.path)}
            onDragLeave={event => {
              if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
                setDropTarget(current => current?.path === page.path ? null : current);
              }
            }}
            onDrop={event => dropPage(event, page.path)}
          >
            <NavLink to={page.path} end draggable={reorderEnabled}
              onDragStart={event => startDrag(event, page.path)} onDragEnd={clearDrag}>
              {page.navLabel}
            </NavLink>
          </li>
        ))}
        {editing && <AddPageButton disabled={editDisabled} onAdd={onAddPage} />}
      </ul>
    </nav>
  );
}

const Header = ({ user, loggingOut, onLogout, pages, editing, editDisabled, onToggleEditing, onAddPage, onMovePage }: Props) => (
  <header className="portfolio-header">
    <div className="portfolio-header-inner">
      <span className="portfolio-brand">ポートフォリオ</span>
      {user && (
        <>
          {(pages.length > 0 || (user.role === 'admin' && editing)) && (
            <PageNavigation pages={pages} editing={user.role === 'admin' && editing} editDisabled={editDisabled}
              onAddPage={onAddPage} onMovePage={onMovePage} />
          )}
          <div className="portfolio-account-nav">
            <span className="portfolio-account-name" title={user.username}>{user.username}</span>
            {user.role === 'admin' && (
              <>
                <NavLink to="/admin/accounts">アカウント管理</NavLink>
                <button type="button" className="portfolio-mode-switch" role="switch"
                  aria-label="編集モード" aria-checked={editing} onClick={onToggleEditing} disabled={editDisabled}>
                  <span className="portfolio-mode-track" aria-hidden="true" />
                  {editing ? '編集モード' : '閲覧モード'}
                </button>
              </>
            )}
            <button type="button" onClick={onLogout} disabled={loggingOut}>
              {loggingOut ? 'ログアウト中…' : 'ログアウト'}
            </button>
          </div>
        </>
      )}
    </div>
  </header>
);

export default Header;
