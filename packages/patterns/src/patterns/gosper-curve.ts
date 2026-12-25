import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 3,
    // 'depth' key has no structural substring, but it is the Gosper L-system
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
  // Auto-fit margin as fraction of min canvas dimension. Default 0.08 preserves
  // the current hardcoded value. seedRandomize:false = PRNG-neutral.
  { type: 'slider', key: 'margin', label: 'Margin', min: 0, max: 0.2, step: 0.01, defaultValue: 0.08, advanced: true },
  // Color-band frequency: curve split into fgColors.length * bandsPerColor bands.
  // Default 4 preserves hardcoded value. seedRandomize:false.
  { type: 'slider', key: 'bandsPerColor', label: 'Bands Per Color', min: 1, max: 10, step: 1, defaultValue: 4, advanced: true },
  // Starting color index in the fg cycle. seedRandomize:true = rng-choice.
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 5;
const ANGLE = (60 * Math.PI) / 180;

/**
 * Gosper (flowsnake) L-system. Axiom "A", rules:
 *   A -> A-B--B+A++AA+B-
 *   B -> +A-BB--B-A++A+B
 * Turtle alphabet: A,B = forward; + = turn left 60°, - = turn right 60°.
 * Expanded iteratively to the requested depth.
 */
function gosperString(depth: number): string {
  let s = 'A';
  for (let i = 0; i < depth; i++) {
    let next = '';
    for (const ch of s) {
      if (ch === 'A') next += 'A-B--B+A++AA+B-';
      else if (ch === 'B') next += '+A-BB--B-A++A+B';
      else next += ch;
    }
    s = next;
  }
  return s;
}

// scheme-mode: semantic — bg fill + Gosper L-system turtle path stroked in fg pool colors
export const gosperCurve: PatternGenerator = {
  name: 'gosper-curve',
  displayName: 'Gosper Curve',
  description: 'A single winding line that snakes through every corner of a snowflake-like hexagonal region without ever crossing itself',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const marginFrac = getParam(options, paramDefs, 'margin');
    const bandsPerColor = getParam(options, paramDefs, 'bandsPerColor');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(1, Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))));
    const program = gosperString(depth);

    // First pass: walk in unit steps, collect points + bounds for auto-fit.
    let angle = 0;
    let x = 0;
    let y = 0;
    const xs: number[] = [x];
    const ys: number[] = [y];
    let minX = 0;
    let maxX = 0;
    let minY = 0;
    let maxY = 0;

    for (const ch of program) {
      if (ch === 'A' || ch === 'B') {
        x += Math.cos(angle);
        y += Math.sin(angle);
        xs.push(x);
        ys.push(y);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else if (ch === '+') {
        angle -= ANGLE;
      } else if (ch === '-') {
        angle += ANGLE;
      }
    }

    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const margin = Math.min(width, height) * marginFrac;
    const scale = Math.min((width - 2 * margin) / spanX, (height - 2 * margin) / spanY);
    const offX = (width - spanX * scale) / 2 - minX * scale;
    const offY = (height - spanY * scale) / 2 - minY * scale;

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const segPerColor = Math.max(1, Math.floor(xs.length / Math.max(1, fgColors.length * bandsPerColor)));
    // colorStart is seed-randomized via selectIsRandomized (seedRandomize:true).
    let colorIdx = Math.floor(colorStart) % fgColors.length;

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
