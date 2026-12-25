import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'motifComplexity',
    label: 'Motif Complexity',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
];

/**
 * Damask Reversible Weave — satin warp-face and weft-face areas reversed.
 * A foliate motif emerges from the contrast of warp-float vs weft-float directions.
 */
// scheme-mode: minimal-2
export const damaskWeave: PatternGenerator = {
  name: 'damask-weave',
  displayName: 'Damask Reversible Weave',
  description: 'A figured damask where satin warp-face and weft-face areas reverse to paint a foliate motif purely through the contrast of light-catching float directions.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const motifComplexity = Math.round(getParam(options, paramDefs, 'motifComplexity'));

    const threadSize = Math.max(2, Math.round((Math.min(width, height) / 30) / granularity));
    // Motif cell size: a larger repeat to show the foliate figure
    const motifSize = threadSize * (4 + motifComplexity * 3);

    const fg = fgColors[0];
    // Warp-face floats appear lighter (reflect more light), weft-face appear darker
    const fgWarp = lighten(fg, 0.18);
    const fgWeft = darken(fg, 0.88);

    const cols = Math.ceil(width / threadSize) + 4;
    const rows = Math.ceil(height / threadSize) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * threadSize;
        const y = row * threadSize;

        if (x > width + threadSize || y > height + threadSize) continue;

        // Determine if this thread position is in the motif region (figure) or background
        // Use a radial foliate motif: leaf lobes at cardinal + diagonal points
        const mx = ((x % motifSize) + motifSize) % motifSize;
        const my = ((y % motifSize) + motifSize) % motifSize;
        const normX = (mx / motifSize) * 2 - 1;  // -1..1
        const normY = (my / motifSize) * 2 - 1;  // -1..1

        // Foliate motif: petal shape using sum of cosines
        // This creates a 4-lobe flower/leaf shape
        const r = Math.sqrt(normX * normX + normY * normY);
        const theta = Math.atan2(normY, normX);
        // Petal envelope: r < petals function
        const petalR = 0.5 + 0.3 * Math.cos(theta * motifComplexity * 2) + 0.1 * Math.cos(theta * motifComplexity * 4);
        const inMotif = r < petalR * 0.7;

        // Warp-face in motif figure, weft-face in background
        ctx.fillStyle = inMotif ? fgWarp : fgWeft;
        ctx.fillRect(x, y, threadSize, threadSize);
      }
    }

    // Thin grid lines to suggest thread weave structure
    ctx.strokeStyle = bg;
    ctx.lineWidth = 0.5;
    ctx.globalAlpha = 0.15;
    for (let row = -2; row < rows; row++) {
      const y = row * threadSize;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    for (let col = -2; col < cols; col++) {
      const x = col * threadSize;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  },
};
