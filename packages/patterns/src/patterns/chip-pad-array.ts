import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'chipDivisions',
    label: 'Chip Divisions',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'pinCount',
    label: 'Pins Per Side',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'chipFill',
    label: 'Chip Fill',
    min: 0.4,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.6,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Chip Pad Array — a grid of IC chip packages, each a dark body ringed by metal
 * pins/pads on all four edges, like a board populated with quad-flat-pack chips.
 */
// scheme-mode: semantic — bg + chip-body/pin colors from fg pool
export const chipPadArray: PatternGenerator = {
  name: 'chip-pad-array',
  displayName: 'Chip Pad Array',
  description: 'Grid of IC chips with metal pins on all four edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const chipDivisions = getParam(options, paramDefs, 'chipDivisions');
    const pinCount = Math.round(getParam(options, paramDefs, 'pinCount'));
    const chipFill = getParam(options, paramDefs, 'chipFill');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / chipDivisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const body = cell * chipFill;
    const margin = (cell - body) / 2;
    const pinLen = margin * 0.7;
    const pinW = Math.max(1, (body / pinCount) * 0.45);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x0 = c * cell + ox;
        const y0 = r * cell + oy;
        const bx = x0 + margin;
        const by = y0 + margin;

        const bodyCi = Math.floor(rand() * fgColors.length);
        const pinCi = Math.floor(rand() * fgColors.length);
        const bodyColor = fgColors[bodyCi % fgColors.length];
        const pinColor = fgColors[pinCi % fgColors.length];

        if (x0 + cell < 0 || x0 > width || y0 + cell < 0 || y0 > height) continue;

        // Pins on all four edges.
        ctx.fillStyle = pinColor;
        for (let p = 0; p < pinCount; p++) {
          const off = body * ((p + 0.5) / pinCount) - pinW / 2;
          // top & bottom
          ctx.fillRect(bx + off, by - pinLen, pinW, pinLen);
          ctx.fillRect(bx + off, by + body, pinW, pinLen);
          // left & right
          ctx.fillRect(bx - pinLen, by + off, pinLen, pinW);
          ctx.fillRect(bx + body, by + off, pinLen, pinW);
        }

        // Chip body.
        ctx.fillStyle = darken(bodyColor, 0.4);
        ctx.fillRect(bx, by, body, body);
        // Pin-1 dot.
        ctx.fillStyle = pinColor;
        ctx.beginPath();
        ctx.arc(bx + body * 0.2, by + body * 0.2, Math.max(1, body * 0.06), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
