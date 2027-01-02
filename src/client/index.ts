/**
 * Framework-agnostic headless browser client for `bib`.
 *
 * Safe to import in any browser environment with zero Node.js dependencies.
 */
export {
  BibClient,
  type BibClientEventMap,
  type BibClientOptions,
  type BibImportContextOptions,
} from './client.js';
export {
  applyForceDarkStyle,
  findCanvasByFrameAndId,
  hydrateNewSubtree,
  morphChildren,
  morphNode,
  paintCanvasFrame,
  reconcileHeadStyles,
  syncDocumentScroll,
} from './domMorph.js';
export { attachMirrorEventBridge, type MirrorEventBridgeHandle } from './eventBridge.js';
