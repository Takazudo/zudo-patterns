import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
    modulationProfile: 'structural',
  },
  {
    key: 'armScale',
    label: 'Arm Scale',
    type: 'slider',
    min: 0.28,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.38,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Fractal cross (Greek-cross / Vicsek variant): a centre square plus four arm
 * squares forms a plus; each arm square spawns its own smaller cross, recursing
 * to a bounded depth. Squares are colored by recursion depth.
 */
// scheme-mode: semantic — bg + cross squares colored by recursion depth from fg pool
export const fractalCross: PatternGenerator = {
  name: 'fractal-cross',
  displayName: 'Fractal Cross',
  description: 'Plus-shaped crosses built from smaller plus shapes built from smaller ones still, each level tinted a different colour',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const userDepth = getParam(options, paramDefs, 'maxDepth');
    const armScale = getParam(options, paramDefs, 'armScale');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    // Granularity scales the base square: higher => smaller (finer) cross.
    const base = (Math.min(width, height) / granularity) * 0.28;
    const cx = width / 2;
    const cy = height / 2;

    // Bound depth so the smallest square stays >= ~1px (terminates, non-empty).
    const sizeCap = Math.floor(Math.log(Math.max(2, base)) / Math.log(1 / armScale)) + 1;
    const maxDepth = Math.max(1, Math.min(userDepth, sizeCap));

    // Draw a plus (centre + 4 arm squares) at (x,y), then recurse on each arm.
    const draw = (x: number, y: number, s: number, depth: number): void => {
      ctx.fillStyle = colors[depth % colors.length];
      // Centre square.
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
      // Four arm squares offset by one square width (form the plus).
      ctx.fillRect(x - s / 2 - s, y - s / 2, s, s);
      ctx.fillRect(x - s / 2 + s, y - s / 2, s, s);
      ctx.fillRect(x - s / 2, y - s / 2 - s, s, s);
      ctx.fillRect(x - s / 2, y - s / 2 + s, s, s);

      if (depth >= maxDepth || s < 1.5) return;

      const child = s * armScale * 2;
      const reach = s * 1.5;
      draw(x - reach, y, child, depth + 1);
      draw(x + reach, y, child, depth + 1);
      draw(x, y - reach, child, depth + 1);
      draw(x, y + reach, child, depth + 1);
    };

    draw(cx, cy, base, 0);
  },
};
