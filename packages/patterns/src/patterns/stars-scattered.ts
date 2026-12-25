import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'starSize',
    label: 'Star Size',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.26,
  },
  {
    key: 'jitter',
    label: 'Scatter Jitter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.7,
  },
  {
    key: 'sizeVariation',
    label: 'Size Variation',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.01,
    // 0.9 encodes the original 0.6..1.5 range: scale = 0.6 + rand() * 0.9
    defaultValue: 0.9,
    advanced: true,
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
export const starsScattered: PatternGenerator = {
  name: 'stars-scattered',
  displayName: 'Stars Scattered',
  description: 'Loosely scattered 5-point stars with varied sizes and rotations',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const starSizeRatio = getParam(options, paramDefs, 'starSize');
    const jitterStrength = getParam(options, paramDefs, 'jitter');
    const sizeVariationRange = getParam(options, paramDefs, 'sizeVariation');
    const pointiness = getParam(options, paramDefs, 'pointiness');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // Jittered grid: place one star per cell, offset within the cell so the
    // overall look is scattered while coverage stays even (no clumps/gaps).
    const cell = (Math.min(width, height) / 7) * granularity;
    const base = cell * starSizeRatio;
    // Scale floor is fixed at 0.6 so stars never vanish; sizeVariation controls
    // the ceiling: default 0.9 gives scale in [0.6, 1.5] — the original range.
    const scaleFloor = 0.6;

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const jx = (rand() - 0.5) * cell * jitterStrength;
        const jy = (rand() - 0.5) * cell * jitterStrength;
        const scale = scaleFloor + rand() * sizeVariationRange;
        const rot = rand() * Math.PI * 2;
        const radius = base * scale;
        const cx = c * cell + cell / 2 + jx;
        const cy = r * cell + cell / 2 + jy;
        if (cx < -radius || cx > width + radius || cy < -radius || cy > height + radius) continue;
        ctx.fillStyle = fgColors[(r + c + colorOffset + fgColors.length * 2) % fgColors.length];
        starPath(ctx, cx, cy, radius, pointiness, rot);
        ctx.fill();
      }
    }
  },
};
