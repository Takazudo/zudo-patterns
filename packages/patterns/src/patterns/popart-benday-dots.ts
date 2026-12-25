import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotDivisions',
    label: 'Dot Divisions',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'dotScale',
    label: 'Dot Scale',
    min: 0.3,
    max: 1.1,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'gradientBias',
    label: 'Gradient Bias',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Pop-art Ben-Day dots — a Lichtenstein-style halftone field of evenly spaced
 * dots whose size ramps across a diagonal gradient, on a single bold color over
 * the background. The dot row is offset every other line like print screens.
 */
// scheme-mode: minimal-2 — bg + one dot color from fg pool
export const popartBendayDots: PatternGenerator = {
  name: 'popart-benday-dots',
  displayName: 'Pop-Art Ben-Day Dots',
  description: 'Lichtenstein halftone dots ramping across a diagonal gradient',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const dotDivisions = getParam(options, paramDefs, 'dotDivisions');
    const dotScale = getParam(options, paramDefs, 'dotScale');
    const gradientBias = getParam(options, paramDefs, 'gradientBias');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / dotDivisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const dotColor = fgColors[Math.floor(rand() * fgColors.length)];
    // gradient direction angle from the seed-randomized bias
    const dirAngle = gradientBias * Math.PI * 2;
    const dx = Math.cos(dirAngle);
    const dy = Math.sin(dirAngle);
    const diag = Math.abs(dx) * width + Math.abs(dy) * height || 1;

    ctx.fillStyle = dotColor;
    for (let row = -2; row < rows; row++) {
      const stagger = (row & 1) ? cell / 2 : 0;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + stagger + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        // proportion along gradient direction -> dot radius
        const t = (cx * dx + cy * dy) / diag;
        const ramp = 0.15 + 0.85 * Math.min(1, Math.max(0, t + 0.5));
        const r = (cell / 2) * dotScale * ramp;
        if (r < 0.3) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
