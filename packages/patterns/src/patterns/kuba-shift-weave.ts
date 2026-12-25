import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiles',
    label: 'Interlace Tiles',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * kuba-shift-weave — a Kuba-cloth interlace of L-shaped plait tiles whose
 * over/under orientation flips in a traveling diagonal phase, so the woven
 * raffia plaits appear to creep and re-knot across the cloth like a live weave.
 *
 * Motion: each tile's quarter-turn orientation = floor(phase − diag) mod 4 with
 * integer-cycle phase, so the interlace at t=0 equals that at t=4s (seamless).
 */
// scheme-mode: indexed — plait arms step through fgColors per tile
export const kubaShiftWeave: PatternGenerator = {
  name: 'kuba-shift-weave',
  displayName: 'Kuba Shift Weave',
  description: 'A Kuba-cloth interlace of L-shaped plait tiles whose over-under orientation flips in a traveling diagonal phase, the raffia plaits creeping and re-knotting across the cloth like a live weave',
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
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity scales the tile density.
    const cols = Math.max(3, Math.floor(tiles * granularity));
    const cellW = width / cols;
    const rows = Math.max(3, Math.round(height / cellW));
    const cellH = height / rows;

    // Advance the orientation index by 4 whole quarter-turns over the loop.
    const phase = (loopPhase(options.timeSec, 4, 1) / (2 * Math.PI)) * 4;

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      for (let c = 0; c < cols + 4; c++) {
        if (c >= cols) break;
        const x = c * cellW;
        const y = r * cellH;
        // Traveling diagonal orientation flip → 0..3 quarter turns.
        const orient = ((Math.floor(phase - (r + c)) % 4) + 4) % 4;
        ctx.save();
        ctx.translate(x + cellW / 2, y + cellH / 2);
        ctx.rotate((orient * Math.PI) / 2);
        ctx.translate(-cellW / 2, -cellH / 2);
        const armColor = palette[(r + c) % palette.length];
        const barColor = palette[(r + c + 3) % palette.length];
        const t = Math.min(cellW, cellH) * 0.34;
        // L-shaped plait arm (the Kuba interlace unit).
        ctx.fillStyle = armColor;
        ctx.fillRect(0, 0, cellW, t);
        ctx.fillRect(0, 0, t, cellH);
        // Crossing bar to read as over-under.
        ctx.fillStyle = barColor;
        ctx.fillRect(cellW - t, t, t, cellH - t);
        ctx.restore();
      }
    }
  },
};
