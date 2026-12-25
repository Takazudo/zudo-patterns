import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stepDivisions',
    label: 'Step Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'riseRatio',
    label: 'Step Rise',
    min: 0.3,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Zigzag Step Ribbons — horizontal ribbons of 3-D staircase steps. Each step
 * shows a lit tread (top) and a shadowed riser (front), and the run direction
 * flips every ribbon row so the staircase zig-zags up then down, giving a
 * folded faux-3-D relief band across the canvas.
 */
// scheme-mode: semantic — bg + per-ribbon color from fg pool, tread/riser shaded
export const zigzagStepRibbons: PatternGenerator = {
  name: 'zigzag-step-ribbons',
  displayName: 'Zigzag Step Ribbons',
  description: 'Horizontal ribbons of 3-D staircase steps with lit treads and shadowed risers that zig-zag row by row',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const stepDivisions = getParam(options, paramDefs, 'stepDivisions') as number;
    const riseRatio = getParam(options, paramDefs, 'riseRatio') as number;
    const granularity = getParam(options, paramDefs, 'granularity') as number;

    const stepW = Math.max(width, height) / stepDivisions / granularity;
    const rise = stepW * riseRatio;
    const ribbonH = stepW + rise; // tread depth + riser
    const cols = Math.ceil(width / stepW) + 4;
    const ribbons = Math.ceil(height / ribbonH) + 4;

    for (let r = -2; r < ribbons; r++) {
      const ribbonTop = r * ribbonH;
      const goingUp = ((r % 2) + 2) % 2 === 0;
      const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      const tread = lighten(base, 0.28);
      const riser = darken(base, 0.55);

      if (ribbonTop > height + ribbonH || ribbonTop + ribbonH < 0) {
        // keep one rand() draw to stay aligned with the per-ribbon color above
        continue;
      }

      for (let c = -2; c < cols; c++) {
        const x = c * stepW;
        // step height offset within the ribbon, climbing then descending
        const local = ((c % 2) + 2) % 2;
        const lift = goingUp ? (local === 0 ? 0 : rise) : (local === 0 ? rise : 0);
        const treadY = ribbonTop + lift;

        // riser (front vertical face)
        ctx.fillStyle = riser;
        ctx.fillRect(x, treadY, stepW, rise);

        // tread (top horizontal face) — drawn as a parallelogram skewed right
        ctx.fillStyle = tread;
        ctx.beginPath();
        ctx.moveTo(x, treadY);
        ctx.lineTo(x + stepW, treadY);
        ctx.lineTo(x + stepW + rise * 0.5, treadY - rise * 0.5);
        ctx.lineTo(x + rise * 0.5, treadY - rise * 0.5);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
