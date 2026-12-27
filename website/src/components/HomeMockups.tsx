/**
 * Continuous, tab-free visual animation showing how a click/input leaves the
 * browser, is processed on the server's real-domain Chromium context, and
 * returns as a lightweight HTML + CSS update (zero video).
 */
export function LiveFlowPreview() {
  return (
    <div className="hero-demo-card">
      <div className="hero-demo-grid">
        {/* Left: User's Browser */}
        <div className="mock-window mock-browser-win">
          <div className="mock-titlebar tint-blue">
            <span className="mock-dots colorful" aria-hidden="true">
              <i className="dot-r" />
              <i className="dot-y" />
              <i className="dot-g" />
            </span>
            <span className="mock-title">User&apos;s Browser</span>
            <span className="pill-blue">&lt;BibViewport /&gt;</span>
          </div>

          <div className="mock-app-shell">
            <div className="mock-app-sidebar" aria-hidden="true">
              <div className="mock-nav-brand">
                <span className="brand-dot" />
                Acme App
              </div>
              <div className="mock-nav-item">Overview</div>
              <div className="mock-nav-item active">ERP Portal</div>
              <div className="mock-nav-item">HR &amp; SSO</div>
              <div className="mock-nav-item">Billing</div>
            </div>

            <div className="mock-app-main">
              <div className="mock-urlbar">
                <span className="lock-dot" aria-hidden="true" />
                <span>https://erp.company.internal/orders</span>
              </div>

              <div className="mock-viewport-frame">
                <div className="mock-viewport-tag">&lt;BibViewport /&gt; · Native HTML</div>
                <div className="mock-erp-bar">
                  <div className="mock-erp-input filled">
                    <span>Order #4821</span>
                    <span className="typing-caret" aria-hidden="true" />
                  </div>
                  <div className="mock-erp-btn pulse-btn">Search</div>
                </div>

                <div className="mock-erp-rows">
                  <div className="mock-erp-row row-highlight-anim">
                    <span className="mono row-id">#4821</span>
                    <span className="row-desc">Cloud Servers Q4</span>
                    <span className="tag-green">Approved</span>
                  </div>
                  <div className="mock-erp-row">
                    <span className="mono row-id">#4820</span>
                    <span className="row-desc">Team Licenses</span>
                    <span className="tag-amber">Pending</span>
                  </div>
                  <div className="mock-erp-row">
                    <span className="mono row-id">#4819</span>
                    <span className="row-desc">Workstations</span>
                    <span className="tag-blue">Shipped</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="mock-footer">
            <span className="footer-dot green" />
            Crisp native HTML &amp; CSS · 0 video frames · 0 B/s when idle
          </div>
        </div>

        {/* Center: Smooth continuous round-trip WebSocket flow */}
        <div className="flow-conduit" aria-hidden="true">
          <div className="conduit-lane lane-out">
            <div className="conduit-line" />
            <div className="conduit-pill pill-out">click &amp; input &rarr;</div>
          </div>

          <div className="conduit-badge">WebSocket</div>

          <div className="conduit-lane lane-in">
            <div className="conduit-line" />
            <div className="conduit-pill pill-in">&larr; 3.4 KB HTML + CSS</div>
          </div>
        </div>

        {/* Right: Server Processing Box */}
        <div className="mock-window mock-server-win">
          <div className="mock-titlebar tint-violet">
            <span className="mock-dots colorful" aria-hidden="true">
              <i className="dot-r" />
              <i className="dot-y" />
              <i className="dot-g" />
            </span>
            <span className="mock-title">Your Node.js Server</span>
            <span className="pill-violet">bib/server</span>
          </div>

          <div className="server-pipeline">
            <div className="pipe-stage stage-1">
              <span className="pipe-indicator blue" />
              <div>
                <div className="pipe-title">Isolated Chromium Context</div>
                <div className="pipe-sub">Runs on real origin · SAML &amp; cookies work</div>
              </div>
            </div>

            <div className="pipe-stage stage-2">
              <span className="pipe-indicator violet" />
              <div>
                <div className="pipe-title">MutationObserver Active</div>
                <div className="pipe-sub">Extracts only DOM + CSSOM changes</div>
              </div>
            </div>

            <div className="pipe-stage stage-3">
              <span className="pipe-indicator green" />
              <div>
                <div className="pipe-title">Low-RAM Mode Enabled</div>
                <div className="pipe-sub">Skips server media · 0% video encoding CPU</div>
              </div>
            </div>
          </div>

          <div className="mock-footer">
            <span className="footer-dot violet" />
            X-Frame-Options: DENY bypassed · 120s reconnect grace
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Explicit visual comparison of resource usage for 50 concurrent users:
 * DOM/CSS streaming (bib) vs. Video/WebRTC remote browser streaming.
 */
export function ScaleComparisonCard() {
  return (
    <div className="scale-card">
      <div className="scale-header">
        <div>
          <h3>What 50 concurrent intranet users look like</h3>
          <p>Typical corporate portal workload (reading dashboards, filling forms, switching pages).</p>
        </div>
        <div className="scale-legend">
          <span className="legend-item">
            <i className="swatch-bib" /> bib (DOM + CSS)
          </span>
          <span className="legend-item">
            <i className="swatch-video" /> Video / WebRTC stream
          </span>
        </div>
      </div>

      <div className="scale-bars">
        <div className="scale-row">
          <div className="scale-row-head">
            <span>Network bandwidth (50 users)</span>
            <span className="mono">
              <strong className="txt-green">~0.5–2 Mbps burst</strong> vs.{' '}
              <span className="txt-rose">75–150 Mbps nonstop</span>
            </span>
          </div>
          <div className="bar-track">
            <div className="bar-fill bar-bib" style={{ width: '4%' }} />
          </div>
          <div className="bar-track">
            <div className="bar-fill bar-video" style={{ width: '96%' }} />
          </div>
        </div>

        <div className="scale-row">
          <div className="scale-row-head">
            <span>Server CPU (no H.264 / VP8 encoding)</span>
            <span className="mono">
              <strong className="txt-green">DOM diff on change only</strong> vs.{' '}
              <span className="txt-rose">30–60 FPS video encoding</span>
            </span>
          </div>
          <div className="bar-track">
            <div className="bar-fill bar-bib" style={{ width: '14%' }} />
          </div>
          <div className="bar-track">
            <div className="bar-fill bar-video" style={{ width: '92%' }} />
          </div>
        </div>

        <div className="scale-row">
          <div className="scale-row-head">
            <span>Server RAM (Low-RAM media skipping)</span>
            <span className="mono">
              <strong className="txt-green">~2.5–4 GB</strong> vs.{' '}
              <span className="txt-rose">~8–12 GB + GPU buffers</span>
            </span>
          </div>
          <div className="bar-track">
            <div className="bar-fill bar-bib" style={{ width: '30%' }} />
          </div>
          <div className="bar-track">
            <div className="bar-fill bar-video" style={{ width: '88%' }} />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Visual HTML comparison showing native DOM rendering clarity vs. compressed video streaming.
 */
export function DomVsVideoMockup() {
  return (
    <div className="compare-visual-grid">
      <div className="mock-window win-accent-green">
        <div className="mock-titlebar tint-green">
          <span className="mock-title">bib — Native HTML &amp; CSS</span>
          <span className="pill-green">0 B/s idle</span>
        </div>
        <div className="compare-sample crisp">
          <div className="sample-top-row">
            <div className="sample-heading">Purchase Order #4821</div>
            <span className="tag-green">Approved</span>
          </div>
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
          <div className="sample-note txt-green">
            Real DOM text — selectable, accessible, razor-sharp at any DPI or zoom.
          </div>
        </div>
        <div className="mock-footer">Patch size: 3.4 KB · Video encoding CPU: 0%</div>
      </div>

      <div className="mock-window win-accent-rose">
        <div className="mock-titlebar tint-rose">
          <span className="mock-title">Video / Screenshot Stream</span>
          <span className="pill-rose">2.4 Mbps nonstop</span>
        </div>
        <div className="compare-sample video-sim" aria-label="Simulated compressed video output">
          <div className="video-sim-content">
            <div className="sample-top-row">
              <div className="sample-heading">Purchase Order #4821</div>
              <span className="tag-green">Approved</span>
            </div>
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
            <div className="sample-note">
              Rendered as compressed video pixels — softer text on Retina screens, constant bitrate.
            </div>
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
        <div className="mock-titlebar tint-blue">
          <span className="mock-title">1. Session A</span>
          <span className="pill-blue">bib_8a4f</span>
        </div>
        <div className="context-card-body">
          <div className="mini-form-title">User signs in once</div>
          <div className="mini-field">alice@company.com</div>
          <div className="mini-field">••••••••••••</div>
          <div className="mini-pill-line blue">Entra ID / SAML completed</div>
        </div>
        <div className="mock-footer">bib.exportSessionContext(&quot;bib_8a4f&quot;)</div>
      </div>

      <div className="mock-window">
        <div className="mock-titlebar tint-amber">
          <span className="mock-title">2. Your Database</span>
          <span className="pill-amber">Encrypted JSON</span>
        </div>
        <div className="context-card-body mono-card">
          <div>{'{'}</div>
          <div className="indent">&quot;version&quot;: 1,</div>
          <div className="indent">
            &quot;cookies&quot;: 14 <span className="dim">// HttpOnly</span>,
          </div>
          <div className="indent">&quot;localStorage&quot;: 2 origins,</div>
          <div className="indent">&quot;sessionStorage&quot;: 1 origin,</div>
          <div className="indent">&quot;lastUrl&quot;: &quot;.../orders&quot;</div>
          <div>{'}'}</div>
        </div>
        <div className="mock-footer">PostgreSQL · Redis · S3 · Vault</div>
      </div>

      <div className="mock-window">
        <div className="mock-titlebar tint-green">
          <span className="mock-title">3. Session B (Next Day)</span>
          <span className="pill-green">bib_c91e</span>
        </div>
        <div className="context-card-body">
          <div className="mini-form-title">Opens already signed in</div>
          <div className="mock-erp-row row-static-matched" style={{ marginBottom: 6 }}>
            <span className="mono row-id">#4821</span>
            <span>Orders Dashboard</span>
          </div>
          <div className="mini-pill-line green">Hydrated via resolveInitialContext()</div>
        </div>
        <div className="mock-footer">Brand-new context · zero re-login</div>
      </div>
    </div>
  );
}

/**
 * Clean 3-column showcase with colorful miniature HTML wireframes for real-world use cases.
 */
export function UseCaseWireframes() {
  return (
    <div className="usecase-grid">
      <div className="usecase-card">
        <div className="wireframe wf-tint-blue" aria-hidden="true">
          <div className="wf-sidebar">
            <span />
            <span className="wf-blue" />
            <span />
          </div>
          <div className="wf-body">
            <div className="wf-bar" />
            <div className="wf-box wf-dashed-blue">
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
        <div className="wireframe wf-tint-green" aria-hidden="true">
          <div className="wf-col">
            <div className="wf-tabs">
              <span className="wf-tab active-green" />
              <span className="wf-tab" />
              <span className="wf-tab" />
            </div>
            <div className="wf-box wf-dashed-green">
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
        <div className="wireframe wf-tint-violet" aria-hidden="true">
          <div className="wf-col">
            <div className="wf-bar" />
            <div className="wf-split">
              <div className="wf-box">
                <div className="wf-line short" />
                <div className="wf-line" />
              </div>
              <div className="wf-box wf-dashed-violet">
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
