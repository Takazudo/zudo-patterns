import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    // Sinuosity — how strongly the beast body whips back and forth.
    key: 'sinuosity',
    label: 'Sinuosity',
    type: 'slider',
    min: 0.2,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.85,
  },
  {
    key: 'bodyWidth',
    label: 'Body Width',
    type: 'slider',
    min: 1,
    max: 10,
    step: 0.5,
    defaultValue: 4,
    advanced: true,
  },
  {
    // Eye-dot size as fraction of body width (0 disables the beast-head dot).
    key: 'eyeSize',
    label: 'Eye Size',
    type: 'slider',
    min: 0,
    max: 2,
    step: 0.1,
    defaultValue: 0.9,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Urnes beast interlace — the late-Viking Urnes style of slender, ribbon-thin
 * animals whose elongated bodies loop through each other. Each grid cell hosts
 * a sinuous S-curve "beast" with a small head-eye dot; neighboring cells phase
 * their curves so the bodies appear to thread together across the field.
 */
// scheme-mode: semantic — bg + interlaced beast bodies from fg pool
export const urnesBeastInterlace: PatternGenerator = {
  name: 'urnes-beast-interlace',
  displayName: 'Urnes Beast Interlace',
  description: 'Slender Viking-style animals looping through one another',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const sinuosity = getParam(options, paramDefs, 'sinuosity');
    const bodyWidth = getParam(options, paramDefs, 'bodyWidth');
    const eyeSize = getParam(options, paramDefs, 'eyeSize');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Unconditional rand draw to pick beast color + flip direction.
        const r = rand();
        const colorIdx = (Math.abs(row * 3 + col) + Math.floor(r * fgColors.length)) % fgColors.length;
        const color = fgColors[colorIdx];
        const flip = ((row + col) & 1) === 0 ? 1 : -1;

        const amp = cell * 0.35 * sinuosity * flip;
        const x0 = x;
        const x1 = x + cell;
        const yMid = y + cell / 2;

        // Sinuous beast body: cubic bezier S-curve across the cell.
        ctx.strokeStyle = color;
        ctx.lineWidth = bodyWidth + 1.5;
        ctx.beginPath();
        ctx.moveTo(x0, yMid - amp);
        ctx.bezierCurveTo(
          x0 + cell * 0.3, yMid - amp * 1.6,
          x0 + cell * 0.7, yMid + amp * 1.6,
          x1, yMid + amp,
        );
        ctx.stroke();

        // Bright spine highlight running along the body.
        ctx.strokeStyle = withAlpha(lighten(color, 0.45), 0.5);
        ctx.lineWidth = Math.max(1, bodyWidth * 0.35);
        ctx.beginPath();
        ctx.moveTo(x0, yMid - amp);
        ctx.bezierCurveTo(
          x0 + cell * 0.3, yMid - amp * 1.6,
          x0 + cell * 0.7, yMid + amp * 1.6,
          x1, yMid + amp,
        );
        ctx.stroke();

        // Head-eye dot at the leading end of the body.
        if (eyeSize > 0) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(x0, yMid - amp, bodyWidth * 0.5 * eyeSize + 1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
