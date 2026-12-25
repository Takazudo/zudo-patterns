import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'pipeWidth',
    label: 'Pipe Width',
    min: 0.1,
    max: 0.55,
    step: 0.01,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'junctionRate',
    label: 'Junction Rate',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * Pipe-maze circuit — each cell carries a random set of pipe stubs reaching
 * toward its four edges, drawn as thick rounded conduits with a hub dot, so the
 * grid reads like a board of plumbing / circuit traces. No maze generation —
 * each cell's openings are chosen independently per seed.
 */
// scheme-mode: semantic — bg + pipe colors from fg pool
export const pipeMazeCircuit: PatternGenerator = {
  name: 'pipe-maze-circuit',
  displayName: 'Pipe Maze Circuit',
  description: 'Thick rounded pipe stubs forming a plumbing/circuit board grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const pipeWidthFrac = getParam(options, paramDefs, 'pipeWidth');
    const junctionRate = getParam(options, paramDefs, 'junctionRate');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const pw = Math.max(1, cell * pipeWidthFrac);
    ctx.lineWidth = pw;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const px = x + cell / 2;
        const py = y + cell / 2;
        // Choose stub openings — consume rand() unconditionally for each edge.
        const n = rand() < (0.5 + junctionRate * 0.3);
        const e = rand() < (0.5 + junctionRate * 0.3);
        const s = rand() < (0.5 + junctionRate * 0.3);
        const w = rand() < (0.5 + junctionRate * 0.3);
        const color = fgColors[((row * 5 + col) % fgColors.length + fgColors.length) % fgColors.length];
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.beginPath();
        if (n) { ctx.moveTo(px, py); ctx.lineTo(px, y); }
        if (e) { ctx.moveTo(px, py); ctx.lineTo(x + cell, py); }
        if (s) { ctx.moveTo(px, py); ctx.lineTo(px, y + cell); }
        if (w) { ctx.moveTo(px, py); ctx.lineTo(x, py); }
        ctx.stroke();
        // Hub dot keeps isolated cells non-empty.
        ctx.beginPath();
        ctx.arc(px, py, pw * 0.55, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
