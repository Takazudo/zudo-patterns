import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
  {
    // Star radius as fraction of the cell — controls star/cross size balance.
    key: 'starRatio',
    label: 'Star Ratio',
    type: 'slider',
    min: 0.45,
    max: 0.85,
    step: 0.02,
    defaultValue: 0.62,
  },
  {
    // Inner-notch depth of the eight-point stars.
    key: 'notch',
    label: 'Star Notch',
    type: 'slider',
    min: 0.3,
    max: 0.75,
    step: 0.02,
    defaultValue: 0.46,
  },
  {
    // Thickness of the interstitial cross arms.
    key: 'crossWidth',
    label: 'Cross Width',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.3,
    advanced: true,
  },
];

/**
 * Star and Cross Field — the classic Islamic "star-and-cross" tessellation: filled
 * eight-pointed stars on the lattice nodes with elongated cross tiles filling the
 * gaps at the half-offset positions, two color families interlocking. STATIC.
 */
// scheme-mode: semantic — bg + star/cross colors from fg pool
export const starAndCrossField: PatternGenerator = {
  name: 'star-and-cross-field',
  displayName: 'Star and Cross Field',
  description: 'Eight-pointed stars interlocked with cross tiles in a tessellating field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const starRatio = getParam(options, paramDefs, 'starRatio');
    const notch = getParam(options, paramDefs, 'notch');
    const crossWidth = getParam(options, paramDefs, 'crossWidth');

    const cell = Math.max(width, height) / cellDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const r = cell * 0.5 * starRatio;
    const arm = cell * crossWidth;

    // Draw crosses first (at half-offset positions), then stars on top.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell;
        const cy = row * cell + oy + cell;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        const pick = Math.floor(rand() * fgColors.length);
        const crossColor = fgColors[(pick + 4) % fgColors.length];
        ctx.fillStyle = crossColor;
        // Plus-shaped cross tile.
        ctx.fillRect(cx - arm / 2, cy - cell * 0.42, arm, cell * 0.84);
        ctx.fillRect(cx - cell * 0.42, cy - arm / 2, cell * 0.84, arm);
      }
    }

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const pick = Math.floor(rand() * fgColors.length);
        const starColor = fgColors[pick];

        ctx.beginPath();
        for (let i = 0; i < 16; i++) {
          const a = (Math.PI * i) / 8 - Math.PI / 2;
          const rr = i % 2 === 0 ? r : r * notch;
          const px = cx + Math.cos(a) * rr;
          const py = cy + Math.sin(a) * rr;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = starColor;
        ctx.fill();
        ctx.strokeStyle = withAlpha(darken(starColor, 0.4), 0.5);
        ctx.lineWidth = Math.max(0.5, cell * 0.012);
        ctx.stroke();
      }
    }
  },
};
