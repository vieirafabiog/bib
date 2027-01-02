import { useRef, useState } from 'react';
import { BibViewport, type BibViewportHandle } from 'bib-browser/react';
import type { BibConnectionStatus } from 'bib-browser/protocol';

export function App() {
  const viewportRef = useRef<BibViewportHandle>(null);
  const [url, setUrl] = useState('https://example.com/');
  const [draft, setDraft] = useState('https://example.com/');
  const [status, setStatus] = useState<BibConnectionStatus>('idle');
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setUrl(draft);
        }}
        style={{
          display: 'flex',
          gap: 8,
          padding: 8,
          borderBottom: '1px solid #e2e8f0',
          alignItems: 'center',
        }}
      >
        <button type="button" disabled={!canGoBack} onClick={() => viewportRef.current?.back()}>
          Back
        </button>
        <button type="button" disabled={!canGoForward} onClick={() => viewportRef.current?.forward()}>
          Forward
        </button>
        <button type="button" onClick={() => viewportRef.current?.reload()}>
          Reload
        </button>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          style={{ flex: 1, padding: '6px 10px' }}
        />
        <button type="submit">Go</button>
        <span style={{ fontSize: 12, color: '#64748b' }}>{status}</span>
      </form>

      <div style={{ flex: 1, minHeight: 0 }}>
        <BibViewport
          ref={viewportRef}
          url={url}
          onStatusChange={(next) => setStatus(next)}
          onUrlChange={(nextUrl) => setDraft(nextUrl)}
          onHistoryChange={(back, fwd) => {
            setCanGoBack(back);
            setCanGoForward(fwd);
          }}
        />
      </div>
    </div>
  );
}
