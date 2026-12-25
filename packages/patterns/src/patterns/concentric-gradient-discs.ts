import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'discDivisions',
    label: 'Disc Divisions',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Gradient Bands',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'fillRatio',
    label: 'Disc Fill Ratio',
    min: 0.4,
    max: 1,
    step: 0.05,
    defaultValue: 0.92,
  },
  granularityParam(),
];

/**
 * Concentric Gradient Discs — packed grid of filled circles, each disc
 * built from concentric solid bands that blend between two palette colors.
 *
 * The nested bands fake a radial gradient inside every disc, reading as a
 * field of glossy domed coins — distinct from stroked ring outlines or
 * flat-filled scattered discs.
 */
// scheme-mode: semantic — bg + two-color blended disc bands from fg pool
export const concentricGradientDiscs: PatternGenerator = {
  name: 'concentric-gradient-discs',
  displayName: 'Concentric Gradient Discs',
  description:
    'Packed grid of filled circles, each disc made of concentric color-blended bands that fake a radial gradient for a domed-coin look',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const discDivisions = getParam(options, paramDefs, 'discDivisions');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / discDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // PRNG consumed unconditionally before any offscreen skip.
        const outerPick = Math.floor(rand() * fgColors.length);
        const innerPick = Math.floor(rand() * fgColors.length);

        if (
          cx < -cell ||
          cx > width + cell ||
          cy < -cell ||
          cy > height + cell
        )
          continue;

        const outer = fgColors[outerPick % fgColors.length];
        const inner = fgColors[(innerPick + 1) % fgColors.length];
        const maxR = (cell / 2) * fillRatio;
        if (maxR < 0.5) continue;

        // Draw bands outermost-first (painter's order) so inner bands sit on top.
        for (let b = 0; b < bandCount; b++) {
          const t = b / (bandCount - 1);
          const radius = maxR * (1 - t);
          if (radius < 0.3) continue;

          ctx.fillStyle = lerpColor(outer, inner, t);
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
