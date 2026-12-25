import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'gridDivisions',
    label: 'Routing Grid Divisions',
    type: 'slider',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'traceDensity',
    label: 'Trace Density',
    type: 'slider',
    min: 0.2,
    max: 1,
    step: 0.02,
    defaultValue: 0.6,
  },
  {
    key: 'traceWidth',
    label: 'Trace Width',
    type: 'slider',
    min: 0.06,
    max: 0.32,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    key: 'padSize',
    label: 'Endpoint Pad Size',
    type: 'slider',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
  },
];

/**
 * Manhattan-routed wiring: short L-shaped (right-angle dogleg) traces run between
 * adjacent grid intersections on an EDA-style routing grid, each terminating in a
 * square solder pad. The orthogonal-only routing with a single 90° bend per net is
 * what distinguishes this from organic PCB-trace patterns.
 */
// scheme-mode: semantic — bg + L-trace/pad colors from fg pool
export const manhattanRoutingGrid: PatternGenerator = {
  name: 'manhattan-routing-grid',
  displayName: 'Manhattan Routing Grid',
  description:
    'Orthogonal EDA-style wire routing: short L-shaped doglegs jog between grid intersections with one 90-degree bend each, every net capped by a square solder pad on a chip routing grid.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const traceDensity = getParam(options, paramDefs, 'traceDensity');
    const traceWidthFrac = getParam(options, paramDefs, 'traceWidth');
    const padSizeFrac = getParam(options, paramDefs, 'padSize');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const lineW = Math.max(1, cell * traceWidthFrac);
    const pad = cell * padSizeFrac;

    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;

        // Consume rand() unconditionally for PRNG stability.
        const place = rand();
        const dirPick = rand();
        const colorPick = rand();

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        if (place > traceDensity) continue;

        const color = fgColors[Math.floor(colorPick * fgColors.length) % fgColors.length];

        // L-shaped dogleg: from this node to the neighbour one cell over, bending once.
        // Four orientations (right-then-up, right-then-down, etc.) chosen by dirPick.
        const orient = Math.floor(dirPick * 4);
        const dx = orient < 2 ? cell : -cell;
        const dy = orient % 2 === 0 ? cell : -cell;

        ctx.strokeStyle = color;
        ctx.lineWidth = lineW;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + dx, y);
        ctx.lineTo(x + dx, y + dy);
        ctx.stroke();

        // Square solder pads at both ends of the net.
        ctx.fillStyle = color;
        ctx.fillRect(x - pad / 2, y - pad / 2, pad, pad);
        ctx.fillRect(x + dx - pad / 2, y + dy - pad / 2, pad, pad);
      }
    }
  },
};
