import { useEffect, useState } from 'react';
import { DOC_PAGES } from './data/docsContent';
import { DocsPage } from './pages/DocsPage';
import { HomePage } from './pages/HomePage';

const REPO_URL =
  (import.meta.env.VITE_GITHUB_URL as string | undefined) || 'https://github.com/vieirafabiog/bib';

interface RouteState {
  view: 'home' | 'docs';
  docId: string;
}

function parseHashRoute(): RouteState {
  const hash = window.location.hash.replace(/^#\/?/, '');
  if (hash.startsWith('docs')) {
    const slug = hash.replace(/^docs\/?/, '') || 'introduction';
    const exists = DOC_PAGES.some((p) => p.id === slug);
    return { view: 'docs', docId: exists ? slug : 'introduction' };
  }
  return { view: 'home', docId: 'introduction' };
}

export function App() {
  const [route, setRoute] = useState<RouteState>(() => parseHashRoute());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = window.localStorage.getItem('bib_docs_theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // Ignore storage restrictions
    }
    return 'light';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem('bib_docs_theme', theme);
    } catch {
      // Ignore storage restrictions
    }
  }, [theme]);

  useEffect(() => {
    const onHashChange = () => setRoute(parseHashRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const goHome = () => {
    window.location.hash = '';
    setRoute({ view: 'home', docId: 'introduction' });
    window.scrollTo(0, 0);
  };

  const openDocs = (pageId = 'introduction') => {
    window.location.hash = `#/docs/${pageId}`;
    setRoute({ view: 'docs', docId: pageId });
    window.scrollTo(0, 0);
  };

  return (
    <>
      <header className="site-header">
        <div className="site-header-inner">
          <button type="button" className="brand" onClick={goHome}>
            <span>bib</span>
            <span className="brand-version">0.1.0</span>
          </button>

          <nav className="top-nav" aria-label="Main">
            <button
              type="button"
              className={`nav-link ${route.view === 'docs' && route.docId !== 'security-api' ? 'nav-active' : ''}`}
              onClick={() => openDocs('introduction')}
            >
              Docs
            </button>
            <button
              type="button"
              className={`nav-link ${route.view === 'docs' && route.docId === 'security-api' ? 'nav-active' : ''}`}
              onClick={() => openDocs('security-api')}
            >
              API
            </button>
            <a href={`${REPO_URL}/tree/main/examples`} target="_blank" rel="noreferrer">
              Examples
            </a>
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <button
              type="button"
              className="theme-btn"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            >
              {theme === 'light' ? 'Dark' : 'Light'}
            </button>
          </nav>
        </div>
      </header>

      {route.view === 'home' ? (
        <HomePage repoUrl={REPO_URL} onOpenDocs={openDocs} />
      ) : (
        <DocsPage activeId={route.docId} repoUrl={REPO_URL} onSelectPage={openDocs} />
      )}

      <footer className="site-footer">
        <div className="site-footer-inner">
          <span>bib — Released under the MIT License.</span>
          <div className="footer-links">
            <a href="#/docs/getting-started">Getting Started</a>
            <a href={`${REPO_URL}/blob/main/docs/INTERNALS.md`} target="_blank" rel="noreferrer">
              Internals
            </a>
            <a href={`${REPO_URL}/blob/main/SECURITY.md`} target="_blank" rel="noreferrer">
              Security
            </a>
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </>
  );
}
