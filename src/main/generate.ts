import { readFileSync } from 'node:fs';
import { writeSchematic } from './outputPaths';
import { basename } from 'node:path';
import { parseMidi } from '../core/midi/parse';
import { gzipSync } from 'node:zlib';
import { describeCoreError } from './messages';
import { measureSong, prepareSong } from './pipeline';
import type {
  GenerateOptions,
  GenerateResult,
  GenerationStage,
  LayoutMeasure,
  SmartPlanResult,
} from './types';

export interface PreparedGeneration {
  result: GenerateResult;
  encode?: () => Buffer;
}

type Progress = (stage: GenerationStage) => void;

/** The desktop owns file access and compression. Both frontends share the same generation plan. */
export function prepareGeneration(
  path: string,
  rawOptions: GenerateOptions = {},
  routeOnly = false,
  progress?: Progress,
): PreparedGeneration {
  progress?.('read');
  const source = parseMidi(readFileSync(path));
  const { result, encode } = prepareSong(source, path, basename(path), rawOptions, routeOnly, progress);
  return encode ? { result, encode: () => gzipSync(encode()) } : { result };
}

export function measureLayout(path: string, rawOptions: GenerateOptions = {}): LayoutMeasure {
  return measureSong(parseMidi(readFileSync(path)), path, basename(path), rawOptions);
}

/** Serialize a prepared layout only when an export actually needs bytes. */
export function encodeGeneration(
  prepared: PreparedGeneration,
  progress?: Progress,
): { result: GenerateResult; buffer: Buffer | null } {
  const { result, encode } = prepared;
  if (!result.success || !encode) return { result, buffer: null };
  progress?.('encode');
  const start = Date.now();
  try {
    const buffer = encode();
    return {
      result: {
        ...result,
        bytes: buffer.length,
        stats: { ...result.stats, elapsedMs: result.stats.elapsedMs + Date.now() - start },
      },
      buffer,
    };
  } catch (error) {
    return {
      result: { ...result, success: false, error: '编码投影失败：' + describeCoreError(error) },
      buffer: null,
    };
  }
}

/** Full pipeline for direct callers. The desktop coalesces check and export in its worker. */
export function generate(
  path: string,
  rawOptions: GenerateOptions = {},
): { result: GenerateResult; buffer: Buffer | null } {
  return encodeGeneration(prepareGeneration(path, rawOptions));
}

/**
 * Measure the smart routing without writing anything.
 *
 * The configuration step applies the recommendation before generating, so the values the
 * user sees are the ones the generator will use. Stop after choosing the route.
 */
export function planSmartSelection(path: string, rawOptions: GenerateOptions = {}): SmartPlanResult {
  const { result } = prepareGeneration(path, { ...rawOptions, smartSelection: true }, true);
  if (!result.success) return { info: null, error: result.error ?? '生成器没有给出原因。' };
  return { info: result.smartSelection ?? null };
}

/** Generate and write to disk. */
export function generateToFile(
  path: string,
  outputPath: string,
  options: GenerateOptions = {},
  replace = false,
): GenerateResult {
  const { result, buffer } = generate(path, options);
  if (!result.success || buffer === null) return result;
  writeSchematic(outputPath, buffer, replace);
  return { ...result, outputPath };
}
