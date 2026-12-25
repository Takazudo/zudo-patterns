import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'boltCount',
    label: 'Bolt Count',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'segments',
    label: 'Segments',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'jaggedness',
    label: 'Jaggedness',
    min: 0.1,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.5,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'boltWidth',
    label: 'Bolt Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
    advanced: true,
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

/**
 * Lightning Zigzag Bolt — vertical lightning-bolt zigzags running top to bottom.
 *
 * Each bolt is a stroked irregular zigzag whose horizontal kick alternates with
 * a seed-driven jaggedness, evoking forked lightning columns across the canvas.
 */
// scheme-mode: semantic — bg + bolt stroke colors from fg pool
export const lightningZigzagBolt: PatternGenerator = {
  name: 'lightning-zigzag-bolt',
  displayName: 'Lightning Zigzag Bolt',
  description: 'Vertical jagged lightning-bolt zigzags spanning the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const boltCount = Math.round(getParam(options, paramDefs, 'boltCount'));
    const segments = Math.max(3, Math.round(getParam(options, paramDefs, 'segments')));
    const jaggedness = getParam(options, paramDefs, 'jaggedness');
    const boltWidthFrac = getParam(options, paramDefs, 'boltWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const colW = (width / boltCount) / granularity;
    const segH = height / segments;
    const amp = colW * 0.5;

    const cols = Math.ceil(width / colW) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    ctx.lineJoin = 'miter';
    ctx.lineCap = 'square';
    ctx.lineWidth = Math.max(1, colW * boltWidthFrac);

    for (let c = -2; c < cols; c++) {
      const cx = c * colW + colW / 2;
      ctx.strokeStyle = fgColors[wrapIndex(c + startColor, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(cx, -segH);
      for (let s = -1; s <= segments; s++) {
        // rand() consumed unconditionally for PRNG stability.
        const wob = (rand() * 2 - 1) * jaggedness * amp;
        const dir = s % 2 === 0 ? 1 : -1;
        const x = cx + dir * amp + wob;
        const y = s * segH + segH / 2;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(cx, height + segH);
      ctx.stroke();
    }
  },
};
