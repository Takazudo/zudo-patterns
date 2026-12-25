import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    // Radius of the inner flower relative to the hexagon — controls bloom size.
    key: 'flowerSize',
    label: 'Flower Size',
    type: 'slider',
    min: 0.2,
    max: 0.55,
    step: 0.05,
    defaultValue: 0.38,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Kikko-hanabishi (tortoise-flower) — a hexagonal tortoise-shell (kikko) grid
 * with a small six-petal flower nested inside each hexagon. Hexagons tessellate
 * edge-to-edge; the flower is six arcs around the hex center. Stroke-only.
 */
// scheme-mode: semantic — bg fill + hex grid + inner flower strokes cycled from fg pool
export const tortoiseFlower: PatternGenerator = {
  name: 'tortoise-flower',
  displayName: 'Tortoise Flower',
  description: 'Hexagonal tortoise-shell grid with a small flower inside each hexagon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const flowerSize = getParam(options, paramDefs, 'flowerSize');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const r = (Math.max(width, height) / 9) / granularity; // hex circumradius
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, r * 0.04);

    ctx.lineWidth = lw;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Pointy-top hex lattice spacing.
    const colW = r * 1.5;
    const rowH = r * Math.sqrt(3);

    // Anchor the flat-top hex lattice about the canvas CENTER — see pattern-spec
    // §"Granularity Root Point". X-pitch (colW) ≠ Y-pitch (rowH) → per-axis call. The
    // per-column half-row interlace offset is preserved on top of the centered origin
    // (never doubled). At granularity=1 the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, colW);
    const { oy } = centeredGridOrigin(width, height, rowH);

    const cols = Math.ceil(width / colW) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    const hexVert = (cx: number, cy: number, k: number): [number, number] => {
      const a = (Math.PI / 3) * k - Math.PI / 2;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    };

    const petalR = r * flowerSize;

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * colW + ox;
        const cy = row * rowH + (col % 2 === 0 ? 0 : rowH / 2) + oy;

        if (cx + r < 0 || cx - r > width || cy + r < 0 || cy - r > height) {
          idx++;
          continue;
        }

        // Tortoise-shell hexagon outline.
        ctx.strokeStyle = fgColors[wrapIndex(idx + colorOffset, fgColors.length)];
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const [vx, vy] = hexVert(cx, cy, k);
          if (k === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.stroke();

        // Six-petal flower: petal centers arranged around the hex center.
        ctx.strokeStyle = fgColors[wrapIndex(idx + 1 + colorOffset, fgColors.length)];
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 3) * k - Math.PI / 2;
          const px = cx + Math.cos(a) * petalR;
          const py = cy + Math.sin(a) * petalR;
          ctx.beginPath();
          ctx.arc(px, py, petalR * 0.7, 0, Math.PI * 2);
          ctx.stroke();
        }

        idx++;
      }
    }
  },
};
