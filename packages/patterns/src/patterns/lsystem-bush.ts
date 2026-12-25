import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'depth',
    label: 'Recursion Depth',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'angle',
    label: 'Branch Angle',
    min: 10,
    max: 40,
    step: 1,
    defaultValue: 22,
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

// Expand bracketed L-system: F->FF-[-F+F+F]+[+F-F-F]
function expandBush(axiom: string, iterations: number): string {
  let s = axiom;
  for (let i = 0; i < iterations; i++) {
    let next = '';
    for (const ch of s) {
      if (ch === 'F') next += 'FF-[-F+F+F]+[+F-F-F]';
      else next += ch;
    }
    s = next;
    // Cap string length to avoid memory blowout
    if (s.length > 20000) break;
  }
  return s;
}

// Turtle draw an L-system string
function drawTurtle(
  ctx: CanvasRenderingContext2D,
  lstring: string,
  x0: number,
  y0: number,
  segLen: number,
  angleDeg: number,
  stroke: string,
): void {
  const stack: [number, number, number][] = [];
  let x = x0;
  let y = y0;
  let angle = -90; // start pointing up

  ctx.strokeStyle = stroke;
  ctx.beginPath();
  ctx.moveTo(x, y);

  for (const ch of lstring) {
    if (ch === 'F') {
      const rad = (angle * Math.PI) / 180;
      const nx = x + Math.cos(rad) * segLen;
      const ny = y + Math.sin(rad) * segLen;
      ctx.lineTo(nx, ny);
      x = nx;
      y = ny;
    } else if (ch === '+') {
      angle += angleDeg;
      ctx.moveTo(x, y);
    } else if (ch === '-') {
      angle -= angleDeg;
      ctx.moveTo(x, y);
    } else if (ch === '[') {
      stack.push([x, y, angle]);
      ctx.moveTo(x, y);
    } else if (ch === ']') {
      const state = stack.pop();
      if (state) {
        [x, y, angle] = state;
        ctx.moveTo(x, y);
      }
    }
  }
  ctx.stroke();
}

// scheme-mode: minimal-2
export const lsystemBush: PatternGenerator = {
  name: 'lsystem-bush',
  displayName: 'Plant Bush L-System',
  description: 'A classic bracketed turtle-graphics shrub, each stem splitting into angled offshoots that recurse into leaves, tiled into a hedge of self-similar foliage.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const depth = Math.round(getParam(options, paramDefs, 'depth'));
    const angleDeg = getParam(options, paramDefs, 'angle');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Expand L-system (cap depth to avoid huge strings)
    const cappedDepth = Math.min(depth, 4);
    const lstring = expandBush('F', cappedDepth);

    // Segment length scales with granularity and canvas size
    const baseSegLen = Math.max(2, (Math.min(width, height) * 0.04) / granularity);

    // Tile multiple bushes across the canvas in a grid
    const bushW = baseSegLen * 12;
    const bushH = baseSegLen * 14;
    const cols = Math.ceil(width / bushW) + 2;
    const rows = Math.ceil(height / bushH) + 2;

    const fg1 = fgColors[0 % fgColors.length];
    const fg2 = fgColors[1 % fgColors.length];

    ctx.lineWidth = Math.max(0.5, baseSegLen * 0.1);
    ctx.lineCap = 'round';

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const bx = col * bushW + bushW / 2;
        const by = row * bushH + bushH;
        // Alternate colors per tile
        const stroke = (col + row) % 2 === 0 ? fg1 : fg2;
        drawTurtle(ctx, lstring, bx, by, baseSegLen, angleDeg, stroke);
      }
    }
  },
};
