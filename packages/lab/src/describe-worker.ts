import { parentPort } from 'node:worker_threads';
import type { Catalog, LibraryEntry, PatternMeta } from '../workbench/protocol.ts';
import { pickPattern } from './pick-pattern.ts';

export type SeriesLibrary = { families: Catalog['families']; entries: LibraryEntry[] };

/** Each request carries a bundle: a pattern's own, or the series' data files (`bundleSeriesData`). */
export type DescribeRequest = { slug: string; code: string } | { slug: null; code: string };
export type DescribeResponse = { value: PatternMeta | SeriesLibrary } | { error: string };

interface SeriesData {
  PATTERN_FAMILIES: readonly { displayName: string }[];
  PATTERN_SEARCH_METADATA: readonly { id: string; displayName: string; family: string; kind: string; createdDate?: string | null; updatedDate?: string | null }[];
}

function describePattern(slug: string, { patternModule }: { patternModule: Record<string, unknown> }): PatternMeta {
  const { displayName, description, paramDefs = [], animatable, gpu } = pickPattern(patternModule, slug);
  return { displayName, description, paramDefs, animatable, gpu: Boolean(gpu) };
}

function readLibrary({ PATTERN_FAMILIES, PATTERN_SEARCH_METADATA }: SeriesData): SeriesLibrary {
  return {
    families: PATTERN_FAMILIES.map(({ displayName }) => displayName),
    entries: PATTERN_SEARCH_METADATA.map(({ id, displayName, family, kind, createdDate, updatedDate }) => ({
      slug: id,
      createdDate,
      updatedDate,
      displayName,
      family,
      animated: kind === 'animated',
    })),
  };
}

parentPort?.on('message', async ({ slug, code }: DescribeRequest) => {
  let response: DescribeResponse;
  try {
    const module = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
    response = { value: slug === null ? readLibrary(module as SeriesData) : describePattern(slug, module) };
  } catch (error) {
    response = { error: error instanceof Error ? error.message : String(error) };
  }
  parentPort?.postMessage(response);
});
