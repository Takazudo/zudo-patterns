import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 6, max: 24, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'padRatio', label: 'Pad Size', min: 0.15, max: 0.45, step: 0.01, defaultValue: 0.3 },
  { type: 'slider', key: 'traceDensity', label: 'Trace Density', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5 },
  granularityParam(),
];

/**
 * PCB pads — a regular grid of soldered copper pads (disc + drilled via hole),
 * connected by short orthogonal traces between adjacent pads. Granularity sizes
 * the grid cell. Trace presence is decided per edge by a seeded draw.
 */
// scheme-mode: semantic — bg as substrate; pads/traces from fg copper pool
export const pcbPads: PatternGenerator = {
  name: 'pcb-pads',
  displayName: 'PCB Pads',
  description: 'Circuit-board pads with vias and connecting traces on a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.max(4, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const padRatio = getParam(options, paramDefs, 'padRatio');
    const traceDensity = getParam(options, paramDefs, 'traceDensity');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / divisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const copper = fgColors[0];
    const padColor = fgColors[1 % fgColors.length];
    const padR = Math.max(1.5, cell * padRatio);
    const traceW = Math.max(0.8, cell * 0.1);

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const xy = (c: number, r: number): [number, number] => [c * cell + ox, r * cell + oy];

    ctx.lineCap = 'round';
    ctx.lineWidth = traceW;
    ctx.strokeStyle = copper;

    // Pass 1: traces between adjacent grid nodes (drawn under the pads).
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const [x, y] = xy(col, row);
        const onCanvas = x >= -cell && x <= width + cell && y >= -cell && y <= height + cell;
        const drawRight = rand() < traceDensity;
        const drawDown = rand() < traceDensity;
        if (!onCanvas) continue;
        if (drawRight) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y);
          ctx.stroke();
        }
        if (drawDown) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + cell);
          ctx.stroke();
        }
      }
    }

    // Pass 2: pads with drilled via holes.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const [x, y] = xy(col, row);
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        ctx.fillStyle = padColor;
        ctx.beginPath();
        ctx.arc(x, y, padR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = lighten(copper, 0.15);
        ctx.beginPath();
        ctx.arc(x, y, padR * 0.65, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = darken(bg, 0.1);
        ctx.beginPath();
        ctx.arc(x, y, padR * 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
