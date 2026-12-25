import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'traceWidth',
    label: 'Trace Width',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 2.5,
    advanced: true,
  },
  {
    // Probability a manhattan trace bends at a cell rather than running straight.
    key: 'turnChance',
    label: 'Turn Chance',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.45,
    advanced: true,
  },
  granularityParam(),
];

/**
 * PCB Trace Routing — Manhattan-routed copper traces snapping to a grid lattice,
 * with solder pads at endpoints. Each trace walks the grid making 90° turns,
 * evoking a routed printed circuit board.
 */
// scheme-mode: semantic — bg + trace/pad colors from fg pool
export const pcbTraceRouting: PatternGenerator = {
  name: 'pcb-trace-routing',
  displayName: 'PCB Trace Routing',
  description: 'Manhattan-routed copper traces snapping to a grid with solder pads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const traceWidth = getParam(options, paramDefs, 'traceWidth');
    const turnChance = getParam(options, paramDefs, 'turnChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Number of routed traces bounded by grid extent (never width*height).
    const traceCount = Math.max(6, Math.floor((cols + rows) * 1.2));
    const maxSteps = cols + rows + 8;

    for (let t = 0; t < traceCount; t++) {
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = traceWidth;

      let gx = Math.floor(rand() * cols) - 2;
      let gy = Math.floor(rand() * rows) - 2;
      // Start direction: 0 = +x, 1 = +y, 2 = -x, 3 = -y
      let dir = Math.floor(rand() * 4);
      const length = 3 + Math.floor(rand() * maxSteps * 0.4);

      const startX = gx * cell + cell / 2;
      const startY = gy * cell + cell / 2;

      ctx.beginPath();
      ctx.moveTo(startX, startY);

      for (let s = 0; s < length; s++) {
        const turn = rand();
        if (turn < turnChance) {
          // Turn ±90°
          dir = (dir + (turn < turnChance / 2 ? 1 : 3)) % 4;
        }
        if (dir === 0) gx += 1;
        else if (dir === 1) gy += 1;
        else if (dir === 2) gx -= 1;
        else gy -= 1;

        ctx.lineTo(gx * cell + cell / 2, gy * cell + cell / 2);
      }
      ctx.stroke();

      // Solder pads at both ends.
      const padR = traceWidth * 1.6;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(startX, startY, padR, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(gx * cell + cell / 2, gy * cell + cell / 2, padR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
