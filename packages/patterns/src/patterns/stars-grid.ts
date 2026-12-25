import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'starSize',
    label: 'Star Size',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.34,
  },
  {
    key: 'pointiness',
    label: 'Pointiness',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.01,
    // golden-ratio waist (0.382) keeps the 5-point silhouette sharp by default
    defaultValue: 0.382,
  },
  {
    key: 'rotation',
    label: 'Rotation',
    type: 'slider',
    min: 0,
    max: 360,
    step: 1,
    defaultValue: 0,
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

/** Trace a crisp 5-point star centred at (cx, cy) with the given outer radius. */
function starPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outer: number,
  innerRatio: number,
  rotation: number,
): void {
  const inner = outer * innerRatio;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = rotation - Math.PI / 2 + (i * Math.PI) / 5;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

// scheme-mode: semantic — bg + star fills from fg pool
export const starsGrid: PatternGenerator = {
  name: 'stars-grid',
  displayName: 'Stars Grid',
  description: 'Evenly spaced 5-point stars in a clean repeating grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const starSizeRatio = getParam(options, paramDefs, 'starSize');
    const pointiness = getParam(options, paramDefs, 'pointiness');
    const rotationDeg = getParam(options, paramDefs, 'rotation');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.min(width, height) / 6) * granularity;
    const radius = cell * starSizeRatio;
    const rotationRad = (rotationDeg * Math.PI) / 180;

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2 + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -radius || cx > width + radius || cy < -radius || cy > height + radius) continue;
        ctx.fillStyle = fgColors[(r + c + colorOffset + fgColors.length * 2) % fgColors.length];
        starPath(ctx, cx, cy, radius, pointiness, rotationRad);
        ctx.fill();
      }
    }
  },
};
