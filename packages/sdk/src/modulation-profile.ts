import type { SliderParamDef } from './types.js';

/**
 * Modulation profile for a slider param. Classifies HOW a param
 * responds when driven by a ParamModulation, so the audit (pgen#2189/pgen#2190),
 * engine wiring (pgen#2191), and UI (pgen#2192/pgen#2193) can route each param to the
 * right modulation treatment. See the Modulatable Params epic (pgen#2185).
 *
 *   - 'smooth'      — continuous float; interpolate freely.
 *   - 'stepped'     — integer / enum-like discrete; quantize to whole steps.
 *   - 'structural'  — integer COUNT/DENSITY semantics that re-seed layout
 *                     (e.g. gridDivisions, layerCount). Changing it rebuilds
 *                     the pattern's structure, so it is treated more coarsely.
 *   - 'granularity' — the pattern's GRANULARITY control (former global zoom).
 */
export type ModulationProfile = 'smooth' | 'stepped' | 'structural' | 'granularity';

/**
 * Case-insensitive key substrings whose presence (combined with an integer
 * step) marks a slider as 'structural' — a count/division/density knob that
 * re-seeds layout rather than tweaking a continuous visual property.
 *
 * THIS IS THE CONTRACT. The audit + UI subs read this exact list. Keep it as
 * the single source of truth: tests cite it, the pgen#2187 issue comment quotes it
 * verbatim, downstream consumers import it.
 *
 * Design rules for adding a needle (learned from the pgen#2187 key audit):
 *   - Match the count/division/density SEMANTIC fragment, never a noun stem.
 *     `'grid'` / `'layer'` / `'tile'` / `'dot'` would over-match dimensions and
 *     angles (gridSize, gridSpacing, layerRotation, tileSize, dotSize). The
 *     semantic needles below already catch gridDivisions, gridDensity,
 *     layerCount, tileCount, dotCount via 'divisions' / 'density' / 'count'.
 *   - Use the plural where a `*Size` sibling exists: `'rows'` (not `'row'`) so
 *     `rowHeight` does NOT match; `'count'` is safe (no `countSize` noun).
 *   - Matching is done on the LOWERCASED key, so camelCase fragments such as
 *     `depthRows`, `gridDivisions`, `stripDensity` are caught (the fragment is
 *     capitalized in the real keys: ...Rows, ...Divisions, ...Density).
 *
 * Verified against the current generator key dump:
 *   - 'count'     → count, ballCount, parentCount, overlapCount, layerCount(*),
 *                   channelCount, shapeCount, dotCount, tileCount, frameCount,
 *                   loopCount, colorCount, seedCount, curveCount, ... (all int
 *                   counts that re-seed layout)
 *   - 'divisions' → gridDivisions, divisions
 *   - 'density'   → density, gridDensity, stripDensity, overlayDensity(**)
 *   - 'rows'      → rows, depthRows  (NOT rowHeight)
 *   - 'columns'   → (no current key; forward-looking, collision-free)
 *   - 'segments'  → (no current key; forward-looking, collision-free)
 *
 * (*)  layerCount is a SelectParamDef in moire.ts (not a slider), so it never
 *      reaches this classifier; the substring is still listed for the many
 *      slider counts above.
 * (**) overlayDensity has a NON-integer step (0.05) → the integer gate keeps it
 *      'smooth'. The needle matching its key is intentionally inert there.
 *
 * NOTE: 'cells' is deliberately EXCLUDED — there is no `cells` key, and the
 * substring would mis-tag `cellSize` (an integer-step dimension) as structural.
 */
export const STRUCTURAL_KEY_SUBSTRINGS = [
  'count',
  'divisions',
  'density',
  'rows',
  'columns',
  'segments',
] as const;

/**
 * True when the key carries count/division/density semantics. Case-insensitive
 * substring match against {@link STRUCTURAL_KEY_SUBSTRINGS}.
 */
function hasStructuralKeySemantics(key: string): boolean {
  const lower = key.toLowerCase();
  return STRUCTURAL_KEY_SUBSTRINGS.some((needle) => lower.includes(needle));
}

/**
 * Resolve the {@link ModulationProfile} for a slider param def.
 *
 * Precedence:
 *   1. Explicit `def.modulationProfile` (code-only override) always wins.
 *   2. `def.granularity === true` → 'granularity'.
 *   3. Integer step AND a structural key substring → 'structural'.
 *   4. Integer step (discrete / enum-like, non-structural) → 'stepped'.
 *   5. Otherwise (non-integer step, continuous float) → 'smooth'.
 *
 * The integer gate (`Number.isInteger(step)`) is INSIDE the structural test by
 * AND, so a continuous param whose key happens to match a needle (e.g.
 * `overlayDensity`, step 0.05) correctly resolves to 'smooth', not 'structural'.
 */
export function getModulationProfile(def: SliderParamDef): ModulationProfile {
  if (def.modulationProfile) {
    return def.modulationProfile;
  }
  if (def.granularity === true) {
    return 'granularity';
  }
  // `Number.isInteger` gives a defined answer for every generator step in the
  // codebase (positive reals like 1, 10, 100, 0.05, 0.1). Degenerate steps are
  // not produced by any param def: NaN/Infinity fall through to 'smooth', and a
  // 0 step (never used) would read as an integer — neither throws.
  const isIntegerStep = Number.isInteger(def.step);
  if (isIntegerStep && hasStructuralKeySemantics(def.key)) {
    return 'structural';
  }
  if (isIntegerStep) {
    return 'stepped';
  }
  return 'smooth';
}

/**
 * Alias of {@link getModulationProfile}. Both names are exported because the
 * epic referred to the helper as `classifyParam` in some subs and
 * `getModulationProfile` in others; they are the same resolved-profile lookup.
 */
export const classifyParam = getModulationProfile;
