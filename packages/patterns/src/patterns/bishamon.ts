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
    // Hexagon radius relative to grid spacing — controls how snugly the
    // three-hexagon cloverleaf packs.
    key: 'hexFill',
    label: 'Hex Fill',
    type: 'slider',
    min: 0.7,
    max: 1.05,
    step: 0.05,
    defaultValue: 0.92,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Bishamon-kikko — linked-hexagon armor motif. Pointy-top hexagons tessellate
 * and, in clusters of three sharing a vertex, read as the interlocked cloverleaf
 * of the bishamon-kikko (named for Bishamonten's armor). Stroke-only hexagons,
 * cycled colors per cell to bring out the three-hex grouping.
 */
// scheme-mode: semantic — bg fill + linked hexagon strokes cycled from fg pool
export const bishamon: PatternGenerator = {
  name: 'bishamon',
  displayName: 'Bishamon Kikko',
  description: 'Hexagons grouped into three-leaf cloverleaf clusters that link edge to edge, a traditional Japanese armour motif tiling seamlessly across the surface.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const hexFill = getParam(options, paramDefs, 'hexFill');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseCell = (Math.max(width, height) / 9) / granularity;
    const r = baseCell * hexFill; // hex circumradius
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, r * 0.04);

    ctx.lineWidth = lw;
    ctx.lineJoin = 'round';

    // Pointy-top hex lattice spacing (matches asanoha layout).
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

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * colW + ox;
        const cy = row * rowH + (col % 2 === 0 ? 0 : rowH / 2) + oy;

        if (cx + r < 0 || cx - r > width || cy + r < 0 || cy - r > height) {
          idx++;
          continue;
        }

        // Hex outline. The three-hex cloverleaf read emerges from coloring each
        // cell by (col+row) mod 3 so triads share a hue grouping.
        const triad = wrapIndex(col + 2 * row, 3);
        ctx.strokeStyle = fgColors[wrapIndex(idx + triad + colorOffset, fgColors.length)];
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const [vx, vy] = hexVert(cx, cy, k);
          if (k === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.stroke();

        // Inner short spokes from center toward three alternating vertices —
        // the armor-plate detail that links the cloverleaf triads.
        ctx.strokeStyle = fgColors[wrapIndex(idx + triad + 1 + colorOffset, fgColors.length)];
        for (let k = 0; k < 6; k += 2) {
          const [vx, vy] = hexVert(cx, cy, k);
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + (vx - cx) * 0.5, cy + (vy - cy) * 0.5);
          ctx.stroke();
        }

        idx++;
      }
    }
  },
};
