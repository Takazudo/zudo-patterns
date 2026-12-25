import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'leafLength',
    label: 'Leaf Length',
    type: 'slider',
    min: 0.2,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    key: 'leafWidth',
    label: 'Leaf Width',
    type: 'slider',
    min: 0.05,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    key: 'jitter',
    label: 'Rotation Jitter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.3,
    advanced: true,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Fill a simple leaf (pointed almond / vesica) centred at (cx, cy), with its
 * long axis rotated by `rotation`. `len` is the half-length (tip to centre),
 * `wide` the half-width. Two symmetric quadratic curves meet at the two tips.
 */
function leafPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  len: number,
  wide: number,
  rotation: number,
): void {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  // local-space point -> world
  const tx = (lx: number, ly: number): [number, number] => [
    cx + lx * cos - ly * sin,
    cy + lx * sin + ly * cos,
  ];
  const [t0x, t0y] = tx(-len, 0); // base tip
  const [t1x, t1y] = tx(len, 0); // apex tip
  const [c0x, c0y] = tx(0, -wide); // upper control
  const [c1x, c1y] = tx(0, wide); // lower control
  ctx.beginPath();
  ctx.moveTo(t0x, t0y);
  ctx.quadraticCurveTo(c0x, c0y, t1x, t1y);
  ctx.quadraticCurveTo(c1x, c1y, t0x, t0y);
  ctx.closePath();
}

// scheme-mode: semantic — bg + leaf fills from fg pool
export const leavesSimple: PatternGenerator = {
  name: 'leaves-simple',
  displayName: 'Leaves Simple',
  description: 'Grid of simple pointed leaf motifs with alternating tilt',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const leafLengthRatio = getParam(options, paramDefs, 'leafLength');
    const leafWidthRatio = getParam(options, paramDefs, 'leafWidth');
    const jitterAmp = getParam(options, paramDefs, 'jitter');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.min(width, height) / 6) * granularity;
    const len = cell * leafLengthRatio;
    const wide = cell * leafWidthRatio;

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2 + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -len || cx > width + len || cy < -len || cy > height + len) continue;
        // alternate tilt in a checker so the foliage reads as gently varied
        const rot = ((r + c) % 2 === 0 ? Math.PI / 4 : -Math.PI / 4) + (rand() - 0.5) * jitterAmp;
        ctx.fillStyle = fgColors[(r + c + colorOffset + fgColors.length * 2) % fgColors.length];
        leafPath(ctx, cx, cy, len, wide, rot);
        ctx.fill();
      }
    }
  },
};
