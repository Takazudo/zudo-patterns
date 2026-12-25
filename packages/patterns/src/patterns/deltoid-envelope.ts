import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineCount',
    label: 'Envelope Lines',
    min: 12,
    max: 80,
    step: 4,
    defaultValue: 36,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1,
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

// scheme-mode: minimal-2
export const deltoidEnvelope: PatternGenerator = {
  name: 'deltoid-envelope',
  displayName: 'Deltoid Envelope',
  description:
    'Three-cusped curves traced as the sweep of Simson lines or a rolling circle, packed into a tri-symmetric field of softly curved triangular wells.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineCount = Math.round(getParam(options, paramDefs, 'lineCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cellSize = (Math.min(width, height) / 4) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + cellSize / 2 + ox;
        const cy = row * cellSize + cellSize / 2 + oy;

        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) continue;

        const R = cellSize * 0.45;

        // Deltoid (tricuspid) as Simson-line envelope:
        // A line tangent to the inscribed circle of a triangle traces an envelope that
        // is a deltoid. We approximate by drawing tangent lines to a circle of radius R/3
        // at angle t, extended to meet the outer circle of radius R.
        // Simpler: draw the deltoid as a sequence of chord lines parameterised around
        // a circle. Each chord connects two points on a circle at 3t and -t (giving deltoid envelope).
        ctx.beginPath();
        for (let i = 0; i < lineCount; i++) {
          const t = (i / lineCount) * Math.PI * 2;
          // Chord from point at angle t to point at angle -2t on the same circle
          const x1 = cx + R * Math.cos(t);
          const y1 = cy + R * Math.sin(t);
          const x2 = cx + R * Math.cos(-2 * t);
          const y2 = cy + R * Math.sin(-2 * t);
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
        }
        ctx.stroke();
      }
    }
  },
};
