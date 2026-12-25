import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bands',
    label: 'Strap Bands',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'travelCycles',
    label: 'Travel Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * strapwork-traveling-highlight — diagonal interlaced strapwork ribbons with a
 * bright crest that travels lengthwise along the weave, like light running down
 * each band of the knot.
 *
 * Motion: the highlight's position along each band = phase-derived offset, so the
 * crest sweeps the full band length once per cycle and reseats at t=4s.
 */
// scheme-mode: indexed — bands take fgColors; highlight lerps toward the next
export const strapworkTravelingHighlight: PatternGenerator = {
  name: 'strapwork-traveling-highlight',
  displayName: 'Strapwork Traveling Highlight',
  description: 'Interlaced diagonal strapwork ribbons along which a bright crest of light travels lengthwise, running down each band of the knot in turn',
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
    const travelCycles = Math.round(getParam(options, paramDefs, 'travelCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, travelCycles);
    const travel = phase / (Math.PI * 2);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const diag = width + height;
    const spacing = (diag / bands) / Math.max(1, granularity / 1);
    const segs = Math.max(40, Math.floor(60 * granularity));
    const bandW = Math.max(2, spacing * 0.35);
    const n = palette.length;
    const pick = (i: number): string => palette[((i % n) + n) % n];

    // Two interlaced directions (+45° and −45°) form the weave.
    for (let dir = 0; dir < 2; dir++) {
      const sign = dir === 0 ? 1 : -1;
      const count = Math.ceil(diag / spacing) + 4;
      for (let b = -2; b < count; b++) {
        const base = pick(b + dir * 3);
        const hot = pick(b + dir * 3 + 1);
        const offset = b * spacing - diag / 2;
        for (let s = 0; s < segs; s++) {
          const u0 = s / segs;
          const u1 = (s + 1) / segs;
          // local position 0..1 along the band, with the crest centered at `travel`
          let d = Math.abs((u0 - travel) % 1);
          if (d > 0.5) d = 1 - d;
          const glow = Math.max(0, 1 - d * 6);
          const px0 = u0 * width;
          const px1 = u1 * width;
          const py0 = offset + sign * px0;
          const py1 = offset + sign * px1;
          ctx.strokeStyle = lerpColor(base, hot, glow * 0.9);
          ctx.lineWidth = bandW * (1 + glow * 0.6);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(px0, py0);
          ctx.lineTo(px1, py1);
          ctx.stroke();
        }
      }
    }
  },
};
