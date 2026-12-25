import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'thickness',
    label: 'Chevron Thickness',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * chevron-traveling-wave — a static lattice of chevrons whose BRIGHTNESS, not
 * position, ripples diagonally across the field: a highlight crest travels from
 * corner to corner while every chevron stays put.
 *
 * Motion: each chevron's blend toward a bright tint is driven by a sine of
 * (loopPhase − spatial offset), producing a moving luminance crest. Positions
 * are fixed — distinct from the scrolling/marching/breathing members.
 */
// scheme-mode: monochrome-blend — one base hue lit by a traveling highlight tint
export const chevronTravelingWave: PatternGenerator = {
  name: 'chevron-traveling-wave',
  displayName: 'Chevron Traveling Wave',
  description: 'A fixed grid of chevrons lit by a bright crest that ripples diagonally across them, like a wave of light passing through',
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
    const thickness = Math.round(getParam(options, paramDefs, 'thickness'));
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const base = palette[0];
    const crest = palette[1 % palette.length];

    // Granularity scales chevron cell size: higher = smaller, denser chevrons.
    const cell = Math.max(10, Math.round(34 / granularity));
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const phase = loopPhase(options.timeSec, 4, waveCycles);

    ctx.lineWidth = thickness;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // Diagonal spatial offset → a crest that travels corner-to-corner.
        const offset = (r + c) * 0.7;
        const lum = 0.5 + 0.5 * Math.sin(phase - offset);
        ctx.strokeStyle = lerpColor(base, crest, lum);
        const x = c * cell;
        const y = r * cell;
        ctx.beginPath();
        ctx.moveTo(x, y + cell * 0.55);
        ctx.lineTo(x + cell / 2, y);
        ctx.lineTo(x + cell, y + cell * 0.55);
        ctx.stroke();
      }
    }
  },
};
