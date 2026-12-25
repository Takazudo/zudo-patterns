/**
 * Canonical pattern motion classification.
 *
 * A GPU module is an animated rendering surface even when a synthetic or
 * partially-migrated pattern omits `animatable` metadata. Keep every chooser,
 * badge, search index, and scoped-random consumer on this rule.
 */

export type PatternKind = 'static' | 'animated';
export type PatternKindScope = 'all' | PatternKind;

/** Minimal structural shape needed to classify a pattern. */
export interface PatternKindSource {
  animatable?: unknown;
  gpu?: unknown;
}

export function getPatternKind(pattern: PatternKindSource): PatternKind {
  return pattern.animatable != null || pattern.gpu != null ? 'animated' : 'static';
}

export function patternMatchesKindScope(
  pattern: PatternKindSource,
  scope: PatternKindScope,
): boolean {
  return scope === 'all' || getPatternKind(pattern) === scope;
}
