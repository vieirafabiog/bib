import { useEffect, useState } from 'react';

interface FlowStep {
  id: string;
  label: string;
  caption: string;
  wireDirection: 'to-server' | 'to-client' | 'resume';
  packetLabel: string;
  clientStatus: string;
  searchValue: string;
  highlightRow: boolean;
  serverLines: string[];
  statsText: string;
}

const FLOW_STEPS: FlowStep[] = [
  {
    id: 'navigate',
    label: '1. Navigate',
    caption: 'Your app mounts <BibViewport /> and points it at a portal that sends X-Frame-Options: DENY.',
    wireDirection: 'to-server',
    packetLabel: 'navigate ->',
    clientStatus: 'connected · bib_8a4f',
    searchValue: '',
    highlightRow: false,
    serverLines: [
      'context  bib_8a4f (isolated)',
      'origin   https://erp.company.internal',
      'header   X-Frame-Options: DENY (running on real domain)',
      'media    12 images skipped on server (Low-RAM)',
    ],
    statsText: '14.6 KB HTML+CSS · 4 stylesheets cached',
  },
  {
    id: 'interact',
    label: '2. Type & Click',
    caption: 'The user types inside the mirrored box. Events stream in FIFO order over WebSocket.',
    wireDirection: 'to-server',
    packetLabel: 'input "#4821" + click ->',
    clientStatus: 'connected · bib_8a4f',
    searchValue: '#4821',
    highlightRow: false,
    serverLines: [
      'queue    FIFO input(f0_18, "#4821")',
      'queue    FIFO click(f0_21, "Filter")',
      'network  GET /api/orders?q=4821  200 OK',
      'cookies  HttpOnly session attached natively',
    ],
    statsText: 'input preserved · 0 cursor jump',
  },
  {
    id: 'patch',
    label: '3. Live DOM Patch',
    caption: 'MutationObserver triggers a keyed DOM update. Unchanged styles and images never flicker.',
    wireDirection: 'to-client',
    packetLabel: '<- 3.4 KB DOM patch',
    clientStatus: 'connected · bib_8a4f',
    searchValue: '#4821',
    highlightRow: true,
    serverLines: [
      'observer DOM mutation detected (65ms debounce)',
      'styles   4/4 <style> keys unchanged (0 FOUC)',
      'morph    matched 42 nodes by data-bib-id',
      'idle     0 B/s once page settles',
    ],
    statsText: '3.4 KB patch · 0 video frames · native text',
  },
  {
    id: 'resume',
    label: '4. Drop & Resume',
    caption: 'If Wi-Fi drops, the server holds the live context for 120s and resumes with state intact.',
    wireDirection: 'resume',
    packetLabel: 'reconnect ?sid=bib_8a4f',
    clientStatus: 'resumed · bib_8a4f',
    searchValue: '#4821',
    highlightRow: true,
    serverLines: [
      'socket   disconnected -> grace timer 120s',
      'socket   reattached ?sid=bib_8a4f (resumed=true)',
      'state    open form & JS memory preserved',
      'sync     fresh snapshot pushed in 11ms',
    ],
    statsText: 'resumed=true · 0 lost keystrokes',
  },
];

/**
 * Interactive HTML simulation illustrating the live client <-> WebSocket <-> server
 * DOM/CSS streaming loop without relying on heavy video or static screenshots.
 */
export function LiveFlowPreview() {
  const [stepIdx, setStepIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);

  useEffect(() => {
    if (!autoPlay) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const id = window.setInterval(() => {
      setStepIdx((prev) => (prev + 1) % FLOW_STEPS.length);
    }, 3400);
    return () => window.clearInterval(id);
  }, [autoPlay]);

  const step = FLOW_STEPS[stepIdx] ?? FLOW_STEPS[0];

  return (
    <div className="mockup-showcase">
      <div className="flow-controls">
        <div className="flow-step-buttons" role="tablist" aria-label="Simulation steps">
          {FLOW_STEPS.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={idx === stepIdx}
              className={`flow-step-btn ${idx === stepIdx ? 'active' : ''}`}
              onClick={() => {
                setStepIdx(idx);
                setAutoPlay(false);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="flow-play-toggle"
          onClick={() => setAutoPlay((v) => !v)}
        >
          {autoPlay ? 'Pause' : 'Play'}
        </button>
      </div>

      <div className="flow-stage">
        {/* Left: Host App + Bare <BibViewport /> */}
        <div className="mock-window">
          <div className="mock-titlebar">
            <span className="mock-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="mock-title">Your Web App (Browser)</span>
            <span className={`mock-status-dot ${step.id === 'resume' ? 'resumed' : ''}`}>
              {step.clientStatus}
            </span>
          </div>

          <div className="mock-app-shell">
            <div className="mock-app-sidebar" aria-hidden="true">
              <div className="mock-nav-brand">Acme Intranet</div>
              <div className="mock-nav-item">Home</div>
              <div className="mock-nav-item active">ERP Portal</div>
              <div className="mock-nav-item">HR &amp; Payroll</div>
              <div className="mock-nav-item">Reports</div>
            </div>

            <div className="mock-app-main">
              <div className="mock-urlbar">
                <span>https://erp.company.internal/orders</span>
              </div>

              <div className="mock-viewport-frame">
                <div className="mock-viewport-tag">&lt;BibViewport /&gt;</div>
                <div className="mock-erp-bar">
                  <div className={`mock-erp-input ${step.searchValue ? 'filled' : ''}`}>
                    {step.searchValue || 'Filter order...'}
                  </div>
                  <div className={`mock-erp-btn ${step.id === 'interact' ? 'pressed' : ''}`}>
                    Filter
                  </div>
                </div>

                <div className="mock-erp-rows">
                  <div className={`mock-erp-row ${step.highlightRow ? 'matched' : ''}`}>
                    <span className="mono">#4821</span>
                    <span>Cloud Servers Q4</span>
                    <span className="mock-row-status">Approved</span>
                  </div>
                  {!step.highlightRow && (
                    <>
                      <div className="mock-erp-row">
                        <span className="mono">#4820</span>
                        <span>Office Licenses</span>
                        <span className="mock-row-status muted">Pending</span>
                      </div>
                      <div className="mock-erp-row">
                        <span className="mono">#4819</span>
                        <span>Hardware Refresh</span>
                        <span className="mock-row-status muted">Shipped</span>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
          <div className="mock-footer">{step.statsText}</div>
        </div>

        {/* Middle: Animated WebSocket conduit */}
        <div className="flow-wire" aria-hidden="true">
          <div className="flow-wire-track">
            <div key={step.id} className={`flow-packet dir-${step.wireDirection}`}>
              {step.packetLabel}
            </div>
          </div>
          <div className="flow-wire-label">WebSocket /__bib_ws__</div>
        </div>

        {/* Right: Server Engine Inspector */}
        <div className="mock-window mock-server-window">
          <div className="mock-titlebar">
            <span className="mock-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="mock-title">Your Node.js Server (bib/server)</span>
          </div>
          <div className="mock-terminal">
            {step.serverLines.map((line, i) => (
              <div key={i} className="mock-terminal-line">
                <span className="mock-term-prompt">$</span>
                <span>{line}</span>
              </div>
            ))}
          </div>
          <div className="mock-footer">1 shared Chromium · isolated BrowserContext</div>
        </div>
      </div>

      <p className="flow-caption">{step.caption}</p>
    </div>
  );
}

/**
 * Visual HTML comparison showing native DOM rendering clarity vs. compressed video streaming.
 */
export function DomVsVideoMockup() {
  return (
    <div className="compare-visual-grid">
      <div className="mock-window">
        <div className="mock-titlebar">
          <span className="mock-title">bib — Native HTML &amp; CSS</span>
          <span className="mock-metric-ok">0 B/s idle</span>
        </div>
        <div className="compare-sample crisp">
          <div className="sample-heading">Purchase Order #4821</div>
          <div className="sample-sub">Vendor: Northwind Systems · Cost Center: ENG-04</div>
          <div className="sample-table">
            <div>
              <span>Compute Nodes (x4)</span>
              <span className="mono">$1,280.00</span>
            </div>
            <div>
              <span>Support Contract</span>
              <span className="mono">$420.00</span>
            </div>
          </div>
          <div className="sample-note">Text is real DOM — selectable, accessible, sharp at 200% zoom.</div>
        </div>
        <div className="mock-footer">Update: 3.4 KB diff · Server video CPU: 0%</div>
      </div>

      <div className="mock-window">
        <div className="mock-titlebar">
          <span className="mock-title">Video / Screenshot Stream</span>
          <span className="mock-metric-warn">2.4 Mbps</span>
        </div>
        <div className="compare-sample video-sim" aria-label="Simulated compressed video output">
          <div className="video-sim-content">
            <div className="sample-heading">Purchase Order #4821</div>
            <div className="sample-sub">Vendor: Northwind Systems · Cost Center: ENG-04</div>
            <div className="sample-table">
              <div>
                <span>Compute Nodes (x4)</span>
                <span className="mono">$1,280.00</span>
              </div>
              <div>
                <span>Support Contract</span>
                <span className="mono">$420.00</span>
              </div>
            </div>
            <div className="sample-note">Rendered as video pixels — softer text on HiDPI, continuous bitrate.</div>
          </div>
        </div>
        <div className="mock-footer">Continuous H.264 / WebRTC encoding per connected user</div>
      </div>
    </div>
  );
}

/**
 * Visual 3-card diagram illustrating PortableUserContext across completely separate sessions.
 */
export function ContextPersistenceMockup() {
  return (
    <div className="context-flow-grid">
      <div className="mock-window">
        <div className="mock-titlebar">
          <span className="mock-title">Session A · bib_8a4f</span>
        </div>
        <div className="context-card-body">
          <div className="mini-form-title">Sign in once</div>
          <div className="mini-field">alice@company.com</div>
          <div className="mini-field">••••••••••••</div>
          <div className="mini-pill-line">Microsoft Entra ID / SAML completed</div>
        </div>
        <div className="mock-footer">bib.exportSessionContext(&quot;bib_8a4f&quot;)</div>
      </div>

      <div className="mock-window">
        <div className="mock-titlebar">
          <span className="mock-title">Your Storage (Encrypted JSON)</span>
        </div>
        <div className="context-card-body mono-card">
          <div>{'{'}</div>
          <div className="indent">&quot;version&quot;: 1,</div>
          <div className="indent">&quot;cookies&quot;: 14 <span className="dim">// incl. HttpOnly</span>,</div>
          <div className="indent">&quot;localStorage&quot;: 2 origins,</div>
          <div className="indent">&quot;sessionStorage&quot;: 1 origin,</div>
          <div className="indent">&quot;lastUrl&quot;: &quot;.../orders&quot;</div>
          <div>{'}'}</div>
        </div>
        <div className="mock-footer">PostgreSQL · Redis · S3 · Vault</div>
      </div>

      <div className="mock-window">
        <div className="mock-titlebar">
          <span className="mock-title">Session B · bib_c91e (Next Day)</span>
        </div>
        <div className="context-card-body">
          <div className="mini-form-title">Already signed in</div>
          <div className="mock-erp-row matched" style={{ marginBottom: 6 }}>
            <span className="mono">#4821</span>
            <span>Orders Dashboard</span>
          </div>
          <div className="mini-pill-line">Hydrated via resolveInitialContext()</div>
        </div>
        <div className="mock-footer">Fresh BrowserContext · zero re-login</div>
      </div>
    </div>
  );
}

/**
 * Clean 3-column showcase with miniature HTML wireframes for real-world use cases.
 */
export function UseCaseWireframes() {
  return (
    <div className="usecase-grid">
      <div className="usecase-card">
        <div className="wireframe" aria-hidden="true">
          <div className="wf-sidebar">
            <span />
            <span className="wf-accent" />
            <span />
          </div>
          <div className="wf-body">
            <div className="wf-bar" />
            <div className="wf-box wf-dashed">
              <div className="wf-line short" />
              <div className="wf-line" />
              <div className="wf-line" />
            </div>
          </div>
        </div>
        <h3>Corporate Intranets &amp; ERPs</h3>
        <p>
          Keep legacy ERPs, HR portals, and SSO-protected internal tools inside one unified company
          shell without opening external browser tabs.
        </p>
      </div>

      <div className="usecase-card">
        <div className="wireframe" aria-hidden="true">
          <div className="wf-col">
            <div className="wf-tabs">
              <span className="wf-tab active" />
              <span className="wf-tab" />
              <span className="wf-tab" />
            </div>
            <div className="wf-box wf-dashed">
              <div className="wf-line short" />
              <div className="wf-line" />
              <div className="wf-line" />
            </div>
          </div>
        </div>
        <h3>Multi-Tab Workspaces</h3>
        <p>
          Mount multiple viewports side-by-side or behind custom tabs. Each session stays completely
          isolated with its own cookies and storage.
        </p>
      </div>

      <div className="usecase-card">
        <div className="wireframe" aria-hidden="true">
          <div className="wf-col">
            <div className="wf-bar" />
            <div className="wf-split">
              <div className="wf-box">
                <div className="wf-line short" />
                <div className="wf-line" />
              </div>
              <div className="wf-box wf-dashed">
                <div className="wf-line short" />
                <div className="wf-line" />
              </div>
            </div>
          </div>
        </div>
        <h3>Embedded Partner Portals</h3>
        <p>
          Embed billing consoles, analytics tools, or vendor dashboards that send{' '}
          <code>X-Frame-Options: DENY</code> right next to your own React UI.
        </p>
      </div>
    </div>
  );
}
