/**
 * Browser-safe root entrypoint for `bib`.
 *
 * Re-exports the shared wire protocol types and the headless browser client.
 * Server and React integrations live under their dedicated subpaths
 * (`bib/server` and `bib/react`) so bundlers never mix runtimes.
 */
export * from './protocol/index.js';
export * from './client/index.js';
