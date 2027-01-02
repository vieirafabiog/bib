/**
 * Portable user session context contract (`PortableUserContext`).
 *
 * A `PortableUserContext` captures everything needed to restore an authenticated
 * browser session into a brand-new isolated `BrowserContext`:
 *   - All cookies, including `HttpOnly`, `Secure`, and `SameSite` flags
 *   - Per-origin `localStorage` entries
 *   - Per-origin `sessionStorage` entries (re-injected before page scripts run)
 *   - Optional `lastUrl` to reopen where the user left off
 *
 * The format is plain JSON so applications can encrypt and store it anywhere
 * (PostgreSQL, Redis, S3, or client-side storage).
 */

export type PortableCookieSameSite = 'Strict' | 'Lax' | 'None';

export interface PortableCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Unix timestamp in seconds, or `-1` for a session cookie. */
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: PortableCookieSameSite;
}

export interface PortableStorageEntry {
  name: string;
  value: string;
}

export interface PortableOriginStorage {
  origin: string;
  localStorage: PortableStorageEntry[];
}

export interface PortableStorageState {
  cookies: PortableCookie[];
  origins: PortableOriginStorage[];
}

export interface PortableUserContext {
  version: 1;
  /** ISO-8601 timestamp recorded when the context was exported. */
  exportedAt: string;
  /** Last top-level HTTP(S) URL open in the session when exported. */
  lastUrl?: string;
  /** Cookies and `localStorage` in Playwright's standard `storageState` layout. */
  storageState: PortableStorageState;
  /** Per-origin `sessionStorage` key/value maps captured before export. */
  sessionStorageByOrigin: Record<string, Record<string, string>>;
}

export interface PortableContextSummary {
  exportedAt: string;
  lastUrl?: string;
  cookieCount: number;
  localStorageOriginCount: number;
  sessionStorageOriginCount: number;
}

const VALID_SAME_SITE = new Set<string>(['Strict', 'Lax', 'None']);
const DANGEROUS_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export const MAX_COOKIES = 2000;
export const MAX_ORIGINS = 500;
export const MAX_STORAGE_ENTRIES_PER_ORIGIN = 5000;
export const MAX_URL_LENGTH = 8192;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function hasDangerousOwnKey(value: Record<string, unknown>): boolean {
  for (const key of DANGEROUS_KEYS) {
    if (hasOwn(value, key)) return true;
  }
  return false;
}

function isValidHttpUrl(value: string): boolean {
  if (value.length === 0 || value.length > MAX_URL_LENGTH) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidHttpOrigin(value: string): boolean {
  if (!value.startsWith('http://') && !value.startsWith('https://')) return false;
  return isValidHttpUrl(value);
}

function isValidCookie(value: unknown): value is PortableCookie {
  if (!isRecord(value)) return false;
  return (
    hasOwn(value, 'name') &&
    hasOwn(value, 'value') &&
    hasOwn(value, 'domain') &&
    hasOwn(value, 'path') &&
    hasOwn(value, 'expires') &&
    hasOwn(value, 'httpOnly') &&
    hasOwn(value, 'secure') &&
    hasOwn(value, 'sameSite') &&
    typeof value.name === 'string' &&
    typeof value.value === 'string' &&
    typeof value.domain === 'string' &&
    typeof value.path === 'string' &&
    typeof value.expires === 'number' &&
    Number.isFinite(value.expires) &&
    typeof value.httpOnly === 'boolean' &&
    typeof value.secure === 'boolean' &&
    typeof value.sameSite === 'string' &&
    VALID_SAME_SITE.has(value.sameSite)
  );
}

function isValidOriginStorage(value: unknown): value is PortableOriginStorage {
  if (!isRecord(value)) return false;
  if (!hasOwn(value, 'origin') || !hasOwn(value, 'localStorage')) return false;
  if (typeof value.origin !== 'string' || !isValidHttpOrigin(value.origin)) return false;
  if (!Array.isArray(value.localStorage) || value.localStorage.length > MAX_STORAGE_ENTRIES_PER_ORIGIN) {
    return false;
  }
  return value.localStorage.every(
    (entry) =>
      isRecord(entry) &&
      hasOwn(entry, 'name') &&
      hasOwn(entry, 'value') &&
      typeof entry.name === 'string' &&
      typeof entry.value === 'string'
  );
}

function isValidSessionStorageMap(value: unknown): value is Record<string, Record<string, string>> {
  if (!isRecord(value) || hasDangerousOwnKey(value)) return false;
  const origins = Object.keys(value);
  if (origins.length > MAX_ORIGINS) return false;
  for (const origin of origins) {
    if (DANGEROUS_KEYS.has(origin) || !hasOwn(value, origin) || !isValidHttpOrigin(origin)) {
      return false;
    }
    const entries = value[origin];
    if (!isRecord(entries) || hasDangerousOwnKey(entries)) return false;
    const keys = Object.keys(entries);
    if (keys.length > MAX_STORAGE_ENTRIES_PER_ORIGIN) return false;
    for (const key of keys) {
      if (DANGEROUS_KEYS.has(key) || !hasOwn(entries, key)) return false;
      if (typeof entries[key] !== 'string') return false;
    }
  }
  return true;
}

/**
 * Creates a fresh, empty `PortableUserContext` stamped with the current time.
 */
export function createEmptyContext(lastUrl?: string): PortableUserContext {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    ...(lastUrl ? { lastUrl } : {}),
    storageState: {
      cookies: [],
      origins: [],
    },
    sessionStorageByOrigin: {},
  };
}

/**
 * Runtime type guard verifying that an untrusted value conforms to the
 * `PortableUserContext` v1 schema before handing it to Playwright.
 */
export function isValidPortableContext(value: unknown): value is PortableUserContext {
  if (!isRecord(value)) return false;
  if (value.version !== 1) return false;
  if (typeof value.exportedAt !== 'string') return false;
  if (value.lastUrl !== undefined && (typeof value.lastUrl !== 'string' || !isValidHttpUrl(value.lastUrl))) {
    return false;
  }

  if (!isRecord(value.storageState)) return false;
  if (
    !Array.isArray(value.storageState.cookies) ||
    value.storageState.cookies.length > MAX_COOKIES ||
    !value.storageState.cookies.every(isValidCookie)
  ) {
    return false;
  }
  if (
    !Array.isArray(value.storageState.origins) ||
    value.storageState.origins.length > MAX_ORIGINS ||
    !value.storageState.origins.every(isValidOriginStorage)
  ) {
    return false;
  }

  return isValidSessionStorageMap(value.sessionStorageByOrigin);
}

/**
 * Serializes a `PortableUserContext` to a UTF-8 JSON string suitable for storage.
 * Validates the object first so malformed contexts are caught immediately.
 */
export function serializeContext(context: PortableUserContext): string {
  if (!isValidPortableContext(context)) {
    throw new Error('Cannot serialize invalid PortableUserContext.');
  }
  return JSON.stringify(context);
}

/**
 * Parses and validates a previously serialized `PortableUserContext` JSON string.
 * Throws a descriptive error if the JSON is malformed or does not match schema v1.
 */
export function parseContext(raw: string): PortableUserContext {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse PortableUserContext JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!isValidPortableContext(parsed)) {
    throw new Error('Invalid PortableUserContext payload: expected schema version 1.');
  }
  return parsed;
}

/**
 * Returns lightweight metadata counts for logging or UI inspection without
 * exposing sensitive cookie or storage values.
 */
export function summarizeContext(context: PortableUserContext): PortableContextSummary {
  return {
    exportedAt: context.exportedAt,
    lastUrl: context.lastUrl,
    cookieCount: context.storageState.cookies.length,
    localStorageOriginCount: context.storageState.origins.length,
    sessionStorageOriginCount: Object.keys(context.sessionStorageByOrigin).length,
  };
}
