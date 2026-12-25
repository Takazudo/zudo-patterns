import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, COLOR_OFFSET_OPTIONS } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'iterations',
    label: 'Iterations',
    type: 'slider',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 11,
    // 'iterations' key has no structural substring, but it is the L-system
    // recursion depth that rebuilds the whole curve per value → structural
    // (pgen#2185/pgen#2189).
    modulationProfile: 'structural',
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
  // Starting color index — rng-choice: seed-randomized start index for the
  // segment color cycle drawn once per render.
  {
    key: 'startColor',
    label: 'Start Color',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    advanced: true,
  },
  // Auto-fit margin — hardcoded-const: 0.08 of min(width,height). Controls padding.
  {
    key: 'margin',
    label: 'Margin',
    type: 'slider',
    min: 0,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.08,
    advanced: true,
  },
  // Color band count multiplier — hardcoded-const: 4 (curve split into fgColors.length*4 bands).
  // Controls color band granularity.
  {
    key: 'colorBandMult',
    label: 'Color Band Count',
    type: 'slider',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
];

const MAX_ITER = 15;

/**
 * Heighway dragon turn sequence via bit-reversal fold rule:
 * turn(n) is left(1) when ((n & -n) << 1) & n === 0, else right(-1).
 * Returns an array of +1 / -1 turns of length 2^iter - 1.
 */
function dragonTurns(iter: number): number[] {
  const count = (1 << iter) - 1;
  const turns: number[] = new Array(count);
  for (let n = 1; n <= count; n++) {
    const lowestBit = n & -n;
    turns[n - 1] = ((n & (lowestBit << 1)) === 0) ? 1 : -1;
  }
  return turns;
}

// scheme-mode: semantic — bg fill + Heighway dragon polyline stroked in fg pool colors
export const dragonCurve: PatternGenerator = {
  name: 'dragon-curve',
  displayName: 'Dragon Curve',
  description: 'A single self-folding ribbon of right-angle turns coils into an intricate dragon-shaped maze that never crosses itself',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseIter = getParam(options, paramDefs, 'iterations');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const iter = Math.max(4, Math.min(MAX_ITER, baseIter + Math.round(Math.log2(Math.max(0.25, granularity)))));
    const turns = dragonTurns(iter);

    // Walk the turtle to collect points, tracking bounds for auto-fit.
    let dir = 0; // 0=E,1=S,2=W,3=N
    let x = 0;
    let y = 0;
    const xs: number[] = [x];
    const ys: number[] = [y];
    let minX = 0;
    let maxX = 0;
    let minY = 0;
    let maxY = 0;
    const dx = [1, 0, -1, 0];
    const dy = [0, 1, 0, -1];

    const step = (turn: number): void => {
      x += dx[dir];
      y += dy[dir];
      xs.push(x);
      ys.push(y);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (turn === 1) dir = (dir + 3) % 4;
      else if (turn === -1) dir = (dir + 1) % 4;
    };

    for (let i = 0; i < turns.length; i++) step(turns[i]);
    step(0); // final segment, no turn

    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const marginFrac = getParam(options, paramDefs, 'margin');
    const margin = Math.min(width, height) * marginFrac;
    const scale = Math.min((width - 2 * margin) / spanX, (height - 2 * margin) / spanY);
    const offX = (width - spanX * scale) / 2 - minX * scale;
    const offY = (height - spanY * scale) / 2 - minY * scale;

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Color band multiplier — now exposed; fgColors.length * colorBandMult bands.
    const colorBandMult = Math.max(1, Math.round(getParam(options, paramDefs, 'colorBandMult')));
    const segPerColor = Math.max(1, Math.floor(xs.length / Math.max(1, fgColors.length * colorBandMult)));
    // Starting color index — now seed-randomized via select param; no rand() consumed here.
    let colorIdx = Math.floor(getParam(options, paramDefs, 'startColor')) % fgColors.length;

    for (let i = 0; i < xs.length - 1; i++) {
      if (i % segPerColor === 0) {
        colorIdx = (colorIdx + 1) % fgColors.length;
        ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(offX + xs[i] * scale, offY + ys[i] * scale);
      }
      ctx.lineTo(offX + xs[i + 1] * scale, offY + ys[i + 1] * scale);
      if ((i + 1) % segPerColor === 0 || i === xs.length - 2) {
        ctx.stroke();
      }
    }
  },
};
