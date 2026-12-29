/**
 * Shared wire protocol types and `PortableUserContext` helpers for `bib`.
 *
 * Safe to import from both Node.js and browser bundles with zero dependencies.
 */
export {
  createEmptyContext,
  isValidPortableContext,
  parseContext,
  serializeContext,
  summarizeContext,
  type PortableContextSummary,
  type PortableCookie,
  type PortableCookieSameSite,
  type PortableOriginStorage,
  type PortableStorageEntry,
  type PortableStorageState,
  type PortableUserContext,
} from './context.js';

export {
  BIB_PROTOCOL_VERSION,
  isClientMessage,
  isServerMessage,
  type BibActiveStreamMode,
  type BibColorScheme,
  type BibConnectionStatus,
  type BibDownloadEvent,
  type BibIceServer,
  type BibLogLevel,
  type BibPopupEvent,
  type BibPopupPolicy,
  type BibStreamModeEvent,
  type BibStreamModePreference,
  type BibStreamStats,
  type ClientToServerMessage,
  type SerializedStyleEntry,
  type ServerToClientMessage,
} from './messages.js';
