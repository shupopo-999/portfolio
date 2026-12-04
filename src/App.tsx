import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import './App.css';
import './page-transitions.css';
import './accounts/accounts.css';
import Header from './components/Header';
import LoginPage from './accounts/LoginPage';
import AdminAccountsPage from './accounts/AdminAccountsPage';
import { accountRequest, AccountUser } from './accounts/api';
import { usePortfolio } from './content/usePortfolio';
import { createPage, movePortfolioPage, PageDropPosition } from './content/portfolioEdits';

import { BrowserRouter as Router, Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Webpack reads this runtime variable.
declare let __webpack_public_path__: string;
type ChunkFilename = (chunkId: string | number) => string;
declare let __webpack_get_script_filename__: ChunkFilename;
declare const __webpack_require__: { miniCssF: ChunkFilename };

let portfolioPagesLoaded = false;
const PortfolioPages = lazy(() => {
  if (process.env.NODE_ENV === 'production') {
    // Amplify keeps session cookies when the asset extension is encoded in the query.
    __webpack_public_path__ = '/api/portfolio/runtime?file=';
    const scriptFilename = __webpack_get_script_filename__;
    const styleFilename = __webpack_require__.miniCssF;
    const encodeDots = (filename: string) => filename.replace(/\./g, '%2E');
    __webpack_get_script_filename__ = chunkId => encodeDots(scriptFilename(chunkId));
    __webpack_require__.miniCssF = chunkId => encodeDots(styleFilename(chunkId));
  }
  return import(/* webpackChunkName: "portfolio-content" */ './components/PortfolioPages')
    .then((module) => {
      portfolioPagesLoaded = true;
      return module;
    }).catch(() => ({ default: PortfolioLoadError }));
});

type SlideDirection = 'forward' | 'backward';
type OutgoingPage = {
  location: ReturnType<typeof useLocation>;
  direction: SlideDirection;
};

type ReadySession = {
  status: 'ready';
  location: ReturnType<typeof useLocation>;
  user: AccountUser;
  entrySlide: SlideDirection;
};

type Session =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'error'; locationKey: string; message: string }
  | ReadySession;

const pageOrder = ['/', '/work-history', '/deli', '/blog', '/sns', '/admin/accounts'];
const slideDurationMs = 390;
const slideStyle = { '--portfolio-slide-duration': `${slideDurationMs}ms` } as React.CSSProperties;

function pageIndex(pathname: string, order: string[]) {
  return order.indexOf(pathname.toLowerCase().replace(/\/$/, '') || '/');
}

function App() {
  return <Router><PortfolioApp /></Router>;
}

function PortfolioApp() {
  const location = useLocation();
  const navigate = useNavigate();
  const [session, setSession] = useState<Session>({ status: 'loading' });
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [outgoingPage, setOutgoingPage] = useState<OutgoingPage | null>(null);
  const sessionRequest = useRef<AbortController | null>(null);
  const visibleSession = useRef<ReadySession | null>(null);
  const pageNavigation = useRef({ paths: pageOrder, editing: false });
  const user = session.status === 'ready' ? session.user : null;
  // The current page stays visible while the destination's session check runs.
  const displayedLocation = session.status === 'ready' ? session.location : location;
  const checkingSession = session.status === 'loading' ||
    (session.status === 'error' && session.locationKey !== location.key);
  const entrySlide = session.status === 'ready' ? session.entrySlide :
    session.status === 'signed-out' && /^\/login\/?$/i.test(location.pathname) ? 'forward' : null;

  const clearSession = useCallback(() => {
    sessionRequest.current?.abort();
    setOutgoingPage(null);
    visibleSession.current = null;
    setSession({ status: 'signed-out' });
    setLogoutError('');
  }, []);
  const portfolio = usePortfolio(user, displayedLocation.key, clearSession);

  useEffect(() => {
    pageNavigation.current = {
      paths: portfolio.document ? [...portfolio.document.pages.map(page => page.path), '/admin/accounts'] : pageOrder,
      editing: portfolio.editing,
    };
  }, [portfolio.document, portfolio.editing]);

  useEffect(() => {
    if (!outgoingPage) return;
    const timeout = window.setTimeout(() => {
      setOutgoingPage(current => current === outgoingPage ? null : current);
    }, slideDurationMs);
    return () => window.clearTimeout(timeout);
  }, [outgoingPage]);

  useEffect(() => {
    function checkSession() {
      sessionRequest.current?.abort();
      const controller = new AbortController();
      sessionRequest.current = controller;
      accountRequest<{ user: AccountUser | null }>('auth/session', { signal: controller.signal })
        .then(({ user }) => {
          if (controller.signal.aborted) return;
          if (!user) {
            setOutgoingPage(null);
            visibleSession.current = null;
            setSession({ status: 'signed-out' });
            return;
          }
          showPage(user);
        })
        .catch((error: Error) => {
          if (!controller.signal.aborted) {
            setOutgoingPage(null);
            visibleSession.current = null;
            setSession({ status: 'error', locationKey: location.key, message: error.message });
          }
        });
    }

    function showPage(user: AccountUser) {
      const previous = visibleSession.current;
      const sameAccount = previous?.user.id === user.id && previous.user.role === user.role;
      const { paths, editing } = pageNavigation.current;
      const previousIndex = previous ? pageIndex(previous.location.pathname, paths) : -1;
      const nextIndex = pageIndex(location.pathname, paths);

      function commit(entrySlide: SlideDirection) {
        const next: ReadySession = { status: 'ready', location, user, entrySlide };
        visibleSession.current = next;
        setSession(next);
      }

      if (sameAccount && previous.location.pathname === location.pathname) {
        commit(previous.entrySlide);
        return;
      }

      const direction = nextIndex >= 0 && previousIndex > nextIndex ? 'backward' : 'forward';
      const canPair = !editing && sameAccount && previousIndex >= 0 && nextIndex >= 0 &&
        (paths[nextIndex] === '/admin/accounts' || portfolioPagesLoaded) &&
        document.visibilityState === 'visible' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      setOutgoingPage(canPair ? { location: previous.location, direction } : null);
      commit(direction);
    }

    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) checkSession();
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'visible') checkSession();
    }

    checkSession();
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      sessionRequest.current?.abort();
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [location, sessionAttempt]);

  function retrySession() {
    setSession({ status: 'loading' });
    setSessionAttempt((attempt) => attempt + 1);
  }

  function toggleEditor() {
    if (user?.role !== 'admin' || !portfolio.document || portfolio.busy) return;
    setOutgoingPage(null);
    portfolio.toggleEditing();
    if (!portfolio.editing && /^\/admin\/accounts\/?$/i.test(location.pathname)) {
      navigate(portfolio.document.pages[0]?.path ?? '/');
    }
  }

  function addPage(title: string) {
    if (user?.role !== 'admin' || !portfolio.editing || portfolio.busy) return;
    const page = createPage(title);
    portfolio.update(current => ({ ...current, pages: [...current.pages, page] }));
    navigate(page.path);
  }

  function movePage(sourcePath: string, targetPath: string, position: PageDropPosition) {
    if (user?.role !== 'admin' || !portfolio.editing || portfolio.busy) return;
    portfolio.update(current => {
      const pages = movePortfolioPage(current.pages, sourcePath, targetPath, position);
      return pages === current.pages ? current : { ...current, pages };
    });
  }

  function finishLogin(user: AccountUser) {
    sessionRequest.current?.abort();
    window.location.replace(loginDestination(location.search, user.role));
  }

  async function logout() {
    setLoggingOut(true);
    setLogoutError('');
    try {
      await accountRequest<void>('auth/logout', { method: 'POST' });
      clearSession();
      window.location.replace('/login');
    } catch (error) {
      setLogoutError((error as Error).message);
    } finally {
      setLoggingOut(false);
    }
  }

  function renderPrivateRoute(element: React.ReactElement, adminOnly = false) {
    if (checkingSession) return <SessionLoading />;

    if (session.status === 'error') {
      return (
        <AccountStatus>
          <p className="account-error" role="alert">{session.message}</p>
          <button className="account-button account-button-secondary" type="button" onClick={retrySession}>
            再読み込み
          </button>
        </AccountStatus>
      );
    }

    if (!user) {
      const next = location.pathname + location.search + location.hash;
      return <Navigate to={`/login?${new URLSearchParams({ next })}`} replace />;
    }
    if (adminOnly && user.role !== 'admin') {
      return (
        <AccountStatus>
          <h1>アカウント管理</h1>
          <p>このページは管理者専用です。</p>
          <Link to="/">ホームへ戻る</Link>
        </AccountStatus>
      );
    }

    return element;
  }

  function renderPage(pageLocation: ReturnType<typeof useLocation>, direction: SlideDirection | null, outgoing = false) {
    const slideClass = outgoing ? 'portfolio-slide-out' : direction ? 'portfolio-slide-in' : '';
    return (
      <div
        key={pageLocation.pathname}
        className={`portfolio-transition-view ${slideClass}`.trim()}
        data-slide-direction={direction ?? undefined}
        inert={outgoing}
        aria-hidden={outgoing || undefined}
        aria-busy={!outgoing && (checkingSession || pageLocation.key !== location.key)}
      >
        <Routes location={pageLocation}>
          <Route path="/login" element={
            checkingSession
              ? <SessionLoading />
              : user
                ? <Navigate to={loginDestination(pageLocation.search, user.role)} replace />
                : <LoginPage onLogin={finishLogin} />
          } />
          <Route path="/admin/accounts" element={renderPrivateRoute(
            <AdminAccountsPage onSessionExpired={clearSession} />, true,
          )} />
          <Route path="*" element={renderPrivateRoute(
            <Suspense fallback={<AccountStatus><p role="status">ページを読み込み中…</p></AccountStatus>}>
              <PortfolioPages state={portfolio} outgoing={outgoing} />
            </Suspense>,
          )} />
        </Routes>
      </div>
    );
  }

  return (
    <div className="App">
      <Header
        user={user}
        loggingOut={loggingOut}
        onLogout={logout}
        pages={portfolio.document?.pages ?? []}
        editing={portfolio.editing}
        editDisabled={!portfolio.document || portfolio.busy}
        onToggleEditing={toggleEditor}
        onAddPage={addPage}
        onMovePage={movePage}
      />
      {portfolio.hasUnsavedChanges && !portfolio.editing && (
        <p className="portfolio-view-note" role="status">下書きのプレビューを表示しています。共有するには編集モードで保存してください。</p>
      )}
      {logoutError && <p className="account-error account-global-error" role="alert">{logoutError}</p>}
      {portfolio.notice && <p className="account-success portfolio-editor-notice" role="status">{portfolio.notice}</p>}
      <div className={outgoingPage ? 'portfolio-view-stack portfolio-is-sliding' : 'portfolio-view-stack'} style={slideStyle}>
        {outgoingPage && renderPage(outgoingPage.location, outgoingPage.direction, true)}
        {renderPage(displayedLocation, entrySlide)}
      </div>
    </div>
  );
}

function loginDestination(search: string, role: AccountUser['role']) {
  const next = new URLSearchParams(search).get('next');
  if (next) {
    const pathname = next.split(/[?#]/, 1)[0];
    if (/^\/(?:(?:work-history|blog|deli|sns|pages\/[a-z0-9-]{1,64})\/?)?$/i.test(pathname)) return next;
    if (role === 'admin' && /^\/admin\/accounts\/?$/i.test(pathname)) return next;
  }
  return role === 'admin' ? '/admin/accounts' : '/';
}

function SessionLoading() {
  return <AccountStatus><p role="status">ログイン状態を確認中…</p></AccountStatus>;
}

function PortfolioLoadError() {
  return (
    <AccountStatus>
      <p className="account-error" role="alert">ページを読み込めませんでした。</p>
      <button className="account-button account-button-secondary" type="button" onClick={() => window.location.reload()}>
        再読み込み
      </button>
    </AccountStatus>
  );
}

function AccountStatus({ children }: { children: React.ReactNode }) {
  return (
    <main className="portfolio-page account-page account-page-narrow">
      <section className="portfolio-card account-panel">{children}</section>
    </main>
  );
}

export default App;
