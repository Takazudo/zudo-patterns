import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiles',
    label: 'Inlay Tiles',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Disc Rings',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'cycleCount',
    label: 'Hue Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * porphyry-cycle — an opus-sectile grid of porphyry roundels set in square
 * marble fields, where the inlay colours advance smoothly around the palette
 * over the loop, so the whole mosaic appears to slowly recolour itself. The hue
 * index returns to its start at t=4s (seamless colour wheel, no geometry motion).
 */
// scheme-mode: indexed — tile colours sampled from fgColors at a time-shifted offset
export const porphyryCycle: PatternGenerator = {
  name: 'porphyry-cycle',
  displayName: 'Porphyry Cycle',
  description:
    'An opus-sectile mosaic of porphyry roundels in marble squares whose inlay colours rotate around the palette, slowly recolouring the whole stone field.',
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
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const cycleCount = Math.round(getParam(options, paramDefs, 'cycleCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, cycleCount);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const n = palette.length;

    const cols = Math.max(2, Math.round(tiles * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 4;

    // Continuous palette offset that completes whole turns over the loop.
    const hueOffset = (phase / (Math.PI * 2)) * n;

    const sample = (idx: number): string => {
      const u = (idx + hueOffset) % n;
      const lo = Math.floor(u) % n;
      const frac = u - Math.floor(u);
      return lerpColor(palette[lo], palette[(lo + 1) % n], frac);
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const x = c * cell;
        const y = r * cell;
        if (x > width || y > height) continue;
        // Marble field square.
        ctx.fillStyle = sample(c + r);
        ctx.fillRect(x, y, cell - 1, cell - 1);
        const cx = x + cell / 2;
        const cy = y + cell / 2;
        for (let ring = 0; ring < ringCount + 4; ring++) {
          if (ring >= ringCount) break;
          const rad = (cell / 2) * (1 - ring / (ringCount + 0.4)) * 0.85;
          ctx.fillStyle = sample(c + r + ring + 1);
          ctx.beginPath();
          ctx.arc(cx, cy, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
