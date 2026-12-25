import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'select',
    key: 'axis',
    label: 'Gradient Axis',
    options: [
      { value: 0, label: 'Vertical' },
      { value: 1, label: 'Horizontal' },
      { value: 2, label: 'Radial' },
    ],
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'contrast',
    label: 'Size Contrast',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
  },
  granularityParam(),
];

/**
 * Gradient Dot Haze — a regular dot field whose dot sizes fade along a chosen
 * axis (vertical, horizontal, or radial), producing a hazy density gradient.
 */
// scheme-mode: semantic — bg + graduated dot colors from fg pool
export const gradientDotHaze: PatternGenerator = {
  name: 'gradient-dot-haze',
  displayName: 'Gradient Dot Haze',
  description: 'Dot field whose dot size fades along a vertical, horizontal, or radial axis',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = getParam(options, paramDefs, 'cellCount');
    const axis = Math.round(getParam(options, paramDefs, 'axis'));
    const contrast = getParam(options, paramDefs, 'contrast');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / cellCount / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const maxR = cell / 2;
    const cxC = width / 2;
    const cyC = height / 2;
    const maxDist = Math.hypot(cxC, cyC) || 1;

    // Center dot guarantees non-empty output.
    ctx.fillStyle = fgColors[0];
    ctx.beginPath();
    ctx.arc(cxC, cyC, Math.max(1, maxR * 0.6), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const colorPick = rand();
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        let g: number;
        if (axis === 0) g = cy / height;
        else if (axis === 1) g = cx / width;
        else g = Math.hypot(cx - cxC, cy - cyC) / maxDist;
        g = Math.min(1, Math.max(0, g));

        const size = maxR * (1 - contrast * g);
        if (size < 0.4) continue;

        const idx = Math.floor(colorPick * fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[idx];
        ctx.beginPath();
        ctx.arc(cx, cy, size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
