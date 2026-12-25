import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Fold Depth',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 12,
    modulationProfile: 'structural',
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Heighway twindragon: two Heighway dragon curves sharing a start point but
 * unfolded in opposite directions. The two halves interlock to tile the plane
 * with no gaps, giving a single space-filling boundary. Drawn from the L-system
 * turn sequence (the dragon's regular-paperfolding binary) so depth controls how
 * crinkled each half becomes.
 */
// scheme-mode: semantic — bg + two dragon halves drawn from the shuffled fg pool
export const heighwayTwindragon: PatternGenerator = {
  name: 'heighway-twindragon',
  displayName: 'Heighway Twindragon',
  description: 'Two interlocking Heighway dragon curves unfolded back-to-back, weaving a single jagged paper-fold boundary that tiles the plane edge to edge',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Bound segment count (2^depth) against canvas area so 64x64 terminates fast
    // and never bails to a blank canvas.
    const budget = Math.floor(Math.log2(Math.max(8, width * height)));
    const depth = Math.max(3, Math.min(maxDepth, budget));

    // Build the regular paperfolding turn sequence: at each unfold a fixed turn
    // is inserted between recursively reflected copies. true = left, false = right.
    let turns: boolean[] = [];
    for (let i = 0; i < depth; i++) {
      const reflected: boolean[] = [];
      for (let j = turns.length - 1; j >= 0; j--) reflected.push(!turns[j]);
      turns = [...turns, true, ...reflected];
    }

    // Step length shrinks with granularity (higher = finer, more steps visible).
    const steps = turns.length + 1;
    const span = Math.min(width, height) * 0.62 * granularity;
    const step = Math.max(0.6, span / Math.sqrt(steps));

    const cx = width / 2;
    const cy = height / 2;

    const drawHalf = (startDir: number, color: string): void => {
      ctx.strokeStyle = lighten(color, 0.05);
      ctx.lineWidth = lineWidth;
      let x = cx;
      let y = cy;
      let dir = startDir;
      ctx.beginPath();
      ctx.moveTo(x, y);
      x += Math.cos(dir) * step;
      y += Math.sin(dir) * step;
      ctx.lineTo(x, y);
      for (const left of turns) {
        dir += left ? -Math.PI / 2 : Math.PI / 2;
        x += Math.cos(dir) * step;
        y += Math.sin(dir) * step;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    // Two halves: second is the first rotated 180° so they meet back-to-back.
    drawHalf(0, colors[0 % colors.length]);
    drawHalf(Math.PI, colors[1 % colors.length]);
  },
};
