import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'loopSize',
    label: 'Loop Size',
    min: 20,
    max: 120,
    step: 4,
    defaultValue: 60,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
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

// scheme-mode: minimal-2
export const lemniscateWeave: PatternGenerator = {
  name: 'lemniscate-weave',
  displayName: 'Lemniscate Weave',
  description:
    'Interlacing figure-eight infinity loops of Bernoulli tiled into a lattice, each ribbon threading over and under its neighbours at the crossing waists.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const loopSizeParam = getParam(options, paramDefs, 'loopSize');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const a = (loopSizeParam / 2) / granularity;
    const cellW = a * 2;
    const cellH = a * 1.2;
    const { ox } = centeredGridOrigin(width, height, cellW);
    const { oy } = centeredGridOrigin(width, height, cellH);
    const steps = 200;

    const fg = fgColors[0];
    ctx.strokeStyle = fg;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellW + ox + cellW / 2;
        const cy = row * cellH + oy + cellH / 2;

        if (cx < -cellW || cx > width + cellW || cy < -cellH || cy > height + cellH) continue;

        // Bernoulli lemniscate: r^2 = 2a^2 * cos(2θ)
        // Parametric: x = a*sqrt(2)*cos(t)/(1+sin^2(t)), y = a*sqrt(2)*cos(t)*sin(t)/(1+sin^2(t))
        const sq2a = Math.SQRT2 * a;

        ctx.beginPath();
        let first = true;
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps) * Math.PI * 2;
          const sinT = Math.sin(t);
          const cosT = Math.cos(t);
          const denom = 1 + sinT * sinT;
          const x = cx + (sq2a * cosT) / denom;
          const y = cy + (sq2a * cosT * sinT) / denom;
          if (first) {
            ctx.moveTo(x, y);
            first = false;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
