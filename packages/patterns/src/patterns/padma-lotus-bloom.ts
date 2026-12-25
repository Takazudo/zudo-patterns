import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

/**
 * padma-lotus-bloom — a grid of *padma* (sacred lotus) blossoms that open and
 * close in a breathing cycle, petals unfurling outward then folding back, the
 * way the lotus is shown blooming in Indian and Buddhist iconography.
 *
 * Motion: each blossom's petal spread scales with `0.5+0.5·sin(phase+offset)`
 * (single-cycle), so flowers bloom and close once per 4s loop — seamless.
 */
// scheme-mode: indexed — petals from fgColors, bloom tip lerped toward accent
export const padmaLotusBloom: PatternGenerator = {
  name: 'padma-lotus-bloom',
  displayName: 'Padma Lotus Bloom',
  description: 'A grid of sacred padma lotus blossoms that breathe open and closed, petals unfurling outward then folding back in a slow bloom cycle',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const baseCell = Math.min(width, height) / 2.6;
    const cell = Math.max(20, baseCell / granularity);
    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;
    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = (c + 0.5) * cell;
        const cy = (r + 0.5) * cell;
        const maxR = cell * 0.46;
        // Bloom factor: 0 = closed bud, 1 = fully open.
        const bloom = 0.5 + 0.5 * Math.sin(phase + (r + c) * 0.6);
        const petalCol = palette[(r * cols + c) % palette.length];
        const accent = palette[(r * cols + c + 1) % palette.length];

        // Petals splay outward as bloom increases.
        for (let k = 0; k < petals; k++) {
          const a = (k / petals) * Math.PI * 2;
          const reach = maxR * (0.35 + 0.65 * bloom);
          const tipX = cx + Math.cos(a) * reach;
          const tipY = cy + Math.sin(a) * reach;
          const widthFac = maxR * 0.32 * (0.5 + 0.5 * bloom);
          const perpX = Math.cos(a + Math.PI / 2) * widthFac;
          const perpY = Math.sin(a + Math.PI / 2) * widthFac;
          ctx.fillStyle = lerpColor(lerpColor(petalCol, bg, 0.15), accent, bloom * 0.5);
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.quadraticCurveTo(cx + perpX, cy + perpY, tipX, tipY);
          ctx.quadraticCurveTo(cx - perpX, cy - perpY, cx, cy);
          ctx.closePath();
          ctx.fill();
        }
        // Pericarp center.
        ctx.fillStyle = lerpColor(accent, '#ffffff', 0.2 * bloom);
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.18, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
