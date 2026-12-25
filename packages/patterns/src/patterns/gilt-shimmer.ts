import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiles',
    label: 'Fret Tiles',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 2,
    max: 8,
    step: 0.5,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * gilt-shimmer — a grid of square fret tiles rendered in a single gilded hue,
 * over which a soft diagonal specular highlight sweeps from corner to corner,
 * mimicking light raking across gold leaf. The highlight band travels a full
 * diagonal per cycle and reappears seamlessly at t=4s.
 */
// scheme-mode: indexed — base fret hue from fgColors, highlight is a lightened variant
export const giltShimmer: PatternGenerator = {
  name: 'gilt-shimmer',
  displayName: 'Gilt Shimmer',
  description:
    'A grid of square fret tiles in gilded tone with a diagonal specular highlight raking across like light catching gold leaf, sweeping corner to corner.',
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
    const tiles = Math.round(getParam(options, paramDefs, 'tiles'));
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.max(2, Math.round(tiles * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 4;

    const base = palette[0];
    const accent = palette[1 % palette.length];
    const hi = lighten(base, 0.55);

    // Diagonal coordinate normalised 0..1 across the canvas; sweep travels along it.
    const sweepPos = (phase / (Math.PI * 2)) % 1;
    const half = bandWidth / 100 + 0.12;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const x = c * cell;
        const y = r * cell;
        if (x > width || y > height) continue;
        const diag = ((x + y) / (width + height));
        let d = Math.abs(diag - sweepPos);
        d = Math.min(d, 1 - d);
        const t = Math.max(0, 1 - d / half);
        const fill = c % 2 === r % 2 ? base : accent;
        ctx.fillStyle = lerpColor(fill, hi, t * 0.85);
        ctx.fillRect(x, y, cell - 1, cell - 1);

        // Inset square fret mark.
        const inset = cell * 0.28;
        ctx.fillStyle = lerpColor(bg, hi, t * 0.5);
        ctx.fillRect(x + inset, y + inset, cell - inset * 2, cell - inset * 2);
      }
    }
  },
};
