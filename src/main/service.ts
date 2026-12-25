/**
 * Orchestration entry point for the Electron main process.
 *
 * The implementation is split by responsibility — `analyze.ts` reads and
 * summarises a file, `preview.ts` builds the top-down preview and `generate.ts`
 * adapts the shared `pipeline.ts` plan to desktop file I/O and compression.
 */
export * from './types';
export { analyzeFile } from './analyze';
export { generate, generateToFile, measureLayout, planSmartSelection } from './generate';
