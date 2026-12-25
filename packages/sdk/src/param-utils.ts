import type { ParamDef, PatternOptions } from './types.js';
import { getEffectiveParamOverride } from './pattern-render-context.js';

/**
 * Read the public/logical parameter value, falling back to the paramDef default.
 * Validates and clamps values based on param type:
 * - slider: clamps to min/max bounds
 * - select: falls back to default if value isn't a valid option
 * - toggle: falls back to default if value isn't 0 or 1
 *
 * Renderer-private effective overrides are deliberately ignored. Use this at
 * render boundaries before applying transformations such as oversampling.
 */
export function getLogicalParam(
  options: PatternOptions,
  paramDefs: ParamDef[],
  key: string,
): number {
  const def = paramDefs.find((d) => d.key === key);
  if (!def) throw new Error(`Unknown param key: "${key}"`);

  const value = (options.params && Object.hasOwn(options.params, key))
    ? options.params[key]
    : def.defaultValue;

  switch (def.type) {
    case 'slider': {
      // External inputs can reach this API without the UI/parser. A non-finite
      // value is not a meaningful slider choice; fall back before clamping so
      // NaN/Infinity never enter generator geometry.
      const fallback = Number.isFinite(def.defaultValue) ? def.defaultValue : 0;
      const finiteValue = Number.isFinite(value) ? value : fallback;
      if (!Number.isFinite(def.min) || !Number.isFinite(def.max)) return fallback;
      return Math.max(def.min, Math.min(def.max, finiteValue));
    }
    case 'select': {
      const validValues = def.options.map((o) => o.value);
      const fallback = Number.isFinite(def.defaultValue)
        ? def.defaultValue
        : (validValues.find(Number.isFinite) ?? 0);
      return Number.isFinite(value) && validValues.includes(value) ? value : fallback;
    }
    case 'toggle': {
      const fallback = def.defaultValue === 1 ? 1 : 0;
      return (value === 0 || value === 1) ? value : fallback;
    }
    default:
      return Number.isFinite(value) ? value : 0;
  }
}

/**
 * Read the effective parameter consumed by a pattern.
 *
 * Normally this is identical to getLogicalParam. During an oversampled render,
 * core may attach a finite symbol-backed override for the exact key. That
 * trusted value may intentionally exceed a slider's public max (MUL) or fall
 * below its public min (DIV), so it is returned without a second clamp.
 */
export function getParam(
  options: PatternOptions,
  paramDefs: ParamDef[],
  key: string,
): number {
  // Resolve first even when an override exists: unknown keys must retain the
  // established error behavior, and the bounded value is the safe fallback.
  const logicalValue = getLogicalParam(options, paramDefs, key);
  return getEffectiveParamOverride(options, key) ?? logicalValue;
}
