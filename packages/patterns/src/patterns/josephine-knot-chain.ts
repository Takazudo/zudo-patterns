import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'knotSize',
    label: 'Knot Size',
    min: 40,
    max: 180,
    step: 2,
    defaultValue: 80,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * Josephine knot chain — vertical chains of the Josephine (double carrick)
 * decorative knot: two interlaced loops repeated down each column to form a
 * macramé/sailor's knot chain. Loops are drawn then crossing arcs are
 * redrawn on top to fake the over-under interlace of each knot.
 */
// scheme-mode: semantic — bg + cord colors from fg pool
export const josephineKnotChain: PatternGenerator = {
  name: 'josephine-knot-chain',
  displayName: 'Josephine Knot Chain',
  description: 'Vertical chains of interlaced Josephine decorative knots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const knotSize = getParam(options, paramDefs, 'knotSize') / granularity;
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const cols = Math.ceil(width / knotSize) + 4;
    const rows = Math.ceil(height / knotSize) + 4;
    const r = knotSize * 0.32;
    const off = r * 0.55;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';

    for (let col = -2; col < cols; col++) {
      const cx = col * knotSize + knotSize / 2;
      const colorBase = Math.floor(rand() * fgColors.length);
      if (cx < -knotSize || cx > width + knotSize) continue;

      const loopA = fgColors[colorBase % fgColors.length];
      const loopB = fgColors[(colorBase + 1) % fgColors.length];

      for (let row = -2; row < rows; row++) {
        const cy = row * knotSize + knotSize / 2;
        if (cy < -knotSize || cy > height + knotSize) continue;

        // Two interlaced loops offset left/right (the Josephine knot core).
        ctx.strokeStyle = loopA;
        ctx.beginPath();
        ctx.arc(cx - off, cy, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = loopB;
        ctx.beginPath();
        ctx.arc(cx + off, cy, r, 0, Math.PI * 2);
        ctx.stroke();

        // Redraw the crossing arcs on top to fake the over-under interlace.
        ctx.strokeStyle = loopA;
        ctx.beginPath();
        ctx.arc(cx - off, cy, r, -Math.PI / 3, Math.PI / 3);
        ctx.stroke();
        ctx.strokeStyle = loopB;
        ctx.beginPath();
        ctx.arc(cx + off, cy, r, Math.PI * 2 / 3, Math.PI * 4 / 3);
        ctx.stroke();
      }
    }
  },
};
