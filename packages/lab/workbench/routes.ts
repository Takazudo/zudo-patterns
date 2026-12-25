import type { PatternInfo } from './protocol.ts';

export const VIEWS = ['preview', 'source', 'checks', 'fixtures'] as const;
export type View = (typeof VIEWS)[number];
export type Route = { page: 'grid' } | { page: 'index' } | { page: 'missing' } | { page: 'pattern'; slug: string; view: View };

export function patternHref(slug: string, view: View = 'preview'): string {
  return `#/patterns/${slug}${view === 'preview' ? '' : `/${view}`}`;
}

export function parseRoute(hash: string): Route {
  if (['', '#', '#/', '#/patterns'].includes(hash)) return { page: 'grid' };
  if (hash === '#/files') return { page: 'index' };
  const [, slug, view = 'preview'] = /^#\/patterns\/([a-z0-9-]+)(?:\/([a-z]+))?$/.exec(hash) ?? [];
  const known = VIEWS.find((candidate) => candidate === view);
  return slug && known ? { page: 'pattern', slug, view: known } : { page: 'missing' };
}

export interface PatternFilter {
  query?: string;
  kind?: string;
  state?: string;
}

export function filterPatterns(
  patterns: readonly PatternInfo[],
  { query = '', kind = 'all', state = 'all' }: PatternFilter,
): PatternInfo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return patterns.filter((info) => {
    const text = `${info.slug} ${info.displayName} ${info.sourcePath}`.toLowerCase();
    return (
      words.every((word) => text.includes(word)) &&
      (kind === 'all' || (kind === 'animated') === Boolean(info.animatable)) &&
      (state === 'all' || (state === 'registered') === info.registered)
    );
  });
}
