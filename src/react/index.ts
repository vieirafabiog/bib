/**
 * Headless React bindings for `bib`.
 *
 * Exports `<BibViewport />` (a zero-chrome viewport box) and `useBib`
 * (a hook for building custom browser shells, tabs, or embedded intranet views).
 */
export { BibViewport, type BibViewportHandle, type BibViewportProps } from './BibViewport.js';
export { useBib, type UseBibOptions, type UseBibResult } from './useBib.js';
