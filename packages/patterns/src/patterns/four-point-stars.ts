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
    min: 0.2,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.38,
  },
  {
    key: 'waist',
    label: 'Arm Sharpness',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    key: 'rotation',
    label: 'Rotation',
    type: 'slider',
    min: 0,
    max: 90,
    step: 1,
    defaultValue: 0,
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
 * Trace a 4-point sparkle star centred at (cx, cy). Four long points along the
 * axes with a deeply concave waist between them — the classic "sparkle" /
 * twinkle glyph. `outer` is the point reach, `waist` the inner-corner radius.
 */
function sparklePath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outer: number,
  waistRatio: number,
  rotation: number,
): void {
  const waist = outer * waistRatio;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? outer : waist;
    const a = rotation + (i * Math.PI) / 4;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

// scheme-mode: semantic — bg + sparkle fills from fg pool
export const fourPointStars: PatternGenerator = {
  name: 'four-point-stars',
  displayName: 'Four-Point Stars',
  description: 'Grid of 4-point sparkle stars with concave waists',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const starSize = getParam(options, paramDefs, 'starSize');
    const waistRatio = getParam(options, paramDefs, 'waist');
    const rotationDeg = getParam(options, paramDefs, 'rotation');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = (Math.min(width, height) / 6) * granularity;
    const radius = cell * starSize;
    const rotationRad = (rotationDeg * Math.PI) / 180;

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // Per-row brick offset (cell/2) is added on top of the centered base origin.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      const offset = r % 2 === 0 ? 0 : cell / 2;
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2 + offset + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -radius || cx > width + radius || cy < -radius || cy > height + radius) continue;
        ctx.fillStyle = fgColors[(r + c + colorOffset + fgColors.length * 2) % fgColors.length];
        sparklePath(ctx, cx, cy, radius, waistRatio, rotationRad);
        ctx.fill();
      }
    }
  },
};
