import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'petalCount',
    label: 'Petal Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: semantic
export const epicycloidBloom: PatternGenerator = {
  name: 'epicycloid-bloom',
  displayName: 'Epicycloid Bloom',
  description:
    'Petalled rosettes drawn by a small circle rolling around a larger one, the cusp count blooming with the radius ratio into nephroid and ranunculoid flowers.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const k = Math.round(getParam(options, paramDefs, 'petalCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cellSize = (Math.min(width, height) / 3.5) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const steps = 400;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + cellSize / 2 + ox;
        const cy = row * cellSize + cellSize / 2 + oy;

        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) continue;

        // Epicycloid: R = outer radius, r = rolling radius = R/k
        // x = (R+r)*cos(t) - r*cos((R+r)/r * t)
        // y = (R+r)*sin(t) - r*sin((R+r)/r * t)
        const R = cellSize * 0.35;
        const r = R / k;
        const Rpr = R + r; // R + r
        const ratio = Rpr / r;

        const colorIdx = Math.abs(row * (cols + 4) + col) % fgColors.length;
        ctx.strokeStyle = fgColors[colorIdx];

        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps) * Math.PI * 2 * k;
          const x = cx + Rpr * Math.cos(t) - r * Math.cos(ratio * t);
          const y = cy + Rpr * Math.sin(t) - r * Math.sin(ratio * t);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
