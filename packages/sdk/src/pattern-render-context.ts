import type { PatternOptions } from './types.js';

/**
 * Renderer-only data carried alongside PatternOptions.
 *
 * The key is a registered symbol, so two copies of this package in one bundle
 * read each other's context. It is not a string key: persisted/user
 * `params` therefore cannot forge this context with a string key, and JSON
 * serialization cannot leak it back into UI state. The property itself is
 * enumerable so ordinary `{ ...options }` copies (notably randomizeDefaults)
 * preserve the context.
 */
const PATTERN_RENDER_CONTEXT = Symbol.for(
  '@takazudo/zudo-patterns-sdk/render-context',
);

interface PatternRenderContext {
  readonly oversampleScale: number;
  readonly effectiveParamOverrides: Readonly<Record<string, number>>;
}

type PatternOptionsWithRenderContext = PatternOptions & {
  [PATTERN_RENDER_CONTEXT]?: PatternRenderContext;
};

/** Oversampling is meaningful only at a finite scale of at least 1. */
export function normalizeOversampleScale(scale: number): number {
  return Number.isFinite(scale) && scale >= 1 ? scale : 1;
}

function readPatternRenderContext(options: PatternOptions): PatternRenderContext | undefined {
  if (options == null || typeof options !== 'object') return undefined;
  const context = (options as PatternOptionsWithRenderContext)[PATTERN_RENDER_CONTEXT];
  return context != null && typeof context === 'object' ? context : undefined;
}

/**
 * Read the renderer's actual backing-canvas scale. Direct renders and invalid
 * contexts resolve to 1.
 */
export function getOversampleScale(options: PatternOptions): number {
  const scale = readPatternRenderContext(options)?.oversampleScale;
  return normalizeOversampleScale(scale ?? 1);
}

/** @internal Read a finite trusted override for exactly one parameter key. */
export function getEffectiveParamOverride(
  options: PatternOptions,
  key: string,
): number | undefined {
  const overrides = readPatternRenderContext(options)?.effectiveParamOverrides;
  if (overrides == null || typeof overrides !== 'object' || !Object.hasOwn(overrides, key)) {
    return undefined;
  }
  const value = overrides[key];
  return Number.isFinite(value) ? value : undefined;
}

/**
 * @internal Attach a sanitized renderer context without changing public params.
 * Only render-boundary helpers call this. It is exported because the
 * oversample function lives in the patterns package.
 */
export function withPatternRenderContext(
  options: PatternOptions,
  oversampleScale: number,
  effectiveParamOverrides: Readonly<Record<string, number>> = {},
): PatternOptions {
  const safeOverrides: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const [key, value] of Object.entries(effectiveParamOverrides)) {
    if (Number.isFinite(value)) safeOverrides[key] = value;
  }

  const context: PatternRenderContext = Object.freeze({
    oversampleScale: normalizeOversampleScale(oversampleScale),
    effectiveParamOverrides: Object.freeze(safeOverrides),
  });
  const result = { ...options } as PatternOptionsWithRenderContext;
  Object.defineProperty(result, PATTERN_RENDER_CONTEXT, {
    value: context,
    enumerable: true,
    configurable: true,
    writable: false,
  });
  return result;
}
