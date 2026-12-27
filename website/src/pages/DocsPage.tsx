import { useMemo, useState } from 'react';
import { DOC_PAGES } from '../data/docsContent';

interface DocsPageProps {
  activeId: string;
  repoUrl: string;
  onSelectPage: (pageId: string) => void;
}

export function DocsPage({ activeId, repoUrl, onSelectPage }: DocsPageProps) {
  const [filter, setFilter] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const currentIndex = Math.max(
    0,
    DOC_PAGES.findIndex((p) => p.id === activeId)
  );
  const current = DOC_PAGES[currentIndex] ?? DOC_PAGES[0];
  const prevPage = currentIndex > 0 ? DOC_PAGES[currentIndex - 1] : null;
  const nextPage = currentIndex < DOC_PAGES.length - 1 ? DOC_PAGES[currentIndex + 1] : null;

  const groupedPages = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? DOC_PAGES.filter(
          (p) =>
            p.title.toLowerCase().includes(q) ||
            p.lead.toLowerCase().includes(q) ||
            p.keywords.toLowerCase().includes(q)
        )
      : DOC_PAGES;

    const groups: Array<{ name: string; items: typeof DOC_PAGES }> = [];
    for (const item of filtered) {
      let group = groups.find((g) => g.name === item.group);
      if (!group) {
        group = { name: item.group, items: [] };
        groups.push(group);
      }
      group.items.push(item);
    }
    return groups;
  }, [filter]);

  const handleSelect = (id: string) => {
    onSelectPage(id);
    setMobileMenuOpen(false);
    window.scrollTo(0, 0);
  };

  return (
    <div className="docs-layout">
      <aside className={`docs-sidebar ${mobileMenuOpen ? 'open' : ''}`}>
        <input
          type="search"
          className="docs-filter"
          placeholder="Filter docs..."
          aria-label="Filter documentation pages"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <nav aria-label="Documentation">
          {groupedPages.map((group) => (
            <div key={group.name}>
              <div className="sidebar-group-title">{group.name}</div>
              {group.items.map((page) => (
                <button
                  key={page.id}
                  type="button"
                  className={`sidebar-link ${page.id === current.id ? 'active' : ''}`}
                  onClick={() => handleSelect(page.id)}
                >
                  {page.title}
                </button>
              ))}
            </div>
          ))}
          {groupedPages.length === 0 && (
            <div style={{ fontSize: 13, color: 'var(--text-faint)' }}>No matching pages.</div>
          )}
        </nav>
      </aside>

      <article className="docs-content">
        <button
          type="button"
          className="mobile-menu-btn"
          onClick={() => setMobileMenuOpen((v) => !v)}
        >
          {mobileMenuOpen ? 'Close Menu' : 'Docs Menu'}
        </button>

        <h1>{current.title}</h1>
        <p className="docs-lead">{current.lead}</p>

        {current.render(repoUrl)}

        <nav className="docs-pager" aria-label="Pagination">
          <div>
            {prevPage && (
              <button type="button" className="pager-btn" onClick={() => handleSelect(prevPage.id)}>
                <span className="pager-label">&larr; Previous</span>
                <span className="pager-title">{prevPage.title}</span>
              </button>
            )}
          </div>
          <div>
            {nextPage && (
              <button
                type="button"
                className="pager-btn"
                style={{ textAlign: 'right' }}
                onClick={() => handleSelect(nextPage.id)}
              >
                <span className="pager-label">Next &rarr;</span>
                <span className="pager-title">{nextPage.title}</span>
              </button>
            )}
          </div>
        </nav>
      </article>
    </div>
  );
}
