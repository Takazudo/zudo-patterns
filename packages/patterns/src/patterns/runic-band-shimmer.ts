import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Rune Bands',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'runesPerBand',
    label: 'Runes per Band',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'shimmerCycles',
    label: 'Shimmer Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

// Angular rune-stroke recipes — each rune is a set of line segments in unit
// glyph space (x,y ∈ [-0.5,0.5]). Hand-built to read as Elder Futhark runes.
const RUNE_STROKES: [number, number, number, number][][] = [
  // Fehu-like
  [[-0.2, -0.5, -0.2, 0.5], [-0.2, -0.5, 0.25, -0.25], [-0.2, -0.05, 0.25, 0.2]],
  // Ansuz-like
  [[-0.2, -0.5, -0.2, 0.5], [-0.2, -0.4, 0.25, -0.15], [-0.2, -0.1, 0.25, 0.15]],
  // Raidho-like
  [[-0.2, -0.5, -0.2, 0.5], [-0.2, -0.5, 0.2, -0.25], [0.2, -0.25, -0.2, 0], [-0.2, 0, 0.2, 0.5]],
  // Thurisaz-like
  [[-0.15, -0.5, -0.15, 0.5], [-0.15, -0.25, 0.2, 0], [0.2, 0, -0.15, 0.25]],
  // Algiz-like
  [[0, -0.5, 0, 0.5], [0, -0.15, -0.25, -0.45], [0, -0.15, 0.25, -0.45]],
];

/**
 * runic-band-shimmer — horizontal bands of carved Elder-Futhark-style runes
 * where a bright shimmer sweeps left-to-right across each band, lighting the
 * runes in turn as if a torch were passing over an inscribed stone.
 *
 * Motion: a phase advances the position of the shimmer crest across band x; each
 * rune's brightness peaks as the crest reaches it. Adjacent bands carry the
 * shimmer in opposite directions so t=0 is mid-sweep (≠ t=2 half-loop). Integer
 * shimmerCycles over 4s keep the sweep loop-seamless.
 */
// scheme-mode: indexed — each band takes a fgColor; shimmer lightens the runes
export const runicBandShimmer: PatternGenerator = {
  name: 'runic-band-shimmer',
  displayName: 'Runic Band Shimmer',
  description: 'Horizontal bands of carved Futhark runes where a bright shimmer sweeps across each band, lighting the runes in turn like a torch over inscribed stone',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const bands = Math.round(getParam(options, paramDefs, 'bands'));
    const runesPerBand = Math.round(getParam(options, paramDefs, 'runesPerBand'));
    const shimmerCycles = Math.round(getParam(options, paramDefs, 'shimmerCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, shimmerCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const effBands = Math.max(1, Math.round(bands * granularity));
    const bandH = height / effBands;
    const glyph = Math.min(bandH * 0.6, (width / runesPerBand) * 0.7);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let b = -1; b <= effBands; b++) {
      const by = b * bandH + bandH / 2;
      const color = palette[((b % palette.length) + palette.length) % palette.length];
      // Alternate sweep direction per band so the field never self-maps at the
      // half-loop and t=0 already shows the shimmer mid-band.
      const dir = b % 2 === 0 ? 1 : -1;
      for (let i = 0; i < runesPerBand; i++) {
        const fx = (i + 0.5) / runesPerBand;
        const bx = fx * width;
        const crest = (Math.sin(dir * fx * Math.PI * 2 - phase) + 1) / 2;
        const bright = crest * crest;
        // Pick a stable rune per cell deterministically from its band/index.
        const runeIdx = (((b * 7 + i * 3) % RUNE_STROKES.length) + RUNE_STROKES.length) % RUNE_STROKES.length;
        const strokes = RUNE_STROKES[runeIdx];
        ctx.strokeStyle = withAlpha(color, 0.3 + bright * 0.7);
        ctx.lineWidth = Math.max(1, glyph * (0.07 + bright * 0.05));
        ctx.beginPath();
        for (const [x0, y0, x1, y1] of strokes) {
          ctx.moveTo(bx + x0 * glyph, by + y0 * glyph);
          ctx.lineTo(bx + x1 * glyph, by + y1 * glyph);
        }
        ctx.stroke();
      }
    }
  },
};
