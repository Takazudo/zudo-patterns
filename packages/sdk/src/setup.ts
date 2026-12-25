import type { PatternOptions, SelectParamDef, SliderParamDef } from './index.js';
import { getRole, shuffleArray, hexToRgb, rgbToHex } from './index.js';

/**
 * Shared pattern render prelude — applies the background fill and extracts
 * the foreground colour list.  57 of the canvas-2D generators begin with
 * identical boilerplate; this helper consolidates it into one call.
 *
 * Call AFTER `randomizeDefaults()` so the rand() stream consumed by
 * `shuffleArray` stays in the same position as the original per-generator
 * code.
 *
 * Returns:
 *   bg       — background hex (palette[0] via semantic role)
 *   fgColors — palette[1..7] shuffled with the seeded PRNG
 */
/**
 * Returns a fresh canonical granularity SliderParamDef each call.
 *
 * The canonical shape is: key 'granularity', label 'Granularity', type 'slider',
 * min 0.2, max 5, step 0.05, defaultValue 1, granularity true.
 * Pass `overrides` to adjust any field (e.g. {} or
 * { label: 'Scale' }) without mutating the default. Always returns a new object
 * — never a shared singleton.
 */
export function granularityParam(overrides?: Partial<SliderParamDef>): SliderParamDef {
  return {
    key: 'granularity',
    label: 'Granularity',
    type: 'slider',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
    ...overrides,
  };
}

/**
 * Shared color-offset select options for patterns that cycle through the 7-color
 * fg palette pool. Each value is an index into the shuffled fgColors array.
 * Exported so patterns can share one definition rather than duplicating it.
 */
export const COLOR_OFFSET_OPTIONS: { value: number; label: string }[] = Array.from(
  { length: 7 },
  (_, i) => ({ value: i, label: String(i) }),
);

/**
 * Returns a fresh canonical colorOffset SelectParamDef for patterns that
 * seed-randomize the starting position in the fg palette cycle.
 *
 * Shape: key 'colorOffset', label 'Color Rotation', type 'select',
 * options 0–6, defaultValue 0, advanced: true.
 * Pass `overrides` to adjust any field without mutating the default.
 * Always returns a new object — never a shared singleton.
 */
export function colorOffsetParam(overrides?: Partial<SelectParamDef>): SelectParamDef {
  return {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
    ...overrides,
  };
}

/**
 * Wraps an index into [0, len) using the standard double-modulo idiom.
 * Preserves the len === 0 → NaN behaviour of the original idiom exactly
 * (i.e. no guard or clamp added). Equivalent to: ((i % len) + len) % len.
 */
export function wrapIndex(i: number, len: number): number {
  return ((i % len) + len) % len;
}

// ─────────────────────────────────────────────────────────────────────────────
// Float-relief depth shadow — self-contained, package-local (pgen#3127 / pgen#2913 item 2)
//
// The 5 float-relief patterns (floating-tiles, hover-cards, popout-studs,
// lifted-quilt, rivet-lift) cast a parallax drop shadow to sell the lift cue.
// They originally drew it as `withAlpha('#000000', a)` — which composites to
// `bg * (1 - a)`. On a near-black background (e.g. TokyoNight bg #15161e) that
// is still near-black: the shadow is invisible and the family's whole premise
// (depth/lift) disappears. On light schemes it reads fine.
//
// `reliefShadow(bg, alpha)` returns an OPAQUE rgb() shadow tone — the colour the
// old alpha-over-bg compositing aimed at, but with a GUARANTEED minimum
// perceptual delta from `bg`. A bare darken(bg, …) is NOT enough: on a
// near-black bg there is no room left to go darker, so it would still vanish.
// Instead we:
//   1. Target the same tone the old code produced on a normal bg —
//      `bg` darkened by `alpha` toward a cool-dark anchor (slightly blue), so
//      light/mid schemes look essentially unchanged.
//   2. Enforce a floor: if that target sits closer than MIN_DELTA to `bg`
//      (the dark-scheme case — no headroom below), push it to MIN_DELTA away
//      along the cool axis, flipping to a touch LIGHTER-cool when darker is
//      blocked by the black floor. Either way the shadow becomes a
//      distinguishable darker-cool tone instead of disappearing.
//
// Pair with `reliefEdgeHighlight()` on the shadow-only patterns so the lift
// reads from both the dark (shadow) and light (top/left rim) sides.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Minimum per-channel-ish contrast (0–255 scale) the relief shadow must keep
 * from the background, so the depth cue never vanishes into a near-black bg.
 * Tuned by render-check: large enough to read on TokyoNight (#15161e), small
 * enough not to muddy mid/light schemes (where the natural darken already
 * exceeds it, so the floor never engages).
 */
const RELIEF_SHADOW_MIN_DELTA = 18;

/** Perceptual luminance (0–255) of an [r,g,b] triple (Rec. 601 weights). */
function relLuma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Opaque parallax-shadow tone for the float-relief family, guaranteed to read
 * on dark schemes (pgen#3127). Returns an `rgb(...)` string — assign directly to
 * `ctx.fillStyle` in place of the old `withAlpha('#000000', alpha)`.
 *
 * @param bg     background hex (the surface the shadow is cast onto)
 * @param alpha  the former shadow alpha (0–1) — now read as "how much darker
 *               than bg the shadow should aim to be" so existing per-tile
 *               softness knobs keep their feel on light/mid schemes.
 */
export function reliefShadow(bg: string, alpha: number): string {
  const [br, bg_, bb] = hexToRgb(bg);
  const a = Math.max(0, Math.min(1, alpha));

  // (1) Same target the old alpha-over-bg produced, but toward a cool-dark
  //     anchor (a hair of blue) rather than pure black — bg darkened by `a`.
  //     coolBias nudges the blue channel up a touch so the shadow reads cool,
  //     not muddy, on coloured mid schemes.
  const coolBias = 8;
  let sr = br * (1 - a);
  let sg = bg_ * (1 - a);
  let sb = bb * (1 - a) + coolBias * a;

  // (2) Enforce a minimum perceptual delta from bg. On light/mid schemes the
  //     natural darken above already exceeds MIN_DELTA, so this is a no-op and
  //     the look is unchanged. On a near-black bg there is no headroom below,
  //     so we push the shadow to MIN_DELTA away along a cool axis — going
  //     darker-cool when possible, else lighter-cool (the black floor case).
  const bgLuma = relLuma(br, bg_, bb);
  const sLuma = relLuma(sr, sg, sb);
  const delta = Math.abs(bgLuma - sLuma);
  if (delta < RELIEF_SHADOW_MIN_DELTA) {
    const need = RELIEF_SHADOW_MIN_DELTA;
    // Prefer darker; if bg is too dark to absorb a full darker step, go lighter.
    const room = bgLuma; // headroom available to go darker (down to 0)
    const dir = room >= need ? -1 : 1;
    // Cool-tinted step: shift luma by `need` in `dir`, biasing blue so the
    // result is a distinguishable cool grey rather than a flat lighter/darker
    // wash of the bg.
    const step = need * dir;
    sr = br + step;
    sg = bg_ + step;
    sb = bb + step + (dir > 0 ? coolBias : coolBias * 0.5);
  }

  const [r, g, b] = hexToRgb(rgbToHex(sr, sg, sb)); // clamp 0–255 via round-trip
  return `rgb(${r},${g},${b})`;
}

/**
 * Top/left edge-highlight tone for the shadow-ONLY relief patterns
 * (floating-tiles, hover-cards, lifted-quilt). popout-studs / rivet-lift
 * already glint via `lighten(color, …)`; this gives the flat-topped tiles the
 * same in-family light-side cue so the lift reads on dark schemes too (pgen#3127).
 *
 * Returns an `rgba(...)` string: a lightened tile colour at the given alpha,
 * painted as a thin rim along the lit (top/left) edges.
 *
 * @param color  the tile/card/patch fill colour
 * @param amount lighten factor (0–1)
 * @param alpha  rim opacity (0–1)
 */
export function reliefEdgeHighlight(color: string, amount: number, alpha: number): string {
  const [r, g, b] = hexToRgb(color);
  const lr = Math.round(r + (255 - r) * amount);
  const lg = Math.round(g + (255 - g) * amount);
  const lb = Math.round(b + (255 - b) * amount);
  return `rgba(${lr},${lg},${lb},${alpha})`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Granularity Root Point — scale about the canvas CENTER (not the top-left)
//
// Granularity folds into a coordinate scale. Naively that scale originates at
// the top-left (0,0): `wp = (x/minDim) * scale` keeps wp=0 pinned to the corner,
// so growing granularity grows the field out of the top-left corner — under
// animation a jarring corner-zoom. These helpers anchor the scale about the
// canvas center so the centre pixel stays fixed and growth is symmetric.
//
// INVARIANT — identity at granularity = 1: every recenter offset below is
// "(granularity − 1)-shaped" (zero when granularity = 1), so the granularity = 1
// render is byte-identical to the pre-centering output and the
// `granularity-parity-confirm` guard (render(default) === render({granularity:1}))
// still holds.
//
// See docs/pattern-spec.md §"Granularity Root Point".
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Grid-loop centering — for patterns shaped like
 *   `for (col …) ctx.fillRect(col * cell + ox, row * cell + oy, …)`.
 *
 * Returns the `{ox, oy}` offsets that slide the grid so the grid line NEAREST
 * the canvas center lands exactly on the canvas center, for any `cell`. As the
 * granularity knob shrinks/grows `cell`, the central tile stays put instead of
 * the whole grid sliding out of the top-left corner.
 *
 * The offset is a pure per-cell phase alignment of the existing top-left grid:
 * `ox ∈ (−cell/2, cell/2]`. It depends only on (width, height, cell) — NOT on
 * granularity directly — so render(default) and render({granularity:1}) share
 * the same `cell` and therefore the same offset (identity-at-1 holds).
 *
 * Grid loops already over-scan (`col` from −2) so the shifted origin never
 * uncovers an edge.
 */
export function centeredGridOrigin(
  width: number,
  height: number,
  cell: number,
): { ox: number; oy: number } {
  const cx = width / 2;
  const cy = height / 2;
  // Distance from the nearest lower grid line to centre, in (−cell/2, cell/2].
  const ox = cx - Math.round(cx / cell) * cell;
  const oy = cy - Math.round(cy / cell) * cell;
  return { ox, oy };
}

/**
 * Multiply-style centering — for patterns shaped like
 *   `const uv = x / minDim; const wp = uv * scale;`
 * where `scale = baseScale * granularity` folds granularity into the scale.
 *
 * cellular-pulse's CPU path is THIS style (`ux = x/minDim; wx = ux*cellScale`).
 * `centeredGridOrigin` does NOT serve it — there is no integer grid loop.
 *
 * Returns the recentered lattice coordinate `{wx, wy}` to use in place of
 * `uv * scale`, anchored so the canvas-center pixel maps to the SAME lattice
 * point at every granularity. Concretely it computes, in float32 order:
 *
 *   wp = (uv − c) * scale + c * baseScale            // c = (W/2,H/2)/minDim
 *      = uv*scale − c*baseScale*(granularity − 1)    // recenter is (g−1)-shaped
 *
 * At granularity = 1, `scale === baseScale`, the recenter term vanishes and
 * `wp === uv * baseScale` exactly — identity-at-1.
 *
 * CPU↔GPU parity: every step is run through Math.fround in the SAME order the
 * companion `.frag` evaluates the GPU idiom (see pattern-spec §"Granularity
 * Root Point"), so the CPU static branch byte-matches the shader's
 * u_modActive==0.0 branch.
 *
 * @param x,y         pixel coordinate
 * @param width,height canvas size
 * @param minDim      min(width, height) — the axis the pattern normalises by
 * @param baseScale   the scale BEFORE granularity is folded in (e.g. cellScale)
 * @param granularity the granularity factor (default 1)
 */
export function centeredCoord(
  x: number,
  y: number,
  width: number,
  height: number,
  minDim: number,
  baseScale: number,
  granularity: number,
): { wx: number; wy: number } {
  const fr = Math.fround;
  const scale = fr(baseScale * granularity);
  // Normalised coord (top-left origin) — matches the shader's uv = fragCoord/minDim.
  const ux = fr(x / minDim);
  const uy = fr(y / minDim);
  // Canvas-center in the same normalised space — matches 0.5*u_resolution/minDim.
  const cx = fr(fr(width * 0.5) / minDim);
  const cy = fr(fr(height * 0.5) / minDim);
  // wp = (uv − c) * scale + c * baseScale, fround in shader order.
  const wx = fr(fr(fr(ux - cx) * scale) + fr(cx * baseScale));
  const wy = fr(fr(fr(uy - cy) * scale) + fr(cy * baseScale));
  return { wx, wy };
}

/**
 * Color-resolution prelude WITHOUT the background fill — for full-coverage
 * ImageData patterns (pgen#2886), AND for partial-coverage patterns that need the
 * fill inlined for prologue-shape reasons (pgen#4409, epic pgen#4362 GPU Palette
 * Parity — see below).
 *
 * Resolves `bg`/`fgColors` exactly as `setupPatternRender` does, consuming the
 * `rand()` stream in the identical position (`shuffleArray` is the only PRNG
 * draw, and it runs before the fillRect in the painting variant), so swapping
 * `setupPatternRender` → `setupPatternColors` is byte-identical for the colour
 * resolution. It simply skips the full-canvas `fillRect`.
 *
 * Two legitimate call shapes:
 *
 *   1. Full-coverage ImageData patterns that subsequently write EVERY pixel
 *      via `ctx.createImageData(w, h)` + `putImageData` — there the bg fill
 *      is dead work (fully overwritten) and the `getImageData` read-back is
 *      wasted.
 *   2. `schemeMode: 'cyclic'` patterns (`halftone`, `lissajous-weave`,
 *      `moire`, `nami`) that DO rely on partial bg coverage but inline their
 *      own `ctx.fillStyle = bg; ctx.fillRect(...)` immediately after this
 *      call, rather than using `setupPatternRender`. This is NOT an
 *      optimization — it keeps the shuffle in the exact `randomizeDefaults()`
 *      → `setupPatternColors()` adjacency the GPU replay
 *      (`cyclic-gpu-palette.ts`) requires and
 *      `cyclic-gpu-prologue-4365.test.ts` pins; `setupPatternRender` is
 *      byte-identical in effect (it IS this pair, see below), so the painted
 *      bg and PRNG position are unchanged either way.
 *
 * A pattern relying on partial bg coverage that does NOT need that exact
 * prologue shape should still prefer `setupPatternRender`.
 */
export function setupPatternColors(options: PatternOptions): { bg: string; fgColors: string[] } {
  const bg = getRole(options.colorScheme, 'bg');
  const fgColors = shuffleArray(options.colorScheme.palette.slice(1), options.rand);
  return { bg, fgColors };
}

export function setupPatternRender(
  ctx: CanvasRenderingContext2D,
  options: PatternOptions,
): { bg: string; fgColors: string[] } {
  const { bg, fgColors } = setupPatternColors(options);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, options.width, options.height);
  return { bg, fgColors };
}


/**
 * Integer-cycle loop phase in radians for time-driven animated patterns.
 * Returns 0 at t=0 and 2π·cycles at t=durationSec, so frame 0 ≡ frame at t=durationSec
 * (seamless loop). Pass `options.timeSec` (undefined → still-frame at phase 0).
 */
export function loopPhase(timeSec: number | undefined, durationSec: number, cycles = 1): number {
  const t = timeSec ?? 0;
  return (2 * Math.PI * cycles * t) / durationSec;
}
