import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 22,
    max: 120,
    step: 1,
    defaultValue: 54,
  },
  {
    // Chiral twist applied to the ring of triangles around each hexagon.
    type: 'slider',
    key: 'snubTwist',
    label: 'Snub Twist',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Edge Width',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Snub trihexagonal weave (3.3.3.3.6) — the chiral snub hexagonal tiling:
 * hexagons surrounded by rings of triangles given a handed twist, producing a
 * woven, rotational mosaic. Hexagons and their triangle rings are palette-colored.
 */
// scheme-mode: semantic
export const snubTrihexagonalWeave: PatternGenerator = {
  name: 'snub-trihexagonal-weave',
  displayName: 'Snub Trihexagonal Weave',
  description: 'Chiral snub hexagonal tiling — hexagons in twisted triangle rings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const snubTwist = getParam(options, paramDefs, 'snubTwist');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const hexR = cellSize * 0.4;
    const hw = cellSize;
    const vStep = cellSize * 0.92;
    const cols = Math.ceil(width / hw) + 4;
    const rows = Math.ceil(height / vStep) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * hw + (row % 2) * hw * 0.5;
        const cy = row * vStep;
        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) {
          rand();
          continue;
        }
        const pick = Math.floor(rand() * fgColors.length);
        // Central hexagon.
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i + snubTwist;
          const x = cx + hexR * Math.cos(a);
          const y = cy + hexR * Math.sin(a);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = fgColors[(pick + colorOffset) % fgColors.length];
        ctx.fill();
        if (lineWidth > 0) {
          ctx.strokeStyle = fgColors[(pick + colorOffset + 5) % fgColors.length];
          ctx.stroke();
        }
        // Ring of triangles, twisted (snub).
        const ringR = hexR * 1.85;
        for (let i = 0; i < 6; i++) {
          const a0 = (Math.PI / 3) * i + snubTwist;
          const a1 = (Math.PI / 3) * (i + 1) + snubTwist;
          const hx0 = cx + hexR * Math.cos(a0);
          const hy0 = cy + hexR * Math.sin(a0);
          const hx1 = cx + hexR * Math.cos(a1);
          const hy1 = cy + hexR * Math.sin(a1);
          const am = (a0 + a1) / 2 + snubTwist;
          const ox = cx + ringR * Math.cos(am);
          const oy = cy + ringR * Math.sin(am);
          ctx.beginPath();
          ctx.moveTo(hx0, hy0);
          ctx.lineTo(hx1, hy1);
          ctx.lineTo(ox, oy);
          ctx.closePath();
          ctx.fillStyle = fgColors[(pick + colorOffset + i + 1) % fgColors.length];
          ctx.fill();
          if (lineWidth > 0) ctx.stroke();
        }
      }
    }
  },
};
