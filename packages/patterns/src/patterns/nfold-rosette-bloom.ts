import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fold',
    label: 'Fold Symmetry',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'bloomCycles',
    label: 'Bloom Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * nfold-rosette-bloom — an n-fold polygons-in-contact rosette whose rays grow
 * outward from a tight bud to full extension and retract, blooming like an
 * unfolding star medallion while its symmetry stays fixed.
 *
 * Motion: ray length = bud + amplitude·(1 − cos(phase))/2, so the rosette opens
 * from the still bud at t=0 and returns to it at t=4s.
 */
// scheme-mode: indexed — successive ray tiers step through fgColors
export const nfoldRosetteBloom: PatternGenerator = {
  name: 'nfold-rosette-bloom',
  displayName: 'N-Fold Rosette Bloom',
  description: 'An n-fold polygons-in-contact rosette whose rays unfold outward from a tight bud to full extension and draw back, blooming like a star medallion',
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
    const fold = Math.round(getParam(options, paramDefs, 'fold'));
    const bloomCycles = Math.round(getParam(options, paramDefs, 'bloomCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, bloomCycles);
    const open = (1 - Math.cos(phase)) / 2; // 0..1, 0 at t=0
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Tile rosettes across the canvas; granularity controls how many fit.
    const cell = Math.max(24, (Math.min(width, height) / 1.5) / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const tiers = Math.max(3, Math.floor(4 * granularity));
    const n = palette.length;
    const pick = (i: number): string => palette[((i % n) + n) % n];

    ctx.lineJoin = 'round';

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const cx = gx * cell + cell / 2;
        const cy = gy * cell + cell / 2;
        const maxR = cell * 0.48;

        for (let tier = tiers; tier >= 1; tier--) {
          const bud = maxR * 0.22 * (tier / tiers);
          const reach = maxR * (tier / tiers);
          const rayLen = bud + (reach - bud) * open;
          ctx.fillStyle = pick(gx + gy + tier);
          ctx.beginPath();
          for (let p = 0; p <= fold * 2; p++) {
            const a = (p / (fold * 2)) * Math.PI * 2 - Math.PI / 2;
            const rad = p % 2 === 0 ? rayLen : bud;
            const x = cx + Math.cos(a) * rad;
            const y = cy + Math.sin(a) * rad;
            if (p === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
