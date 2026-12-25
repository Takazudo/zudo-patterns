import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'dotRadius',
    label: 'Dot Radius',
    type: 'slider',
    min: 0.05,
    max: 0.35,
    step: 0.05,
    defaultValue: 0.15,
  },
  {
    // Plus arm half-length as a fraction of cell size — mirrors dotRadius for the plus motif.
    key: 'armLength',
    label: 'Arm Length',
    type: 'slider',
    min: 0.15,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.32,
    advanced: true,
  },
  {
    // Plus stroke width as a fraction of cell size — controls how thick the plus arms are.
    key: 'plusStrokeWidth',
    label: 'Plus Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.25,
    step: 0.05,
    defaultValue: 0.1,
    advanced: true,
  },
];

/**
 * Plus-dot — alternating plus signs and filled dots on a checker-like grid.
 * Even cells draw a plus, odd cells draw a dot, creating a varied two-motif repeat.
 */
// scheme-mode: semantic
export const plusDot: PatternGenerator = {
  name: 'plus-dot',
  displayName: 'Plus Dot',
  description: 'Alternating plus signs and dots on an offset grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const g = getParam(options, paramDefs, 'granularity');
    const dotFrac = getParam(options, paramDefs, 'dotRadius');
    const armLengthFrac = getParam(options, paramDefs, 'armLength');
    const plusStrokeWidthFrac = getParam(options, paramDefs, 'plusStrokeWidth');

    // ~12 tiles across at g=1
    const cell = (Math.max(width, height) / 12) * g;
    const armLen = cell * armLengthFrac;
    const dotR = cell * dotFrac;
    const strokeW = Math.max(1, cell * plusStrokeWidthFrac);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        const colorA = fgColors[wrapIndex(row + col, fgColors.length)];
        const colorB = fgColors[wrapIndex(row + col + 1, fgColors.length)];

        if ((row + col) % 2 === 0) {
          // Plus sign
          ctx.strokeStyle = colorA;
          ctx.lineWidth = strokeW;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(cx - armLen, cy);
          ctx.lineTo(cx + armLen, cy);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx, cy - armLen);
          ctx.lineTo(cx, cy + armLen);
          ctx.stroke();
        } else {
          // Dot
          ctx.fillStyle = colorB;
          ctx.beginPath();
          ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
