import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createBibServer } from '../../dist/server/index.js';
import { isValidPortableContext } from '../../dist/protocol/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const CLIENT_BUNDLE = path.join(ROOT, 'dist/client/index.js');

function resolveChrome() {
  try {
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch {}
  for (const c of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

const SVG_LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="32"><rect width="120" height="32" rx="4" fill="#0ea5e9"/><text x="16" y="21" fill="#fff" font-family="sans-serif" font-size="14">bib logo</text></svg>`;

const HOST_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>bib E2E Host</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #0f172a; }
    #vp1 { width: 100%; height: 700px; }
    #vp2 { width: 100%; height: 200px; }
  </style>
</head>
<body>
  <div id="vp1"></div>
  <div id="vp2"></div>
  <script type="module">
    import { BibClient } from '/bib-client.js';
    window.__BibClient = BibClient;
    window.__errors = [];
    window.__popups = [];
    window.__bib = new BibClient({
      endpoint: '/__bib_ws__',
      reconnectBaseDelayMs: 250,
      heartbeatIntervalMs: 5000,
    });
    window.__bib.on('error', (err) => window.__errors.push(err));
    window.__bib.on('popup', (ev) => window.__popups.push(ev));
    window.__bib.mount(document.getElementById('vp1'));
  </script>
</body>
</html>`;

const FEATURES_HTML = `<!doctype html>
<html>
<head>
  <title>Features Target</title>
  <link rel="stylesheet" href="/target/styles.css" />
  <style>
    body { background: #0f172a; color: #f8fafc; font-family: sans-serif; padding: 16px; }
    .scroll-box { height: 90px; overflow-y: auto; border: 1px solid #475569; padding: 6px; }
    #hover-panel { display: none; }
    #hover-panel.open { display: block; color: #34d399; }
  </style>
</head>
<body>
  <h1 id="title">Features Page</h1>
  <img id="logo-img" src="/target/logo.svg" width="120" height="32" />

  <div id="shadow-host"></div>
  <div id="shadow-count">0</div>

  <canvas id="demo-canvas" width="160" height="50"></canvas>
  <button id="canvas-redraw">Redraw</button>

  <div>
    <input id="text-in" type="text" value="" />
    <div id="ce-in" contenteditable="true">init</div>
    <select id="role-sel">
      <option value="viewer">Viewer</option>
      <option value="admin">Admin</option>
    </select>
    <input id="agree-cb" type="checkbox" />
    <div id="form-out">text=|ce=init|role=viewer|cb=false</div>
  </div>

  <div>
    <div id="hover-trigger" style="padding:6px;background:#1e293b;display:inline-block;">Hover target</div>
    <div id="hover-panel">Hover Opened!</div>
  </div>

  <div id="scroll-box" class="scroll-box">
    <div style="height: 350px;">Scrollable inner content</div>
  </div>
  <div id="scroll-pos">0</div>

  <button id="popup-btn">Open Popup</button>

  <script>
    // Shadow DOM
    const host = document.getElementById('shadow-host');
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<style>.sbtn{color:#fff;background:#10b981;padding:4px 8px;}</style><button id="shadow-btn" class="sbtn">Shadow Click</button>';
    let sc = 0;
    sr.getElementById('shadow-btn').addEventListener('click', () => {
      sc++;
      document.getElementById('shadow-count').textContent = String(sc);
    });

    // Canvas
    const c = document.getElementById('demo-canvas');
    const ctx = c.getContext('2d');
    let frame = 0;
    const draw = () => {
      ctx.fillStyle = frame % 2 === 0 ? '#0284c7' : '#16a34a';
      ctx.fillRect(0, 0, 160, 50);
      ctx.fillStyle = '#ffffff';
      ctx.fillText('Frame ' + frame, 20, 30);
    };
    draw();
    document.getElementById('canvas-redraw').addEventListener('click', () => {
      frame++;
      draw();
    });

    // Forms + contenteditable
    const textIn = document.getElementById('text-in');
    const ceIn = document.getElementById('ce-in');
    const roleSel = document.getElementById('role-sel');
    const agreeCb = document.getElementById('agree-cb');
    const formOut = document.getElementById('form-out');
    const syncForm = () => {
      formOut.textContent = 'text=' + textIn.value + '|ce=' + ceIn.textContent + '|role=' + roleSel.value + '|cb=' + agreeCb.checked;
    };
    textIn.addEventListener('input', syncForm);
    ceIn.addEventListener('input', syncForm);
    roleSel.addEventListener('change', syncForm);
    agreeCb.addEventListener('change', syncForm);

    // Hover
    document.getElementById('hover-trigger').addEventListener('mouseenter', () => {
      document.getElementById('hover-panel').classList.add('open');
    });

    // Inner scroll
    const sb = document.getElementById('scroll-box');
    sb.addEventListener('scroll', () => {
      document.getElementById('scroll-pos').textContent = String(Math.round(sb.scrollTop));
    });

    // Popup
    document.getElementById('popup-btn').addEventListener('click', () => {
      window.open('/target/page2', '_blank');
    });
  </script>
</body>
</html>`;

const PAGE2_HTML = `<!doctype html>
<html>
<head><title>Page Two</title></head>
<body><h1 id="p2-title">Page Two Loaded</h1></body>
</html>`;

const POPUP_LAB_HTML = `<!doctype html>
<html>
<head><title>Popup & Login Redirect Lab</title></head>
<body>
  <h1 id="popup-lab-title">Popup Lab</h1>
  <a id="blank-link" href="/target/page2" target="_blank">Open Blank Link</a>

  <form id="post-blank-form" method="POST" action="/target/post-login-landing" target="_blank">
    <input type="hidden" name="token" value="sso_999" />
    <button id="post-blank-submit" type="submit">Login POST New Tab</button>
  </form>

  <button id="delayed-popup-btn">Delayed Redirect Popup</button>
  <button id="oauth-popup-btn">OAuth Self-Closing Popup</button>
  <div id="oauth-result">pending</div>

  <script>
    window.addEventListener('message', (e) => {
      if (e.data === 'oauth_done') {
        document.getElementById('oauth-result').textContent = 'oauth_done';
      }
    });
    document.getElementById('delayed-popup-btn').addEventListener('click', () => {
      const w = window.open('about:blank', '_blank');
      setTimeout(() => {
        if (w) w.location.href = '/target/delayed-dest';
      }, 450);
    });
    document.getElementById('oauth-popup-btn').addEventListener('click', () => {
      window.open('/target/oauth-callback', '_blank');
    });
  </script>
</body>
</html>`;

const DELAYED_DEST_HTML = `<!doctype html>
<html>
<head><title>Delayed Destination</title></head>
<body><h1 id="delayed-title">Delayed Redirect Succeeded</h1></body>
</html>`;

const OAUTH_CALLBACK_HTML = `<!doctype html>
<html>
<head><title>OAuth Callback</title></head>
<body>
  <p>Completing sign-in...</p>
  <script>
    if (window.opener) {
      window.opener.postMessage('oauth_done', '*');
    }
    setTimeout(() => window.close(), 180);
  </script>
</body>
</html>`;

const THEME_HTML = `<!doctype html>
<html>
<head>
  <title>Theme Test</title>
  <style>
    body { background: rgb(255, 255, 255); color: rgb(15, 23, 42); font-family: sans-serif; }
    @media (prefers-color-scheme: dark) {
      body { background: rgb(15, 23, 42); color: rgb(248, 250, 252); }
    }
  </style>
</head>
<body>
  <h1 id="theme-heading">Theme Target</h1>
  <div id="scheme-js">unknown</div>
  <img id="theme-img" src="/target/logo.svg" width="120" height="32" />
  <script>
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => {
      document.getElementById('scheme-js').textContent = mq.matches ? 'dark' : 'light';
    };
    update();
    mq.addEventListener('change', update);
  </script>
</body>
</html>`;

const RDP_CANVAS_HTML = `<!doctype html>
<html>
<head><title>Windows Remote Canvas Stream</title></head>
<body style="margin:0;background:#111;color:#fff;font-family:sans-serif;">
  <canvas id="rdp-screen" width="640" height="360" style="display:block;border:1px solid #334155;"></canvas>
  <div id="rdp-state">clicks=0|rclicks=0|wheel=0|keys=|blobs=0</div>
  <script>
    const cv = document.getElementById('rdp-screen');
    const ctx = cv.getContext('2d');
    const stateEl = document.getElementById('rdp-state');
    let tick = 0, clicks = 0, rclicks = 0, wheelCount = 0, keys = '', blobsDrawn = 0;

    function syncLabel() {
      stateEl.textContent = 'clicks=' + clicks + '|rclicks=' + rclicks + '|wheel=' + wheelCount + '|keys=' + keys + '|blobs=' + blobsDrawn;
    }

    // Draw live frames using Blob URLs (like Guacamole / noVNC / HTML5 RDP) without mutating the DOM!
    const svgFrame = (n) => '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="' +
      (n % 2 === 0 ? '#0369a1' : '#0f766e') +
      '"/><rect x="' + (20 + (n * 35) % 450) + '" y="60" width="120" height="80" fill="#f8fafc"/><text x="30" y="38" fill="#fff" font-size="24">WIN FRAME ' + n + '</text></svg>';

    function drawBlobFrame() {
      tick++;
      const blob = new Blob([svgFrame(tick)], { type: 'image/svg+xml' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, 0, 0, 640, 360);
        URL.revokeObjectURL(url);
        blobsDrawn++;
        if (blobsDrawn <= 1) syncLabel();
      };
      img.src = url;
    }

    drawBlobFrame();
    setInterval(() => {
      drawBlobFrame();
    }, 150);

    cv.addEventListener('mousedown', (e) => {
      if (e.button === 0) clicks++;
      syncLabel();
    });
    cv.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      rclicks++;
      syncLabel();
    });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.deltaY !== 0) wheelCount++;
      syncLabel();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key.length === 1) {
        keys += e.key;
        syncLabel();
      }
    });
  </script>
</body>
</html>`;

const NESTED_HOST_HTML = `<!doctype html>
<html>
<head><title>Nested Host</title></head>
<body>
  <h1>Nested Host</h1>
  <iframe id="child-xfo" src="/target/nested-child" style="width:400px;height:180px;"></iframe>
</body>
</html>`;

const NESTED_CHILD_HTML = `<!doctype html>
<html>
<head><title>Nested Child</title></head>
<body>
  <h2>Nested XFO Child</h2>
  <div id="nested-loc">loading</div>
  <button id="nested-btn">Click Nested</button>
  <span id="nested-count">0</span>
  <script src="nested-app.js"></script>
</body>
</html>`;

const NESTED_CHILD_JS = `
document.getElementById('nested-loc').textContent = 'PATH:' + location.pathname;
let n = 0;
document.getElementById('nested-btn').addEventListener('click', () => {
  n++;
  document.getElementById('nested-count').textContent = String(n);
});
`;

const STORAGE_HTML = `<!doctype html>
<html>
<head><title>Storage & Auth Target</title></head>
<body>
  <h1>Storage Target</h1>
  <div>Counter: <span id="counter">0</span></div>
  <button id="inc-btn">+1</button>
  <button id="login-btn">Simulate Login</button>
  <div id="auth-state">anonymous</div>
  <script>
    let count = 0;
    document.getElementById('inc-btn').addEventListener('click', () => {
      count++;
      document.getElementById('counter').textContent = String(count);
    });

    async function refreshAuthState() {
      const resp = await fetch('/target/whoami');
      const data = await resp.json();
      const ls = localStorage.getItem('user_name') || '';
      const ss = sessionStorage.getItem('tab_secret') || '';
      document.getElementById('auth-state').textContent =
        'httpOnly=' + (data.httpOnly || '') + '|ls=' + ls + '|ss=' + ss;
    }

    document.getElementById('login-btn').addEventListener('click', async () => {
      await fetch('/target/set-httponly', { method: 'POST' });
      localStorage.setItem('user_name', 'Alice');
      sessionStorage.setItem('tab_secret', 'ss_Alice');
      await refreshAuthState();
    });

    void refreshAuthState();
  </script>
</body>
</html>`;

const DIALOGS_HTML = `<!doctype html>
<html>
<head><title>Native Dialogs Target</title></head>
<body>
  <h1 id="dlg-title">Dialogs Lab</h1>
  <button id="alert-btn">Alert</button>
  <button id="confirm-btn">Confirm</button>
  <button id="prompt-btn">Prompt</button>
  <div id="dlg-out">idle</div>
  <script>
    const out = document.getElementById('dlg-out');
    document.getElementById('alert-btn').addEventListener('click', () => {
      alert('Hello from alert');
      out.textContent = 'alert_closed';
    });
    document.getElementById('confirm-btn').addEventListener('click', () => {
      const result = confirm('Proceed?');
      out.textContent = 'confirm=' + result;
    });
    document.getElementById('prompt-btn').addEventListener('click', () => {
      const val = prompt('Name?', 'default');
      out.textContent = 'prompt=' + val;
    });
  </script>
</body>
</html>`;

const FILES_HTML = `<!doctype html>
<html>
<head><title>File Upload & Download Target</title></head>
<body>
  <h1 id="files-title">Files Lab</h1>
  <input id="upload-in" type="file" />
  <div id="upload-out">empty</div>
  <a id="download-link" href="/target/protected-file" download="report.txt">Download</a>
  <script>
    document.getElementById('upload-in').addEventListener('change', async (e) => {
      const file = e.target && e.target.files && e.target.files[0];
      if (!file) {
        document.getElementById('upload-out').textContent = 'none';
        return;
      }
      const text = await file.text();
      document.getElementById('upload-out').textContent =
        'uploaded=' + file.name + '|' + file.type + '|' + text;
    });
  </script>
</body>
</html>`;

const HARDENING_HTML = `<!doctype html>
<html>
<head>
  <title>Hardening Target</title>
  <meta http-equiv="refresh" content="3600;url=/target/blocked" />
</head>
<body>
  <h1 id="hardening-title">Hardening Page</h1>
  <img id="xss-img" src="x" onerror="window.__xss=1;parent.__xss=1" />
  <svg><script>window.__xss=2;parent.__xss=2</script></svg>
  <a id="bad-link" href="javascript:window.__xss=3">Bad</a>
  <object data="data:text/html,<script>parent.__xss=4</script>"></object>

  <iframe id="nested-cv-frame" src="/target/nested-canvas-no-shadow" style="width:260px;height:140px;"></iframe>

  <div id="sd-host"></div>
  <button id="sd-trigger">Trigger Shadow Update</button>

  <script>
    const sdHost = document.getElementById('sd-host');
    const sr = sdHost.attachShadow({ mode: 'open' });
    sr.innerHTML = '<div id="sd-live">initial</div>';
    document.getElementById('sd-trigger').addEventListener('click', () => {
      setTimeout(() => {
        sr.getElementById('sd-live').textContent = 'shadow_updated';
      }, 200);
    });
  </script>
</body>
</html>`;

const NESTED_CANVAS_NO_SHADOW_HTML = `<!doctype html>
<html>
<head><title>Nested Canvas No Shadow</title></head>
<body style="margin:0;padding:8px;">
  <canvas id="nested-cv" width="160" height="60"></canvas>
  <div id="nested-cv-out">idle</div>
  <script>
    const cv = document.getElementById('nested-cv');
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(0, 0, 160, 60);
    cv.addEventListener('click', () => {
      document.getElementById('nested-cv-out').textContent = 'clicked';
    });
  </script>
</body>
</html>`;

const results = [];
function record(name, passed, details) {
  results.push({ name, passed, details });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}: ${details}`);
}

async function waitForMirror(page, selector, predicateFn, arg, timeoutMs = 15_000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const handle = await page.$(`${selector} iframe`);
      const frame = handle ? await handle.contentFrame() : null;
      if (frame) {
        last = await frame.evaluate(predicateFn, arg);
        if (last && last.ok) return last;
      }
    } catch {}
    await page.waitForTimeout(150);
  }
  return last || { ok: false, reason: 'timeout' };
}

async function getMirrorFrame(page, selector = '#vp1') {
  const handle = await page.waitForSelector(`${selector} iframe`, { timeout: 10_000 });
  const frame = await handle.contentFrame();
  if (!frame) throw new Error(`Mirror iframe not found inside ${selector}`);
  return frame;
}

async function run() {
  if (!fs.existsSync(CLIENT_BUNDLE)) {
    throw new Error('dist/client/index.js not found — run "npm run build" first.');
  }

  const clientCode = fs.readFileSync(CLIENT_BUNDLE, 'utf8');
  const httpServer = http.createServer((req, res) => {
    const pathname = (req.url || '/').split('?')[0];

    if (pathname === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(HOST_HTML);
      return;
    }
    if (pathname === '/bib-client.js') {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.end(clientCode);
      return;
    }
    if (pathname === '/target/styles.css') {
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
      res.end(`.banner { background-image: url('/target/logo.svg'); }`);
      return;
    }
    if (pathname === '/target/logo.svg') {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.end(SVG_LOGO);
      return;
    }
    if (pathname === '/target/features') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.end(FEATURES_HTML);
      return;
    }
    if (pathname === '/target/page2') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.end(PAGE2_HTML);
      return;
    }
    if (pathname === '/target/popup-lab') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.end(POPUP_LAB_HTML);
      return;
    }
    if (pathname === '/target/post-login-landing') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('X-Frame-Options', 'DENY');
        res.end(`<!doctype html><html><head><title>SSO App</title></head><body><h1 id="sso-landing">POST OK: ${body}</h1></body></html>`);
      });
      return;
    }
    if (pathname === '/target/delayed-dest') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.end(DELAYED_DEST_HTML);
      return;
    }
    if (pathname === '/target/oauth-callback') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(OAUTH_CALLBACK_HTML);
      return;
    }
    if (pathname === '/target/rdp-canvas') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.end(RDP_CANVAS_HTML);
      return;
    }
    if (pathname === '/target/embeddable-canvas') {
      // Embeddable streaming canvas (no XFO/CSP blocker) -> eligible for Tier 1 native-iframe offload!
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(RDP_CANVAS_HTML);
      return;
    }
    if (pathname === '/target/theme') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.end(THEME_HTML);
      return;
    }
    if (pathname === '/target/nested-host') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.end(NESTED_HOST_HTML);
      return;
    }
    if (pathname === '/target/nested-child') {
      // Simulate real-world enterprise micro-frontend 302 redirect + multiple Set-Cookie headers
      res.statusCode = 302;
      res.setHeader('Location', '/target/nested-v2/index.html');
      res.setHeader('Set-Cookie', ['nf_a=1; Path=/', 'nf_b=2; Path=/']);
      res.end();
      return;
    }
    if (pathname === '/target/nested-v2/index.html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.end(NESTED_CHILD_HTML);
      return;
    }
    if (pathname === '/target/nested-v2/nested-app.js') {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.end(NESTED_CHILD_JS);
      return;
    }
    if (pathname === '/target/storage') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.end(STORAGE_HTML);
      return;
    }
    if (pathname === '/target/set-httponly') {
      res.setHeader('Set-Cookie', 'bib_http_only=secret_42; HttpOnly; Path=/; SameSite=Lax');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (pathname === '/target/whoami') {
      const cookieHeader = req.headers.cookie || '';
      const match = /bib_http_only=([^;]+)/.exec(cookieHeader);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ httpOnly: match ? match[1] : '' }));
      return;
    }
    if (pathname === '/target/dialogs') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.end(DIALOGS_HTML);
      return;
    }
    if (pathname === '/target/files') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Set-Cookie', 'bib_http_only=secret_42; HttpOnly; Path=/; SameSite=Lax');
      res.end(FILES_HTML);
      return;
    }
    if (pathname === '/target/protected-file') {
      const cookieHeader = req.headers.cookie || '';
      if (!/bib_http_only=secret_42(?:;|$)/.test(cookieHeader)) {
        res.statusCode = 401;
        res.end('Unauthorized');
        return;
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="report.txt"');
      res.end('AUTH_DOWNLOAD_OK');
      return;
    }
    if (pathname === '/target/hardening') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.end(HARDENING_HTML);
      return;
    }
    if (pathname === '/target/nested-canvas-no-shadow') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      res.end(NESTED_CANVAS_NO_SHADOW_HTML);
      return;
    }
    if (pathname === '/target/asset-redirect-blocked') {
      res.statusCode = 302;
      res.setHeader('Location', '/target/blocked');
      res.end();
      return;
    }

    res.statusCode = 404;
    res.end('Not found');
  });

  const bib = createBibServer({
    disconnectGraceMs: 30_000,
    validateUrl: (url) => !url.includes('/target/blocked'),
  });
  const detach = bib.attach(httpServer);

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = httpServer.address().port;
  const origin = `http://127.0.0.1:${port}`;

  const browser = await chromium.launch({
    executablePath: resolveChrome(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const pageErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__bib && window.__bib.status === 'ready', null, { timeout: 15_000 });

    // =========================================================================
    // Scenario 1: XFO/CSP Bypass, Zero Flicker & Authenticated Asset Streaming
    // =========================================================================
    {
      await page.evaluate((u) => window.__bib.navigate(u), `${origin}/target/features`);
      const loaded = await waitForMirror(
        page,
        '#vp1',
        () => {
          const h1 = document.getElementById('title')?.textContent || '';
          const img = document.getElementById('logo-img');
          const styles = Array.from(document.querySelectorAll('head [data-bib-sk]'));
          return {
            ok:
              h1 === 'Features Page' &&
              Boolean(img && img.getAttribute('src')?.startsWith('/__bib_asset__') && img.complete && img.naturalWidth > 0) &&
              styles.length >= 2,
            stylesCount: styles.length,
            imgWidth: img?.naturalWidth || 0,
          };
        },
        null
      );

      const frame = await getMirrorFrame(page, '#vp1');
      await frame.evaluate(() => {
        window.__styleRefs = Array.from(document.querySelectorAll('head [data-bib-sk]'));
      });
      const updatesBefore = await page.evaluate(() => window.__bib.stats.updates);
      await page.waitForTimeout(2500);
      const updatesAfter = await page.evaluate(() => window.__bib.stats.updates);
      const stability = await frame.evaluate(() => {
        const refs = window.__styleRefs || [];
        return { total: refs.length, preserved: refs.filter((n) => n.isConnected).length };
      });

      const passed =
        loaded.ok &&
        stability.total >= 2 &&
        stability.preserved === stability.total &&
        updatesAfter - updatesBefore === 0;
      record(
        'Scenario 1: XFO/CSP Bypass + Zero Flicker + Asset Streaming',
        passed,
        `imgWidth=${loaded.imgWidth}, stylesPreserved=${stability.preserved}/${stability.total}, idleUpdates=${updatesAfter - updatesBefore}`
      );
    }

    // =========================================================================
    // Scenario 2: Shadow DOM, Canvas, Forms, contenteditable, Hover, Scroll, Popup
    // =========================================================================
    {
      const frame = await getMirrorFrame(page, '#vp1');

      await frame.locator('#shadow-host #shadow-btn').click();
      const shadowOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('shadow-count')?.textContent === '1' }),
        null,
        8000
      );

      const canvasBefore = await frame.evaluate(
        () => document.getElementById('demo-canvas')?.getAttribute('data-bib-canvas-img') || ''
      );
      await frame.locator('#canvas-redraw').click();
      const canvasOk = await waitForMirror(
        page,
        '#vp1',
        (prev) => {
          const cur = document.getElementById('demo-canvas')?.getAttribute('data-bib-canvas-img') || '';
          return { ok: Boolean(cur && cur !== prev) };
        },
        canvasBefore,
        8000
      );

      await frame.locator('#text-in').fill('hello');
      await frame.evaluate(() => {
        const ce = document.getElementById('ce-in');
        if (ce) {
          ce.textContent = 'rich';
          ce.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await frame.locator('#role-sel').selectOption('admin');
      await frame.locator('#agree-cb').check();

      const formOk = await waitForMirror(
        page,
        '#vp1',
        () => ({
          ok: document.getElementById('form-out')?.textContent === 'text=hello|ce=rich|role=admin|cb=true',
          val: document.getElementById('form-out')?.textContent,
        }),
        null,
        8000
      );

      await frame.locator('#hover-trigger').hover();
      const hoverOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: Boolean(document.getElementById('hover-panel')?.classList.contains('open')) }),
        null,
        8000
      );

      await frame.evaluate(() => {
        const sb = document.getElementById('scroll-box');
        if (sb) {
          sb.scrollTop = 150;
          sb.dispatchEvent(new Event('scroll', { bubbles: false }));
        }
      });
      const scrollOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('scroll-pos')?.textContent === '150' }),
        null,
        8000
      );

      await frame.locator('#popup-btn').click();
      const popupOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('p2-title')?.textContent === 'Page Two Loaded' }),
        null,
        10_000
      );

      const passed = shadowOk.ok && canvasOk.ok && formOk.ok && hoverOk.ok && scrollOk.ok && popupOk.ok;
      record(
        'Scenario 2: Shadow DOM + Canvas + Forms/CE + Hover + Inner Scroll + Popup',
        passed,
        `shadow=${shadowOk.ok}, canvas=${canvasOk.ok}, form=${formOk.ok}(${formOk.val}), hover=${hoverOk.ok}, scroll=${scrollOk.ok}, popup=${popupOk.ok}`
      );
    }

    // =========================================================================
    // Scenario 3: Native back(), forward(), reload()
    // =========================================================================
    {
      const canBack = await page.evaluate(() => window.__bib.canGoBack);
      await page.evaluate(() => window.__bib.back());
      const backOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('title')?.textContent === 'Features Page' }),
        null,
        10_000
      );
      const canFwd = await page.evaluate(() => window.__bib.canGoForward);
      await page.evaluate(() => window.__bib.forward());
      const fwdOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('p2-title')?.textContent === 'Page Two Loaded' }),
        null,
        10_000
      );
      await page.evaluate(() => window.__bib.reload());
      await page.waitForTimeout(500);
      const reloadOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('p2-title')?.textContent === 'Page Two Loaded' }),
        null,
        8000
      );

      const passed = canBack && backOk.ok && canFwd && fwdOk.ok && reloadOk.ok;
      record(
        'Scenario 3: Native Back / Forward / Reload',
        passed,
        `canBack=${canBack}, back=${backOk.ok}, canFwd=${canFwd}, fwd=${fwdOk.ok}, reload=${reloadOk.ok}`
      );
    }

    // =========================================================================
    // Scenario 4: Nested Interactive Iframes (302 Redirect + Relative JS + XFO DENY + In-Place Morph)
    // =========================================================================
    {
      await page.evaluate((u) => window.__bib.navigate(u), `${origin}/target/nested-host`);
      const childLoaded = await waitForMirror(
        page,
        '#vp1',
        () => {
          const ifr = document.getElementById('child-xfo');
          const cdoc = ifr && ifr.contentDocument;
          const locTxt = cdoc?.getElementById('nested-loc')?.textContent || '';
          return { ok: locTxt === 'PATH:/target/nested-v2/index.html', locTxt };
        },
        null,
        10_000
      );

      const frame = await getMirrorFrame(page, '#vp1');
      // Capture live nested contentDocument reference to verify in-place morph (zero iframe reload!)
      await frame.evaluate(() => {
        window.__nestedDocRef = document.getElementById('child-xfo')?.contentDocument || null;
      });
      await frame.frameLocator('#child-xfo').locator('#nested-btn').click();
      const clickedOk = await waitForMirror(
        page,
        '#vp1',
        () => {
          const ifr = document.getElementById('child-xfo');
          const cdoc = ifr && ifr.contentDocument;
          const count = cdoc?.getElementById('nested-count')?.textContent || '';
          return { ok: count === '1', sameDoc: Boolean(cdoc && cdoc === window.__nestedDocRef), count };
        },
        null,
        10_000
      );

      const passed = childLoaded.ok && clickedOk.ok && clickedOk.sameDoc;
      record(
        'Scenario 4: Nested Interactive XFO-Blocked Redirected Iframe (In-Place Morph)',
        passed,
        `loaded=${childLoaded.ok}(${childLoaded.locTxt || ''}), innerClick=${clickedOk.ok}, zeroReload=${clickedOk.sameDoc}`
      );
    }

    // =========================================================================
    // Scenario 5: Sudden WS Drop & Seamless Auto-Reconnect (resumed=true)
    // =========================================================================
    {
      await page.evaluate((u) => window.__bib.navigate(u), `${origin}/target/storage`);
      await waitForMirror(page, '#vp1', () => ({ ok: Boolean(document.getElementById('inc-btn')) }), null, 10_000);

      const frame = await getMirrorFrame(page, '#vp1');
      await frame.locator('#inc-btn').click();
      await page.waitForTimeout(200);
      await frame.locator('#inc-btn').click();
      await page.waitForTimeout(200);
      await frame.locator('#inc-btn').click();

      const count3 = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('counter')?.textContent === '3' }),
        null,
        8000
      );

      const sidBefore = await page.evaluate(() => window.__bib.sessionId);
      await page.evaluate(() => window.__bib.disconnect({ keepSessionAlive: true, autoReconnect: true }));
      await page.waitForFunction(
        () => window.__bib.status === 'ready' && window.__bib.resumedCount >= 1,
        null,
        { timeout: 10_000 }
      );
      const sidAfter = await page.evaluate(() => window.__bib.sessionId);
      const countAfterDrop = await frame.evaluate(() => document.getElementById('counter')?.textContent);

      await frame.locator('#inc-btn').click();
      const count4 = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('counter')?.textContent === '4' }),
        null,
        8000
      );

      const passed = count3.ok && sidBefore === sidAfter && countAfterDrop === '3' && count4.ok;
      record(
        'Scenario 5: WebSocket Drop & Seamless Auto-Reconnect',
        passed,
        `sidSame=${sidBefore === sidAfter}, counterAfterDrop=${countAfterDrop}, counterAfterClick=${count4.ok}`
      );
    }

    // =========================================================================
    // Scenario 6: PortableUserContext Export -> Fresh Session Restore (HttpOnly + LS + SS)
    // =========================================================================
    {
      const frame = await getMirrorFrame(page, '#vp1');
      await frame.locator('#login-btn').click();
      const loggedIn = await waitForMirror(
        page,
        '#vp1',
        () => ({
          ok: document.getElementById('auth-state')?.textContent === 'httpOnly=secret_42|ls=Alice|ss=ss_Alice',
          val: document.getElementById('auth-state')?.textContent,
        }),
        null,
        8000
      );

      const oldSid = await page.evaluate(() => window.__bib.sessionId);
      const exported = await page.evaluate(() => window.__bib.exportContext());
      const hasHttpOnlyCookie = Boolean(
        exported &&
          exported.storageState.cookies.some((c) => c.name === 'bib_http_only' && c.value === 'secret_42' && c.httpOnly)
      );

      const importedOk = await page.evaluate(
        (ctx) => window.__bib.importContext(ctx, { freshSession: true, navigateToLastUrl: true }),
        exported
      );
      const newSid = await page.evaluate(() => window.__bib.sessionId);

      const restored = await waitForMirror(
        page,
        '#vp1',
        () => ({
          ok: document.getElementById('auth-state')?.textContent === 'httpOnly=secret_42|ls=Alice|ss=ss_Alice',
          val: document.getElementById('auth-state')?.textContent,
        }),
        null,
        10_000
      );

      const passed =
        loggedIn.ok &&
        isValidPortableContext(exported) &&
        hasHttpOnlyCookie &&
        importedOk &&
        newSid !== oldSid &&
        restored.ok;
      record(
        'Scenario 6: Portable Context (HttpOnly Cookie + LS + SS) Across Fresh Session',
        passed,
        `httpOnlyCookie=${hasHttpOnlyCookie}, newSession=${oldSid}->${newSid}, restored="${restored.val || ''}"`
      );
    }

    // =========================================================================
    // Scenario 7: Server validateUrl Policy & Server-Side exportSessionContext
    // =========================================================================
    {
      const sid = await page.evaluate(() => window.__bib.sessionId);
      const serverExported = await bib.exportSessionContext(sid);
      const serverExportValid = Boolean(serverExported && isValidPortableContext(serverExported));

      await page.evaluate((u) => {
        window.__errors = [];
        window.__bib.navigate(u);
      }, `${origin}/target/blocked`);

      await page.waitForFunction(() => window.__errors.some((e) => e.code === 'URL_BLOCKED'), null, { timeout: 6000 });
      const blockedErr = await page.evaluate(() => window.__errors.find((e) => e.code === 'URL_BLOCKED'));

      const passed = serverExportValid && Boolean(blockedErr);
      record(
        'Scenario 7: Server validateUrl Guard & Programmatic Server Export',
        passed,
        `serverExportValid=${serverExportValid}, blockedCode=${blockedErr?.code}`
      );
    }

    // =========================================================================
    // Scenario 8: New-Tab Redirects & Configurable Popup Policies
    //   (a) <a target="_blank"> + back() to opener
    //   (b) <form method="POST" target="_blank"> preserving POST payload
    //   (c) Delayed window.open('about:blank') -> JS redirect
    //   (d) Self-closing OAuth popup messaging window.opener + auto-restore
    //   (e) popupPolicy='notify-only' keeps opener active and fires popup event
    // =========================================================================
    {
      await page.evaluate((u) => {
        window.__popups = [];
        window.__bib.setOptions({ popupPolicy: 'same-page' });
        window.__bib.navigate(u);
      }, `${origin}/target/popup-lab`);
      {
        const labLoaded = await waitForMirror(
          page,
          '#vp1',
          () => ({ ok: document.getElementById('popup-lab-title')?.textContent === 'Popup Lab', html: document.body.innerHTML }),
          null,
          10_000
        );
        if (!labLoaded.ok) {
          const dbg = await page.evaluate(() => ({ status: window.__bib.status, url: window.__bib.url, errs: window.__errors }));
          throw new Error(`Popup lab failed to load: ${JSON.stringify(dbg)} html=${labLoaded.html}`);
        }
      }

      // (a) <a target="_blank"> adopted in same viewport + Back returns to opener
      let frame = await getMirrorFrame(page, '#vp1');
      await frame.locator('#blank-link').click();
      const blankLinkOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('p2-title')?.textContent === 'Page Two Loaded' }),
        null,
        10_000
      );
      const blankEventOk = await page.evaluate(() =>
        window.__popups.some((p) => p.adopted === true && p.policy === 'same-page' && p.url.includes('/target/page2'))
      );
      await page.evaluate(() => window.__bib.back());
      const backToOpenerOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('popup-lab-title')?.textContent === 'Popup Lab' }),
        null,
        10_000
      );

      // (b) <form method="POST" target="_blank"> preserves POST body in adopted page!
      frame = await getMirrorFrame(page, '#vp1');
      await frame.locator('#post-blank-submit').click();
      const postBlankOk = await waitForMirror(
        page,
        '#vp1',
        () => ({
          ok: document.getElementById('sso-landing')?.textContent === 'POST OK: token=sso_999',
          val: document.getElementById('sso-landing')?.textContent,
        }),
        null,
        10_000
      );
      await page.evaluate(() => window.__bib.back());
      {
        const labLoaded = await waitForMirror(
          page,
          '#vp1',
          () => ({ ok: document.getElementById('popup-lab-title')?.textContent === 'Popup Lab', html: document.body.innerHTML }),
          null,
          10_000
        );
        if (!labLoaded.ok) {
          const dbg = await page.evaluate(() => ({ status: window.__bib.status, url: window.__bib.url, errs: window.__errors }));
          throw new Error(`Popup lab failed to load: ${JSON.stringify(dbg)} html=${labLoaded.html}`);
        }
      }

      // (c) Delayed window.open('about:blank') -> JS redirect after 450ms
      frame = await getMirrorFrame(page, '#vp1');
      await frame.locator('#delayed-popup-btn').click();
      const delayedOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('delayed-title')?.textContent === 'Delayed Redirect Succeeded' }),
        null,
        10_000
      );
      await page.evaluate(() => window.__bib.back());
      {
        const labLoaded = await waitForMirror(
          page,
          '#vp1',
          () => ({ ok: document.getElementById('popup-lab-title')?.textContent === 'Popup Lab', html: document.body.innerHTML }),
          null,
          10_000
        );
        if (!labLoaded.ok) {
          const dbg = await page.evaluate(() => ({ status: window.__bib.status, url: window.__bib.url, errs: window.__errors }));
          throw new Error(`Popup lab failed to load: ${JSON.stringify(dbg)} html=${labLoaded.html}`);
        }
      }

      // (d) Self-closing OAuth popup messages window.opener and auto-restores opener
      frame = await getMirrorFrame(page, '#vp1');
      await frame.locator('#oauth-popup-btn').click();
      const oauthOk = await waitForMirror(
        page,
        '#vp1',
        () => ({
          ok: document.getElementById('oauth-result')?.textContent === 'oauth_done',
          val: document.getElementById('oauth-result')?.textContent,
        }),
        null,
        10_000
      );

      // (e) popupPolicy='notify-only' keeps opener active and reports popup event
      await page.evaluate(() => {
        window.__popups = [];
        window.__bib.setOptions({ popupPolicy: 'notify-only' });
      });
      await page.waitForTimeout(150);
      frame = await getMirrorFrame(page, '#vp1');
      await frame.locator('#blank-link').click();
      await page.waitForFunction(
        () => window.__popups.some((p) => p.policy === 'notify-only' && p.adopted === false),
        null,
        { timeout: 8000 }
      );
      const notifyOnlyEventOk = await page.evaluate(() =>
        window.__popups.some(
          (p) => p.policy === 'notify-only' && p.adopted === false && p.url.includes('/target/page2')
        )
      );
      const stayedOnOpenerOk = await frame.evaluate(
        () => document.getElementById('popup-lab-title')?.textContent === 'Popup Lab'
      );

      const passed =
        blankLinkOk.ok &&
        blankEventOk &&
        backToOpenerOk.ok &&
        postBlankOk.ok &&
        delayedOk.ok &&
        oauthOk.ok &&
        notifyOnlyEventOk &&
        stayedOnOpenerOk;
      record(
        'Scenario 8: New-Tab Redirects (target=_blank, POST _blank, delayed about:blank, OAuth close, notify-only)',
        passed,
        `blank=${blankLinkOk.ok}/${blankEventOk}, back=${backToOpenerOk.ok}, postBlank=${postBlankOk.ok}(${postBlankOk.val || ''}), delayed=${delayedOk.ok}, oauth=${oauthOk.ok}(${oauthOk.val || ''}), notifyOnly=${notifyOnlyEventOk}/${stayedOnOpenerOk}`
      );
    }

    // =========================================================================
    // Scenario 9: 4-Tier Adaptive Streaming Offload
    //   Tier 1: native-iframe (100% client offload when embeddable & no HttpOnly cookies)
    //   Tier 2: server-webrtc (direct Chromium WebRTC when XFO blocks iframe) + full canvas controls
    //   Tier 3: server-canvas (explicit WebP/GPU over WebSocket fallback)
    //   Tier 0: dom (automatic teardown when returning to a regular HTML page)
    // =========================================================================
    {
      // Tier 1: Opt-in client offload (`streamMode: 'client'`) on clean embeddable origin -> native-iframe!
      await page.evaluate((u) => {
        window.__bib.setOptions({ streamMode: 'client', canvasStreamFps: 12, canvasQuality: 0.75 });
        window.__bib.navigate(u);
      }, `http://localhost:${port}/target/embeddable-canvas`);

      await page.waitForFunction(() => window.__bib.streamMode === 'native-iframe', null, { timeout: 10_000 });
      const offloadSrc = await page.evaluate(
        () => document.querySelector('#vp1 iframe[data-bib-offload="native-iframe"]')?.getAttribute('src') || ''
      );
      const tier1Ok = offloadSrc.includes('/target/embeddable-canvas');

      // Tier 2: Default `streamMode: 'auto'` on XFO: DENY canvas -> server-webrtc (Chromium WebRTC -> <canvas>)!
      await page.evaluate((u) => {
        window.__bib.setOptions({ streamMode: 'auto' });
        window.__bib.navigate(u);
      }, `${origin}/target/rdp-canvas`);

      await page.waitForFunction(() => window.__bib.streamMode === 'server-webrtc', null, { timeout: 10_000 });
      const rtcPainted = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('rdp-screen')?.getAttribute('data-bib-rtc-active') === '1' }),
        null,
        10_000
      );

      // Exercise full remote-desktop controls directly on the WebRTC-rendered <canvas>
      const frame = await getMirrorFrame(page, '#vp1');
      const canvasLoc = frame.locator('#rdp-screen');
      await canvasLoc.waitFor({ state: 'visible', timeout: 8000 });
      await page.waitForTimeout(250);
      await canvasLoc.click({ position: { x: 100, y: 100 } });
      await page.waitForTimeout(200);
      // Ensure left-click reached the canvas (first click on a newly revealed iframe can focus host frame)
      const clickedOnce = await frame.evaluate(() =>
        !(document.getElementById('rdp-state')?.textContent || '').includes('clicks=0|')
      );
      if (!clickedOnce) {
        await canvasLoc.click({ position: { x: 110, y: 110 } });
        await page.waitForTimeout(200);
      }
      await canvasLoc.click({ button: 'right', position: { x: 120, y: 120 } });
      await page.waitForTimeout(200);
      const box = await canvasLoc.boundingBox();
      if (box) {
        await page.mouse.move(box.x + 150, box.y + 150);
        await page.mouse.wheel(0, 120);
      }
      await page.waitForTimeout(200);
      await page.keyboard.type('win');

      const controlsOk = await waitForMirror(
        page,
        '#vp1',
        () => {
          const txt = document.getElementById('rdp-state')?.textContent || '';
          const ok =
            !txt.includes('clicks=0|') &&
            !txt.includes('rclicks=0|') &&
            !txt.includes('wheel=0|') &&
            txt.includes('keys=win') &&
            !txt.includes('blobs=0');
          return { ok, txt };
        },
        null,
        10_000
      );

      // Tier 3: Explicit switch to server-canvas (WebP frames over WebSocket)
      await page.evaluate(() => window.__bib.setOptions({ streamMode: 'server-canvas' }));
      await page.waitForFunction(() => window.__bib.streamMode === 'server-canvas', null, { timeout: 8000 });
      const seenFrames = new Set();
      const pollStart = Date.now();
      while (Date.now() - pollStart < 4000 && seenFrames.size < 3) {
        const src = await frame.evaluate(
          () => document.getElementById('rdp-screen')?.getAttribute('data-bib-canvas-img') || ''
        );
        if (src && (src.startsWith('data:image/webp') || src.startsWith('data:image/jpeg'))) {
          seenFrames.add(src);
        }
        await page.waitForTimeout(120);
      }

      // Tier 0: Navigate to regular HTML page -> automatically returns to 'dom' (0 streaming)
      await page.evaluate((u) => {
        window.__bib.setOptions({ streamMode: 'auto' });
        window.__bib.navigate(u);
      }, `${origin}/target/page2`);
      await page.waitForFunction(() => window.__bib.streamMode === 'dom', null, { timeout: 8000 });
      const backToDomOk = await page.evaluate(
        () =>
          window.__bib.streamMode === 'dom' &&
          !document.querySelector('#vp1 iframe[data-bib-offload="native-iframe"]')
      );

      const passed = tier1Ok && rtcPainted.ok && controlsOk.ok && seenFrames.size >= 3 && backToDomOk;
      record(
        'Scenario 9: 4-Tier Adaptive Streaming (native-iframe -> server-webrtc -> server-canvas -> dom)',
        passed,
        `tier1NativeIframe=${tier1Ok}, tier2WebRtc=${rtcPainted.ok}, controls="${controlsOk.txt || ''}", tier3WebPFrames=${seenFrames.size}, tier0Dom=${backToDomOk}`
      );
    }

    // =========================================================================
    // Scenario 10: Per-Page Dark Mode (colorScheme + client forceDark + getDocument)
    // =========================================================================
    {
      await page.evaluate((u) => {
        window.__bib.setOptions({ colorScheme: 'light', forceDark: false });
        window.__bib.navigate(u);
      }, `${origin}/target/theme`);

      await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('scheme-js')?.textContent === 'light' }),
        null,
        10_000
      );

      // 1. Native prefers-color-scheme: dark via server emulateMedia
      await page.evaluate(() => window.__bib.setOptions({ colorScheme: 'dark' }));
      const nativeDarkOk = await waitForMirror(
        page,
        '#vp1',
        () => ({
          ok: document.getElementById('scheme-js')?.textContent === 'dark',
          val: document.getElementById('scheme-js')?.textContent,
        }),
        null,
        8000
      );

      // 2. Client-side zero-server-cost forceDark filter (inverts page, counter-inverts <img>)
      await page.evaluate(() => window.__bib.setOptions({ colorScheme: 'light', forceDark: true }));
      const forceDarkOn = await page.evaluate(() => {
        const doc = window.__bib.getDocument();
        if (!doc) return { ok: false };
        const styleEl = doc.head.querySelector('style[data-bib-force-dark="1"]');
        const htmlFilter = doc.defaultView?.getComputedStyle(doc.documentElement).filter || '';
        const imgEl = doc.getElementById('theme-img');
        const imgFilter = imgEl ? doc.defaultView?.getComputedStyle(imgEl).filter || '' : '';
        return {
          ok: Boolean(styleEl && htmlFilter.includes('invert(') && imgFilter.includes('invert(')),
          htmlFilter,
          imgFilter,
        };
      });

      // 3. Turn forceDark off cleanly -> style removed & filter back to none
      await page.evaluate(() => window.__bib.setForceDark(false));
      const forceDarkOff = await page.evaluate(() => {
        const doc = window.__bib.getDocument();
        if (!doc) return false;
        const styleEl = doc.head.querySelector('style[data-bib-force-dark="1"]');
        const htmlFilter = doc.defaultView?.getComputedStyle(doc.documentElement).filter || '';
        return !styleEl && htmlFilter === 'none';
      });

      const passed = nativeDarkOk.ok && forceDarkOn.ok && forceDarkOff;
      record(
        'Scenario 10: Per-Page Dark Mode (colorScheme + client forceDark + getDocument)',
        passed,
        `nativeDark=${nativeDarkOk.ok}, forceDarkOn=${forceDarkOn.ok}, forceDarkOff=${forceDarkOff}`
      );
    }

    // =========================================================================
    // Scenario 12: Native Dialogs (alert, confirm, prompt)
    // =========================================================================
    {
      await page.evaluate((u) => {
        window.__dialogs = [];
        window.__dialogQueue = [
          { accept: true },
          { accept: true },
          { accept: false },
          { accept: true, promptText: 'Bob' },
        ];
        if (!window.__dialogListenerInstalled) {
          window.__dialogListenerInstalled = true;
          window.__bib.on('dialog', (ev) => {
            window.__dialogs.push(ev);
            const next = window.__dialogQueue.shift() || { accept: false };
            window.__bib.respondToDialog(ev.dialogId, next.accept, next.promptText);
          });
        }
        window.__bib.navigate(u);
      }, `${origin}/target/dialogs`);

      const dlgLoaded = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('dlg-title')?.textContent === 'Dialogs Lab' }),
        null,
        10_000
      );
      const frame = await getMirrorFrame(page, '#vp1');

      await frame.locator('#alert-btn').click();
      const alertOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('dlg-out')?.textContent === 'alert_closed' }),
        null,
        8000
      );

      await frame.locator('#confirm-btn').click();
      const confirmTrueOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('dlg-out')?.textContent === 'confirm=true' }),
        null,
        8000
      );

      await frame.locator('#confirm-btn').click();
      const confirmFalseOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('dlg-out')?.textContent === 'confirm=false' }),
        null,
        8000
      );

      await frame.locator('#prompt-btn').click();
      const promptOk = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('dlg-out')?.textContent === 'prompt=Bob' }),
        null,
        8000
      );

      const dialogs = await page.evaluate(() => window.__dialogs);
      const eventsOk =
        dialogs.length === 4 &&
        dialogs[0].dialogType === 'alert' &&
        dialogs[0].message === 'Hello from alert' &&
        dialogs[1].dialogType === 'confirm' &&
        dialogs[1].message === 'Proceed?' &&
        dialogs[2].dialogType === 'confirm' &&
        dialogs[2].message === 'Proceed?' &&
        dialogs[3].dialogType === 'prompt' &&
        dialogs[3].message === 'Name?' &&
        dialogs[3].defaultValue === 'default';

      const passed =
        dlgLoaded.ok &&
        alertOk.ok &&
        confirmTrueOk.ok &&
        confirmFalseOk.ok &&
        promptOk.ok &&
        eventsOk;
      record(
        'Scenario 12: Native Dialogs (alert, confirm true/false, prompt)',
        passed,
        `alert=${alertOk.ok}, confirmTrue=${confirmTrueOk.ok}, confirmFalse=${confirmFalseOk.ok}, prompt=${promptOk.ok}, events=${dialogs.length}(ok=${eventsOk})`
      );
    }

    // =========================================================================
    // Scenario 13: File Upload (<input type="file">) & Authenticated Download
    // =========================================================================
    {
      await page.evaluate((u) => {
        window.__fileChoosers = [];
        window.__downloads = [];
        if (!window.__fileListenersInstalled) {
          window.__fileListenersInstalled = true;
          window.__bib.on('file_chooser', (ev) => {
            window.__fileChoosers.push(ev);
            window.__bib.respondToFileChooser(ev.chooserId, [
              {
                name: 'notes.txt',
                mimeType: 'text/plain',
                dataBase64: btoa('hello upload!'),
              },
            ]);
          });
          window.__bib.on('download', (ev) => {
            window.__downloads.push(ev);
          });
        }
        window.__bib.navigate(u);
      }, `${origin}/target/files`);

      const filesLoaded = await waitForMirror(
        page,
        '#vp1',
        () => ({ ok: document.getElementById('files-title')?.textContent === 'Files Lab' }),
        null,
        10_000
      );
      const frame = await getMirrorFrame(page, '#vp1');

      await frame.locator('#upload-in').click();
      const uploadOk = await waitForMirror(
        page,
        '#vp1',
        () => {
          const val = document.getElementById('upload-out')?.textContent || '';
          return { ok: val === 'uploaded=notes.txt|text/plain|hello upload!', val };
        },
        null,
        10_000
      );

      await frame.locator('#download-link').click();
      await page.waitForFunction(
        () =>
          window.__downloads.some(
            (d) => typeof d.downloadUrl === 'string' && d.downloadUrl.startsWith('/__bib_download__?')
          ),
        null,
        { timeout: 10_000 }
      );
      const dlEvent = await page.evaluate(() =>
        window.__downloads.find(
          (d) => typeof d.downloadUrl === 'string' && d.downloadUrl.startsWith('/__bib_download__?')
        )
      );

      const dlResp = await fetch(`${origin}${dlEvent.downloadUrl}`);
      const dlBody = await dlResp.text();
      const dlDisp = dlResp.headers.get('content-disposition') || '';
      const dlNosniff = dlResp.headers.get('x-content-type-options') || '';
      const dlOk =
        dlResp.status === 200 &&
        dlDisp.includes('attachment') &&
        dlDisp.includes('report.txt') &&
        dlNosniff === 'nosniff' &&
        dlBody === 'AUTH_DOWNLOAD_OK';

      const badUrl = new URL(`${origin}${dlEvent.downloadUrl}`);
      badUrl.searchParams.set('tok', 'wrong_token');
      const badResp = await fetch(badUrl.toString());
      const badTokBlocked = badResp.status === 403;

      const passed = filesLoaded.ok && uploadOk.ok && dlOk && badTokBlocked;
      record(
        'Scenario 13: File Upload & Authenticated Download (/__bib_download__)',
        passed,
        `upload=${uploadOk.ok}("${uploadOk.val || ''}"), download=${dlResp.status}(dispOk=${dlDisp.includes('attachment') && dlDisp.includes('report.txt')}, nosniff=${dlNosniff}), badTok=${badResp.status}`
      );
    }

    // =========================================================================
    // Scenario 14: Security Hardening & Bug Regressions
    // =========================================================================
    {
      await page.evaluate((u) => window.__bib.navigate(u), `${origin}/target/hardening`);

      const hardeningLoaded = await waitForMirror(
        page,
        '#vp1',
        () => {
          const title = document.getElementById('hardening-title')?.textContent || '';
          const ifr = document.getElementById('nested-cv-frame');
          const cdoc = ifr && ifr.contentDocument;
          const cv = cdoc?.getElementById('nested-cv');
          const drawn = cv?.getAttribute('data-bib-canvas-drawn') || '';
          const sdLive =
            document.getElementById('sd-host')?.shadowRoot?.getElementById('sd-live')?.textContent || '';
          let pixelBlue = false;
          let pixel = null;
          if (cv && cv.width > 0 && cv.height > 0) {
            const ctx = cv.getContext('2d');
            if (ctx) {
              const d = ctx.getImageData(Math.floor(cv.width / 2), Math.floor(cv.height / 2), 1, 1).data;
              pixel = [d[0], d[1], d[2], d[3]];
              pixelBlue = d[0] < 40 && d[1] > 100 && d[2] > 160 && d[3] === 255;
            }
          }
          return {
            ok: title === 'Hardening Page' && Boolean(drawn) && pixelBlue && sdLive === 'initial',
            title,
            hasDrawn: Boolean(drawn),
            pixelBlue,
            pixel,
            sdLive,
          };
        },
        null,
        10_000
      );

      // Give any XSS / meta-refresh payloads a moment to fire if they were not neutralized
      await page.waitForTimeout(600);

      const frame = await getMirrorFrame(page, '#vp1');
      const securityChecks = await page.evaluate(() => {
        const ifr = document.querySelector('#vp1 iframe');
        const doc = ifr?.contentDocument;
        const cspMeta = doc?.head?.querySelector('meta[http-equiv="Content-Security-Policy"]');
        const cspContent = cspMeta?.getAttribute('content') || '';
        const refreshCount = doc ? doc.querySelectorAll('meta[http-equiv="refresh"]').length : -1;

        // Actively attempt to inject and run a script inside the mirror document to prove CSP blocks it
        let cspBypassUndefined = false;
        if (doc?.head && ifr?.contentWindow) {
          const probe = doc.createElement('script');
          probe.textContent = 'window.__cspBypass = 1;';
          doc.head.appendChild(probe);
          cspBypassUndefined = typeof ifr.contentWindow.__cspBypass === 'undefined';
        }

        return {
          hostXssUndefined: typeof window.__xss === 'undefined',
          cspNoScripts: cspContent.includes("script-src 'none'"),
          cspBypassUndefined,
          refreshCount,
          urlOnHardening: String(window.__bib.url || '').includes('/target/hardening'),
        };
      });

      const mirrorSecurity = await frame.evaluate(() => {
        const title = document.getElementById('hardening-title')?.textContent || '';
        const ifr = document.getElementById('nested-cv-frame');
        const cdoc = ifr && ifr.contentDocument;
        const cv = cdoc?.getElementById('nested-cv');
        const rect = cv ? cv.getBoundingClientRect() : null;
        let pixel = null;
        let pixelBlue = false;
        if (cv && cv.width > 0 && cv.height > 0) {
          const ctx = cv.getContext('2d');
          if (ctx) {
            const d = ctx.getImageData(Math.floor(cv.width / 2), Math.floor(cv.height / 2), 1, 1).data;
            pixel = [d[0], d[1], d[2], d[3]];
            pixelBlue = d[0] < 40 && d[1] > 100 && d[2] > 160 && d[3] === 255;
          }
        }
        return {
          mirrorXssUndefined: typeof window.__xss === 'undefined',
          title,
          nestedScriptCount: cdoc ? cdoc.querySelectorAll('script').length : -1,
          nestedHasDrawn: Boolean(cv?.getAttribute('data-bib-canvas-drawn')),
          nestedRectW: rect ? rect.width : 0,
          nestedRectH: rect ? rect.height : 0,
          nestedPixel: pixel,
          nestedPixelBlue: pixelBlue,
        };
      });

      // Spoofed postMessage MUST be ignored
      await page.evaluate(() => {
        window.postMessage(
          { __bib_dom_ev: true, frameKey: 'f0', payload: { type: 'navigate', url: 'http://127.0.0.1/spoofed' } },
          '*'
        );
      });
      await page.waitForTimeout(300);
      const spoofIgnored = await page.evaluate(() =>
        String(window.__bib.url || '').includes('/target/hardening')
      );

      // Clicking nested canvas inside nested iframe with zero <script> tags & no Shadow DOM
      await frame.frameLocator('#nested-cv-frame').locator('#nested-cv').click();
      const nestedCanvasClickOk = await waitForMirror(
        page,
        '#vp1',
        () => {
          const ifr = document.getElementById('nested-cv-frame');
          const cdoc = ifr && ifr.contentDocument;
          const out = cdoc?.getElementById('nested-cv-out')?.textContent || '';
          return { ok: out === 'clicked', out };
        },
        null,
        8000
      );

      // Open Shadow DOM live update must propagate via MutationObserver in < 1200ms (well before 3000ms fallback poll)
      const sdStart = Date.now();
      await frame.locator('#sd-trigger').click();
      let sdUpdated = false;
      let sdElapsedMs = -1;
      while (Date.now() - sdStart < 2500) {
        const val = await frame.evaluate(
          () => document.getElementById('sd-host')?.shadowRoot?.getElementById('sd-live')?.textContent || ''
        );
        if (val === 'shadow_updated') {
          sdUpdated = true;
          sdElapsedMs = Date.now() - sdStart;
          break;
        }
        await page.waitForTimeout(40);
      }
      const shadowFastOk = sdUpdated && sdElapsedMs >= 0 && sdElapsedMs < 1200;

      // SSRF redirect blocking and asset token enforcement
      const redirectResp = await fetch(
        `${origin}/__bib_asset__?url=${encodeURIComponent(origin + '/target/asset-redirect-blocked')}`
      );
      const sid = await page.evaluate(() => window.__bib.sessionId);
      const badAssetTokResp = await fetch(
        `${origin}/__bib_asset__?sid=${encodeURIComponent(sid)}&tok=invalid_tok&url=${encodeURIComponent(origin + '/target/logo.svg')}`
      );

      const nestedRectOk = mirrorSecurity.nestedRectW >= 150 && mirrorSecurity.nestedRectH >= 50;
      const passed =
        hardeningLoaded.ok &&
        securityChecks.hostXssUndefined &&
        mirrorSecurity.mirrorXssUndefined &&
        pageErrors.length === 0 &&
        securityChecks.urlOnHardening &&
        mirrorSecurity.title === 'Hardening Page' &&
        securityChecks.refreshCount === 0 &&
        securityChecks.cspNoScripts &&
        securityChecks.cspBypassUndefined &&
        spoofIgnored &&
        mirrorSecurity.nestedScriptCount === 0 &&
        mirrorSecurity.nestedHasDrawn &&
        nestedRectOk &&
        mirrorSecurity.nestedPixelBlue &&
        nestedCanvasClickOk.ok &&
        shadowFastOk &&
        redirectResp.status === 403 &&
        badAssetTokResp.status === 403;

      record(
        'Scenario 14: Security Hardening, Nested Canvas (No Shadow DOM), Shadow DOM Observer & SSRF/Token Guards',
        passed,
        `xssBlocked=${securityChecks.hostXssUndefined && mirrorSecurity.mirrorXssUndefined}, csp=${securityChecks.cspNoScripts}, cspEnforced=${securityChecks.cspBypassUndefined}, refreshCount=${securityChecks.refreshCount}, onHardening=${securityChecks.urlOnHardening}, spoofIgnored=${spoofIgnored}, nestedScripts=${mirrorSecurity.nestedScriptCount}, nestedRect=${Math.round(mirrorSecurity.nestedRectW)}x${Math.round(mirrorSecurity.nestedRectH)}, nestedPx=${JSON.stringify(mirrorSecurity.nestedPixel)}, nestedClick=${nestedCanvasClickOk.ok}, shadowMs=${sdElapsedMs}, ssrfRedirect=${redirectResp.status}, badAssetTok=${badAssetTokResp.status}, pageErrors=${pageErrors.length}`
      );
    }

    // =========================================================================
    // Scenario 11: Parallel Multi-Session Isolation & Clean Teardown
    // =========================================================================
    {
      const sid1 = await page.evaluate(() => window.__bib.sessionId);
      await page.evaluate((u) => {
        window.__bib2 = new window.__BibClient({
          endpoint: '/__bib_ws__',
          initialUrl: u,
          heartbeatIntervalMs: 0,
        });
        window.__bib2.mount(document.getElementById('vp2'));
      }, `${origin}/target/storage`);

      await page.waitForFunction(() => window.__bib2 && window.__bib2.status === 'ready', null, { timeout: 15_000 });
      const sid2 = await page.evaluate(() => window.__bib2.sessionId);

      // Session 2 MUST be completely isolated from Session 1's HttpOnly cookie & localStorage
      const isolated = await waitForMirror(
        page,
        '#vp2',
        () => ({
          ok: document.getElementById('auth-state')?.textContent === 'httpOnly=|ls=|ss=',
          val: document.getElementById('auth-state')?.textContent,
        }),
        null,
        10_000
      );

      const statsBeforeDestroy = bib.getStats();
      await page.evaluate(() => {
        window.__bib.destroy();
        window.__bib2.destroy();
      });
      await page.waitForTimeout(400);
      const statsAfterDestroy = bib.getStats();

      const passed =
        sid1 !== sid2 &&
        isolated.ok &&
        statsBeforeDestroy.activeSessions === 2 &&
        statsAfterDestroy.activeSessions === 0 &&
        pageErrors.length === 0;
      record(
        'Scenario 11: Parallel Multi-Session Isolation & Clean Teardown',
        passed,
        `sid1!=sid2(${sid1 !== sid2}), isolated="${isolated.val}", active=${statsBeforeDestroy.activeSessions}->${statsAfterDestroy.activeSessions}, pageErrors=${pageErrors.length}`
      );
    }
  } finally {
    await browser.close();
    detach();
    await bib.close();
    await new Promise((resolve) => httpServer.close(resolve));
  }

  console.log('\n================ E2E SUMMARY ================');
  const passedCount = results.filter((r) => r.passed).length;
  console.log(`Passed: ${passedCount}/${results.length}`);
  if (pageErrors.length > 0) console.error('Page errors:', pageErrors);
  if (passedCount !== results.length) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal E2E error:', err);
  process.exit(1);
});
