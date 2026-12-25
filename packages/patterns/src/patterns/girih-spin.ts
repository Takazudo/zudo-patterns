import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'points',
    label: 'Star Points',
    min: 6,
    max: 12,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * girih-spin — a grid of girih star-and-polygon tiles where every star rosette
 * rotates in unison about its own cell center, an integer number of turns per loop.
 *
 * Motion: each star's angular offset = loopPhase, so the whole tessellation
 * appears to spin while the tiling stays locked, returning to frame 0 at t=4s.
 */
// scheme-mode: indexed — alternating stars/polygons pull successive fgColors
export const girihSpin: PatternGenerator = {
  name: 'girih-spin',
  displayName: 'Girih Spin',
  description: 'A locked girih tessellation whose star rosettes all rotate in unison about their cell centers, spinning the strap geometry in place',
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
    const points = Math.round(getParam(options, paramDefs, 'points'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const cell = Math.max(16, (Math.min(width, height) / 4) / granularity);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const r = cell * 0.42;
    const n = palette.length;
    const pick = (i: number): string => palette[((i % n) + n) % n];

    ctx.lineWidth = Math.max(1, cell * 0.05);
    ctx.lineJoin = 'round';

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        const color = pick(gx + gy * cols);
        const inner = pick(gx + gy * cols + 1);

        ctx.strokeStyle = color;
        ctx.fillStyle = inner;
        ctx.beginPath();
        for (let p = 0; p <= points * 2; p++) {
          const a = phase + (p / (points * 2)) * Math.PI * 2;
          // one lengthened "key" spike (the girih tile's registration tab) breaks
          // the star's rotational symmetry, so any partial turn is visibly distinct.
          const key = p === 0 ? 1.35 : 1;
          const rad = (p % 2 === 0 ? r : r * 0.45) * key;
          const x = cx + Math.cos(a) * rad;
          const y = cy + Math.sin(a) * rad;
          if (p === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
  },
};
