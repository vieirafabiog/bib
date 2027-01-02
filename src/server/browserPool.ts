import fs from 'node:fs';
import { chromium, type Browser } from 'playwright-core';

const DEFAULT_LAUNCH_ARGS = [
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--disable-blink-features=AutomationControlled',
];

/**
 * Well-known system Chrome/Chromium binary paths checked only when neither an
 * explicit `executablePath` nor Playwright's own bundled Chromium is present.
 */
const SYSTEM_CHROME_CANDIDATES: readonly string[] =
  process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ]
    : process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
        ];

function resolveChromiumExecutable(explicitPath?: string): string | undefined {
  if (explicitPath) return explicitPath;

  // Prefer Playwright's own downloaded Chromium if installed
  try {
    const pwPath = chromium.executablePath();
    if (pwPath && fs.existsSync(pwPath)) return pwPath;
  } catch {
    // Fall through to system browser discovery
  }

  for (const candidate of SYSTEM_CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }

  return undefined;
}

export interface BrowserPoolOptions {
  executablePath?: string;
  headless?: boolean;
  launchArgs?: string[];
  sandbox?: boolean;
  onBrowserDisconnected?: () => void;
}

/**
 * Manages a single shared Chromium process reused across all isolated
 * `BrowserContext` sessions.
 *
 * Sharing one browser process while isolating each user/tab in its own
 * `BrowserContext` keeps memory overhead low (~50–80 MB per active context)
 * while maintaining strict cookie, storage, and cache isolation.
 */
export class BrowserPool {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private readonly options: BrowserPoolOptions;

  constructor(options: BrowserPoolOptions = {}) {
    this.options = options;
  }

  isConnected(): boolean {
    return Boolean(this.browser && this.browser.isConnected());
  }

  async acquire(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }
    if (this.launching) {
      return this.launching;
    }

    const executablePath = resolveChromiumExecutable(this.options.executablePath);
    const args = [
      ...(this.options.sandbox === true ? [] : ['--no-sandbox']),
      ...DEFAULT_LAUNCH_ARGS,
      ...(this.options.launchArgs ?? []),
    ];

    this.launching = chromium
      .launch({
        ...(executablePath ? { executablePath } : {}),
        headless: this.options.headless ?? true,
        args,
      })
      .then((instance) => {
        this.browser = instance;
        this.launching = null;
        instance.on('disconnected', () => {
          if (this.browser === instance) {
            this.browser = null;
            try {
              this.options.onBrowserDisconnected?.();
            } catch {
              // Listener errors must not disrupt pool teardown
            }
          }
        });
        return instance;
      })
      .catch((err) => {
        this.launching = null;
        throw new Error(
          `Failed to launch Chromium for bib/server. Install Playwright Chromium ("npx playwright install chromium") or pass "executablePath". Original error: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      });

    return this.launching;
  }

  async close(): Promise<void> {
    const pending = this.launching;
    if (pending) {
      await pending.catch(() => {});
    }
    const instance = this.browser;
    this.browser = null;
    if (instance && instance.isConnected()) {
      await instance.close().catch(() => {});
    }
  }
}
